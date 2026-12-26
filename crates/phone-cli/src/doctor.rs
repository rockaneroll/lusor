//! `phone doctor [ios|android|cloud]` diagnostics.
//!
//! Local diagnostics (`doctor`, `doctor ios`, `doctor android`) make zero cloud network
//! requests. Cloud authentication is checked only when `doctor cloud` or `--cloud` is passed.

use std::fmt::Write as _;

use lusor_drivers::adb::{adb_recovery_steps, AdbClient, AdbError};
use serde::Serialize;
use serde_json::json;

use crate::cli::{DoctorTarget, GlobalOptions, VERSION};
use crate::cloud::{
    fetch_cloud_devices, load_cloud_api_key, resolve_cloud_api_url, CloudConfig, CLOUD_SIGNUP_URL,
};
use crate::ios_native::{
    find_executable_on_path, resolve_wda_url, IosNativeBackend, NativeIosDriver, WdaIosAdapter,
};
use crate::output::{CliError, CommandOutput, EXIT_OK, EXIT_RUNTIME};

/// Status of an individual diagnostic check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    /// Check passed.
    Ok,
    /// Optional or partial issue.
    Warn,
    /// Required check failed.
    Fail,
}

impl CheckStatus {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Warn => "warn",
            Self::Fail => "fail",
        }
    }
}

/// One diagnostic check item returned by `phone doctor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorCheck {
    /// Machine-readable check identifier.
    pub id: String,
    /// Check outcome (`ok`, `warn`, `fail`).
    pub status: CheckStatus,
    /// Human-readable status summary.
    pub detail: String,
    /// Optional actionable fix hint.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
}

/// Executes `phone doctor [ios|android|cloud]`.
///
/// # Errors
///
/// Returns [`CliError`] if explicit flags such as `--wda-url` or `LUSOR_API_URL` are invalid.
pub fn run_doctor(global: &GlobalOptions, target: DoctorTarget) -> Result<CommandOutput, CliError> {
    let check_android =
        matches!(target, DoctorTarget::All | DoctorTarget::Android) && !global.cloud;
    let check_ios = matches!(target, DoctorTarget::All | DoctorTarget::Ios) && !global.cloud;
    let check_cloud = matches!(target, DoctorTarget::Cloud) || global.cloud;

    let mut checks: Vec<DoctorCheck> = Vec::new();
    let mut android_ready = false;
    let mut ios_ready = false;
    let mut cloud_ready = false;

    if check_android {
        let (ok, android_checks) = run_android_checks();
        android_ready = ok;
        checks.extend(android_checks);
    }

    if check_ios {
        let (ok, ios_checks) = run_ios_checks(global.wda_url.as_deref(), global.device.as_deref())?;
        ios_ready = ok;
        checks.extend(ios_checks);
    }

    if check_cloud {
        let (ok, cloud_checks) = run_cloud_checks()?;
        cloud_ready = ok;
        checks.extend(cloud_checks);
    }

    let ok = match target {
        DoctorTarget::Android => android_ready,
        DoctorTarget::Ios => ios_ready,
        DoctorTarget::Cloud => cloud_ready,
        DoctorTarget::All if global.cloud => cloud_ready,
        DoctorTarget::All => android_ready || ios_ready,
    };

    let summary = if ok {
        match target {
            DoctorTarget::Cloud => "Lusor Cloud is ready.".to_string(),
            DoctorTarget::Ios => "iOS local driver is ready.".to_string(),
            DoctorTarget::Android => "Android adb driver is ready.".to_string(),
            DoctorTarget::All if global.cloud => "Lusor Cloud is ready.".to_string(),
            DoctorTarget::All => {
                "Ready for local phone control (zero LLM API key required).".to_string()
            }
        }
    } else if check_cloud {
        format!("Lusor Cloud is not ready. Get an API key at {CLOUD_SIGNUP_URL}")
    } else {
        "No ready local phone found. Connect an iPhone (USB, Wi-Fi, Tailscale, or WDA tunnel) or Android (Wi-Fi, USB, or emulator), or use --cloud."
            .to_string()
    };

    let mut text = String::new();
    for check in &checks {
        let _ = writeln!(
            text,
            "[{}] {}: {}",
            check.status.as_str(),
            check.id,
            check.detail
        );
        if let Some(fix) = &check.fix {
            let _ = writeln!(text, "     fix: {fix}");
        }
    }
    let _ = write!(text, "{summary}");

    let exit_code = if ok { EXIT_OK } else { EXIT_RUNTIME };
    Ok(CommandOutput::ok(
        text,
        json!({
            "ok": ok,
            "version": VERSION,
            "platform": std::env::consts::OS,
            "summary": summary,
            "ready": {
                "android": android_ready,
                "ios": ios_ready,
                "cloud": cloud_ready,
            },
            "checks": checks,
        }),
    )
    .with_exit_code(exit_code))
}

