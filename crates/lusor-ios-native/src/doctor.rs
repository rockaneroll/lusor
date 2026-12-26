//! Environment and device readiness diagnostics without Xcode or WebDriverAgent.

use std::time::Duration;

use idevice::pairing_file::PairingFile;
use serde::Serialize;

use crate::pairing::{DefaultPairingStore, PairingStore, quiet};
use crate::{
    DeviceConnection, WEBINSPECTOR_RSD_SERVICES, bounded, ddi, ios_major, list_raw_devices,
    read_probe, same_udid, trusted_read_device, tunnel, usbmuxd,
};

const DOCTOR_TUNNEL_TIMEOUT: Duration = Duration::from_secs(15);

/// Per-device readiness report produced by [`doctor`].
#[derive(Debug, Clone, Serialize)]
pub struct DoctorDevice {
    /// Device UDID reported by `usbmuxd`.
    pub udid: String,
    /// Ephemeral `usbmuxd` device ID.
    pub device_id: u32,
    /// Transport reported by `usbmuxd` (`usb`, `network`, or `unknown`).
    pub connection: DeviceConnection,
    /// `ProductVersion` from lockdown (for example `27.2`), if readable.
    pub ios_version: Option<String>,
    /// `ProductType` from lockdown (for example `iPhone16,2`), if readable.
    pub model: Option<String>,
    /// Whether the iOS major version is 27 or later.
    pub ios_supported: Option<bool>,
    /// Whether this computer holds a pairing record accepted by the device.
    pub paired: bool,
    /// Device display name from lockdown when paired.
    pub device_name: Option<String>,
    /// `DeveloperModeStatus` reported by lockdown when paired.
    pub developer_mode: Option<bool>,
    /// Whether CoreDevice HID, display, and screenshot services are already
    /// advertised over RSD (Developer Disk Image mounted). `None` when not
    /// checked (for example before pairing or while Developer Mode is off).
    pub ddi_ready: Option<bool>,
    /// Whether an Apple WebInspector RSD service is advertised for Safari /
    /// WKWebView CDP inspection.
    pub webinspector_ready: Option<bool>,
    /// Actionable findings explaining what must be fixed before connecting.
    pub issues: Vec<String>,
}

/// Overall host and device readiness report produced by [`doctor`].
#[derive(Debug, Clone, Serialize)]
pub struct DoctorReport {
    /// Whether `usbmuxd` (or `USBMUXD_SOCKET_ADDRESS`) accepted a connection.
    pub usbmuxd_reachable: bool,
    /// Error message when `usbmuxd` could not be reached.
    pub usbmuxd_error: Option<String>,
    /// Inspected devices (all discovered USB and Wi-Fi `usbmuxd` devices, or
    /// the single device matching `udid`).
    pub devices: Vec<DoctorDevice>,
    /// `true` when `usbmuxd` is reachable and at least one inspected device is
    /// iOS 27+, paired, and has Developer Mode enabled (or not explicitly off).
    pub ready: bool,
    /// Short human-readable summary of host readiness.
    pub summary: String,
}

