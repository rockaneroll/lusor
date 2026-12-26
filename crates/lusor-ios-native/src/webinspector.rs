//! Apple WebInspector RSD client (`com.apple.webinspector.shim.remote` / `com.apple.webinspector`).
//!
//! Speaks 4-byte big-endian length-prefixed binary plists over a checked-in
//! [`ServiceOpener`] stream, with bounded `WIRPartialMessageKey` /
//! `WIRFinalMessageKey` chunk reassembly and direct iOS 11+ full-message
//! framing.
//!
//! Never auto-sends `Runtime.enable` or `Debugger.enable` on attach; only
//! JSON-RPC frames supplied by the caller are forwarded over
//! `_rpc_forwardSocketData:`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value as JsonValue, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::{Error, Result, ServiceOpener, bounded};

/// RSD service names for Apple WebInspector, tried in preference order.
pub const WEBINSPECTOR_RSD_SERVICES: &[&str] = &[
    "com.apple.webinspector.shim.remote",
    "com.apple.webinspector",
];

/// Upper bound on a single wire frame or reassembled `WIRPartialMessageKey` /
/// `WIRFinalMessageKey` payload (16 MiB).
pub const MAX_PAYLOAD_BYTES: usize = 16 * 1024 * 1024;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_SETTLE: Duration = Duration::from_millis(250);
const APP_LIST_TIMEOUT: Duration = Duration::from_millis(1500);
const LISTING_TIMEOUT: Duration = Duration::from_millis(2500);
const OUTBOUND_QUEUE: usize = 128;
const SESSION_INBOUND_QUEUE: usize = 256;

/// One inspectable page or JSContext reported by `webinspectord`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebTarget {
    /// WebInspector application identifier (e.g. `PID:1234`).
    pub app_id: String,
    /// Application bundle identifier (e.g. `com.apple.mobilesafari`).
    pub app_bundle_id: String,
    /// Application display name.
    pub app_name: String,
    /// WebInspector page identifier within the application.
    pub page_id: u64,
    /// Document title.
    pub title: String,
    /// Document URL.
    pub url: String,
    /// Target type string (e.g. `WIRTypeWebPage`, `WIRTypeJavaScript`).
    pub target_type: String,
}

impl WebTarget {
    /// Qualified target identifier (`<app_id>:<page_id>`), unique across apps.
    #[must_use]
    pub fn target_id(&self) -> String {
        format!("{}:{}", self.app_id, self.page_id)
    }

    /// Whether this target is an inspectable web/JS target (not WebDriver automation).
    #[must_use]
    pub fn is_inspectable(&self) -> bool {
        matches!(
            self.target_type.as_str(),
            "WIRTypeWebPage"
                | "WIRTypeWeb"
                | "WIRTypePage"
                | "WIRTypeJavaScript"
                | "WIRTypeServiceWorker"
        )
    }

    /// Whether iOS WebKit routes commands for this target through `Target.sendMessageToTarget`.
    #[must_use]
    pub fn uses_target_routing(&self) -> bool {
        self.target_type == "WIRTypeWebPage"
    }
}

/// Parsed inbound JSON payload delivered over `_rpc_applicationSentData:`.
#[derive(Debug, Clone)]
pub enum TargetFrame {
    /// WebKit announced a sub-target (`Target.targetCreated`).
    TargetCreated {
        /// Target identifier assigned by WebKit.
        target_id: String,
        /// Target type (e.g. `page`, `service-worker`).
        target_type: String,
        /// Whether this target is provisional during navigation.
        is_provisional: bool,
        /// Whether execution is paused on attach.
        is_paused: bool,
    },
    /// WebKit destroyed a sub-target (`Target.targetDestroyed`).
    TargetDestroyed {
        /// Destroyed target identifier.
        target_id: String,
    },
    /// A provisional navigation committed (`Target.didCommitProvisionalTarget`).
    ProvisionalCommitted {
        /// Previous target identifier.
        old_target_id: String,
        /// Newly committed target identifier.
        new_target_id: String,
    },
    /// Message dispatched from a routed sub-target (`Target.dispatchMessageFromTarget`).
    DispatchedMessage {
        /// Source target identifier.
        target_id: String,
        /// Decoded inner WebKit Inspector Protocol JSON payload.
        message: JsonValue,
    },
    /// Direct JSON-RPC frame not wrapped in `Target.*` routing.
    Direct(JsonValue),
}

