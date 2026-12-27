# WebView2 reveal probe

This probe hosts the built preview app in the real WebView2 runtime, reads the
computed `::-ms-reveal` rule of the backup password field, and compares captures
with the suppression on and off. It exists because jsdom cannot tell whether Edge
draws a native reveal control.

The CI path is the `Verify WebView2 password reveal` workflow, which runs on
`windows-2022`, builds the workspace, runs the probe and uploads the captures.

## Run locally

You need Windows, the WebView2 runtime, the .NET 8 SDK and a built preview app.

```powershell
pnpm install --frozen-lockfile
pnpm run build
dotnet run --project scripts/verify/webview2 -c Release
```

The probe maps `apps/preview/dist` to `https://mausvoice.preview/`, opens the
backup dialog, enters text through `Input.insertText`, captures the field while
it is masked, restores the native rule to capture the control, and clicks the
toggle. Captures land in a `captures` folder beside the built binaries,
which `dotnet run` reports as it starts.

The exit code is `0` when every check passes and `1` otherwise. Each check is
printed with its measurement, and the decision record
`docs/decisions/edge-password-reveal-suppressed-per-input.md` explains what the
numbers mean.

## What the checks cover

- The engine supports the selector, so a passing run is not a silent no-op on a
  browser that ignores the rule.
- The rule that hides the control is the scoped one, and it does not reach a
  password input outside the field.
- The custom toggle is present, the field starts masked with a value, and the
  toggle changes the input to `text`.
- Inside a band at the input's right edge, two suppressed frames match and the
  frame with the native rule restored differs. The band excludes the text and
  caret area, so a caret blink cannot pass for a reveal control.

## Header edge grain

The same run opens the layout demo route, scrolls the `CollapsingHeaderPage`
pane so the sticky caption band's edge strip reaches full opacity, and captures
the strip three ways: as shipped, with `backdrop-filter` disabled, and with the
strip hidden.

The captures read the screen, not `CapturePreviewAsync`, because that API
renders the page without composited filters. A synthetic striped bar with one
filtered band runs first as a control, so a flat strip measurement means the
engine drew no blur rather than that the capture was blind.

The checks that gate the run:

- The control changes thousands of pixels, which proves the grab sees a filter.
- The strip computes a backdrop filter, reaches `opacity: 1` when the pane is
  scrolled, and is 32px tall.
- The strip paints over the content it crosses: the no-filter frame and the
  hidden frame differ by thousands of pixels.

The strip's own blur count is printed and not asserted, twice: once as
shipped, and once with `mask-image` removed from both frames so the count is
the filter alone. Measured on the windows-2022 runner, whose WebView2 runtime
is 131.0.2903.86, the control changes 21592 pixels and the strip changes 3. The
second count answers the follow-up question, whether the mask is what
suppresses the filter on a given runtime. Chromium 156 and Edge 143 both show
the blur, and both counts are in the run log for the next runtime that moves.
