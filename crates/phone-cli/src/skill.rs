//! `phone skill [show|install]` command.
//!
//! Reads `PHONE_CLI_SKILLS_DIR` or an adjacent `skills/phone/SKILL.md` file when shipped
//! alongside the CLI or package, falling back to the full embedded skill docs compiled into
//! the binary. Installing always writes `SKILL.md` and all companion docs
//! (`onboarding.md`, `install.md`, `setup-prompt.md`).

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;

use crate::cli::{SkillAction, SkillAgent, SkillScope};
use crate::output::{CliError, CommandOutput};

/// Environment variable pointing at a `skills/phone` directory containing `SKILL.md`.
pub const SKILLS_DIR_ENV: &str = "PHONE_CLI_SKILLS_DIR";

/// Companion markdown files installed alongside `SKILL.md`.
pub const SIBLING_SKILL_DOCS: &[&str] = &["onboarding.md", "install.md", "setup-prompt.md"];

/// Full embedded `SKILL.md` compiled into the binary from `skills/phone/SKILL.md`.
pub const BUILTIN_SKILL_MD: &str =
    include_str!(concat!(env!("OUT_DIR"), "/bundled_skills/SKILL.md"));

/// Full embedded companion markdown docs compiled into the binary from `skills/phone/`.
pub const BUILTIN_SIBLING_DOCS: &[(&str, &str)] = &[
    (
        "onboarding.md",
        include_str!(concat!(env!("OUT_DIR"), "/bundled_skills/onboarding.md")),
    ),
    (
        "install.md",
        include_str!(concat!(env!("OUT_DIR"), "/bundled_skills/install.md")),
    ),
    (
        "setup-prompt.md",
        include_str!(concat!(env!("OUT_DIR"), "/bundled_skills/setup-prompt.md")),
    ),
];

/// Loaded skill markdown plus its source directory if read from disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedSkill {
    /// Contents of `SKILL.md`.
    pub content: String,
    /// Source kind (`"file"` or `"builtin"`).
    pub source: &'static str,
    /// Directory holding `SKILL.md` when loaded from disk.
    pub source_dir: Option<PathBuf>,
}

/// Loads `skills/phone/SKILL.md` from `PHONE_CLI_SKILLS_DIR` or adjacent locations if available,
/// else returns [`BUILTIN_SKILL_MD`].
#[must_use]
pub fn load_skill_markdown() -> LoadedSkill {
    let env_dir = std::env::var(SKILLS_DIR_ENV)
        .ok()
        .map(|raw| raw.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("skills").join("phone").join("SKILL.md"));
            if let Some(parent) = dir.parent() {
                candidates.push(parent.join("skills").join("phone").join("SKILL.md"));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("skills").join("phone").join("SKILL.md"));
    }

    load_skill_markdown_from(env_dir.as_deref(), &candidates)
}

pub(crate) fn load_skill_markdown_from(
    env_dir: Option<&Path>,
    candidates: &[PathBuf],
) -> LoadedSkill {
    if let Some(dir) = env_dir {
        let candidate = dir.join("SKILL.md");
        if let Ok(content) = fs::read_to_string(&candidate) {
            if !content.trim().is_empty() {
                return LoadedSkill {
                    content,
                    source: "file",
                    source_dir: Some(dir.to_path_buf()),
                };
            }
        }
    }

    for candidate in candidates {
        if let Ok(content) = fs::read_to_string(candidate) {
            if !content.trim().is_empty() {
                return LoadedSkill {
                    content,
                    source: "file",
                    source_dir: candidate.parent().map(Path::to_path_buf),
                };
            }
        }
    }
    LoadedSkill {
        content: BUILTIN_SKILL_MD.to_string(),
        source: "builtin",
        source_dir: None,
    }
}

/// Resolves the target `SKILL.md` destination path for `phone skill install`.
///
/// # Errors
///
/// Returns [`CliError`] if the user's home directory cannot be determined when needed.
pub fn resolve_install_path(
    agent: Option<SkillAgent>,
    scope: SkillScope,
    target: Option<&str>,
) -> Result<PathBuf, CliError> {
    if let Some(raw_target) = target {
        let base = PathBuf::from(raw_target);
        if base.file_name().is_some_and(|n| n == "phone") {
            return Ok(base.join("SKILL.md"));
        }
        return Ok(base.join("phone").join("SKILL.md"));
    }

    let root = match scope {
        SkillScope::User => std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .ok_or_else(|| {
                CliError::runtime("io_error", "HOME directory is not set; pass --target <dir>")
            })?,
        SkillScope::Project => std::env::current_dir().map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to read current directory: {err}"),
            )
        })?,
    };

    let rel: &Path = match (agent, scope) {
        (Some(SkillAgent::Claude), _) => Path::new(".claude/skills/phone/SKILL.md"),
        (Some(SkillAgent::Codex), _) => Path::new(".codex/skills/phone/SKILL.md"),
        (Some(SkillAgent::Cursor), _) => Path::new(".cursor/skills/phone/SKILL.md"),
        (Some(SkillAgent::OpenClaw), _) => Path::new(".openclaw/skills/phone/SKILL.md"),
        (Some(SkillAgent::Hermes), _) => Path::new(".hermes/skills/phone/SKILL.md"),
        (Some(SkillAgent::Pi), SkillScope::User) => Path::new(".pi/agent/skills/phone/SKILL.md"),
        (Some(SkillAgent::Pi), SkillScope::Project) => Path::new(".pi/skills/phone/SKILL.md"),
        (None, _) => Path::new(".agents/skills/phone/SKILL.md"),
    };

    Ok(root.join(rel))
}

