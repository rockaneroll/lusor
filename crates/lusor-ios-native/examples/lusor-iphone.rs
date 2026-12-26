//! Drive an iOS 27+ iPhone over USB or Wi-Fi with `lusor-ios-native`.
//!
//! Pairing records come from and go to the system `usbmuxd` store (or
//! `LUSOR_LOCKDOWN_PAIRING_DIR`); they are never printed, and `idevice`
//! tracing stays off during every call that carries one. `LUSOR_IPHONE_TRACE`
//! sets the tracing filter for everything else (default `warn`).

use std::time::{Duration, Instant};

use lusor_ios_native::webinspector::{TargetFrame, parse_target_frame, wrap_target_message};
use lusor_ios_native::{
    Button, ConnectOptions, Session, WebInspectorClient, connect, doctor, kill_usb_app,
    list_devices,
};

const USAGE: &str = "usage: lusor-iphone [--udid UDID] <command>
  list                          iOS devices visible via usbmuxd (USB and Wi-Fi, no connect)
  doctor                        check usbmuxd, attached devices, pairing, Developer Mode, and DDI
  info                          connect and print device info
  smoke [--out FILE.png]        screenshot, AX tree, Home, page swipe left/right, AX again
  tap X Y                       (points, top-left origin)
  long-press X Y MS
  swipe X1 Y1 X2 Y2
  button home|lock|volume-up|volume-down
  key return|delete|tab|escape
  type TEXT [--clear]
  launch BUNDLE_ID
  kill BUNDLE_ID                stop a running app without opening a display session
  screenshot FILE.png
  ax [--full]                   accessibility tree and screen bounds JSON
  webinspector list             list RSD inspector services and Safari/WKWebView targets
  webinspector dom APP PAGE     passive DOM.getDocument + DOM.getOuterHTML read";

struct Stderr;
impl log::Log for Stderr {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Info
    }
    fn log(&self, r: &log::Record) {
        if self.enabled(r.metadata()) {
            eprintln!("{} {} {}", r.level(), r.target(), r.args());
        }
    }
    fn flush(&self) {}
}

fn die(msg: impl std::fmt::Display) -> ! {
    eprintln!("error: {msg}");
    std::process::exit(1)
}

enum Cmd {
    List,
    Doctor,
    Info,
    Smoke(Option<String>),
    Tap(f64, f64),
    LongPress(f64, f64, u32),
    Swipe(f64, f64, f64, f64),
    Button(Button),
    Key(String),
    Type(String, bool),
    Launch(String),
    Kill(String),
    Screenshot(String),
    Ax(bool),
    WebInspectorList,
    WebInspectorDom(String, u64),
}

/// Everything is parsed and checked before anything connects.
fn parse(mut a: Vec<String>) -> (Option<String>, Cmd) {
    if a.is_empty() || a.iter().any(|x| x == "--help" || x == "-h" || x == "help") {
        println!("{USAGE}");
        std::process::exit(if a.is_empty() { 2 } else { 0 });
    }
    let mut opt = |name: &str| -> Option<String> {
        let i = a.iter().position(|x| x == name)?;
        let v = a
            .get(i + 1)
            .cloned()
            .unwrap_or_else(|| die(format!("{name} needs a value")));
        a.drain(i..i + 2);
        Some(v)
    };
    let udid = opt("--udid");
    let out = opt("--out");
    let mut flag = |name: &str| {
        a.iter()
            .position(|x| x == name)
            .map(|i| a.remove(i))
            .is_some()
    };
    let clear = flag("--clear");
    let full = flag("--full");
    let n = |i: usize| -> f64 {
        a.get(i).and_then(|s| s.parse().ok()).unwrap_or_else(|| {
            die(format!(
                "argument {i} of {} must be a number\n{USAGE}",
                a[0]
            ))
        })
    };
    let s = |i: usize| -> String {
        a.get(i)
            .cloned()
            .unwrap_or_else(|| die(format!("{} needs an argument\n{USAGE}", a[0])))
    };
    let Some(name) = a.first().cloned() else {
        println!("{USAGE}");
        std::process::exit(2);
    };
    let cmd = match name.as_str() {
        "list" => Cmd::List,
        "doctor" => Cmd::Doctor,
        "info" => Cmd::Info,
        "smoke" => Cmd::Smoke(out),
        "tap" => Cmd::Tap(n(1), n(2)),
        "long-press" => Cmd::LongPress(n(1), n(2), n(3) as u32),
        "swipe" => Cmd::Swipe(n(1), n(2), n(3), n(4)),
        "button" => Cmd::Button(s(1).parse().unwrap_or_else(|e| die(e))),
        "key" => Cmd::Key(s(1)),
        "type" => Cmd::Type(s(1), clear),
        "launch" => Cmd::Launch(s(1)),
        "kill" => Cmd::Kill(s(1)),
        "screenshot" => Cmd::Screenshot(s(1)),
        "ax" => Cmd::Ax(full),
        "webinspector" => match s(1).as_str() {
            "list" => Cmd::WebInspectorList,
            "dom" => {
                let app_id = s(2);
                let page_id: u64 = s(3)
                    .parse()
                    .unwrap_or_else(|_| die("webinspector dom PAGE must be an unsigned integer"));
                Cmd::WebInspectorDom(app_id, page_id)
            }
            other => die(format!("unknown webinspector subcommand {other}\n{USAGE}")),
        },
        other => die(format!("unknown command {other}\n{USAGE}")),
    };
    (udid, cmd)
}

