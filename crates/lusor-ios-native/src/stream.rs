//! CoreDevice display media stream: audio and video over `displayservice`,
//! an HEVC depacketizer, keyframe requests until the first keyframe, and RTCP
//! liveness every 2 s. HID requires this stream to stay live; access units and
//! [`crate::audio`] units go to optional sinks or are dropped.

use std::sync::Arc;
use std::sync::atomic::{AtomicU8, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use idevice::ReadWrite;
use idevice::RsdService;
use idevice::services::core_device::display_stream::{
    CallInfoBlob, DisplayServiceClient, HevcDepacketizer, RtpPacket, build_keyframe_request,
    build_liveness, build_screen_audio_offer, build_screen_video_offer,
    build_start_audio_parameters, build_start_video_parameters, is_rtcp,
};
use idevice::tcp::handle::UdpSocketHandle;
use tokio::task::JoinHandle;

use crate::audio::{AudioSink, Depacketizer};
use crate::{AuSink, Conn, Error, Result, tx};

/// One HEVC access unit (Annex-B).
#[derive(Debug, Clone)]
pub struct AccessUnit {
    /// Annex-B encoded HEVC access unit bytes.
    pub data: Vec<u8>,
    /// RTP timestamp of this access unit.
    pub rtp_timestamp: u32,
    /// Whether this access unit contains an IRAP keyframe NAL.
    pub keyframe: bool,
    /// Host timestamp when this unit's first packet arrived.
    pub received: Instant,
    /// True if an RTP sequence gap occurred before or during this unit.
    pub lost: bool,
}

#[derive(Clone, Default)]
pub(crate) struct Sinks {
    pub(crate) video: Option<Arc<AuSink>>,
    pub(crate) audio: Option<Arc<AudioSink>>,
}

pub(crate) struct Stream {
    client: DisplayServiceClient<Box<dyn ReadWrite>>,
    tasks: Vec<JoinHandle<()>>,
    keyframes: Arc<Keyframes>,
    /// Sockets, tunnel addresses, and sinks reused by [`Stream::restart_in_place`].
    audio: Arc<UdpSocketHandle>,
    video: Arc<UdpSocketHandle>,
    rx_ip: String,
    tx_ip: String,
    sinks: Sinks,
}

/// A key frame request that cannot be handed to the tunnel within this bound
/// (backpressure) is abandoned so it never blocks the session.
const FIR_SEND_TIMEOUT: Duration = Duration::from_secs(2);

/// What a key frame request (RTCP FIR) needs: the video socket, our SSRC,
/// the phone's (known from its first packet) and the FIR sequence number.
pub(crate) struct Keyframes {
    video: Arc<UdpSocketHandle>,
    ssrc: u32,
    peer: AtomicU32,
    seq: AtomicU8,
}

impl Keyframes {
    /// Whether the phone's first RTP packet has arrived.
    pub(crate) fn started(&self) -> bool {
        self.peer.load(Ordering::Acquire) != 0
    }

    pub(crate) async fn request(&self) -> bool {
        let peer = self.peer.load(Ordering::Acquire);
        if peer == 0 {
            return false;
        }
        let seq = self.seq.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
        let send = self.video.send_to(
            50001,
            build_keyframe_request(self.ssrc, "lusor-web", peer, &[], seq),
        );
        matches!(
            tokio::time::timeout(FIR_SEND_TIMEOUT, send).await,
            Ok(Ok(()))
        )
    }
}

impl Stream {
    /// This stream's key frame sender for out-of-band key frame requests
    /// ([`crate::KeyframeHandle`]).
    pub(crate) fn keyframes(&self) -> Arc<Keyframes> {
        self.keyframes.clone()
    }

    /// Stop this media stream and start a new one (opening with a key frame)
    /// over the same `displayservice` connection and sockets, avoiding a new
    /// connection inside a routed tunnel. Drains leftover datagrams before
    /// restarting.
    pub(crate) async fn restart_in_place(&mut self) -> Result<()> {
        for task in self.tasks.drain(..) {
            task.abort();
            let _ = task.await;
        }
        stop_in_place(&mut self.client).await?;
        for socket in [&self.audio, &self.video] {
            while let Ok(Ok(_)) = tokio::time::timeout(Duration::ZERO, socket.recv()).await {}
        }
        let (tasks, keyframes) = begin(
            &mut self.client,
            &self.audio,
            &self.video,
            &self.rx_ip,
            &self.tx_ip,
            &self.sinks,
        )
        .await?;
        self.tasks = tasks;
        self.keyframes = keyframes;
        Ok(())
    }

    /// Stop the tasks, then stopMediaStream (bounded to 3 s).
    /// Returns `true` when `stopMediaStream` succeeds cleanly.
    pub(crate) async fn stop(mut self) -> bool {
        for t in &self.tasks {
            t.abort();
        }
        matches!(
            tokio::time::timeout(Duration::from_secs(3), self.client.stop_media_stream()).await,
            Ok(Ok(_))
        )
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

/// How long an in-place restart waits for `stopMediaStream` before falling
/// back to a reconnect.
const STOP_IN_PLACE_TIMEOUT: Duration = Duration::from_millis(750);

async fn stop_in_place(client: &mut DisplayServiceClient<Box<dyn ReadWrite>>) -> Result<()> {
    match tokio::time::timeout(STOP_IN_PLACE_TIMEOUT, client.stop_media_stream()).await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => Err(tx("stopMediaStream")(e)),
        Err(_) => Err(Error::new(
            "transport",
            format!(
                "stopMediaStream: no answer in {} ms",
                STOP_IN_PLACE_TIMEOUT.as_millis()
            ),
        )),
    }
}

pub(crate) async fn start(conn: &mut Conn, sinks: Sinks) -> Result<Stream> {
    let (tcp, hs) = conn;
    let mut client = DisplayServiceClient::connect_rsd(tcp, hs)
        .await
        .map_err(tx("displayservice connect"))?;
    let io =
        |w: &'static str| move |e: std::io::Error| Error::new("transport", format!("{w}: {e}"));
    let audio = Arc::new(tcp.bind_udp(0).await.map_err(io("bind audio"))?);
    let video = Arc::new(tcp.bind_udp(0).await.map_err(io("bind video"))?);
    let rx_ip = tcp.host_ip().to_string();
    let tx_ip = tcp.peer_ip().to_string();
    let (tasks, keyframes) = begin(&mut client, &audio, &video, &rx_ip, &tx_ip, &sinks).await?;
    Ok(Stream {
        client,
        tasks,
        keyframes,
        audio,
        video,
        rx_ip,
        tx_ip,
        sinks,
    })
}

/// startMediaStream for audio and video on `client`, sent to `audio` and
/// `video`, then the tasks that receive them and keep the stream alive.
async fn begin(
    client: &mut DisplayServiceClient<Box<dyn ReadWrite>>,
    audio: &Arc<UdpSocketHandle>,
    video: &Arc<UdpSocketHandle>,
    rx_ip: &str,
    tx_ip: &str,
    sinks: &Sinks,
) -> Result<(Vec<JoinHandle<()>>, Arc<Keyframes>)> {
    const CLIENT_SUPPORTED_FEATURES: u64 = 140;
    let info = CallInfoBlob {
        call_id: 0,
        client_version: 1,
        device_type: "Mac17,7".into(),
        framework_version: "2205.3.1".into(),
        os_version: "25F71".into(),
        device_name: None,
        audio_device_uid: None,
    };
    let session = uuid::Uuid::new_v4();
    let acall = uuid::Uuid::new_v4().to_string().to_uppercase();
    let aoffer = build_screen_audio_offer(&acall, &info).map_err(tx("audio offer"))?;
    let ap = build_start_audio_parameters(
        rx_ip,
        audio.local_port(),
        tx_ip,
        50000,
        aoffer,
        CLIENT_SUPPORTED_FEATURES,
        session,
    );
    client
        .start_media_stream(ap)
        .await
        .map_err(tx("audio startMediaStream"))?;
    let vcall = uuid::Uuid::new_v4().to_string().to_uppercase();
    let ssrc = uuid::Uuid::new_v4().as_u128() as u32;
    let voffer = build_screen_video_offer(&vcall, &info, ssrc).map_err(tx("video offer"))?;
    let vp = build_start_video_parameters(
        rx_ip,
        video.local_port(),
        tx_ip,
        50001,
        voffer,
        CLIENT_SUPPORTED_FEATURES,
        1,
        session,
    );
    client
        .start_media_stream(vp)
        .await
        .map_err(tx("video startMediaStream"))?;

    let keyframes = Arc::new(Keyframes {
        video: video.clone(),
        ssrc,
        peer: AtomicU32::new(0),
        seq: AtomicU8::new(0),
    });
    let mut tasks = Vec::new();
    {
        let v = video.clone();
        let kf = keyframes.clone();
        let sink = sinks.video.clone();
        tasks.push(tokio::spawn(async move {
            let mut units = Units::new();
            let mut last_kf_req: Option<Instant> = None;
            let mut seen_key = false;
            let mut peer: Option<u32> = None;
            while let Ok(dg) = v.recv().await {
                let arrived = Instant::now();
                if is_rtcp(&dg.data) {
                    continue;
                }
                let Some(p) = RtpPacket::parse(&dg.data) else {
                    continue;
                };
                kf.peer.store(p.ssrc, Ordering::Release);
                if peer.is_some_and(|known| known != p.ssrc) {
                    units = Units::new();
                    last_kf_req = None;
                    seen_key = false;
                }
                peer = Some(p.ssrc);
                if !seen_key && last_kf_req.is_none_or(|t| t.elapsed() > Duration::from_secs(2)) {
                    last_kf_req = Some(Instant::now());
                    kf.request().await;
                }
                units.push(&p, arrived, |unit| {
                    seen_key |= unit.keyframe;
                    if let Some(s) = &sink {
                        s(unit);
                    }
                });
            }
            log::info!("video receiver ended");
        }));
    }
    {
        let audio = audio.clone();
        let sink = sinks.audio.clone();
        tasks.push(tokio::spawn(async move {
            let mut depacketizer = Depacketizer::default();
            while let Ok(dg) = audio.recv().await {
                let Some(sink) = &sink else { continue };
                for unit in depacketizer.push(&dg.data, Instant::now()) {
                    sink(unit);
                }
            }
        }));
    }
    {
        let v = video.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if v.send_to(50001, build_liveness(ssrc, "lusor-web", &[]))
                    .await
                    .is_err()
                {
                    log::info!("rtcp liveness send failed");
                    break;
                }
            }
        }));
    }
    {
        // INVARIANT: without RTCP liveness on port 50000, iOS terminates the
        // screen-audio RTP stream ~56 s after startMediaStream.
        let a = audio.clone();
        let audio_ssrc = uuid::Uuid::new_v4().as_u128() as u32;
        tasks.push(tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if a.send_to(50000, build_liveness(audio_ssrc, "lusor-web", &[]))
                    .await
                    .is_err()
                {
                    log::info!("audio rtcp liveness send failed");
                    break;
                }
            }
        }));
    }
    Ok((tasks, keyframes))
}

