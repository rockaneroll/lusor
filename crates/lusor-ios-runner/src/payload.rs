//! Raw HTTP response payload builders for the iOS runner.
//!
//! Produces top-level JSON bodies without a W3C `WebDriver` envelope, matching
//! the runner wire contract (`200 {"message": ...}`, `4xx/5xx {"error": ...}`,
//! or arbitrary top-level JSON objects and raw byte bodies).

#![forbid(unsafe_code)]

use serde::Serialize;

const JSON_CONTENT_TYPE: &str = "application/json";
const SERIALIZATION_ERROR_BODY: &[u8] =
    br#"{"error":"internal_error: response serialization failed"}"#;

/// Serialized HTTP response ready for dispatch by the runner HTTP server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponsePayload {
    /// HTTP status code (`200`, `400`, `403`, `500`, etc.).
    pub status_code: u16,
    /// Value for the `Content-Type` header.
    pub content_type: String,
    /// Raw response body bytes.
    pub body: Vec<u8>,
    /// Optional verbatim `Server-Timing` header value.
    pub server_timing: Option<String>,
}

impl HttpResponsePayload {
    /// Attaches a `Server-Timing` header when `header` is non-empty.
    #[must_use]
    pub fn with_server_timing(mut self, header: impl Into<String>) -> Self {
        let header = header.into();
        if !header.is_empty() {
            self.server_timing = Some(header);
        }
        self
    }
}

#[derive(Serialize)]
struct MessageBody<'a> {
    message: &'a str,
}

#[derive(Serialize)]
struct ErrorBody<'a> {
    error: &'a str,
}

/// Serializes an arbitrary JSON object as a raw response body with `status_code`.
///
/// Falls back to HTTP 500 `{"error":"internal_error: response serialization failed"}`
/// when serialization fails.
#[must_use]
pub fn json_payload<T: Serialize>(value: &T, status_code: u16) -> HttpResponsePayload {
    match serde_json::to_vec(value) {
        Ok(body) => HttpResponsePayload {
            status_code,
            content_type: JSON_CONTENT_TYPE.to_owned(),
            body,
            server_timing: None,
        },
        Err(_) => HttpResponsePayload {
            status_code: 500,
            content_type: JSON_CONTENT_TYPE.to_owned(),
            body: SERIALIZATION_ERROR_BODY.to_vec(),
            server_timing: None,
        },
    }
}

/// Builds a `200 {"message": message}` JSON response payload.
#[must_use]
pub fn ok_message(message: &str) -> HttpResponsePayload {
    json_payload(&MessageBody { message }, 200)
}

/// Builds a `status_code {"error": message}` JSON response payload.
#[must_use]
pub fn error_message(message: &str, status_code: u16) -> HttpResponsePayload {
    json_payload(&ErrorBody { error: message }, status_code)
}

/// Builds a raw byte payload with HTTP 200 and an explicit `Content-Type`.
#[must_use]
pub fn raw_data(body: Vec<u8>, content_type: &str) -> HttpResponsePayload {
    HttpResponsePayload {
        status_code: 200,
        content_type: content_type.to_owned(),
        body,
        server_timing: None,
    }
}

/// Formats `{"message": message}` as a compact JSON string.
#[must_use]
pub fn ok_message_json(message: &str) -> String {
    serde_json::to_string(&MessageBody { message }).unwrap_or_else(|_| {
        r#"{"error":"internal_error: response serialization failed"}"#.to_owned()
    })
}

/// Formats `{"error": message}` as a compact JSON string.
#[must_use]
pub fn error_message_json(message: &str) -> String {
    serde_json::to_string(&ErrorBody { error: message }).unwrap_or_else(|_| {
        r#"{"error":"internal_error: response serialization failed"}"#.to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn ok_and_error_payloads_have_no_w3c_envelope() {
        let ok = ok_message("tapped").with_server_timing("tap;dur=12");
        assert_eq!(ok.status_code, 200);
        assert_eq!(ok.content_type, "application/json");
        assert_eq!(ok.server_timing.as_deref(), Some("tap;dur=12"));
        let parsed: Value = serde_json::from_slice(&ok.body).expect("valid json");
        assert_eq!(parsed, serde_json::json!({"message": "tapped"}));

        let err = error_message("bad \"quote\"", 400);
        assert_eq!(err.status_code, 400);
        let parsed: Value = serde_json::from_slice(&err.body).expect("valid json");
        assert_eq!(parsed, serde_json::json!({"error": "bad \"quote\""}));
    }

    #[test]
    fn raw_data_preserves_bytes_and_content_type() {
        let png = raw_data(vec![0x89, b'P', b'N', b'G'], "image/png");
        assert_eq!(png.status_code, 200);
        assert_eq!(png.content_type, "image/png");
        assert_eq!(png.body, vec![0x89, b'P', b'N', b'G']);
        assert_eq!(png.server_timing, None);
    }

    #[test]
    fn serialization_failure_falls_back_to_500() {
        struct FailingSerialize;
        impl Serialize for FailingSerialize {
            fn serialize<S: serde::Serializer>(&self, _: S) -> Result<S::Ok, S::Error> {
                Err(serde::ser::Error::custom("boom"))
            }
        }

        let payload = json_payload(&FailingSerialize, 200);
        assert_eq!(payload.status_code, 500);
        assert_eq!(payload.body, SERIALIZATION_ERROR_BODY);
    }
}
