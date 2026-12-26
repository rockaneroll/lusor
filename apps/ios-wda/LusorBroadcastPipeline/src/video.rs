use crate::apple::*;
use crate::framing;
use crate::secret_hold::{HoldStamp, SecretHold, NEVER};
use crate::transport::{AttachWaker, Broadcaster};
use std::ffi::c_void;
use std::ptr;
use std::slice;
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const MAX_IN_FLIGHT: usize = 2;
const HOLD_POLL: Duration = Duration::from_millis(100);

/// The scaling mode actually in effect on the scaler, as an
/// `AtomicU8` in `EncoderCore::scaling_mode`.
const SCALING_CROP: u8 = 0;
const SCALING_LETTERBOX: u8 = 1;
const SCALING_VT_DEFAULT: u8 = 2;

fn scaling_mode_name(mode: u8) -> &'static str {
    match mode {
        SCALING_CROP => "CropSourceToCleanAperture",
        SCALING_LETTERBOX => "Letterbox",
        _ => "VideoToolbox default",
    }
}

fn set_scaling_mode(scaler: VTPixelTransferSessionRef, mode: CFStringRef) -> OSStatus {
    unsafe { VTSessionSetProperty(scaler, kVTPixelTransferPropertyKey_ScalingMode, mode) }
}

/// At creation, after the crop mode was refused: Letterbox, or VT's default
/// mode if the scaler refuses even that. A refused set leaves the property
/// unset, so the session really is on its default then. Either way the stream
/// keeps running, and the result is logged and returned.
fn letterbox_or_default(scaler: VTPixelTransferSessionRef) -> u8 {
    let status = set_scaling_mode(scaler, unsafe { kVTScalingMode_Letterbox });
    if status == NO_ERR {
        return SCALING_LETTERBOX;
    }
    crate::log(&format!(
        "scale: Letterbox refused (status {status}); using VideoToolbox's default scaling mode"
    ));
    SCALING_VT_DEFAULT
}

struct VideoCallbackState {
    stream: Arc<Broadcaster>,
    in_flight: AtomicUsize,
    last_parameter_sets: Mutex<Vec<u8>>,
    nal_header_length: AtomicUsize,
}

/// The newest frame the rate gate could not encode yet. ReplayKit
/// only delivers a frame when the screen changes, so a frame dropped for
/// arriving too soon may be the last one before the screen goes still, and
/// without this the viewer stays on the previous image until the next change.
///
/// The frame is held as an encoder-sized copy this encoder allocated, never
/// the source buffer: retaining a ReplayKit buffer would pin capture memory
/// against the broadcast extension's ~50 MB cap, and one output-sized frame is
/// about 1.1 MB at the 590x1280 broadcast geometry.
struct HeldFrame {
    image: CVPixelBufferRef,
    pts_us: u64,
    due: Instant,
    /// The hold when the sample arrived.
    stamp: HoldStamp,
}

/// The last frame encoded, an encoder-owned copy like
/// [`HeldFrame`]. ReplayKit sends nothing while the screen is still, so a
/// consumer that attaches then would wait for the next change for its key
/// frame; this frame is encoded again as that key frame at once. Kept only
/// while its capture-time stamp is settled, and repeated only after the hold's
/// boundary ([`SecretHold`]).
struct KeptFrame {
    image: CVPixelBufferRef,
    pts_us: u64,
    /// When it was kept, which dates the repeat on the same clock.
    at: Instant,
    stamp: HoldStamp,
}

struct Gate {
    last_submit_us: u64,
    held: Option<HeldFrame>,
    kept: Option<KeptFrame>,
    /// The key frame request a repeat was last considered for, so one
    /// request is answered (or refused) once.
    repeat_generation: u64,
    /// After a repeat: its time and the last real frame's before it. A sample
    /// captured between the two but delivered after the repeat still shows a
    /// newer screen than the repeat, so it is stamped just after it rather
    /// than dropped as old.
    repeated: Option<(u64, u64)>,
    closed: bool,
}

