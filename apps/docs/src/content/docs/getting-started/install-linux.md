---
title: "Install on Linux"
description: "Install the Debian or AppImage package and prepare X11 or Wayland input support."
sidebar:
  order: 5
---

Linux releases include Debian, RPM and AppImage packages for x64 and ARM64. Check the latest [GitHub release](https://github.com/maus-inc/mausVoice/releases) for the filenames actually published for that version.

## Choose the architecture

Run `uname -m`. A result of `x86_64` needs the x64 packages, and `aarch64` needs the ARM64 packages. The architecture is part of each filename, for example `mausVoice_0.1.6_amd64.deb` and `mausVoice-0.1.6-1.aarch64.rpm`. Installing the wrong architecture fails at the package manager and is not a supported configuration.

## Debian package

```bash
# x86_64
sudo dpkg -i ./mausVoice_*_amd64.deb
# aarch64
sudo dpkg -i ./mausVoice_*_arm64.deb
sudo apt-get install -f
```

Run the line that matches `uname -m`. A wildcard without the architecture matches both packages when both are in the same directory, and `dpkg` then tries to install the one built for the other processor.

`apt-get install -f` resolves missing package dependencies if `dpkg` reports them. Upgrade by installing the newer package over the existing one.

## RPM package

```bash
# x86_64
sudo dnf install ./mausVoice-*.x86_64.rpm
# aarch64
sudo dnf install ./mausVoice-*.aarch64.rpm
```

`dnf` resolves the declared dependencies and refuses a package built for another architecture. On openSUSE, use `sudo zypper install ./mausVoice-*.x86_64.rpm` on x86_64 and `./mausVoice-*.aarch64.rpm` on aarch64. If the desktop session is missing WebKitGTK 4.1, install the distribution package that provides it (`webkit2gtk4.1` on Fedora, `libwebkit2gtk-4_1-0` on openSUSE) before launching mausVoice.

## Window frame

The desktop environment draws the window frame on Linux, so the title bar, its buttons and the window menu follow the active GTK or Qt theme instead of the app's own chrome. Snapping, tiling and keyboard window shortcuts come from the window manager.

## AppImage

```bash
# x86_64
chmod +x ./mausVoice_*_amd64.AppImage && ./mausVoice_*_amd64.AppImage
# aarch64
chmod +x ./mausVoice_*_aarch64.AppImage && ./mausVoice_*_aarch64.AppImage
```

Run the line that matches `uname -m`. An architecture-free wildcard launches whichever AppImage the shell lists first.

An AppImage is portable, but microphone, global shortcut, and simulated-input permissions still come from the desktop session. Moving the file later may invalidate a launcher entry you created for its old path.

## X11 and Wayland

Identify the active session:

```bash
echo "$XDG_SESSION_TYPE"
```

On **X11**, mausVoice can use `xdotool` for simulated input. Install it with your distribution's package manager if insertion fails.

On **Wayland**, compositor security prevents applications from using X11-style global input APIs. mausVoice supports compositor-specific shortcut registration and can use `ydotool` for kernel-level input simulation; Sway and Hyprland can also use `wtype` as a fallback. `ydotool` needs access to `/dev/uinput`, commonly supplied by an `input` group membership and a udev rule. Log out and back in after changing group membership.

The GTK pill uses layer-shell on compositors that support it. On unsupported compositors, most notably GNOME/Mutter, the native pill helper attempts to relaunch through its X11 backend when an Xwayland display is available. If the fallback is unavailable or the pill is still absent, recording can still work; treat pill visibility and audio capture as separate checks.

## Troubleshooting

### Blank window on X11 or with i3

If mausVoice opens a blank window on X11 (common with i3, bspwm, and some NVIDIA + tiling setups), the WebKitGTK compositing path is failing. mausVoice sets `WEBKIT_DISABLE_COMPOSITING_MODE=1` and `WEBKIT_DISABLE_DMABUF_RENDERER=1` by itself on X11, including when `XDG_SESSION_TYPE` is unset -- it treats anything that is not a Wayland session as X11, on purpose, so that the session types that leave the variable unset or set it to something unusual still get the workaround. Do not export `XDG_SESSION_TYPE=x11` to "make sure" of it: that is already the fallback, and if your display manager exports `wayland` while the window is actually forwarded to X11, setting it by hand is what switches the workaround OFF. If the window is still blank, you are on a real Wayland session, which is a different problem.

If the window is still blank after that, run from a terminal to capture the WebKit log and look for `EGL_BAD_PARAMETER`:

```bash
WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 mausVoice
```

Forcing the values explicitly also lets you turn the workaround off on systems where it makes things worse.

### Super key not detected as a hotkey

WebKitGTK reports the Super key as `OSLeft` / `OSRight` (or `SuperL` / `WinL` on some distributions). mausVoice treats all of `Meta*`, `OS*`, `Super*`, and `Win*` as the Super modifier when recording a Wayland compositor binding, so a Super-based shortcut should register the same as on macOS or Windows. If the hotkey picker does not pick up the Super key at all, the underlying global-shortcut port (e.g. `gnome-shell`, `kglobalacceld`, the Sway IPC) is likely the blocker rather than mausVoice.