/// Classify a raw JSON payload received from `_rpc_applicationSentData:`.
pub fn parse_target_frame(bytes: &[u8]) -> Result<TargetFrame> {
    let value: JsonValue = serde_json::from_slice(bytes).map_err(|e| {
        Error::new(
            "protocol",
            format!("webinspector invalid JSON payload: {e}"),
        )
    })?;
    let method = value.get("method").and_then(JsonValue::as_str);
    let params = value.get("params");

    match method {
        Some("Target.targetCreated") => {
            if let Some(info) = params.and_then(|p| p.get("targetInfo"))
                && let Some(target_id) = info.get("targetId").and_then(JsonValue::as_str)
            {
                return Ok(TargetFrame::TargetCreated {
                    target_id: target_id.to_string(),
                    target_type: info
                        .get("type")
                        .and_then(JsonValue::as_str)
                        .unwrap_or("")
                        .to_string(),
                    is_provisional: info
                        .get("isProvisional")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(false),
                    is_paused: info
                        .get("isPaused")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(false),
                });
            }
            Ok(TargetFrame::Direct(value))
        }
        Some("Target.targetDestroyed") => {
            if let Some(target_id) = params
                .and_then(|p| p.get("targetId"))
                .and_then(JsonValue::as_str)
            {
                return Ok(TargetFrame::TargetDestroyed {
                    target_id: target_id.to_string(),
                });
            }
            Ok(TargetFrame::Direct(value))
        }
        Some("Target.didCommitProvisionalTarget") => {
            if let Some(old_id) = params
                .and_then(|p| p.get("oldTargetId"))
                .and_then(JsonValue::as_str)
                && let Some(new_id) = params
                    .and_then(|p| p.get("newTargetId"))
                    .and_then(JsonValue::as_str)
            {
                return Ok(TargetFrame::ProvisionalCommitted {
                    old_target_id: old_id.to_string(),
                    new_target_id: new_id.to_string(),
                });
            }
            Ok(TargetFrame::Direct(value))
        }
        Some("Target.dispatchMessageFromTarget") => {
            if let Some(target_id) = params
                .and_then(|p| p.get("targetId"))
                .and_then(JsonValue::as_str)
                && let Some(raw) = params
                    .and_then(|p| p.get("message"))
                    .and_then(JsonValue::as_str)
            {
                let message: JsonValue = serde_json::from_str(raw).map_err(|e| {
                    Error::new(
                        "protocol",
                        format!("webinspector invalid dispatched target JSON: {e}"),
                    )
                })?;
                return Ok(TargetFrame::DispatchedMessage {
                    target_id: target_id.to_string(),
                    message,
                });
            }
            Ok(TargetFrame::Direct(value))
        }
        _ => Ok(TargetFrame::Direct(value)),
    }
}

/// Wrap an inner WebKit Inspector Protocol JSON command in `Target.sendMessageToTarget`.
#[must_use]
pub fn wrap_target_message(outer_id: u64, webkit_target_id: &str, inner_json: &str) -> Vec<u8> {
    json!({
        "id": outer_id,
        "method": "Target.sendMessageToTarget",
        "params": {
            "targetId": webkit_target_id,
            "message": inner_json,
        }
    })
    .to_string()
    .into_bytes()
}

#[derive(Debug, Clone)]
struct AppInfo {
    id: String,
    bundle_id: String,
    name: String,
    host_app_id: Option<String>,
}

#[derive(Debug, Clone)]
struct PageInfo {
    page_id: u64,
    title: String,
    url: String,
    target_type: String,
}

struct SessionRoute {
    app_id: String,
    tx: mpsc::Sender<Vec<u8>>,
}

#[derive(Default)]
struct State {
    apps: HashMap<String, AppInfo>,
    pages: HashMap<String, Vec<PageInfo>>,
    app_list_gen: u64,
    listing_gen: u64,
    listing_gen_by_app: HashMap<String, u64>,
    sessions: HashMap<String, SessionRoute>,
    closed_reason: Option<String>,
}

struct OutboundRpc {
    selector: &'static str,
    args: plist::Dictionary,
    ack: oneshot::Sender<Result<()>>,
}

struct IoTasks {
    reader: Option<JoinHandle<()>>,
    writer: Option<JoinHandle<()>>,
}

struct ClientInner {
    connection_id: String,
    state: Arc<Mutex<State>>,
    notify: Arc<Notify>,
    write_tx: mpsc::Sender<OutboundRpc>,
    tasks: Mutex<IoTasks>,
}

