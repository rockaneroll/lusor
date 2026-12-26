//! Localhost HTTP `DevTools` discovery and RFC 6455 WebSocket bridge for iOS 27+ `WebInspector`.
//!
//! Binds strictly to loopback (`127.0.0.1:<port>`) and exposes:
//! - `GET /json/version`
//! - `GET /json/list` and `GET /json`
//! - WebSocket `/devtools/browser` and `/devtools/page/<encoded-target-id>`
//!
//! Supports raw `WebKit` Inspector pass-through (default on iOS) and a lightweight CDP
//! compatibility shim (`--cdp-compat` / `--protocol cdp`) translating common `Browser.*`,
//! `Target.*`, `Page.*`, `Runtime.*`, and `DOM.*` calls into iOS 27+ `WebKit` Inspector RPCs.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use lusor_ios_native::WebTarget;
use serde_json::{json, Value};

use crate::ios_native::{
    build_webinspector_navigate_expression, extract_webinspector_eval_value, select_web_target,
};
use crate::output::{encode_base64, CliError};

/// Maximum RFC 6455 WebSocket message payload accepted or emitted by the bridge (16 MiB).
pub const MAX_WS_PAYLOAD_BYTES: usize = 16 * 1024 * 1024;

const WS_ACCEPT_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const HTTP_HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const WS_POLL_TIMEOUT: Duration = Duration::from_millis(200);
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const MAX_HTTP_HEADERS: usize = 128;

/// Transport abstraction over iOS `WebInspector` target listing and JSON-RPC dispatch.
pub trait WebInspectorTransport: Send + Sync {
    /// Returns the connected device identifier (UDID or synthetic test ID).
    fn device_id(&self) -> &str;

    /// Lists inspectable web targets currently reported by the device.
    ///
    /// # Errors
    ///
    /// Returns an error description when querying targets fails.
    fn list_targets(&self) -> Result<Vec<WebTarget>, String>;

    /// Dispatches one raw `WebKit` Inspector JSON-RPC method to `target` and returns the raw
    /// response message (`{ id, result }` or `{ id, error }`).
    ///
    /// # Errors
    ///
    /// Returns an error description on transport, attach, or timeout failures.
    fn send_command(
        &self,
        target: &WebTarget,
        method: &str,
        params: Value,
    ) -> Result<Value, String>;
}

/// Configuration for [`BrowserBridgeServer`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BrowserBridgeConfig {
    /// Optional loopback port (`None` or `0` binds an ephemeral port).
    pub port: Option<u16>,
    /// Optional default tab selector (`<appId>:<pageId>`, 0-based index, or `pageId`).
    pub default_tab: Option<String>,
    /// Enable the CDP compatibility translation layer.
    pub cdp_compat: bool,
}

/// Ready-state metadata emitted when the loopback bridge binds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeInfo {
    /// Device UDID or identifier.
    pub device: String,
    /// Bound loopback port.
    pub port: u16,
    /// Active wire protocol label (`"webkit"` or `"cdp"`).
    pub protocol: &'static str,
    /// Whether CDP compatibility translation is enabled.
    pub cdp_compat: bool,
    /// Loopback HTTP discovery base URL (`http://127.0.0.1:<port>`).
    pub endpoint_url: String,
    /// Primary WebSocket debugger URL (selected page target, or `/devtools/browser` if none).
    pub ws_url: String,
    /// Browser-level WebSocket debugger URL (`ws://127.0.0.1:<port>/devtools/browser`).
    pub browser_ws_url: String,
    /// Initial inspectable targets formatted as `DevTools` tab JSON objects.
    pub tabs: Vec<Value>,
}

impl BridgeInfo {
    /// Serializes the ready metadata into the canonical `--json` payload.
    #[must_use]
    pub fn to_json_value(&self) -> Value {
        json!({
            "ok": true,
            "mode": "local",
            "platform": "ios",
            "protocol": self.protocol,
            "cdpCompat": self.cdp_compat,
            "device": self.device,
            "port": self.port,
            "endpointUrl": self.endpoint_url,
            "wsUrl": self.ws_url,
            "browserWsUrl": self.browser_ws_url,
            "tabs": self.tabs,
        })
    }
}

/// Thread-safe handle that stops a running [`BrowserBridgeServer`].
#[derive(Debug, Clone)]
pub struct BridgeShutdown {
    addr: SocketAddr,
    flag: Arc<AtomicBool>,
}

impl BridgeShutdown {
    /// Signals the bridge accept loop and active WebSocket sessions to stop.
    pub fn stop(&self) {
        self.flag.store(true, Ordering::Release);
        // Wake a blocking `TcpListener::accept` cleanly on loopback.
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_millis(100));
    }
}