/// Everything the capture thread and the flusher share. Every
/// VideoToolbox call that encodes, scales or reconfigures the session runs
/// with `gate` locked, so the two never interleave, a held frame is only
/// encoded if nothing newer was, and presentation times stay monotonic.
struct EncoderCore {
    session: VTCompressionSessionRef,
    /// Replaced only by `fall_back_from_crop`, under `gate`.
    scaler: AtomicPtr<c_void>,
    /// The scaling mode applied to `scaler`: `SCALING_*`. Changes only under
    /// `gate`, together with the scaler it describes.
    scaling_mode: AtomicU8,
    /// Set once a crop-mode transfer failure has been handled: one fallback
    /// per encoder.
    scaler_fell_back: AtomicBool,
    /// Set once the first scaled frame has been described.
    scale_probed: AtomicBool,
    callback: Box<VideoCallbackState>,
    width: usize,
    height: usize,
    frame_interval_us: u64,
    last_keyframe_request_generation: AtomicU64,
    /// `None` (the screenshot source) never keeps a frame.
    hold: Option<Arc<SecretHold>>,
    signal: Arc<Signal>,
}

/// The gate and the flusher's wake-up, in their own allocation: the
/// stream thread's attach waker reaches them through a `Weak`, so it can never
/// own, and so never drop, the encoder core and its broadcaster on that
/// thread. Dropping this holds nothing but memory: the core's Drop has already
/// released the frames in the gate.
struct Signal {
    gate: Mutex<Gate>,
    wake: Condvar,
}

// SAFETY: the gate's pixel buffers are retained CoreVideo objects, touched
// only with `gate` locked (and released by the core's Drop, under the lock).
// The waker only locks the gate and notifies.
unsafe impl Send for Signal {}
unsafe impl Sync for Signal {}

// SAFETY: the raw pointers are retained CoreFoundation objects owned by this
// value and released only in its Drop. All use of them from either thread is
// serialised by `gate`, and the output callback only touches `callback`'s
// atomics, mutex and the thread-safe broadcaster.
unsafe impl Send for EncoderCore {}
unsafe impl Sync for EncoderCore {}

/// The flusher thread belongs to the encoder: Drop stops and joins it before
/// the session is invalidated, so no timer outlives the encoder, including
/// across a rotation rebuild.
pub struct VideoEncoder {
    core: Arc<EncoderCore>,
    flusher: Option<thread::JoinHandle<()>>,
    /// This encoder's attach waker, unregistered first on drop.
    waker: Option<AttachWaker>,
}

