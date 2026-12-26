//! Core TCP state machine.
//!
//! [`Adapter`] owns the underlying transport and manages all TCP connections.
//! It is the entry point for both usage patterns exposed by this crate:
//!
//! - **Single-task use**:  keep the `Adapter` directly and open streams with
//!   [`crate::stream::AdapterStream::connect`].
//! - **Multi-task use**: call [`Adapter::to_async_handle`] to move the adapter
//!   into a background task and obtain an [`crate::handle::AdapterHandle`] that
//!   can be shared across threads.
//!
//! See the [crate-level documentation](crate) for a full comparison.

use std::{
    collections::{HashMap, VecDeque},
    io::ErrorKind,
    net::IpAddr,
    sync::Arc,
};

#[cfg(feature = "pcap")]
use std::path::Path;

use crate::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tracing::{debug, trace, warn};

use crate::packets::{Ipv4Packet, Ipv6Packet, ProtocolNumber, TcpFlags, TcpPacket, UdpPacket};
use crate::{PcapLog, ReadWrite, packets::IpParseError};

/// A received UDP datagram, addressed from `peer_ip:source_port` to the local
/// `destination_port`. UDP is connectionless, so there is no socket state
/// beyond the set of bound local ports.
#[derive(Debug, Clone)]
pub struct UdpDatagram {
    pub source_port: u16,
    pub destination_port: u16,
    pub data: Vec<u8>,
}

/// The peer has ACKed every byte written to a connection up to
/// some point ([`crate::handle::AckProbe::acked`]).
#[derive(Debug, Clone, Copy)]
pub struct Acked {
    /// When the ACK covering those bytes arrived; the request's own time if
    /// they were already ACKed when it came.
    pub at: Instant,
    pub counts: Counts,
}

/// A connection's delivery counters since it opened
/// ([`crate::handle::AckProbe::counts`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counts {
    /// Segments re-sent after the RTO.
    pub retransmits: u32,
    /// Segments re-sent on a third duplicate ACK.
    pub fast_retransmits: u32,
    /// Bare ACKs that repeated the oldest unACKed sequence number.
    pub dup_acks: u32,
}

impl Counts {
    /// What happened between `base` and `self`.
    pub fn since(self, base: Counts) -> Counts {
        Counts {
            retransmits: self.retransmits.saturating_sub(base.retransmits),
            fast_retransmits: self.fast_retransmits.saturating_sub(base.fast_retransmits),
            dup_acks: self.dup_acks.saturating_sub(base.dup_acks),
        }
    }
}

/// Maximum number of retransmission attempts before a connection is killed.
const MAX_RETRIES: u32 = 5;

/// Duplicate ACKs that re-send the head segment (RFC 5681 fast retransmit).
const DUP_ACK_THRESHOLD: u8 = 3;

/// Initial retransmission timeout in milliseconds (RFC 6298 §2.1).
const INITIAL_RTO_MS: u64 = 1_000;

/// Lower bound on estimated RTO in milliseconds.
const MIN_RTO_MS: u64 = 200;

/// Upper bound on RTO and exponential backoff in milliseconds (RFC 6298 §2.5).
const MAX_RTO_MS: u64 = 60_000;

/// Clock granularity `G` in milliseconds (RFC 6298 §2.3), matching the 1 ms tick.
const CLOCK_GRANULARITY_MS: f64 = 1.0;

const OUR_WSCALE: u8 = 8;

// A connection is only killed for retransmission timeout when
// the peer has also been silent this long. While the peer keeps ACKing (e.g.
// a zero/full receive window while it processes a bulk upload) we keep
// retransmitting the head, as TCP's persist behaviour would, instead of
// giving up after MAX_RETRIES (~12.6 s).
const PEER_SILENT_KILL: std::time::Duration = std::time::Duration::from_secs(30);

const SYN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

fn rto_with_backoff(base_rto_ms: u64, retries: u32) -> std::time::Duration {
    let ms = base_rto_ms
        .min(MAX_RTO_MS)
        .checked_shl(retries.min(6))
        .unwrap_or(MAX_RTO_MS)
        .min(MAX_RTO_MS);
    std::time::Duration::from_millis(ms)
}

/// Process-wide counters for diagnosing bulk transfers.
pub mod diag {
    use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
    pub static SENT_BYTES: AtomicU64 = AtomicU64::new(0);
    pub static ACKED_BYTES: AtomicU64 = AtomicU64::new(0);
    pub static RETRANSMITS: AtomicU64 = AtomicU64::new(0);
    pub static FAST_RETRANSMITS: AtomicU64 = AtomicU64::new(0);
    pub static ZERO_WINDOW_ACKS: AtomicU64 = AtomicU64::new(0);
    pub static PERSISTED: AtomicU64 = AtomicU64::new(0);
    pub static RX_SEGS: AtomicU64 = AtomicU64::new(0);
    pub static RX_PARSE_ERRS: AtomicU64 = AtomicU64::new(0);
    pub static RX_DUP_ACKS: AtomicU64 = AtomicU64::new(0);
    pub static RX_UNKNOWN_PORT: AtomicU64 = AtomicU64::new(0);
    /// Inbound UDP datagrams and their payload bytes (the display stream's RTP).
    pub static RX_UDP_DGRAMS: AtomicU64 = AtomicU64::new(0);
    pub static RX_UDP_BYTES: AtomicU64 = AtomicU64::new(0);

    /// A log-only timeline of one watched connection, to tell a peer that is slow to answer
    /// from a transport that stalls. Each record carries the process-wide counters at that moment, so the reader can
    /// see what else (other TCP segments, UDP video) arrived between two records. Bounded; recording never blocks or
    /// changes what is sent.
    pub mod watch {
        use std::sync::Mutex;
        use std::sync::atomic::Ordering::Relaxed;

        use crate::time::Instant;

        /// At most this many records per armed window; later ones are only counted.
        pub const MAX_RECORDS: usize = 4096;

        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Kind {
            /// The window was armed (the request is about to go out).
            Armed,
            /// A segment carrying data from the peer.
            RxData,
            /// A segment from the peer with no data (an ACK or window update).
            RxAck,
            /// A data segment we sent.
            TxData,
            /// A pure ACK we sent.
            TxAck,
        }

