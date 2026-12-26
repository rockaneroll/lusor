//! May the encoder keep, and repeat, the last frame it encoded?
//!
//! ReplayKit only delivers a frame when the screen changes, so a recording
//! that attaches to a still screen would wait for the next change before it
//! gets a key frame. The encoder therefore keeps its last frame and encodes it
//! again as a key frame when a consumer attaches. That frame must never come
//! from a secret write: the Mac bridge's capture fence keeps media off the
//! Mac during the write, but the extension keeps encoding the typing screen
//! to no consumer, and a repeat of it at the next recording's start would
//! show what the fence hid.
//!
//! The runner, which is the only process that types a secret, publishes a
//! darwin notify counter (`LusorPublishSecretTyping` in
//! LusorAgentCommands.m): odd while a write runs, even otherwise.
//!
//! Eligibility is decided on one clock, the host time clock
//! (`CMClockGetHostTimeClock`, i.e. `mach_absolute_time`), which is the clock
//! ReplayKit stamps a sample's presentation time on. The hold keeps two times
//! on that clock: when it last cleared, and its boundary. Neither exists while
//! the counter is odd, unread, unexpected or the broadcast is paused. A clean
//! even value clears it at host-now, and its boundary is [`SECRET_TAIL`] +
//! [`CLOCK_MARGIN`] (3 s) later (iOS shows a secure field's last character
//! for a moment; the Mac fence holds the same 2 s tail). Resuming a pause
//! clears it, and sets its boundary, at host-now.
//!
//! Every frame's stamp reads the counter, and while the hold is not clear the
//! encoder also reads it on a short timer ([`SecretHold::awaiting_clear`]), so
//! it clears when the write ends even if no frame follows.
//!
//! A frame is judged by two times ([`SecretHold::stamp`]), and is settled only
//! if **both** are at or after the hold cleared:
//! - its capture time: the sample's own presentation time, never when it
//!   reached the encoder, so a frame delayed by locking, encoder rotation or
//!   backpressure is judged by when it was captured;
//! - its arrival time: host-now read on the first line of the sample callback
//!   (`LusorBroadcastSampleHandler.m`), before any lock or rotation, so the
//!   decision holds even if the presentation time were not on the host clock.
//!
//! A settled frame may be kept ([`SecretHold::may_keep`]), and is repeated
//! ([`SecretHold::may_repeat`]) only once host-now has passed the boundary.
//! A kept frame is always the newest frame the encoder took, so a repeat after
//! the boundary shows the screen as it is then: had the screen changed since,
//! ReplayKit would have delivered the newer frame and it would be kept
//! instead. That is how a screen that stays still through and after a write
//! still gets a key frame.
//!
//! The clock assumption is also checked on every sample
//! ([`SecretHold::observe_clock`]): a presentation time later than its own
//! arrival means it is not on the host clock, and the hold then never allows
//! a keep or a repeat again for the life of the extension (logged once). The
//! arrival − presentation spread is logged at most once a minute (count, min,
//! median) so a phone run can confirm the clock.
//!
//! Residual: a frame captured just before the hold cleared is misjudged only
//! if its presentation time is wrong forward (yet never past its own arrival)
//! AND ReplayKit delivered it more than [`CLOCK_MARGIN`] after it was
//! captured, so that it also arrives after the hold cleared.
//!
//! A stamp also carries the hold's generation, which moves on every change
//! seen (a notify post, a failed read, a pause or resume). A frame is kept only
//! if its stamp is settled and the generation is unchanged when it is kept,
//! and repeated only if it is still unchanged at the repeat.
//!
//! Anything unexpected fails closed: a registration failure (never keeps), an
//! unreadable state, a counter that moved by more than one write (anything but
//! +1 from odd or +2 from even), or a presentation time after its arrival.
//!
//! Residual: darwin notify names are global and any app on the phone may set
//! this state. A spoofed odd value only disables repeats; a spoofed clean even
//! value during a real write could start the tail early. The runner turns an
//! end it finds already even into a fail-closed odd state, which bounds a
//! single spoof but does not authenticate the channel.

use crate::apple::host_now_us;
use std::ffi::{c_char, c_int};
use std::sync::Mutex;
use std::time::Duration;

