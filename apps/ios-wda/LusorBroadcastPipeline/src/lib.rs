#[cfg(target_vendor = "apple")]
mod apple;
#[cfg(target_vendor = "apple")]
mod audio;
#[cfg(target_vendor = "apple")]
mod frame_probe;
#[cfg_attr(not(target_vendor = "apple"), allow(dead_code))]
mod framing;
#[cfg(target_vendor = "apple")]
mod secret_hold;
#[cfg_attr(not(target_vendor = "apple"), allow(dead_code))]
mod sps;
#[cfg(target_vendor = "apple")]
mod transport;
#[cfg(target_vendor = "apple")]
mod video;

#[cfg(target_vendor = "apple")]
use apple::{CMSampleBufferGetImageBuffer, CMSampleBufferGetPresentationTimeStamp};
#[cfg(target_vendor = "apple")]
use apple::{CMSampleBufferRef, CVPixelBufferRef};
#[cfg(target_vendor = "apple")]
use apple::{CVPixelBufferGetHeight, CVPixelBufferGetWidth};
#[cfg(target_vendor = "apple")]
use audio::AudioPipeline;
#[cfg(target_vendor = "apple")]
use secret_hold::SecretHold;
use std::ffi::c_char;
use std::ffi::c_void;
#[cfg(target_vendor = "apple")]
use std::ffi::CString;
use std::ptr;
#[cfg(target_vendor = "apple")]
use std::sync::atomic::AtomicU32;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_vendor = "apple")]
use std::sync::Arc;
use std::sync::Mutex;
#[cfg(target_vendor = "apple")]
use transport::Broadcaster;
#[cfg(target_vendor = "apple")]
use video::VideoEncoder;

#[cfg(not(target_vendor = "apple"))]
pub type CMSampleBufferRef = *mut c_void;
#[cfg(not(target_vendor = "apple"))]
pub type CVPixelBufferRef = *mut c_void;

#[cfg(not(target_vendor = "apple"))]
#[repr(C)]
#[derive(Clone, Copy)]
pub struct CMTime {
    pub value: i64,
    pub timescale: i32,
    pub flags: u32,
    pub epoch: i64,
}

#[cfg(target_vendor = "apple")]
pub use apple::CMTime;

/// `width`/`height` of zero mean *native*: the encoder adopts the geometry of
/// the first frame and is rebuilt when it changes (device rotation). The
/// screenshot source uses that mode, where any dimension mismatch costs an
/// un-accelerated resize.
///
/// Both positive mean *fit*: a bounding box whose long side is the
/// larger of the two and short side the smaller, turned to each frame's
/// orientation. The encoder is sized to the frame's own aspect ratio inside
/// that box, never upscaled, and rebuilt when the frame geometry changes. So
/// 1280x720 encodes a portrait 1179x2556 iPhone as 590x1280, not as a
/// pillarboxed landscape canvas. The broadcast extension uses that mode.
///
/// An `audio_port` of zero starts no audio listener, which is what a silent
/// capture session wants.
#[repr(C)]
pub struct LusorBroadcastConfig {
    pub video_port: u16,
    pub audio_port: u16,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub video_bitrate: u32,
    pub audio_bitrate: u32,
}

/// The encoder is replaceable; the listener is not. Clients connect to the
/// `Broadcaster`, which outlives every encoder rebuild, so a rotation or a
/// bitrate change never drops a viewer.
#[cfg(target_vendor = "apple")]
struct VideoTrack {
    stream: Arc<Broadcaster>,
    encoder: Mutex<Option<VideoEncoder>>,
    native: bool,
    width: u32,
    height: u32,
    fps: u32,
    bitrate: AtomicU32,
    /// Fit mode (the broadcast) keeps its last frame for a consumer
    /// that attaches to a still screen; native mode (the screenshot source,
    /// which sends frames on its own) does not.
    hold: Option<Arc<SecretHold>>,
}