impl Drop for ClientInner {
    fn drop(&mut self) {
        let mut tasks = self.tasks.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(reader) = tasks.reader.take() {
            reader.abort();
        }
        if let Some(writer) = tasks.writer.take() {
            writer.abort();
        }
    }
}

/// Async client for Apple's `com.apple.webinspector.shim.remote` / `com.apple.webinspector` RSD service.
///
/// Cloning shares the underlying connection. Dropping the last clone aborts
/// background reader/writer tasks and closes the RSD stream.
#[derive(Clone)]
pub struct WebInspectorClient {
    inner: Arc<ClientInner>,
}

const fn assert_send_sync<T: Send + Sync>() {}
const _: () = assert_send_sync::<WebInspectorClient>();

impl WebInspectorClient {
    /// Open a new WebInspector RSD stream via `opener`, start background
    /// reader/writer tasks, and send `_rpc_reportIdentifier:`.
    pub async fn connect(opener: ServiceOpener) -> Result<Self> {
        let stream = bounded("webinspector open", CONNECT_TIMEOUT, opener.open()).await?;
        let (read_half, write_half) = tokio::io::split(stream);

        let connection_id = Uuid::new_v4().to_string().to_uppercase();
        let state = Arc::new(Mutex::new(State::default()));
        let notify = Arc::new(Notify::new());
        let (write_tx, write_rx) = mpsc::channel::<OutboundRpc>(OUTBOUND_QUEUE);

        let reader_handle = tokio::spawn(reader_loop(
            read_half,
            Arc::clone(&state),
            Arc::clone(&notify),
            write_tx.clone(),
        ));
        let writer_handle = tokio::spawn(writer_loop(
            write_half,
            connection_id.clone(),
            write_rx,
            Arc::clone(&state),
            Arc::clone(&notify),
        ));

        let client = Self {
            inner: Arc::new(ClientInner {
                connection_id,
                state,
                notify,
                write_tx,
                tasks: Mutex::new(IoTasks {
                    reader: Some(reader_handle),
                    writer: Some(writer_handle),
                }),
            }),
        };

        client
            .send_rpc("_rpc_reportIdentifier:", plist::Dictionary::new())
            .await?;

        // Give webinspectord a brief window to push its initial state/app list.
        let _ = tokio::time::timeout(HANDSHAKE_SETTLE, client.wait_app_list_change(0)).await;
        client.check_open()?;
        Ok(client)
    }

    /// Return the client's unique WebInspector connection identifier.
    #[must_use]
    pub fn connection_id(&self) -> &str {
        &self.inner.connection_id
    }

    /// Whether the underlying WebInspector connection has closed.
    #[must_use]
    pub fn is_closed(&self) -> bool {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .closed_reason
            .is_some()
    }

    /// Wait until the underlying WebInspector connection closes.
    pub async fn closed(&self) {
        loop {
            let notified = self.inner.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            let is_closed = {
                let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
                state.closed_reason.is_some()
            };
            if is_closed {
                return;
            }
            notified.await;
        }
    }

    /// Return the current monotonic page-listing generation counter.
    #[must_use]
    pub fn listing_gen(&self) -> u64 {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .listing_gen
    }

    /// Wait until the cached page listing advances past `seen`, returning the
    /// new generation, or `None` if the underlying connection closed.
    pub async fn wait_listing_change(&self, seen: u64) -> Option<u64> {
        loop {
            let notified = self.inner.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            let outcome = {
                let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
                if state.closed_reason.is_some() {
                    Some(None)
                } else if state.listing_gen > seen {
                    Some(Some(state.listing_gen))
                } else {
                    None
                }
            };
            if let Some(res) = outcome {
                return res;
            }
            notified.await;
        }
    }

    /// Return currently cached targets without issuing a new device query.
    #[must_use]
    pub fn cached_targets(&self) -> Vec<WebTarget> {
        let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
        collect_targets(&state)
    }

