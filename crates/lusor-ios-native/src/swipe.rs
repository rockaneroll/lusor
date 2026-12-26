//! Pure touch-event planner for paced swipes and drags (no I/O).
//!
//! The finger rests 80 ms before moving (some lists ignore a touch that moves
//! on its first frame), travels over `duration_ms`, holds `hold_ms` at the end
//! with quadratic ease-out so the list does not glide on lift, and releases.
//! Requests with `catch_after_ms` / `catch_hold_ms` translate into a
//! stop-before-lift hold (100..300 ms, default 150 ms) without issuing a second
//! touch.

/// Rest before travel in milliseconds.
pub const REST_MS: f64 = 80.0;
/// One travel sample per 10 ms: the phone times a gesture by arrival.
pub const STEP_MS: f64 = 10.0;
pub const MIN_DURATION_MS: f64 = 50.0;
pub const MAX_DURATION_MS: f64 = 5000.0;
pub const MAX_HOLD_MS: f64 = 2000.0;
pub const CATCH_HOLD_MIN_MS: f64 = 100.0;
pub const CATCH_HOLD_MAX_MS: f64 = 300.0;
pub const CATCH_HOLD_DEFAULT_MS: f64 = 150.0;
/// Default swipe duration in milliseconds when none is given.
pub const DEFAULT_DURATION_MS: f64 = 300.0;

/// One touchscreen report: contact (`down`) or release, at HID coordinates,
/// `at_ms` after the start of the touch.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ev {
    pub down: bool,
    pub x: u16,
    pub y: u16,
    pub at_ms: f64,
}

/// The requested swipe, clamped.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spec {
    pub duration_ms: f64,
    pub hold_ms: f64,
}

impl Spec {
    /// From the request's keys. Either catch key asks for a stop-before-lift:
    /// the hold is at least `catch_hold_ms` (the delay has no meaning without
    /// a second touch and is ignored). Values are clamped.
    pub fn new(
        duration_ms: Option<f64>,
        hold_ms: Option<f64>,
        catch_after_ms: Option<f64>,
        catch_hold_ms: Option<f64>,
    ) -> Spec {
        let finite = |v: Option<f64>| v.filter(|v| v.is_finite());
        let duration = finite(duration_ms)
            .unwrap_or(DEFAULT_DURATION_MS)
            .clamp(MIN_DURATION_MS, MAX_DURATION_MS);
        let mut hold = finite(hold_ms).unwrap_or(0.0).clamp(0.0, MAX_HOLD_MS);
        let (after, ch) = (finite(catch_after_ms), finite(catch_hold_ms));
        if after.is_some() || ch.is_some() {
            let rest = ch
                .unwrap_or(CATCH_HOLD_DEFAULT_MS)
                .clamp(CATCH_HOLD_MIN_MS, CATCH_HOLD_MAX_MS);
            hold = hold.max(rest);
        }
        Spec {
            duration_ms: duration,
            hold_ms: hold,
        }
    }
}

/// A resting sample: the point itself, one HID unit (0.014 pt) off on every
/// other sample, so the phone sees move events and not dropped duplicates.
fn rest_point((x, y): (u16, u16), t_ms: f64) -> (u16, u16) {
    let odd = (t_ms / STEP_MS) as u64 % 2 == 1;
    match (odd, y) {
        (false, _) => (x, y),
        (true, u16::MAX) => (x, y - 1),
        (true, _) => (x, y + 1),
    }
}

/// The swipe's touch: rest, travel, hold, lift.
pub fn swipe_events(a: (u16, u16), b: (u16, u16), spec: &Spec) -> Vec<Ev> {
    let at = |down, (x, y): (u16, u16), at_ms| Ev { down, x, y, at_ms };
    let steps = ((spec.duration_ms / STEP_MS).ceil() as u32).max(2);
    let mut v = vec![at(true, a, 0.0), at(true, a, REST_MS)];
    for i in 1..=steps {
        let t = i as f64 / steps as f64;
        // A swipe that holds decelerates into the hold, as a finger does: the
        // phone lifts with the speed of the last move, and identical rest
        // samples did not zero it (live, iOS 27.2: 200 pt in 400 ms + 300 ms
        // hold coasted to 410 pt, 171 pt with this). Quadratic ease-out.
        let d = if spec.hold_ms > 0.0 {
            1.0 - (1.0 - t) * (1.0 - t)
        } else {
            t
        };
        let p = |p1: u16, p2: u16| (p1 as f64 + (p2 as f64 - p1 as f64) * d).round() as u16;
        v.push(at(
            true,
            (p(a.0, b.0), p(a.1, b.1)),
            REST_MS + spec.duration_ms * t,
        ));
    }
    let end_ms = REST_MS + spec.duration_ms;
    let mut t = STEP_MS;
    while t < spec.hold_ms {
        v.push(at(true, rest_point(b, t), end_ms + t));
        t += STEP_MS;
    }
    v.push(at(false, b, end_ms + spec.hold_ms.max(STEP_MS)));
    v
}
