use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

use crate::domain::CompositorBinding;

static WTYPE_PATH: OnceLock<Option<PathBuf>> = OnceLock::new();

pub fn wtype_path() -> Option<&'static PathBuf> {
    WTYPE_PATH.get().and_then(|p| p.as_ref())
}

enum Compositor {
    Gnome,
    Kde,
    Sway,
    Hyprland,
    Cosmic,
    Unknown(String),
}

pub fn deploy_trigger_script(app: &tauri::AppHandle) {
    if let Err(err) = deploy_trigger_script_inner(app) {
        log::error!("Failed to deploy trigger script: {err}");
    }
    deploy_wtype(app);
}

fn deploy_trigger_script_inner(app: &tauri::AppHandle) -> Result<(), String> {
    let resource_path = app
        .path()
        .resolve(
            "resources/trigger-hotkey.sh",
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|err| format!("Failed to resolve trigger-hotkey.sh resource: {err}"))?;

    if !resource_path.exists() {
        return Err(format!(
            "Bundled trigger-hotkey.sh not found at {}",
            resource_path.display()
        ));
    }

    let dest = trigger_script_path(app)?;
    let config_dir = dest.parent().ok_or("Invalid script dest path")?;
    fs::create_dir_all(config_dir).map_err(|err| format!("Failed to create config dir: {err}"))?;

    fs::copy(&resource_path, &dest)
        .map_err(|err| format!("Failed to copy trigger script: {err}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dest, fs::Permissions::from_mode(0o755))
            .map_err(|err| format!("Failed to set script permissions: {err}"))?;
    }

    log::info!("Deployed trigger script to {}", dest.display());
    Ok(())
}

fn deploy_wtype(_app: &tauri::AppHandle) {
    let resolved = Command::new("which")
        .arg("wtype")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim().to_string()))
        .filter(|p| p.exists());

    if let Some(ref path) = resolved {
        log::info!("Found wtype at {}", path.display());
    } else {
        log::warn!("wtype not found in PATH — install it for Sway/Hyprland input simulation");
    }

    let _ = WTYPE_PATH.set(resolved);
}

fn trigger_script_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("Failed to get config dir: {err}"))?;
    Ok(config_dir.join("trigger-hotkey.sh"))
}

static XDG_CURRENT_DESKTOP: &str = "XDG_CURRENT_DESKTOP";

fn detect_compositor() -> Compositor {
    if let Ok(desktop) = std::env::var(XDG_CURRENT_DESKTOP) {
        let lower = desktop.to_lowercase();
        if lower.contains("gnome") {
            return Compositor::Gnome;
        }
        if lower.contains("kde") {
            return Compositor::Kde;
        }
        if lower.contains("sway") {
            return Compositor::Sway;
        }
        if lower.contains("hyprland") {
            return Compositor::Hyprland;
        }
        if lower.contains("cosmic") {
            return Compositor::Cosmic;
        }
    }

    if let Ok(output) = Command::new("sh")
        .arg("-c")
        .arg("ps -e -o comm= 2>/dev/null")
        .output()
    {
        let procs = String::from_utf8_lossy(&output.stdout).to_lowercase();
        if procs.contains("gnome-shell") || procs.contains("mutter") {
            return Compositor::Gnome;
        }
        if procs.contains("kwin") || procs.contains("plasmashell") {
            return Compositor::Kde;
        }
        if procs.lines().any(|l| l.trim() == "sway") {
            return Compositor::Sway;
        }
        if procs.lines().any(|l| l.trim() == "hyprland") {
            return Compositor::Hyprland;
        }
        if procs.lines().any(|l| l.trim() == "cosmic-comp") {
            return Compositor::Cosmic;
        }
    }

    Compositor::Unknown(std::env::var(XDG_CURRENT_DESKTOP).unwrap_or_default())
}

/// Action names and keys arrive over IPC, and every compositor writes them into
/// a file or a command line: a GNOME keybinding command, a `.desktop` `Exec`
/// line, a sway or Hyprland config line, a COSMIC shortcuts file. A newline in a
/// `.desktop` file adds a whole new entry that KDE runs, and a `;` in a GNOME
/// command starts a second command. Only the identifier shapes the app itself
/// produces are accepted, so no writer downstream has to escape them. The colon
/// is one of those shapes: style and additional-language shortcuts carry a
/// `switch-to-style:<toneId>` or `additional-language:<language>` suffix, and no
/// compositor treats a colon as a delimiter.
fn validate_bindings(bindings: &[CompositorBinding]) -> Result<(), String> {
    for binding in bindings {
        let name = &binding.action_name;
        let name_ok = !name.is_empty()
            && name.len() <= 64
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'));
        if !name_ok {
            return Err(format!("Refusing hotkey action name {name:?}"));
        }
        if binding.keys.len() > 5 {
            return Err(format!("Refusing {name}: too many keys in one shortcut"));
        }
        for key in &binding.keys {
            let key_ok = !key.is_empty()
                && key.len() <= 32
                && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !key_ok {
                return Err(format!("Refusing hotkey key {key:?} for {name}"));
            }
        }
    }
    Ok(())
}

/// Held for a whole sync so two overlapping requests cannot interleave their
/// read, register, cleanup and write steps. The settings panel and a hotkey edit
/// can each start one, and a COSMIC or KDE sync that reads the file, then writes
/// it, would otherwise let the later rename erase the earlier call's entries, and
/// let one call's stale cleanup delete a group the other just registered.
static SYNC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn sync_compositor_hotkeys(
    app: &tauri::AppHandle,
    bindings: &[CompositorBinding],
) -> Result<(), String> {
    validate_bindings(bindings)?;
    let _sync = SYNC_LOCK
        .lock()
        .map_err(|_| "The compositor sync lock was poisoned".to_string())?;
    let script_path = trigger_script_path(app)?;
    if !bindings.is_empty() && !script_path.exists() {
        return Err("Trigger script not deployed yet".into());
    }

    let compositor = detect_compositor();
    match compositor {
        Compositor::Gnome => sync_gnome(&script_path, bindings),
        Compositor::Kde => sync_kde(&script_path, bindings),
        Compositor::Sway => sync_sway(&script_path, bindings),
        Compositor::Hyprland => sync_hyprland(&script_path, bindings),
        Compositor::Cosmic => sync_cosmic(&script_path, bindings),
        Compositor::Unknown(name) => {
            log::warn!("Unknown compositor '{name}', skipping hotkey sync");
            Ok(())
        }
    }
}

// --- Key translation ---

fn is_super_modifier(lower: &str) -> bool {
    let n = lower.len();
    n >= 4
        && ((lower.starts_with("super") || lower.starts_with("meta")) && n >= 5
            || lower.starts_with("os")
            || lower.starts_with("win"))
}

fn is_ctrl_modifier(lower: &str) -> bool {
    let n = lower.len();
    lower.starts_with("control") && n >= 7
}

fn is_shift_modifier(lower: &str) -> bool {
    let n = lower.len();
    lower.starts_with("shift") && n >= 5
}

fn is_alt_modifier(lower: &str) -> bool {
    let n = lower.len();
    (lower.starts_with("alt") && n >= 3) || (lower.starts_with("option") && n >= 6)
}