    /// Query connected applications (`_rpc_getConnectedApplications:`) and page
    /// listings (`_rpc_forwardGetListing:`) and return all discovered targets.
    pub async fn list_targets(&self) -> Result<Vec<WebTarget>> {
        self.check_open()?;
        let before_apps = self
            .inner
            .state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .app_list_gen;

        self.send_rpc("_rpc_getConnectedApplications:", plist::Dictionary::new())
            .await?;
        let _ =
            tokio::time::timeout(APP_LIST_TIMEOUT, self.wait_app_list_change(before_apps)).await;
        self.check_open()?;

        let expected: Vec<(String, u64)> = {
            let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
            state
                .apps
                .keys()
                .map(|app_id| {
                    let prev = state.listing_gen_by_app.get(app_id).copied().unwrap_or(0);
                    (app_id.clone(), prev)
                })
                .collect()
        };

        for (app_id, _) in &expected {
            let mut args = plist::Dictionary::new();
            args.insert(
                "WIRApplicationIdentifierKey".to_string(),
                plist::Value::String(app_id.clone()),
            );
            self.send_rpc("_rpc_forwardGetListing:", args).await?;
        }

        let deadline = Instant::now() + LISTING_TIMEOUT;
        while !expected.is_empty() {
            let notified = self.inner.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            let done = {
                let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(reason) = &state.closed_reason {
                    return Err(Error::new("closed", reason.clone()));
                }
                expected.iter().all(|(app_id, prev)| {
                    !state.apps.contains_key(app_id)
                        || state.listing_gen_by_app.get(app_id).copied().unwrap_or(0) > *prev
                })
            };
            if done {
                break;
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            if tokio::time::timeout(remaining, notified).await.is_err() {
                break;
            }
        }

        self.check_open()?;
        let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
        Ok(collect_targets(&state))
    }

    /// Attach to `(app_id, page_id)` via `_rpc_forwardSocketSetup:` with
    /// `WIRAutomaticallyPause: false`. Returns `(sender_key, inbound_json_rx)`.
    ///
    /// Never auto-sends `Runtime.enable` or `Debugger.enable`.
    pub async fn attach_target(
        &self,
        app_id: &str,
        page_id: u64,
    ) -> Result<(String, mpsc::Receiver<Vec<u8>>)> {
        self.check_open()?;
        let sender_key = Uuid::new_v4().to_string().to_uppercase();
        let (tx, rx) = mpsc::channel(SESSION_INBOUND_QUEUE);

        // INVARIANT: register the route before sending `_rpc_forwardSocketSetup:`
        // so early `Target.targetCreated` frames are never dropped.
        {
            let mut state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(reason) = &state.closed_reason {
                return Err(Error::new("closed", reason.clone()));
            }
            state.sessions.insert(
                sender_key.clone(),
                SessionRoute {
                    app_id: app_id.to_string(),
                    tx,
                },
            );
        }

        let mut args = plist::Dictionary::new();
        args.insert(
            "WIRApplicationIdentifierKey".to_string(),
            plist::Value::String(app_id.to_string()),
        );
        args.insert(
            "WIRPageIdentifierKey".to_string(),
            plist::Value::Integer(page_id.into()),
        );
        args.insert(
            "WIRSenderKey".to_string(),
            plist::Value::String(sender_key.clone()),
        );
        args.insert(
            "WIRMessageDataTypeChunkSupportedKey".to_string(),
            plist::Value::Integer(0.into()),
        );
        args.insert(
            "WIRAutomaticallyPause".to_string(),
            plist::Value::Boolean(false),
        );

        if let Err(err) = self.send_rpc("_rpc_forwardSocketSetup:", args).await {
            self.inner
                .state
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .sessions
                .remove(&sender_key);
            return Err(err);
        }

        Ok((sender_key, rx))
    }

    /// Forward raw JSON-RPC bytes to an attached target via `_rpc_forwardSocketData:`.
    pub async fn send_json(
        &self,
        app_id: &str,
        page_id: u64,
        sender_key: &str,
        json_bytes: &[u8],
    ) -> Result<()> {
        self.check_open()?;
        if json_bytes.len() > MAX_PAYLOAD_BYTES {
            return Err(Error::new(
                "protocol",
                format!(
                    "webinspector JSON payload {} bytes exceeds max {}",
                    json_bytes.len(),
                    MAX_PAYLOAD_BYTES
                ),
            ));
        }
        let mut args = plist::Dictionary::new();
        args.insert(
            "WIRApplicationIdentifierKey".to_string(),
            plist::Value::String(app_id.to_string()),
        );
        args.insert(
            "WIRPageIdentifierKey".to_string(),
            plist::Value::Integer(page_id.into()),
        );
        args.insert(
            "WIRSessionIdentifierKey".to_string(),
            plist::Value::String(sender_key.to_string()),
        );
        args.insert(
            "WIRSenderKey".to_string(),
            plist::Value::String(sender_key.to_string()),
        );
        args.insert(
            "WIRSocketDataKey".to_string(),
            plist::Value::Data(json_bytes.to_vec()),
        );
        self.send_rpc("_rpc_forwardSocketData:", args).await
    }

    /// Detach an attached target session via `_rpc_forwardDidClose:` and remove its local route.
    pub async fn detach_target(&self, app_id: &str, page_id: u64, sender_key: &str) -> Result<()> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .sessions
            .remove(sender_key);
        if self.is_closed() {
            return Ok(());
        }
        let mut args = plist::Dictionary::new();
        args.insert(
            "WIRApplicationIdentifierKey".to_string(),
            plist::Value::String(app_id.to_string()),
        );
        args.insert(
            "WIRPageIdentifierKey".to_string(),
            plist::Value::Integer(page_id.into()),
        );
        args.insert(
            "WIRSenderKey".to_string(),
            plist::Value::String(sender_key.to_string()),
        );
        self.send_rpc("_rpc_forwardDidClose:", args).await
    }