async fn open(udid: Option<String>) -> Session {
    let mut o = ConnectOptions::system();
    o.udid = udid;
    o.progress = Some(Box::new(|s, d| eprintln!("[{s}] {d}")));
    let t = Instant::now();
    let s = connect(o).await.unwrap_or_else(|e| die(e));
    let p = &s.phone;
    let (w, h) = p.points();
    eprintln!(
        "connected in {} ms: {} ({}, iOS {}, {w}x{h} pt)",
        t.elapsed().as_millis(),
        p.name,
        p.model,
        p.ios_version
    );
    s
}

fn ok(r: lusor_ios_native::Result<()>, what: &str) {
    match r {
        Ok(()) => println!("{what}: ok"),
        Err(e) => die(format!("{what}: {e}")),
    }
}

fn summary(j: &serde_json::Value) -> String {
    let head: Vec<&str> = j["a11y_tree"]
        .as_str()
        .unwrap_or("")
        .lines()
        .take(12)
        .collect();
    format!(
        "{} nodes, app {}, metrics {}\n{}",
        j["metrics"]["nodes_emitted"],
        j["phone_state"]["currentApp"],
        j["metrics"]["timing"],
        head.join("\n")
    )
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    static L: Stderr = Stderr;
    let _ = log::set_logger(&L);
    log::set_max_level(log::LevelFilter::Info);
    let filter = std::env::var("LUSOR_IPHONE_TRACE").unwrap_or_else(|_| "warn".into());
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(filter))
        .with_writer(std::io::stderr)
        .init();

    let (udid, cmd) = parse(std::env::args().skip(1).collect());
    match cmd {
        Cmd::List => {
            for d in list_devices().await.unwrap_or_else(|e| die(e)) {
                println!("{}\t{}", d.udid, d.connection.label());
            }
            return;
        }
        Cmd::Doctor => {
            let report = doctor(udid.as_deref()).await;
            println!(
                "{}",
                serde_json::to_string_pretty(&report).unwrap_or_else(|e| die(e))
            );
            if !report.ready {
                std::process::exit(1);
            }
            return;
        }
        Cmd::Kill(bundle) => {
            match kill_usb_app(udid.as_deref(), &bundle)
                .await
                .unwrap_or_else(|e| die(e))
            {
                Some(pid) => println!("killed pid {pid}"),
                None => println!("not running"),
            }
            return;
        }
        _ => {}
    }
    let mut s = open(udid).await;
    match cmd {
        Cmd::List | Cmd::Doctor | Cmd::Kill(_) => unreachable!(),
        Cmd::Info => println!("{:#?}", s.phone),
        Cmd::Tap(x, y) => ok(s.tap(x, y).await, "tap"),
        Cmd::LongPress(x, y, ms) => ok(s.long_press(x, y, ms).await, "long-press"),
        Cmd::Swipe(a, b, c, d) => ok(
            s.swipe(a, b, c, d, Default::default()).await.map(|_| ()),
            "swipe",
        ),
        Cmd::Button(b) => ok(s.press_button(b).await, "button"),
        Cmd::Key(k) => println!("{}", s.press_key(&k).await.unwrap_or_else(|e| die(e))),
        Cmd::Type(t, clear) => println!(
            "{}",
            s.type_text(&t, clear, None)
                .await
                .unwrap_or_else(|e| die(e))
        ),
        Cmd::Launch(b) => println!("pid {}", s.launch_app(&b).await.unwrap_or_else(|e| die(e))),
        Cmd::Screenshot(path) => {
            let png = s.screenshot_png().await.unwrap_or_else(|e| die(e));
            std::fs::write(&path, &png).unwrap_or_else(|e| die(e));
            println!("screenshot: {} B -> {path}", png.len());
        }
        Cmd::Ax(full) => println!(
            "{}",
            serde_json::to_string_pretty(&s.ax_state(full, None).await.unwrap_or_else(|e| die(e)))
                .unwrap()
        ),
        Cmd::WebInspectorList => run_webinspector_list(&s).await,
        Cmd::WebInspectorDom(app_id, page_id) => run_webinspector_dom(&s, &app_id, page_id).await,
        Cmd::Smoke(out) => {
            let (w, h) = s.phone.points();
            let t = Instant::now();
            let png = s
                .screenshot_png()
                .await
                .unwrap_or_else(|e| die(format!("screenshot: {e}")));
            println!(
                "screenshot: {} B PNG in {} ms",
                png.len(),
                t.elapsed().as_millis()
            );
            if let Some(p) = &out {
                std::fs::write(p, &png).unwrap_or_else(|e| die(e));
                println!("screenshot written to {p}");
            }
            ok(s.press_button(Button::Home).await, "button home");
            ok(
                s.swipe(w * 0.8, h * 0.5, w * 0.2, h * 0.5, Default::default())
                    .await
                    .map(|_| ()),
                "swipe left",
            );
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            ok(
                s.swipe(w * 0.2, h * 0.5, w * 0.8, h * 0.5, Default::default())
                    .await
                    .map(|_| ()),
                "swipe right",
            );
            let t = Instant::now();
            match s.ax_state(false, None).await {
                Ok(j) => println!("ax in {} ms: {}", t.elapsed().as_millis(), summary(&j)),
                Err(e) => die(format!("ax: {e}")),
            }
        }
    }
    s.close().await;
}