impl VideoEncoder {
    pub fn new(
        width: usize,
        height: usize,
        fps: u32,
        bitrate: u32,
        stream: Arc<Broadcaster>,
        hold: Option<Arc<SecretHold>>,
    ) -> Result<Self, String> {
        let callback = Box::new(VideoCallbackState {
            stream,
            in_flight: AtomicUsize::new(0),
            last_parameter_sets: Mutex::new(Vec::new()),
            nal_header_length: AtomicUsize::new(4),
        });
        let callback_ptr = (&*callback as *const VideoCallbackState).cast_mut().cast();
        let encoder_specification = dictionary_with_pointer(
            unsafe { kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder }.cast(),
            unsafe { kCFBooleanTrue },
        );
        if encoder_specification.is_null() {
            return Err("cannot create the VideoToolbox hardware encoder specification".into());
        }
        let mut session = ptr::null_mut();
        let status = unsafe {
            let status = VTCompressionSessionCreate(
                kCFAllocatorDefault,
                width as i32,
                height as i32,
                K_CM_VIDEO_CODEC_TYPE_H264,
                encoder_specification,
                ptr::null(),
                kCFAllocatorDefault,
                compression_output,
                callback_ptr,
                &mut session,
            );
            CFRelease(encoder_specification);
            status
        };
        if status != NO_ERR || session.is_null() {
            return Err(format!("VTCompressionSessionCreate failed ({status})"));
        }

        unsafe {
            let _ =
                VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
            let _ = VTSessionSetProperty(
                session,
                kVTCompressionPropertyKey_AllowFrameReordering,
                kCFBooleanFalse,
            );
        }
        apply_bitrate(session, bitrate);
        set_i32_property(
            session,
            unsafe { kVTCompressionPropertyKey_ExpectedFrameRate },
            fps as i32,
        );
        set_i32_property(
            session,
            unsafe { kVTCompressionPropertyKey_MaxKeyFrameInterval },
            (fps.saturating_mul(2)) as i32,
        );
        let prepare_status = unsafe { VTCompressionSessionPrepareToEncodeFrames(session) };
        if prepare_status != NO_ERR {
            unsafe {
                VTCompressionSessionInvalidate(session);
                CFRelease(session.cast());
            }
            return Err(format!(
                "VTCompressionSessionPrepareToEncodeFrames failed ({prepare_status})"
            ));
        }

        let mut scaler = ptr::null_mut();
        let scale_status =
            unsafe { VTPixelTransferSessionCreate(kCFAllocatorDefault, &mut scaler) };
        if scale_status != NO_ERR || scaler.is_null() {
            unsafe {
                VTCompressionSessionInvalidate(session);
                CFRelease(session.cast());
            }
            return Err(format!(
                "VTPixelTransferSessionCreate failed ({scale_status})"
            ));
        }
        // The output is sized to the source's aspect ratio rounded
        // to even sides (`target_dimensions`), so the two differ by a fraction
        // of a pixel: 1179x2556 fits 590x1280 at 590x1279.1. Letterbox fits
        // that rectangle inside the output and fills the rest with black, and
        // the stream carried 4 black bottom rows with it.
        // CropSourceToCleanAperture scales the source's clean aperture (the
        // whole buffer when it has none) onto the whole output, so every
        // output row is picture; the aspect error that costs is under 0.1%.
        // Normal would also fill the output, but it ignores the source's clean
        // aperture (VTPixelTransferProperties.h).
        let crop_status =
            set_scaling_mode(scaler, unsafe { kVTScalingMode_CropSourceToCleanAperture });
        let scaling_mode = if crop_status == NO_ERR {
            SCALING_CROP
        } else {
            crate::log(&format!(
                "scale: CropSourceToCleanAperture refused (status {crop_status}); using Letterbox"
            ));
            letterbox_or_default(scaler)
        };

        // From here the core owns the session and scaler, and its Drop
        // releases them on every exit path.
        let core = Arc::new(EncoderCore {
            session,
            scaler: AtomicPtr::new(scaler),
            scaling_mode: AtomicU8::new(scaling_mode),
            scaler_fell_back: AtomicBool::new(false),
            scale_probed: AtomicBool::new(false),
            callback,
            width,
            height,
            frame_interval_us: 1_000_000 / u64::from(fps.max(1)),
            last_keyframe_request_generation: AtomicU64::new(0),
            hold,
            signal: Arc::new(Signal {
                gate: Mutex::new(Gate {
                    last_submit_us: 0,
                    held: None,
                    kept: None,
                    repeat_generation: 0,
                    repeated: None,
                    closed: false,
                }),
                wake: Condvar::new(),
            }),
        });
        // An attach wakes the flusher to answer with the kept
        // frame. Taking the gate before notifying means the flusher is either
        // before its check or already waiting, never in between. Only the
        // signal is reachable from the waker.
        let waker = core.hold.is_some().then(|| {
            let signal = Arc::downgrade(&core.signal);
            let waker: AttachWaker = Arc::new(move || {
                if let Some(signal) = signal.upgrade() {
                    let _gate = signal
                        .gate
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    signal.wake.notify_one();
                }
            });
            core.callback
                .stream
                .set_attach_waker(Some(Arc::clone(&waker)));
            waker
        });
        let flusher_core = Arc::clone(&core);
        let flusher = thread::Builder::new()
            .name("lusor-h264-flush".into())
            .spawn(move || flusher_core.run_flusher())
            .map_err(|error| format!("cannot start the frame flusher: {error}"))?;
        Ok(Self {
            core,
            flusher: Some(flusher),
            waker,
        })
    }

    /// Output dimensions this encoder was created for. The pipeline compares
    /// them against each incoming frame so a rotation rebuilds the session
    /// instead of silently squeezing the new geometry into the old one.
    pub fn dimensions(&self) -> (usize, usize) {
        (self.core.width, self.core.height)
    }

    /// Explicit bitrate control on a live session: the average target plus a
    /// hard one-second data-rate limit, so the requested cap is enforced and
    /// not merely aimed at.
    pub fn set_bitrate(&self, bitrate: u32) {
        let _gate = self.core.lock_gate();
        apply_bitrate(self.core.session, bitrate);
    }

