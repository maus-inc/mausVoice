# The Edge reveal control is suppressed per input, and the check runs in a real Edge engine

Date: 2026-12-24
Status: accepted

## Context

Issue #530 reports two eye icons inside the backup password field when the app
runs in Edge or WebView2. Edge injects its own reveal control into every password
input, and `BackupPasswordField` already ships a Lucide toggle, so the person sees
both.

Microsoft documents `::-ms-reveal` as the way to suppress that control
(https://learn.microsoft.com/en-us/microsoft-edge/web-platform/password-reveal).
The pseudo-element cannot be observed in jsdom, because jsdom parses no UA
shadow styles and renders no native control. A jsdom test can only assert the CSS
text Emotion emits, which proves the rule exists and is scoped, not that the Edge
engine applies it.

The Arena agent sandbox has no Windows host, so the WebView2 runtime itself
cannot be driven here. Edge for Linux uses the same Blink engine and implements
the same pseudo-element, which makes it the closest engine that can be run.

## Decision

Suppress the control inside `BackupPasswordField` with
`slotProps.input.sx: { "& input::-ms-reveal": { display: "none" } }`. MUI writes
that rule under the input root's Emotion class, so it reaches every consumer of
the shared field and no other password input in the app. A global
`input::-ms-reveal` rule was rejected because the issue asks for the change to
stay scoped, and because a global rule would also hide the control where no
custom toggle exists.

The verification runs in Microsoft Edge 159.0.4402.72 on Linux, driving the
preview app (`pnpm --filter @maus-inc/preview dev`, route
`#/c/backup-flow`) through `playwright-core` with
`executablePath: /opt/microsoft/msedge/msedge`. Measured on head `511e086`:

- `CSS.supports("selector(input::-ms-reveal)")` returns `true`, so the engine
  recognises the pseudo-element.
- The only `::-ms-reveal` rule in the document is
  `.css-10xa2l5-MuiInputBase-root-MuiOutlinedInput-root input::-ms-reveal { display: none; }`,
  and its class belongs to the field root, so it is scoped.
- The create dialog's password field and the restore dialog's password field both
  show one glyph, the Lucide toggle, in light and dark.
- Re-injecting `input::-ms-reveal { display: inline !important }` brings a second
  glyph back beside the toggle, which shows the native control is present and the
  scoped rule is what removes it.
- Clicking the toggle switches the input between `password` and `text` and moves
  `aria-label` between `Show password` and `Hide password`.

Windows WebView2 was unverified at first, because the Arena agent sandbox has no
Windows host and nothing in this repository drove a WebView2 UI. That gap was
closed at the time by `scripts/verify/webview2/Program.cs` and the `Verify
WebView2 password reveal` workflow, both since removed (see the correction at the
end). The probe hosted the built preview app in the real WebView2 runtime on
`windows-2022`, mapped `apps/preview/dist` to the virtual host
`https://mausvoice.preview/`, and measured the field with the suppression on and
off. Run 51525463262 on head `bd0937d` reported:

- `webview2-runtime: 131.0.2903.86`, user agent
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0`.
- `CSS.supports("selector(input::-ms-reveal)")` returns `true`.
- The only `::-ms-reveal` rule is `.css-wzfkyg input::-ms-reveal` and its
  declaration is `display: none`.
- The rule reaches this field and does not reach a password input injected
  outside the field's root, so the suppression is scoped rather than global.
- The custom toggle is present, the field starts masked with a typed value, and
  clicking the toggle changes the input to `text`.
- With the suppression in place each field shows one glyph. Re-injecting
  `input::-ms-reveal { display: inline !important }` while the field is still
  masked draws a second glyph inside the input beside the toggle, which is the
  issue as reported and proves the scoped rule is what removes it.
- The probe compares the captures itself, inside a band of 40 CSS pixels at the
  input's right edge rather than the whole frame, because the caret and the
  masked text move between frames for reasons unrelated to the control. In the
  `{X=792,Y=576,Width=60,Height=58}` band, two suppressed frames differ by 0
  pixels and the frame with the rule removed differs by 204.

The first version of the probe accepted the shared `.MuiOutlinedInput-root`
class as proof of scope, never read the declaration, and captured the control
after revealing the value. CodeRabbit raised all three on head `93c0dfd`. A later
review asked for the pixel comparison to exclude the text and caret area, which
produced the band measurement above. The text reaches the field through
`Input.insertText` over the DevTools protocol, the same pipeline a paste uses, so
the run does not depend on the runner handing the window OS focus.

The control capture has to run before the toggle is clicked, because the native
control only renders for a masked input. The first attempt captured it after the
reveal and the second glyph could not appear.

## Consequences

The jsdom test stays as the cheap regression guard, because it fails when the
selector is widened or dropped. It does not replace the engine runs, so a future
change to the field has to repeat the engine measurement on a Windows host.

The WebView2 probe needed the whole workspace built, because the preview renders
desktop components that import shared packages the preview does not declare.
Serving the built folder from a virtual host avoided a server process, which the
runner kills between steps.

## What the probe asserted

These were the probe's assertions on the Windows run. The probe and its workflow
have since been removed, so the list is historical: it records what the
measurement covered and what a replacement must reproduce. It read the computed
rules rather than a screenshot alone, because a screenshot cannot tell a hidden
control from a control that was never drawn.

- The engine supports `input::-ms-reveal`.
- Every `::-ms-reveal` rule carries `display: none` in its declaration text, so
  a rewrite to `display: inline` fails the run even though the selector is
  unchanged.
- One rule reaches this field and no rule reaches a password input injected
  outside it.
- The custom toggle is present, the field starts masked and populated, and
  clicking the toggle changes the input to `text` and changes the pixels in the
  text area.
- The control capture is taken while the field is still a populated password
  input, because the native control only renders for one.
- Inside a band of 40 CSS pixels at the input's right edge, two suppressed
  frames differ by fewer than 5 pixels and the frame with the rule restored
  differs by at least 20.

## Measured on the Windows runner

Run 51548966227 on `f0e59cf`, WebView2 runtime 131.0.2903.86, 1.5x zoom, 45
characters in the field. All twelve checks passed.

- The control band sits at `{X=792,Y=576,Width=60,Height=58}`.
- The band changes by 0 pixels while the scoped rule is applied, and by 204
  pixels inside `{X=818,Y=595,Width=29,Height=19}` once the native rule is
  restored, which is the reveal glyph.
- Revealing the value changes 5269 pixels in the text area, so the probe proves
  the custom toggle does something visible rather than only flipping the input
  type.

## Correction, 2026-12-28

The probe and its workflow are deleted. `scripts/verify/webview2/` and
`.github/workflows/verify-webview2.yml` no longer exist, so the two paragraphs
above no longer describe anything a reader can run.

The measurement they record still stands. Run `51525463262` on head `bd0937d`
hosted the built preview in WebView2 `131.0.2903.86` and reported the values in
the Decision section above. The workflow cost about 14 Windows runner jobs a
day, each rebuilding the whole workspace, and it triggered on `theme.ts`,
`styles/`, `apps/preview/` and the lockfile, so most pull requests paid for it.
It never failed on an assertion in 389 runs. The assertion it guarded is scoped
to `BackupPasswordField` and the jsdom test covers a widened or dropped
selector, so the automatic Windows run was disproportionate to the risk.

A future change to that field still needs a real WebView2 check. Do it by hand
on a Windows host, or reinstate a probe scoped to
`apps/desktop/src/components/settings/**` rather than to every style change.
