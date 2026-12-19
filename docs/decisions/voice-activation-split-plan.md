# Voice activation split plan

Status: proposed, awaiting the human's yes. Nothing here has been executed.

Measured on head `035f618e` against base `arena/0.1.6-consolidation` at
`07b21007`.

## The question

Should the four safety fixes land before the wake feature, so the fixes are
reviewed and merged without the unproven feature riding along?

## What the branch contains

228 commits from base to head, 19 of them base merges and 209 code commits.

At base, none of the feature exists:

```
$ git ls-tree 07b21007 apps/desktop/src-tauri/src/voice_activation/ | wc -l
0
$ git show 07b21007:apps/desktop/src-tauri/src/commands.rs | grep -c voice_activation
0
$ git ls-tree 07b21007 apps/desktop/src/actions/voice-activation.actions.ts | wc -l
0
```

The module starts at `c0ccdde6`, "add offline phrase state machine, audio tap,
and preferences". The renderer actions file arrives in `75935700`, "wire the
local voice activation pipeline and settings".

## The four safety fixes and the commits that carry them

| Fix | Commits | Files they change |
| --- | --- | --- |
| Stop contract | `6c9f35ff`, `8cc06762`, `bd7a01b8`, `99d427a1` | `voice_activation/state.rs`, `voice_activation/worker.rs`, `components/root/DictationSideEffects.tsx` |
| Teardown deadline | `1ccdf3c1` | `commands.rs`, `platform/audio.rs`, `voice_activation/service.rs`, `voice_activation/worker.rs` |
| Capture-health reporting | `1ccdf3c1`, `b9474a35` | `platform/audio.rs`, `platform/mod.rs`, `voice_activation/worker.rs` |
| Post-write stop | `c6b56f78`, `e316c5a2` | `actions/voice-activation.actions.ts` |

`1ccdf3c1` carries three of the four on its own, which is why a per-fix split
cannot separate them without rewriting that commit.

## Why "fixes first" does not work as proposed

Every one of those commits edits code that only exists on this branch. I tested
the proposal instead of arguing it. In a detached worktree at the base commit:

```
$ git worktree add --detach /tmp/split-test 07b21007
$ cd /tmp/split-test && git cherry-pick --no-commit 1ccdf3c1
CONFLICT (content): Merge conflict in apps/desktop/src-tauri/src/commands.rs
CONFLICT (content): Merge conflict in apps/desktop/src-tauri/src/platform/audio.rs
CONFLICT (content): Merge conflict in apps/desktop/src-tauri/src/platform/mod.rs
CONFLICT (modify/delete): apps/desktop/src-tauri/src/voice_activation/service.rs deleted in HEAD and modified in 1ccdf3c1
CONFLICT (modify/delete): apps/desktop/src-tauri/src/voice_activation/worker.rs deleted in HEAD and modified in 1ccdf3c1
CONFLICT (modify/delete): apps/desktop/src/actions/voice-activation.actions.test.ts deleted in HEAD and modified in 1ccdf3c1
```

The same test on the other three representatives conflicts as well:

```
1ccdf3c1  CONFLICT (8 markers)
c6b56f78  CONFLICT (3 markers)
8cc06762  CONFLICT (3 markers)
59f0fe5c  CONFLICT (2 markers)
```

A fix that repairs a worker cannot land before the worker exists. Forcing it
would mean writing the module against the base, which is the feature, delivered
under a different name.

## Options

### A. Safety fixes first, as proposed

Rejected on the evidence above. The fixes have no host at base, and the one
commit that carries three of them (`1ccdf3c1`) cannot be split without rewriting
it, which the history rule forbids.

### B. One PR, feature behind its off-by-default flag

This is the current shape. `voice_activation_enabled` defaults to 0 in
`src-tauri/src/db/migrations/103_voice_activation.sql`, and
`preferences.repo.ts` maps an absent value through `orFalse`, so a merged build
behaves exactly like today's for every user who does not switch the feature on.

Landing order: nothing to reorder. Base: `arena/0.1.6-consolidation`. Gate
before the flag is ever turned on for a user: the hardware acceptance run in
`docs/decisions/voice-activation-hardware-acceptance.md`.

Cost: one PR, 228 commits, the review load already spent. Risk: an unproven
path ships behind a switch that is off, and the acceptance run is the only thing
standing between that and a default-on release.

### C. Extract the feature-independent slice first

A small number of commits do not touch a voice activation file. The candidates:

| Commit | Subject | Note |
| --- | --- | --- |
| `5bac4350` | docs: withdraw the evidence-follows-code rule from AGENTS.md | docs only |
| `c2ac7933`, `d703665e` | unchecked switch thumb is ink in light mode | `theme.ts` and its test; check whether the switch predates the feature |
| `c4a3e452` | db: rustfmt the upgrade test | one file, `db/preferences_queries.rs` |
| `44275141`, `1ad1b3c7` | i18n catalog regeneration | generated files |
| `502757cb` | comment on the pagehide listener | one comment |

Cost: one extra PR off base with 5 to 8 commits, about two review rounds, then a
base merge on the feature branch. Git resolves the duplicate content as already
applied, so the merge is clean and every SHA the review threads point at stays
valid. The benefit is a smaller feature diff, not a safer one, because none of
these commits touches the wake path.

Recommendation: take B. Take C only for `c2ac7933` and `d703665e` if you want
the light-mode switch fix in users' hands before the feature lands. The rest of
the slice is housekeeping that can ride with the feature.

## Mechanics if C is chosen

1. Cut `chore/design-ink` from `07b21007`, cherry-pick `c2ac7933` and
   `d703665e`, open the PR against `arena/0.1.6-consolidation`.
2. After it merges, fetch the base and merge it into `feat/415-voice-activation`
   with a merge commit. Never rebase, because the review threads point at SHAs.
3. Re-run the full gate on the merged tree. The duplicate commits remain in the
   feature branch history and disappear from the diff, because the content is
   identical.

## What I need

The word yes, and which option. Nothing in this document changes the branch
until then.