    /// Abort background tasks and close the WebInspector connection.
    pub fn close(&self) {
        mark_closed(&self.inner.state, &self.inner.notify, "webinspector closed");
        let mut tasks = self.inner.tasks.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(reader) = tasks.reader.take() {
            reader.abort();
        }
        if let Some(writer) = tasks.writer.take() {
            writer.abort();
        }
    }

    fn check_open(&self) -> Result<()> {
        let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(reason) = &state.closed_reason {
            return Err(Error::new("closed", reason.clone()));
        }
        Ok(())
    }

    async fn wait_app_list_change(&self, before: u64) {
        loop {
            let notified = self.inner.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            let done = {
                let state = self.inner.state.lock().unwrap_or_else(|p| p.into_inner());
                state.app_list_gen > before || state.closed_reason.is_some()
            };
            if done {
                return;
            }
            notified.await;
        }
    }

    async fn send_rpc(&self, selector: &'static str, args: plist::Dictionary) -> Result<()> {
        let (ack_tx, ack_rx) = oneshot::channel();
        self.inner
            .write_tx
            .send(OutboundRpc {
                selector,
                args,
                ack: ack_tx,
            })
            .await
            .map_err(|_| Error::new("closed", "webinspector writer stopped"))?;
        ack_rx
            .await
            .map_err(|_| Error::new("closed", "webinspector writer dropped request"))?
    }
}

fn collect_targets(state: &State) -> Vec<WebTarget> {
    let mut targets = Vec::new();
    for (app_id, pages) in &state.pages {
        let app = state.apps.get(app_id);
        let host_app = app
            .and_then(|a| a.host_app_id.as_deref())
            .and_then(|host_id| state.apps.get(host_id));
        let app_bundle_id = app
            .filter(|a| !a.bundle_id.is_empty())
            .or(host_app)
            .map(|a| a.bundle_id.clone())
            .unwrap_or_default();
        let app_name = app
            .filter(|a| !a.name.is_empty())
            .or(host_app)
            .map(|a| a.name.clone())
            .unwrap_or_default();

        for page in pages {
            targets.push(WebTarget {
                app_id: app_id.clone(),
                app_bundle_id: app_bundle_id.clone(),
                app_name: app_name.clone(),
                page_id: page.page_id,
                title: page.title.clone(),
                url: page.url.clone(),
                target_type: page.target_type.clone(),
            });
        }
    }
    targets.sort_by(|a, b| {
        a.app_id
            .cmp(&b.app_id)
            .then_with(|| a.page_id.cmp(&b.page_id))
    });
    targets
}

fn mark_closed(state: &Mutex<State>, notify: &Notify, reason: impl Into<String>) {
    let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
    if guard.closed_reason.is_none() {
        guard.closed_reason = Some(reason.into());
    }
    guard.sessions.clear();
    drop(guard);
    notify.notify_waiters();
}

async fn writer_loop<W: AsyncWrite + Unpin>(
    mut writer: W,
    connection_id: String,
    mut rx: mpsc::Receiver<OutboundRpc>,
    state: Arc<Mutex<State>>,
    notify: Arc<Notify>,
) {
    while let Some(mut msg) = rx.recv().await {
        msg.args.insert(
            "WIRConnectionIdentifierKey".to_string(),
            plist::Value::String(connection_id.clone()),
        );
        let result = write_rpc_frame(&mut writer, msg.selector, msg.args).await;
        let failed = result.as_ref().err().map(ToString::to_string);
        let _ = msg.ack.send(result);
        if let Some(reason) = failed {
            mark_closed(
                &state,
                &notify,
                format!("webinspector write failed: {reason}"),
            );
            return;
        }
    }
}