fn is_same_file(a: &Path, b: &Path) -> bool {
    fs::canonicalize(a)
        .ok()
        .zip(fs::canonicalize(b).ok())
        .is_some_and(|(lhs, rhs)| lhs == rhs)
}

/// Writes `SKILL.md` to `dest_skill_md` and writes all companion docs from `source_dir`
/// (falling back to [`BUILTIN_SIBLING_DOCS`] when absent, blank, or when `source_dir` is `None`).
///
/// Returns the list of installed file paths (starting with `dest_skill_md`).
///
/// # Errors
///
/// Returns [`CliError`] if creating directories or reading/writing files fails.
pub fn write_skill_bundle(
    dest_skill_md: &Path,
    content: &str,
    source_dir: Option<&Path>,
) -> Result<Vec<PathBuf>, CliError> {
    let dest_dir = dest_skill_md.parent().ok_or_else(|| {
        CliError::runtime(
            "io_error",
            format!(
                "invalid skill destination path: {}",
                dest_skill_md.display()
            ),
        )
    })?;
    if !dest_dir.as_os_str().is_empty() {
        fs::create_dir_all(dest_dir).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to create {}: {err}", dest_dir.display()),
            )
        })?;
    }

    let skip_skill_write = source_dir
        .map(|dir| dir.join("SKILL.md"))
        .is_some_and(|src_skill| {
            is_same_file(&src_skill, dest_skill_md)
                && fs::read_to_string(dest_skill_md)
                    .ok()
                    .is_some_and(|existing| existing == content)
        });
    if !skip_skill_write {
        fs::write(dest_skill_md, content).map_err(|err| {
            CliError::runtime(
                "io_error",
                format!("failed to write {}: {err}", dest_skill_md.display()),
            )
        })?;
    }

    let mut installed = vec![dest_skill_md.to_path_buf()];

    for &(filename, builtin_content) in BUILTIN_SIBLING_DOCS {
        let dst_file = dest_dir.join(filename);
        let src_file = source_dir.map(|dir| dir.join(filename));
        let mut to_write: Option<String> = None;
        let mut preserve_existing = false;

        if let Some(src_file) = src_file.filter(|path| path.is_file()) {
            let same_file = is_same_file(&src_file, &dst_file);
            let text = fs::read_to_string(&src_file).map_err(|err| {
                CliError::runtime(
                    "io_error",
                    format!("failed to read {}: {err}", src_file.display()),
                )
            })?;
            if !text.trim().is_empty() {
                if same_file {
                    preserve_existing = true;
                } else {
                    to_write = Some(text);
                }
            }
        }

        if !preserve_existing {
            let body = to_write.as_deref().unwrap_or(builtin_content);
            fs::write(&dst_file, body).map_err(|err| {
                CliError::runtime(
                    "io_error",
                    format!("failed to write {}: {err}", dst_file.display()),
                )
            })?;
        }

        installed.push(dst_file);
    }

    Ok(installed)
}

/// Executes `phone skill [show|install]`.
///
/// # Errors
///
/// Returns [`CliError`] if installing `SKILL.md` fails.
pub fn run_skill(action: &SkillAction) -> Result<CommandOutput, CliError> {
    let loaded = load_skill_markdown();
    match action {
        SkillAction::Show => Ok(CommandOutput::ok(
            loaded.content.clone(),
            json!({
                "action": "show",
                "source": loaded.source,
                "content": loaded.content,
            }),
        )),
        SkillAction::Install {
            agent,
            scope,
            target,
        } => {
            let dest = resolve_install_path(*agent, *scope, target.as_deref())?;
            let installed =
                write_skill_bundle(&dest, &loaded.content, loaded.source_dir.as_deref())?;
            let path_str = dest.display().to_string();
            let file_strings: Vec<String> =
                installed.iter().map(|p| p.display().to_string()).collect();
            Ok(CommandOutput::ok(
                format!("ok: installed phone skill to {path_str}"),
                json!({
                    "action": "install",
                    "source": loaded.source,
                    "agent": agent.map(SkillAgent::as_str),
                    "scope": scope.as_str(),
                    "path": path_str,
                    "files": file_strings,
                }),
            ))
        }
    }
}
