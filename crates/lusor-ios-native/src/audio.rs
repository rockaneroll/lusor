//! Display service screen audio (app sound).
//!
//! iOS sends screen audio next to the video as plaintext RTP, AAC-ELD at 48 kHz
//! in stereo, 480 samples (10 ms) per frame and one frame per packet.
//! [`Depacketizer`] turns those packets into [`AudioUnit`]s: one ELD frame each,
//! timed on the host's monotonic clock.

use std::time::{Duration, Instant};

use idevice::services::core_device::display_stream::{RtpPacket, is_rtcp};

/// One AAC-ELD access unit (raw, no ADTS) and when its first sample played on
/// the phone, on the host's monotonic clock.
#[derive(Debug, Clone)]
pub struct AudioUnit {
    /// Raw AAC-ELD access unit bytes.
    pub data: Vec<u8>,
    /// Monotonic host timestamp for the first sample.
    pub at: Instant,
}

/// Callback for each [`AudioUnit`] of the display stream.
pub type AudioSink = Box<dyn Fn(AudioUnit) + Send + Sync>;

/// Audio sample rate in Hz (48 kHz).
pub const SAMPLE_RATE: u32 = 48_000;
/// Stereo channel count.
pub const CHANNELS: u32 = 2;
/// Samples per AAC-ELD frame (10 ms at 48 kHz).
pub const FRAME_SAMPLES: u32 = 480;
/// The ELD AudioSpecificConfig: object type 39, 48 kHz, two channels, 480
/// samples per frame, no SBR. The phone never sends it; it is built from the
/// encoder settings the phone logs.
pub const ELD_CONFIG: [u8; 4] = [0xF8, 0xE6, 0x50, 0x00];

/// RFC 2198 redundancy: negotiated next to the audio but not sent.
const RED_PAYLOAD_TYPE: u8 = 20;
const SAME_SSRC_RESTART_SAMPLES: i32 = SAMPLE_RATE as i32;
const DRIFT_WINDOW: Duration = Duration::from_secs(2);
const MIN_DRIFT: Duration = Duration::from_millis(30);

#[derive(Default)]
pub(crate) struct Depacketizer {
    stream: Option<Clock>,
    malformed: u64,
}

struct Clock {
    ssrc: u32,
    anchor: Instant,
    last: u32,
    elapsed: u64,
    window_start: Instant,
    window_late: Duration,
    logged: bool,
}

impl Clock {
    fn new(ssrc: u32, timestamp: u32, arrived: Instant) -> Self {
        Self {
            ssrc,
            anchor: arrived,
            last: timestamp,
            elapsed: 0,
            window_start: arrived,
            window_late: Duration::MAX,
            logged: false,
        }
    }

    fn at(&self, samples: u64) -> Instant {
        self.anchor + Duration::from_micros(samples * 1_000_000 / u64::from(SAMPLE_RATE))
    }

    fn track(&mut self, arrived: Instant) {
        let nominal = self.at(self.elapsed);
        match arrived.checked_duration_since(nominal) {
            None => {
                let early = nominal - arrived;
                self.anchor = self.anchor.checked_sub(early).unwrap_or(self.anchor);
                self.window_late = Duration::ZERO;
            }
            Some(late) => self.window_late = self.window_late.min(late),
        }
        if arrived.duration_since(self.window_start) >= DRIFT_WINDOW {
            if self.window_late >= MIN_DRIFT {
                self.anchor += self.window_late;
            }
            self.window_start = arrived;
            self.window_late = Duration::MAX;
        }
    }
}

impl Depacketizer {
    pub(crate) fn push(&mut self, datagram: &[u8], arrived: Instant) -> Vec<AudioUnit> {
        if is_rtcp(datagram) {
            return Vec::new();
        }
        let Some(packet) = RtpPacket::parse(datagram) else {
            self.malformed += 1;
            if self.malformed == 1 {
                log::info!(
                    "screen audio: dropped a malformed RTP packet of {} B",
                    datagram.len()
                );
            }
            return Vec::new();
        };
        if packet.payload_type == RED_PAYLOAD_TYPE || packet.payload.is_empty() {
            return Vec::new();
        }
        let (clock, step) = match &mut self.stream {
            Some(clock) if clock.ssrc == packet.ssrc => {
                let step = packet.timestamp.wrapping_sub(clock.last) as i32;
                if step < -SAME_SSRC_RESTART_SAMPLES {
                    *clock = Clock::new(packet.ssrc, packet.timestamp, arrived);
                    (clock, 0)
                } else if step <= 0 {
                    return Vec::new();
                } else {
                    clock.elapsed += step as u64;
                    clock.last = packet.timestamp;
                    (clock, step)
                }
            }
            stream => (
                stream.insert(Clock::new(packet.ssrc, packet.timestamp, arrived)),
                0,
            ),
        };
        clock.track(arrived);
        let frames = au_frames(packet.payload);
        if !clock.logged && step > 0 {
            clock.logged = true;
            let head: String = packet
                .payload
                .iter()
                .take(16)
                .map(|b| format!("{b:02x}"))
                .collect();
            log::info!(
                "screen audio: PT {}, RTP step {step}, {} B, {}, starts {head}",
                packet.payload_type,
                packet.payload.len(),
                if frames.is_some() {
                    "RFC 3640 AU headers"
                } else {
                    "bare frame"
                },
            );
        }
        frames
            .unwrap_or_else(|| vec![packet.payload])
            .into_iter()
            .enumerate()
            .map(|(index, frame)| AudioUnit {
                data: frame.to_vec(),
                at: clock.at(clock.elapsed + index as u64 * u64::from(FRAME_SAMPLES)),
            })
            .collect()
    }
}

/// RFC 3640 AAC-hbr: a 16-bit AU-headers-length, then a 13-bit size and
/// 3-bit index per frame.
fn au_frames(payload: &[u8]) -> Option<Vec<&[u8]>> {
    let bits = usize::from(u16::from_be_bytes([*payload.first()?, *payload.get(1)?]));
    if bits == 0 || bits % 16 != 0 {
        return None;
    }
    let headers = payload.get(2..2 + bits / 8)?;
    let mut at = 2 + bits / 8;
    let mut frames = Vec::with_capacity(headers.len() / 2);
    for header in headers.as_chunks::<2>().0 {
        let size = usize::from(u16::from_be_bytes([header[0], header[1]]) >> 3);
        if size == 0 {
            return None;
        }
        frames.push(payload.get(at..at + size)?);
        at += size;
    }
    (at == payload.len()).then_some(frames)
}
