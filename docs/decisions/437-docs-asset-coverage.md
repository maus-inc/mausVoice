# Every capture committed for issue 437, and what the coverage pass found

Date: 2027-01-01
Status: accepted

## Context

The branch carries 993 files under `docs/` against base `492a0398`. A reviewer
reading the diff sees a wall of images and no way to tell which of them anyone
verified. This record is the coverage pass over all of them, and the index that
makes each folder reachable from a tracked file.

Method, run on head `69655456`:

- `git diff --name-only --diff-filter=AMR 492a0398 69655456 -- docs` enumerated
  993 paths: 621 png, 275 webp, 48 gif, 29 md, 9 rs, 5 toml, 5 lock, 1 py.
- Every image was opened and its magic bytes compared with its extension. Zero
  mismatches, so no file is named `.png` while holding something else.
- Dimensions were parsed from the container headers. No image exceeds 4000
  pixels on either axis.
- `sha256` over every file found six byte-identical pairs.
- Every tracked `.md`, `.txt`, `.yml`, `.yaml`, `.json`, `.rs`, `.ts`, `.tsx`,
  `.astro`, `.html` and `.mjs` file was searched for each image name, with brace
  shorthand such as `short-{light,dark}-{slider-2,end}.png` expanded first.

## What the pass found

- Total size 67.4 MiB across the 944 images. The largest single file is
  `docs/assets/437-transcript-feedback/earlier-save-feedback.gif` at 1.87 MiB,
  under the 5 MiB ceiling this repository sets for a committed file. Six files
  exceed 1 MiB and all six are screen recordings, which is what makes them large.
- Six duplicate pairs, for example
  `docs/assets/437-key-narrow/after-alert-dark-800.png` and
  `docs/assets/437-key-narrow/after-dark-800.png`. Each pair sits inside one
  round's folder, where two names describe the same frame. They are left in
  place because the round's record names both, and deleting one would break that
  record. The cost is 0.4 MiB, and the names document intent that a single file
  could not.
- 388 of the 944 images were named by no tracked file, 25.5 MiB of evidence no
  reader could reach from a decision record. Twenty-one folders were entirely
  unreachable. The PR body embeds some of them, but the PR body is not in the
  tree, so a reader of the repository had no path to them.
- The five crates under `docs/prototypes/` are not members of any workspace.
  There is no root `Cargo.toml`, four declare no `[workspace]` and the fifth
  declares its own. No CI job compiles them, so a stale prototype cannot break a
  build, and equally nothing verifies one still compiles. That is the correct
  trade for a prototype and is stated here so nobody assumes coverage that does
  not exist.

## Decision

The index below is the fix for the reachability gap. Every asset folder is named
in a tracked file with its file count and size, so a reader can find the evidence
for any round and a later change that adds or orphans a folder shows up as a diff
in this table. A round that commits captures updates its row in the same commit.

The counts are the guard. If a folder gains files without its count changing
here, the table is stale.

| Folder | Files | Kinds | Size |
| --- | --- | --- | --- |
| `docs/assets` | 8 | 7 png, 1 gif | 0.33 MiB |

