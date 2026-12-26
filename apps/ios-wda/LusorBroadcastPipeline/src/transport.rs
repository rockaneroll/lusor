use std::collections::VecDeque;
use std::ffi::{c_char, c_void, CStr};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, TcpListener, TcpStream};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

/// Media packets a consumer may fall behind by before the queue gives up on
/// the run it is holding. Four frames is a quarter of a second at the 15 fps
/// the screenshot path sustains: enough to ride out a scheduling hiccup,
/// short enough that a viewer is never shown a quarter-second-old screen.
const QUEUE_MEDIA_DEPTH: usize = 4;
/// The byte ceiling, which is what actually bounds memory. Depth alone does
/// not: a native-resolution IDR is two orders of magnitude larger than a P
/// frame, so four packets can be a few kilobytes or several megabytes.
const QUEUE_MAX_BYTES: usize = 2 * 1024 * 1024;
const CLIENT_WRITE_TIMEOUT: Duration = Duration::from_millis(120);
const ACCEPT_POLL_INTERVAL: Duration = Duration::from_millis(12);

const AF_INET: i32 = 2;
/// Darwin's value (Linux uses 10); this crate only builds for Apple targets.
const AF_INET6: i32 = 30;
const SOCK_STREAM: i32 = 1;
const SOL_SOCKET: i32 = 0xffff;
const SO_REUSEADDR: i32 = 0x0004;
const SO_NOSIGPIPE: i32 = 0x1022;
const IFF_UP: u32 = 0x1;
const IFF_BROADCAST: u32 = 0x2;
const IFF_POINTOPOINT: u32 = 0x10;

#[repr(C)]
struct SockAddrHeader {
    _length: u8,
    family: u8,
}

#[repr(C)]
struct SockAddrIn {
    length: u8,
    family: u8,
    port: u16,
    address: u32,
    zero: [u8; 8],
}

#[repr(C)]
struct SockAddrIn6 {
    length: u8,
    family: u8,
    port: u16,
    flow_info: u32,
    address: [u8; 16],
    scope_id: u32,
}

#[repr(C)]
struct IfAddrs {
    next: *mut IfAddrs,
    name: *const c_char,
    flags: u32,
    address: *const SockAddrHeader,
    _netmask: *const c_void,
    _destination: *const c_void,
    _data: *mut c_void,
}

extern "C" {
    fn socket(domain: i32, socket_type: i32, protocol: i32) -> i32;
    fn setsockopt(socket: i32, level: i32, name: i32, value: *const c_void, length: u32) -> i32;
    #[link_name = "bind"]
    fn socket_bind(socket: i32, address: *const c_void, length: u32) -> i32;
    fn listen(socket: i32, backlog: i32) -> i32;
    fn close(socket: i32) -> i32;
    fn getifaddrs(list: *mut *mut IfAddrs) -> i32;
    fn freeifaddrs(list: *mut IfAddrs);
}

/// The address the runner's HTTP server and streams bind. Over Wi-Fi the Mac
/// reaches the phone only through the encrypted CoreDevice tunnel, which cannot
/// reach phone loopback, so the Mac passes the phone's tunnel address as
/// `USE_IP`. Without it (USB, where usbmux reaches loopback, and the broadcast
/// extension, whose process never has `USE_IP`) this is loopback. Nothing
/// these listeners serve is authenticated, so `USE_IP` is refused unless it is
/// loopback or held only by up point-to-point interfaces without broadcast:
/// never a wildcard or an address on a shared network.
pub(crate) fn listen_address() -> std::io::Result<IpAddr> {
    let Some(value) = std::env::var_os("USE_IP") else {
        return Ok(IpAddr::V4(Ipv4Addr::LOCALHOST));
    };
    let value = value
        .to_str()
        .ok_or_else(|| refused("USE_IP is not an IP address".into()))?
        .trim();
    if value.is_empty() {
        return Ok(IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
    let literal = value
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(value);
    let address: IpAddr = literal
        .parse()
        .map_err(|_| refused("USE_IP is not an IP address".into()))?;
    if address.is_unspecified() {
        return Err(refused(format!("USE_IP {address} is a wildcard address")));
    }
    if address.is_loopback() {
        return Ok(address);
    }
    point_to_point_address(address)
}

fn refused(reason: String) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::PermissionDenied, reason)
}

