//! Build script that embeds the canonical `skills/phone/` markdown docs into the binary.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

const REQUIRED_SKILL_FILES: [&str; 4] =
    ["SKILL.md", "onboarding.md", "install.md", "setup-prompt.md"];

fn find_skills_dir(manifest_dir: &Path) -> Result<PathBuf, String> {
    let candidates = [
        manifest_dir
            .join("..")
            .join("..")
            .join("packages")
            .join("phone-cli")
            .join("skills")
            .join("phone"),
        manifest_dir
            .join("..")
            .join("..")
            .join("skills")
            .join("phone"),
    ];

    for candidate in &candidates {
        println!("cargo:rerun-if-changed={}", candidate.display());
    }

    for candidate in &candidates {
        if candidate.is_dir() {
            return Ok(candidate.clone());
        }
    }

    let searched: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    Err(format!(
        "could not locate skills/phone directory; searched: {}",
        searched.join(", ")
    ))
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    let manifest_dir = PathBuf::from(
        env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set by Cargo"),
    );
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR must be set by Cargo"));

    let skills_dir = find_skills_dir(&manifest_dir)
        .unwrap_or_else(|err| panic!("phone-cli build failed: {err}"));

    let dest_dir = out_dir.join("bundled_skills");
    fs::create_dir_all(&dest_dir).unwrap_or_else(|err| {
        panic!(
            "phone-cli build failed: could not create {}: {err}",
            dest_dir.display()
        )
    });

    for filename in REQUIRED_SKILL_FILES {
        let src = skills_dir.join(filename);
        println!("cargo:rerun-if-changed={}", src.display());

        let contents = fs::read_to_string(&src).unwrap_or_else(|err| {
            panic!(
                "phone-cli build failed: missing required skill doc {}: {err}",
                src.display()
            )
        });
        assert!(
            !contents.trim().is_empty(),
            "phone-cli build failed: required skill doc {} is empty",
            src.display()
        );

        let dst = dest_dir.join(filename);
        fs::write(&dst, contents).unwrap_or_else(|err| {
            panic!(
                "phone-cli build failed: failed to write {}: {err}",
                dst.display()
            )
        });
    }
}