async fn write_rpc_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    selector: &str,
    args: plist::Dictionary,
) -> Result<()> {
    let mut envelope = plist::Dictionary::new();
    envelope.insert(
        "__selector".to_string(),
        plist::Value::String(selector.to_string()),
    );
    envelope.insert("__argument".to_string(), plist::Value::Dictionary(args));

    let mut payload = Vec::new();
    plist::to_writer_binary(&mut payload, &plist::Value::Dictionary(envelope))
        .map_err(|e| Error::new("protocol", format!("webinspector encode plist: {e}")))?;
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(Error::new(
            "protocol",
            format!(
                "webinspector outbound plist {} bytes exceeds max {}",
                payload.len(),
                MAX_PAYLOAD_BYTES
            ),
        ));
    }
    let len = u32::try_from(payload.len())
        .map_err(|_| Error::new("protocol", "webinspector outbound plist length overflow"))?;

    // Blank follow-up frame prevents lockdown TLS read stalls on >8 KiB writes
    // and is accepted as a no-op by `com.apple.webinspector.shim.remote`.
    let mut blank = Vec::new();
    plist::to_writer_binary(&mut blank, &plist::Value::String(" ".to_string()))
        .map_err(|e| Error::new("protocol", format!("webinspector encode blank frame: {e}")))?;
    let blank_len = u32::try_from(blank.len())
        .map_err(|_| Error::new("protocol", "webinspector blank frame overflow"))?;

    let mut wire = Vec::with_capacity(4 + payload.len() + 4 + blank.len());
    wire.extend_from_slice(&len.to_be_bytes());
    wire.extend_from_slice(&payload);
    wire.extend_from_slice(&blank_len.to_be_bytes());
    wire.extend_from_slice(&blank);

    tokio::time::timeout(WRITE_TIMEOUT, async {
        writer
            .write_all(&wire)
            .await
            .map_err(|e| Error::new("transport", format!("webinspector write: {e}")))?;
        writer
            .flush()
            .await
            .map_err(|e| Error::new("transport", format!("webinspector flush: {e}")))
    })
    .await
    .unwrap_or_else(|_| Err(Error::new("timeout", "webinspector write timed out")))
}

async fn reader_loop<R: AsyncRead + Unpin>(
    mut reader: R,
    state: Arc<Mutex<State>>,
    notify: Arc<Notify>,
    write_tx: mpsc::Sender<OutboundRpc>,
) {
    let mut partial = Vec::new();
    loop {
        let rpc = match read_rpc_frame(&mut reader, &mut partial).await {
            Ok(rpc) => rpc,
            Err(err) => {
                mark_closed(&state, &notify, format!("webinspector read ended: {err}"));
                return;
            }
        };
        handle_inbound_rpc(&rpc, &state, &notify, &write_tx);
    }
}

