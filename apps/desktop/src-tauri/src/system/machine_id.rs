use std::sync::OnceLock;

// A stable, per-machine identifier used to strengthen the built-in fallback
// secret for API-key-at-rest encryption. Replacing a static value + user path
// with a genuine OS device id means an attacker who copies a database to
// another machine cannot decrypt the keys, because this salt does not travel
// with the data.
static MACHINE_ID: OnceLock<Option<String>> = OnceLock::new();

/// Returns the OS stable device identifier, if the platform exposes one.
/// - Windows: `MachineGuid` under `SOFTWARE\Microsoft\Cryptography`
/// - Linux: the D-Bus `machine-id` in `/etc/machine-id`
/// - macOS: the IOPlatformUUID reported by `ioreg`
pub(crate) fn machine_id() -> Option<&'static str> {
    MACHINE_ID.get_or_init(resolve_machine_id).as_deref()
}

// Spawn a command, require a clean exit, and return its stdout. The Windows
// registry read and the macOS platform-UUID read share this shape; keeping it
// here avoids duplicating the spawn/status/output dance. Only built on the
// platforms that consume it so cargo clippy -- -D warnings doesn't flag it as
// dead code on Linux.
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn run_and_read_stdout(program: &str, args: &[&str]) -> Option<String> {
    use std::process::Command;
    let mut command = Command::new(program);
    command.args(args);

    // The release binary is a GUI-subsystem app, so it owns no console. A
    // console-subsystem child started without CREATE_NO_WINDOW is allocated a
    // new one, which flashes a terminal window on screen. This arm is Windows
    // only; the macOS path compiles it out.
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let out = command.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

// Delegate a `reg query` process on Windows. Using the CLI (rather than the
// `windows`-crate registry FFI) keeps this module dependency-light and easy to
// reason about; `reg` ships on every supported Windows version.
#[cfg(target_os = "windows")]
fn read_machine_guid() -> Option<String> {
    let text = run_and_read_stdout(
        "reg",
        &[
            "query",
            r"HKLM\SOFTWARE\Microsoft\Cryptography",
            "/v",
            "MachineGuid",
        ],
    )?;
    // Output line looks like: "    MachineGuid    REG_SZ    {0E12...}"
    text.split_whitespace()
        .find(|part| part.len() >= 2 && part.as_bytes()[0] == b'{' && part.ends_with('}'))
        .map(str::to_string)
}

#[cfg(target_os = "macos")]
fn read_platform_uuid() -> Option<String> {
    let text = run_and_read_stdout("/usr/sbin/ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"])?;
    text.lines()
        .find(|line| line.contains("IOPlatformUUID"))
        .and_then(|line| line.split('"').nth(3))
        .map(str::trim)
        .filter(|trimmed| !trimmed.is_empty())
        .map(str::to_string)
}

/// The first of `paths` that holds a non-empty, trimmed value.
///
/// Kept separate from the platform list so the ordering is testable: a host with
/// `/etc/machine-id` empty and `/var/lib/dbus/machine-id` populated is a real container
/// shape, and the list below is the only place that decides which file wins.
#[cfg(target_os = "linux")]
fn first_non_empty(paths: &[&str]) -> Option<String> {
    paths.iter().find_map(|path| {
        let value = std::fs::read_to_string(path).ok()?;
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

// Linux exposes the device id in three places, and which one exists depends on the
// distribution and the container runtime. `/etc/machine-id` alone was the whole list, so a
// host that kept the id in `/var/lib/dbus/machine-id` (Debian's original location, still
// present on systems whose `/etc/machine-id` is a link or missing) or only in the DMI
// product UUID resolved to no id at all, and the API-key fallback secret collapsed to the
// home-and-user derivation.
#[cfg(target_os = "linux")]
fn read_machine_id_file() -> Option<String> {
    first_non_empty(&[
        "/etc/machine-id",
        "/var/lib/dbus/machine-id",
        "/sys/class/dmi/id/product_uuid",
    ])
}

fn resolve_machine_id() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        return read_machine_guid();
    }
    #[cfg(target_os = "macos")]
    {
        return read_platform_uuid();
    }
    #[cfg(target_os = "linux")]
    {
        return read_machine_id_file();
    }
    #[allow(unreachable_code)]
    None
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::first_non_empty;

    #[test]
    fn falls_through_to_the_next_path_when_one_is_missing_or_blank() {
        let dir = std::env::temp_dir().join(format!("maus-id-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let blank = dir.join("blank");
        let filled = dir.join("filled");
        std::fs::write(&blank, "  \n").expect("write blank");
        std::fs::write(&filled, "device-42\n").expect("write filled");
        let missing = dir.join("missing");
        let found = first_non_empty(&[
            missing.to_str().expect("utf8"),
            blank.to_str().expect("utf8"),
            filled.to_str().expect("utf8"),
        ]);
        assert_eq!(found.as_deref(), Some("device-42"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reports_none_when_no_path_holds_a_value() {
        let dir = std::env::temp_dir().join(format!("maus-id-empty-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let blank = dir.join("blank");
        std::fs::write(&blank, "\n").expect("write");
        assert_eq!(first_non_empty(&[blank.to_str().expect("utf8")]), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
