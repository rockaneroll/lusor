//! Unified zero-LLM-key CLI and MCP server for controlling real iPhones and Android devices.
//!
//! `phone` / `phone-cli` routes 19 flat verbs (`devices`, `doctor`, `snapshot`, `read`, `tap`,
//! `type`, `swipe`, `scroll`, `press`, `open`, `screenshot`, `browser` / `cdp`, `map`, `walk`,
//! `live`, `record`, `watch`, `skill`, `mcp`) across local Android (`adb`), built-in zero-Xcode
//! iOS 27+ ([`ios_native::InProcessIosNativeDriver`] or `WebDriverAgent` via `--wda-url`), and
//! optional Lusor Cloud Phones (`--cloud`).

pub mod backend;
pub mod browser_bridge;
pub mod cdp;
pub mod cli;
pub mod cloud;
pub mod doctor;
pub mod ios_native;
pub mod live;
pub mod map;
pub mod mcp;
pub mod output;
pub mod record;
pub mod session;
pub mod skill;
pub mod walk;
pub mod watch;

#[cfg(test)]
mod tests;

use serde_json::json;

use crate::cli::{parse_args, usage_for, Command, GlobalOptions, OutputFormat, VERSION};
use crate::output::{emit_error, emit_output, CliError, CommandOutput};

/// Entry point wired to `std::env::args()`.
#[must_use]
pub fn run_os() -> u8 {
    let args: Vec<String> = std::env::args().skip(1).collect();
    run_with_args(&args)
}

/// Parses and executes `phone` / `phone-cli` for an explicit argument slice.
#[must_use]
pub fn run_with_args(args: &[String]) -> u8 {
    let json_hint = has_json_hint(args);
    let parsed = match parse_args(args) {
        Ok(p) => p,
        Err(err) => return emit_error(&err, json_hint),
    };

    if matches!(parsed.command, Command::Mcp) {
        return mcp::run_mcp_stdio(&parsed.global);
    }

    let json_mode = parsed.global.output_format() == OutputFormat::Json;
    match dispatch_command(&parsed.global, &parsed.command) {
        Ok(out) => emit_output(&out, json_mode),
        Err(err) => emit_error(&err, json_mode),
    }
}

fn has_json_hint(args: &[String]) -> bool {
    let mut i = 0usize;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            break;
        }
        if arg == "--json" || arg.eq_ignore_ascii_case("--format=json") {
            return true;
        }
        if arg == "--format"
            && args
                .get(i + 1)
                .is_some_and(|v| v.eq_ignore_ascii_case("json"))
        {
            return true;
        }
        i += 1;
    }
    false
}

/// Executes a parsed [`Command`] with [`GlobalOptions`] and returns its [`CommandOutput`].
///
/// # Errors
///
/// Returns [`CliError`] on validation, driver, auth, or stale-ref failures.
#[allow(clippy::too_many_lines)]
pub fn dispatch_command(
    global: &GlobalOptions,
    command: &Command,
) -> Result<CommandOutput, CliError> {
    match command {
        Command::Help(verb) => {
            let text = usage_for(verb.as_deref());
            Ok(CommandOutput::ok(
                text,
                json!({ "usage": text, "version": VERSION }),
            ))
        }
        Command::Version => Ok(CommandOutput::ok(
            format!("phone-cli {VERSION}"),
            json!({ "name": "phone-cli", "version": VERSION }),
        )),
        Command::Devices => {
            if global.cloud {
                cloud::run_cloud_devices(global)
            } else {
                backend::run_local_devices(global)
            }
        }
        Command::Doctor(target) => doctor::run_doctor(global, *target),
        Command::Snapshot { interactive } => {
            if global.cloud {
                cloud::run_cloud_snapshot(global, *interactive)
            } else {
                backend::run_local_snapshot(global, *interactive)
            }
        }
        Command::Read { interactive } => {
            if global.cloud {
                cloud::run_cloud_read(global, *interactive)
            } else {
                backend::run_local_read(global, *interactive)
            }
        }
        Command::Tap(spec) => {
            if global.cloud {
                cloud::run_cloud_tap(global, spec)
            } else {
                backend::run_local_tap(global, spec)
            }
        }
        Command::Type(spec) => {
            if global.cloud {
                cloud::run_cloud_type(global, spec)
            } else {
                backend::run_local_type(global, spec)
            }
        }
        Command::Swipe(spec) => {
            if global.cloud {
                cloud::run_cloud_swipe(global, spec)
            } else {
                backend::run_local_swipe(global, spec)
            }
        }
        Command::Scroll { direction, amount } => {
            if global.cloud {
                cloud::run_cloud_scroll(global, *direction, *amount)
            } else {
                backend::run_local_scroll(global, *direction, *amount)
            }
        }
        Command::Press { key } => {
            if global.cloud {
                cloud::run_cloud_press(global, key)
            } else {
                backend::run_local_press(global, key)
            }
        }
        Command::Open { target } => {
            if global.cloud {
                cloud::run_cloud_open(global, target)
            } else {
                backend::run_local_open(global, target)
            }
        }
        Command::Screenshot { path, base64 } => {
            if global.cloud {
                cloud::run_cloud_screenshot(global, path.as_deref(), *base64)
            } else {
                backend::run_local_screenshot(global, path.as_deref(), *base64)
            }
        }
        Command::Cdp(action) => {
            if global.cloud {
                cloud::run_cloud_cdp(global, action)
            } else {
                cdp::run_local_cdp(global, action)
            }
        }
        Command::Map(action) => map::run_map(global, action),
        Command::Walk(spec) => walk::run_walk(global, spec),
        Command::Live(spec) => live::run_live(global, spec),
        Command::Record(spec) => record::run_record(global, spec),
        Command::Watch(spec) => watch::run_watch(global, spec),
        Command::Skill(action) => skill::run_skill(action),
        Command::Mcp => Err(CliError::bad_request(
            "bad_request",
            "mcp must be invoked from the CLI entry point",
        )),
    }
}
