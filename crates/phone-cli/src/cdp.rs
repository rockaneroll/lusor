//! `phone browser` (alias `phone cdp`) command: Android Chrome/`WebView` `DevTools` over
//! `adb forward` and built-in iOS 27+ `WebInspector` RSD inspection + localhost WebSocket bridge.

use std::fmt::Write as _;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::Command;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lusor_drivers::adb::{AdbClient, AdbError};
use lusor_format::Platform;
use lusor_ios_native::same_udid;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

use crate::browser_bridge::{BrowserBridgeConfig, BrowserBridgeServer};
use crate::cli::{BrowserProtocol, CdpAction, GlobalOptions, OutputFormat};
use crate::ios_native::{IosCdpRequest, IosNativeBackend, IosNativeSessionScope, NativeIosDriver};
use crate::output::{encode_base64, write_stdout_line, CliError, CommandOutput};

const CDP_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
const CDP_WS_TIMEOUT: Duration = Duration::from_secs(15);

/// One Chrome or `WebView` page target returned by `/json/list`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTab {
    /// Target identifier.
    pub id: String,
    /// Page title.
    #[serde(default)]
    pub title: String,
    /// Current page URL.
    #[serde(default)]
    pub url: String,
    /// Target type (`page`, `iframe`, `service_worker`, ...).
    #[serde(default, rename = "type")]
    pub target_type: String,
    /// Rewritten loopback WebSocket debugger URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_socket_debugger_url: Option<String>,
}

/// Runs local `phone cdp <tabs|ws|eval|url>`.
///
/// # Errors
///
/// Returns [`CliError`] if no device is reachable or the `DevTools` request fails.
pub fn run_local_cdp(
    global: &GlobalOptions,
    action: &CdpAction,
) -> Result<CommandOutput, CliError> {
    if global.wda_url.is_some() {
        return Err(CliError::runtime(
            "ios_cdp_unavailable",
            "WebDriverAgent does not expose WebInspector CDP; remove --wda-url to use the built-in iOS 27+ WebInspector driver",
        ));
    }
    if global.platform == Some(Platform::Ios) {
        return run_ios_cdp(global, action);
    }

    match choose_android_serial(global.device.as_deref()) {
        Ok(serial) => run_android_cdp(&serial, action),
        Err(android_err) => {
            if global.platform.is_none() {
                if let Ok(driver) = NativeIosDriver::discover() {
                    let ios_devices = driver.list_devices().unwrap_or_default();
                    let has_match = match global.device.as_deref() {
                        Some(want) => ios_devices.iter().any(|d| same_udid(&d.id, want)),
                        None => !ios_devices.is_empty(),
                    };
                    if has_match {
                        return run_ios_cdp_with_driver(driver, global, action);
                    }
                }
            }
            Err(android_err)
        }
    }
}

fn run_ios_cdp(global: &GlobalOptions, action: &CdpAction) -> Result<CommandOutput, CliError> {
    let driver =
        NativeIosDriver::discover().map_err(|e| CliError::runtime("ios_cdp_unavailable", e))?;
    run_ios_cdp_with_driver(driver, global, action)
}