/// Same name as `LusorSecretHoldNotification` in LusorAgentCommands.m.
const SECRET_HOLD_NOTIFICATION: &[u8] = b"ai.lusor.broadcast.secret-hold\0";
/// The Mac bridge's `SECRET_FRAME_TAIL`.
const SECRET_TAIL: Duration = Duration::from_secs(2);
/// Added to the tail: a frame captured before the boundary is let through
/// only if ReplayKit delivered it more than this late.
const CLOCK_MARGIN: Duration = Duration::from_secs(1);
/// How often the arrival − presentation spread is logged, at most.
const CLOCK_LOG_EVERY: Duration = Duration::from_secs(60);
/// Samples kept for one spread line (a minute at 60 fps).
const CLOCK_LOG_SAMPLES: usize = 3600;

const NOTIFY_STATUS_OK: u32 = 0;
const NOTIFY_CHECK_FALSE: c_int = 0;
const NOTIFY_CHECK_TRUE: c_int = 1;

extern "C" {
    fn notify_register_check(name: *const c_char, out_token: *mut c_int) -> u32;
    fn notify_check(token: c_int, check: *mut c_int) -> u32;
    fn notify_get_state(token: c_int, state: *mut u64) -> u32;
}

fn micros(duration: Duration) -> u64 {
    u64::try_from(duration.as_micros()).unwrap_or(u64::MAX)
}

/// The hold as a frame's capture saw it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct HoldStamp {
    pub generation: u64,
    /// The frame was captured, and arrived, at or after the hold cleared.
    pub settled: bool,
}

/// A stamp that is never settled: for frames from a source without a hold.
pub const NEVER: HoldStamp = HoldStamp {
    generation: u64::MAX,
    settled: false,
};

struct HoldState {
    /// Bumped on every change seen.
    generation: u64,
    /// The last counter value read, `None` before the first read or after a
    /// failed one.
    last: Option<u64>,
    /// Host-clock microseconds when the counter last read clean; `None`
    /// while it allows nothing.
    cleared_us: Option<u64>,
    /// The same for pauses: `None` while paused, the resume time after one.
    pause_from_us: Option<u64>,
    /// A sample's presentation time was later than its arrival: nothing is
    /// kept or repeated again.
    clock_broken: bool,
    /// Arrival − presentation, in microseconds, since the last spread line.
    spread_us: Vec<u64>,
    spread_logged_us: u64,
}

pub struct SecretHold {
    /// `None` if registration failed: nothing is ever kept.
    token: Option<c_int>,
    state: Mutex<HoldState>,
}