    /// Encode a CoreVideo frame. ReplayKit sample buffers and screenshot
    /// frames both arrive here as a plain CoreVideo image — the
    /// screenshot source in the runner process feeds this entry point.
    ///
    /// A frame that arrives too soon after the last one, or while the encoder
    /// already has `MAX_IN_FLIGHT` frames, is held instead of dropped (see
    /// `HeldFrame`); the flusher encodes it once it is due unless a newer
    /// frame is encoded first.
    ///
    /// `capture_us` and `arrival_us` are when the frame was captured (a
    /// ReplayKit sample's own presentation time) and when its callback began,
    /// both on the host time clock. They decide whether the frame
    /// may be kept for a repeat ([`SecretHold::stamp`]).
    pub fn submit_image(
        &self,
        source: CVPixelBufferRef,
        pts_us: u64,
        capture_us: u64,
        arrival_us: u64,
    ) {
        if source.is_null() {
            return;
        }
        let core = &*self.core;
        // The hold judged at the frame's capture and arrival times,
        // before it is held or encoded. Only this stamp decides whether it
        // may be kept.
        let stamp = core
            .hold
            .as_ref()
            .map_or(NEVER, |hold| hold.stamp(capture_us, arrival_us));
        let mut gate = core.lock_gate();
        if core.hold.is_some() && !stamp.settled {
            core.signal.wake.notify_one();
        }
        let previous = gate.last_submit_us;
        let mut pts_us = pts_us;
        if previous != 0 && pts_us <= previous {
            match gate.repeated {
                // Newer than the frame the repeat showed again.
                Some((repeat_us, followed_us)) if repeat_us == previous && pts_us > followed_us => {
                    pts_us = previous + 1;
                }
                // Not newer than what the encoder already has: encoding it
                // would send presentation time backwards.
                _ => return,
            }
        }
        // Rate gate for sources that deliver faster than the target frame
        // rate. The 10% tolerance matters for a source that already paces
        // itself: a slow frame followed by a prompt one lands just inside the
        // interval and would otherwise be held back to the full interval.
        let elapsed_us = pts_us.saturating_sub(previous);
        let minimum_gap_us = core.frame_interval_us - core.frame_interval_us / 10;
        if previous != 0 && elapsed_us < minimum_gap_us {
            let wait_us = core.frame_interval_us - elapsed_us;
            core.hold(
                &mut gate,
                source,
                pts_us,
                stamp,
                Duration::from_micros(wait_us),
            );
            return;
        }
        if !core.reserve_slot() {
            core.hold(&mut gate, source, pts_us, stamp, core.busy_retry());
            return;
        }
        // Anything held is older than this frame, so it is superseded.
        core.discard_held(&mut gate);
        gate.last_submit_us = pts_us;
        gate.repeated = None;

        let source_width = unsafe { CVPixelBufferGetWidth(source) };
        let source_height = unsafe { CVPixelBufferGetHeight(source) };
        // A source that needs no resize is encoded as it is, unless
        // the frame may be kept: a capture buffer is never retained, so a
        // kept frame is always this encoder's own copy (a same-size transfer).
        if source_width == core.width && source_height == core.height && core.hold.is_none() {
            core.encode_reserved(source, pts_us);
            return;
        }
        let Some(scaled) = core.scaled_copy(source, ptr::null_mut()) else {
            core.release_slot();
            core.forget_kept(&mut gate);
            return;
        };
        core.encode_reserved(scaled, pts_us);
        core.keep(&mut gate, scaled, pts_us, stamp);
    }

    /// Drop the kept frame now (a paused broadcast).
    pub fn forget_kept(&self) {
        let mut gate = self.core.lock_gate();
        self.core.forget_kept(&mut gate);
    }
}

impl EncoderCore {
    fn lock_gate(&self) -> MutexGuard<'_, Gate> {
        self.signal
            .gate
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn scaler(&self) -> VTPixelTransferSessionRef {
        self.scaler.load(Ordering::Acquire)
    }

    /// Leave the crop mode after a failed transfer, and return the mode now
    /// applied. Letterbox if the scaler accepts it. Otherwise the crop mode is
    /// still applied, so the scaler is replaced by a new session, which has no
    /// scaling mode set (VT's default). If that cannot be created, the old
    /// session stays and so does the crop mode. The caller holds `gate`.
    fn fall_back_from_crop(&self) -> u8 {
        let status = set_scaling_mode(self.scaler(), unsafe { kVTScalingMode_Letterbox });
        if status == NO_ERR {
            return SCALING_LETTERBOX;
        }
        let mut fresh = ptr::null_mut();
        let create_status =
            unsafe { VTPixelTransferSessionCreate(kCFAllocatorDefault, &mut fresh) };
        if create_status != NO_ERR || fresh.is_null() {
            crate::log(&format!(
                "scale: Letterbox refused (status {status}) and a new scaler could not be created (status {create_status}); staying on CropSourceToCleanAperture"
            ));
            return SCALING_CROP;
        }
        let old = self.scaler.swap(fresh, Ordering::AcqRel);
        unsafe {
            VTPixelTransferSessionInvalidate(old);
            CFRelease(old.cast());
        }
        crate::log(&format!(
            "scale: Letterbox refused (status {status}); recreated the scaler with VideoToolbox's default scaling mode"
        ));
        SCALING_VT_DEFAULT
    }