async fn run_webinspector_list(s: &Session) {
    let services = s.rsd_service_names();
    let inspector_services: Vec<&String> = services
        .iter()
        .filter(|name| name.to_ascii_lowercase().contains("webinspector"))
        .collect();
    println!(
        "rsd services: {} total, {} matching webinspector: {:?}",
        services.len(),
        inspector_services.len(),
        inspector_services
    );
    let Some(opener) = s.webinspector_opener() else {
        die("no webinspector RSD service advertised on this iPhone");
    };
    let client = WebInspectorClient::connect(opener)
        .await
        .unwrap_or_else(|e| die(format!("webinspector connect: {e}")));
    let targets = client
        .list_targets()
        .await
        .unwrap_or_else(|e| die(format!("webinspector list_targets: {e}")));
    let output: Vec<serde_json::Value> = targets
        .iter()
        .map(|t| {
            serde_json::json!({
                "targetId": t.target_id(),
                "appId": t.app_id,
                "bundleId": t.app_bundle_id,
                "appName": t.app_name,
                "pageId": t.page_id,
                "type": t.target_type,
                "title": t.title,
                "url": t.url,
            })
        })
        .collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&output).unwrap_or_else(|_| "[]".to_string())
    );
    client.close();
}

async fn run_webinspector_dom(s: &Session, app_id: &str, page_id: u64) {
    let Some(opener) = s.webinspector_opener() else {
        die("no webinspector RSD service advertised on this iPhone");
    };
    let client = WebInspectorClient::connect(opener)
        .await
        .unwrap_or_else(|e| die(format!("webinspector connect: {e}")));
    let targets = client.list_targets().await.unwrap_or_default();
    let target = targets
        .iter()
        .find(|t| t.app_id == app_id && t.page_id == page_id);
    let expect_target_routing = target.is_none_or(|t| t.uses_target_routing());

    let (sender_key, mut rx) = client
        .attach_target(app_id, page_id)
        .await
        .unwrap_or_else(|e| die(format!("webinspector attach: {e}")));

    let read_result = read_passive_dom(
        &client,
        app_id,
        page_id,
        &sender_key,
        &mut rx,
        expect_target_routing,
    )
    .await;
    let _ = client.detach_target(app_id, page_id, &sender_key).await;
    client.close();

    match read_result {
        Ok((doc_url, html)) => {
            let snippet: String = html.chars().take(2000).collect();
            println!("url: {doc_url}");
            println!("outerHTML bytes: {}", html.len());
            println!("{snippet}");
        }
        Err(err) => die(err),
    }
}

