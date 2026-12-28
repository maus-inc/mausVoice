# ProviderLogo · third-party marks (`provider-logo`)

- Status: **reused** — the real component and the real vendored artwork.
- Source of truth: `apps/desktop/src/components/common/provider-logos/ProviderLogo.tsx`, `ProviderLogos.tsx` (generated), `apps/desktop/src/assets/provider-logos/` (artwork + a provenance README).
- Used in: `ApiKeyList.tsx` (provider menu, edit caption, key card), `home/YourModelsCard.tsx`, `pages/AiModelsSettingsPage.tsx`, `PersonalApiKeyDialog.tsx`.

## Purpose

Say _which_ provider a setting or a key belongs to, using the provider's own mark.
The mark never replaces the provider's name, and it never encodes whether the
provider is local or remote — that is a security claim and it lives in prose.

## Artwork

Vendored SVG in `apps/desktop/src/assets/provider-logos/`, generated into
`ProviderLogos.tsx` by `pnpm --filter desktop run gen:provider-logos`. Never
hot-linked: the Tauri CSP allows `img-src 'self' asset: data: blob:` only, and a
remote fetch would tell a third party that settings were opened.

Three kinds of mark, one rule each. The tables below are read from the vendored
files when this spec is generated, so they cannot drift from the artwork:

| Kind            | Marks                                                                                                     | Rule                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Colour          | `azure`, `cerebras`, `claude`, `deepseek`, `gemini`, `groq`                                               | drawn exactly as published, one file for both schemes          |
| Ink             | `assemblyai`, `deepgram`, `elevenlabs`, `ollama`, `openai`, `soniox`, `xai`                               | `currentColor`, so the mark follows the surrounding text ink   |
| Per-scheme pair | `gladia` with `gladia-dark`, `openrouter` with `openrouter-mono`, `speechmatics` with `speechmatics-dark` | the base file on light, the `-dark` or `-mono` sibling on onyx |

A mark is never recoloured, tinted with the app palette, put on a coloured chip,
outlined, rotated or stretched. A provider with no verifiable published mark
renders nothing, and the name beside it carries the identity; the asset README
records which providers those are and why.

## Contrast

Colour marks clear the 3:1 floor for a non-text graphic on the surface they are
drawn on, measured by `ProviderLogo.test.tsx`. Ratios below are computed from
the same fills at generation time; a paired file is measured only on the surface
its sibling does not cover, because that is the surface it is used on.

| Mark file               | Measured                                                 |
| ----------------------- | -------------------------------------------------------- |
| `azure.svg`             | `#0089D6` on `#FFFFFF` 3.78; `#0089D6` on `#161617` 4.78 |
| `cerebras.svg`          | `#f15a29` on `#FFFFFF` 3.37; `#f15a29` on `#161617` 5.37 |
| `claude.svg`            | `#d97757` on `#FFFFFF` 3.12; `#d97757` on `#161617` 5.79 |
| `deepseek.svg`          | `#4d6bfe` on `#FFFFFF` 4.33; `#4d6bfe` on `#161617` 4.18 |
| `gemini.svg`            | `#3186FF` on `#FFFFFF` 3.51; `#3186FF` on `#161617` 5.15 |
| `gladia-dark.svg`       | `#FFFFFF` on `#161617` 18.08                             |
| `gladia.svg`            | `#141A2A` on `#FFFFFF` 17.34                             |
| `groq.svg`              | `#F55036` on `#FFFFFF` 3.45; `#F55036` on `#161617` 5.24 |
| `openrouter.svg`        | `#7624f4` on `#FFFFFF` 6.31                              |
| `speechmatics-dark.svg` | `#FFFFFF` on `#161617` 18.08                             |
| `speechmatics.svg`      | `#0d3c48` on `#FFFFFF` 11.95                             |

## Sizes

12px (default) and 13px (crisp preset and automatic optical step for wide or
fine-stroke marks: OpenRouter, DeepSeek, Azure, OpenAI, Cerebras) as a
bottom-right corner overlay on the `Your models` overview card over 24px or
26px stock job glyphs via a transparent radial CSS mask cutout, 14px in a key
card caption, 16px in the provider menu and disclosure sentence, 20px in
`PersonalApiKeyDialog`, and 22px leading a settings row. House rule
(`.agents/skills/brand/references/logo-usage-rules.md`): 24px minimum for a mark
standing alone, so a mark is never the only thing labelling a control at these
sizes — the name is always beside it (including on degraded `Re-enter key` and
`Needs attention` rows).

## Accessibility

`aria-hidden` wherever the provider's name is already rendered. `role="img"` plus
`aria-label` only where the mark is the sole identifier. The box is a
non-interactive `span`; a mark is never a button.

## Live-spec mapping

Size is patch-only: the value lives at each call site, not in the theme.