#[cfg(target_vendor = "apple")]
impl VideoTrack {
    /// `capture_us`, `arrival_us`: the frame's capture time and the start of
    /// its sample callback, on the host clock.
    fn encode(&self, image: CVPixelBufferRef, pts_us: u64, capture_us: u64, arrival_us: u64) {
        if image.is_null() {
            return;
        }
        let source_width = unsafe { CVPixelBufferGetWidth(image) };
        let source_height = unsafe { CVPixelBufferGetHeight(image) };
        if source_width == 0 || source_height == 0 {
            return;
        }

        let (width, height) = self.target_dimensions(source_width, source_height);
        let mut encoder = self
            .encoder
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let geometry_changed = encoder
            .as_ref()
            .is_some_and(|encoder| encoder.dimensions() != (width, height));
        if encoder.is_none() || geometry_changed {
            // Drop the previous session first: it flushes in-flight frames and
            // releases VideoToolbox before the new geometry is requested. The
            // new session emits fresh parameter sets and an IDR, which the
            // transport publishes as configuration ahead of the next frame.
            *encoder = None;
            let Ok(created) = VideoEncoder::new(
                width,
                height,
                self.fps,
                self.bitrate.load(Ordering::Acquire),
                Arc::clone(&self.stream),
                self.hold.clone(),
            ) else {
                return;
            };
            *encoder = Some(created);
        }
        if let Some(encoder) = encoder.as_ref() {
            encoder.submit_image(image, pts_us, capture_us, arrival_us);
        }
    }

    /// Encoded size for a source frame: the frame itself in native mode,
    /// otherwise the frame's aspect ratio fitted inside the configured box
    /// turned to the frame's orientation, never upscaled, rounded down to even
    /// sides for 4:2:0.
    fn target_dimensions(&self, source_width: usize, source_height: usize) -> (usize, usize) {
        if self.native {
            return (source_width, source_height);
        }
        let long = self.width.max(self.height) as f64;
        let short = self.width.min(self.height) as f64;
        let (box_width, box_height) = if source_width >= source_height {
            (long, short)
        } else {
            (short, long)
        };
        let scale = (box_width / source_width as f64)
            .min(box_height / source_height as f64)
            .min(1.0);
        let even = |side: usize| (((side as f64 * scale).round() as usize) & !1).max(2);
        (even(source_width), even(source_height))
    }

    fn has_encoder(&self) -> bool {
        self.encoder
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some()
    }

    /// A pause is a hold; the kept frame goes now.
    fn set_paused(&self, paused: bool) {
        if let Some(hold) = self.hold.as_ref() {
            hold.set_paused(paused);
        }
        if paused {
            if let Some(encoder) = self
                .encoder
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .as_ref()
            {
                encoder.forget_kept();
            }
        }
    }

    fn set_bitrate(&self, bitrate: u32) {
        self.bitrate.store(bitrate, Ordering::Release);
        if let Some(encoder) = self
            .encoder
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
        {
            encoder.set_bitrate(bitrate);
        }
    }
}

#[cfg(target_vendor = "apple")]
struct Pipeline {
    video: VideoTrack,
    audio: Option<AudioPipeline>,
    paused: AtomicBool,
}