fn run_ios_cdp_with_driver(
    mut driver: NativeIosDriver,
    global: &GlobalOptions,
    action: &CdpAction,
) -> Result<CommandOutput, CliError> {
    if let CdpAction::Ws {
        port,
        tab,
        cdp_compat,
        ..
    } = action
    {
        if !matches!(driver, NativeIosDriver::External(_)) {
            return run_ios_browser_bridge(&mut driver, global, *port, tab.as_deref(), *cdp_compat);
        }
    }

    let req = match action {
        CdpAction::Tabs { port } => IosCdpRequest {
            action: "tabs".to_string(),
            arg: None,
            params: None,
            tab: None,
            port: *port,
        },
        CdpAction::Ws { port, tab, .. } => IosCdpRequest {
            action: "ws".to_string(),
            arg: None,
            params: None,
            tab: tab.clone(),
            port: *port,
        },
        CdpAction::Eval {
            expression,
            port,
            tab,
        } => IosCdpRequest {
            action: "eval".to_string(),
            arg: Some(expression.clone()),
            params: None,
            tab: tab.clone(),
            port: *port,
        },
        CdpAction::Url {
            target_url,
            port,
            tab,
        } => IosCdpRequest {
            action: "url".to_string(),
            arg: target_url.clone(),
            params: None,
            tab: tab.clone(),
            port: *port,
        },
        CdpAction::Call {
            method,
            params,
            port,
            tab,
        } => IosCdpRequest {
            action: "call".to_string(),
            arg: Some(method.clone()),
            params: Some(params.clone()),
            tab: tab.clone(),
            port: *port,
        },
    };
    let val = driver
        .cdp(global.device.as_deref(), &req)
        .map_err(|e| CliError::runtime("cdp_error", e))?;
    let text = format_ios_cdp_text(action, &val);
    Ok(CommandOutput::ok(text, val))
}

fn run_ios_browser_bridge(
    driver: &mut NativeIosDriver,
    global: &GlobalOptions,
    port: Option<u16>,
    tab: Option<&str>,
    cdp_compat: bool,
) -> Result<CommandOutput, CliError> {
    let transport = driver
        .open_webinspector_transport(global.device.as_deref())
        .map_err(|e| CliError::runtime("cdp_error", e))?;
    let config = BrowserBridgeConfig {
        port,
        default_tab: tab.map(ToString::to_string),
        cdp_compat,
    };
    let server = BrowserBridgeServer::bind(transport, config)?;
    let info = server.info().clone();
    let payload = info.to_json_value();

    if driver.is_scoped_shared() {
        let shutdown = server.shutdown_handle();
        let handle = thread::spawn(move || server.serve());
        IosNativeSessionScope::register_bridge(shutdown, handle);
        return Ok(CommandOutput::ok(info.ws_url, payload));
    }

    let ready_line = if global.output_format() == OutputFormat::Json {
        serde_json::to_string(&payload).unwrap_or_else(|_| payload.to_string())
    } else {
        info.ws_url.clone()
    };
    let _ = write_stdout_line(&ready_line);

    server.serve();
    Ok(CommandOutput::ok(info.ws_url, payload).mark_emitted())
}

fn format_ios_cdp_text(action: &CdpAction, val: &Value) -> String {
    match action {
        CdpAction::Tabs { .. } => {
            if let Some(tabs) = val.get("tabs").and_then(Value::as_array) {
                if tabs.is_empty() {
                    return "no open Safari/WebView tabs".to_string();
                }
                let mut out = String::new();
                for (i, tab) in tabs.iter().enumerate() {
                    if i > 0 {
                        out.push('\n');
                    }
                    let id = tab.get("id").and_then(Value::as_str).unwrap_or("-");
                    let url = tab.get("url").and_then(Value::as_str).unwrap_or("");
                    let title = tab.get("title").and_then(Value::as_str).unwrap_or("");
                    let _ = write!(out, "[{i}] {id}  {url}  ({title})");
                }
                return out;
            }
        }
        CdpAction::Eval { .. } => {
            if let Some(v) = val.get("value") {
                return match v {
                    Value::String(s) => s.clone(),
                    other => {
                        serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string())
                    }
                };
            }
        }
        CdpAction::Url { target_url, .. } => {
            if let Some(u) = target_url {
                return format!("ok: navigated to {u}");
            }
            if let Some(u) = val.get("url").and_then(Value::as_str) {
                return u.to_string();
            }
        }
        CdpAction::Call { .. } => {
            if let Some(res) = val.get("result") {
                return match res {
                    Value::String(s) => s.clone(),
                    other => {
                        serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string())
                    }
                };
            }
        }
        CdpAction::Ws { .. } => {}
    }
    serde_json::to_string_pretty(val).unwrap_or_else(|_| val.to_string())
}