impl SecretHold {
    pub fn new() -> Self {
        let mut token: c_int = 0;
        let registered =
            unsafe { notify_register_check(SECRET_HOLD_NOTIFICATION.as_ptr().cast(), &mut token) }
                == NOTIFY_STATUS_OK;
        if !registered {
            crate::log("secret hold: registration failed; the last frame is never repeated");
        }
        Self {
            token: registered.then_some(token),
            // Nothing allowed until the first read, which the first
            // `notify_check` always reports as a change.
            state: Mutex::new(HoldState {
                generation: 0,
                last: None,
                cleared_us: None,
                pause_from_us: Some(0),
                clock_broken: false,
                spread_us: Vec::new(),
                spread_logged_us: 0,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HoldState> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// A pause, and a resume, are changes: frames stamped before either are
    /// never kept, nothing captured while paused is settled, and a resume
    /// clears the hold at its own host time.
    pub fn set_paused(&self, paused: bool) {
        let mut state = self.lock();
        if state.pause_from_us.is_none() != paused {
            state.pause_from_us = (!paused).then(host_now_us);
            state.generation = state.generation.wrapping_add(1);
        }
    }

    /// Check the clock assumption on one sample: `capture_us` is its
    /// presentation time and `arrival_us` the host time read on the first line
    /// of the sample callback. A presentation time later than its arrival is
    /// not on the host clock: every stamp is invalidated and none is settled
    /// again. Also collects the spread for the once-a-minute log line.
    pub fn observe_clock(&self, capture_us: u64, arrival_us: u64) {
        if capture_us == 0 || arrival_us == 0 {
            return;
        }
        let mut state = self.lock();
        if capture_us > arrival_us {
            if !state.clock_broken {
                state.clock_broken = true;
                state.generation = state.generation.wrapping_add(1);
                crate::log(&format!(
                    "secret hold: presentation time {capture_us} us is after its arrival {arrival_us} us; the clock is not the host clock, the last frame is never repeated again"
                ));
            }
            return;
        }
        if state.spread_us.len() < CLOCK_LOG_SAMPLES {
            state.spread_us.push(arrival_us - capture_us);
        }
        if state.spread_logged_us == 0 {
            state.spread_logged_us = arrival_us;
        } else if arrival_us.saturating_sub(state.spread_logged_us) >= micros(CLOCK_LOG_EVERY) {
            let mut spread = std::mem::take(&mut state.spread_us);
            spread.sort_unstable();
            crate::log(&format!(
                "clock: arrival-pts us n={} min={} median={}",
                spread.len(),
                spread[0],
                spread[spread.len() / 2]
            ));
            state.spread_logged_us = arrival_us;
        }
    }

    /// Stamp a frame captured at `capture_us` (its sample's presentation time)
    /// that arrived at `arrival_us` (host time on the first line of the sample
    /// callback), both host-clock microseconds.
    pub fn stamp(&self, capture_us: u64, arrival_us: u64) -> HoldStamp {
        let Some(token) = self.token else {
            return NEVER;
        };
        let mut state = self.lock();
        self.poll(token, &mut state);
        let settled = !state.clock_broken
            && capture_us != 0
            && capture_us <= arrival_us
            && state
                .cleared_us()
                .is_some_and(|cleared| capture_us >= cleared && arrival_us >= cleared);
        HoldStamp {
            generation: state.generation,
            settled,
        }
    }

    /// May a frame stamped `stamp` be kept? Only if it is settled and the
    /// hold has not changed since.
    pub fn may_keep(&self, stamp: HoldStamp) -> bool {
        self.boundary_if_unchanged(stamp).is_some()
    }

    /// May a kept frame stamped `stamp` be repeated now? Only if it may still
    /// be kept and host-now has passed the hold's boundary.
    pub fn may_repeat(&self, stamp: HoldStamp) -> bool {
        self.boundary_if_unchanged(stamp)
            .is_some_and(|boundary| host_now_us() >= boundary)
    }

    /// Read the counter now: whether the hold has not cleared. A caller that
    /// gets `true` reads again on a short timer until it clears.
    pub fn awaiting_clear(&self) -> bool {
        let Some(token) = self.token else {
            return false;
        };
        let mut state = self.lock();
        self.poll(token, &mut state);
        state.cleared_us.is_none()
    }

    fn boundary_if_unchanged(&self, stamp: HoldStamp) -> Option<u64> {
        let token = self.token?;
        let mut state = self.lock();
        self.poll(token, &mut state);
        (stamp.settled && stamp.generation == state.generation && !state.clock_broken)
            .then(|| state.boundary_us())
            .flatten()
    }

    fn poll(&self, token: c_int, state: &mut HoldState) {
        let mut check: c_int = NOTIFY_CHECK_FALSE;
        let status = unsafe { notify_check(token, &mut check) };
        if status == NOTIFY_STATUS_OK && check == NOTIFY_CHECK_FALSE {
            return;
        }
        state.generation = state.generation.wrapping_add(1);
        let mut value = 0u64;
        let read = status == NOTIFY_STATUS_OK
            && check == NOTIFY_CHECK_TRUE
            && unsafe { notify_get_state(token, &mut value) } == NOTIFY_STATUS_OK;
        if read {
            Self::advance(state, value);
        } else {
            state.last = None;
            state.cleared_us = None;
        }
    }

    fn advance(state: &mut HoldState, value: u64) {
        let odd = value % 2 == 1;
        // A clean even read: the first one (or the first after a failed read),
        // the end of the write that was running (+1 from odd), or a whole
        // write between two reads (+2 from even). A value read again neither
        // starts nor ends a hold.
        let clean = match state.last {
            None => true,
            Some(last) if last % 2 == 1 => value == last.wrapping_add(1),
            Some(last) => value == last.wrapping_add(2),
        };
        if odd {
            state.cleared_us = None;
        } else if state.last != Some(value) {
            if clean {
                state.cleared_us = Some(host_now_us());
            } else {
                crate::log("secret hold: the counter moved unexpectedly; holding");
                state.cleared_us = None;
            }
        }
        state.last = Some(value);
    }
}

impl HoldState {
    fn cleared_us(&self) -> Option<u64> {
        Some(self.cleared_us?.max(self.pause_from_us?))
    }

    fn boundary_us(&self) -> Option<u64> {
        let tail = micros(SECRET_TAIL) + micros(CLOCK_MARGIN);
        Some(
            self.cleared_us?
                .saturating_add(tail)
                .max(self.pause_from_us?),
        )
    }
}