async fn read_passive_dom(
    client: &WebInspectorClient,
    app_id: &str,
    page_id: u64,
    sender_key: &str,
    rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    expect_target_routing: bool,
) -> Result<(String, String), String> {
    let mut webkit_target_id: Option<String> = None;
    let mut next_outer_id = 1000u64;

    if expect_target_routing {
        let wait_until = Instant::now() + Duration::from_secs(3);
        while webkit_target_id.is_none() {
            let Some(remaining) = wait_until.checked_duration_since(Instant::now()) else {
                break;
            };
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Some(bytes)) => {
                    if let Ok(TargetFrame::TargetCreated {
                        target_id,
                        target_type,
                        is_provisional,
                        ..
                    }) = parse_target_frame(&bytes)
                        && (target_type == "page" || target_type.is_empty())
                        && (!is_provisional || webkit_target_id.is_none())
                    {
                        webkit_target_id = Some(target_id);
                    }
                }
                Ok(None) => return Err("webinspector target stream closed before ready".into()),
                Err(_) => break,
            }
        }
    }

    let doc = send_dom_cmd(
        client,
        app_id,
        page_id,
        sender_key,
        rx,
        &mut webkit_target_id,
        &mut next_outer_id,
        1,
        "DOM.getDocument",
        serde_json::json!({ "depth": 1 }),
    )
    .await?;

    let root = doc
        .get("result")
        .and_then(|r| r.get("root"))
        .ok_or_else(|| format!("DOM.getDocument returned no root: {doc}"))?;
    let node_id = root
        .get("nodeId")
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| format!("DOM.getDocument root missing nodeId: {root}"))?;
    let doc_url = root
        .get("documentURL")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();

    let outer = send_dom_cmd(
        client,
        app_id,
        page_id,
        sender_key,
        rx,
        &mut webkit_target_id,
        &mut next_outer_id,
        2,
        "DOM.getOuterHTML",
        serde_json::json!({ "nodeId": node_id }),
    )
    .await?;
    let html = outer
        .get("result")
        .and_then(|r| r.get("outerHTML"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| format!("DOM.getOuterHTML returned no outerHTML: {outer}"))?
        .to_string();
    Ok((doc_url, html))
}

#[allow(clippy::too_many_arguments)]
async fn send_dom_cmd(
    client: &WebInspectorClient,
    app_id: &str,
    page_id: u64,
    sender_key: &str,
    rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    webkit_target_id: &mut Option<String>,
    next_outer_id: &mut u64,
    id: u64,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let inner = serde_json::json!({ "id": id, "method": method, "params": params }).to_string();
    let (wire, sent_outer_id) = match webkit_target_id.as_deref() {
        Some(tid) => {
            *next_outer_id += 1;
            let oid = *next_outer_id;
            (wrap_target_message(oid, tid, &inner), Some(oid))
        }
        None => (inner.into_bytes(), None),
    };
    client
        .send_json(app_id, page_id, sender_key, &wire)
        .await
        .map_err(|e| format!("{method} send: {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return Err(format!("{method} timed out"));
        };
        let bytes = tokio::time::timeout(remaining, rx.recv())
            .await
            .map_err(|_| format!("{method} timed out"))?
            .ok_or_else(|| format!("{method}: webinspector target closed"))?;
        match parse_target_frame(&bytes).map_err(|e| e.to_string())? {
            TargetFrame::TargetCreated {
                target_id,
                target_type,
                ..
            } if target_type == "page" && webkit_target_id.is_none() => {
                *webkit_target_id = Some(target_id);
            }
            TargetFrame::ProvisionalCommitted { new_target_id, .. } => {
                *webkit_target_id = Some(new_target_id);
            }
            TargetFrame::DispatchedMessage { message, .. } => {
                if message.get("id").and_then(serde_json::Value::as_u64) == Some(id) {
                    if let Some(err) = message.get("error") {
                        return Err(format!("{method} error: {err}"));
                    }
                    return Ok(message);
                }
            }
            TargetFrame::Direct(message) => {
                let msg_id = message.get("id").and_then(serde_json::Value::as_u64);
                if sent_outer_id.is_some() && msg_id == sent_outer_id {
                    if let Some(err) = message.get("error") {
                        return Err(format!("{method} target envelope error: {err}"));
                    }
                    continue;
                }
                if msg_id == Some(id) {
                    if let Some(err) = message.get("error") {
                        return Err(format!("{method} error: {err}"));
                    }
                    return Ok(message);
                }
            }
            _ => {}
        }
    }
}
