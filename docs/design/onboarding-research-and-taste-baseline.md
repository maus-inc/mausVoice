# Onboarding design research and taste baseline

A primary-source research record establishing the visual, interaction, and copy baseline for `mausVoice` first-run onboarding. Synthesized from Apple Human Interface Guidelines, competitor product captures, design-engineering essays, hardware audio instrumentation references, and our Round 2 self-critique.

> **Guiding principle:** Improve visual craft while retaining repository design tokens (`styles/palette.ts`, `styles/radii.ts`, `styles/motion.ts`, `styles/shadows.ts`, and MUI theme typography). A hard-coded color, radius, duration, or font size is a defect; resolve noise and box soup by simplifying layout and grouping inside the shared token system while preserving accessibility, light/dark parity, reduced motion, and mechanical guardrails (`ui-lint.mjs`, `shadows.test.ts`).

---

## 1. Sources and research record

### A. Apple platform guidance (HIG and WWDC)

| Source | Key Principle Adopted |
| --- | --- |
| [Apple HIG: Onboarding](https://github.com/valentinllpz/apple-human-interface-guidelines/blob/main/references/onboarding.md) (updated 2024-06-10) | Teach through interactivity, not walls of text. Make setup brief, optional, and skippable; never trap users in a mandatory tutorial or let large downloads block first interaction. Defer nonessential customization to Settings. |
| [Apple HIG: Privacy](https://github.com/OPN48/skills-apple-human-interface-guidelines/blob/main/docs/privacy.md) (updated 2025-06-09) | Pre-alert screens explain *why* access is needed and *what breaks* without it. Never duplicate the system alert's `"Allow"` button label on a pre-alert screen (use `"Continue"` / `"Open System Settings"`). Offer a direct deep link to the Settings pane after denial. Never penalize declining optional steps. |
| [Apple WWDC25: Get to know the new design system](https://developer.apple.com/videos/play/wwdc2025/356/) | **Concentric geometry** (`outerRadius = innerRadius + padding`), left-aligned bolder display titles in onboarding/alerts, clean bars free of stacked button borders, and separation through layout and grouping rather than nested chrome boxes. |
| [Apple Design Principles / WWDC26 summary](https://appstoreguidelines.com/human-interface-guidelines/version/28/design-principles/) | **Simplicity is not minimalism:** strip noise so the core purpose shines, while keeping truthful status, wayfinding ("Where am I? What is left? How do I skip?"), and immediate causal feedback. |
| [macOS App Design Guide (Saglitz)](https://saglitz.com/design/macos-app-design) | Desktop density differs from iOS: compact optical rhythm, native window chrome respect, avoid critical actions pinned to a clipped bottom strip, and never ship a hand-drawn browser wizard masquerading as a Mac app. |
| [Apple Fluid Interfaces (`.agents/skills/apple-design`)](../../.agents/skills/apple-design/SKILL.md) | Critically damped springs (`damping 1.0`) by default, instant press feedback (`scale(0.97)` on pointer-down), interruptible transitions, size-specific negative tracking on headlines (`-0.02em` to `-0.03em`), and full `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast` support. |

### B. Competitor products studied (direct image inspection)

We inspected real product screenshots across leading macOS dictation, local-AI, and productivity apps:

1. **Wispr Flow** ([Setup Guide](https://docs.wisprflow.ai/articles/3152211871-setup-guide), [First Dictation](https://docs.wisprflow.ai/articles/6409258247-starting-your-first-dictation), [Zapier hotkey screenshot](https://zapier.com/blog/wispr-flow/), [Cult of Mac review](https://www.cultofmac.com/reviews/wispr-flow-mac-speech-to-text-app-review)):
   - Clean quiet grouped rows for Push-to-talk (`fn`) vs Hands-free (`fn` + `space`).
   - Explicit recovery copy for every failure mode (no mic detected, mic in use, access denied, shortcut collision, timeout).
   - Real dictation practice completes the onboarding loop; warm editorial serif contrast inside the home hero creates calm confidence instead of dashboard density.
2. **Superwhisper** ([Models Settings](https://superwhisper.com/docs/get-started/choose-your-model), [Recording Window](https://superwhisper.com/docs/get-started/interface-rec-window), [tl;dv Models Library capture](https://tldv.io/blog/superwhisper-review/)):
   - **Standout pattern (Models Library):** Borderless tabular rows with compact provider glyph, **6-segment micro speed/accuracy pips**, right-aligned file size (`476 MB`, `494 MB`, `4.37 GB`), and a single circular download icon. Dramatically calmer than stacked pill badges (`Recommended` + `Fits device`) inside bubbly cards.
   - **Standout pattern (Recording Pill):** Sculptural floating dark pill with crisp dotted acoustic baseline and tactile mini keycaps (`⌥` `Space`, `esc`) right beside calm labels.
   - **Standout pattern (Settings):** Warm near-black surface, single hairline outer group, generous silence, zero neon glow.
3. **MacWhisper** ([Gumroad product capture](https://goodsnooze.gumroad.com/l/macwhisper)):
   - **Standout pattern (Onboarding Split):** Right stage shows a **real macOS context (iMessage conversation receiving dictated text)** framed on calm ambient artwork instead of abstract flowchart boxes. The user instantly *sees* the product outcome.
4. **Local Whisper** ([macOS dictation overlay capture](https://github.com/gabrimatic/local-whisper)):
   - **Standout pattern (Live Dictation Stage):** Clean dark note sheet with a crisp caret and a floating translucent dark recording capsule underneath containing a live status dot, tabular timer (`0:06`), and tapered vertical waveform bars.
5. **TypeWhisper** ([macOS recording settings capture](https://www.typewhisper.com/en/)):
   - Honest inline engine readiness right beside the picker (`Apple Speech (not ready)`) instead of screaming red badges or false green "Ready" claims.
6. **Raycast** ([v1.8 Onboarding capture](https://raycast.com/changelog/macos-v1/8), [Raycast 2.0 Technical Deep Dive](https://www.raycast.com/blog/a-technical-deep-dive-into-the-new-raycast)):
   - Keyboard-first immediacy, zero animation latency on repeated key actions, crisp hairline framing, transparent progress ("2 tasks completed" with a hairline fill).
7. **Granola** ([First-run setup capture](https://docs.granola.ai/help-center/getting-started/setting-up-granola-for-the-first-time)):
   - Calm paper canvas, whisper-quiet dividers, strong editorial typography, zero competing borders.
8. **Typebar** ([Shortcut Theme Studio](https://typebar.everydaymactools.com/)):
   - Hardware-inspired physical keycap staging directly on a clean studio backdrop with generous breathing room around the object.
9. **LM Studio & Jan** ([Local LLM Mac guides](https://my-space.io/blog/local-llm-mac/), [LM Studio requirements](https://lmstudio.ai/docs/app/system-requirements), [Superwhisper Whisper model guide](https://www.getvoibe.com/resources/best-local-whisper-model-superwhisper/)):
   - Honest hardware-fit language based on RAM and acceleration without over-promising speed. Distinguish loading/unknown status from "not downloaded."

### C. Design engineering and anti-slop craft literature

| Source | Key Principle Adopted |
| --- | --- |
| [Rauno Freiberg: Invisible Details of Interaction Design](https://every.to/p/invisible-details-of-interaction-design) | Reuse physical metaphors; honor interruptibility, spatial consistency, and Fitts's law; skip animation on high-frequency keyboard actions. |
| [Emil Kowalski: Developing Taste & Design Engineering](../../.agents/skills/emil-design-eng/SKILL.md) | Unseen details compound. Animate only `transform` and `opacity` with custom `ease-out` curves (`cubic-bezier(0.23, 1, 0.32, 1)`). Never `scale(0)`. Keep UI transitions under 300ms. Add `:active` press scale (`0.97`). |
| [Jakub Krehel: Details That Make Interfaces Feel Better](https://interfaces.dev/) | Concentric border radii, optical alignment, tabular numerals (`tabular-nums`), distinct hover/focus/active/disabled/loading states, subtle layered shadows instead of harsh stacked borders. |
| [Linear: A Design Reset / Architecture of "Feels Right"](https://medium.com/@shreysampat/linear-and-the-architecture-of-feels-right-cbfff9922e6c) | **"Structure should be felt, not seen."** Reduce divider contrast where spatial alignment already groups elements. Four-tier text brightness hierarchy (primary, secondary, muted, faint). Minimize simultaneous items competing for interpretation. |
| [Teenage Engineering / Dieter Rams Audio Instrument Lineage](https://artdesignideas.com/teenage-engineering-design/) | Honest matte surfaces, calibrated vertical acoustic meters, zero decorative gradients, and **one functional signal color** reserved strictly for live recording / audio signal / critical error states. |
| [BYOK Connection UX Patterns](https://github.com/avikalpg/byok-relay/pull/111) | Label above input, direct provider console link with breathing room, clear subscription-vs-API-key clarity, masked saved state, honest validation/error feedback, and explicit copy explaining why a Save button is disabled. |
| Repo skills (`.agents/skills/antislop-ui`, `minimalist-ui`, `high-end-visual-design`, `design-taste-frontend`) | No sparkle/AI-orb icons, no neon rainbow wallpaper, no nested wireframe cards, no duplicate/conflicting badges, no em-dashes in UI copy, no fake readiness states, and zero decorative infinite loops. |

---

## 2. Brutal self-critique of round 2 (`c54675d` / `b060c2f`)

Direct inspection of all 9 Round 2 screenshots exposed 6 systemic taste failures (independent of the functional bugs):

1. **Russian-doll box soup:** Almost every step stacked 3 to 4 concentric bordered rounded rectangles (canvas -> huge `level1` stage slab -> inner card -> inner trough/pill). On `06-shortcut-dark.png`, our signature 3D matte onyx `Fn` keycap was imprisoned inside three concentric dark boxes.
2. **Noisy `VectorField` wallpaper on `WelcomePage` (`01-welcome-dark.png`):** Blue and orange Perlin tick-marks read like a 2016 canvas demo, fighting the centered floating card (which contained another inner bordered box + `Sparkles` AI icon + apologetic "Takes about two minutes" copy).
3. **Triple-redundant header (`OnboardingProgress`):** `Step X of 6` + full-width thick progress bar + 6 step pills all competed at the top of every screen, and wrapped `Practice` onto line 2 at `640x820` (`09-practice-narrow-light.png`).
4. **Weak optical alignment & dead vertical chasms:** `Back` sat stranded at the top left while step titles dropped halfway down the pane. `Satoshi` lacked tight display tracking (`-0.03em`) and contrast hierarchy.
5. **Amateur visual artifacts:** `02-processing-local-light.png` paired two competing pills (`Recommended` + `Fits device`) inside a bubbly card; `07-mic-test-light.png` showed a blurry black horizontal streak instead of a calibrated vertical bar meter; `08-practice-dark.png` showed an empty gray textarea pretending to be Messages/Email inside a mostly empty box.
6. **Dishonest status & preview leakage:** `plugin:shell|spawn` toast blocked 8/9 screenshots; `ApiKeyList` hung on `"Loading API keys..."`; `MicCheckForm` showed `"Recording start was cancelled"` under StrictMode with `"Looks good"` enabled; `KeybindingsForm` enabled `"It works"` without detection; `TutorialForm` claimed `"Ready to test"` with unloaded model status.

---

## 3. Target design contract for the rebuild

| Dimension | Contract |
| --- | --- |
| **Layout & Elevation** | Open left task column directly on the window canvas (zero outer card). Right studio stage uses **one** calm tonal plane (`borderRadius: 20px` equivalent via theme scale, subtle overhead radial sheen, whisper hairline edge). **Max 1 surface elevation step** inside each pane. |
| **Header / Wayfinding** | Single compact `56px` bar: `Back` left, minimal hairline segmented ticks centered (`20px` inactive / `36px` active, spring width transition), single concise step label right (never wraps at `640px`). All step titles share one optical top baseline. |
| **Typography** | `TAN-PARADISO` strictly for logo wordmark and greeting (`fonts.css`). `Satoshi` display titles at `28-32px`, weight `500`, tracking `-0.03em`, line-height `1.12`. `Geist Mono` (`tabular-nums`) for dB readouts, model sizes, and step fractions. `Geist Pixel` for 3D keycap legends. |
| **Color & Signal** | Calm neutral obsidian/chalk base + silver/ink chrome (`palette.ts`). **Signal colors appear only for truthful state:** green for live mic signal / detected shortcut / ready engine, amber for caution / unavailable listener / skipped check, red strictly for active recording indicator or hard error. |
| **Corner Radii** | Cohesive macOS precision scale: compact controls `8px`, primary CTAs, inputs, and grouped surface panels `14px`, studio stage `20px`, full capsule reserved exclusively for the live recording pill and switches. |
| **Narrow Viewports (`< md`)** | Order: `Top bar` -> `Title + lead + alerts` -> `Interactive stage` -> `Footer actions`. Zero wrapping collision, zero clipped controls at `640x820` and `800x820`. |
| **Motion** | Compositor-only (`transform`, `opacity`), custom `easeOutQuint` / `springSnappy`, `:active` press feedback (`scale(0.97)`), zero infinite decorative pulses, full `prefers-reduced-motion` collapse to opacity cross-fades. |

### Per-screen craft standard

- **Welcome:** Calm matte studio canvas with ultra-subtle concentric acoustic rings (static under reduced motion). Sculptural logo + `mausVoice` wordmark + one human sentence + three unboxed hairline-separated facts (`Lock`, `Mic`, `HardDrive`, never `Sparkles`) + one crisp primary CTA (`Start setup`). Zero floating outer card box. *(Implementation note: per follow-up review, PR #508 restored `WelcomePage.tsx` and `VectorField.tsx` verbatim from base `c130021`; this entry records the Round 2 design exploration.)*
- **Name:** Label above input, live calm macOS greeting preview directly on the studio stage (no fake dashboard chrome).
- **Processing (Local / API):** Clean segmented switch + Superwhisper-style borderless model rows (`Name`, 6-segment speed/accuracy meter, `tabular-nums` size, at most **one** status label, crisp circular/outlined Download action). Honest `checking` / `error` (with Retry) / `empty` states. Clean unboxed vertical signal flow on the right stage (`Mic` -> `This device` or `Cloud API` -> `Cursor`). API mode calls `loadApiKeys()` when idle.
- **API Keys (BYOK):** Label above input, `Geist Mono` placeholder, generous link spacing (`Get key ↗`), explicit helper below disabled CTA, reuse branch calls `configurePersonalDefaults()` and shows inline error on failure.
- **Permissions:** Apple-style pre-alert copy explaining why and what breaks if skipped, single crisp non-`"Allow"` action button, distinct `unavailable` state without altering native `permissions.rs`.
- **Shortcut:** **Free the 3D onyx `Keycap3d` (`156px`)** directly onto the calm studio stage with soft contact glow under the cap. Requires real key detection (`shortcutDetectedFor`) to enable `It works`; explicit secondary `Skip for now`; honest `unavailable` listener state.
- **Mic Check:** Active device label visible, calibrated **32-bar vertical capsule acoustic meter** + `tabular-nums` level/state readout (zero smeared streak), StrictMode-safe `stillOwns` error filtering, `Looks good` gated on `signalDetected === true`, `Retry` / `Start test` / `Try another mic` / explicit `Skip for now`.
- **Practice:** Realistic miniature native **Message / Email compose surface** directly on the studio stage with a subtle floating dark recording capsule showing actual hotkey cap + honest readiness state (`checking | ready | not-configured | unavailable`). Never claims `"Ready to test"` unless `readiness === "ready"`. Calls `loadApiKeys()` in API mode when idle; real dictation still required to enable `Finish setup`.