    /// How long a frame refused for a full encoder waits before the flusher
    /// tries again. A hardware encoder returns a frame in a few milliseconds,
    /// so a quarter interval retries well inside the next frame slot.
    fn busy_retry(&self) -> Duration {
        Duration::from_micros((self.frame_interval_us / 4).max(1_000))
    }

    fn reserve_slot(&self) -> bool {
        self.callback
            .in_flight
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                (value < MAX_IN_FLIGHT).then_some(value + 1)
            })
            .is_ok()
    }

    fn release_slot(&self) {
        self.callback.in_flight.fetch_sub(1, Ordering::AcqRel);
    }

    /// Scale `source` to the output size into `reuse`, or into a new buffer
    /// when `reuse` is null. Returns the destination, owned by the caller; on
    /// failure `reuse` has been released.
    fn scaled_copy(
        &self,
        source: CVPixelBufferRef,
        reuse: CVPixelBufferRef,
    ) -> Option<CVPixelBufferRef> {
        let mut destination = reuse;
        if destination.is_null() {
            let create_status = unsafe {
                CVPixelBufferCreate(
                    kCFAllocatorDefault,
                    self.width,
                    self.height,
                    K_CV_PIXEL_FORMAT_420V,
                    ptr::null(),
                    &mut destination,
                )
            };
            if create_status != 0 || destination.is_null() {
                return None;
            }
        }
        let mut transfer_status =
            unsafe { VTPixelTransferSessionTransferImage(self.scaler(), source, destination) };
        // Should the scaler accept the crop mode but fail to transfer with it,
        // fall back once rather than drop every frame, and say so. The caller
        // holds `gate`, so neither the scaler nor its mode changes meanwhile.
        if transfer_status != NO_ERR
            && self.scaling_mode.load(Ordering::Acquire) == SCALING_CROP
            && !self.scaler_fell_back.swap(true, Ordering::AcqRel)
        {
            crate::log(&format!(
                "scale: CropSourceToCleanAperture transfer failed (status {transfer_status}); using Letterbox"
            ));
            let mode = self.fall_back_from_crop();
            self.scaling_mode.store(mode, Ordering::Release);
            transfer_status =
                unsafe { VTPixelTransferSessionTransferImage(self.scaler(), source, destination) };
        }
        if transfer_status != NO_ERR {
            unsafe { CVPixelBufferRelease(destination) };
            return None;
        }
        if crate::log_enabled() && !self.scale_probed.swap(true, Ordering::AcqRel) {
            let mode = scaling_mode_name(self.scaling_mode.load(Ordering::Acquire));
            crate::frame_probe::log_first_scale(source, destination, mode);
        }
        Some(destination)
    }

    /// Keep `source` as the newest frame not yet encoded, replacing any older
    /// one. The held buffer is reused in place: it has never been handed to
    /// the encoder, so nothing else references it.
    fn hold(
        &self,
        gate: &mut Gate,
        source: CVPixelBufferRef,
        pts_us: u64,
        stamp: HoldStamp,
        wait: Duration,
    ) {
        let reuse = gate.held.take().map_or(ptr::null_mut(), |held| held.image);
        let Some(image) = self.scaled_copy(source, reuse) else {
            self.forget_kept(gate);
            return;
        };
        gate.held = Some(HeldFrame {
            image,
            pts_us,
            due: Instant::now() + wait,
            stamp,
        });
        self.signal.wake.notify_one();
    }

    fn discard_held(&self, gate: &mut Gate) {
        if let Some(held) = gate.held.take() {
            unsafe { CVPixelBufferRelease(held.image) };
        }
    }

    /// Take ownership of `image`, just encoded, as the kept frame
    /// if its capture-time `stamp` was settled and the hold has not moved
    /// since; otherwise release it. The previous one goes either way.
    fn keep(&self, gate: &mut Gate, image: CVPixelBufferRef, pts_us: u64, stamp: HoldStamp) {
        self.forget_kept(gate);
        if self.hold.as_ref().is_some_and(|hold| hold.may_keep(stamp)) {
            gate.kept = Some(KeptFrame {
                image,
                pts_us,
                at: Instant::now(),
                stamp,
            });
        } else {
            unsafe { CVPixelBufferRelease(image) };
        }
    }

    fn forget_kept(&self, gate: &mut Gate) {
        if let Some(kept) = gate.kept.take() {
            unsafe { CVPixelBufferRelease(kept.image) };
        }
    }

    /// Answer a key frame request nothing else will (a consumer
    /// attached to a still screen) by encoding the kept frame again, forced
    /// to a key frame by the pending request. Its time is the kept frame's
    /// plus the time since, on the source's clock. The hold is read again
    /// first, so any change since the frame's capture drops it, and a frame
    /// is not repeated before the hold's boundary. The caller holds `gate`
    /// and has nothing held. Returns how long to wait before trying again
    /// when the encoder is full.
    fn repeat_kept(&self, gate: &mut Gate) -> Option<Duration> {
        let hold = self.hold.as_ref()?;
        let requested = self.callback.stream.keyframe_request_generation();
        if requested
            == self
                .last_keyframe_request_generation
                .load(Ordering::Acquire)
            || requested == gate.repeat_generation
        {
            return None;
        }
        let stamp = gate.kept.as_ref().map_or(NEVER, |kept| kept.stamp);
        if !hold.may_keep(stamp) {
            self.forget_kept(gate);
            gate.repeat_generation = requested;
            return None;
        }
        if !hold.may_repeat(stamp) {
            gate.repeat_generation = requested;
            return None;
        }
        if !self.reserve_slot() {
            return Some(self.busy_retry());
        }
        gate.repeat_generation = requested;
        let Some(kept) = gate.kept.as_ref() else {
            self.release_slot();
            return None;
        };
        let (image, age) = (kept.image, kept.at.elapsed());
        let elapsed_us = u64::try_from(age.as_micros()).unwrap_or(u64::MAX);
        let pts_us = kept
            .pts_us
            .saturating_add(elapsed_us)
            .max(gate.last_submit_us + 1);
        let followed_us = gate
            .repeated
            .map_or(gate.last_submit_us, |(_, followed)| followed);
        gate.repeated = Some((pts_us, followed_us));
        gate.last_submit_us = pts_us;
        self.encode_reserved(image, pts_us);
        crate::log(&format!(
            "repeat: the frame kept {} ms ago re-encoded as a key frame for a new consumer",
            age.as_millis()
        ));
        None
    }

    /// Wait for the held frame to fall due, then encode it under the same lock
    /// `submit_image` takes, so a newer frame encoded first has already
    /// discarded it. Exits when the encoder closes.
    fn run_flusher(&self) {
        let mut gate = self.lock_gate();
        loop {
            if gate.closed {
                return;
            }
            let Some(due) = gate.held.as_ref().map(|held| held.due) else {
                gate = match self.repeat_kept(&mut gate) {
                    Some(retry) => {
                        self.signal
                            .wake
                            .wait_timeout(gate, retry)
                            .unwrap_or_else(|error| error.into_inner())
                            .0
                    }
                    None if self.hold.as_ref().is_some_and(|hold| hold.awaiting_clear()) => {
                        self.signal
                            .wake
                            .wait_timeout(gate, HOLD_POLL)
                            .unwrap_or_else(|error| error.into_inner())
                            .0
                    }
                    None => self
                        .signal
                        .wake
                        .wait(gate)
                        .unwrap_or_else(|error| error.into_inner()),
                };
                continue;
            };
            let now = Instant::now();
            if now < due {
                gate = self
                    .signal
                    .wake
                    .wait_timeout(gate, due - now)
                    .unwrap_or_else(|error| error.into_inner())
                    .0;
                continue;
            }
            if !self.reserve_slot() {
                if let Some(held) = gate.held.as_mut() {
                    held.due = now + self.busy_retry();
                }
                continue;
            }
            let Some(held) = gate.held.take() else {
                self.release_slot();
                continue;
            };
            gate.last_submit_us = held.pts_us;
            gate.repeated = None;
            self.encode_reserved(held.image, held.pts_us);
            self.keep(&mut gate, held.image, held.pts_us, held.stamp);
        }
    }

    /// Encode an output-sized image. The caller holds the gate and has
    /// reserved an in-flight slot, which this releases if the encode fails.
    fn encode_reserved(&self, image: CVPixelBufferRef, pts_us: u64) {
        let requested_keyframe_generation = self.callback.stream.keyframe_request_generation();
        let force_keyframe = requested_keyframe_generation
            != self
                .last_keyframe_request_generation
                .load(Ordering::Acquire);
        let frame_properties = if force_keyframe {
            dictionary_with_pointer(
                unsafe { kVTEncodeFrameOptionKey_ForceKeyFrame }.cast(),
                unsafe { kCFBooleanTrue },
            )
        } else {
            ptr::null()
        };

        let mut flags = 0;
        let encode_status = unsafe {
            VTCompressionSessionEncodeFrame(
                self.session,
                image,
                time_us(pts_us),
                INVALID_TIME,
                frame_properties,
                ptr::null_mut(),
                &mut flags,
            )
        };
        if !frame_properties.is_null() {
            unsafe { CFRelease(frame_properties.cast()) };
        }
        // The iOS Simulator's software H.264 encoder holds its output until it
        // is flushed, so without this no frame, and not even the codec
        // configuration, ever reaches a viewer. A device's hardware
        // encoder delivers on its own and is left exactly as it was.
        #[cfg(any(target_abi = "sim", target_arch = "x86_64"))]
        if encode_status == NO_ERR {
            unsafe {
                let _ = VTCompressionSessionCompleteFrames(self.session, INVALID_TIME);
            }
        }
        if encode_status == NO_ERR && force_keyframe && !frame_properties.is_null() {
            self.last_keyframe_request_generation
                .store(requested_keyframe_generation, Ordering::Release);
        } else if encode_status != NO_ERR {
            self.release_slot();
        }
    }
}