/// The video's RTP packets, in arrival order, to access units: a unit ends
/// at its marker packet or at the next timestamp.
struct Units {
    dep: HevcDepacketizer,
    au: Vec<u8>,
    au_ts: Option<u32>,
    au_received: Instant,
    /// Sequence gap observed since the last emitted unit. Marks the next
    /// emitted unit because the depacketizer may buffer packets before
    /// skipping a gap.
    au_lost: bool,
    next_seq: Option<u16>,
}

impl Units {
    fn new() -> Self {
        Self {
            dep: HevcDepacketizer::new(),
            au: Vec::new(),
            au_ts: None,
            au_received: Instant::now(),
            au_lost: false,
            next_seq: None,
        }
    }

    /// One packet, which hands on any unit it ends.
    fn push(&mut self, p: &RtpPacket, arrived: Instant, mut emit: impl FnMut(AccessUnit)) {
        let gap = self.next_seq.is_some_and(|next| next != p.sequence_number);
        self.next_seq = Some(p.sequence_number.wrapping_add(1));
        if let Some(ts) = self
            .au_ts
            .filter(|t| *t != p.timestamp && !self.au.is_empty())
        {
            let lost = self.au_lost || gap;
            emit(self.take(ts, lost));
        }
        if self.au_ts != Some(p.timestamp) {
            self.au_received = arrived;
        }
        self.au_lost |= gap;
        self.au_ts = Some(p.timestamp);
        self.dep.push(p.sequence_number, p.timestamp, p.payload);
        self.au.extend_from_slice(&self.dep.take_output());
        if p.marker && !self.au.is_empty() {
            let lost = self.au_lost;
            emit(self.take(p.timestamp, lost));
            self.au_ts = None;
        }
    }

    fn take(&mut self, rtp_timestamp: u32, lost: bool) -> AccessUnit {
        let data = std::mem::take(&mut self.au);
        self.au_lost = false;
        AccessUnit {
            keyframe: has_irap(&data),
            data,
            rtp_timestamp,
            received: self.au_received,
            lost,
        }
    }
}

/// True if the Annex-B access unit holds an IRAP (keyframe) NAL (types 16..=23).
fn has_irap(b: &[u8]) -> bool {
    let mut i = 0;
    while i + 4 < b.len() {
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            if (16..=23).contains(&((b[i + 3] >> 1) & 0x3f)) {
                return true;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    false
}