struct BridgeState {
    transport: Arc<dyn WebInspectorTransport>,
    config: BrowserBridgeConfig,
    port: u16,
    shutdown: Arc<AtomicBool>,
}

/// Loopback-only HTTP + RFC 6455 WebSocket bridge backed by a [`WebInspectorTransport`].
pub struct BrowserBridgeServer {
    listener: TcpListener,
    state: Arc<BridgeState>,
    info: BridgeInfo,
}

impl BrowserBridgeServer {
    /// Binds strictly to `127.0.0.1:<port>` and queries initial targets from `transport`.
    ///
    /// # Errors
    ///
    /// Returns [`CliError`] if binding loopback fails, querying targets fails, or
    /// `config.default_tab` matches no inspectable target.
    pub fn bind(
        transport: Arc<dyn WebInspectorTransport>,
        config: BrowserBridgeConfig,
    ) -> Result<Self, CliError> {
        let initial_targets = transport
            .list_targets()
            .map_err(|e| CliError::runtime("cdp_error", e))?;
        let selected_id = if let Some(sel) = config.default_tab.as_deref() {
            let chosen = select_web_target(&initial_targets, Some(sel))
                .map_err(|e| CliError::bad_request("tab_not_found", e))?;
            Some(chosen.target_id())
        } else {
            select_web_target(&initial_targets, None)
                .ok()
                .map(WebTarget::target_id)
        };

        let bind_addr = SocketAddr::from(([127, 0, 0, 1], config.port.unwrap_or(0)));
        let listener = TcpListener::bind(bind_addr).map_err(|e| {
            CliError::runtime(
                "cdp_error",
                format!("failed to bind loopback bridge on {bind_addr}: {e}"),
            )
        })?;
        let local_addr = listener.local_addr().map_err(|e| {
            CliError::runtime("cdp_error", format!("failed to read bridge address: {e}"))
        })?;
        let port = local_addr.port();

        let endpoint_url = format!("http://127.0.0.1:{port}");
        let browser_ws_url = format!("ws://127.0.0.1:{port}/devtools/browser");
        let ws_url = selected_id.as_deref().map_or_else(
            || browser_ws_url.clone(),
            |id| {
                format!(
                    "ws://127.0.0.1:{port}/devtools/page/{}",
                    encode_path_segment(id)
                )
            },
        );
        let tabs: Vec<Value> = initial_targets
            .iter()
            .filter(|t| t.is_inspectable())
            .map(|t| target_to_devtools_json(t, port))
            .collect();

        let protocol = if config.cdp_compat { "cdp" } else { "webkit" };
        let info = BridgeInfo {
            device: transport.device_id().to_string(),
            port,
            protocol,
            cdp_compat: config.cdp_compat,
            endpoint_url,
            ws_url,
            browser_ws_url,
            tabs,
        };

        let state = Arc::new(BridgeState {
            transport,
            config,
            port,
            shutdown: Arc::new(AtomicBool::new(false)),
        });

        Ok(Self {
            listener,
            state,
            info,
        })
    }

    /// Returns ready-state connection metadata for this bridge.
    #[must_use]
    pub const fn info(&self) -> &BridgeInfo {
        &self.info
    }

    /// Returns a cloneable handle capable of stopping [`Self::serve`].
    #[must_use]
    pub fn shutdown_handle(&self) -> BridgeShutdown {
        BridgeShutdown {
            addr: SocketAddr::from(([127, 0, 0, 1], self.info.port)),
            flag: Arc::clone(&self.state.shutdown),
        }
    }