impl Drop for VideoEncoder {
    fn drop(&mut self) {
        // Teardown order. First the attach waker is unregistered
        // (a newer encoder's is left alone), so no new attach reaches this
        // encoder; one already running holds only the `Signal`. Then the
        // flusher is stopped and joined: once joined, nothing but this encoder
        // references the core, so the core, its session and its broadcaster
        // reference are dropped here, on the caller's thread.
        if let Some(waker) = self.waker.take() {
            self.core.callback.stream.remove_attach_waker(&waker);
        }
        {
            let mut gate = self.core.lock_gate();
            gate.closed = true;
            self.core.discard_held(&mut gate);
            self.core.forget_kept(&mut gate);
        }
        self.core.signal.wake.notify_all();
        if let Some(flusher) = self.flusher.take() {
            let _ = flusher.join();
        }
    }
}

impl Drop for EncoderCore {
    fn drop(&mut self) {
        // The gate is shared with the waker's `Signal`, so it is locked, not
        // borrowed mutably; nothing else can hold it once the flusher is gone.
        let (held, kept) = {
            let mut gate = self.lock_gate();
            (gate.held.take(), gate.kept.take())
        };
        if let Some(held) = held {
            unsafe { CVPixelBufferRelease(held.image) };
        }
        if let Some(kept) = kept {
            unsafe { CVPixelBufferRelease(kept.image) };
        }
        unsafe {
            let _ = VTCompressionSessionCompleteFrames(self.session, INVALID_TIME);
            VTCompressionSessionInvalidate(self.session);
            CFRelease(self.session.cast());
            let scaler = self.scaler();
            VTPixelTransferSessionInvalidate(scaler);
            CFRelease(scaler.cast());
        }
    }
}

