# The restored clipboard content needs an owner on Linux

Date: 2027-01-01
Status: accepted

## Context

`SavedClipboard::restore` in `apps/desktop/src-tauri/src/platform/mod.rs` read the
clipboard before a paste, pasted, then put the old contents back. It built a
fresh `arboard::Clipboard`, called `set_text` or `set_image`, and returned. The
instance went out of scope at the end of the call.

On Linux that drops the content. arboard documents the model in three places.
The crate README says X11 and Wayland "put the responsibility for answering paste
requests and serving data on the application which originally copied it onto the
clipboard", and warns to "make sure that you don't `Drop` your `Clipboard` object
right away". The `SetExtLinux::wait` documentation says the content is "owned" by
a single process "and that process is expected to reply to all the requests from
any other system process that wishes to access the clipboard's contents", so when
it goes away "the contents of the clipboard will effectively be cleared".
Sources: <https://crates.io/crates/arboard>, <https://docs.rs/arboard/latest/arboard/trait.SetExtLinux.html>,
<https://github.com/1Password/arboard>.

So every dictation that pasted through the X11 or Wayland path left the user with
an empty clipboard instead of the text they had copied before. The paste path
itself already kept an instance alive, in a per-module `CLIPBOARD_HOLD` static
duplicated in `linux/wl/input.rs` and `linux/x11/input.rs`. The restore path was
the one that did not.

## Decision

One process-wide slot in `platform/mod.rs`, and both paste paths and the restore
path go through it.

The slot is a `SingleOwnerSlot<T>`, which holds at most one value, returns the
one it displaced, and hands the held value back on release. It is generic and
calls nothing, so the rule it enforces is testable without a display. The Linux
hold is `SingleOwnerSlot<arboard::Clipboard>`, and `hold_clipboard` is a no-op off
Linux, where the operating system owns the content once it is set.

The duplicated per-module statics are gone. A single owner is the platform's own
model, so a second hold has to replace the first rather than compete with it.

## The edge case this does not fix

Two pastes inside the 800 ms restore window still lose the later one. Paste A
holds its instance and schedules a restore; paste B replaces the held instance;
when A's restore runs it releases whatever is held, which is now B's, and then
puts back the contents that preceded A. The clipboard ends on A's predecessor
while the user's last paste was B.

That ordering is not introduced by this change. Before it, B's instance was
dropped by the same release and the restored content vanished anyway, so the end
state was equally wrong. The fix is a generation token carried from
`hold_clipboard` to `release_clipboard_hold`, so a restore only releases the
instance it created. That needs both Linux call sites to carry the token, so it
is a separate change and is recorded here rather than folded in.

## Verification

- `cargo clippy -- -D warnings` and `cargo build` pass on a standalone crate
  holding this exact `SavedClipboard` and `SingleOwnerSlot` code against
  arboard 3.7.0, which is the version `arboard = "3"` resolves to. Run from
  `/tmp/clipcheck` on Rust 1.97.0, the toolchain this repository pins.
- `rustfmt --edition 2021 --check` passes on the three changed files.
- Three unit tests in `platform/mod.rs` cover the slot: a second hold displaces
  the first, a release hands the value back once, and eight concurrent holds
  leave exactly one owner.
- The runtime half is not verified here. This sandbox has no X server and the
  agent account cannot install one, so nothing observed the clipboard surviving a
  paste on X11 or Wayland. The claim rests on the documented model above plus the
  code path, and the first desktop session with the change is where it gets
  observed.