#[cfg(target_vendor = "apple")]
impl Pipeline {
    fn new(config: &LusorBroadcastConfig) -> Result<Self, String> {
        if config.fps == 0 {
            return Err("video fps must be positive".into());
        }
        if config.video_bitrate == 0 {
            return Err("video bitrate must be positive".into());
        }
        let native = config.width == 0 && config.height == 0;
        if !native && (config.width == 0 || config.height == 0) {
            return Err(
                "video width and height must both be zero (native) or both positive".into(),
            );
        }
        let video_stream = Arc::new(
            Broadcaster::bind(config.video_port, "h264").map_err(|error| {
                format!("cannot bind video port {}: {error}", config.video_port)
            })?,
        );
        let audio = if config.audio_port == 0 {
            None
        } else {
            let audio_stream = Broadcaster::bind(config.audio_port, "aac").map_err(|error| {
                format!("cannot bind audio port {}: {error}", config.audio_port)
            })?;
            Some(AudioPipeline::new(config.audio_bitrate, audio_stream)?)
        };
        // Neither mode has an encoded geometry before the first frame (fit
        // mode follows the frame's aspect ratio), so the encoder is built
        // then, and `lusor_broadcast_pipeline_has_video_encoder` reports it.
        let encoder: Option<VideoEncoder> = None;
        Ok(Self {
            video: VideoTrack {
                stream: video_stream,
                encoder: Mutex::new(encoder),
                native,
                width: config.width,
                height: config.height,
                fps: config.fps,
                bitrate: AtomicU32::new(config.video_bitrate),
                hold: (!native).then(|| Arc::new(SecretHold::new())),
            },
            audio,
            paused: AtomicBool::new(false),
        })
    }
}

/// Copy `message` into an optional caller-owned buffer as a NUL-terminated
/// string, truncated to fit. Callers surface it; failures are otherwise silent.
unsafe fn write_error(message: &str, error_out: *mut c_char, error_capacity: usize) {
    if error_out.is_null() || error_capacity == 0 {
        return;
    }
    let bytes = message.as_bytes();
    let length = bytes.len().min(error_capacity - 1);
    ptr::copy_nonoverlapping(bytes.as_ptr().cast::<c_char>(), error_out, length);
    *error_out.add(length) = 0;
}

#[no_mangle]
pub extern "C" fn lusor_broadcast_pipeline_abi_version() -> u32 {
    2
}

type LogHandler = unsafe extern "C" fn(message: *const c_char);

static LOG_HANDLER: Mutex<Option<LogHandler>> = Mutex::new(None);
/// Mirrors `LOG_HANDLER.is_some()` so the per-frame check takes no lock.
static LOG_ENABLED: AtomicBool = AtomicBool::new(false);

/// Where the pipeline's diagnostics go. The host passes a function
/// that writes the NUL-terminated message to the unified log; NULL (the
/// default) discards them.
#[no_mangle]
pub extern "C" fn lusor_broadcast_set_log_handler(handler: Option<LogHandler>) {
    let mut current = LOG_HANDLER
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    *current = handler;
    LOG_ENABLED.store(handler.is_some(), Ordering::Release);
}

/// False when nobody reads the diagnostics, so work done only to describe a
/// frame can be skipped (the screenshot source sets no handler). Lock-free.
#[cfg(target_vendor = "apple")]
pub(crate) fn log_enabled() -> bool {
    LOG_ENABLED.load(Ordering::Acquire)
}

#[cfg(target_vendor = "apple")]
pub(crate) fn log(message: &str) {
    if !log_enabled() {
        return;
    }
    let handler = *LOG_HANDLER
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let Some(handler) = handler else {
        return;
    };
    if let Ok(message) = CString::new(message.replace('\0', "")) {
        unsafe { handler(message.as_ptr()) };
    }
}

#[cfg(not(target_vendor = "apple"))]
fn validate_config(config: &LusorBroadcastConfig) -> Result<(), &'static str> {
    if config.fps == 0 {
        return Err("video fps must be positive");
    }
    if config.video_bitrate == 0 {
        return Err("video bitrate must be positive");
    }
    let native = config.width == 0 && config.height == 0;
    if !native && (config.width == 0 || config.height == 0) {
        return Err("video width and height must both be zero (native) or both positive");
    }
    Ok(())
}

