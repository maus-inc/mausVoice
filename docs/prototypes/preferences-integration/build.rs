use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let db = root.join("../../../apps/desktop/src-tauri/src/db");
    let source = db.join("mod.rs");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-changed={}", db.join("migrations").display());
    let contents = fs::read_to_string(source).unwrap();
    // Exclude only module declarations; retain the production constants and
    // migration list verbatim, with includes redirected to their actual files.
    let start = contents
        .find("pub const RECORDING_DURATION_MIGRATION_SQL")
        .unwrap();
    // include_str! parses backslashes as escapes, so a Windows path has to be
    // written with forward slashes.
    let db_literal = db.display().to_string().replace('\\', "/");
    let prefix = format!("include_str!(\"{db_literal}/migrations/");
    let body = contents[start..].replace("include_str!(\"migrations/", &prefix);
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("migrations.rs"),
        body,
    )
    .unwrap();
}