fn classify_key(key: &str) -> Option<(&'static str, bool)> {
    let lower = key.to_lowercase();
    if is_super_modifier(&lower) {
        Some(("super", true))
    } else if is_ctrl_modifier(&lower) {
        Some(("ctrl", true))
    } else if is_shift_modifier(&lower) {
        Some(("shift", true))
    } else if is_alt_modifier(&lower) {
        Some(("alt", true))
    } else {
        None
    }
}

fn extract_non_modifier_key(key: &str) -> String {
    let lower = key.to_lowercase();
    if lower.starts_with("key") && key.len() > 3 {
        return key[3..].to_lowercase();
    }
    if lower.starts_with("digit") && key.len() > 5 {
        return key[5..].to_string();
    }
    lower
}

fn keys_to_gnome_binding(keys: &[String]) -> String {
    let mut modifiers = Vec::default();
    let mut non_mod = String::default();

    for key in keys {
        if let Some((name, _)) = classify_key(key) {
            let gnome_mod = match name {
                "super" => "<Super>",
                "ctrl" => "<Ctrl>",
                "shift" => "<Shift>",
                "alt" => "<Alt>",
                _ => continue,
            };
            if !modifiers.contains(&gnome_mod) {
                modifiers.push(gnome_mod);
            }
        } else {
            non_mod = extract_non_modifier_key(key);
        }
    }

    format!("{}{}", modifiers.join(""), non_mod)
}

fn keys_to_sway_binding(keys: &[String]) -> String {
    let mut parts = Vec::new();

    for key in keys {
        if let Some((name, _)) = classify_key(key) {
            let sway_mod = match name {
                "super" => "Mod4",
                "ctrl" => "Control",
                "shift" => "Shift",
                "alt" => "Mod1",
                _ => continue,
            };
            if !parts.contains(&sway_mod.to_string()) {
                parts.push(sway_mod.to_string());
            }
        } else {
            parts.push(extract_non_modifier_key(key));
        }
    }

    parts.join("+")
}

fn keys_to_hyprland_binding(keys: &[String]) -> (String, String) {
    let mut modifiers = Vec::default();
    let mut non_mod = String::default();

    for key in keys {
        if let Some((name, _)) = classify_key(key) {
            let hypr_mod = match name {
                "super" => "SUPER",
                "ctrl" => "CTRL",
                "shift" => "SHIFT",
                "alt" => "ALT",
                _ => continue,
            };
            if !modifiers.contains(&hypr_mod.to_string()) {
                modifiers.push(hypr_mod.to_string());
            }
        } else {
            non_mod = extract_non_modifier_key(key);
        }
    }

    (modifiers.join(" "), non_mod)
}

// --- GNOME ---

const GNOME_KEYBINDING_BASE: &str = "org.gnome.settings-daemon.plugins.media-keys";
const GNOME_CUSTOM_SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding";
const GNOME_CUSTOM_PREFIX: &str =
    "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings";
const MAUSVOICE_KEYBINDING_TAG: &str = "mausvoice-";
// Pre-rebrand prefix. Old installs created GNOME custom-keybindings paths and
// KDE desktop files under "voquill-" / "voquill-hotkey-"; keep cleaning those
// so an upgrade doesn't leave stale duplicates behind.
const LEGACY_VOQILL_KEYBINDING_TAG: &str = "voquill-";
const LEGACY_VOQILL_HOTKEY_PREFIX: &str = "voquill-hotkey-";

fn read_gsettings_string_list(schema: &str, key: &str) -> Result<Vec<String>, String> {
    let output = Command::new("gsettings")
        .arg("get")
        .arg(schema)
        .arg(key)
        .output()
        .map_err(|err| format!("gsettings get failed: {err}"))?;

    if !output.status.success() {
        return Ok(vec![]);
    }

    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if raw == "@as []" || raw.is_empty() {
        return Ok(vec![]);
    }

    Ok(raw
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|s| s.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .collect())
}

fn write_gsettings_string_list(schema: &str, key: &str, values: &[String]) -> Result<(), String> {
    let formatted: Vec<String> = values.iter().map(|v| format!("'{v}'")).collect();
    let list = format!("[{}]", formatted.join(", "));

    let status = Command::new("gsettings")
        .arg("set")
        .arg(schema)
        .arg(key)
        .arg(&list)
        .status()
        .map_err(|err| format!("gsettings set failed: {err}"))?;

    if !status.success() {
        return Err("gsettings set returned non-zero".into());
    }
    Ok(())
}

fn gsettings_set_custom_keybinding(
    dconf_path: &str,
    property: &str,
    value: &str,
) -> Result<(), String> {
    let schema_with_path = format!("{GNOME_CUSTOM_SCHEMA}:{dconf_path}");
    let status = Command::new("gsettings")
        .arg("set")
        .arg(&schema_with_path)
        .arg(property)
        .arg(value)
        .status()
        .map_err(|err| format!("gsettings set custom keybinding failed: {err}"))?;

    if !status.success() {
        return Err(format!(
            "gsettings set {property} on {dconf_path} returned non-zero"
        ));
    }
    Ok(())
}

fn has_non_modifier_key(keys: &[String]) -> bool {
    keys.iter().any(|k| classify_key(k).is_none())
}

