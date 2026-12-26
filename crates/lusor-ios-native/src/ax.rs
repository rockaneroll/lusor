//! Accessibility state (`/state`) over the CoreDevice tunnel: one persistent
//! `axAuditDaemon.remoteAXService` DTX connection, opened on the first read. A
//! task collects the dump rounds the phone pushes and keeps only the latest
//! complete round (`InitialDump` + `AdditionalData`). A read sends
//! `clientNeedsAccessibility:` and waits for the next complete round that
//! started after it, then decodes and renders it into the Lusor `/state` shape.
//! Rounds are capped at 64 payloads and 4 MiB. No AppService call is made, so
//! `phone_state.packageName` is empty.
//!
//! Every `clientNeedsAccessibility:` makes the phone start a new
//! `AXPRemoteCacheManager`, which schedules its first dump on a 0.75 s
//! timer (iOS 27 AccessibilityPlatformTranslation). [`AxReader::ask`] sends
//! that request ahead of the read, so the read can take the round it brings
//! instead of paying the timer again.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use idevice::ReadWrite;
use idevice::dvt::message::AuxValue;
use idevice::dvt::remote_server::RemoteServerClient;
use idevice::services::rsd::RsdHandshake;
use idevice::tcp::handle::AdapterHandle;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::{DEVICE_TIMEOUT, Error, Result, axstate};

const SVC: &str = "com.apple.accessibility.axAuditDaemon.remoteAXService";
const ROUND_MAX_PAYLOADS: usize = 64;
const ROUND_MAX_BYTES: usize = 4 << 20;
const QUIET: Duration = Duration::from_millis(150);
/// Native timing for accessibility dumps: a dump can take 1.8-2.5 s to start
/// after a request, and re-asking restarts the dump. Wait longer before
/// re-asking so an in-progress round is not cancelled before its
/// AdditionalData arrives.
const REASK_AFTER_PAYLOAD: Duration = Duration::from_millis(5000);
const REASK_WITHOUT_PAYLOAD: Duration = Duration::from_millis(4000);
const ATTEMPT_LIMIT: Duration = Duration::from_secs(10);
const READ_BUDGET: Duration = Duration::from_secs(16);
const REOPEN_MIN_REMAINING: Duration = Duration::from_secs(2);

enum AttemptError {
    Transport(String),
    AttemptTimedOut(String),
    Deadline(String),
}

#[derive(Default)]
struct LiveState {
    cur: Vec<Vec<u8>>,
    cur_filled: bool,
    cur_started: Option<Instant>,
    seq: u64,
    /// (seq, round start, payloads) of the latest complete round.
    latest: Option<(u64, Instant, Vec<Vec<u8>>)>,
    last_payload: Option<Instant>,
    /// When the latest complete round's AdditionalData arrived (the
    /// round was complete from then on).
    filled_at: Option<Instant>,
    dead: Option<String>,
    rounds: u64,
    other_msgs: u64,
    dropped_rounds: u64,
}

struct AxLive {
    state: Arc<Mutex<LiveState>>,
    req: mpsc::UnboundedSender<bool>,
    task: JoinHandle<()>,
}

#[derive(Clone, Copy)]
pub(crate) struct Ask {
    pub(crate) at: Instant,
    seq: u64,
}