#[allow(clippy::too_many_lines)]
fn run_android_cdp(serial: &str, action: &CdpAction) -> Result<CommandOutput, CliError> {
    if let CdpAction::Ws {
        protocol: Some(BrowserProtocol::Webkit),
        ..
    } = action
    {
        return Err(CliError::bad_request(
            "unsupported_protocol",
            "Android Chrome/WebView speaks native CDP; omit --protocol webkit or pass --protocol cdp",
        ));
    }

    let requested_port = match action {
        CdpAction::Tabs { port }
        | CdpAction::Ws { port, .. }
        | CdpAction::Eval { port, .. }
        | CdpAction::Url { port, .. }
        | CdpAction::Call { port, .. } => *port,
    };

    let client = AdbClient::new(serial.to_string());
    let (port, socket_name) = forward_android_devtools(&client, requested_port)?;
    let cleanup_port = requested_port.is_none();

    let result = match action {
        CdpAction::Ws { tab, .. } => {
            let browser_ws_url = probe_devtools_ws_url(port)?;
            let ws_url = if let Some(sel) = tab.as_deref() {
                let tabs = fetch_devtools_tabs(port)?;
                let selected = select_tab(&tabs, Some(sel))?;
                selected.web_socket_debugger_url.clone().ok_or_else(|| {
                    CliError::runtime("cdp_error", "selected tab has no WebSocket debugger URL")
                })?
            } else {
                browser_ws_url.clone()
            };
            Ok(CommandOutput::ok(
                ws_url.clone(),
                json!({
                    "mode": "local",
                    "platform": "android",
                    "protocol": "cdp",
                    "cdpCompat": false,
                    "device": serial,
                    "socket": socket_name,
                    "port": port,
                    "endpointUrl": format!("http://127.0.0.1:{port}"),
                    "wsUrl": ws_url,
                    "browserWsUrl": browser_ws_url,
                }),
            ))
        }
        CdpAction::Tabs { .. } => {
            let tabs = fetch_devtools_tabs(port)?;
            let mut text = String::new();
            if tabs.is_empty() {
                text.push_str("no open Chrome/WebView tabs");
            } else {
                for (i, tab) in tabs.iter().enumerate() {
                    if i > 0 {
                        text.push('\n');
                    }
                    let _ = write!(text, "[{i}] {}  {}  ({})", tab.id, tab.url, tab.title);
                }
            }
            Ok(CommandOutput::ok(
                text,
                json!({
                    "mode": "local",
                    "platform": "android",
                    "protocol": "cdp",
                    "device": serial,
                    "port": port,
                    "tabs": tabs,
                }),
            ))
        }
        CdpAction::Url {
            target_url, tab, ..
        } => {
            let tabs = fetch_devtools_tabs(port)?;
            let selected = select_tab(&tabs, tab.as_deref())?;
            if let Some(new_url) = target_url {
                let ws_url = selected.web_socket_debugger_url.as_deref().ok_or_else(|| {
                    CliError::runtime("cdp_error", "selected tab has no WebSocket debugger URL")
                })?;
                let res = cdp_ws_call(ws_url, "Page.navigate", &json!({ "url": new_url }))?;
                Ok(CommandOutput::ok(
                    format!("ok: navigated to {new_url}"),
                    json!({
                        "mode": "local",
                        "platform": "android",
                        "protocol": "cdp",
                        "device": serial,
                        "action": "url",
                        "tabId": selected.id,
                        "url": new_url,
                        "result": res,
                    }),
                ))
            } else {
                Ok(CommandOutput::ok(
                    selected.url.clone(),
                    json!({
                        "mode": "local",
                        "platform": "android",
                        "protocol": "cdp",
                        "device": serial,
                        "action": "url",
                        "tabId": selected.id,
                        "title": selected.title,
                        "url": selected.url,
                    }),
                ))
            }
        }
        CdpAction::Eval {
            expression, tab, ..
        } => {
            let tabs = fetch_devtools_tabs(port)?;
            let selected = select_tab(&tabs, tab.as_deref())?;
            let ws_url = selected.web_socket_debugger_url.as_deref().ok_or_else(|| {
                CliError::runtime("cdp_error", "selected tab has no WebSocket debugger URL")
            })?;
            let res = cdp_ws_call(
                ws_url,
                "Runtime.evaluate",
                &json!({
                    "expression": expression,
                    "returnByValue": true,
                    "awaitPromise": true
                }),
            )?;
            if let Some(exc) = res.get("exceptionDetails") {
                return Err(CliError::runtime(
                    "cdp_eval_error",
                    format!("JavaScript exception: {exc}"),
                ));
            }
            let value = res
                .get("result")
                .and_then(|r| r.get("value"))
                .cloned()
                .unwrap_or(Value::Null);
            let text = match &value {
                Value::String(s) => s.clone(),
                other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
            };
            Ok(CommandOutput::ok(
                text,
                json!({
                    "mode": "local",
                    "platform": "android",
                    "protocol": "cdp",
                    "device": serial,
                    "action": "eval",
                    "tabId": selected.id,
                    "value": value,
                    "raw": res,
                }),
            ))
        }
        CdpAction::Call {
            method,
            params,
            tab,
            ..
        } => {
            let tabs = fetch_devtools_tabs(port)?;
            let selected = select_tab(&tabs, tab.as_deref())?;
            let ws_url = selected.web_socket_debugger_url.as_deref().ok_or_else(|| {
                CliError::runtime("cdp_error", "selected tab has no WebSocket debugger URL")
            })?;
            let res = cdp_ws_call(ws_url, method, params)?;
            let text = match &res {
                Value::String(s) => s.clone(),
                other => serde_json::to_string_pretty(other).unwrap_or_else(|_| other.to_string()),
            };
            Ok(CommandOutput::ok(
                text,
                json!({
                    "mode": "local",
                    "platform": "android",
                    "protocol": "cdp",
                    "device": serial,
                    "action": "call",
                    "tabId": selected.id,
                    "method": method,
                    "result": res,
                }),
            ))
        }
    };

    if cleanup_port && !matches!(action, CdpAction::Ws { .. }) {
        let _ = client.forward_remove(&format!("tcp:{port}"));
    }
    result
}