#[cfg(not(target_vendor = "apple"))]
fn non_apple_listen_address() -> Result<std::net::IpAddr, String> {
    use std::net::{IpAddr, Ipv4Addr};
    let Some(value) = std::env::var_os("USE_IP") else {
        return Ok(IpAddr::V4(Ipv4Addr::LOCALHOST));
    };
    let value = value
        .to_str()
        .ok_or_else(|| "USE_IP is not an IP address".to_owned())?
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
        .map_err(|_| "USE_IP is not an IP address".to_owned())?;
    if address.is_unspecified() {
        return Err(format!("USE_IP {address} is a wildcard address"));
    }
    if address.is_loopback() {
        return Ok(address);
    }
    Err(format!(
        "USE_IP {address} requires Apple interface inspection"
    ))
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_create(
    config: *const LusorBroadcastConfig,
    error_out: *mut c_char,
    error_capacity: usize,
) -> *mut c_void {
    let Some(config) = config.as_ref() else {
        write_error(
            "no pipeline configuration was provided",
            error_out,
            error_capacity,
        );
        return ptr::null_mut();
    };
    #[cfg(target_vendor = "apple")]
    {
        match Pipeline::new(config) {
            Ok(pipeline) => Box::into_raw(Box::new(pipeline)).cast(),
            Err(error) => {
                write_error(&error, error_out, error_capacity);
                ptr::null_mut()
            }
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        if let Err(error) = validate_config(config) {
            write_error(error, error_out, error_capacity);
            return ptr::null_mut();
        }
        write_error(
            "Apple media frameworks are unavailable on this platform",
            error_out,
            error_capacity,
        );
        ptr::null_mut()
    }
}

/// Relay `USE_IP:<port>` to the broadcast extension's loopback
/// listener for the process lifetime, so the bridge reaches it over Wi-Fi.
/// Idempotent. Returns 1 when the relay runs (now or from an earlier call), 0
/// when none is needed because this process binds loopback (USB), and -1 with
/// a reason in `error_out` when `USE_IP` is refused or the bind failed; a later
/// call retries.
#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_loopback_relay_start(
    port: u16,
    error_out: *mut c_char,
    error_capacity: usize,
) -> i32 {
    #[cfg(target_vendor = "apple")]
    {
        static STARTED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
        let mut started = STARTED.lock().unwrap_or_else(|error| error.into_inner());
        if started.contains(&port) {
            return 1;
        }
        match transport::start_loopback_relay(port) {
            Ok(true) => {
                started.push(port);
                1
            }
            Ok(false) => 0,
            Err(error) => {
                write_error(
                    &format!("cannot relay port {port} to the broadcast extension: {error}"),
                    error_out,
                    error_capacity,
                );
                -1
            }
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = port;
        match non_apple_listen_address() {
            Ok(_) => 0,
            Err(error) => {
                write_error(&error, error_out, error_capacity);
                -1
            }
        }
    }
}

/// Write the address the runner's listeners bind into `address_out` as a
/// NUL-terminated string and return true: loopback unless `USE_IP` names
/// loopback or an address held only by up point-to-point interfaces without
/// broadcast. Return false, with the reason in `error_out`, when `USE_IP` is
/// refused or the address does not fit.
#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_listen_address(
    address_out: *mut c_char,
    address_capacity: usize,
    error_out: *mut c_char,
    error_capacity: usize,
) -> bool {
    #[cfg(target_vendor = "apple")]
    let address = match transport::listen_address() {
        Ok(address) => address.to_string(),
        Err(error) => {
            write_error(&error.to_string(), error_out, error_capacity);
            return false;
        }
    };
    #[cfg(not(target_vendor = "apple"))]
    let address = match non_apple_listen_address() {
        Ok(address) => address.to_string(),
        Err(error) => {
            write_error(&error, error_out, error_capacity);
            return false;
        }
    };
    if address_out.is_null() || address.len() >= address_capacity {
        write_error("the address buffer is too small", error_out, error_capacity);
        return false;
    }
    ptr::copy_nonoverlapping(
        address.as_ptr().cast::<c_char>(),
        address_out,
        address.len(),
    );
    *address_out.add(address.len()) = 0;
    true
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_destroy(pipeline: *mut c_void) {
    #[cfg(target_vendor = "apple")]
    if !pipeline.is_null() {
        drop(Box::from_raw(pipeline.cast::<Pipeline>()));
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = pipeline;
    }
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_set_paused(pipeline: *mut c_void, paused: bool) {
    #[cfg(target_vendor = "apple")]
    if let Some(pipeline) = pipeline.cast::<Pipeline>().as_ref() {
        pipeline.paused.store(paused, Ordering::Release);
        pipeline.video.set_paused(paused);
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = (pipeline, paused);
    }
}

/// False until the video encoder exists. In native mode that is after the
/// first frame, so a caller that pushed one frame and sees false knows the
/// hardware encoder could not be configured for the device's geometry.
#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_has_video_encoder(pipeline: *mut c_void) -> bool {
    #[cfg(target_vendor = "apple")]
    {
        pipeline
            .cast::<Pipeline>()
            .as_ref()
            .is_some_and(|pipeline| pipeline.video.has_encoder())
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = pipeline;
        false
    }
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_set_video_bitrate(
    pipeline: *mut c_void,
    bitrate: u32,
) {
    if bitrate == 0 {
        return;
    }
    #[cfg(target_vendor = "apple")]
    if let Some(pipeline) = pipeline.cast::<Pipeline>().as_ref() {
        pipeline.video.set_bitrate(bitrate);
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = pipeline;
    }
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_push_video(
    pipeline: *mut c_void,
    sample_buffer: CMSampleBufferRef,
    pts_us: u64,
    arrival: CMTime,
) {
    #[cfg(target_vendor = "apple")]
    {
        let Some(pipeline) = pipeline.cast::<Pipeline>().as_ref() else {
            return;
        };
        if pipeline.paused.load(Ordering::Acquire) || sample_buffer.is_null() {
            return;
        }
        // The capture time is read from the sample itself (ReplayKit
        // stamps it on the host time clock), not from when it arrived here.
        // `arrival` is host time read on the first line of the sample callback.
        let capture_us = apple::pts_us(CMSampleBufferGetPresentationTimeStamp(sample_buffer));
        let arrival_us = apple::pts_us(arrival);
        if let Some(hold) = pipeline.video.hold.as_ref() {
            hold.observe_clock(capture_us, arrival_us);
        }
        pipeline.video.encode(
            CMSampleBufferGetImageBuffer(sample_buffer),
            pts_us,
            capture_us,
            arrival_us,
        );
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = (pipeline, sample_buffer, pts_us, arrival);
    }
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_push_video_frame(
    pipeline: *mut c_void,
    pixel_buffer: CVPixelBufferRef,
    pts_us: u64,
) {
    #[cfg(target_vendor = "apple")]
    {
        let Some(pipeline) = pipeline.cast::<Pipeline>().as_ref() else {
            return;
        };
        if pipeline.paused.load(Ordering::Acquire) {
            return;
        }
        // Not a capture-callback frame: its time is the only capture time there
        // is. Native mode (the screenshot source) never keeps a frame anyway.
        pipeline.video.encode(pixel_buffer, pts_us, pts_us, pts_us);
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = (pipeline, pixel_buffer, pts_us);
    }
}

#[no_mangle]
pub unsafe extern "C" fn lusor_broadcast_pipeline_push_audio(
    pipeline: *mut c_void,
    sample_buffer: CMSampleBufferRef,
    pts_us: u64,
) {
    #[cfg(target_vendor = "apple")]
    {
        let Some(pipeline) = pipeline.cast::<Pipeline>().as_ref() else {
            return;
        };
        if pipeline.paused.load(Ordering::Acquire) {
            return;
        }
        if let Some(audio) = pipeline.audio.as_ref() {
            audio.submit(sample_buffer, pts_us);
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        let _ = (pipeline, sample_buffer, pts_us);
    }
}