        #[derive(Debug, Clone, Copy)]
        pub struct Record {
            pub kind: Kind,
            /// ms since the window was armed.
            pub ms: f64,
            /// Payload bytes of this segment.
            pub len: u32,
            /// Our bytes sent and not yet ACKed on the watched connection, after this segment.
            pub in_flight: u32,
            /// The peer's advertised receive window, after this segment.
            pub peer_window: u32,
            /// Process-wide totals at this moment: TCP segments received (all ports), UDP datagrams and bytes received.
            pub rx_segs: u64,
            pub udp_dgrams: u64,
            pub udp_bytes: u64,
        }

        #[derive(Debug, Default)]
        pub struct Window {
            pub port: u16,
            pub records: Vec<Record>,
            /// Records not kept past MAX_RECORDS.
            pub dropped: u64,
        }

        struct Armed {
            at: Instant,
            w: Window,
        }

        static WIN: Mutex<Option<Armed>> = Mutex::new(None);

        /// Start a new window on `port`, discarding any previous one.
        pub fn arm(port: u16) {
            let mut w = Window { port, ..Default::default() };
            w.records.push(snap(Kind::Armed, 0.0, 0, 0, 0));
            if let Ok(mut g) = WIN.lock() {
                *g = Some(Armed { at: Instant::now(), w });
            }
        }

        /// End the window and return it.
        pub fn take() -> Option<Window> {
            WIN.lock().ok().and_then(|mut g| g.take()).map(|a| a.w)
        }

        pub(crate) fn note(port: u16, kind: Kind, len: usize, in_flight: usize, peer_window: u32) {
            let Ok(mut g) = WIN.lock() else { return };
            let Some(a) = g.as_mut() else { return };
            if a.w.port != port {
                return;
            }
            if a.w.records.len() >= MAX_RECORDS {
                a.w.dropped += 1;
                return;
            }
            let ms = a.at.elapsed().as_secs_f64() * 1000.0;
            a.w.records.push(snap(kind, ms, len as u32, in_flight as u32, peer_window));
        }

        fn snap(kind: Kind, ms: f64, len: u32, in_flight: u32, peer_window: u32) -> Record {
            Record {
                kind,
                ms,
                len,
                in_flight,
                peer_window,
                rx_segs: super::RX_SEGS.load(Relaxed),
                udp_dgrams: super::RX_UDP_DGRAMS.load(Relaxed),
                udp_bytes: super::RX_UDP_BYTES.load(Relaxed),
            }
        }
    }
    /// (rx segments, parse errors, duplicate ACKs, segments for unknown ports)
    pub fn rx() -> (u64, u64, u64, u64) {
        (RX_SEGS.load(Relaxed), RX_PARSE_ERRS.load(Relaxed), RX_DUP_ACKS.load(Relaxed), RX_UNKNOWN_PORT.load(Relaxed))
    }
    /// (sent, acked, retransmits, zero-window ACKs, kills avoided)
    pub fn snapshot() -> (u64, u64, u64, u64, u64) {
        (SENT_BYTES.load(Relaxed), ACKED_BYTES.load(Relaxed), RETRANSMITS.load(Relaxed),
         ZERO_WINDOW_ACKS.load(Relaxed), PERSISTED.load(Relaxed))
    }
    /// Segments re-sent on a third duplicate ACK, not counted in `snapshot`'s retransmits.
    pub fn fast_retransmits() -> u64 {
        FAST_RETRANSMITS.load(Relaxed)
    }
}

/// Default cap on bytes in flight per connection, in bytes. Overridden via
/// [`Adapter::set_send_window`].
const DEFAULT_SEND_WINDOW: usize = 1 << 20; // 1 MiB

// ---------------------------------------------------------------------------
// Unacknowledged segment tracking
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct UnackedSegment {
    seq: u32,
    data: Arc<[u8]>,
    sent_at: Instant,
    retries: u32,
    retransmitted: bool,
}

impl UnackedSegment {
    fn is_timed_out(&self, base_rto_ms: u64) -> bool {
        self.sent_at.elapsed() >= rto_with_backoff(base_rto_ms, self.retries)
    }
}

// ---------------------------------------------------------------------------
// Connection state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ConnectionState {
    /// Next sequence number we will send.
    seq: u32,
    /// Next sequence number we expect from the peer (= what we put in ACK field).
    ack: u32,
    host_port: u16,
    peer_port: u16,
    read_buffer: Vec<u8>,
    write_buffer: VecDeque<u8>,
    status: ConnectionStatus,
    /// Segments we have sent but not yet received an ACK for, in send order.
    unacked: VecDeque<UnackedSegment>,
    bytes_in_flight: usize,
    peer_window: u32,
    peer_wscale: Option<u8>,
    /// Last time any segment arrived on this connection.
    last_rx: Instant,
    /// This connection's delivery counters.
    counts: Counts,
    /// Duplicate ACKs of the head segment since the ACK last advanced.
    dup_acks: u8,
    syn_started: Instant,
    last_syn: Instant,
    syn_retries: u32,
    srtt_ms: Option<f64>,
    rttvar_ms: f64,
    rto_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum ConnectionStatus {
    WaitingForSyn,
    Connected,
    Error(ErrorKind),
}

impl ConnectionState {
    fn new(host_port: u16, peer_port: u16) -> Self {
        Self {
            seq: rand::random(),
            ack: 0,
            host_port,
            peer_port,
            read_buffer: Vec::new(),
            write_buffer: VecDeque::new(),
            status: ConnectionStatus::WaitingForSyn,
            unacked: VecDeque::new(),
            bytes_in_flight: 0,
            peer_window: 0,
            peer_wscale: None,
            last_rx: Instant::now(),
            counts: Counts::default(),
            dup_acks: 0,
            syn_started: Instant::now(),
            last_syn: Instant::now(),
            syn_retries: 0,
            srtt_ms: None,
            rttvar_ms: 0.0,
            rto_ms: INITIAL_RTO_MS,
        }
    }