fn forward_android_devtools(
    client: &AdbClient,
    requested_port: Option<u16>,
) -> Result<(u16, String), CliError> {
    if let Ok(port) = client.forward_chrome_cdp(requested_port) {
        if probe_devtools_ws_url(port).is_ok() {
            return Ok((port, "localabstract:chrome_devtools_remote".to_string()));
        }
        let _ = client.forward_remove(&format!("tcp:{port}"));
    }

    if let Some(socket) = discover_webview_devtools_socket(client.serial()) {
        let remote = format!("localabstract:{socket}");
        let port = if let Some(p) = requested_port {
            client
                .forward_no_rebind(&format!("tcp:{p}"), &remote)
                .map_err(|e| CliError::runtime("cdp_error", e.to_string()))?;
            p
        } else {
            let printed = client
                .forward("tcp:0", &remote)
                .map_err(|e| CliError::runtime("cdp_error", e.to_string()))?;
            printed.trim().parse::<u16>().map_err(|_| {
                CliError::runtime("cdp_error", format!("invalid forwarded port \"{printed}\""))
            })?
        };
        return Ok((port, remote));
    }

    Err(CliError::runtime(
        "cdp_unavailable",
        "no Chrome or WebView DevTools socket found on Android device; open Chrome or a debuggable WebView and retry",
    ))
}

fn discover_webview_devtools_socket(serial: Option<&str>) -> Option<String> {
    let mut cmd = Command::new("adb");
    if let Some(s) = serial {
        cmd.args(["-s", s]);
    }
    let out = cmd.args(["shell", "cat", "/proc/net/unix"]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if let Some(at) = line.find("@webview_devtools_remote") {
            let name = line[at + 1..].split_whitespace().next()?;
            if !name.is_empty() {
                return Some(name.to_string());
            }
        }
    }
    None
}

