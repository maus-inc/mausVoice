use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let source = root.join("../../../apps/desktop/src-tauri/src/db/transcription_queries.rs");
    println!("cargo:rerun-if-changed={}", source.display());
    let contents = fs::read_to_string(source).unwrap();
    let constants = [
        "pub const MAX_RETAINED_TRANSCRIPTIONS: i64 = 20;",
        "pub const MAX_PENDING_RECOVERY_TRANSCRIPTIONS: i64 = 10;",
    ];
    for constant in constants {
        assert_eq!(
            contents.matches(constant).count(),
            1,
            "retention constant changed: {constant}"
        );
    }
    let start = contents
        .find("pub async fn enforce_transcription_retention(")
        .unwrap();
    let end = contents[start..]
        .find("\npub async fn insert_transcription(")
        .unwrap()
        + start;
    let output = format!(
        "use sqlx::{{Row, Sqlite, Transaction}};\n{}\n{}\n{}",
        constants[0],
        constants[1],
        &contents[start..end]
    );
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("retention.rs"),
        output,
    )
    .unwrap();
}