fn point_to_point_address(address: IpAddr) -> std::io::Result<IpAddr> {
    let mut list: *mut IfAddrs = std::ptr::null_mut();
    if unsafe { getifaddrs(&mut list) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut verdict = Err(refused(format!(
        "USE_IP {address} is not an address of this device"
    )));
    let mut entry = list;
    while let Some(interface) = unsafe { entry.as_ref() } {
        entry = interface.next;
        if interface_address(interface) != Some(address) {
            continue;
        }
        if (interface.flags & (IFF_UP | IFF_POINTOPOINT | IFF_BROADCAST))
            != (IFF_UP | IFF_POINTOPOINT)
        {
            let name = unsafe { CStr::from_ptr(interface.name) }.to_string_lossy();
            verdict = Err(refused(format!(
                "USE_IP {address} is on {name}, which is not an up point-to-point interface without broadcast"
            )));
            break;
        }
        verdict = Ok(address);
    }
    unsafe { freeifaddrs(list) };
    verdict
}

fn interface_address(interface: &IfAddrs) -> Option<IpAddr> {
    let family = unsafe { interface.address.as_ref() }?.family;
    match i32::from(family) {
        AF_INET => {
            let v4 = unsafe { std::ptr::read_unaligned(interface.address.cast::<SockAddrIn>()) };
            Some(IpAddr::V4(Ipv4Addr::from(v4.address.to_ne_bytes())))
        }
        AF_INET6 => {
            let mut octets =
                unsafe { std::ptr::read_unaligned(interface.address.cast::<SockAddrIn6>()) }
                    .address;
            // Darwin embeds a link-local address's scope id in bytes 2 and 3.
            if octets[0] == 0xfe && octets[1] & 0xc0 == 0x80 {
                octets[2] = 0;
                octets[3] = 0;
            }
            Some(IpAddr::V6(Ipv6Addr::from(octets)))
        }
        _ => None,
    }
}

/// Wi-Fi reach for the broadcast extension's stream.
///
/// The extension never has `USE_IP`, so it binds loopback, which the CDTunnel
/// cannot reach. The runner does have it: this relays `USE_IP:<port>` to
/// `127.0.0.1:<port>` byte for byte, so the bridge reaches the extension on the
/// same device port over Wi-Fi as over USB (where usbmux reaches loopback
/// directly). The two binds never collide: they are different addresses.
///
/// Returns `Ok(false)` without binding anything when the runner itself binds
/// loopback (USB), because there the relay would take the extension's own
/// address. Same exposure as every other stream: the tunnel address only,
/// never a wildcard.
pub fn start_loopback_relay(port: u16) -> std::io::Result<bool> {
    let address = listen_address()?;
    if address.is_loopback() {
        return Ok(false);
    }
    let listener = reusable_listener(address, port)?;
    thread::Builder::new()
        .name(format!("lusor-relay-{port}"))
        .spawn(move || {
            for client in listener.incoming() {
                let Ok(client) = client else { continue };
                let _ = thread::Builder::new()
                    .name(format!("lusor-relay-{port}-conn"))
                    .spawn(move || relay_connection(client, port));
            }
        })?;
    Ok(true)
}

/// One relayed connection. Either side closing ends both directions, so a
/// finished broadcast reaches the bridge as end-of-stream, exactly as it does
/// over usbmux.
fn relay_connection(client: TcpStream, port: u16) {
    let Ok(upstream) = TcpStream::connect((Ipv4Addr::LOCALHOST, port)) else {
        let _ = client.shutdown(Shutdown::Both);
        return;
    };
    if no_sigpipe(client.as_raw_fd()).is_err() || no_sigpipe(upstream.as_raw_fd()).is_err() {
        let _ = client.shutdown(Shutdown::Both);
        let _ = upstream.shutdown(Shutdown::Both);
        return;
    }
    let _ = client.set_nodelay(true);
    let _ = upstream.set_nodelay(true);
    let (Ok(mut client_reader), Ok(mut upstream_writer)) =
        (client.try_clone(), upstream.try_clone())
    else {
        let _ = client.shutdown(Shutdown::Both);
        let _ = upstream.shutdown(Shutdown::Both);
        return;
    };
    let downstream = thread::spawn(move || {
        let (mut upstream, mut client) = (upstream, client);
        let _ = pipe(&mut upstream, &mut client);
        let _ = client.shutdown(Shutdown::Both);
        let _ = upstream.shutdown(Shutdown::Both);
    });
    let _ = pipe(&mut client_reader, &mut upstream_writer);
    let _ = upstream_writer.shutdown(Shutdown::Both);
    let _ = client_reader.shutdown(Shutdown::Both);
    let _ = downstream.join();
}

fn pipe(from: &mut TcpStream, to: &mut TcpStream) -> std::io::Result<()> {
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = from.read(&mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        to.write_all(&buffer[..read])?;
    }
}

/// Darwin raises SIGPIPE on a write to a socket whose peer has closed, and its
/// default action kills the process without a crash report. Rust ignores
/// SIGPIPE only in Rust binaries; this staticlib runs inside the broadcast
/// extension and the runner, so every socket opts out itself. A
/// consumer that connects and leaves (the Mac bridge's forward probe does
/// exactly that) then costs the writer an EPIPE, not the extension.
fn no_sigpipe(socket: RawFd) -> std::io::Result<()> {
    let on = 1i32;
    let result = unsafe {
        setsockopt(
            socket,
            SOL_SOCKET,
            SO_NOSIGPIPE,
            (&on as *const i32).cast(),
            std::mem::size_of_val(&on) as u32,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

fn reusable_listener(ip: IpAddr, port: u16) -> std::io::Result<TcpListener> {
    let family = if ip.is_ipv6() { AF_INET6 } else { AF_INET };
    let socket = unsafe { socket(family, SOCK_STREAM, 0) };
    if socket < 0 {
        return Err(std::io::Error::last_os_error());
    }

    let reuse = 1i32;
    let v4;
    let v6;
    let (address, address_length): (*const c_void, u32) = match ip {
        IpAddr::V4(ip) => {
            v4 = SockAddrIn {
                length: std::mem::size_of::<SockAddrIn>() as u8,
                family: AF_INET as u8,
                port: port.to_be(),
                address: u32::from_ne_bytes(ip.octets()),
                zero: [0; 8],
            };
            (
                (&v4 as *const SockAddrIn).cast(),
                std::mem::size_of::<SockAddrIn>() as u32,
            )
        }
        IpAddr::V6(ip) => {
            v6 = SockAddrIn6 {
                length: std::mem::size_of::<SockAddrIn6>() as u8,
                family: AF_INET6 as u8,
                port: port.to_be(),
                flow_info: 0,
                address: ip.octets(),
                scope_id: 0,
            };
            (
                (&v6 as *const SockAddrIn6).cast(),
                std::mem::size_of::<SockAddrIn6>() as u32,
            )
        }
    };
    let result = unsafe {
        if setsockopt(
            socket,
            SOL_SOCKET,
            SO_REUSEADDR,
            (&reuse as *const i32).cast(),
            std::mem::size_of_val(&reuse) as u32,
        ) != 0
        {
            Err(std::io::Error::last_os_error())
        } else if socket_bind(socket, address, address_length) != 0 {
            Err(std::io::Error::last_os_error())
        } else if listen(socket, 128) != 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        }
    };
    if let Err(error) = result {
        unsafe {
            close(socket);
        }
        return Err(error);
    }

    Ok(unsafe { TcpListener::from_raw_fd(socket) })
}

/// Codec configuration and media travel through **one** ordered queue, each
/// tagged with the configuration generation it belongs to. That is what makes
/// a rotation safe: the encoder flushes its old-geometry frames, publishes the
/// new parameter sets, then emits the new IDR, so the queue holds
/// `[old media…][config N+1][new media…]` in exactly that order. Delivery
/// keeps configuration in-line and drops any media whose generation is no
/// longer current, so an old-format access unit can never be decoded against
/// the new SPS/PPS.
///
/// `sync` marks an access unit that can be decoded without any earlier frame:
/// an H.264 IDR, or — since every AAC-LC access unit is independent — any
/// audio packet. It is what recovery attaches to.
enum Packet {
    Config {
        generation: u64,
        bytes: Vec<u8>,
    },
    Media {
        generation: u64,
        sync: bool,
        bytes: Vec<u8>,
    },
}

impl Packet {
    fn bytes(&self) -> &[u8] {
        match self {
            Packet::Config { bytes, .. } | Packet::Media { bytes, .. } => bytes,
        }
    }

    fn len(&self) -> usize {
        self.bytes().len()
    }

    fn is_config(&self) -> bool {
        matches!(self, Packet::Config { .. })
    }
}

struct QueueState {
    items: VecDeque<Packet>,
    media: usize,
    bytes: usize,
    /// Set when media was discarded: the queued chain is broken, so nothing
    /// that references it may be admitted until a key frame restarts it.
    awaiting_sync: bool,
    closed: bool,
}

impl QueueState {
    fn take(&mut self) -> Option<Packet> {
        let packet = self.items.pop_front()?;
        self.bytes -= packet.len();
        if !packet.is_config() {
            self.media -= 1;
        }
        Some(packet)
    }

    /// Drop the queued media run and keep the newest configuration.
    ///
    /// Partial eviction is not an option: dropping one packet out of a run
    /// leaves every later frame referencing something the decoder will never
    /// receive, which is exactly the corruption this queue exists to avoid.
    /// The newest configuration is kept because the recovery key frame that
    /// follows is encoded against it, and because it is what a consumer that
    /// has not yet been given one still needs.
    fn shed_media(&mut self) {
        let newest_config = self
            .items
            .iter()
            .rposition(|packet| packet.is_config())
            .and_then(|index| self.items.remove(index));
        self.items.clear();
        self.media = 0;
        self.bytes = 0;
        if let Some(config) = newest_config {
            self.bytes = config.len();
            self.items.push_back(config);
        }
    }
}

enum Pop {
    Item(Packet),
    Idle,
    Closed,
}

/// Queue bounded in **both** dimensions — at most `QUEUE_MEDIA_DEPTH` media
/// packets and `QUEUE_MAX_BYTES` of payload, plus the single packet being
/// admitted — and bounded for configuration too: a parameter set with no media
/// behind it is referenced by nothing, so a new one replaces it instead of
/// stacking. Configuration is therefore capped at one per queued media packet
/// plus one trailing, which is `2 * QUEUE_MEDIA_DEPTH + 1` packets in total
/// even if the geometry changes on every frame. A consumer that stops reading
/// costs a fixed amount of memory whatever the encoder does.
///
/// Overflow is resolved by resynchronising rather than by evicting: the queued
/// run is dropped whole, a key frame is requested, and dependent frames are
/// refused until one arrives. Delivering a partial run would hand the decoder
/// frames whose references were dropped.
struct Queue {
    state: Mutex<QueueState>,
    ready: Condvar,
}

impl Queue {
    fn new() -> Self {
        Self {
            state: Mutex::new(QueueState {
                items: VecDeque::with_capacity(QUEUE_MEDIA_DEPTH + 2),
                media: 0,
                bytes: 0,
                awaiting_sync: false,
                closed: false,
            }),
            ready: Condvar::new(),
        }
    }

    /// Returns true when the encoder must be asked for a key frame, which is
    /// once per resynchronisation — not once per dropped packet, or a stalled
    /// consumer would be answered with a storm of IDRs it cannot read either.
    fn push(&self, packet: Packet) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if state.closed {
            return false;
        }
        let length = packet.len();
        let mut request_sync = false;
        match &packet {
            Packet::Config { .. } => {
                while state.items.back().is_some_and(|queued| queued.is_config()) {
                    if let Some(superseded) = state.items.pop_back() {
                        state.bytes -= superseded.len();
                    }
                }
            }
            Packet::Media { sync, .. } => {
                if state.awaiting_sync && !*sync {
                    return false;
                }
                if state.media >= QUEUE_MEDIA_DEPTH || state.bytes + length > QUEUE_MAX_BYTES {
                    request_sync = !state.awaiting_sync;
                    state.shed_media();
                    state.awaiting_sync = true;
                    if !*sync {
                        return request_sync;
                    }
                    // A key frame arriving into an overflow is itself the
                    // recovery point, so it is admitted rather than dropped.
                }
                state.media += 1;
                if *sync {
                    state.awaiting_sync = false;
                }
            }
        }
        state.bytes += length;
        state.items.push_back(packet);
        drop(state);
        self.ready.notify_one();
        request_sync
    }

    fn pop(&self, timeout: Duration) -> Pop {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(packet) = state.take() {
            return Pop::Item(packet);
        }
        if state.closed {
            return Pop::Closed;
        }
        let (mut state, _) = self
            .ready
            .wait_timeout(state, timeout)
            .unwrap_or_else(|error| error.into_inner());
        if let Some(packet) = state.take() {
            return Pop::Item(packet);
        }
        if state.closed {
            return Pop::Closed;
        }
        Pop::Idle
    }

    fn close(&self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.closed = true;
        drop(state);
        self.ready.notify_all();
    }
}

struct Client<W> {
    sink: W,
    /// True until this consumer has been given a key frame under the current
    /// configuration. Every consumer starts here, including a late joiner.
    needs_sync: bool,
}

/// Per-consumer delivery, which is where "decodable" is enforced.
///
/// A consumer is only ever handed a stream it can start from: the codec
/// configuration, then a key frame, then the frames that reference it. That
/// covers the two cases a shared cursor cannot — a client that joins in the
/// middle of a run, and a client skipped while the queue resynchronised — and
/// it is why this is per client rather than one flag for the stream.
///
/// The generic sink is what lets the admission and delivery rules be exercised
/// off-device against an in-memory consumer; the live worker instantiates it
/// with `TcpStream`.
struct Fanout<W> {
    clients: Vec<Client<W>>,
    /// The configuration actually delivered, which is what a late joiner must
    /// be given — not whatever the encoder published last, which may still be
    /// queued behind media this client has never seen.
    config: Option<Vec<u8>>,
    generation: u64,
}

impl<W: Write> Fanout<W> {
    fn new() -> Self {
        Self {
            clients: Vec::new(),
            config: None,
            generation: 0,
        }
    }

    /// Returns true when the encoder must be asked for a key frame.
    fn attach(&mut self, mut sink: W) -> bool {
        if let Some(config) = self.config.as_ref() {
            if sink.write_all(config).is_err() {
                return false;
            }
        }
        self.clients.push(Client {
            sink,
            needs_sync: true,
        });
        true
    }

    /// Returns true when the encoder must be asked for a key frame.
    fn deliver(&mut self, packet: Packet) -> bool {
        match packet {
            Packet::Config { generation, bytes } => {
                self.clients.retain_mut(|client| {
                    // The frames that follow are encoded against these
                    // parameter sets, and the first of them is a key frame by
                    // construction. Requiring one makes that explicit rather
                    // than assumed.
                    client.needs_sync = true;
                    client.sink.write_all(&bytes).is_ok()
                });
                self.generation = generation;
                self.config = Some(bytes);
                false
            }
            Packet::Media {
                generation,
                sync,
                bytes,
            } => {
                if generation != self.generation {
                    // Media from a superseded configuration: the decoder has
                    // been reconfigured, so these access units no longer
                    // parse. Dropping them breaks the chain, so every consumer
                    // waits for the next key frame.
                    let had_clients = !self.clients.is_empty();
                    for client in self.clients.iter_mut() {
                        client.needs_sync = true;
                    }
                    return had_clients;
                }
                self.clients.retain_mut(|client| {
                    if client.needs_sync && !sync {
                        return true;
                    }
                    match client.sink.write_all(&bytes) {
                        Ok(()) => {
                            client.needs_sync = false;
                            true
                        }
                        Err(_) => false,
                    }
                });
                false
            }
        }
    }
}

/// Bounded, non-blocking fan-out. ReplayKit and codec callbacks never wait on
/// a viewer. Media and codec configuration share one ordered queue so a
/// geometry change cannot deliver new parameter sets ahead of the old frames
/// still queued behind them.
pub struct Broadcaster {
    queue: Arc<Queue>,
    config_generation: AtomicU64,
    keyframe_request_generation: Arc<AtomicU64>,
    attach_waker: Arc<Mutex<Option<AttachWaker>>>,
    worker: Option<thread::JoinHandle<()>>,
}

/// Called on the stream thread after a consumer attaches and its
/// key frame was requested, so an encoder whose source sends nothing on a
/// still screen can answer at once. Never called from `enqueue`, which runs
/// in the encoder's own output callback.
pub type AttachWaker = Arc<dyn Fn() + Send + Sync>;

impl Broadcaster {
    pub fn bind(port: u16, label: &'static str) -> std::io::Result<Self> {
        let listener = reusable_listener(listen_address()?, port)?;
        listener.set_nonblocking(true)?;
        let queue = Arc::new(Queue::new());
        let keyframe_request_generation = Arc::new(AtomicU64::new(0));
        let worker_queue = Arc::clone(&queue);
        let worker_keyframe_request_generation = Arc::clone(&keyframe_request_generation);
        let attach_waker: Arc<Mutex<Option<AttachWaker>>> = Arc::new(Mutex::new(None));
        let worker_attach_waker = Arc::clone(&attach_waker);

        let worker = thread::Builder::new()
            .name(format!("lusor-{label}-stream"))
            .spawn(move || {
                let mut fanout: Fanout<TcpStream> = Fanout::new();
                loop {
                    while let Ok((client, _)) = listener.accept() {
                        if no_sigpipe(client.as_raw_fd()).is_err() {
                            let _ = client.shutdown(Shutdown::Both);
                            continue;
                        }
                        let _ = client.set_nodelay(true);
                        let _ = client.set_write_timeout(Some(CLIENT_WRITE_TIMEOUT));
                        if fanout.attach(client) {
                            worker_keyframe_request_generation.fetch_add(1, Ordering::Release);
                            let waker = worker_attach_waker
                                .lock()
                                .unwrap_or_else(|error| error.into_inner())
                                .clone();
                            if let Some(waker) = waker {
                                waker();
                            }
                        }
                    }

                    match worker_queue.pop(ACCEPT_POLL_INTERVAL) {
                        Pop::Item(packet) => {
                            if fanout.deliver(packet) {
                                worker_keyframe_request_generation.fetch_add(1, Ordering::Release);
                            }
                        }
                        Pop::Idle => {}
                        Pop::Closed => break,
                    }
                }
            })?;

        Ok(Self {
            queue,
            config_generation: AtomicU64::new(0),
            keyframe_request_generation,
            attach_waker,
            worker: Some(worker),
        })
    }

    /// Replace the [`AttachWaker`]; the newest encoder registers.
    pub fn set_attach_waker(&self, waker: Option<AttachWaker>) {
        *self
            .attach_waker
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = waker;
    }

    /// Unregister `waker` if it is still the registered one, so an
    /// encoder's teardown never removes a newer encoder's waker.
    pub fn remove_attach_waker(&self, waker: &AttachWaker) {
        let mut registered = self
            .attach_waker
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if registered.as_ref().is_some_and(|current| {
            Arc::as_ptr(current).cast::<()>() == Arc::as_ptr(waker).cast::<()>()
        }) {
            *registered = None;
        }
    }

    pub fn keyframe_request_generation(&self) -> u64 {
        self.keyframe_request_generation.load(Ordering::Acquire)
    }

    /// Publish codec configuration, opening a new generation. Media pushed
    /// after this belongs to it; media pushed before it does not and is
    /// dropped at delivery if the configuration overtakes it.
    pub fn send_config(&self, bytes: Vec<u8>) {
        let generation = self.config_generation.fetch_add(1, Ordering::AcqRel) + 1;
        self.enqueue(Packet::Config { generation, bytes });
    }

    /// Publish an access unit. `sync` marks one that can be decoded on its
    /// own, which is what a recovering or late-joining consumer waits for.
    pub fn send_media(&self, bytes: Vec<u8>, sync: bool) {
        let generation = self.config_generation.load(Ordering::Acquire);
        self.enqueue(Packet::Media {
            generation,
            sync,
            bytes,
        });
    }

    fn enqueue(&self, packet: Packet) {
        if self.queue.push(packet) {
            self.keyframe_request_generation
                .fetch_add(1, Ordering::Release);
        }
    }
}

impl Drop for Broadcaster {
    fn drop(&mut self) {
        // Close first so the worker's wait returns, then wait until the
        // listener has released its port. A stop/start cycle can immediately
        // rebind.
        self.queue.close();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