fn cdp_http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_global(Some(CDP_HTTP_TIMEOUT))
        .build()
        .new_agent()
}

/// Probes `http://127.0.0.1:<port>/json/version` and rewrites `webSocketDebuggerUrl`.
///
/// # Errors
///
/// Returns [`CliError`] if the endpoint is unreachable or omits a valid WebSocket URL.
pub fn probe_devtools_ws_url(port: u16) -> Result<String, CliError> {
    let url = format!("http://127.0.0.1:{port}/json/version");
    let mut resp = cdp_http_agent().get(&url).call().map_err(|err| {
        CliError::runtime(
            "cdp_error",
            format!("DevTools endpoint on 127.0.0.1:{port} did not answer: {err}"),
        )
    })?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(CliError::runtime(
            "cdp_error",
            format!("DevTools /json/version returned HTTP {status}"),
        ));
    }
    let body: Value = resp.body_mut().read_json().map_err(|err| {
        CliError::runtime("cdp_error", format!("invalid /json/version JSON: {err}"))
    })?;
    let raw_ws = body
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            CliError::runtime("cdp_error", "/json/version missing webSocketDebuggerUrl")
        })?;
    rewrite_loopback_ws(raw_ws, port)
}

/// Fetches open targets from `http://127.0.0.1:<port>/json/list`.
///
/// # Errors
///
/// Returns [`CliError`] if the `DevTools` endpoint fails or returns invalid JSON.
pub fn fetch_devtools_tabs(port: u16) -> Result<Vec<CdpTab>, CliError> {
    let url = format!("http://127.0.0.1:{port}/json/list");
    let mut resp = cdp_http_agent().get(&url).call().map_err(|err| {
        CliError::runtime(
            "cdp_error",
            format!("DevTools /json/list on 127.0.0.1:{port} failed: {err}"),
        )
    })?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(CliError::runtime(
            "cdp_error",
            format!("DevTools /json/list returned HTTP {status}"),
        ));
    }
    let raw_tabs: Vec<CdpTab> = resp
        .body_mut()
        .read_json()
        .map_err(|err| CliError::runtime("cdp_error", format!("invalid /json/list JSON: {err}")))?;
    Ok(raw_tabs
        .into_iter()
        .map(|mut tab| {
            if let Some(ws) = tab.web_socket_debugger_url.as_deref() {
                if let Ok(rewritten) = rewrite_loopback_ws(ws, port) {
                    tab.web_socket_debugger_url = Some(rewritten);
                }
            }
            tab
        })
        .collect())
}

fn rewrite_loopback_ws(raw_ws: &str, port: u16) -> Result<String, CliError> {
    let mut ws = Url::parse(raw_ws).map_err(|err| {
        CliError::runtime(
            "cdp_error",
            format!("invalid WebSocket URL \"{raw_ws}\": {err}"),
        )
    })?;
    if !matches!(ws.scheme(), "ws" | "wss") {
        return Err(CliError::runtime(
            "cdp_error",
            format!("unexpected WebSocket scheme \"{}\"", ws.scheme()),
        ));
    }
    let _ = ws.set_scheme("ws");
    let _ = ws.set_host(Some("127.0.0.1"));
    let _ = ws.set_port(Some(port));
    Ok(ws.to_string())
}

fn select_tab<'a>(tabs: &'a [CdpTab], selector: Option<&str>) -> Result<&'a CdpTab, CliError> {
    if tabs.is_empty() {
        return Err(CliError::runtime(
            "cdp_no_tabs",
            "no open browser tabs found via DevTools",
        ));
    }
    if let Some(sel) = selector {
        if let Some(found) = tabs.iter().find(|t| t.id == sel) {
            return Ok(found);
        }
        if let Ok(idx) = sel.parse::<usize>() {
            if let Some(found) = tabs.get(idx) {
                return Ok(found);
            }
        }
        return Err(CliError::bad_request(
            "tab_not_found",
            format!("tab \"{sel}\" not found; run `phone browser tabs`"),
        ));
    }
    Ok(tabs
        .iter()
        .find(|t| t.target_type == "page" && t.web_socket_debugger_url.is_some())
        .unwrap_or(&tabs[0]))
}