async fn read_rpc_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
    partial: &mut Vec<u8>,
) -> Result<plist::Dictionary> {
    loop {
        let mut prefix = [0u8; 4];
        reader
            .read_exact(&mut prefix)
            .await
            .map_err(|e| Error::new("transport", format!("webinspector read length: {e}")))?;
        let len = u32::from_be_bytes(prefix) as usize;
        if len == 0 {
            continue;
        }
        if len > MAX_PAYLOAD_BYTES {
            partial.clear();
            return Err(Error::new(
                "protocol",
                format!("webinspector frame {len} bytes exceeds max {MAX_PAYLOAD_BYTES}"),
            ));
        }

        let mut buf = vec![0u8; len];
        reader
            .read_exact(&mut buf)
            .await
            .map_err(|e| Error::new("transport", format!("webinspector read payload: {e}")))?;

        let value = plist::from_bytes::<plist::Value>(&buf)
            .map_err(|e| Error::new("protocol", format!("webinspector malformed plist: {e}")))?;

        match value {
            plist::Value::String(s) if s.trim().is_empty() => continue,
            plist::Value::Dictionary(mut dict) => {
                if let Some(chunk_val) = dict.remove("WIRPartialMessageKey") {
                    let Some(chunk) = chunk_val.into_data() else {
                        partial.clear();
                        return Err(Error::new("protocol", "WIRPartialMessageKey is not data"));
                    };
                    if partial
                        .len()
                        .checked_add(chunk.len())
                        .is_none_or(|total| total > MAX_PAYLOAD_BYTES)
                    {
                        partial.clear();
                        return Err(Error::new(
                            "protocol",
                            format!("webinspector partial message exceeds max {MAX_PAYLOAD_BYTES}"),
                        ));
                    }
                    partial.extend_from_slice(&chunk);
                    continue;
                }
                if let Some(final_val) = dict.remove("WIRFinalMessageKey") {
                    let Some(chunk) = final_val.into_data() else {
                        partial.clear();
                        return Err(Error::new("protocol", "WIRFinalMessageKey is not data"));
                    };
                    if partial
                        .len()
                        .checked_add(chunk.len())
                        .is_none_or(|total| total > MAX_PAYLOAD_BYTES)
                    {
                        partial.clear();
                        return Err(Error::new(
                            "protocol",
                            format!(
                                "webinspector reassembled message exceeds max {MAX_PAYLOAD_BYTES}"
                            ),
                        ));
                    }
                    partial.extend_from_slice(&chunk);
                    let combined = std::mem::take(partial);
                    let inner = plist::from_bytes::<plist::Value>(&combined).map_err(|e| {
                        Error::new(
                            "protocol",
                            format!("webinspector malformed reassembled plist: {e}"),
                        )
                    })?;
                    let Some(inner_dict) = inner.into_dictionary() else {
                        return Err(Error::new(
                            "protocol",
                            "webinspector reassembled plist is not a dictionary",
                        ));
                    };
                    if !inner_dict.contains_key("__selector") {
                        return Err(Error::new(
                            "protocol",
                            "webinspector reassembled plist missing __selector",
                        ));
                    }
                    return Ok(inner_dict);
                }
                if dict.contains_key("__selector") {
                    if !partial.is_empty() {
                        partial.clear();
                        return Err(Error::new(
                            "protocol",
                            "unexpected unchunked frame during partial reassembly",
                        ));
                    }
                    return Ok(dict);
                }
                return Err(Error::new(
                    "protocol",
                    "webinspector plist missing __selector or WIR*MessageKey",
                ));
            }
            _ => {
                return Err(Error::new(
                    "protocol",
                    "webinspector received unexpected non-dictionary plist",
                ));
            }
        }
    }
}