impl Drop for AxLive {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
pub(crate) struct AxReader {
    live: Option<AxLive>,
    ask: Option<Ask>,
}

/// Timing and size measurements for one accessibility `/state` read.
///
/// Contains only durations, byte counts, and counters (no screen text,
/// typed text, coordinates, or device identifiers).
#[derive(Clone, Copy, Default, Debug)]
pub struct Timing {
    /// Opening the AX connection (`0` when it was already live).
    pub open_ms: u64,
    /// Request to the accepted round's first payload (device latency).
    pub first_payload_ms: u64,
    /// Request to the round's `AdditionalData` (completion latency).
    pub round_filled_ms: u64,
    /// How long before the read its request went out (`0` when sent by the read).
    pub asked_before_ms: u64,
    /// Total wait duration including the quiet settle window.
    pub collect_ms: u64,
    /// Decode and render duration in milliseconds.
    pub decode_render_ms: u64,
    /// Total read duration in milliseconds.
    pub total_ms: u64,
    /// Total raw payload bytes decoded.
    pub payload_bytes: u64,
    /// Number of accessibility tree lines emitted.
    pub nodes_emitted: u64,
    /// Number of re-asks performed during this read.
    pub resent: u32,
    /// Number of AX connection reopens performed during this read.
    pub reopened: u32,
    /// Total complete rounds observed on this connection.
    pub rounds_seen: u64,
    /// Rounds dropped after hitting payload or byte caps.
    pub rounds_dropped: u64,
    /// Post-input settle gap waited before sending the request.
    pub settle_ms: u64,
    /// Elapsed time since the previous input (`None` if no input occurred yet).
    pub since_verb_ms: Option<u64>,
}

/// One round's raw payloads and timing metrics before decoding.
struct Round {
    payloads: Vec<Vec<u8>>,
    open_ms: u64,
    first_ms: u64,
    filled_ms: u64,
    asked_before_ms: u64,
    collect_ms: u64,
    resent: u32,
    reopened: u32,
    used_ask: Option<Instant>,
}

fn abandon_in_flight(live: &AxLive) -> std::result::Result<(Instant, u64), String> {
    let mut g = live.state.lock().unwrap();
    if let Some(d) = &g.dead {
        return Err(d.clone());
    }
    g.cur.clear();
    g.cur_filled = false;
    g.cur_started = None;
    Ok((Instant::now(), g.seq))
}

fn ms(d: Duration) -> u64 {
    d.as_millis() as u64
}

async fn open(tcp: &mut AdapterHandle, hs: &RsdHandshake) -> Result<AxLive> {
    let port = hs
        .services
        .get(SVC)
        .ok_or_else(|| Error::new("transport", "no remoteAXService in RSD"))?
        .port;
    let s = tcp
        .connect(port)
        .await
        .map_err(|e| Error::new("transport", format!("ax connect: {e}")))?;
    let stream: Box<dyn ReadWrite> = Box::new(s);
    let mut dtx = RemoteServerClient::with_label(stream, "ax");
    let mut caps = plist::Dictionary::new();
    caps.insert("com.apple.private.DTXConnection".into(), 1.into());
    caps.insert("com.apple.private.DTXBlockCompression".into(), 2.into());
    dtx.root_channel()
        .call_method(
            Some("_notifyOfPublishedCapabilities:"),
            Some(vec![AuxValue::archived_value(plist::Value::Dictionary(
                caps,
            ))]),
            false,
        )
        .await
        .map_err(|e| Error::new("transport", format!("ax caps: {e:?}")))?;
    let state = Arc::new(Mutex::new(LiveState::default()));
    let (req, mut rx) = mpsc::unbounded_channel::<bool>();
    let st = state.clone();
    let task = tokio::spawn(async move {
        let mut ch = dtx.root_channel();
        let fail = |e: String| {
            log::info!("AX live connection dead: {e}");
            st.lock().unwrap().dead = Some(e);
        };
        loop {
            let m = tokio::select! {
                on = rx.recv() => {
                    let Some(on) = on else { return };
                    if let Err(e) = ch
                        .call_method(Some("clientNeedsAccessibility:"), Some(vec![AuxValue::archived_value(on)]), true)
                        .await
                    {
                        return fail(format!("request: {e:?}"));
                    }
                    continue;
                }
                m = ch.read_message() => match m {
                    Ok(m) => m,
                    Err(e) => return fail(format!("read: {e:?}")),
                },
                _ = tokio::time::sleep(Duration::from_millis(50)) => continue,
            };
            if !matches!(&m.data, Some(plist::Value::String(s)) if s == "processDataFromRemoteDevice:")
            {
                let n = {
                    let mut g = st.lock().unwrap();
                    g.other_msgs += 1;
                    g.other_msgs
                };
                if n <= 40 {
                    let values = m.aux.as_ref().map_or(0, |a| a.values.len());
                    let bytes: usize = m
                        .aux
                        .iter()
                        .flat_map(|a| a.values.iter())
                        .filter_map(|v| match v {
                            AuxValue::Array(b) => Some(b.len()),
                            _ => None,
                        })
                        .sum();
                    log::info!(
                        "AX other msg ch={} values={values} bytes={bytes}",
                        m.message_header.channel
                    );
                    log::debug!("AX other msg data={:?}", m.data);
                }
                continue;
            }
            for v in m.aux.as_ref().map(|a| a.values.as_slice()).unwrap_or(&[]) {
                let AuxValue::Array(b) = v else { continue };
                if b.len() < 200 {
                    continue;
                }
                let initial = b.windows(26).any(|w| w == b"AXPTreeDumpTypeInitialDump");
                let additional = b.windows(29).any(|w| w == b"AXPTreeDumpTypeAdditionalData");
                let mut g = st.lock().unwrap();
                if g.rounds < 3 || g.dead.is_some() {
                    log::info!(
                        "AX payload {} B initial={initial} additional={additional} (+{} ms since the last)",
                        b.len(),
                        g.last_payload.map_or(0, |lp| ms(lp.elapsed()))
                    );
                }
                let cur_bytes: usize = g.cur.iter().map(|x| x.len()).sum();
                let over =
                    g.cur.len() >= ROUND_MAX_PAYLOADS || cur_bytes + b.len() > ROUND_MAX_BYTES;
                if initial || over {
                    if over {
                        g.dropped_rounds += 1;
                    }
                    g.cur.clear();
                    g.cur_filled = false;
                    g.cur_started = initial.then(Instant::now);
                }
                let Some(started) = g.cur_started else {
                    continue;
                };
                g.cur.push(b.clone());
                g.last_payload = Some(Instant::now());
                if additional && !g.cur_filled {
                    g.cur_filled = true;
                    g.filled_at = Some(Instant::now());
                    g.rounds += 1;
                }
                if g.cur_filled {
                    g.seq += 1;
                    let latest = (g.seq, started, g.cur.clone());
                    g.latest = Some(latest);
                }
            }
        }
    });
    Ok(AxLive { state, req, task })
}

impl AxReader {
    pub(crate) fn reset(&mut self) {
        self.live = None;
        self.ask = None;
    }