    fn record_rtt(&mut self, sample: std::time::Duration) {
        let r = sample.as_secs_f64() * 1_000.0;
        if !r.is_finite() || r < 0.0 {
            return;
        }
        let srtt = match self.srtt_ms {
            None => {
                self.rttvar_ms = r / 2.0;
                r
            }
            Some(prev_srtt) => {
                self.rttvar_ms = 0.75 * self.rttvar_ms + 0.25 * (prev_srtt - r).abs();
                0.875 * prev_srtt + 0.125 * r
            }
        };
        self.srtt_ms = Some(srtt);
        let raw_rto = srtt + (4.0 * self.rttvar_ms).max(CLOCK_GRANULARITY_MS);
        self.rto_ms = raw_rto.ceil().clamp(MIN_RTO_MS as f64, MAX_RTO_MS as f64) as u64;
    }

    fn rto_for_retries(&self, retries: u32) -> std::time::Duration {
        rto_with_backoff(self.rto_ms, retries)
    }

    fn snd_una(&self) -> u32 {
        self.unacked.front().map_or(self.seq, |s| s.seq)
    }

    fn acked(&self) -> Acked {
        Acked {
            at: Instant::now(),
            counts: self.counts,
        }
    }
}

// ---------------------------------------------------------------------------
// Sequence number helpers (wrapping arithmetic)
// ---------------------------------------------------------------------------

/// Returns true if `a < b` in TCP sequence-number space.
#[inline]
fn seq_lt(a: u32, b: u32) -> bool {
    (b.wrapping_sub(a) as i32) > 0
}