Two loose files sit directly in `docs/assets` rather than a round folder, and this record is their only reference: [`437-local-style-uncertain-dark-360-zoom2.png`](assets/437-local-style-uncertain-dark-360-zoom2.png) and [`437-local-style-uncertain-light-360-zoom2.png`](assets/437-local-style-uncertain-light-360-zoom2.png), both 360 pixel wide crops of the style profile panel in its unconfirmed state.
| `docs/assets/437` | 8 | 8 png | 0.20 MiB |
| `docs/assets/437-add-term-compact` | 7 | 6 png, 1 gif | 0.19 MiB |
| `docs/assets/437-add-term-current-chromium` | 2 | 2 png | 0.04 MiB |
| `docs/assets/437-add-term-replacement-scroll` | 4 | 4 png | 0.12 MiB |
| `docs/assets/437-api-key-focus` | 1 | 1 gif | 1.13 MiB |
| `docs/assets/437-audio-current-chromium` | 3 | 3 png | 0.15 MiB |
| `docs/assets/437-audio-focus` | 4 | 4 png | 0.09 MiB |
| `docs/assets/437-audio-short-window` | 15 | 14 png, 1 gif | 0.26 MiB |
| `docs/assets/437-beta-confirm` | 2 | 2 png | 0.13 MiB |
| `docs/assets/437-checklist-focus` | 9 | 8 png, 1 gif | 0.71 MiB |
| `docs/assets/437-chip-focus` | 17 | 16 png, 1 gif | 0.28 MiB |
| `docs/assets/437-clear-focus` | 2 | 2 png | 0.03 MiB |
| `docs/assets/437-default-insertion` | 1 | 1 gif | 0.63 MiB |
| `docs/assets/437-default-typing` | 9 | 8 png, 1 gif | 0.93 MiB |
| `docs/assets/437-delete-account` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-dictionary-context-menu-current-chromium` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-dictionary-partial-failure` | 8 | 8 png | 0.33 MiB |
| `docs/assets/437-dictionary-partial-recovery` | 11 | 8 png, 3 gif | 2.42 MiB |
| `docs/assets/437-dictionary-row-unconfirmed` | 1 | 1 png | 0.02 MiB |
| `docs/assets/437-dictionary-saving-state` | 4 | 3 png, 1 gif | 0.60 MiB |
| `docs/assets/437-elevation-explanation` | 4 | 4 png | 0.10 MiB |
| `docs/assets/437-feature-introduction` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-gpu-guidance` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-header-focus-scroll` | 5 | 4 png, 1 gif | 0.79 MiB |
| `docs/assets/437-history-menu-compact` | 7 | 6 png, 1 gif | 0.19 MiB |
| `docs/assets/437-history-tooltip-focus` | 25 | 24 png, 1 gif | 1.72 MiB |
| `docs/assets/437-history-undo` | 4 | 4 png | 0.19 MiB |
| `docs/assets/437-import-audio-compact` | 7 | 6 png, 1 gif | 0.15 MiB |
| `docs/assets/437-input-permissions` | 4 | 4 png | 0.07 MiB |
| `docs/assets/437-invite-error` | 9 | 8 png, 1 gif | 1.12 MiB |
| `docs/assets/437-invite-long` | 6 | 6 png | 0.13 MiB |
| `docs/assets/437-key-narrow` | 12 | 12 png | 0.66 MiB |
| `docs/assets/437-key-tooltip-focus` | 17 | 16 png, 1 gif | 1.87 MiB |
| `docs/assets/437-keyterms-compact` | 5 | 4 png, 1 gif | 0.19 MiB |
| `docs/assets/437-keyterms-consent` | 6 | 5 png, 1 gif | 0.54 MiB |
| `docs/assets/437-language-busy` | 9 | 8 png, 1 gif | 0.80 MiB |
| `docs/assets/437-language-focus` | 9 | 8 png, 1 gif | 0.93 MiB |
| `docs/assets/437-managed-focus` | 9 | 8 png, 1 gif | 0.24 MiB |
| `docs/assets/437-manual-pair-error` | 9 | 8 png, 1 gif | 1.27 MiB |
| `docs/assets/437-merge-verification` | 10 | 10 png | 0.21 MiB |
| `docs/assets/437-microphone-busy` | 16 | 16 png | 0.74 MiB |
| `docs/assets/437-microphone-compact` | 15 | 15 png | 0.55 MiB |
| `docs/assets/437-microphone-current-chromium` | 1 | 1 png | 0.03 MiB |
| `docs/assets/437-microphone-feedback` | 9 | 8 png, 1 gif | 0.93 MiB |
| `docs/assets/437-microphone-modal` | 2 | 2 png | 0.06 MiB |
| `docs/assets/437-microphone-refresh` | 4 | 4 png | 0.10 MiB |
| `docs/assets/437-overflow-focus` | 17 | 16 png, 1 gif | 0.49 MiB |
| `docs/assets/437-pair-error-focus` | 14 | 12 png, 2 gif | 2.15 MiB |
| `docs/assets/437-password-busy` | 11 | 10 png, 1 gif | 0.44 MiB |
| `docs/assets/437-password-error` | 5 | 4 png, 1 gif | 0.44 MiB |
| `docs/assets/437-permissions-layout` | 3 | 3 png | 0.06 MiB |
| `docs/assets/437-profile-busy` | 9 | 8 png, 1 gif | 0.67 MiB |
| `docs/assets/437-profile-menu` | 13 | 12 png, 1 gif | 0.24 MiB |
| `docs/assets/437-provider-path` | 9 | 8 png, 1 gif | 1.61 MiB |
| `docs/assets/437-provider-short-height` | 29 | 28 png, 1 gif | 0.81 MiB |
| `docs/assets/437-runtime-audit` | 87 | 80 png, 7 webp | 7.57 MiB |
| `docs/assets/437-runtime-audit/dialogs` | 91 | 91 webp | 4.83 MiB |
| `docs/assets/437-runtime-audit/expanded` | 92 | 92 webp | 2.46 MiB |
| `docs/assets/437-runtime-audit/scaling` | 4 | 4 webp | 0.10 MiB |
| `docs/assets/437-runtime-audit/settings` | 81 | 81 webp | 3.74 MiB |
| `docs/assets/437-speed-focus` | 9 | 8 png, 1 gif | 0.94 MiB |
| `docs/assets/437-style-busy` | 11 | 10 png, 1 gif | 0.87 MiB |
| `docs/assets/437-style-confirmations` | 6 | 6 png | 0.26 MiB |
| `docs/assets/437-style-create-discard` | 2 | 2 png | 0.08 MiB |
| `docs/assets/437-style-delete-zoom` | 8 | 8 png | 0.17 MiB |
| `docs/assets/437-style-discard-zoom` | 8 | 8 png | 0.18 MiB |
| `docs/assets/437-style-error` | 5 | 4 png, 1 gif | 0.72 MiB |
| `docs/assets/437-style-picker-create` | 4 | 3 png, 1 gif | 0.73 MiB |
| `docs/assets/437-style-picker-edit` | 8 | 7 png, 1 gif | 0.93 MiB |
| `docs/assets/437-style-picker-name` | 5 | 4 png, 1 gif | 0.67 MiB |
| `docs/assets/437-style-session` | 9 | 8 png, 1 gif | 0.82 MiB |
| `docs/assets/437-style-view-focus` | 9 | 8 png, 1 gif | 1.82 MiB |
| `docs/assets/437-summary-focus` | 9 | 8 png, 1 gif | 0.65 MiB |
| `docs/assets/437-theme-menu` | 5 | 4 png, 1 gif | 0.14 MiB |
| `docs/assets/437-tip-compact` | 4 | 4 png | 0.19 MiB |
| `docs/assets/437-tool-params-target` | 6 | 6 png | 0.19 MiB |
| `docs/assets/437-transcript-busy` | 9 | 8 png, 1 gif | 1.35 MiB |
| `docs/assets/437-transcript-feedback` | 11 | 10 png, 1 gif | 2.32 MiB |
| `docs/assets/437-transcript-reopen` | 1 | 1 png | 0.03 MiB |
| `docs/assets/437-transcript-save` | 9 | 8 png, 1 gif | 1.95 MiB |
| `docs/assets/437-transcript-uncertain-feedback` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-transcript-unconfirmed-save` | 1 | 1 png | 0.03 MiB |
| `docs/assets/437-update-channel` | 5 | 4 png, 1 gif | 0.15 MiB |
| `docs/assets/437-update-notes` | 2 | 2 png | 0.05 MiB |
| `docs/assets/437-zoom-review` | 3 | 3 png | 0.10 MiB |

## What this does not prove

The pass proves each file is a valid image of the size and kind its name claims,
and that each folder is reachable. It does not prove that any frame shows what
its name says. That judgment lives in the round record that cites the folder, and
the frames the pull request embeds above the fold are the ones a reviewer looked
at.