    pub(crate) fn ask(&mut self) -> bool {
        self.ask = None;
        let Some(live) = self.live.as_ref() else {
            return false;
        };
        let seq = {
            let g = live.state.lock().unwrap();
            if g.dead.is_some() {
                return false;
            }
            g.seq
        };
        let at = Instant::now();
        if live.req.send(true).is_err() {
            return false;
        }
        self.ask = Some(Ask { at, seq });
        true
    }

    pub(crate) fn asked(&self) -> Option<Instant> {
        self.ask.map(|ask| ask.at)
    }

    pub(crate) fn take_ask(&mut self) -> Option<Ask> {
        self.ask.take()
    }

    /// Payloads of the next complete round started after the request, once
    /// none has arrived for `QUIET`. Re-asks once on the same connection,
    /// then reopens once (engine `read_round`).
    async fn read_round(
        &mut self,
        tcp: &mut AdapterHandle,
        hs: &RsdHandshake,
        mut ask: Option<Ask>,
        superseded: &mut impl FnMut(Instant) -> bool,
        soft_deadline: Option<Instant>,
    ) -> Result<Round> {
        let now = Instant::now();
        if soft_deadline.is_some_and(|at| now >= at) {
            return Err(Error::new(
                DEVICE_TIMEOUT,
                "AX read deadline reached before starting",
            ));
        }
        let budget_deadline = now + READ_BUDGET;
        let round_deadline = soft_deadline.map_or(budget_deadline, |at| at.min(budget_deadline));
        let mut open_ms = 0;
        let (mut resent_total, mut reopened) = (0u32, 0u32);
        for attempt in 0..2 {
            let needs_open = self.live.as_ref().is_none_or(|l| {
                l.state
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .dead
                    .is_some()
            });
            if needs_open {
                ask = None;
                let remaining = round_deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    self.live = None;
                    return Err(Error::new(
                        DEVICE_TIMEOUT,
                        "AX read deadline reached before opening connection",
                    ));
                }
                let t = Instant::now();
                let live = match tokio::time::timeout(remaining, open(tcp, hs)).await {
                    Ok(Ok(live)) => live,
                    Ok(Err(e)) => {
                        self.live = None;
                        return Err(e);
                    }
                    Err(_) => {
                        self.live = None;
                        return Err(Error::new(
                            DEVICE_TIMEOUT,
                            format!("AX open timed out after {} ms", ms(t.elapsed())),
                        ));
                    }
                };
                self.live = Some(live);
                open_ms = ms(t.elapsed());
            }
            let live = self.live.as_ref().expect("AX live connection opened above");
            let begun = Instant::now();
            let started = match ask.take() {
                Some(ask) => Ok((ask.at, ask.seq, Some(ask.at))),
                None => match abandon_in_flight(live) {
                    Ok((now, start_seq)) => {
                        if live.req.send(true).is_err() {
                            Err(AttemptError::Transport("request channel closed".into()))
                        } else {
                            Ok((now, start_seq, None))
                        }
                    }
                    Err(d) => Err(AttemptError::Transport(d)),
                },
            };
            let res = match started {
                Err(e) => Err(e),
                Ok((mut t, mut start_seq, mut used_ask)) => {
                    let mut resent = 0u32;
                    let mut last_req = t;
                    let mut first_ms = 0u64;
                    loop {
                        if let Some(asked) = used_ask
                            && superseded(asked)
                        {
                            used_ask = None;
                            let (now, seq) = match abandon_in_flight(live) {
                                Ok(v) => v,
                                Err(d) => break Err(AttemptError::Transport(d)),
                            };
                            t = now;
                            last_req = now;
                            start_seq = seq;
                            first_ms = 0;
                            log::info!("AX: ahead ask superseded; asking again");
                            if live.req.send(true).is_err() {
                                break Err(AttemptError::Transport(
                                    "request channel closed".into(),
                                ));
                            }
                        }
                        let wait = {
                            let g = live.state.lock().unwrap_or_else(|p| p.into_inner());
                            if let Some(d) = &g.dead {
                                break Err(AttemptError::Transport(d.clone()));
                            }
                            if first_ms == 0
                                && let Some(lp) = g.last_payload.filter(|lp| *lp > t)
                            {
                                first_ms = ms(lp - t);
                            }
                            let fresh = g.latest.as_ref().is_some_and(|x| x.1 >= t);
                            let quiet = g.last_payload.is_none_or(|lp| lp.elapsed() >= QUIET);
                            if g.seq > start_seq && fresh && quiet {
                                break Ok((
                                    g.latest.as_ref().map(|x| x.2.clone()).unwrap_or_default(),
                                    t,
                                    first_ms,
                                    used_ask,
                                ));
                            }
                            let lp = g.last_payload.filter(|lp| *lp > t);
                            let since = lp.unwrap_or(t).max(last_req).elapsed();
                            let limit = if lp.is_some() {
                                REASK_AFTER_PAYLOAD
                            } else {
                                REASK_WITHOUT_PAYLOAD
                            };
                            since > limit
                        };
                        let remaining = round_deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            break Err(AttemptError::Deadline(format!(
                                "no complete AX round before deadline ({} ms)",
                                ms(begun.elapsed())
                            )));
                        }
                        if begun.elapsed() > ATTEMPT_LIMIT {
                            break Err(AttemptError::AttemptTimedOut(format!(
                                "no complete AX round after {} ms",
                                ms(begun.elapsed())
                            )));
                        }
                        if wait && resent < 1 {
                            resent += 1;
                            resent_total += 1;
                            used_ask = None;
                            let (now, seq) = match abandon_in_flight(live) {
                                Ok(v) => v,
                                Err(d) => break Err(AttemptError::Transport(d)),
                            };
                            t = now;
                            last_req = now;
                            start_seq = seq;
                            first_ms = 0;
                            log::info!("AX: round incomplete; asking again");
                            if live.req.send(true).is_err() {
                                break Err(AttemptError::Transport(
                                    "request channel closed".into(),
                                ));
                            }
                        }
                        tokio::time::sleep(Duration::from_millis(20).min(remaining)).await;
                    }
                }
            };
            match res {
                Ok((p, t, first_ms, used_ask)) => {
                    let filled_ms = live
                        .state
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .filled_at
                        .filter(|f| *f >= t)
                        .map_or(0, |f| ms(f - t));
                    return Ok(Round {
                        payloads: p,
                        open_ms,
                        first_ms,
                        filled_ms,
                        asked_before_ms: used_ask
                            .map_or(0, |asked| ms(begun.saturating_duration_since(asked))),
                        collect_ms: ms(begun.elapsed()),
                        resent: resent_total,
                        reopened,
                        used_ask,
                    });
                }
                Err(err) => {
                    self.live = None;
                    let remaining = round_deadline.saturating_duration_since(Instant::now());
                    match err {
                        AttemptError::Transport(e) => {
                            if e.contains("adapter closed") {
                                return Err(Error::new("transport", e));
                            }
                            if attempt == 1 {
                                return Err(Error::new("transport", e));
                            }
                            if remaining < REOPEN_MIN_REMAINING {
                                log::info!(
                                    "AX read failed: {e}; skipping reopen ({} ms left)",
                                    ms(remaining)
                                );
                                return Err(Error::new(DEVICE_TIMEOUT, e));
                            }
                            log::info!("AX read failed: {e}; reopening");
                            reopened += 1;
                        }
                        AttemptError::AttemptTimedOut(e) => {
                            if attempt == 1 || remaining < REOPEN_MIN_REMAINING {
                                log::info!(
                                    "AX read failed: {e}; returning timeout ({} ms left)",
                                    ms(remaining)
                                );
                                return Err(Error::new(DEVICE_TIMEOUT, e));
                            }
                            log::info!("AX read failed: {e}; reopening");
                            reopened += 1;
                        }
                        AttemptError::Deadline(e) => {
                            log::info!("AX read hit budget deadline: {e}");
                            return Err(Error::new(DEVICE_TIMEOUT, e));
                        }
                    }
                }
            }
        }
        Err(Error::new(DEVICE_TIMEOUT, "AX read exhausted attempts"))
    }

    pub(crate) async fn state(
        &mut self,
        tcp: &mut AdapterHandle,
        hs: &RsdHandshake,
        both: bool,
        ask: Option<Ask>,
        superseded: &mut impl FnMut(Instant) -> bool,
        soft_deadline: Option<Instant>,
    ) -> Result<(serde_json::Value, Timing, Option<Instant>)> {
        let t0 = Instant::now();
        let round = self
            .read_round(tcp, hs, ask, superseded, soft_deadline)
            .await?;
        let t1 = Instant::now();
        let els = axstate::decode(&round.payloads);
        let r = axstate::render(&els);
        let (rounds, dropped) = self
            .live
            .as_ref()
            .map(|l| {
                let g = l.state.lock().unwrap();
                (g.rounds, g.dropped_rounds)
            })
            .unwrap_or((0, 0));
        let timing = Timing {
            open_ms: round.open_ms,
            first_payload_ms: round.first_ms,
            round_filled_ms: round.filled_ms,
            asked_before_ms: round.asked_before_ms,
            collect_ms: round.collect_ms,
            decode_render_ms: ms(t1.elapsed()),
            total_ms: ms(t0.elapsed()),
            payload_bytes: round.payloads.iter().map(|x| x.len()).sum::<usize>() as u64,
            nodes_emitted: r.lines as u64,
            resent: round.resent,
            reopened: round.reopened,
            rounds_seen: rounds,
            rounds_dropped: dropped,
            ..Timing::default()
        };
        let metrics = serde_json::json!({
            "source": "axAuditDaemon.remoteAXService (native CoreDevice tunnel)",
            "filter": "ax",
            "nodes_emitted": timing.nodes_emitted,
            "tree_bytes": r.tree.len(),
            "payloads": round.payloads.len(),
            "payload_bytes": timing.payload_bytes,
            "rounds_seen": timing.rounds_seen,
            "rounds_dropped_at_cap": timing.rounds_dropped,
            "both": both,
            "retries": { "resent": timing.resent, "reopened": timing.reopened },
            "timing": {
                "open_ms": timing.open_ms,
                "first_payload_ms": timing.first_payload_ms,
                "round_filled_ms": timing.round_filled_ms,
                "asked_before_ms": timing.asked_before_ms,
                "collect_ms": timing.collect_ms,
                "decode_render_ms": timing.decode_render_ms,
                "total_ms": timing.total_ms,
            },
        });
        let mut j = axstate::state_json(&r, "", metrics);
        if both {
            j["a11y_tree_full"] = serde_json::Value::String(r.tree.clone());
        }
        Ok((j, timing, round.used_ask))
    }
}
