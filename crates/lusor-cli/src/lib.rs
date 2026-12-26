#![doc = include_str!("../README.md")]

pub mod browser;
pub mod devices;
pub mod doctor;
pub mod interact;
pub mod skills;

use std::ffi::OsString;
use std::io::Write;
use std::process::Command;

use serde::Serialize;
use serde_json::json;

/// Crate version printed by `lusor --version`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Exit code for successful completion.
pub const EXIT_OK: u8 = 0;
/// Exit code for runtime errors.
pub const EXIT_RUNTIME_ERROR: u8 = 1;
/// Exit code for invalid arguments or refused requests.
pub const EXIT_BAD_REQUEST: u8 = 2;

const USAGE: &str = concat!(
    "lusor ",
    env!("CARGO_PKG_VERSION"),
    ": standalone native CLI for local Android and iPhone control.\n\n",
    "Usage:\n",
    "  lusor --version | -V\n",
    "  lusor devices [--wda-url <url>]\n",
    "  lusor doctor [--wda-url <url>] [--model <provider/model>] [--cloud]\n",
    "  lusor skills list [--lang en|ko] [--group core|apps|kits|all] [--source <dir|url>] [--json]\n",
    "  lusor skills install [--skill <name>...] [--lang en|ko] [--group core|apps|kits|all]\n",
    "                       [--agent claude|cursor|codex|pi|agents] [--scope user|project]\n",
    "                       [--target <dir>] [--source <dir|url>] [--dry-run] [--json]\n",
    "  lusor interact --direct <json> [--wda-url <url>] [--device <serial>] [--id <session>]\n",
    "  lusor interact --id <session> --stop\n",
    "  lusor browser [--device <serial>] [--port <n>]\n\n",
    "Android phones connect over Wi-Fi (adb connect or Wireless Debugging), USB adb, or Android Emulators.\n",
    "iPhones connect through WebDriverAgent over an isolated tunnel (--wda-url), USB iproxy, or iOS Simulators.\n\n",
    "Subcommands print JSON (--version and --help print plain text). Exit codes: 0 ok, 1 runtime error, 2 bad request.\n"
);

/// Structured command failure paired with a standard CLI exit code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliError {
    /// Machine-readable error code prefix.
    pub code: String,
    /// Human-readable error detail.
    pub detail: String,
    /// Process exit code (`1` or `2`).
    pub exit_code: u8,
}

impl CliError {
    /// Creates an exit-2 bad request error (`<code>: <detail>`).
    #[must_use]
    pub fn bad_request(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            detail: detail.into(),
            exit_code: EXIT_BAD_REQUEST,
        }
    }

    /// Creates an exit-1 runtime error (`<code>: <detail>`).
    #[must_use]
    pub fn runtime(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            detail: detail.into(),
            exit_code: EXIT_RUNTIME_ERROR,
        }
    }

    /// Formats the error string as `<code>: <detail>`.
    #[must_use]
    pub fn formatted(&self) -> String {
        format!("{}: {}", self.code, self.detail)
    }
}

/// Writes a serializable value as pretty-printed JSON plus a trailing newline to `writer`.
///
/// # Errors
///
/// Returns an [`std::io::Error`] if JSON encoding, writing, or flushing fails.
pub fn write_json_to<W: Write, T: Serialize>(writer: &mut W, value: &T) -> std::io::Result<()> {
    let encoded = serde_json::to_string_pretty(value).map_err(std::io::Error::other)?;
    writeln!(writer, "{encoded}")?;
    writer.flush()
}

/// Writes plain text to `writer` and flushes it.
///
/// # Errors
///
/// Returns an [`std::io::Error`] if writing or flushing fails.
pub fn write_text_to<W: Write>(writer: &mut W, text: &str) -> std::io::Result<()> {
    writer.write_all(text.as_bytes())?;
    writer.flush()
}

/// Prints a serializable value as pretty-printed JSON to stdout.
///
/// # Errors
///
/// Returns an [`std::io::Error`] if JSON encoding, writing, or flushing stdout fails.
pub fn print_json<T: Serialize>(value: &T) -> std::io::Result<()> {
    let mut stdout = std::io::stdout().lock();
    write_json_to(&mut stdout, value)
}

/// Prints a standard Lusor JSON error envelope (`{ "success": false, "error": "<code>: <detail>" }`).
///
/// # Errors
///
/// Returns an [`std::io::Error`] if writing to stdout fails.
pub fn print_error(err: &CliError) -> std::io::Result<()> {
    print_json(&json!({
        "success": false,
        "error": err.formatted(),
    }))
}

pub(crate) fn print_stdout_text(text: &str) -> u8 {
    let mut stdout = std::io::stdout().lock();
    if let Err(err) = write_text_to(&mut stdout, text) {
        let _ = writeln!(std::io::stderr().lock(), "stdout write failed: {err}");
        return EXIT_RUNTIME_ERROR;
    }
    EXIT_OK
}

pub(crate) fn print_json_exit<T: Serialize>(value: &T, ok_code: u8) -> u8 {
    if let Err(err) = print_json(value) {
        let _ = writeln!(std::io::stderr().lock(), "stdout write failed: {err}");
        return EXIT_RUNTIME_ERROR;
    }
    ok_code
}

pub(crate) fn print_error_exit(err: &CliError) -> u8 {
    if let Err(io_err) = print_error(err) {
        let _ = writeln!(std::io::stderr().lock(), "stdout write failed: {io_err}");
        return EXIT_RUNTIME_ERROR;
    }
    err.exit_code
}