fn handle_inbound_rpc(
    rpc: &plist::Dictionary,
    state: &Mutex<State>,
    notify: &Notify,
    write_tx: &mpsc::Sender<OutboundRpc>,
) {
    let Some(selector) = rpc.get("__selector").and_then(plist::Value::as_string) else {
        return;
    };
    let empty = plist::Dictionary::new();
    let arg = rpc
        .get("__argument")
        .and_then(plist::Value::as_dictionary)
        .unwrap_or(&empty);

    match selector {
        "_rpc_reportConnectedApplicationList:" => {
            let mut connected_ids = Vec::new();
            {
                let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
                let mut apps = HashMap::new();
                if let Some(dict) = arg
                    .get("WIRApplicationDictionaryKey")
                    .and_then(plist::Value::as_dictionary)
                {
                    for value in dict.values() {
                        if let Some(app_dict) = value.as_dictionary()
                            && let Some(app) = parse_app(app_dict)
                        {
                            connected_ids.push(app.id.clone());
                            apps.insert(app.id.clone(), app);
                        }
                    }
                }
                let prev_pages_len = guard.pages.len();
                guard.pages.retain(|id, _| apps.contains_key(id));
                if guard.pages.len() < prev_pages_len {
                    guard.listing_gen = guard.listing_gen.saturating_add(1);
                }
                guard
                    .listing_gen_by_app
                    .retain(|id, _| apps.contains_key(id));
                guard.apps = apps;
                guard.app_list_gen = guard.app_list_gen.saturating_add(1);
            }
            notify.notify_waiters();
            for app_id in connected_ids {
                request_listing_best_effort(write_tx, app_id);
            }
        }
        "_rpc_applicationConnected:" | "_rpc_applicationUpdated:" => {
            let Some(app) = parse_app(arg) else {
                return;
            };
            let app_id = app.id.clone();
            let is_new = {
                let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
                let existed = guard.apps.contains_key(&app_id);
                guard.apps.insert(app_id.clone(), app);
                guard.app_list_gen = guard.app_list_gen.saturating_add(1);
                !existed
            };
            notify.notify_waiters();
            if is_new {
                request_listing_best_effort(write_tx, app_id);
            }
        }
        "_rpc_applicationDisconnected:" => {
            let Some(app_id) = dict_str(arg, "WIRApplicationIdentifierKey") else {
                return;
            };
            {
                let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
                guard.apps.remove(app_id);
                if guard.pages.remove(app_id).is_some() {
                    guard.listing_gen = guard.listing_gen.saturating_add(1);
                }
                guard.listing_gen_by_app.remove(app_id);
                guard.sessions.retain(|_, route| route.app_id != app_id);
                guard.app_list_gen = guard.app_list_gen.saturating_add(1);
            }
            notify.notify_waiters();
        }
        "_rpc_applicationSentListing:" => {
            let Some(app_id) = dict_str(arg, "WIRApplicationIdentifierKey") else {
                return;
            };
            let mut pages = Vec::new();
            if let Some(listing) = arg
                .get("WIRListingKey")
                .and_then(plist::Value::as_dictionary)
            {
                for value in listing.values() {
                    if let Some(page_dict) = value.as_dictionary()
                        && let Some(page) = parse_page(page_dict)
                    {
                        pages.push(page);
                    }
                }
            }
            pages.sort_by_key(|p| p.page_id);
            {
                let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
                guard.listing_gen = guard.listing_gen.saturating_add(1);
                let gen_id = guard.listing_gen;
                guard.pages.insert(app_id.to_string(), pages);
                guard.listing_gen_by_app.insert(app_id.to_string(), gen_id);
            }
            notify.notify_waiters();
        }
        "_rpc_applicationSentData:" => {
            let Some(data) = arg.get("WIRMessageDataKey").and_then(|v| match v {
                plist::Value::Data(bytes) => Some(bytes.clone()),
                plist::Value::String(text) => Some(text.as_bytes().to_vec()),
                _ => None,
            }) else {
                return;
            };
            let dest = dict_str(arg, "WIRDestinationKey");
            let app_id = dict_str(arg, "WIRApplicationIdentifierKey");
            let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
            let target_key = match dest {
                Some(key) => guard.sessions.contains_key(key).then(|| key.to_string()),
                None => app_id.and_then(|aid| {
                    let mut matches = guard
                        .sessions
                        .iter()
                        .filter(|(_, route)| route.app_id == aid)
                        .map(|(k, _)| k.clone());
                    let first = matches.next()?;
                    matches.next().is_none().then_some(first)
                }),
            };
            let Some(key) = target_key else {
                return;
            };
            if let Some(route) = guard.sessions.get(&key) {
                match route.tx.try_send(data) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => {
                        log::warn!("webinspector session {key} inbound queue full; dropping");
                        guard.sessions.remove(&key);
                    }
                    Err(mpsc::error::TrySendError::Closed(_)) => {
                        guard.sessions.remove(&key);
                    }
                }
            }
        }
        other => {
            log::debug!("webinspector ignoring rpc {other}");
        }
    }
}

fn request_listing_best_effort(write_tx: &mpsc::Sender<OutboundRpc>, app_id: String) {
    let mut args = plist::Dictionary::new();
    args.insert(
        "WIRApplicationIdentifierKey".to_string(),
        plist::Value::String(app_id),
    );
    let (ack_tx, _ack_rx) = oneshot::channel();
    let _ = write_tx.try_send(OutboundRpc {
        selector: "_rpc_forwardGetListing:",
        args,
        ack: ack_tx,
    });
}

fn parse_app(dict: &plist::Dictionary) -> Option<AppInfo> {
    let id = dict_str(dict, "WIRApplicationIdentifierKey")?.to_string();
    if id.is_empty() {
        return None;
    }
    Some(AppInfo {
        id,
        bundle_id: dict_str(dict, "WIRApplicationBundleIdentifierKey")
            .unwrap_or("")
            .to_string(),
        name: dict_str(dict, "WIRApplicationNameKey")
            .unwrap_or("")
            .to_string(),
        host_app_id: dict_str(dict, "WIRHostApplicationIdentifierKey")
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    })
}

fn parse_page(dict: &plist::Dictionary) -> Option<PageInfo> {
    let page_id = dict.get("WIRPageIdentifierKey").and_then(|v| {
        v.as_unsigned_integer()
            .or_else(|| v.as_signed_integer().and_then(|n| u64::try_from(n).ok()))
    })?;
    Some(PageInfo {
        page_id,
        title: dict_str(dict, "WIRTitleKey").unwrap_or("").to_string(),
        url: dict_str(dict, "WIRURLKey").unwrap_or("").to_string(),
        target_type: dict_str(dict, "WIRTypeKey").unwrap_or("").to_string(),
    })
}

fn dict_str<'a>(dict: &'a plist::Dictionary, key: &str) -> Option<&'a str> {
    dict.get(key).and_then(plist::Value::as_string)
}
