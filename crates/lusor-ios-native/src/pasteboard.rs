//! Read and replace the general pasteboard through CoreDevice's pasteboard
//! service without bringing any app to the front.

use std::time::Duration;

use idevice::IdeviceError;
use idevice::services::core_device::{
    DataInclusionPolicy, GENERAL_PASTEBOARD, PasteboardPayload, PasteboardServiceClient,
    PasteboardSnapshot,
};
use idevice::services::rsd::RsdHandshake;
use idevice::tcp::handle::AdapterHandle;

use crate::pairing::quiet;
use crate::{Error, ReadWrite, Result, tx};

/// The code of a phone whose developer services have no pasteboard service.
pub const NO_PASTEBOARD_SERVICE: &str = "no_pasteboard_service";

const TEXT_MAX: i64 = 1 << 20;

/// One whole exchange, connect included: the phone's pasteboard service stops
/// answering while the source app withholds a promised representation (a
/// Notes copy's text).
const PASTEBOARD_LIMIT: Duration = Duration::from_secs(4);

/// The representations read as the clip's text, in order.
const TEXT_UTIS: [&str; 4] = [
    "public.utf8-plain-text",
    "public.plain-text",
    "public.text",
    "public.url",
];

type Client = PasteboardServiceClient<Box<dyn ReadWrite>>;

async fn connect(tcp: &mut AdapterHandle, hs: &mut RsdHandshake) -> Result<Client> {
    hs.connect(tcp).await.map_err(|e| match e {
        IdeviceError::ServiceNotFound => Error::new(
            NO_PASTEBOARD_SERVICE,
            "this iPhone's developer services have no pasteboard service",
        ),
        e => tx("pasteboard connect")(e),
    })
}

/// Tracing is off for the whole read, as for a pairing record: idevice
/// previews wire messages at debug level, and a clip can hold a secret.
///
/// The snapshot carries no bytes, and only the one text representation is
/// resolved: resolving every representation inline waits on the source app
/// for its rich-text ones (a Notes copy), past the verb's timeout.
pub(crate) async fn read_text(tcp: &mut AdapterHandle, hs: &mut RsdHandshake) -> Result<String> {
    let read = async {
        let mut client = connect(tcp, hs).await?;
        let snapshot = client
            .get_with_policy(GENERAL_PASTEBOARD, DataInclusionPolicy::AllPromised)
            .await
            .map_err(tx("pasteboard pull"))?;
        let Some(uti) = text_uti(&snapshot)? else {
            return Ok(String::new());
        };
        let bytes = client
            .resolve(GENERAL_PASTEBOARD, 0, uti)
            .await
            .map_err(tx("pasteboard resolve"))?;
        clip_text(uti, bytes)
    };
    quiet(within(read, unread)).await
}

pub(crate) async fn write_text(
    tcp: &mut AdapterHandle,
    hs: &mut RsdHandshake,
    text: &str,
) -> Result<()> {
    let write = async {
        connect(tcp, hs)
            .await?
            .set_text(text, GENERAL_PASTEBOARD)
            .await
            .map_err(tx("pasteboard set"))
    };
    quiet(within(write, unconfirmed)).await
}

async fn within<T>(f: impl Future<Output = Result<T>>, late: fn() -> Error) -> Result<T> {
    tokio::time::timeout(PASTEBOARD_LIMIT, f)
        .await
        .unwrap_or_else(|_| Err(late()))
}

fn unread() -> Error {
    Error::new(
        "pasteboard_unreadable",
        format!(
            "the app that copied this clip didn't provide its text within {} s",
            PASTEBOARD_LIMIT.as_secs()
        ),
    )
}

fn unconfirmed() -> Error {
    Error::new(
        "pasteboard_unconfirmed",
        format!(
            "the phone didn't confirm the new clip within {} s; it may still land",
            PASTEBOARD_LIMIT.as_secs()
        ),
    )
}

fn text_uti(snapshot: &PasteboardSnapshot) -> Result<Option<&'static str>> {
    let Some(item) = snapshot.items.first() else {
        return Ok(None);
    };
    let Some(uti) = TEXT_UTIS
        .into_iter()
        .find(|uti| item.types.iter().any(|t| t == uti))
    else {
        return Ok(None);
    };
    match item.data.iter().find(|e| e.uti == uti).map(|e| &e.payload) {
        Some(PasteboardPayload::Promised { size: Some(size) }) if *size > TEXT_MAX => {
            Err(too_large(*size as usize))
        }
        _ => Ok(Some(uti)),
    }
}

fn clip_text(uti: &str, bytes: Option<Vec<u8>>) -> Result<String> {
    let Some(bytes) = bytes else {
        return Err(Error::new(
            "pasteboard_unreadable",
            format!("the phone could not resolve {uti}"),
        ));
    };
    if bytes.len() > TEXT_MAX as usize {
        return Err(too_large(bytes.len()));
    }
    String::from_utf8(bytes)
        .map_err(|_| Error::new("pasteboard_unreadable", format!("{uti} is not UTF-8")))
}

fn too_large(size: usize) -> Error {
    Error::new(
        "pasteboard_too_large",
        format!("the clip is {size} bytes; at most {TEXT_MAX} are read"),
    )
}
