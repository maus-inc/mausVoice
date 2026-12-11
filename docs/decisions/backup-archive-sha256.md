# Backup archive identity is a raw SHA-256 checked before decryption

Date: 2026-12-07
Status: accepted

## Context

The restore dialog records the archive size, modification time and SHA-256 when it inspects a backup, then sends all three back when the user restores. The first implementation of `sha256_file` passed its finalized digest into `sha256_hex`, which hashes its input. The archive digest was therefore the SHA-256 of the SHA-256, not a standard digest of the file. A test that compared the streaming hash with an in-memory hash failed and exposed the double hash.

## Decision

Hash the raw digest bytes with one shared lowercase hex helper, and keep `sha256_hex` as the one-shot API for byte slices. `sha256_file` streams 64 KiB chunks and formats the digest directly. Restore checks the recorded size, modification time and SHA-256 before it decrypts or stages anything, so a replaced archive fails before its contents are read.

## Consequences

The preview digest matches `sha256sum`, so a user or an external tool can compare it. Restore rejects an archive that changed after inspection without spending decryption time. Any future streaming hash must format the digest itself and never pass it through the one-shot helper.
