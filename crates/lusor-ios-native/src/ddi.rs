//! Cryptex1 Developer Disk Image (DDI) provisioning for iOS 27+: checks
//! `cryptexd`'s installed list and the RSD services required for HID, display
//! streaming, and screenshots. When absent, fetches Cryptex1 assets,
//! personalizes them with Apple's TSS, and installs them through `cryptexd`.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use idevice::http::HttpRequest;
use idevice::services::mobile_image_mounter::ImageMounter;
use idevice::services::rsd::RsdHandshake;
use idevice::tcp::handle::AdapterHandle;
use idevice::{ReadWrite, RsdService};

use crate::cryptexd::{Cryptex1Assets, CryptexInstallRequest, CryptexdClient, payload_path};
use crate::tss::{TSSRequest, select_cryptex_build_identity};
use crate::{Conn, Error, Result};

const DDI_CRYPTEX_ID: &str = "com.apple.MobileAsset.DDI";
const CLASSIC_DDI_MOUNT: &str = "/System/Developer";
const MOUNTER_LIMIT: Duration = Duration::from_secs(15);
const NEEDED: [&str; 3] = [
    "com.apple.coredevice.hid.universalhidservice",
    "com.apple.coredevice.displayservice",
    "com.apple.coredevice.screencaptureservice",
];

/// Where the Cryptex1 DDI and its personalisation come from.
#[derive(Debug, Clone)]
pub struct DdiSources {
    /// Directory with the Cryptex1 `BuildManifest.plist` and payload files.
    pub base_url: String,
    /// Apple's TSS controller.
    pub tss_url: String,
}

impl Default for DdiSources {
    /// Default DDI mirror pinned to a verified commit (the phone verifies the
    /// image against Apple's signed ticket) and Apple's TSS controller over
    /// HTTP (the ticket is Apple-signed; `gs.apple.com`'s TLS root is not in
    /// public web roots).
    fn default() -> Self {
        Self {
            base_url: "https://raw.githubusercontent.com/doronz88/DeveloperDiskImage/e2aaeac89ca8fa56c2fa1f144d182994e07a525b/PersonalizedImages/Xcode_iOS_DDI_Cryptex".into(),
            tss_url: "http://gs.apple.com/TSS/controller?action=2".into(),
        }
    }
}

pub(crate) fn missing_services(hs: &RsdHandshake) -> Vec<&'static str> {
    NEEDED
        .iter()
        .copied()
        .filter(|s| !hs.services.contains_key(*s))
        .collect()
}

fn e(ctx: &str) -> impl FnOnce(idevice::IdeviceError) -> Error + '_ {
    move |x| Error::new("ddi_failed", format!("{ctx}: {x:?}"))
}

/// The `CopyDevices` entry of a classic (pre-cryptex) DDI mounted where the
/// Cryptex1 DDI mounts; cryptexd then fails with `mkdir /System/Developer:
/// File exists`.
fn classic_ddi(entries: &[plist::Value]) -> Option<&plist::Dictionary> {
    entries.iter().filter_map(|v| v.as_dictionary()).find(|d| {
        let s = |k: &str| d.get(k).and_then(|v| v.as_string());
        s("MountPath") == Some(CLASSIC_DDI_MOUNT)
            && d.get("IsMounted").and_then(|v| v.as_boolean()) != Some(false)
            && matches!(
                s("DiskImageType"),
                None | Some("Personalized" | "Developer")
            )
    })
}

async fn unmount_classic_ddi(tcp: &mut AdapterHandle, hs: &mut RsdHandshake) -> Result<bool> {
    if !hs
        .services
        .contains_key(ImageMounter::rsd_service_name().as_ref())
    {
        return Ok(false);
    }
    let mut mounter = ImageMounter::connect_rsd(tcp, hs)
        .await
        .map_err(e("image mounter connect"))?;
    let entries = mounter
        .copy_devices()
        .await
        .map_err(e("image mounter copy-devices"))?;
    let Some(d) = classic_ddi(&entries) else {
        return Ok(false);
    };
    let s = |k: &str| d.get(k).and_then(|v| v.as_string()).unwrap_or("-");
    log::info!(
        "DDI: classic image mounted at {CLASSIC_DDI_MOUNT} (DiskImageType {}, PersonalizedImageType {}); unmounting",
        s("DiskImageType"),
        s("PersonalizedImageType")
    );
    mounter
        .unmount_image(CLASSIC_DDI_MOUNT)
        .await
        .map_err(e("image mounter unmount"))?;
    Ok(true)
}