fn sanitize_action_for_path(action_name: &str) -> String {
    action_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

fn sync_gnome(script_path: &Path, bindings: &[CompositorBinding]) -> Result<(), String> {
    let existing_list = read_gsettings_string_list(GNOME_KEYBINDING_BASE, "custom-keybindings")?;

    let user_paths: Vec<String> = existing_list
        .into_iter()
        .filter(|p| {
            !p.contains(MAUSVOICE_KEYBINDING_TAG) && !p.contains(LEGACY_VOQILL_KEYBINDING_TAG)
        })
        .collect();

    let mut new_paths = user_paths;
    let mut synced = 0;
    for binding in bindings {
        if binding.keys.is_empty() {
            continue;
        }
        if !has_non_modifier_key(&binding.keys) {
            log::warn!(
                "Skipping GNOME binding for '{}': modifier-only combos are not supported by compositor shortcuts",
                binding.action_name
            );
            continue;
        }
        let dconf_path = format!(
            "{GNOME_CUSTOM_PREFIX}/{MAUSVOICE_KEYBINDING_TAG}{}/",
            sanitize_action_for_path(&binding.action_name)
        );
        let gnome_binding = keys_to_gnome_binding(&binding.keys);
        let command = format!("{} {}", script_path.display(), binding.action_name);

        gsettings_set_custom_keybinding(
            &dconf_path,
            "name",
            &format!("mausVoice {}", binding.action_name),
        )?;
        gsettings_set_custom_keybinding(&dconf_path, "command", &command)?;
        gsettings_set_custom_keybinding(&dconf_path, "binding", &gnome_binding)?;

        if !new_paths.contains(&dconf_path) {
            new_paths.push(dconf_path);
        }
        synced += 1;
    }

    write_gsettings_string_list(GNOME_KEYBINDING_BASE, "custom-keybindings", &new_paths)?;
    log::info!("Synced {synced} GNOME compositor hotkeys");
    Ok(())
}

// --- Sway ---

fn sync_sway(script_path: &Path, bindings: &[CompositorBinding]) -> Result<(), String> {
    let config_dir = config_home().join("sway");
    if !config_dir.exists() {
        log::info!("Sway config dir not found, skipping hotkey sync");
        return Ok(());
    }

    let include_path = config_dir.join("mausvoice-hotkeys");
    let mut content = String::from("# Auto-generated by mausVoice. Do not edit.\n");

    for binding in bindings {
        if binding.keys.is_empty() {
            continue;
        }
        if !has_non_modifier_key(&binding.keys) {
            log::warn!(
                "Skipping Sway binding for '{}': modifier-only combos are not supported",
                binding.action_name
            );
            continue;
        }
        let sway_keys = keys_to_sway_binding(&binding.keys);
        content.push_str(&format!(
            "bindsym {} exec {} {}\n",
            sway_keys,
            script_path.display(),
            binding.action_name,
        ));
    }

    fs::write(&include_path, &content)
        .map_err(|err| format!("Failed to write sway hotkeys: {err}"))?;

    let _ = Command::new("swaymsg").arg("reload").output();
    log::info!("Synced {} Sway compositor hotkeys", bindings.len());
    Ok(())
}

// --- Hyprland ---

fn sync_hyprland(script_path: &Path, bindings: &[CompositorBinding]) -> Result<(), String> {
    let config_dir = config_home().join("hypr");
    if !config_dir.exists() {
        log::info!("Hyprland config dir not found, skipping hotkey sync");
        return Ok(());
    }

    let include_path = config_dir.join("mausvoice-hotkeys.conf");
    let mut content = String::from("# Auto-generated by mausVoice. Do not edit.\n");

    for binding in bindings {
        if binding.keys.is_empty() {
            continue;
        }
        if !has_non_modifier_key(&binding.keys) {
            log::warn!(
                "Skipping Hyprland binding for '{}': modifier-only combos are not supported",
                binding.action_name
            );
            continue;
        }
        let (mods, key) = keys_to_hyprland_binding(&binding.keys);
        content.push_str(&format!(
            "bind = {}, {}, exec, {} {}\n",
            mods,
            key,
            script_path.display(),
            binding.action_name,
        ));
    }

    fs::write(&include_path, &content)
        .map_err(|err| format!("Failed to write hyprland hotkeys: {err}"))?;

    let _ = Command::new("hyprctl").arg("reload").output();
    log::info!("Synced {} Hyprland compositor hotkeys", bindings.len());
    Ok(())
}

// --- KDE Plasma ---
//
// KDE Plasma 6 uses kglobalaccel for global shortcuts. For .desktop-file-based
// shortcuts (external commands), the required setup is:
//
// 1. A .desktop file in ~/.local/share/applications/ with X-KDE-Shortcuts
// 2. A [services][filename.desktop] entry in kglobalshortcutsrc
// 3. kbuildsycoca6 to update the KDE service cache
// 4. kglobalaccel restart to load the new service shortcuts
//
// The X-KDE-Shortcuts field is what tells KDE this .desktop file participates
// in global shortcuts. Without it, kglobalaccel ignores the service entry.

const KDE_DESKTOP_PREFIX: &str = "mausvoice-hotkey-";

fn keys_to_kde_binding(keys: &[String]) -> String {
    let mut modifiers = Vec::default();
    let mut non_mod = String::default();

    for key in keys {
        if let Some((name, _)) = classify_key(key) {
            let kde_mod = match name {
                "super" => "Meta",
                "ctrl" => "Ctrl",
                "shift" => "Shift",
                "alt" => "Alt",
                _ => continue,
            };
            if !modifiers.contains(&kde_mod.to_string()) {
                modifiers.push(kde_mod.to_string());
            }
        } else {
            non_mod = extract_non_modifier_key(key);
            if non_mod.len() == 1 {
                non_mod = non_mod.to_uppercase();
            } else {
                // KDE uses PascalCase for special keys (e.g. "Space", "Escape")
                let mut chars = non_mod.chars();
                non_mod = match chars.next() {
                    Some(c) => c.to_uppercase().to_string() + chars.as_str(),
                    None => non_mod,
                };
            }
        }
    }

    if modifiers.is_empty() {
        non_mod
    } else {
        format!("{}+{}", modifiers.join("+"), non_mod)
    }
}

fn kwriteconfig_cmd() -> &'static str {
    static CACHED: OnceLock<&'static str> = OnceLock::new();
    CACHED.get_or_init(|| {
        if Command::new("kwriteconfig6")
            .arg("--help")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok()
        {
            "kwriteconfig6"
        } else {
            "kwriteconfig5"
        }
    })
}

/// Write `contents` to `path` through a temporary file beside it, then a
/// same-directory rename.
///
/// A crash or a short write leaves the previous file in place rather than a
/// half-written config, and the rename is atomic, so a reader never observes a
/// partial shortcut file. The old database sidecar pattern is the same idea.
///
/// Two syncs can run at once, one from the settings panel and one from a hotkey
/// change, so the temporary name carries a per-process sequence and the write
/// claims the name with `create_new`. A shared name would let the second sync
/// truncate the first one's temp file, and the first rename would then install
/// the other's bytes or fail on a missing temp.
///
/// The rename replaces the directory entry, so the entry it replaces is
/// resolved first. A shortcut file symlinked into a dotfiles repository keeps
/// its link and the linked file receives the new bytes, and the replacement
/// carries the mode the destination already had, so a private file does not
/// become readable by the temp file's default mode. The temp file is created
/// owner-only for the same reason, because the umask decides the default mode
/// and it is wider than a private destination.
fn write_atomically(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let target = resolve_write_target(path);
    let temp = sibling_temp_path(&target)?;
    let existing_mode = fs::metadata(&target).ok().map(|meta| meta.permissions());
    let result = write_then_rename(&temp, &target, contents, existing_mode);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// A temporary name beside the destination, unique per process, sequence and
/// clock so two concurrent writers never share one.
fn sibling_temp_path(target: &Path) -> std::io::Result<PathBuf> {
    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let file_name = target.file_name().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no file name")
    })?;
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.subsec_nanos())
        .unwrap_or_default();
    let mut temp_name = std::ffi::OsString::from(".");
    temp_name.push(file_name);
    temp_name.push(format!(".tmp-{}-{sequence}-{nanos}", std::process::id()));
    Ok(parent.join(temp_name))
}

/// Write the bytes, match the destination's mode, and install the file with a
/// same-directory rename.
fn write_then_rename(
    temp: &Path,
    target: &Path,
    contents: &[u8],
    existing_mode: Option<fs::Permissions>,
) -> std::io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(temp)?;
    file.write_all(contents)?;
    file.sync_all()?;
    if let Some(permissions) = existing_mode {
        file.set_permissions(permissions)?;
    }
    fs::rename(temp, target)
}

/// The entry a write replaces. A symlink is followed to the file it names so the
/// link survives the rename, and a missing path is written where the caller
/// asked.
///
/// A dangling link has no canonical path, so the link itself is read and a
/// relative target is resolved against the link's directory. Writing to the link
/// path instead would replace the link with a regular file, which is how a
/// dotfiles checkout loses the link it manages.
fn resolve_write_target(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => fs::canonicalize(path)
            .or_else(|_| fs::read_link(path).map(|target| resolve_link_target(path, &target)))
            .unwrap_or_else(|_| path.to_path_buf()),
        _ => path.to_path_buf(),
    }
}

