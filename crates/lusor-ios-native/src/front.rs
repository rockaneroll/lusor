//! Track the frontmost app without an accessibility tree read.
//!
//! iOS pushes an `applicationStateNotification:` on the instruments
//! `mobilenotifications` channel whenever an app changes state, carrying
//! `displayID` (bundle ID), `pid`, `appName`, and `state_description`
//! (`Foreground Running`, `Background Running`, etc.). One watch per session
//! retains the latest state so reads cost no phone I/O.
//!
//! The front app is unknown until an app changes state after subscription or
//! the session launches one. An app leaving the foreground with no replacement
//! leaves SpringBoard in front (home or lock screen).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use idevice::ReadWrite;
use idevice::dvt::message::{AuxValue, Message};
use idevice::dvt::remote_server::RemoteServerClient;
use idevice::services::rsd::RsdHandshake;
use idevice::tcp::handle::AdapterHandle;
use tokio::task::JoinHandle;

use crate::{Error, Result, tx};

const HUB: &str = "com.apple.instruments.dtservicehub";
const SVC: &str = "com.apple.instruments.server.services.mobilenotifications";
const NOTIFICATION: &str = "applicationStateNotification:";
const SETUP_TIMEOUT: Duration = Duration::from_secs(30);

/// The frontmost app. `pid` is `None` for SpringBoard, whose pid the
/// notifications never carry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontApp {
    /// Application bundle identifier (e.g. `com.apple.mobilesafari`).
    pub bundle_id: String,
    /// Process identifier, or `None` for SpringBoard.
    pub pid: Option<u32>,
    /// Display name reported by iOS.
    pub name: String,
}

impl FrontApp {
    fn springboard() -> Self {
        Self {
            bundle_id: "com.apple.springboard".into(),
            pid: None,
            name: "SpringBoard".into(),
        }
    }
}

#[derive(Debug, Clone, Default)]
enum Front {
    #[default]
    Unknown,
    App(FrontApp),
    SpringBoard,
}

impl Front {
    fn next(self, app: FrontApp, foreground: bool) -> Front {
        match self {
            _ if foreground => Front::App(app),
            Front::App(cur) if cur.pid == app.pid => Front::SpringBoard,
            other => other,
        }
    }
}

#[derive(Default)]
struct Watch {
    front: Front,
    task: Option<JoinHandle<()>>,
    closed: bool,
}

impl Watch {
    fn live(&self) -> bool {
        self.task.as_ref().is_some_and(|t| !t.is_finished())
    }
}

/// Reads the front app a session's watch last saw, from any thread. The
/// default reader has no phone behind it: it learns only from
/// [`FrontReader::note`].
#[derive(Clone, Default)]
pub struct FrontReader {
    watch: Arc<Mutex<Watch>>,
    link: Option<(AdapterHandle, RsdHandshake)>,
}