fn choose_android_serial(explicit: Option<&str>) -> Result<String, CliError> {
    let devices = AdbClient::global()
        .list_devices()
        .map_err(|err| match err {
            AdbError::NotFound => CliError::runtime("adb_not_found", "adb not found on PATH"),
            other => CliError::runtime("device_unavailable", other.to_string()),
        })?;
    if let Some(serial) = explicit {
        let Some(found) = devices.iter().find(|d| d.serial == serial) else {
            return Err(CliError::bad_request(
                "device_not_found",
                format!("Android device \"{serial}\" is not attached"),
            ));
        };
        if !found.state.is_authorized() {
            return Err(CliError::runtime(
                "device_unavailable",
                format!("Android device \"{serial}\" is {}", found.state.as_str()),
            ));
        }
        return Ok(serial.to_string());
    }
    let ready: Vec<&str> = devices
        .iter()
        .filter(|d| d.state.is_authorized())
        .map(|d| d.serial.as_str())
        .collect();
    match ready.len() {
        0 => Err(CliError::runtime(
            "device_unavailable",
            "no authorized Android device attached over Wi-Fi, USB, or Android Emulator",
        )),
        1 => Ok(ready[0].to_string()),
        n => Err(CliError::bad_request(
            "device_required",
            format!(
                "{n} Android devices attached ({}); pass --device <serial>",
                ready.join(", ")
            ),
        )),
    }
}

