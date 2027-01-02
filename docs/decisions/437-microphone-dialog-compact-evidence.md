# Issue #437: Microphone settings dialog — current compact preview check

This is an instance-level browser-preview check of the microphone settings dialog on the current local product tree. It is one slice of the #437 overlay audit, not evidence of native microphone operation or an exhaustive accessibility review.

## Chromium preview observations (2026-12-05)

Using Chromium 156 at the actual `/dashboard/settings/dictation` route, clicked the page's **Microphone** action to open the production dialog. The preview's deterministic settings and Tauri bridge are simulated; no real microphone device was opened and no settings were saved.

At 800×600, the dialog presents preferred-device selection, refresh, keep-ready, pre-press audio buffer, post-dictation ready, microphone test controls, Close, and Save changes. At 360×380, the dialog remains inside the viewport and the content region scrolls independently: the initial viewport shows the device selector and refresh action, while later settings remain reachable by scrolling. The preferred device uses a combobox; opening it exposes a listbox with “Automatic” (recommended) and “Preview microphone” (default). Escape closes the listbox while leaving the dialog open.

At 360×380, keyboard focus on the buffer slider scrolls it into view within the dialog content (not the page). Its visible heading, value bubble (`0.5 s`), track, and full explanatory text are then present in the dialog. The two switches are exposed with accessible names “Keep the microphone ready” and “Stay ready after a dictation”; the range control is named “Audio kept before the press.” In four fresh sessions (light/dark at both 360×380 and 800×600), fourteen successive Tab presses stayed within the modal and cycled its available controls; Escape closed it and returned focus to the actual Microphone row trigger. The focused compact-state capture is [here](../assets/437-microphone-current-chromium/light-focused-buffer-slider-360x380.png).

## Limits / open work

This preview run did not exercise a physical/default input device, permission prompts, device hotplug, real level metering, recording/playback, keep-open behavior, durable save/reload, Tauri/WebKit rendering, screen-reader speech, or native focus behavior. It did not save or submit preference changes. The 404 resource seen on route load was not diagnosed. Continue with native packaged checks and the complete per-instance overlay/state inventory; do not infer microphone operation or production persistence from the preview.
