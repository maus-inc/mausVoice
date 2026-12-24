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

## Consequences

The jsdom test stays as the cheap regression guard, because it fails when the
selector is widened or dropped. It does not replace the Edge run, so a future
change to the field should repeat the Edge check with the commands above.

Windows WebView2 is still unverified on its own runtime. The CI Windows jobs
build the app and compile the Windows-gated Rust code, but nothing in this
repository drives a WebView2 UI. The engine-level evidence above covers the CSS
behaviour that the fix depends on, and the residual gap is the Windows renderer
itself.