/// Inspect local `usbmuxd` reachability, discovered USB and Wi-Fi iOS devices,
/// pairing status, Developer Mode, and Developer Disk Image / WebInspector RSD
/// service availability without requiring Xcode or WebDriverAgent.
///
/// Never triggers a Trust prompt and never installs a DDI image. Pass
/// `udid = Some(...)` to scope inspection to one device.
pub async fn doctor(udid: Option<&str>) -> DoctorReport {
    if let Err(err) = usbmuxd().await {
        return DoctorReport {
            usbmuxd_reachable: false,
            usbmuxd_error: Some(err.to_string()),
            devices: Vec::new(),
            ready: false,
            summary: format!("usbmuxd is not reachable: {err}"),
        };
    }

    let raw = match list_raw_devices().await {
        Ok(devs) => devs,
        Err(err) => {
            return DoctorReport {
                usbmuxd_reachable: false,
                usbmuxd_error: Some(err.to_string()),
                devices: Vec::new(),
                ready: false,
                summary: format!("failed to list devices from usbmuxd: {err}"),
            };
        }
    };

    let filtered: Vec<_> = match udid {
        Some(want) => raw
            .into_iter()
            .filter(|d| same_udid(&d.udid, want))
            .collect(),
        None => raw,
    };

    let store = DefaultPairingStore::from_env();
    let mut devices = Vec::with_capacity(filtered.len());

    for dev in &filtered {
        let connection = DeviceConnection::from(&dev.connection_type);
        let mut issues = Vec::new();

        let (ios_version, model, ios_supported) = match bounded(
            "doctor probe",
            DOCTOR_TUNNEL_TIMEOUT,
            read_probe(dev),
        )
        .await
        {
            Ok(p) => {
                let supported = ios_major(&p.ios_version) >= 27;
                if !supported {
                    issues.push(format!(
                            "iOS {} detected; iOS 27 or later is required for zero-Xcode native control",
                            p.ios_version
                        ));
                }
                (Some(p.ios_version), Some(p.model), Some(supported))
            }
            Err(err) => {
                issues.push(format!("lockdown probe failed: {err}"));
                (None, None, None)
            }
        };

        let mut paired = false;
        let mut device_name = None;
        let mut developer_mode = None;
        let mut ddi_ready = None;
        let mut webinspector_ready = None;

        match trusted_read_device(dev, &store).await {
            Ok(Some(tr)) => {
                paired = true;
                if !tr.name.is_empty() {
                    device_name = Some(tr.name);
                }
                developer_mode = tr.developer_mode;
                if developer_mode == Some(false) {
                    issues.push(
                        "Developer Mode is off; enable Settings > Privacy & Security > Developer Mode"
                            .to_string(),
                    );
                }
            }
            Ok(None) => {
                issues.push(
                    "device is not paired with this computer; unlock the iPhone and tap Trust on connect"
                        .to_string(),
                );
            }
            Err(err) => {
                issues.push(format!("lockdown trust check failed: {err}"));
            }
        }

        if paired
            && ios_supported != Some(false)
            && developer_mode != Some(false)
            && let Ok(Some(bytes)) = store.get(&dev.udid).await
            && let Ok(pf) = PairingFile::from_bytes(&bytes)
        {
            match bounded(
                "doctor tunnel",
                DOCTOR_TUNNEL_TIMEOUT,
                quiet(tunnel(dev, &pf)),
            )
            .await
            {
                Ok((_tcp, hs)) => {
                    let missing = ddi::missing_services(&hs);
                    let has_ddi = missing.is_empty();
                    ddi_ready = Some(has_ddi);
                    if !has_ddi {
                        issues.push(
                            "Developer Disk Image services are not mounted yet (will auto-install on first connect)"
                                .to_string(),
                        );
                    }
                    let has_wi = WEBINSPECTOR_RSD_SERVICES
                        .iter()
                        .any(|svc| hs.services.contains_key(*svc));
                    webinspector_ready = Some(has_wi);
                }
                Err(err) => {
                    ddi_ready = Some(false);
                    issues.push(format!("CoreDevice tunnel check failed: {err}"));
                }
            }
        }

        devices.push(DoctorDevice {
            udid: dev.udid.clone(),
            device_id: dev.device_id,
            connection,
            ios_version,
            model,
            ios_supported,
            paired,
            device_name,
            developer_mode,
            ddi_ready,
            webinspector_ready,
            issues,
        });
    }

    let ready = devices
        .iter()
        .any(|d| d.ios_supported == Some(true) && d.paired && d.developer_mode != Some(false));

    let summary = if devices.is_empty() {
        match udid {
            Some(u) => format!("usbmuxd reachable; no iOS device matching UDID {u} found"),
            None => {
                "usbmuxd reachable; no USB or Wi-Fi iOS devices found (for Tailscale/RemotePairing tunnels, pass ConnectOptions::network)"
                    .to_string()
            }
        }
    } else if ready {
        format!(
            "ready: {} device(s) discovered via usbmuxd (zero Xcode/WDA required)",
            devices.len()
        )
    } else {
        format!(
            "usbmuxd reachable with {} device(s), but setup action is needed",
            devices.len()
        )
    };

    DoctorReport {
        usbmuxd_reachable: true,
        usbmuxd_error: None,
        devices,
        ready,
        summary,
    }
}