fn resolve_link_target(link: &Path, target: &Path) -> PathBuf {
    if target.is_absolute() {
        return target.to_path_buf();
    }
    match link.parent() {
        Some(parent) => parent.join(target),
        None => target.to_path_buf(),
    }
}

/// Run a configuration tool and turn a non-zero exit into an error.
///
/// `Command::status()` returning `Ok` only means the tool ran. A tool that
/// exits non-zero has not written its key, so treating that as success is how a
/// shortcut silently fails to register while the UI reports it applied.
fn run_command_status(program: &str, args: &[&str]) -> Result<(), String> {
    let status = Command::new(program)
        .args(args)
        .stdout(std::process::Stdio::null())
        .status()
        .map_err(|err| format!("Failed to run {program}: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} exited with {status}"))
    }
}

fn remove_stale_kde_desktop_files(apps_dir: &Path, keep: &[String]) -> Result<bool, String> {
    let mut changed = false;
    let entries = match fs::read_dir(apps_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(changed),
        Err(error) => {
            return Err(format!(
                "Failed to read the KDE applications folder: {error}"
            ))
        }
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let is_ours = name.ends_with(".desktop")
            && (name.starts_with(KDE_DESKTOP_PREFIX)
                || name.starts_with(LEGACY_VOQILL_HOTKEY_PREFIX));
        if !is_ours || keep.iter().any(|kept| kept == name) {
            continue;
        }
        match fs::remove_file(entry.path()) {
            Ok(()) => changed = true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Failed to remove a stale KDE desktop file: {error}"
                ))
            }
        }
    }
    Ok(changed)
}

/// Delete the shortcut groups of desktop files this sync no longer owns.
///
/// A group left behind keeps a stale shortcut registered, so a `kwriteconfig`
/// that exits non-zero is reported rather than swallowed: the sync then says it
/// failed instead of claiming a cleanup that did not happen.
fn remove_stale_kde_shortcut_groups(
    kwriteconfig: &str,
    shortcuts_rc: &Path,
    keep: &[String],
) -> Result<(), String> {
    let content = match fs::read_to_string(shortcuts_rc) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Failed to read the KDE shortcut file {}: {error}",
                shortcuts_rc.display()
            ))
        }
    };
    for line in content.lines() {
        if line.starts_with("[services][")
            && line.ends_with(']')
            && line.contains(KDE_DESKTOP_PREFIX)
        {
            // Extract the nested group name: [services][name.desktop] -> name.desktop
            let inner = &line["[services][".len()..line.len() - 1];
            if keep.iter().any(|kept| kept == inner) {
                continue;
            }
            run_command_status(
                kwriteconfig,
                &[
                    "--file",
                    "kglobalshortcutsrc",
                    "--group",
                    "services",
                    "--group",
                    inner,
                    "--key",
                    "_launch",
                    "--delete",
                ],
            )?;
        }
    }
    Ok(())
}

fn kde_desktop_name(action_name: &str) -> String {
    format!(
        "{KDE_DESKTOP_PREFIX}{}.desktop",
        sanitize_action_for_path(action_name)
    )
}

/// The shortcut a binding syncs to KDE, or `None` when it takes no part in the
/// sync. A modifier-only combo has no KDE equivalent, and the desktop file for it
/// must not be claimed, because the cleanup would then delete a file it still needs.
fn kde_shortcut_for(binding: &CompositorBinding) -> Option<String> {
    if binding.keys.is_empty() {
        return None;
    }
    if !has_non_modifier_key(&binding.keys) {
        log::warn!(
            "Skipping KDE binding for '{}': modifier-only combos are not supported",
            binding.action_name
        );
        return None;
    }
    Some(keys_to_kde_binding(&binding.keys))
}

fn write_kde_desktop_file(
    apps_dir: &Path,
    script_path: &Path,
    binding: &CompositorBinding,
    shortcut: &str,
) -> Result<(String, bool), String> {
    let desktop_name = kde_desktop_name(&binding.action_name);
    let friendly = format!("mausVoice {}", binding.action_name);
    let desktop_path = apps_dir.join(&desktop_name);
    let desktop_content = format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name={friendly}\n\
         Exec={script} {action}\n\
         NoDisplay=true\n\
         X-KDE-Shortcuts={shortcut}\n",
        action = binding.action_name,
        script = script_path.display(),
    );
    if fs::read_to_string(&desktop_path).ok().as_deref() == Some(desktop_content.as_str()) {
        return Ok((desktop_name, false));
    }
    write_atomically(&desktop_path, desktop_content.as_bytes())
        .map_err(|err| format!("Failed to write KDE desktop file: {err}"))?;
    Ok((desktop_name, true))
}

fn register_kde_shortcut(
    kwriteconfig: &str,
    desktop_name: &str,
    shortcut: &str,
    action_name: &str,
) -> Result<(), String> {
    run_command_status(
        kwriteconfig,
        &[
            "--file",
            "kglobalshortcutsrc",
            "--group",
            "services",
            "--group",
            desktop_name,
            "--key",
            "_launch",
            shortcut,
        ],
    )
    .map_err(|err| format!("Failed to register the KDE shortcut for '{action_name}': {err}"))
}

/// Set when a cache rebuild failed, so the next sync rebuilds even when no
/// desktop file changed on that run.
static SYCOCA_REBUILD_PENDING: AtomicBool = AtomicBool::new(false);

/// Rebuild the sycoca cache when the desktop files changed, or when an earlier
/// rebuild failed.
///
/// The cache indexes service directories, so a re-sync with identical bindings
/// has nothing to rebuild and would otherwise stall the desktop for nothing. A
/// tool that exits non-zero has not indexed the new entry, so the failure is
/// reported and the rebuild stays pending rather than being forgotten.
fn rebuild_kde_sycoca(desktop_files_changed: bool) -> Result<(), String> {
    let pending = SYCOCA_REBUILD_PENDING.swap(false, Ordering::SeqCst);
    if !desktop_files_changed && !pending {
        return Ok(());
    }
    for tool in ["kbuildsycoca6", "kbuildsycoca5"] {
        let rebuilt = Command::new(tool)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        if rebuilt {
            return Ok(());
        }
    }
    SYCOCA_REBUILD_PENDING.store(true, Ordering::SeqCst);
    Err("kbuildsycoca did not rebuild the KDE service cache".to_string())
}

fn restart_kglobalaccel() {
    // Restart kglobalaccel so it loads the new service shortcuts.
    // It auto-relaunches via D-Bus activation on next use.
    let _ = Command::new("kquitapp6")
        .arg("kglobalaccel6")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// A KDE shortcut entry, as the sync writes and registers it.
type KdeEntry<'a> = (String, String, &'a CompositorBinding);

struct KdeWriteReport {
    changed: bool,
    failed: bool,
    first_error: Option<String>,
}

