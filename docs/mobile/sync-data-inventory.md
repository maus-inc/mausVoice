# Sync data inventory

This inventory traces every persistent user-data entity in the checked-out desktop schema to a sync group, a direction and a conflict policy. The desktop schema is read from `apps/desktop/src-tauri/src/db/migrations`. The Android stores are in `apps/android/app/src/main/kotlin/com/mausvoice/mobile/data`.

## Envelope

Every synced record uses the shared `SyncRecord` contract in `packages/mobile-link/src/index.ts`, `apps/android/.../core/LinkProtocol.kt` and `apps/android/.../core/SyncMerge.kt`.

| Field | Meaning |
|---|---|
| `groupId` | One of the eleven sync groups below. |
| `schemaVersion` | Per-record schema version. |
| `id` | Stable entity ID. |
| `originDeviceId` | Device that produced the change. |
| `originSeq` | Monotonic per-origin sequence. |
| `updatedAt` | ISO-8601 edit time. |
| `deleted` | Tombstone marker. |
| `deletionSeq` | Revision that deleted the record. |
| `payload` | Validated JSON object. |

`SyncMerge.resolve` compares `(updatedAt, originDeviceId)` for last-writer-wins. An exact tie goes to the record with `deleted = true`, then to the lexicographically larger `originDeviceId`. Append-only groups keep the first record and accept a later tombstone. Applying the same record twice returns the existing record, so batches are idempotent.

## Groups

| Group | Desktop entity and source | Direction | Policy | Android store | Status |
|---|---|---|---|---|---|
| `profile` | `user_profiles` (`001_user_profiles.sql`, `089_user_profile_timestamps.sql`) | both | LWW | `AppPreferences` | DEFERRED. No desktop projection or phone capture. |
| `preferences` | `user_preferences` (`015_user_preferences.sql` and later columns) | both | LWW | `AppPreferences` | DEFERRED. Settings sync through `settings.get` and `settings.update` only, not record sync. |
| `providers` | `api_keys` non-secret columns (`009`, `026`, `034`, `035`, `036`) | both | LWW | `AppPreferences` | DEFERRED. Secrets stay local. |
| `styles` | `tones` (`018`, `022`, `049`, `050`) | both | LWW | `AppPreferences.stylePrompt` | DEFERRED. Only one selected prompt is stored on the phone. |
| `dictionary` | `terms` (`003_terms.sql`, `012_terms_is_replacement.sql`) | both | LWW | `DictionaryStore` | IMPLEMENTED. Durable queue, projection into `terms`, desktop capture and backfill. |
| `replacements` | `terms.is_replacement` rows | both | LWW | `ReplacementStore` | IMPLEMENTED. Same path as dictionary. |
| `history` | `transcriptions` (`002`, `047`, `057`, `062`) | both | append-only | `HistoryStore` | DEFERRED. The phone does not queue or project history records. |
| `chat` | `conversations`, `chat_messages` (`063`) | both | append-only | `ChatStore` | PARTIAL. The phone queues, projects and explicitly opts in. The desktop stores the records in `link_sync_records` but does not yet project them into `conversations` or `chat_messages`. |
| `usage` | `daily_word_activity`, `daily_word_activity_events`, `user_word_stats` (`014`, `091`) | both | append-only | none | DEFERRED. Nothing is derived or synced. |
| `targets` | `app_targets` (`019`, `020`, `023`, `032`, `068`) | desktop to Android | LWW | none | NOT IMPLEMENTED. No portable target mapping. |
| `agent` | agent preferences inside `user_preferences` (`037`, `053`) | both | LWW | `AppPreferences` | DEFERRED. No agent control or record capture. |

## Local-only domains

These are deliberately excluded from every sync payload.