    /// Serves incoming HTTP discovery and WebSocket requests until stopped.
    pub fn serve(self) {
        let mut workers: Vec<JoinHandle<()>> = Vec::new();
        loop {
            if self.state.shutdown.load(Ordering::Acquire) {
                break;
            }
            match self.listener.accept() {
                Ok((stream, _peer)) => {
                    if self.state.shutdown.load(Ordering::Acquire) {
                        drop(stream);
                        break;
                    }
                    workers.retain(|h| !h.is_finished());
                    let state = Arc::clone(&self.state);
                    let handle = thread::spawn(move || {
                        handle_connection(stream, &state);
                    });
                    workers.push(handle);
                }
                Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => {
                    if self.state.shutdown.load(Ordering::Acquire) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
            }
        }
        for handle in workers {
            let _ = handle.join();
        }
    }
}

/// Computes the FIPS 180-4 SHA-1 digest of `input` in pure safe Rust.
#[must_use]
#[allow(clippy::many_single_char_names)]
pub fn sha1_digest(input: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (input.len() as u64).wrapping_mul(8);
    let pad_len = (56usize.wrapping_sub((input.len() + 1) % 64)) % 64;
    let mut msg = Vec::with_capacity(input.len() + 1 + pad_len + 8);
    msg.extend_from_slice(input);
    msg.push(0x80);
    msg.resize(msg.len() + pad_len, 0);
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 80];
    for chunk in msg.chunks_exact(64) {
        for (slot, word_bytes) in w[..16].iter_mut().zip(chunk.chunks_exact(4)) {
            *slot =
                u32::from_be_bytes([word_bytes[0], word_bytes[1], word_bytes[2], word_bytes[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC_u32),
                _ => (b ^ c ^ d, 0xCA62_C1D6_u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

/// Computes the RFC 6455 `Sec-WebSocket-Accept` header value from a client's `Sec-WebSocket-Key`.
#[must_use]
pub fn websocket_accept_key(client_key: &str) -> String {
    let mut combined = String::with_capacity(client_key.len() + WS_ACCEPT_GUID.len());
    combined.push_str(client_key.trim());
    combined.push_str(WS_ACCEPT_GUID);
    let digest = sha1_digest(combined.as_bytes());
    encode_base64(&digest)
}

/// Percent-encodes a single URL path segment per RFC 3986 unreserved characters.
#[must_use]
pub fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// Percent-decodes a single URL path segment into UTF-8 text.
///
/// # Errors
///
/// Returns an error if the segment contains malformed `%XX` escapes or invalid UTF-8.
pub fn decode_path_segment(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("truncated percent escape".to_string());
            }
            let hi = hex_nibble(bytes[i + 1]).ok_or_else(|| "invalid hex escape".to_string())?;
            let lo = hex_nibble(bytes[i + 2]).ok_or_else(|| "invalid hex escape".to_string())?;
            decoded.push((hi << 4) | lo);
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(decoded).map_err(|e| format!("invalid UTF-8 in path segment: {e}"))
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn cdp_target_type(target: &WebTarget) -> &'static str {
    match target.target_type.as_str() {
        "WIRTypeServiceWorker" => "service_worker",
        _ => "page",
    }
}

fn target_to_devtools_json(target: &WebTarget, port: u16) -> Value {
    let id = target.target_id();
    let encoded_id = encode_path_segment(&id);
    json!({
        "id": id,
        "title": target.title,
        "url": target.url,
        "type": cdp_target_type(target),
        "appId": target.app_id,
        "bundleId": target.app_bundle_id,
        "appName": target.app_name,
        "pageId": target.page_id,
        "targetType": target.target_type,
        "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/{encoded_id}"),
    })
}

struct HttpRequestHead {
    method: String,
    path: String,
    headers: HashMap<String, String>,
}

fn read_http_request_head(reader: &mut BufReader<TcpStream>) -> Result<HttpRequestHead, String> {
    let mut req_line = String::new();
    let first_bytes = reader
        .read_line(&mut req_line)
        .map_err(|e| format!("failed to read request line: {e}"))?;
    if first_bytes == 0 {
        return Err("empty connection".to_string());
    }
    if req_line.len() > MAX_HTTP_HEADER_BYTES {
        return Err("request line too large".to_string());
    }
    let mut parts = req_line.trim_end_matches(['\r', '\n']).split_whitespace();
    let Some(method) = parts.next() else {
        return Err("missing HTTP method".to_string());
    };
    let Some(raw_target) = parts.next() else {
        return Err("missing HTTP path".to_string());
    };
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    let mut total_bytes = req_line.len();
    let mut headers = HashMap::new();
    let mut count = 0usize;
    loop {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("failed to read HTTP header: {e}"))?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        total_bytes = total_bytes.saturating_add(n);
        count += 1;
        if total_bytes > MAX_HTTP_HEADER_BYTES || count > MAX_HTTP_HEADERS {
            return Err("HTTP headers exceed maximum limit".to_string());
        }
        if let Some((name, val)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let value = val.trim().to_string();
            headers
                .entry(key)
                .and_modify(|existing: &mut String| {
                    existing.push_str(", ");
                    existing.push_str(&value);
                })
                .or_insert(value);
        }
    }

    Ok(HttpRequestHead {
        method: method.to_string(),
        path,
        headers,
    })
}

fn write_http_json(stream: &mut TcpStream, status: &str, body: &Value) {
    let encoded = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{encoded}",
        encoded.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

#[must_use]
pub(crate) fn is_valid_loopback_host(host: Option<&str>, port: u16) -> bool {
    if port == 0 {
        return false;
    }
    let Some(raw) = host.map(str::trim) else {
        return false;
    };
    let Some((host_part, port_part)) = raw.rsplit_once(':') else {
        return false;
    };
    if port_part.is_empty()
        || !port_part.bytes().all(|b| b.is_ascii_digit())
        || (port_part.len() > 1 && port_part.starts_with('0'))
        || port_part.parse::<u16>().ok() != Some(port)
    {
        return false;
    }
    host_part == "127.0.0.1" || host_part.eq_ignore_ascii_case("localhost") || host_part == "[::1]"
}

#[must_use]
pub(crate) fn is_allowed_ws_origin(origin: Option<&str>) -> bool {
    let Some(raw) = origin else {
        return true;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return false;
    }
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    if rest.contains(['@', '/', '?', '#', '\\']) {
        return false;
    }

    let (host, port_opt) = if let Some(after_v6) = rest.strip_prefix("[::1]") {
        if after_v6.is_empty() {
            ("[::1]", None)
        } else if let Some(port_str) = after_v6.strip_prefix(':') {
            ("[::1]", Some(port_str))
        } else {
            return false;
        }
    } else if let Some((h, p)) = rest.split_once(':') {
        (h, Some(p))
    } else {
        (rest, None)
    };

    let host_ok = host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost") || host == "[::1]";
    if !host_ok {
        return false;
    }

    if let Some(port_str) = port_opt {
        if port_str.is_empty()
            || !port_str.bytes().all(|b| b.is_ascii_digit())
            || (port_str.len() > 1 && port_str.starts_with('0'))
        {
            return false;
        }
        let Ok(port) = port_str.parse::<u16>() else {
            return false;
        };
        if port == 0 {
            return false;
        }
    }

    true
}

fn handle_connection(mut stream: TcpStream, state: &BridgeState) {
    let _ = stream.set_read_timeout(Some(HTTP_HEADER_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HTTP_HEADER_TIMEOUT));
    let Ok(read_stream) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(read_stream);
    let Ok(req) = read_http_request_head(&mut reader) else {
        return;
    };

    if !is_valid_loopback_host(req.headers.get("host").map(String::as_str), state.port) {
        write_http_json(
            &mut stream,
            "403 Forbidden",
            &json!({ "error": "forbidden_host" }),
        );
        return;
    }

    if req.method != "GET" {
        write_http_json(
            &mut stream,
            "405 Method Not Allowed",
            &json!({ "error": "method_not_allowed" }),
        );
        return;
    }

    match req.path.as_str() {
        "/json/version" => {
            let payload = json!({
                "Browser": "Safari/WebKit (phone-cli)",
                "Protocol-Version": "1.3",
                "User-Agent": "phone-cli",
                "webSocketDebuggerUrl": format!("ws://127.0.0.1:{}/devtools/browser", state.port),
            });
            write_http_json(&mut stream, "200 OK", &payload);
        }
        "/json/list" | "/json" => match state.transport.list_targets() {
            Ok(targets) => {
                let items: Vec<Value> = targets
                    .iter()
                    .filter(|t| t.is_inspectable())
                    .map(|t| target_to_devtools_json(t, state.port))
                    .collect();
                write_http_json(&mut stream, "200 OK", &Value::Array(items));
            }
            Err(err) => {
                write_http_json(&mut stream, "502 Bad Gateway", &json!({ "error": err }));
            }
        },
        "/devtools/browser" => {
            upgrade_and_serve_ws(&mut stream, &mut reader, &req, state, None);
        }
        path if path.starts_with("/devtools/page/") => {
            let encoded = &path["/devtools/page/".len()..];
            if encoded.is_empty() {
                write_http_json(
                    &mut stream,
                    "400 Bad Request",
                    &json!({ "error": "missing_target_id" }),
                );
                return;
            }
            match decode_path_segment(encoded) {
                Ok(target_id) => {
                    upgrade_and_serve_ws(&mut stream, &mut reader, &req, state, Some(target_id));
                }
                Err(err) => {
                    write_http_json(&mut stream, "400 Bad Request", &json!({ "error": err }));
                }
            }
        }
        _ => {
            write_http_json(
                &mut stream,
                "404 Not Found",
                &json!({ "error": "not_found" }),
            );
        }
    }
}

fn upgrade_and_serve_ws(
    stream: &mut TcpStream,
    reader: &mut BufReader<TcpStream>,
    req: &HttpRequestHead,
    state: &BridgeState,
    bound_target_id: Option<String>,
) {
    if !is_allowed_ws_origin(req.headers.get("origin").map(String::as_str)) {
        write_http_json(
            stream,
            "403 Forbidden",
            &json!({ "error": "forbidden_origin" }),
        );
        return;
    }

    let is_upgrade = req
        .headers
        .get("upgrade")
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    let has_connection_upgrade = req.headers.get("connection").is_some_and(|v| {
        v.split(',')
            .any(|tok| tok.trim().eq_ignore_ascii_case("upgrade"))
    });
    let Some(ws_key) = req
        .headers
        .get("sec-websocket-key")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    else {
        write_http_json(
            stream,
            "400 Bad Request",
            &json!({ "error": "missing Sec-WebSocket-Key" }),
        );
        return;
    };
    if !is_upgrade || !has_connection_upgrade {
        write_http_json(
            stream,
            "400 Bad Request",
            &json!({ "error": "expected WebSocket upgrade request" }),
        );
        return;
    }

    let accept = websocket_accept_key(ws_key);
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    if stream.write_all(handshake.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    let _ = reader.get_ref().set_read_timeout(Some(WS_POLL_TIMEOUT));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let mut ctx = WsSessionContext {
        bound_target_id,
        sessions: HashMap::new(),
        next_session_num: 1,
    };

    loop {
        match read_client_ws_message(reader, stream, &state.shutdown) {
            Ok(WsInbound::Text(text)) => {
                if let Some(reply) = handle_ws_jsonrpc_text(&text, state, &mut ctx) {
                    if let Ok(encoded) = serde_json::to_string(&reply) {
                        if write_server_ws_frame(stream, 0x1, encoded.as_bytes()).is_err() {
                            break;
                        }
                    }
                }
            }
            Ok(WsInbound::Closed) | Err(WsReadError::Io) => break,
            Err(WsReadError::Protocol(code)) => {
                let _ = write_server_ws_frame(stream, 0x8, &code.to_be_bytes());
                break;
            }
        }
    }
}

enum WsInbound {
    Text(String),
    Closed,
}

enum WsReadError {
    Protocol(u16),
    Io,
}

fn read_exact_interruptible(
    reader: &mut BufReader<TcpStream>,
    buf: &mut [u8],
    shutdown: &AtomicBool,
    allow_idle_shutdown: bool,
) -> Result<bool, WsReadError> {
    let mut offset = 0usize;
    while offset < buf.len() {
        if shutdown.load(Ordering::Acquire) {
            return Ok(false);
        }
        match reader.read(&mut buf[offset..]) {
            Ok(0) => {
                if offset == 0 && allow_idle_shutdown {
                    return Ok(false);
                }
                return Err(WsReadError::Io);
            }
            Ok(n) => offset += n,
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                if shutdown.load(Ordering::Acquire) {
                    return Ok(false);
                }
            }
            Err(_) => return Err(WsReadError::Io),
        }
    }
    Ok(true)
}

#[allow(clippy::too_many_lines)]
fn read_client_ws_message(
    reader: &mut BufReader<TcpStream>,
    stream: &mut TcpStream,
    shutdown: &AtomicBool,
) -> Result<WsInbound, WsReadError> {
    let mut assembled = Vec::new();
    let mut assembling = false;

    loop {
        let mut hdr = [0u8; 2];
        if !read_exact_interruptible(reader, &mut hdr, shutdown, !assembling)? {
            return Ok(WsInbound::Closed);
        }

        let fin = (hdr[0] & 0x80) != 0;
        let rsv = hdr[0] & 0x70;
        let opcode = hdr[0] & 0x0f;
        let masked = (hdr[1] & 0x80) != 0;
        let len_code = hdr[1] & 0x7f;

        if rsv != 0 || !masked {
            return Err(WsReadError::Protocol(1002));
        }

        let is_control = (opcode & 0x08) != 0;
        if is_control && (!fin || len_code > 125) {
            return Err(WsReadError::Protocol(1002));
        }

        let payload_len: usize = match len_code {
            0..=125 => usize::from(len_code),
            126 => {
                let mut ext = [0u8; 2];
                if !read_exact_interruptible(reader, &mut ext, shutdown, false)? {
                    return Ok(WsInbound::Closed);
                }
                usize::from(u16::from_be_bytes(ext))
            }
            _ => {
                let mut ext = [0u8; 8];
                if !read_exact_interruptible(reader, &mut ext, shutdown, false)? {
                    return Ok(WsInbound::Closed);
                }
                let raw_len = u64::from_be_bytes(ext);
                if (raw_len & (1u64 << 63)) != 0 {
                    return Err(WsReadError::Protocol(1002));
                }
                if raw_len > MAX_WS_PAYLOAD_BYTES as u64 {
                    return Err(WsReadError::Protocol(1009));
                }
                usize::try_from(raw_len).map_err(|_| WsReadError::Protocol(1009))?
            }
        };

        if payload_len > MAX_WS_PAYLOAD_BYTES {
            return Err(WsReadError::Protocol(1009));
        }

        let mut mask = [0u8; 4];
        if !read_exact_interruptible(reader, &mut mask, shutdown, false)? {
            return Ok(WsInbound::Closed);
        }

        let mut payload = vec![0u8; payload_len];
        if payload_len > 0 && !read_exact_interruptible(reader, &mut payload, shutdown, false)? {
            return Ok(WsInbound::Closed);
        }
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[i & 3];
        }

        match opcode {
            0x0 => {
                if !assembling {
                    return Err(WsReadError::Protocol(1002));
                }
                if assembled.len().saturating_add(payload.len()) > MAX_WS_PAYLOAD_BYTES {
                    return Err(WsReadError::Protocol(1009));
                }
                assembled.extend_from_slice(&payload);
                if fin {
                    let text =
                        String::from_utf8(assembled).map_err(|_| WsReadError::Protocol(1007))?;
                    return Ok(WsInbound::Text(text));
                }
            }
            0x1 => {
                if assembling {
                    return Err(WsReadError::Protocol(1002));
                }
                if fin {
                    let text =
                        String::from_utf8(payload).map_err(|_| WsReadError::Protocol(1007))?;
                    return Ok(WsInbound::Text(text));
                }
                assembling = true;
                assembled = payload;
            }
            0x2 => {
                return Err(WsReadError::Protocol(1003));
            }
            0x8 => {
                let close_payload = if payload.len() >= 2 {
                    &payload[..2]
                } else {
                    &[]
                };
                let _ = write_server_ws_frame(stream, 0x8, close_payload);
                return Ok(WsInbound::Closed);
            }
            0x9 => {
                if write_server_ws_frame(stream, 0xA, &payload).is_err() {
                    return Err(WsReadError::Io);
                }
            }
            0xA => {}
            _ => return Err(WsReadError::Protocol(1002)),
        }
    }
}

fn write_server_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    if payload.len() > MAX_WS_PAYLOAD_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "WebSocket payload exceeds 16 MiB limit",
        ));
    }
    let mut frame = Vec::with_capacity(payload.len() + 10);
    frame.push(0x80 | (opcode & 0x0f));
    let len = payload.len();
    if len < 126 {
        #[allow(clippy::cast_possible_truncation)]
        frame.push(len as u8);
    } else if let Ok(len16) = u16::try_from(len) {
        frame.push(126);
        frame.extend_from_slice(&len16.to_be_bytes());
    } else {
        frame.push(127);
        frame.extend_from_slice(&(len as u64).to_be_bytes());
    }
    frame.extend_from_slice(payload);
    stream.write_all(&frame)?;
    stream.flush()
}