impl FrontReader {
    pub(crate) fn new(tcp: &AdapterHandle, hs: &RsdHandshake) -> Self {
        Self {
            watch: Arc::default(),
            link: Some((tcp.clone(), hs.clone())),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Watch> {
        self.watch.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Subscribe on the current tokio runtime.
    pub(crate) fn start(&self) {
        self.restart(&mut self.lock());
    }

    /// A new watch forgets what the last one saw: it may have missed changes
    /// since it ended.
    fn restart(&self, w: &mut Watch) {
        let Some((tcp, hs)) = self.link.clone() else {
            return;
        };
        if w.closed {
            return;
        }
        w.front = Front::Unknown;
        w.task = Some(tokio::spawn(watch(tcp, hs, self.clone())));
    }

    /// The front app; `Ok(None)` while it is not known yet. A watch that
    /// ended is started again, and that read answers `Ok(None)`.
    pub fn front_app(&self) -> Result<Option<FrontApp>> {
        let mut w = self.lock();
        if w.closed {
            return Err(Error::new("closed", "the session is closed"));
        }
        if self.link.is_some() && !w.live() {
            self.restart(&mut w);
            return Ok(None);
        }
        Ok(match &w.front {
            Front::Unknown => None,
            Front::App(app) => Some(app.clone()),
            Front::SpringBoard => Some(FrontApp::springboard()),
        })
    }

    /// One app-state notification, as decoded from the phone's NSKeyedArchive
    /// payload. Anything without a `displayID` and `pid` is ignored.
    pub fn note(&self, state: &plist::Dictionary) {
        let text = |k: &str| state.get(k).and_then(plist::Value::as_string);
        let (Some(bundle_id), Some(pid)) = (
            text("displayID"),
            state
                .get("pid")
                .and_then(plist::Value::as_unsigned_integer)
                .and_then(|p| u32::try_from(p).ok()),
        ) else {
            return;
        };
        let app = FrontApp {
            bundle_id: bundle_id.to_string(),
            pid: Some(pid),
            name: text("appName").unwrap_or_default().to_string(),
        };
        let foreground = text("state_description").is_some_and(|s| s.starts_with("Foreground"));
        let mut w = self.lock();
        w.front = std::mem::take(&mut w.front).next(app, foreground);
    }

    /// The session launched `bundle_id` as `pid`: it is in front, though an
    /// app already there sends no notification.
    pub(crate) fn launched(&self, bundle_id: &str, pid: u32) {
        let mut w = self.lock();
        if !w.live() || matches!(&w.front, Front::App(cur) if cur.pid == Some(pid)) {
            return;
        }
        w.front = Front::App(FrontApp {
            bundle_id: bundle_id.to_string(),
            pid: Some(pid),
            name: String::new(),
        });
    }

    /// The session killed `pid`: the phone sends no notification for it.
    pub(crate) fn killed(&self, pid: u32) {
        let mut w = self.lock();
        if matches!(&w.front, Front::App(cur) if cur.pid == Some(pid)) {
            w.front = Front::SpringBoard;
        }
    }

    pub(crate) fn close(&self) {
        let mut w = self.lock();
        w.closed = true;
        if let Some(task) = w.task.take() {
            task.abort();
        }
    }
}

async fn watch(tcp: AdapterHandle, hs: RsdHandshake, reader: FrontReader) {
    let Err(e) = subscribe(tcp, hs, reader).await;
    log::info!("app state watch ended: {e}");
}

async fn subscribe(
    mut tcp: AdapterHandle,
    hs: RsdHandshake,
    reader: FrontReader,
) -> Result<std::convert::Infallible> {
    let late = |_| Error::new("timeout", "app state watch setup timed out");
    let port = hs
        .services
        .get(HUB)
        .ok_or_else(|| Error::new("transport", "no instruments service in RSD"))?
        .port;
    let stream = tokio::time::timeout(SETUP_TIMEOUT, tcp.connect(port))
        .await
        .map_err(late)?
        .map_err(|e| Error::new("transport", format!("instruments connect: {e}")))?;
    let stream: Box<dyn ReadWrite> = Box::new(stream);
    let mut dtx = RemoteServerClient::with_label(stream, "app-state");
    let mut ch = tokio::time::timeout(SETUP_TIMEOUT, dtx.make_channel(SVC.to_string()))
        .await
        .map_err(late)?
        .map_err(tx("mobilenotifications channel"))?;
    ch.call_method(
        Some(plist::Value::String(
            "setApplicationStateNotificationsEnabled:".into(),
        )),
        Some(vec![AuxValue::archived_value(true)]),
        false,
    )
    .await
    .map_err(tx("setApplicationStateNotificationsEnabled"))?;
    loop {
        let m = tokio::select! {
            m = ch.read_message() => m.map_err(tx("app state notification"))?,
            _ = tokio::time::sleep(Duration::from_millis(50)) => continue,
        };
        for state in notifications(&m) {
            reader.note(&state);
        }
    }
}

fn notifications(m: &Message) -> Vec<plist::Dictionary> {
    if !matches!(&m.data, Some(plist::Value::String(s)) if s == NOTIFICATION) {
        return Vec::new();
    }
    m.aux
        .iter()
        .flat_map(|a| a.values.iter())
        .filter_map(|v| match v {
            AuxValue::Array(b) => ns_keyed_archive::decode::from_bytes(b).ok(),
            _ => None,
        })
        .filter_map(plist::Value::into_dictionary)
        .collect()
}