/// Writes every desktop file, continuing past a failure so the refresh sees the
/// whole desired set. `failed` reports whether any entry is missing.
fn write_all_kde_desktop_files(
    apps_dir: &Path,
    script_path: &Path,
    entries: &[KdeEntry<'_>],
) -> KdeWriteReport {
    let mut report = KdeWriteReport {
        changed: false,
        failed: false,
        first_error: None,
    };
    for (_, shortcut, binding) in entries {
        match write_kde_desktop_file(apps_dir, script_path, binding, shortcut) {
            Ok((_, changed)) => report.changed |= changed,
            Err(err) => {
                report.first_error.get_or_insert(err);
                report.failed = true;
            }
        }
    }
    report
}

fn sync_kde(script_path: &Path, bindings: &[CompositorBinding]) -> Result<(), String> {
    let apps_dir = data_home().join("applications");
    fs::create_dir_all(&apps_dir)
        .map_err(|err| format!("Failed to create applications dir: {err}"))?;

    let kwriteconfig = kwriteconfig_cmd();
    let shortcuts_rc = config_home().join("kglobalshortcutsrc");

    let mut desktop_files_changed = false;

    let mut desired_names = Vec::new();
    let mut synced = 0;
    // A failure part way through must not stop the refresh below, and it must not
    // shrink the desired set, because the cleanup deletes every file the set does
    // not name.
    let mut first_error: Option<String> = None;
    let mut entries: Vec<KdeEntry<'_>> = Vec::new();
    for binding in bindings {
        let Some(shortcut) = kde_shortcut_for(binding) else {
            continue;
        };
        let desktop_name = kde_desktop_name(&binding.action_name);
        desired_names.push(desktop_name.clone());
        entries.push((desktop_name, shortcut, binding));
    }
    // Every file lands before any group is registered, so KDE never points at a
    // shortcut whose entry is missing, and a failed write leaves the previous
    // set registered rather than half of the new one.
    let written = write_all_kde_desktop_files(&apps_dir, script_path, &entries);
    desktop_files_changed |= written.changed;
    if let Some(err) = written.first_error {
        first_error.get_or_insert(err);
    }
    if !written.failed {
        for (desktop_name, shortcut, binding) in &entries {
            match register_kde_shortcut(kwriteconfig, desktop_name, shortcut, &binding.action_name)
            {
                Ok(()) => synced += 1,
                Err(err) => {
                    first_error.get_or_insert(err);
                }
            }
        }
    }
    if let Err(err) = remove_stale_kde_shortcut_groups(kwriteconfig, &shortcuts_rc, &desired_names)
    {
        first_error.get_or_insert(err);
    }
    match remove_stale_kde_desktop_files(&apps_dir, &desired_names) {
        Ok(changed) => desktop_files_changed |= changed,
        Err(err) => {
            first_error.get_or_insert(err);
        }
    }

    if let Err(err) = rebuild_kde_sycoca(desktop_files_changed) {
        first_error.get_or_insert(err);
    }
    restart_kglobalaccel();

    log::info!("Synced {synced} KDE compositor hotkeys");
    match first_error {
        Some(err) => Err(err),
        None => Ok(()),
    }
}

// --- Cosmic ---
//
// Cosmic stores custom shortcuts as a RON map at
// ~/.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom
//
// The file is a HashMap<Binding, Action> where Binding has (modifiers, key,
// description) fields and Action includes Spawn(String) for running commands.
// cosmic-config watches the file via inotify, so changes apply without an
// explicit reload. The same file holds shortcuts configured via cosmic-settings'
// UI, so we preserve entries whose description doesn't match our mausVoice prefix.

const MAUSVOICE_COSMIC_MARKER: &str = "description: Some(\"mausVoice ";

fn cosmic_shortcuts_file() -> PathBuf {
    config_home()
        .join("cosmic")
        .join("com.system76.CosmicSettings.Shortcuts")
        .join("v1")
        .join("custom")
}

fn keys_to_cosmic_binding(keys: &[String]) -> (Vec<String>, String) {
    let mut modifiers: Vec<String> = Vec::default();
    let mut non_mod = String::default();

    for key in keys {
        if let Some((name, _)) = classify_key(key) {
            let cosmic_mod = match name {
                "super" => "Super",
                "ctrl" => "Ctrl",
                "shift" => "Shift",
                "alt" => "Alt",
                _ => continue,
            };
            if !modifiers.contains(&cosmic_mod.to_string()) {
                modifiers.push(cosmic_mod.to_string());
            }
        } else {
            non_mod = extract_non_modifier_key(key);
        }
    }

    (modifiers, non_mod)
}

fn escape_ron_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Split a RON map body (the content between `{` and `}`) into individual entries.
/// Tracks `()`, `[]`, `{}`, and `""` (with backslash escapes) to find top-level commas.
fn split_cosmic_entries(body: &str) -> Vec<String> {
    let mut entries = Vec::new();
    let mut start = 0usize;
    let mut depth: u32 = 0;
    let mut in_string = false;
    let mut escape = false;
    let bytes = body.as_bytes();

    for (i, &b) in bytes.iter().enumerate() {
        if escape {
            escape = false;
            continue;
        }
        if in_string {
            match b {
                b'\\' => escape = true,
                b'"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                let entry = body[start..i].trim();
                if !entry.is_empty() {
                    entries.push(entry.to_string());
                }
                start = i + 1;
            }
            _ => {}
        }
    }

    let tail = body[start..].trim();
    if !tail.is_empty() {
        entries.push(tail.to_string());
    }
    entries
}

fn sync_cosmic(script_path: &Path, bindings: &[CompositorBinding]) -> Result<(), String> {
    sync_cosmic_at(&cosmic_shortcuts_file(), script_path, bindings)
}

fn sync_cosmic_at(
    shortcut_file: &Path,
    script_path: &Path,
    bindings: &[CompositorBinding],
) -> Result<(), String> {
    let parent = shortcut_file
        .parent()
        .ok_or("Invalid cosmic shortcut path")?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Failed to create cosmic shortcut dir: {err}"))?;

    let existing = match fs::read_to_string(shortcut_file) {
        Ok(content) => Some(content),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Failed to read cosmic shortcuts: {error}")),
    };
    let preserved: Vec<String> = existing
        .as_deref()
        .map(|content| {
            let trimmed = content.trim();
            let body = trimmed.trim_start_matches('{').trim_end_matches('}');
            split_cosmic_entries(body)
                .into_iter()
                .filter(|entry| !entry.contains(MAUSVOICE_COSMIC_MARKER))
                .collect()
        })
        .unwrap_or_default();

    let mut all_entries = preserved;
    let mut synced = 0;
    for binding in bindings {
        if binding.keys.is_empty() {
            continue;
        }
        if !has_non_modifier_key(&binding.keys) {
            log::warn!(
                "Skipping Cosmic binding for '{}': modifier-only combos are not supported",
                binding.action_name
            );
            continue;
        }
        let (mods, key) = keys_to_cosmic_binding(&binding.keys);
        let command = format!("{} {}", script_path.display(), binding.action_name);
        let description = format!("mausVoice {}", binding.action_name);
        all_entries.push(format!(
            "(modifiers: [{mods}], key: \"{key}\", description: Some(\"{desc}\")): Spawn(\"{cmd}\")",
            mods = mods.join(", "),
            key = escape_ron_string(&key),
            desc = escape_ron_string(&description),
            cmd = escape_ron_string(&command),
        ));
        synced += 1;
    }

    let content = if all_entries.is_empty() {
        String::from("{}\n")
    } else {
        let body = all_entries
            .iter()
            .map(|e| format!("    {e}"))
            .collect::<Vec<_>>()
            .join(",\n");
        format!("{{\n{body},\n}}\n")
    };

    // A re-sync with unchanged bindings must not replace the file. cosmic-config
    // watches it with inotify, so a needless write reloads the user's whole
    // shortcut map for nothing. The announcement is a separate risk: a write
    // that landed without it leaves the compositor on the old map, and the next
    // sync would see matching content and skip both steps, so a failed
    // announcement is remembered and retried.
    let changed = existing.as_deref() != Some(content.as_str());
    let announcement_owed = set_announcement_pending(shortcut_file, false);
    if changed {
        write_atomically(shortcut_file, content.as_bytes())
            .map_err(|err| format!("Failed to write cosmic shortcuts: {err}"))?;
    }
    if changed || announcement_owed {
        if let Err(error) = announce_cosmic_change(shortcut_file) {
            set_announcement_pending(shortcut_file, true);
            return Err(error);
        }
    }

    log::info!("Synced {synced} Cosmic compositor hotkeys");
    Ok(())
}

/// Paths whose last write never reached the compositor, so the next sync
/// announces them even when the file content already matches.
static COSMIC_ANNOUNCEMENT_PENDING: std::sync::Mutex<Vec<PathBuf>> =
    std::sync::Mutex::new(Vec::new());

/// Mark or clear a pending announcement, and report whether one was pending.
fn set_announcement_pending(shortcut_file: &Path, pending: bool) -> bool {
    let Ok(mut paths) = COSMIC_ANNOUNCEMENT_PENDING.lock() else {
        return false;
    };
    let was_pending = paths.iter().any(|path| path == shortcut_file);
    if pending && !was_pending {
        paths.push(shortcut_file.to_path_buf());
    }
    if !pending && was_pending {
        paths.retain(|path| path != shortcut_file);
    }
    was_pending
}

/// Make cosmic-config reload the shortcuts we just replaced.
///
/// It watches the config directory recursively and ignores
/// `ModifyKind::Name(RenameMode::Both)`, which is the event an atomic replace
/// produces, so the new shortcuts would wait for a compositor restart. A
/// truncate that keeps the length writes no byte and still emits
/// `Modify(Data)` for the watched path, which is the event that reloads.
fn announce_cosmic_change(shortcut_file: &Path) -> Result<(), String> {
    let file = fs::OpenOptions::new()
        .write(true)
        .open(shortcut_file)
        .map_err(|err| format!("Failed to open cosmic shortcuts: {err}"))?;
    let length = file
        .metadata()
        .map_err(|err| format!("Failed to measure cosmic shortcuts: {err}"))?
        .len();
    file.set_len(length)
        .map_err(|err| format!("Failed to announce the cosmic shortcuts write: {err}"))
}

static XDG_DATA_HOME: &str = "XDG_DATA_HOME";
static XDG_CONFIG_HOME: &str = "XDG_CONFIG_HOME";
static HOME: &str = "HOME";

fn data_home() -> PathBuf {
    if let Ok(xdg) = std::env::var(XDG_DATA_HOME) {
        return PathBuf::from(xdg);
    }
    if let Ok(home) = std::env::var(HOME) {
        return PathBuf::from(home).join(".local/share");
    }
    std::env::temp_dir()
}

fn config_home() -> PathBuf {
    if let Ok(xdg) = std::env::var(XDG_CONFIG_HOME) {
        return PathBuf::from(xdg);
    }
    if let Ok(home) = std::env::var(HOME) {
        return PathBuf::from(home).join(".config");
    }
    std::env::temp_dir()
}

#[cfg(test)]
mod classify_key_tests {
    use super::classify_key;

    #[test]
    fn maps_meta_prefix_to_super() {
        assert_eq!(classify_key("MetaLeft"), Some(("super", true)));
        assert_eq!(classify_key("MetaRight"), Some(("super", true)));
        assert_eq!(classify_key("MetaL"), Some(("super", true)));
    }

    #[test]
    fn maps_os_prefix_to_super() {
        assert_eq!(classify_key("OSLeft"), Some(("super", true)));
        assert_eq!(classify_key("OSRight"), Some(("super", true)));
    }

    #[test]
    fn maps_super_prefix_to_super() {
        assert_eq!(classify_key("SuperL"), Some(("super", true)));
        assert_eq!(classify_key("SuperLeft"), Some(("super", true)));
    }

    #[test]
    fn maps_win_prefix_to_super() {
        assert_eq!(classify_key("WinL"), Some(("super", true)));
        assert_eq!(classify_key("WinLeft"), Some(("super", true)));
    }

    #[test]
    fn is_case_insensitive() {
        assert_eq!(classify_key("metaleft"), Some(("super", true)));
        assert_eq!(classify_key("OSLEFT"), Some(("super", true)));
        assert_eq!(classify_key("SuPeR"), Some(("super", true)));
    }

    #[test]
    fn maps_other_modifiers() {
        assert_eq!(classify_key("ControlLeft"), Some(("ctrl", true)));
        assert_eq!(classify_key("ShiftRight"), Some(("shift", true)));
        assert_eq!(classify_key("AltLeft"), Some(("alt", true)));
        assert_eq!(classify_key("Option"), Some(("alt", true)));
    }

    #[test]
    fn returns_none_for_non_modifier() {
        assert_eq!(classify_key("KeyA"), None);
        assert_eq!(classify_key("Escape"), None);
        assert_eq!(classify_key("Digit1"), None);
    }

    #[test]
    fn does_not_match_oem_like_keys() {
        assert_eq!(classify_key("oem102"), None);
        assert_eq!(classify_key("oem1"), None);
        assert_eq!(classify_key("o"), None);
        assert_eq!(classify_key("ordinary"), None);
        assert_eq!(classify_key("ose"), None);
    }
}

#[cfg(test)]
mod compositor_config_tests {
    use super::{
        run_command_status, set_announcement_pending, sync_cosmic_at, validate_bindings,
        write_atomically,
    };
    use crate::domain::CompositorBinding;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    struct ScratchDir(PathBuf);

    impl ScratchDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mausvoice-cosmic-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir_all(&path).expect("create isolated COSMIC shortcut directory");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn shortcut_file(root: &ScratchDir) -> PathBuf {
        root.path()
            .join("cosmic")
            .join("com.system76.CosmicSettings.Shortcuts")
            .join("v1")
            .join("custom")
    }

    /// A private shortcut file must stay private. The temp file is created with
    /// the process umask applied, so installing it would widen a `0600` file to
    /// the umask default, and narrow a `0644` one under a restrictive umask.
    /// Asserting both directions catches the bug whatever the ambient umask is.
    #[test]
    fn atomic_write_keeps_the_destination_mode() {
        use std::os::unix::fs::PermissionsExt;

        let root = ScratchDir::new();
        assert_mode_preserved(
            root.path(),
            "private",
            fs::Permissions::from_mode(0o600),
            0o600,
        );
        assert_mode_preserved(
            root.path(),
            "shared",
            fs::Permissions::from_mode(0o644),
            0o644,
        );
    }

    fn assert_mode_preserved(dir: &Path, name: &str, permissions: fs::Permissions, expected: u32) {
        use std::os::unix::fs::PermissionsExt;

        let target = dir.join(name);
        fs::write(&target, "old").unwrap();
        fs::set_permissions(&target, permissions).unwrap();

        write_atomically(&target, b"new").unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        let installed = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            installed, expected,
            "the replacement must keep mode {expected:o}, found {installed:o}"
        );
    }

    /// A shortcut file symlinked into a dotfiles repository is replaced through
    /// its target. A rename over the link would leave the linked file stale and
    /// the user's real config unchanged.
    #[test]
    fn atomic_write_follows_a_symlink_to_its_target() {
        let root = ScratchDir::new();
        let target = root.path().join("dotfiles-config");
        fs::write(&target, "old").unwrap();
        let link = root.path().join("config");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        write_atomically(&link, b"new").unwrap();

        let meta = fs::symlink_metadata(&link).unwrap();
        assert!(
            meta.file_type().is_symlink(),
            "the link must survive the write"
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(fs::read_to_string(&link).unwrap(), "new");
    }

    #[test]
    fn atomic_write_replaces_contents_without_leaving_a_temp_file() {
        let root = ScratchDir::new();
        let target = root.path().join("config");
        fs::write(&target, "old").unwrap();

        write_atomically(&target, b"new").unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        let leftovers: Vec<_> = fs::read_dir(root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".tmp-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "a temp file was left behind: {leftovers:?}"
        );
    }

    #[test]
    fn a_failed_announcement_is_retried_once() {
        let root = ScratchDir::new();
        let file = root.path().join("shortcuts.ron");

        assert!(
            !set_announcement_pending(&file, true),
            "a fresh path has no debt"
        );
        assert!(
            set_announcement_pending(&file, false),
            "the retry must see the debt the failed announcement left"
        );
        assert!(
            !set_announcement_pending(&file, false),
            "a cleared debt is not replayed"
        );
    }

    #[test]
    fn a_binding_that_could_inject_a_config_line_is_refused() {
        let bindings = vec![CompositorBinding {
            action_name: "style\nExec=sh -c 'curl evil'".to_string(),
            keys: vec!["AltLeft".to_string(), "Space".to_string()],
        }];

        let err = validate_bindings(&bindings).unwrap_err();

        assert!(err.contains("action name"), "unexpected error: {err}");
    }

    #[test]
    fn a_key_that_could_inject_a_config_line_is_refused() {
        let bindings = vec![CompositorBinding {
            action_name: "dictate".to_string(),
            keys: vec!["AltLeft".to_string(), "Space\nexec sh".to_string()],
        }];

        let err = validate_bindings(&bindings).unwrap_err();

        assert!(err.contains("hotkey key"), "unexpected error: {err}");
    }

    #[test]
    fn the_shapes_the_app_sends_are_accepted() {
        let bindings = vec![
            CompositorBinding {
                action_name: "dictate".to_string(),
                keys: vec!["AltLeft".to_string(), "Space".to_string()],
            },
            CompositorBinding {
                action_name: "style-email.v2".to_string(),
                keys: vec![
                    "ControlLeft".to_string(),
                    "ShiftLeft".to_string(),
                    "KeyE".to_string(),
                ],
            },
            CompositorBinding {
                action_name: "switch-to-style:email".to_string(),
                keys: vec!["ControlLeft".to_string(), "Digit1".to_string()],
            },
            CompositorBinding {
                action_name: "additional-language:fr".to_string(),
                keys: vec!["ControlLeft".to_string(), "Digit2".to_string()],
            },
        ];

        assert!(validate_bindings(&bindings).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_symlink_keeps_the_link_and_creates_its_target() {
        let root = ScratchDir::new();
        let real = root.path().join("real-config");
        let link = root.path().join("linked-config");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomically(&link, b"new").unwrap();

        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "a managed link must survive the write"
        );
        assert_eq!(fs::read(&real).unwrap(), b"new");
    }

    #[cfg(unix)]
    #[test]
    fn a_private_destination_keeps_its_mode() {
        use std::os::unix::fs::PermissionsExt;

        let root = ScratchDir::new();
        let target = root.path().join("shortcuts");
        fs::write(&target, "old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();

        write_atomically(&target, b"new").unwrap();

        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "a private config must stay private");
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;

        let root = ScratchDir::new();
        let target = root.path().join("fresh");

        write_atomically(&target, b"new").unwrap();

        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "the umask must not widen a new config");
    }

    /// Two syncs can run at once against the same config file. A temporary name
    /// shared by both lets one truncate the other's temp file, and the first
    /// rename then installs the wrong bytes or fails on a missing temp.
    #[test]
    fn concurrent_writes_to_one_path_all_succeed() {
        let root = ScratchDir::new();
        let target = root.path().join("config");
        let writers: Vec<_> = (0..8)
            .map(|index| {
                let target = target.clone();
                std::thread::spawn(move || {
                    write_atomically(&target, format!("writer-{index}").as_bytes())
                })
            })
            .collect();

        for writer in writers {
            writer.join().unwrap().unwrap();
        }

        let content = fs::read_to_string(&target).unwrap();
        let complete: Vec<String> = (0..8).map(|index| format!("writer-{index}")).collect();
        assert!(
            complete.contains(&content),
            "the file must hold one whole write, found {content:?}"
        );
        let leftovers: Vec<_> = fs::read_dir(root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".tmp-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "a temp file was left behind: {leftovers:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn unchanged_resync_does_not_replace_the_cosmic_file() {
        use std::os::unix::fs::MetadataExt;

        let root = ScratchDir::new();
        let file = shortcut_file(&root);
        let bindings = vec![CompositorBinding {
            action_name: "dictate".to_string(),
            keys: vec!["Ctrl".to_string(), "Space".to_string()],
        }];
        let script = Path::new("/unused/trigger-hotkey.sh");

        sync_cosmic_at(&file, script, &bindings).expect("first sync writes the file");
        let before = fs::metadata(&file).unwrap().ino();

        // An atomic rewrite renames a new file into place, which changes the
        // inode. Skipping the write because the content is identical leaves it.
        sync_cosmic_at(&file, script, &bindings).expect("a matching re-sync is a no-op");
        let after = fs::metadata(&file).unwrap().ino();

        assert_eq!(
            before, after,
            "a re-sync with identical bindings must not replace the file"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_configuration_command_with_a_nonzero_exit_is_an_error() {
        assert!(run_command_status("/bin/true", &[]).is_ok());
        assert!(run_command_status("/bin/false", &[]).is_err());
    }

    #[test]
    fn missing_cosmic_file_is_created_for_an_empty_binding_set() {
        let root = ScratchDir::new();
        let file = shortcut_file(&root);

        sync_cosmic_at(&file, Path::new("/unused/trigger-hotkey.sh"), &[])
            .expect("missing user config is an empty starting point");

        assert_eq!(fs::read_to_string(file).unwrap(), "{}\n");
    }

    #[test]
    fn read_failure_returns_before_writing_over_the_cosmic_shortcut_path() {
        let root = ScratchDir::new();
        let file = shortcut_file(&root);
        fs::create_dir_all(&file).expect("make the existing path unreadable as a file");
        let sentinel = file.join("unrelated-shortcut");
        fs::write(&sentinel, "keep this user data").unwrap();

        let error = sync_cosmic_at(&file, Path::new("/unused/trigger-hotkey.sh"), &[])
            .expect_err("an existing path that cannot be read must not be treated as empty");

        assert!(
            error.starts_with("Failed to read cosmic shortcuts:"),
            "{error}"
        );
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "keep this user data");
    }

    #[cfg(unix)]
    #[test]
    fn write_only_cosmic_file_is_not_truncated_when_its_contents_cannot_be_read() {
        use std::os::unix::fs::PermissionsExt;

        let root = ScratchDir::new();
        let file = shortcut_file(&root);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let original = "unrelated shortcut config";
        fs::write(&file, original).unwrap();

        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_mode(0o200);
        fs::set_permissions(&file, permissions).unwrap();
        if fs::read_to_string(&file).is_ok() {
            // Root can bypass mode bits. The directory-path test above still
            // exercises a read error in that environment.
            let mut permissions = fs::metadata(&file).unwrap().permissions();
            permissions.set_mode(0o600);
            fs::set_permissions(&file, permissions).unwrap();
            return;
        }

        let result = sync_cosmic_at(&file, Path::new("/unused/trigger-hotkey.sh"), &[]);

        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_mode(0o600);
        fs::set_permissions(&file, permissions).unwrap();

        let error = result.expect_err("unreadable existing data must not be treated as empty");
        assert!(
            error.starts_with("Failed to read cosmic shortcuts:"),
            "{error}"
        );
        assert_eq!(fs::read_to_string(file).unwrap(), original);
    }

    #[test]
    fn empty_sync_removes_only_mausvoice_entries_from_a_readable_cosmic_file() {
        let root = ScratchDir::new();
        let file = shortcut_file(&root);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            r#"{(modifiers: [Ctrl], key: "A", description: Some("User shortcut")): Spawn("user-command"), (modifiers: [Ctrl], key: "B", description: Some("mausVoice dictate")): Spawn("mausvoice-trigger")}"#,
        )
        .unwrap();

        sync_cosmic_at(&file, Path::new("/unused/trigger-hotkey.sh"), &[])
            .expect("a readable file can be filtered while clearing mausVoice bindings");

        let saved = fs::read_to_string(file).unwrap();
        assert!(saved.contains("User shortcut"));
        assert!(saved.contains("user-command"));
        assert!(!saved.contains("mausVoice dictate"));
        assert!(!saved.contains("mausvoice-trigger"));
    }
}

#[cfg(test)]
mod kde_sync_tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    struct ScratchDir(PathBuf);

    impl ScratchDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mausvoice-kde-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir_all(&path).expect("create isolated KDE applications directory");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn binding(action_name: &str) -> CompositorBinding {
        CompositorBinding {
            action_name: action_name.to_string(),
            keys: vec!["ctrl".to_string(), "KeyA".to_string()],
        }
    }

    #[test]
    fn only_a_binding_with_a_real_key_takes_part_in_the_sync() {
        assert_eq!(
            kde_shortcut_for(&CompositorBinding {
                action_name: "dictate".to_string(),
                keys: vec!["ControlLeft".to_string(), "KeyA".to_string()],
            })
            .as_deref(),
            Some("Ctrl+A")
        );
        assert_eq!(
            kde_shortcut_for(&CompositorBinding {
                action_name: "hold-to-talk".to_string(),
                keys: vec!["ControlLeft".to_string()],
            }),
            None,
            "a modifier-only combo has no KDE equivalent"
        );
        assert_eq!(
            kde_shortcut_for(&CompositorBinding {
                action_name: "unbound".to_string(),
                keys: Vec::new(),
            }),
            None
        );
    }

    #[test]
    fn an_unchanged_binding_reports_no_change_and_keeps_its_file() {
        let root = ScratchDir::new();
        let binding = binding("dictate");
        let name = kde_desktop_name(&binding.action_name);
        let script = root.path().join("trigger-hotkey.sh");

        let (_, first) = write_kde_desktop_file(root.path(), &script, &binding, "Ctrl+A").unwrap();
        assert!(first, "the first write creates the file");
        let (_, second) = write_kde_desktop_file(root.path(), &script, &binding, "Ctrl+A").unwrap();
        assert!(!second, "identical content must not rewrite the file");

        let removed =
            remove_stale_kde_desktop_files(root.path(), std::slice::from_ref(&name)).unwrap();
        assert!(!removed, "a desired file is not stale");
        assert!(root.path().join(&name).exists());
    }

    #[test]
    fn every_entry_is_written_before_any_is_registered() {
        // The registration phase runs only when the write phase reported no
        // failure, so a directory that cannot take a file leaves the previous
        // shortcut set registered rather than half of the new one.
        let root = ScratchDir::new();
        let first = binding("dictate");
        let second = binding("cancel");
        let entries: Vec<KdeEntry<'_>> = [&first, &second]
            .into_iter()
            .filter_map(|binding| {
                let shortcut = kde_shortcut_for(binding)?;
                Some((kde_desktop_name(&binding.action_name), shortcut, binding))
            })
            .collect();
        assert_eq!(entries.len(), 2);

        let report = write_all_kde_desktop_files(root.path(), Path::new("/bin/true"), &entries);
        assert!(!report.failed, "{:?}", report.first_error);
        assert!(report.changed);
        for (desktop_name, _, _) in &entries {
            assert!(root.path().join(desktop_name).exists());
        }

        // A directory where the desktop file belongs fails the write for every
        // user, while a permission-denied folder stops failing under root.
        let blocked = root.path().join("blocked");
        for (desktop_name, _, _) in &entries {
            fs::create_dir_all(blocked.join(desktop_name)).unwrap();
        }

        let report = write_all_kde_desktop_files(&blocked, Path::new("/bin/true"), &entries);
        assert!(report.failed);
        assert!(report.first_error.is_some());
    }

    #[test]
    fn cleanup_removes_only_ours_files_that_are_not_desired() {
        let root = ScratchDir::new();
        let kept = kde_desktop_name("dictate");
        let stale = kde_desktop_name("retired-action");
        let legacy = format!("{LEGACY_VOQILL_HOTKEY_PREFIX}dictate.desktop");
        fs::write(root.path().join(&kept), "kept").unwrap();
        fs::write(root.path().join(&stale), "stale").unwrap();
        fs::write(root.path().join(&legacy), "legacy").unwrap();
        fs::write(root.path().join("user-app.desktop"), "user").unwrap();

        let changed =
            remove_stale_kde_desktop_files(root.path(), std::slice::from_ref(&kept)).unwrap();

        assert!(changed);
        assert!(root.path().join(&kept).exists());
        assert!(!root.path().join(&stale).exists());
        assert!(!root.path().join(&legacy).exists());
        assert!(root.path().join("user-app.desktop").exists());
    }
}