fn run_android_checks() -> (bool, Vec<DoctorCheck>) {
    let mut checks = Vec::new();
    if find_executable_on_path("adb").is_none() {
        checks.push(DoctorCheck {
            id: "android.adb".to_string(),
            status: CheckStatus::Warn,
            detail: "adb not found on PATH".to_string(),
            fix: Some("Install Android Platform Tools (`brew install android-platform-tools` or system package manager).".to_string()),
        });
        return (false, checks);
    }

    match AdbClient::global().list_devices() {
        Ok(devices) => {
            let ready_count = devices.iter().filter(|d| d.state.is_authorized()).count();
            if ready_count > 0 {
                checks.push(DoctorCheck {
                    id: "android.devices".to_string(),
                    status: CheckStatus::Ok,
                    detail: format!("{ready_count} authorized Android device(s) connected"),
                    fix: None,
                });
                (true, checks)
            } else {
                let steps = adb_recovery_steps(&devices);
                let fix = if steps.is_empty() {
                    "Connect an Android phone over Wi-Fi (`adb connect`), USB, or launch an Android Emulator.".to_string()
                } else {
                    steps.join(" ")
                };
                checks.push(DoctorCheck {
                    id: "android.devices".to_string(),
                    status: CheckStatus::Warn,
                    detail: if devices.is_empty() {
                        "adb is installed, but no Android devices are connected".to_string()
                    } else {
                        format!(
                            "{} Android device(s) detected, none authorized yet",
                            devices.len()
                        )
                    },
                    fix: Some(fix),
                });
                (false, checks)
            }
        }
        Err(AdbError::NotFound) => {
            checks.push(DoctorCheck {
                id: "android.adb".to_string(),
                status: CheckStatus::Warn,
                detail: "adb not found on PATH".to_string(),
                fix: Some("Install Android Platform Tools.".to_string()),
            });
            (false, checks)
        }
        Err(err) => {
            checks.push(DoctorCheck {
                id: "android.adb".to_string(),
                status: CheckStatus::Fail,
                detail: format!("adb error: {err}"),
                fix: Some("Run `adb start-server` and retry `phone doctor android`.".to_string()),
            });
            (false, checks)
        }
    }
}

fn run_ios_checks(
    explicit_wda: Option<&str>,
    explicit_device: Option<&str>,
) -> Result<(bool, Vec<DoctorCheck>), CliError> {
    let mut checks = Vec::new();
    let mut ios_ready = false;

    match NativeIosDriver::discover() {
        Ok(driver) => {
            let status = driver.doctor_for(explicit_device);
            if status.ok {
                ios_ready = true;
            }
            checks.push(DoctorCheck {
                id: "ios.native".to_string(),
                status: if status.ok {
                    CheckStatus::Ok
                } else {
                    CheckStatus::Warn
                },
                detail: status.detail,
                fix: status.fix,
            });
        }
        Err(err) => {
            checks.push(DoctorCheck {
                id: "ios.native".to_string(),
                status: CheckStatus::Fail,
                detail: err,
                fix: Some(
                    "Rerun `phone doctor ios` or pass --wda-url <url> for WebDriverAgent."
                        .to_string(),
                ),
            });
        }
    }

    let wda_url =
        resolve_wda_url(explicit_wda).map_err(|e| CliError::bad_request("bad_request", e))?;
    if let Ok(adapter) = WdaIosAdapter::new(&wda_url) {
        let status = adapter.doctor();
        if status.ok {
            ios_ready = true;
        }
        checks.push(DoctorCheck {
            id: "ios.wda".to_string(),
            status: if status.ok {
                CheckStatus::Ok
            } else {
                CheckStatus::Warn
            },
            detail: status.detail,
            fix: status.fix,
        });
    }

    Ok((ios_ready, checks))
}

fn run_cloud_checks() -> Result<(bool, Vec<DoctorCheck>), CliError> {
    let api_url = resolve_cloud_api_url()?;
    let Some(api_key) = load_cloud_api_key() else {
        return Ok((
            false,
            vec![DoctorCheck {
                id: "cloud.auth".to_string(),
                status: CheckStatus::Fail,
                detail: "LUSOR_API_KEY is not configured".to_string(),
                fix: Some(format!(
                    "Create an API key at {CLOUD_SIGNUP_URL} and export LUSOR_API_KEY=<key> (or save apiKey in ~/.lusor/config.json)."
                )),
            }],
        ));
    };

    let cfg = CloudConfig { api_url, api_key };
    match fetch_cloud_devices(&cfg) {
        Ok(devices) => {
            let connected = devices.iter().filter(|d| d.state == "connected").count();
            Ok((
                true,
                vec![DoctorCheck {
                    id: "cloud.auth".to_string(),
                    status: CheckStatus::Ok,
                    detail: format!(
                        "authenticated against {} ({} cloud phone(s), {} connected)",
                        cfg.api_url,
                        devices.len(),
                        connected
                    ),
                    fix: None,
                }],
            ))
        }
        Err(err) => Ok((
            false,
            vec![DoctorCheck {
                id: "cloud.auth".to_string(),
                status: CheckStatus::Fail,
                detail: err.message,
                fix: Some(format!("Verify LUSOR_API_KEY at {CLOUD_SIGNUP_URL}")),
            }],
        )),
    }
}