/// Reads a single option value from `--flag=val` or `--flag val`, refusing missing or flag-like values.
pub(crate) fn take_flag_value<'a>(
    args: &'a [String],
    idx: &mut usize,
    flag: &str,
) -> Result<&'a str, CliError> {
    let cur = args[*idx].as_str();
    if let Some(rest) = cur.strip_prefix(flag).and_then(|s| s.strip_prefix('=')) {
        if rest.trim().is_empty() {
            return Err(CliError::bad_request(
                "bad_request",
                format!("{flag} needs a value"),
            ));
        }
        *idx += 1;
        return Ok(rest);
    }
    let Some(next) = args.get(*idx + 1) else {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} needs a value"),
        ));
    };
    if next.trim().is_empty() || next.starts_with('-') {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} needs a value"),
        ));
    }
    *idx += 2;
    Ok(next.as_str())
}

/// Reads a single non-repeatable option into `slot`.
pub(crate) fn take_unique_flag(
    args: &[String],
    idx: &mut usize,
    flag: &str,
    slot: &mut Option<String>,
) -> Result<(), CliError> {
    if slot.is_some() {
        return Err(CliError::bad_request(
            "bad_request",
            format!("{flag} is given more than once"),
        ));
    }
    let val = take_flag_value(args, idx, flag)?;
    *slot = Some(val.to_string());
    Ok(())
}

/// Delegates arguments to a JS CLI binary when `LUSOR_JS_FALLBACK_BIN` is configured.
pub(crate) fn try_js_fallback(full_args: &[String]) -> Option<u8> {
    let bin = std::env::var("LUSOR_JS_FALLBACK_BIN").ok()?;
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return None;
    }
    let status = Command::new(trimmed).args(full_args).status();
    match status {
        Ok(exit) => Some(u8::try_from(exit.code().unwrap_or(1).clamp(0, 255)).unwrap_or(1)),
        Err(err) => Some(print_error_exit(&CliError::runtime(
            "js_fallback_failed",
            format!("could not run LUSOR_JS_FALLBACK_BIN '{trimmed}': {err}"),
        ))),
    }
}

/// Executes the `lusor` CLI from raw OS arguments (excluding argv[0]), returning exit code `2`
/// instead of panicking if any argument is not valid UTF-8.
#[must_use]
pub fn run_os<I, S>(args: I) -> u8
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let mut utf8_args = Vec::new();
    for raw in args {
        match raw.into().into_string() {
            Ok(s) => utf8_args.push(s),
            Err(_) => {
                return print_error_exit(&CliError::bad_request(
                    "bad_request",
                    "command-line arguments must be valid UTF-8",
                ));
            }
        }
    }
    run(&utf8_args)
}

/// Executes the `lusor` CLI with command-line arguments (excluding argv[0]) and returns an exit code.
#[must_use]
pub fn run(args: &[String]) -> u8 {
    let Some(first) = args.first().map(String::as_str) else {
        return print_stdout_text(USAGE);
    };

    match first {
        "--version" | "-V" | "-v" => print_stdout_text(&format!("{VERSION}\n")),
        "--help" | "-h" => print_stdout_text(USAGE),
        "devices" => devices::run_command(&args[1..]),
        "doctor" => doctor::run_command(&args[1..]),
        "skills" => skills::run_command(&args[1..]),
        "interact" => interact::run_command(&args[1..], args),
        "browser" => browser::run_command(&args[1..]),
        "run" | "scrape" | "crawl" | "map" | "search" | "init" | "rex" => {
            if let Some(code) = try_js_fallback(args) {
                return code;
            }
            print_error_exit(&CliError::bad_request(
                "unsupported_command",
                format!(
                    "command \"{first}\" requires the JS runtime; run via `npx lusor-ai` or set LUSOR_JS_FALLBACK_BIN"
                ),
            ))
        }
        other => print_error_exit(&CliError::bad_request(
            "bad_request",
            format!("unknown command \"{other}\"; run lusor --help"),
        )),
    }
}

pub(crate) fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    let unbracketed = lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&lower);
    unbracketed == "localhost"
        || unbracketed == "127.0.0.1"
        || unbracketed == "::1"
        || unbracketed.starts_with("127.")
}

pub(crate) fn find_executable_on_path(binary: &str) -> Option<std::path::PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(unix)]
fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
}

#[cfg(not(unix))]
fn is_executable_file(path: &std::path::Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FailingWriter;

    impl Write for FailingWriter {
        fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "broken pipe",
            ))
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn version_is_0_2_10() {
        assert_eq!(VERSION, "0.2.10");
        assert_eq!(run(&["--version".to_string()]), EXIT_OK);
        assert_eq!(run(&["-V".to_string()]), EXIT_OK);
    }

    #[test]
    fn unknown_command_exits_2() {
        assert_eq!(run(&["nonexistent".to_string()]), EXIT_BAD_REQUEST);
    }

    #[test]
    fn propagates_stdout_write_errors() {
        let mut writer = FailingWriter;
        let json_err = write_json_to(&mut writer, &json!({"ok": true})).expect_err("must fail");
        assert_eq!(json_err.kind(), std::io::ErrorKind::BrokenPipe);

        let text_err = write_text_to(&mut writer, "hello\n").expect_err("must fail");
        assert_eq!(text_err.kind(), std::io::ErrorKind::BrokenPipe);
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_os_argv_exits_2_without_panicking() {
        use std::os::unix::ffi::OsStringExt;
        let bad = OsString::from_vec(vec![b'd', b'e', 0xff, 0xfe]);
        assert_eq!(run_os([bad]), EXIT_BAD_REQUEST);
    }

    #[test]
    fn shared_flag_reader_rejects_missing_and_flag_like_values() {
        let args = vec!["--target".to_string(), "--dry-run".to_string()];
        let mut idx = 0;
        let err = take_flag_value(&args, &mut idx, "--target").expect_err("must reject flag value");
        assert_eq!(err.exit_code, EXIT_BAD_REQUEST);
    }
}