| Domain | Source | Reason |
|---|---|---|
| Raw audio | `transcriptions.audio_path`, `008`, `090` | Large, device-specific and privacy-sensitive. Android deletes the WAV after transcription. |
| API keys and credentials | `api_keys.encrypted_key`, `009` | Secrets. Android stores them in `EncryptedSharedPreferences` and never queues them. |
| Paired-device credentials and TLS keys | `paired_remote_devices` (`058`, `059`) | Local trust material. The v2 design issues a new credential per device. |
| Hotkeys | `hotkeys` (`004`) | Desktop-only input surface. |
| Pill position and visibility | `pill_position` (`097`), `046` | Device-specific display state. |
| Microphone and audio routes | `006`, `041`, `098` | Hardware-specific. |
| Local model and GPU settings | `030`, `052`, `054` | Machine-specific runtime. |
| Diagnostics, logs and crash dumps | `apps/desktop/src-tauri/src/system/diagnostics.rs` | Not user data and may contain paths. |
| Incognito records | `045_incognito_mode.sql` | The user asked for them not to persist or sync. |
| Active permission grants and pending approvals | agent and tool state | Local security state. |
| `last_seen_feature`, `user_cohort`, `user_referral_source`, `ignore_update_dialog`, `user_company_title` | `038`, `042`, `055`, `043`, `044` | Product telemetry or UI state, not portable user data. |

## Credential transfer

No credential transfer is implemented. The policy is:

1. Ordinary sync never includes an API key.
2. A future explicit transfer must name the provider, confirm on both devices, use the pinned TLS channel, store the key in platform-protected storage and show a completion result.
3. A key must never appear in logs, a sync snapshot or a remote read response.

## Conflict and recovery rules

- LWW groups resolve by `(updatedAt, originDeviceId)` and deletion wins an exact tie.
- Append-only groups insert a stable ID once and never overwrite it. A tombstone is accepted.
- Tombstones stay in the queue until the peer acknowledges the batch. `OfflineChangeQueue` keeps them durable across restarts.
- A batch is applied in one store commit. A partial batch cannot leave a group half-applied. The Android store keeps every record and tombstone; it does not evict by count.
- A missing or unreadable local store returns an empty result, not a deletion. The sync runner must not send a full snapshot when the local store reports a load failure.
- Pagination is bounded by `LINK_MAX_SYNC_BATCH_RECORDS` (200). The frame limit is 1 MiB.
- Schema versions are carried per record. An unknown newer version is rejected rather than coerced.

## Android implementation status

Implemented and unit tested:

- `SyncMerge`, `SyncEngine`, `OfflineChangeQueue`, `SyncStore`.
- The queue persists to `SharedPreferences` and reloads after a restart.
- Local dictionary and replacement edits allocate a distinct origin sequence and queue.
- Incoming records are validated against their enclosing group, merged and acknowledged. A disabled group is dropped before persistence and its cursor does not advance. The acknowledgement carries the rejected record ids, and the phone keeps those records queued.
- Incoming dictionary, replacement and chat records project into the phone stores and update the UI flows.
- The Link client sends `SyncPush` and applies `SyncPull` for the enabled dictionary, replacement and chat groups. Chat is opt-in and off by default.
- The sync cursor is keyed by paired desktop device ID and group.
- A local edit triggers a sync when the session is already connected.

Implemented on the desktop host:

- `link_sync_records` storage with per-group merge, tombstones, revision cursors and pagination.
- Inbound record validation for schema version, identity and payload size.
- `SyncPush` and `SyncPull` handlers behind the `sync` capability.
- Projecting `dictionary` and `replacements` records into the desktop `terms` table.
- Capturing desktop term create, update and delete into `link_sync_records`, with a backfill of existing terms when the host starts.

Not implemented in this branch:

- Projecting profile, preferences, providers, styles, history, chat, usage, targets or agent groups into desktop application tables. Chat records reach `link_sync_records` only.
- Capturing desktop edits for those groups.
- End-to-end pagination and acknowledgement against a real desktop.
- Derived usage counts and chat conversation reconciliation.