async fn unmount_classic_ddi_if_mounted(tcp: &mut AdapterHandle, hs: &mut RsdHandshake) {
    match tokio::time::timeout(MOUNTER_LIMIT, unmount_classic_ddi(tcp, hs)).await {
        Ok(Ok(true)) => log::info!("DDI: unmounted classic image at {CLASSIC_DDI_MOUNT}"),
        Ok(Ok(false)) => {}
        Ok(Err(x)) => log::warn!("DDI: classic image check: {x}"),
        Err(_) => log::warn!(
            "DDI: classic image check timed out after {} s",
            MOUNTER_LIMIT.as_secs()
        ),
    }
}

async fn cryptexd(
    tcp: &mut AdapterHandle,
    hs: &mut RsdHandshake,
) -> Result<CryptexdClient<Box<dyn ReadWrite>>> {
    CryptexdClient::connect_rsd(tcp, hs)
        .await
        .map_err(e("cryptexd connect"))
}

async fn fetch(url: &str) -> Result<Vec<u8>> {
    let r = HttpRequest::get(url).send().await.map_err(e(url))?;
    if r.status != 200 {
        return Err(Error::new(
            "ddi_failed",
            format!("fetch {url}: HTTP {}", r.status),
        ));
    }
    Ok(r.body)
}

#[derive(Clone)]
struct CachedCryptexAssets {
    image: Vec<u8>,
    trustcache: Vec<u8>,
    info: Vec<u8>,
    volumehash: Vec<u8>,
    build_identity: plist::Dictionary,
}

impl CachedCryptexAssets {
    fn into_assets(self) -> Cryptex1Assets {
        Cryptex1Assets::from_parts(
            self.image,
            self.trustcache,
            self.info,
            self.volumehash,
            self.build_identity,
        )
    }
}

static CRYPTEX_ASSETS_CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, CachedCryptexAssets>>> =
    OnceLock::new();

async fn load_cryptex_assets(base: &str) -> Result<Cryptex1Assets> {
    let cache = CRYPTEX_ASSETS_CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()));
    let hit = { cache.lock().await.get(base).cloned() };
    if let Some(cached) = hit {
        log::info!(
            "DDI: using cached Cryptex1 assets ({} B image)",
            cached.image.len()
        );
        return Ok(cached.into_assets());
    }
    let t0 = Instant::now();
    let bm: plist::Dictionary =
        plist::from_bytes(&fetch(&format!("{base}/BuildManifest.plist")).await?)
            .map_err(|x| Error::new("ddi_failed", format!("BuildManifest: {x}")))?;
    let bi = select_cryptex_build_identity(&bm)
        .map_err(e("cryptex identity"))?
        .clone();
    let mut parts = Vec::with_capacity(4);
    for key in [
        "Cryptex1,GenericDmg",
        "Cryptex1,GenericTrustCache",
        "Cryptex1,CryptexInfoPlist",
        "Cryptex1,GenericVolume",
    ] {
        let path = payload_path(&bi, key).map_err(e(key))?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| Error::new("ddi_failed", "bad payload path"))?
            .to_string();
        parts.push(fetch(&format!("{base}/{name}")).await?);
    }
    let mut it = parts.into_iter();
    let mut next = || it.next().unwrap_or_default();
    let cached = CachedCryptexAssets {
        image: next(),
        trustcache: next(),
        info: next(),
        volumehash: next(),
        build_identity: bi,
    };
    log::info!(
        "DDI: fetched Cryptex1 assets ({} B image) in {} ms",
        cached.image.len(),
        t0.elapsed().as_millis()
    );
    let assets = cached.clone().into_assets();
    cache.lock().await.insert(base.to_string(), cached);
    Ok(assets)
}