/// Executes one CDP JSON-RPC method over a loopback `ws://127.0.0.1:<port>/...` connection.
///
/// # Errors
///
/// Returns [`CliError`] on WebSocket handshake, framing, transport, or CDP error.
pub fn cdp_ws_call(ws_url: &str, method: &str, params: &Value) -> Result<Value, CliError> {
    let parsed = Url::parse(ws_url)
        .map_err(|e| CliError::runtime("cdp_error", format!("invalid ws url: {e}")))?;
    let host = parsed.host_str().unwrap_or("127.0.0.1");
    let port = parsed.port().unwrap_or(80);
    let path = match parsed.query() {
        Some(q) => format!("{}?{q}", parsed.path()),
        None => parsed.path().to_string(),
    };

    let mut stream = TcpStream::connect((host, port)).map_err(|e| {
        CliError::runtime("cdp_error", format!("CDP WebSocket connect failed: {e}"))
    })?;
    let _ = stream.set_read_timeout(Some(CDP_WS_TIMEOUT));
    let _ = stream.set_write_timeout(Some(CDP_WS_TIMEOUT));

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos())
        .to_le_bytes();
    let key = encode_base64(&nonce);
    let handshake = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    stream.write_all(handshake.as_bytes()).map_err(|e| {
        CliError::runtime(
            "cdp_error",
            format!("WebSocket handshake write failed: {e}"),
        )
    })?;

    let mut reader = BufReader::new(
        stream
            .try_clone()
            .map_err(|e| CliError::runtime("cdp_error", format!("stream clone failed: {e}")))?,
    );
    let mut status_line = String::new();
    reader.read_line(&mut status_line).map_err(|e| {
        CliError::runtime("cdp_error", format!("WebSocket handshake read failed: {e}"))
    })?;
    if !status_line.contains("101") {
        return Err(CliError::runtime(
            "cdp_error",
            format!("CDP WebSocket upgrade refused: {}", status_line.trim()),
        ));
    }
    loop {
        let mut header = String::new();
        let n = reader
            .read_line(&mut header)
            .map_err(|e| CliError::runtime("cdp_error", format!("header read failed: {e}")))?;
        if n == 0 || header == "\r\n" || header == "\n" {
            break;
        }
    }

    let req_payload = json!({
        "id": 1,
        "method": method,
        "params": params,
    })
    .to_string();
    write_ws_text_frame(&mut stream, req_payload.as_bytes())?;

    for _ in 0..64 {
        let msg = read_ws_text_frame(&mut reader)?;
        let Ok(val) = serde_json::from_str::<Value>(&msg) else {
            continue;
        };
        if val.get("id").and_then(Value::as_u64) == Some(1) {
            if let Some(err) = val.get("error") {
                return Err(CliError::runtime("cdp_error", format!("CDP error: {err}")));
            }
            return Ok(val.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    Err(CliError::runtime(
        "cdp_error",
        "did not receive matching CDP response frame",
    ))
}

fn write_ws_text_frame(stream: &mut TcpStream, payload: &[u8]) -> Result<(), CliError> {
    let mut frame = Vec::with_capacity(payload.len() + 14);
    frame.push(0x81); // FIN + text opcode
    let mask_key: [u8; 4] = [0x37, 0xfa, 0x21, 0x3d];
    let len = payload.len();
    if len < 126 {
        #[allow(clippy::cast_possible_truncation)]
        frame.push(0x80 | (len as u8));
    } else if u16::try_from(len).is_ok() {
        frame.push(0x80 | 0x7e);
        #[allow(clippy::cast_possible_truncation)]
        frame.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        frame.push(0x80 | 0x7f);
        frame.extend_from_slice(&(len as u64).to_be_bytes());
    }
    frame.extend_from_slice(&mask_key);
    for (i, &b) in payload.iter().enumerate() {
        frame.push(b ^ mask_key[i & 3]);
    }
    stream
        .write_all(&frame)
        .and_then(|()| stream.flush())
        .map_err(|e| CliError::runtime("cdp_error", format!("WebSocket write failed: {e}")))
}

fn read_ws_text_frame(reader: &mut BufReader<TcpStream>) -> Result<String, CliError> {
    let mut buf = Vec::new();
    loop {
        let mut hdr = [0u8; 2];
        reader
            .read_exact(&mut hdr)
            .map_err(|e| CliError::runtime("cdp_error", format!("WebSocket read failed: {e}")))?;
        let fin = (hdr[0] & 0x80) != 0;
        let opcode = hdr[0] & 0x0f;
        let masked = (hdr[1] & 0x80) != 0;
        let len_code = hdr[1] & 0x7f;
        let payload_len: usize = match len_code {
            0..=125 => usize::from(len_code),
            126 => {
                let mut ext = [0u8; 2];
                reader.read_exact(&mut ext).map_err(|e| {
                    CliError::runtime("cdp_error", format!("WebSocket len read: {e}"))
                })?;
                usize::from(u16::from_be_bytes(ext))
            }
            _ => {
                let mut ext = [0u8; 8];
                reader.read_exact(&mut ext).map_err(|e| {
                    CliError::runtime("cdp_error", format!("WebSocket len read: {e}"))
                })?;
                usize::try_from(u64::from_be_bytes(ext))
                    .map_err(|_| CliError::runtime("cdp_error", "WebSocket frame too large"))?
            }
        };
        let mask_key = if masked {
            let mut m = [0u8; 4];
            reader
                .read_exact(&mut m)
                .map_err(|e| CliError::runtime("cdp_error", format!("WebSocket mask read: {e}")))?;
            Some(m)
        } else {
            None
        };
        let mut chunk = vec![0u8; payload_len];
        reader
            .read_exact(&mut chunk)
            .map_err(|e| CliError::runtime("cdp_error", format!("WebSocket payload read: {e}")))?;
        if let Some(m) = mask_key {
            for (i, b) in chunk.iter_mut().enumerate() {
                *b ^= m[i & 3];
            }
        }
        match opcode {
            0x0 | 0x1 => {
                buf.extend_from_slice(&chunk);
                if fin {
                    return String::from_utf8(buf).map_err(|e| {
                        CliError::runtime("cdp_error", format!("invalid UTF-8 in CDP frame: {e}"))
                    });
                }
            }
            0x8 => {
                return Err(CliError::runtime(
                    "cdp_error",
                    "CDP WebSocket closed before response",
                ));
            }
            _ => {}
        }
    }
}