/// Returns true if `a <= b` in TCP sequence-number space.
#[inline]
fn seq_lte(a: u32, b: u32) -> bool {
    (b.wrapping_sub(a) as i32) >= 0
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

/// A userspace TCP stack backed by an arbitrary [`crate::ReadWrite`] transport.
///
/// `Adapter` drives the TCP state machine: it sends and receives raw IPv4/IPv6
/// packets over `peer`, maintains per-connection state, and implements
/// stop-and-wait retransmission.
///
/// # Lifecycle
///
/// 1. Construct with [`Adapter::new`], supplying the framed transport and the
///    local/remote IP addresses.
/// 2. Open connections with [`crate::stream::AdapterStream::connect`] **or** call
///    [`Adapter::to_async_handle`] to get a thread-safe [`crate::handle::AdapterHandle`].
/// 3. Optionally enable PCAP logging with [`Adapter::pcap`].
///
/// See the [crate-level documentation](crate) for a full comparison of both
/// usage patterns.
/// Default MSS: IPv6 min MTU (1280) minus headers.
const DEFAULT_MSS: usize = 1280 - 40 - 20;

#[derive(Debug)]
pub struct Adapter {
    peer: Box<dyn ReadWrite>,
    host_ip: IpAddr,
    peer_ip: IpAddr,
    states: HashMap<u16, ConnectionState>,
    dropped: Vec<u16>,
    read_buf: [u8; 65536],
    bytes_in_buf: usize,
    pcap: Option<PcapLog>,
    /// Maximum Segment Size for TCP data (payload only, no headers).
    mss: usize,
    send_window: usize,
    udp_sockets: HashMap<u16, VecDeque<UdpDatagram>>,
    /// IP packets waiting to be written to `peer`, oldest first. Writes go
    /// through here because the adapter's futures are raced in `select!`s and
    /// may be dropped at any await: a cancelled `write_all` would leave a
    /// partial IP packet on the transport and desync the peer's framing.
    outbox: VecDeque<Vec<u8>>,
    /// How much of `outbox.front()` has already been written.
    outbox_offset: usize,
    /// (host port, sequence number, waiter) for each
    /// [`Adapter::notify_acked`] whose bytes the peer has not ACKed yet.
    ack_waiters: Vec<(u16, u32, tokio::sync::oneshot::Sender<Acked>)>,
}

impl Adapter {
    pub fn new(peer: Box<dyn ReadWrite>, host_ip: IpAddr, peer_ip: IpAddr) -> Self {
        Self {
            peer,
            host_ip,
            peer_ip,
            states: HashMap::new(),
            dropped: Vec::new(),
            read_buf: [0u8; 65536],
            bytes_in_buf: 0,
            pcap: None,
            mss: DEFAULT_MSS,
            send_window: DEFAULT_SEND_WINDOW,
            udp_sockets: HashMap::new(),
            outbox: VecDeque::new(),
            outbox_offset: 0,
            ack_waiters: Vec::new(),
        }
    }

    /// Set the Maximum Segment Size (MSS) for outbound TCP segments.
    ///
    /// This should be `MTU - 40 (IPv6 header) - 20 (TCP header)` for the
    /// tunnel you are using. Defaults to 1220 (based on IPv6 min MTU 1280).
    pub fn set_mss(&mut self, mss: usize) -> &mut Self {
        self.mss = mss;
        self
    }

    pub fn set_send_window(&mut self, window: usize) -> &mut Self {
        self.send_window = window;
        self
    }

    /// The local (host) IP address of this tunnel endpoint.
    pub fn host_ip(&self) -> IpAddr {
        self.host_ip
    }

    /// The remote (peer/device) IP address of this tunnel endpoint.
    pub fn peer_ip(&self) -> IpAddr {
        self.peer_ip
    }

    /// Wraps this adapter in a thread-safe handle.
    pub fn to_async_handle(self) -> crate::handle::AdapterHandle {
        crate::handle::AdapterHandle::new(self)
    }

    // -----------------------------------------------------------------------
    // Public API
    // -----------------------------------------------------------------------

    pub(crate) async fn connect(&mut self, port: u16) -> Result<u16, std::io::Error> {
        let host_port = self.begin_connect(port).await?;
        loop {
            if let Some(outcome) = self.connect_outcome(host_port) {
                return outcome.map(|()| host_port);
            }
            self.process_tcp_packet().await?;
        }
    }

    pub(crate) async fn begin_connect(&mut self, port: u16) -> Result<u16, std::io::Error> {
        let host_port = loop {
            let p: u16 = rand::random();
            if !self.states.contains_key(&p) {
                break p;
            }
        };
        self.states
            .insert(host_port, ConnectionState::new(host_port, port));
        if let Err(e) = self.send_syn(host_port).await {
            self.states.remove(&host_port);
            return Err(e);
        }
        Ok(host_port)
    }

    pub(crate) fn connect_outcome(&mut self, host_port: u16) -> Option<Result<(), std::io::Error>> {
        match self.states.get(&host_port).map(|s| s.status.clone()) {
            Some(ConnectionStatus::WaitingForSyn) => None,
            Some(ConnectionStatus::Connected) => Some(Ok(())),
            Some(ConnectionStatus::Error(e)) => {
                self.states.remove(&host_port);
                Some(Err(std::io::Error::new(e, "failed to connect")))
            }
            None => Some(Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            ))),
        }
    }

    #[cfg(feature = "pcap")]
    pub async fn pcap(&mut self, path: impl AsRef<Path>) -> Result<(), std::io::Error> {
        let mut file = tokio::fs::File::create(path).await?;
        file.write_all(&0xa1b2c3d4_u32.to_le_bytes()).await?;
        file.write_all(&2_u16.to_le_bytes()).await?;
        file.write_all(&4_u16.to_le_bytes()).await?;
        file.write_all(&0_i32.to_le_bytes()).await?;
        file.write_all(&0_u32.to_le_bytes()).await?;
        file.write_all(&(u16::MAX as u32).to_le_bytes()).await?;
        file.write_all(&101_u32.to_le_bytes()).await?;
        self.pcap = Some(std::sync::Arc::new(tokio::sync::Mutex::new(file)));
        Ok(())
    }

    pub(crate) async fn close(&mut self, host_port: u16) -> Result<(), std::io::Error> {
        self.ack_waiters.retain(|(hp, _, _)| *hp != host_port);
        if let Some(state) = self.states.remove(&host_port) {
            let (seq, flags) = if state.status == ConnectionStatus::WaitingForSyn {
                (
                    state.seq.wrapping_add(1),
                    TcpFlags {
                        rst: true,
                        ..Default::default()
                    },
                )
            } else {
                (
                    state.seq,
                    TcpFlags {
                        fin: true,
                        ack: true,
                        ..Default::default()
                    },
                )
            };
            let tcp = TcpPacket::create(
                self.host_ip,
                self.peer_ip,
                state.host_port,
                state.peer_port,
                seq,
                state.ack,
                flags,
                u16::MAX - 1,
                &[],
                &[],
            );
            let ip = self.ip_wrap(&tcp);
            self.log_packet(&ip)?;
            self.send_packet(ip).await?;
            Ok(())
        } else {
            Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            ))
        }
    }

    /// Send on `tx` once the peer has ACKed every byte queued
    /// on `host_port` so far. An unknown connection drops `tx`, and so does
    /// closing the connection before the ACK.
    pub(crate) fn notify_acked(&mut self, host_port: u16, tx: tokio::sync::oneshot::Sender<Acked>) {
        let Some(state) = self.states.get(&host_port) else {
            return;
        };
        let end = state.seq.wrapping_add(state.write_buffer.len() as u32);
        if seq_lte(end, state.snd_una()) {
            let _ = tx.send(state.acked());
        } else {
            self.ack_waiters.retain(|(_, _, w)| !w.is_closed());
            self.ack_waiters.push((host_port, end, tx));
        }
    }

    pub(crate) fn counts(&self, host_port: u16) -> Option<Counts> {
        self.states.get(&host_port).map(|s| s.counts)
    }

    pub(crate) fn connection_drop(&mut self, host_port: u16) {
        self.dropped.push(host_port);
    }

    pub(crate) fn queue_send(
        &mut self,
        payload: &[u8],
        host_port: u16,
    ) -> Result<(), std::io::Error> {
        match self.states.get_mut(&host_port) {
            Some(s) => {
                s.write_buffer.extend(payload.iter().copied());
                Ok(())
            }
            None => Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            )),
        }
    }

    pub(crate) fn uncache(
        &mut self,
        to_copy: usize,
        host_port: u16,
    ) -> Result<Vec<u8>, std::io::Error> {
        match self.states.get_mut(&host_port) {
            Some(s) => {
                let n = to_copy.min(s.read_buffer.len());
                let out = s.read_buffer[..n].to_vec();
                s.read_buffer.drain(..n);
                Ok(out)
            }
            None => Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            )),
        }
    }

    pub(crate) fn uncache_all(&mut self, host_port: u16) -> Result<Vec<u8>, std::io::Error> {
        match self.states.get_mut(&host_port) {
            Some(s) => {
                let out = std::mem::take(&mut s.read_buffer);
                Ok(out)
            }
            None => Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            )),
        }
    }

    pub(crate) fn cache_read(
        &mut self,
        payload: &[u8],
        host_port: u16,
    ) -> Result<(), std::io::Error> {
        match self.states.get_mut(&host_port) {
            Some(s) => {
                s.read_buffer.extend_from_slice(payload);
                Ok(())
            }
            None => Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            )),
        }
    }

    pub(crate) fn get_status(&self, host_port: u16) -> Result<ConnectionStatus, std::io::Error> {
        match self.states.get(&host_port) {
            Some(s) => Ok(s.status.clone()),
            None => Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            )),
        }
    }

    pub(crate) async fn recv(&mut self, host_port: u16) -> Result<Vec<u8>, std::io::Error> {
        loop {
            if let Some(state) = self.states.get_mut(&host_port) {
                if !state.read_buffer.is_empty() {
                    return Ok(std::mem::take(&mut state.read_buffer));
                }
                if let ConnectionStatus::Error(e) = state.status {
                    return Err(std::io::Error::new(e, "socket io error"));
                }
            } else {
                return Err(std::io::Error::new(
                    ErrorKind::NotConnected,
                    "not connected",
                ));
            }
            self.process_tcp_packet().await?;
        }
    }

    /// Queue an IP packet and write out as much of the outbox as possible.
    async fn send_packet(&mut self, ip: Vec<u8>) -> Result<(), std::io::Error> {
        self.outbox.push_back(ip);
        self.flush_outbox().await
    }

    /// Write queued packets to the transport. Cancel safe: each `write` either
    /// completes and is recorded in `outbox_offset`, or writes nothing.
    async fn flush_outbox(&mut self) -> Result<(), std::io::Error> {
        if self.outbox.is_empty() {
            return Ok(());
        }
        while let Some(packet) = self.outbox.front() {
            let n = self.peer.write(&packet[self.outbox_offset..]).await?;
            if n == 0 {
                return Err(std::io::Error::new(
                    ErrorKind::WriteZero,
                    "transport accepted no bytes",
                ));
            }
            self.outbox_offset += n;
            if self.outbox_offset == packet.len() {
                self.outbox.pop_front();
                self.outbox_offset = 0;
            }
        }
        self.peer.flush().await
    }

    // -----------------------------------------------------------------------
    // Flush / retransmit
    // -----------------------------------------------------------------------

    /// Returns true if any connection has unacked segments in flight, pending write-buffer bytes,
    /// or connections waiting for SYN-ACK.
    #[inline]
    pub(crate) fn has_pending_work(&self) -> bool {
        !self.dropped.is_empty()
            || !self.outbox.is_empty()
            || self.states.values().any(|s| {
                !s.unacked.is_empty()
                    || !s.write_buffer.is_empty()
                    || matches!(s.status, ConnectionStatus::WaitingForSyn)
            })
    }

    /// Drain pending write-buffer data into outbound segments, up to the
    /// effective send window (`min(send_window, peer_window)`), then check
    /// for timed-out retransmissions.
    pub(crate) async fn write_buffer_flush(&mut self) -> Result<(), std::io::Error> {
        // Finish writing anything a cancelled flush left behind first.
        self.flush_outbox().await?;
        // Check retransmissions first so a timed-out connection is marked before
        // we attempt to send new data on it.
        self.check_retransmissions().await?;

        let host_ports: Vec<u16> = self.states.keys().cloned().collect();
        for hp in host_ports {
            // Inner loop: keep peeling off MSS-sized chunks until either the
            // write buffer is empty or the window is full.
            loop {
                let chunk: Arc<[u8]> = {
                    let Some(state) = self.states.get(&hp) else {
                        break;
                    };
                    if state.write_buffer.is_empty() {
                        break;
                    }
                    let cap = self.send_window.min(state.peer_window as usize);
                    if state.bytes_in_flight >= cap {
                        break;
                    }
                    let remaining = cap - state.bytes_in_flight;
                    let n = state.write_buffer.len().min(self.mss).min(remaining);
                    if n == 0 {
                        break;
                    }
                    let v: Vec<u8> = state.write_buffer.iter().take(n).copied().collect();
                    Arc::from(v)
                };

                let chunk_len = chunk.len();
                if self.psh(chunk, hp).await.is_err() {
                    break;
                }
                if let Some(state) = self.states.get_mut(&hp) {
                    state.write_buffer.drain(..chunk_len);
                }
            }
        }

        // Reap connections that were dropped while we had the lock.
        let dropped: Vec<u16> = self.dropped.drain(..).collect();
        for hp in dropped {
            if self.states.contains_key(&hp) {
                self.close(hp).await.ok();
            }
        }

        Ok(())
    }

    /// Check every connection for timed-out unacked segments. Retransmit the
    /// oldest in-flight segment with exponential back-off; kill the connection
    /// after MAX_RETRIES. Head-only retransmit suffices because TCP's
    /// cumulative ACK semantics cause the peer to ACK everything they have
    /// once the missing piece arrives.
    async fn check_retransmissions(&mut self) -> Result<(), std::io::Error> {
        let host_ports: Vec<u16> = self.states.keys().cloned().collect();

        for hp in host_ports {
            // Decide what to do before borrowing mutably.
            enum Action {
                Kill,
                Retransmit { seq: u32, data: Arc<[u8]> },
                ResendSyn,
                None,
            }

            let action = match self.states.get(&hp) {
                Some(state) if state.status == ConnectionStatus::WaitingForSyn => {
                    if state.syn_started.elapsed() >= SYN_TIMEOUT {
                        Action::Kill
                    } else if state.last_syn.elapsed() >= state.rto_for_retries(state.syn_retries) {
                        Action::ResendSyn
                    } else {
                        Action::None
                    }
                }
                Some(state) => match state.unacked.front() {
                    Some(seg) if seg.is_timed_out(state.rto_ms) => {
                        if seg.retries >= MAX_RETRIES && state.last_rx.elapsed() >= PEER_SILENT_KILL {
                            Action::Kill
                        } else {
                            Action::Retransmit {
                                seq: seg.seq,
                                data: seg.data.clone(),
                            }
                        }
                    }
                    _ => Action::None,
                },
                None => Action::None,
            };

            match action {
                Action::Kill => {
                    warn!("hp={hp} timed out; closing");
                    if let Some(state) = self.states.get_mut(&hp) {
                        state.status = ConnectionStatus::Error(ErrorKind::TimedOut);
                        // Nothing will be sent on this connection again. Leaving the
                        // segments queued would kill it again on every check and keep
                        // reporting pending work forever.
                        state.unacked.clear();
                        state.bytes_in_flight = 0;
                        state.write_buffer.clear();
                    }
                }
                Action::Retransmit { seq, data } => {
                    debug!("retransmitting {} bytes for hp={hp}", data.len());
                    diag::RETRANSMITS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);

                    // Bump retry counter before the await so it's visible even if we're cancelled.
                    if let Some(state) = self.states.get_mut(&hp)
                        && let Some(seg) = state.unacked.front_mut()
                    {
                        if seg.retries >= MAX_RETRIES {
                            diag::PERSISTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        }
                        seg.retries = (seg.retries + 1).min(MAX_RETRIES);
                        seg.sent_at = Instant::now();
                        seg.retransmitted = true;
                        state.counts.retransmits += 1;
                    }

                    self.resend(hp, seq, &data).await?;
                }
                Action::ResendSyn => {
                    debug!("retransmitting SYN for hp={hp}");
                    if let Some(state) = self.states.get_mut(&hp) {
                        state.syn_retries += 1;
                        state.last_syn = Instant::now();
                    }
                    self.send_syn(hp).await?;
                }
                Action::None => {}
            }
        }

        Ok(())
    }

    async fn resend(&mut self, hp: u16, seq: u32, data: &[u8]) -> Result<(), std::io::Error> {
        let Some(state) = self.states.get(&hp) else {
            return Ok(());
        };
        let tcp = TcpPacket::create(
            self.host_ip,
            self.peer_ip,
            state.host_port,
            state.peer_port,
            seq,
            state.ack,
            TcpFlags {
                psh: true,
                ack: true,
                ..Default::default()
            },
            u16::MAX - 1,
            &[],
            data,
        );
        let ip = self.ip_wrap(&tcp);
        self.log_packet(&ip)?;
        self.send_packet(ip).await
    }

    // -----------------------------------------------------------------------
    // Packet processing
    // -----------------------------------------------------------------------

    pub(crate) async fn process_tcp_packet(&mut self) -> Result<(), std::io::Error> {
        tokio::select! {
            ip_packet = self.read_ip_packet() => {
                let (protocol, payload) = ip_packet?;
                match protocol {
                    p if p == ProtocolNumber::Tcp as u8 => {
                        self.process_tcp_packet_from_payload(&payload).await
                    }
                    p if p == ProtocolNumber::Udp as u8 => {
                        self.process_udp_packet(&payload);
                        Ok(())
                    }
                    _ => Ok(()),
                }
            }
            // Short timeout so retransmissions fire in the AdapterStream case
            // (the AdapterHandle has a 1ms tick that calls write_buffer_flush directly).
            _ = crate::time::sleep(std::time::Duration::from_millis(500)) => {
                self.check_retransmissions().await
            }
        }
    }

    /// Parse an inbound UDP datagram and queue it if its destination port is
    /// bound
    fn process_udp_packet(&mut self, payload: &[u8]) {
        let udp = match UdpPacket::parse(payload) {
            Ok(u) => u,
            Err(_) => return,
        };
        diag::RX_UDP_DGRAMS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        diag::RX_UDP_BYTES.fetch_add(udp.payload.len() as u64, std::sync::atomic::Ordering::Relaxed);
        if let Some(queue) = self.udp_sockets.get_mut(&udp.destination_port) {
            trace!(
                "udp {} bytes -> local port {}",
                udp.payload.len(),
                udp.destination_port
            );
            queue.push_back(UdpDatagram {
                source_port: udp.source_port,
                destination_port: udp.destination_port,
                data: udp.payload,
            });
        }
    }

    /// Bind a local UDP port so inbound datagrams to it are queued
    pub(crate) fn bind_udp(&mut self, port: u16) -> u16 {
        let port = if port == 0 {
            loop {
                let p: u16 = rand::random();
                if p >= 1024 && !self.udp_sockets.contains_key(&p) {
                    break p;
                }
            }
        } else {
            port
        };
        self.udp_sockets.entry(port).or_default();
        port
    }

    pub(crate) fn unbind_udp(&mut self, port: u16) {
        self.udp_sockets.remove(&port);
    }

    /// Send a UDP datagram from `source_port` to the peer's `destination_port`.
    pub(crate) async fn send_udp(
        &mut self,
        source_port: u16,
        destination_port: u16,
        data: &[u8],
    ) -> Result<(), std::io::Error> {
        let udp = UdpPacket::create(
            self.host_ip,
            self.peer_ip,
            source_port,
            destination_port,
            data,
        );
        let ip = self.ip_wrap_proto(&udp, ProtocolNumber::Udp);
        self.log_packet(&ip)?;
        self.send_packet(ip).await
    }

    /// Drain all queued inbound UDP datagrams across every bound port.
    pub(crate) fn udp_drain(&mut self) -> Vec<UdpDatagram> {
        let mut out = Vec::new();
        for queue in self.udp_sockets.values_mut() {
            out.extend(queue.drain(..));
        }
        out
    }

    pub(crate) async fn process_tcp_packet_from_payload(
        &mut self,
        payload: &[u8],
    ) -> Result<(), std::io::Error> {
        let res = match TcpPacket::parse(payload) {
            Ok(r) => r,
            Err(e) => {
                diag::RX_PARSE_ERRS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                return Err(e);
            }
        };
        let mut ack_me = None;
        let mut fast_retransmit = None;
        if !self.states.contains_key(&res.destination_port) {
            diag::RX_UNKNOWN_PORT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }

        if let Some(state) = self.states.get_mut(&res.destination_port) {
            diag::RX_SEGS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if res.flags.ack && res.payload.is_empty()
                && state.unacked.front().is_some_and(|f| f.seq == res.acknowledgment_number)
            {
                diag::RX_DUP_ACKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                state.counts.dup_acks += 1;
            }
            // ------------------------------------------------------------------
            // ACK processing: advance the unacked window.
            // The peer's acknowledgment_number is the next seq they expect from us,
            // so any segment with (seg.seq + seg.len) <= ack_num has been received.
            // ------------------------------------------------------------------
            state.last_rx = Instant::now();
            if res.flags.ack {
                if res.window_size == 0 {
                    diag::ZERO_WINDOW_ACKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                let ack_num = res.acknowledgment_number;
                let una = state.snd_una();
                if seq_lt(una, ack_num) {
                    state.dup_acks = 0;
                } else if ack_num == una
                    && res.payload.is_empty()
                    && !res.flags.syn
                    && !res.flags.fin
                    && !state.unacked.is_empty()
                    && (res.window_size as u32) << state.peer_wscale.unwrap_or(0) == state.peer_window
                {
                    state.dup_acks = state.dup_acks.saturating_add(1);
                    if state.dup_acks == DUP_ACK_THRESHOLD
                        && let Some(seg) = state.unacked.front_mut()
                    {
                        seg.sent_at = Instant::now();
                        seg.retransmitted = true;
                        state.counts.fast_retransmits += 1;
                        fast_retransmit = Some((seg.seq, seg.data.clone()));
                    }
                }
                let mut any_retransmitted = false;
                let mut newest_sent_at: Option<Instant> = None;
                while let Some(seg) = state.unacked.front() {
                    let seg_end = seg.seq.wrapping_add(seg.data.len() as u32);
                    if seq_lte(seg_end, ack_num) {
                        let popped = state.unacked.pop_front().unwrap();
                        any_retransmitted |= popped.retransmitted;
                        newest_sent_at = Some(popped.sent_at);
                        diag::ACKED_BYTES.fetch_add(popped.data.len() as u64, std::sync::atomic::Ordering::Relaxed);
                        state.bytes_in_flight =
                            state.bytes_in_flight.saturating_sub(popped.data.len());
                    } else {
                        break;
                    }
                }
                if !any_retransmitted && let Some(sent_at) = newest_sent_at {
                    state.record_rtt(sent_at.elapsed());
                }
                let (una, acked) = (state.snd_una(), state.acked());
                for (hp, end, tx) in std::mem::take(&mut self.ack_waiters) {
                    if tx.is_closed() {
                        continue;
                    }
                    if hp == res.destination_port && seq_lte(end, una) {
                        let _ = tx.send(acked);
                    } else {
                        self.ack_waiters.push((hp, end, tx));
                    }
                }
            }

            // Update peer's advertised receive window
            if !(res.flags.syn) {
                let shift = state.peer_wscale.unwrap_or(0);
                state.peer_window = (res.window_size as u32) << shift;
            }
            // Log-only timeline of a watched connection.
            diag::watch::note(
                res.destination_port,
                if res.payload.is_empty() { diag::watch::Kind::RxAck } else { diag::watch::Kind::RxData },
                res.payload.len(),
                state.bytes_in_flight,
                state.peer_window,
            );

            // ------------------------------------------------------------------
            // RST: hard close.
            // ------------------------------------------------------------------
            if res.flags.rst {
                warn!("RST on hp={}", res.destination_port);
                state.status = ConnectionStatus::Error(ErrorKind::ConnectionReset);
                return Ok(());
            }

            match state.status {
                ConnectionStatus::WaitingForSyn => {
                    // We expect a SYN-ACK.
                    if res.flags.syn && res.flags.ack {
                        if state.syn_retries == 0 {
                            state.record_rtt(state.syn_started.elapsed());
                        }
                        // SYN-ACK: peer's SYN consumes one seq number.
                        state.ack = res.sequence_number.wrapping_add(1);
                        // Our SYN consumed one sequence number on our side.
                        state.seq = state.seq.wrapping_add(1);
                        state.status = ConnectionStatus::Connected;
                        state.peer_wscale = crate::packets::parse_window_scale(&res.options);
                        let shift = state.peer_wscale.unwrap_or(0);
                        state.peer_window = (res.window_size as u32) << shift;
                        ack_me = Some(res.destination_port);
                    }
                    // Anything else while waiting for SYN-ACK is ignored.
                }

                ConnectionStatus::Connected => {
                    // ----------------------------------------------------------
                    // Keep-alive probe: seq == RCV.NXT - 1, no payload.
                    // Just re-ACK without changing state.
                    // ----------------------------------------------------------
                    let is_keepalive = res.payload.is_empty()
                        && !res.flags.fin
                        && res.sequence_number.wrapping_add(1) == state.ack;

                    let seg_end = res.sequence_number.wrapping_add(res.payload.len() as u32);

                    if is_keepalive {
                        debug!("keep-alive on hp={}", res.destination_port);
                        ack_me = Some(res.destination_port);
                    } else if !res.payload.is_empty() {
                        // ------------------------------------------------------
                        // Data segment: enforce in-order delivery.
                        // ------------------------------------------------------
                        if seq_lte(res.sequence_number, state.ack) && seq_lt(state.ack, seg_end) {
                            let skip = state.ack.wrapping_sub(res.sequence_number) as usize;
                            if skip > 0 {
                                debug!(
                                    "overlapping data seq={} expected={} hp={}",
                                    res.sequence_number, state.ack, res.destination_port
                                );
                            }
                            state.read_buffer.extend(&res.payload[skip..]);
                            state.ack = seg_end;
                        } else if seq_lt(res.sequence_number, state.ack) {
                            // Duplicate (already received): re-ACK, don't buffer.
                            debug!(
                                "duplicate data seq={} expected={} hp={}",
                                res.sequence_number, state.ack, res.destination_port
                            );
                        } else {
                            debug!(
                                "out-of-order seq={} expected={} hp={}",
                                res.sequence_number, state.ack, res.destination_port
                            );
                        }
                        ack_me = Some(res.destination_port);
                    }

                    if res.flags.fin {
                        if seg_end == state.ack {
                            state.ack = state.ack.wrapping_add(1);
                            state.status = ConnectionStatus::Error(ErrorKind::UnexpectedEof);
                        }
                        ack_me = Some(res.destination_port);
                    }
                }

                ConnectionStatus::Error(_) => {
                    // Connection is already dead; ignore everything.
                    trace!(
                        "packet received on errored connection hp={}",
                        res.destination_port
                    );
                }
            }
        }

        if let Some((seq, data)) = fast_retransmit {
            let hp = res.destination_port;
            debug!("fast retransmit of {} bytes for hp={hp}", data.len());
            diag::FAST_RETRANSMITS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            self.resend(hp, seq, &data).await?;
        }
        if let Some(hp) = ack_me {
            self.ack(hp).await?;
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Low-level send helpers
    // -----------------------------------------------------------------------

    async fn send_syn(&mut self, host_port: u16) -> Result<(), std::io::Error> {
        let Some(state) = self.states.get(&host_port) else {
            return Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            ));
        };
        // Advertise window scaling so the peer can scale its window field.
        let wscale = crate::packets::window_scale_option(OUR_WSCALE);
        let tcp = TcpPacket::create(
            self.host_ip,
            self.peer_ip,
            state.host_port,
            state.peer_port,
            state.seq,
            0,
            TcpFlags {
                syn: true,
                ..Default::default()
            },
            u16::MAX - 1,
            &wscale,
            &[],
        );
        let ip = self.ip_wrap(&tcp);
        self.log_packet(&ip)?;
        self.send_packet(ip).await
    }

    async fn ack(&mut self, host_port: u16) -> Result<(), std::io::Error> {
        let Some(state) = self.states.get(&host_port) else {
            return Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            ));
        };
        let tcp = TcpPacket::create(
            self.host_ip,
            self.peer_ip,
            state.host_port,
            state.peer_port,
            state.seq,
            state.ack,
            TcpFlags {
                ack: true,
                ..Default::default()
            },
            u16::MAX - 1,
            &[],
            &[],
        );
        let ip = self.ip_wrap(&tcp);
        diag::watch::note(host_port, diag::watch::Kind::TxAck, 0, state.bytes_in_flight, state.peer_window);
        let _ = state;
        self.log_packet(&ip)?;
        self.send_packet(ip).await
    }

    /// Send a PSH segment and record it in the unacked queue.
    async fn psh(&mut self, data: Arc<[u8]>, host_port: u16) -> Result<(), std::io::Error> {
        let Some(state) = self.states.get(&host_port) else {
            return Err(std::io::Error::new(
                ErrorKind::NotConnected,
                "not connected",
            ));
        };
        if let ConnectionStatus::Error(e) = state.status {
            return Err(std::io::Error::new(e, "socket error"));
        }
        trace!("psh {} bytes on hp={host_port}", data.len());
        let seq = state.seq;
        let tcp = TcpPacket::create(
            self.host_ip,
            self.peer_ip,
            state.host_port,
            state.peer_port,
            seq,
            state.ack,
            TcpFlags {
                psh: true,
                ack: true,
                ..Default::default()
            },
            u16::MAX - 1,
            &[],
            &data,
        );
        let ip = self.ip_wrap(&tcp);
        let _ = state;

        // Record the segment before the await: the packet is queued either way, so
        // a cancelled flush must not leave it to be sent again under a stale seq.
        if let Some(state) = self.states.get_mut(&host_port) {
            let len = data.len();
            state.bytes_in_flight += len;
            diag::SENT_BYTES.fetch_add(len as u64, std::sync::atomic::Ordering::Relaxed);
            state.unacked.push_back(UnackedSegment {
                seq,
                data,
                sent_at: Instant::now(),
                retries: 0,
                retransmitted: false,
            });
            state.seq = state.seq.wrapping_add(len as u32);
            diag::watch::note(host_port, diag::watch::Kind::TxData, len, state.bytes_in_flight, state.peer_window);
        }

        self.log_packet(&ip)?;
        self.send_packet(ip).await
    }

    async fn read_ip_packet(&mut self) -> Result<(u8, Vec<u8>), std::io::Error> {
        self.write_buffer_flush().await?;
        loop {
            let parsed = match self.host_ip {
                IpAddr::V4(_) => Self::try_parse_v4(&self.read_buf[..self.bytes_in_buf]),
                IpAddr::V6(_) => {
                    match Ipv6Packet::parse(&self.read_buf[..self.bytes_in_buf], &self.pcap) {
                        IpParseError::Ok {
                            packet,
                            bytes_consumed,
                        } => IpParseError::Ok {
                            packet: (packet.next_header, packet.payload),
                            bytes_consumed,
                        },
                        IpParseError::NotEnough => IpParseError::NotEnough,
                        IpParseError::Invalid => IpParseError::Invalid,
                    }
                }
            };
            match parsed {
                IpParseError::Ok {
                    packet,
                    bytes_consumed,
                } => {
                    if let Some(pcap) = &self.pcap
                        && matches!(self.host_ip, IpAddr::V4(_))
                    {
                        crate::log_packet(pcap, &self.read_buf[..bytes_consumed]);
                    }

                    self.read_buf
                        .copy_within(bytes_consumed..self.bytes_in_buf, 0);
                    self.bytes_in_buf -= bytes_consumed;
                    return Ok(packet);
                }
                IpParseError::NotEnough => {}
                IpParseError::Invalid => {
                    let kind = if matches!(self.host_ip, IpAddr::V4(_)) {
                        "invalid IPv4 packet"
                    } else {
                        "invalid IPv6 packet"
                    };
                    return Err(std::io::Error::new(ErrorKind::InvalidData, kind));
                }
            }
            let n = self
                .peer
                .read(&mut self.read_buf[self.bytes_in_buf..])
                .await?;
            if n == 0 {
                return Err(std::io::Error::new(
                    ErrorKind::UnexpectedEof,
                    "transport closed",
                ));
            }
            self.bytes_in_buf += n;
        }
    }

    /// Inspect the buffer for a complete IPv4 packet. Returns `(protocol,
    /// payload)` and the number of bytes consumed.
    fn try_parse_v4(buf: &[u8]) -> IpParseError<(u8, Vec<u8>)> {
        if buf.len() < 20 {
            return IpParseError::NotEnough;
        }
        if (buf[0] >> 4) != 4 {
            return IpParseError::Invalid;
        }
        let ihl_bytes = ((buf[0] & 0x0F) as usize) * 4;
        let total_length = u16::from_be_bytes([buf[2], buf[3]]) as usize;
        if ihl_bytes < 20 || total_length < ihl_bytes {
            return IpParseError::Invalid;
        }
        if buf.len() < total_length {
            return IpParseError::NotEnough;
        }
        let packet = match Ipv4Packet::parse(&buf[..total_length]) {
            Some(p) => p,
            None => return IpParseError::Invalid,
        };
        IpParseError::Ok {
            packet: (packet.protocol, packet.payload),
            bytes_consumed: total_length,
        }
    }

    fn log_packet(&self, packet: &[u8]) -> Result<(), std::io::Error> {
        if let Some(file) = &self.pcap {
            crate::log_packet(file, packet);
        }
        Ok(())
    }

    fn ip_wrap(&self, packet: &[u8]) -> Vec<u8> {
        self.ip_wrap_proto(packet, ProtocolNumber::Tcp)
    }

    fn ip_wrap_proto(&self, packet: &[u8], protocol: ProtocolNumber) -> Vec<u8> {
        match (self.host_ip, self.peer_ip) {
            (IpAddr::V4(src), IpAddr::V4(dst)) => {
                Ipv4Packet::create(src, dst, protocol, 255, packet)
            }
            (IpAddr::V6(src), IpAddr::V6(dst)) => {
                Ipv6Packet::create(src, dst, protocol, 255, packet)
            }
            _ => panic!("host_ip and peer_ip must be the same IP version"),
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

