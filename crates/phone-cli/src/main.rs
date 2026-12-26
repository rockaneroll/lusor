//! Binary entry point for `phone` and `phone-cli`.

use std::process::ExitCode;

fn main() -> ExitCode {
    ExitCode::from(phone_cli::run_os())
}