async fn install(
    tcp: &mut AdapterHandle,
    hs: &mut RsdHandshake,
    src: Option<&DdiSources>,
    unmount_classic: bool,
) -> Result<String> {
    let Some(src) = src else {
        return Err(Error::new(
            "assets_unavailable",
            "this iPhone needs the developer disk image installed, and no TSS/DDI sources are configured",
        ));
    };
    let t0 = Instant::now();
    let base = src.base_url.trim_end_matches('/');
    let assets = load_cryptex_assets(base).await?;

    let chip = cryptexd(tcp, hs)
        .await?
        .read_personalization_identifiers()
        .await
        .map_err(e("read-personalization-id"))?;
    let domain = assets.nonce_domain().map_err(e("nonce domain"))?;
    let nonce = cryptexd(tcp, hs)
        .await?
        .cryptex_nonce(domain)
        .await
        .map_err(e("get-nonce"))?;
    let mut req = TSSRequest::new();
    req.add_cryptex1_tags(&assets.build_identity, &chip, &nonce)
        .map_err(e("cryptex1 tags"))?;
    let t1 = Instant::now();
    let body = HttpRequest::post(&src.tss_url)
        .header("Cache-Control", "no-cache")
        .header("Content-type", "text/xml; charset=\"utf-8\"")
        .header("User-Agent", "InetURL/1.0")
        .body(req.to_xml())
        .send()
        .await
        .map_err(e("TSS"))?;
    if body.status != 200 {
        return Err(Error::new(
            "ddi_failed",
            format!("TSS: HTTP {}", body.status),
        ));
    }
    let res = TSSRequest::parse_response(&body.text())
        .map_err(e("TSS"))?
        .into_dictionary()
        .ok_or_else(|| Error::new("ddi_failed", "TSS response not a dictionary"))?;
    let im4m = res
        .get("Cryptex1,Ticket")
        .or_else(|| res.get("ApImg4Ticket"))
        .and_then(|v| v.as_data())
        .ok_or_else(|| Error::new("ddi_failed", "TSS response has no Cryptex1,Ticket"))?
        .to_vec();
    log::info!(
        "DDI: {} B Cryptex1 ticket from Apple in {} ms",
        im4m.len(),
        t1.elapsed().as_millis()
    );
    let props = assets
        .cryptex1_properties()
        .map_err(e("cryptex1 properties"))?;
    if unmount_classic {
        unmount_classic_ddi_if_mounted(tcp, hs).await;
    }
    let t2 = Instant::now();
    log::info!(
        "DDI: starting cryptexd install ({} B image)",
        assets.image.len()
    );
    let res = async {
        cryptexd(tcp, hs)
            .await?
            .install(CryptexInstallRequest::new(
                assets.image,
                assets.trustcache,
                im4m,
                assets.info,
                assets.volumehash,
                props,
            ))
            .await
            .map_err(e("cryptexd install"))
    }
    .await;
    if let Err(err) = res {
        log::warn!(
            "DDI: cryptexd install failed after {} ms: {err}",
            t2.elapsed().as_millis()
        );
        return Err(err);
    }
    log::info!(
        "DDI: cryptexd install OK in {} ms",
        t2.elapsed().as_millis()
    );
    Ok(format!(
        "installed via cryptexd in {} ms",
        t0.elapsed().as_millis()
    ))
}

/// `Ok((detail, true))` after an install: the tunnel is no longer usable and
/// the caller rebuilds it and calls this again with `install = false`.
pub(crate) async fn ensure(
    conn: &mut Conn,
    src: Option<&DdiSources>,
    install_if_missing: bool,
) -> Result<(String, bool)> {
    let (tcp, hs) = conn;
    let before: Vec<String> = cryptexd(tcp, hs)
        .await?
        .copy_installed()
        .await
        .map_err(e("copy-installed"))?
        .into_iter()
        .map(|c| format!("{} {}", c.identifier, c.version))
        .collect();
    let has = before.iter().any(|c| c.starts_with(DDI_CRYPTEX_ID));
    if has && missing_services(hs).is_empty() {
        return Ok((
            format!(
                "already installed: {before:?}; RSD has {} services incl. HID/display/screencapture",
                hs.services.len()
            ),
            false,
        ));
    }
    if !install_if_missing {
        return Err(Error::new(
            "ddi_failed",
            format!("cryptexes {before:?}; RSD lacks {:?}", missing_services(hs)),
        ));
    }
    log::info!(
        "DDI: cryptexes {before:?}; missing services {:?}; installing",
        missing_services(hs)
    );
    Ok((install(tcp, hs, src, !has).await?, true))
}