/// Average target plus `DataRateLimits` ([bytes, seconds]) so the requested
/// cap is a ceiling rather than a long-run average the encoder may overshoot.
fn apply_bitrate(session: VTCompressionSessionRef, bitrate: u32) {
    set_i32_property(
        session,
        unsafe { kVTCompressionPropertyKey_AverageBitRate },
        bitrate as i32,
    );
    let bytes_per_second = number_i64(i64::from(bitrate) / 8);
    let window_seconds = number_i32(1);
    let limits = array_of_two(bytes_per_second, window_seconds);
    if !limits.is_null() {
        unsafe {
            let _ = VTSessionSetProperty(
                session,
                kVTCompressionPropertyKey_DataRateLimits,
                limits.cast(),
            );
            CFRelease(limits.cast());
        }
    }
    if !bytes_per_second.is_null() {
        unsafe { CFRelease(bytes_per_second) };
    }
    if !window_seconds.is_null() {
        unsafe { CFRelease(window_seconds) };
    }
}

fn set_i32_property(session: VTCompressionSessionRef, key: CFStringRef, value: i32) {
    let number = number_i32(value);
    if number.is_null() {
        return;
    }
    unsafe {
        let _ = VTSessionSetProperty(session, key, number);
        CFRelease(number);
    }
}