struct WsSessionContext {
    bound_target_id: Option<String>,
    sessions: HashMap<String, String>,
    next_session_num: u64,
}

fn handle_ws_jsonrpc_text(
    text: &str,
    state: &BridgeState,
    ctx: &mut WsSessionContext,
) -> Option<Value> {
    let parsed: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(err) => {
            return Some(rpc_err(
                &Value::Null,
                None,
                -32700,
                &format!("Parse error: {err}"),
            ));
        }
    };
    let Some(obj) = parsed.as_object() else {
        return Some(rpc_err(
            &Value::Null,
            None,
            -32600,
            "Invalid Request: expected JSON object",
        ));
    };
    let id = obj.get("id")?.clone();
    let session_id = obj
        .get("sessionId")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(rpc_err(
            &id,
            session_id.as_deref(),
            -32600,
            "Invalid Request: missing method",
        ));
    };
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    if state.config.cdp_compat {
        Some(dispatch_cdp_compat(
            &id,
            session_id.as_deref(),
            method,
            params,
            state,
            ctx,
        ))
    } else {
        Some(dispatch_raw_webkit(
            &id,
            session_id.as_deref(),
            method,
            params,
            state,
            ctx,
        ))
    }
}

fn resolve_target_for_request(
    session_id: Option<&str>,
    state: &BridgeState,
    ctx: &WsSessionContext,
) -> Result<WebTarget, (i32, String)> {
    let selector: Option<&str> = if let Some(sid) = session_id {
        let Some(target_id) = ctx.sessions.get(sid) else {
            return Err((-32001, format!("Session with id \"{sid}\" not found")));
        };
        Some(target_id.as_str())
    } else {
        ctx.bound_target_id
            .as_deref()
            .or(state.config.default_tab.as_deref())
    };

    let targets = state
        .transport
        .list_targets()
        .map_err(|e| (-32000, format!("failed to list targets: {e}")))?;
    select_web_target(&targets, selector)
        .cloned()
        .map_err(|e| (-32000, e))
}

fn dispatch_raw_webkit(
    id: &Value,
    session_id: Option<&str>,
    method: &str,
    params: Value,
    state: &BridgeState,
    ctx: &WsSessionContext,
) -> Value {
    let target = match resolve_target_for_request(session_id, state, ctx) {
        Ok(t) => t,
        Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
    };
    forward_webkit_rpc(id, session_id, &target, method, params, state)
}

#[allow(clippy::too_many_lines)]
fn dispatch_cdp_compat(
    id: &Value,
    session_id: Option<&str>,
    method: &str,
    params: Value,
    state: &BridgeState,
    ctx: &mut WsSessionContext,
) -> Value {
    match method {
        "Browser.getVersion" => rpc_ok(
            id,
            session_id,
            json!({
                "protocolVersion": "1.3",
                "product": "Safari/WebKit (phone-cli)",
                "userAgent": "phone-cli",
            }),
        ),
        "Target.getTargets" => match state.transport.list_targets() {
            Ok(targets) => {
                let infos: Vec<Value> = targets
                    .iter()
                    .filter(|t| t.is_inspectable())
                    .map(|t| {
                        let tid = t.target_id();
                        let attached = ctx.sessions.values().any(|s| s == &tid);
                        json!({
                            "targetId": tid,
                            "type": cdp_target_type(t),
                            "title": t.title,
                            "url": t.url,
                            "attached": attached,
                            "canAccessOpener": false,
                        })
                    })
                    .collect();
                rpc_ok(id, session_id, json!({ "targetInfos": infos }))
            }
            Err(err) => rpc_err(id, session_id, -32000, &err),
        },
        "Target.setDiscoverTargets" => rpc_ok(id, session_id, json!({})),
        "Target.attachToTarget" => {
            let Some(target_id) = params.get("targetId").and_then(Value::as_str) else {
                return rpc_err(
                    id,
                    session_id,
                    -32602,
                    "Target.attachToTarget requires string params.targetId",
                );
            };
            let targets = match state.transport.list_targets() {
                Ok(t) => t,
                Err(err) => return rpc_err(id, session_id, -32000, &err),
            };
            if !targets
                .iter()
                .any(|t| t.is_inspectable() && t.target_id() == target_id)
            {
                return rpc_err(
                    id,
                    session_id,
                    -32000,
                    &format!("No inspectable target with id \"{target_id}\" found"),
                );
            }
            let new_sid = format!("ios-session-{}", ctx.next_session_num);
            ctx.next_session_num += 1;
            ctx.sessions.insert(new_sid.clone(), target_id.to_string());
            rpc_ok(id, session_id, json!({ "sessionId": new_sid }))
        }
        "Target.detachFromTarget" => {
            if let Some(detach_sid) = params.get("sessionId").and_then(Value::as_str) {
                ctx.sessions.remove(detach_sid);
            } else if let Some(detach_tid) = params.get("targetId").and_then(Value::as_str) {
                ctx.sessions.retain(|_, v| v != detach_tid);
            } else if let Some(active_sid) = session_id {
                ctx.sessions.remove(active_sid);
            }
            rpc_ok(id, session_id, json!({}))
        }
        "Page.navigate" => {
            let Some(url) = params.get("url").and_then(Value::as_str) else {
                return rpc_err(
                    id,
                    session_id,
                    -32602,
                    "Page.navigate requires string params.url",
                );
            };
            if url.contains('\0') || url.chars().any(char::is_control) {
                return rpc_err(
                    id,
                    session_id,
                    -32602,
                    "URL contains invalid control characters",
                );
            }
            let target = match resolve_target_for_request(session_id, state, ctx) {
                Ok(t) => t,
                Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
            };
            let expr = match build_webinspector_navigate_expression(url) {
                Ok(e) => e,
                Err(err) => return rpc_err(id, session_id, -32602, &err),
            };
            match state.transport.send_command(
                &target,
                "Runtime.evaluate",
                json!({
                    "expression": expr,
                    "returnByValue": true,
                }),
            ) {
                Ok(raw) => {
                    if let Some(err) = raw.get("error") {
                        return rpc_raw_err(id, session_id, err.clone());
                    }
                    if let Err(js_err) = extract_webinspector_eval_value(&raw) {
                        return rpc_err(id, session_id, -32000, &js_err);
                    }
                    rpc_ok(id, session_id, json!({ "frameId": target.target_id() }))
                }
                Err(err) => rpc_err(id, session_id, -32000, &err),
            }
        }
        "Page.reload" => {
            let target = match resolve_target_for_request(session_id, state, ctx) {
                Ok(t) => t,
                Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
            };
            match state.transport.send_command(
                &target,
                "Runtime.evaluate",
                json!({
                    "expression": "window.location.reload()",
                    "returnByValue": true,
                }),
            ) {
                Ok(raw) => {
                    if let Some(err) = raw.get("error") {
                        return rpc_raw_err(id, session_id, err.clone());
                    }
                    if let Err(js_err) = extract_webinspector_eval_value(&raw) {
                        return rpc_err(id, session_id, -32000, &js_err);
                    }
                    rpc_ok(id, session_id, json!({}))
                }
                Err(err) => rpc_err(id, session_id, -32000, &err),
            }
        }
        "Runtime.evaluate" => {
            let Some(expression) = params.get("expression").and_then(Value::as_str) else {
                return rpc_err(
                    id,
                    session_id,
                    -32602,
                    "Runtime.evaluate requires string params.expression",
                );
            };
            let target = match resolve_target_for_request(session_id, state, ctx) {
                Ok(t) => t,
                Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
            };
            let mut wk_params = serde_json::Map::new();
            wk_params.insert("expression".to_string(), json!(expression));
            if let Some(v) = params.get("returnByValue").and_then(Value::as_bool) {
                wk_params.insert("returnByValue".to_string(), json!(v));
            }
            if let Some(v) = params.get("awaitPromise").and_then(Value::as_bool) {
                wk_params.insert("awaitPromise".to_string(), json!(v));
            }
            forward_webkit_rpc(
                id,
                session_id,
                &target,
                "Runtime.evaluate",
                Value::Object(wk_params),
                state,
            )
        }
        "DOM.getDocument" => {
            let target = match resolve_target_for_request(session_id, state, ctx) {
                Ok(t) => t,
                Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
            };
            forward_webkit_rpc(id, session_id, &target, "DOM.getDocument", params, state)
        }
        "Page.enable" | "Runtime.enable" | "DOM.enable" | "Network.enable" => {
            if let Ok(target) = resolve_target_for_request(session_id, state, ctx) {
                if let Ok(raw) = state.transport.send_command(&target, method, params) {
                    if raw.get("error").is_none() {
                        return rpc_ok(
                            id,
                            session_id,
                            raw.get("result").cloned().unwrap_or_else(|| json!({})),
                        );
                    }
                }
            }
            rpc_ok(id, session_id, json!({}))
        }
        other => {
            let target = match resolve_target_for_request(session_id, state, ctx) {
                Ok(t) => t,
                Err((code, msg)) => return rpc_err(id, session_id, code, &msg),
            };
            forward_webkit_rpc(id, session_id, &target, other, params, state)
        }
    }
}