unsafe extern "C" fn compression_output(
    refcon: *mut c_void,
    _source_frame_refcon: *mut c_void,
    status: OSStatus,
    _info_flags: u32,
    sample_buffer: CMSampleBufferRef,
) {
    if refcon.is_null() {
        return;
    }
    let state = &*(refcon.cast::<VideoCallbackState>());
    state.in_flight.fetch_sub(1, Ordering::AcqRel);
    if status != NO_ERR || sample_buffer.is_null() || !CMSampleBufferDataIsReady(sample_buffer) {
        return;
    }

    let format = CMSampleBufferGetFormatDescription(sample_buffer);
    let key_frame = is_key_frame(sample_buffer);
    if key_frame && !format.is_null() {
        if let Some((parameter_sets, nal_header_length)) = h264_parameter_sets(format) {
            state
                .nal_header_length
                .store(nal_header_length, Ordering::Release);
            let mut last = state
                .last_parameter_sets
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if *last != parameter_sets {
                *last = parameter_sets.clone();
                if let Some(packet) = framing::packet(&parameter_sets, 0, true, false) {
                    state.stream.send_config(packet);
                }
            }
        }
    }

    let block = CMSampleBufferGetDataBuffer(sample_buffer);
    if block.is_null() {
        return;
    }
    let length = CMBlockBufferGetDataLength(block);
    if length == 0 || length > u32::MAX as usize {
        return;
    }
    let mut avcc = vec![0u8; length];
    if CMBlockBufferCopyDataBytes(block, 0, length, avcc.as_mut_ptr().cast()) != NO_ERR {
        return;
    }
    let nal_header_length = state.nal_header_length.load(Ordering::Acquire);
    let Some(annex_b) = avcc_to_annex_b(&avcc, nal_header_length) else {
        return;
    };
    let presentation_us = pts_us(CMSampleBufferGetPresentationTimeStamp(sample_buffer));
    if let Some(packet) = framing::packet(&annex_b, presentation_us, false, key_frame) {
        // A key frame is the stream's only restart point, so the transport is
        // told which access units are one: it admits nothing that depends on a
        // run it had to drop until the next one arrives.
        state.stream.send_media(packet, key_frame);
    }
}

unsafe fn is_key_frame(sample_buffer: CMSampleBufferRef) -> bool {
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sample_buffer, false);
    if attachments.is_null() || CFArrayGetCount(attachments) == 0 {
        return true;
    }
    let first = CFArrayGetValueAtIndex(attachments, 0) as CFDictionaryRef;
    first.is_null() || !CFDictionaryContainsKey(first, kCMSampleAttachmentKey_NotSync.cast())
}

unsafe fn h264_parameter_sets(format: CMFormatDescriptionRef) -> Option<(Vec<u8>, usize)> {
    let mut result = Vec::new();
    let mut expected_header_length = None;
    for index in 0..2 {
        let mut bytes = ptr::null();
        let mut size = 0;
        let mut count = 0;
        let mut nal_header_length = 0;
        if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format,
            index,
            &mut bytes,
            &mut size,
            &mut count,
            &mut nal_header_length,
        ) != NO_ERR
            || bytes.is_null()
            || size == 0
            || count < 2
            || !(1..=4).contains(&nal_header_length)
        {
            return None;
        }
        let header_length = nal_header_length as usize;
        if expected_header_length.is_some_and(|expected| expected != header_length) {
            return None;
        }
        expected_header_length = Some(header_length);
        result.extend_from_slice(&[0, 0, 0, 1]);
        let parameter_set = slice::from_raw_parts(bytes, size);
        // State that the stream never reorders frames, so decoders
        // stop buffering a worst-case reorder window.
        match crate::sps::add_no_reorder_vui(parameter_set) {
            Some(rewritten) => result.extend_from_slice(&rewritten),
            None => result.extend_from_slice(parameter_set),
        }
    }
    Some((result, expected_header_length?))
}

fn avcc_to_annex_b(input: &[u8], nal_header_length: usize) -> Option<Vec<u8>> {
    if !(1..=4).contains(&nal_header_length) {
        return None;
    }
    let mut offset = 0usize;
    let mut output = Vec::with_capacity(input.len() + 16);
    while offset < input.len() {
        let end_of_length = offset.checked_add(nal_header_length)?;
        let length_bytes = input.get(offset..end_of_length)?;
        let nal_length = length_bytes
            .iter()
            .fold(0usize, |length, byte| (length << 8) | usize::from(*byte));
        offset = end_of_length;
        let nal_end = offset.checked_add(nal_length)?;
        let nal = input.get(offset..nal_end)?;
        if nal.is_empty() {
            return None;
        }
        output.extend_from_slice(&[0, 0, 0, 1]);
        output.extend_from_slice(nal);
        offset = nal_end;
    }
    (!output.is_empty()).then_some(output)
}