fn forward_webkit_rpc(
    id: &Value,
    session_id: Option<&str>,
    target: &WebTarget,
    method: &str,
    params: Value,
    state: &BridgeState,
) -> Value {
    match state.transport.send_command(target, method, params) {
        Ok(raw) => {
            if let Some(err) = raw.get("error") {
                return rpc_raw_err(id, session_id, err.clone());
            }
            let result = raw.get("result").cloned().unwrap_or_else(|| json!({}));
            rpc_ok(id, session_id, result)
        }
        Err(err) => rpc_err(id, session_id, -32000, &err),
    }
}

fn rpc_ok(id: &Value, session_id: Option<&str>, result: Value) -> Value {
    let mut obj = serde_json::Map::with_capacity(3);
    obj.insert("id".to_string(), id.clone());
    if let Some(sid) = session_id {
        obj.insert("sessionId".to_string(), json!(sid));
    }
    obj.insert("result".to_string(), result);
    Value::Object(obj)
}

fn rpc_err(id: &Value, session_id: Option<&str>, code: i32, message: &str) -> Value {
    rpc_raw_err(id, session_id, json!({ "code": code, "message": message }))
}

fn rpc_raw_err(id: &Value, session_id: Option<&str>, error: Value) -> Value {
    let mut obj = serde_json::Map::with_capacity(3);
    obj.insert("id".to_string(), id.clone());
    if let Some(sid) = session_id {
        obj.insert("sessionId".to_string(), json!(sid));
    }
    obj.insert("error".to_string(), error);
    Value::Object(obj)
}
