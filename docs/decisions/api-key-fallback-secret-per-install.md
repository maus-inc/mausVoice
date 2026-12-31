# The API-key fallback secret is per install on a host with no device id

Date: 2026-12-26

## The problem

`system::crypto` protects stored provider API keys at rest. When neither
`MAUSVOICE_API_KEY_SECRET` (build time) nor `MAUSVOICE_API_KEY_SECRET` (runtime) is set,
the key is derived from a hash of a fixed label, the OS device id, `HOME` and `USER`.

Two gaps followed from that.

1. The device id was read from `/etc/machine-id` on Linux and nowhere else. A container or
   a Debian host that keeps the id in `/var/lib/dbus/machine-id`, or a host that only
   exposes the DMI product UUID, resolved to no id.
2. With no device id the derivation collapsed to label + `HOME` + `USER`, which is the
   same value on every machine that shares a user name. A copied database then decrypted
   anywhere, which is the property the device id was added to prevent.

## The decision

Three parts, each proved by a test in this change.

- Linux resolves the id from `/etc/machine-id`, then `/var/lib/dbus/machine-id`, then
  `/sys/class/dmi/id/product_uuid`, first non-empty wins. `first_non_empty` is a separate
  function so the ordering is tested with temporary files rather than assumed.
- A host with no device id reads a 32-byte random secret from
  `api-key-fallback.secret` in the app config directory, and mints one on first use. The
  secret goes into a temporary file opened with `create_new` and mode 0600, which
  `hard_link` then publishes under the final name. `hard_link` is the step that makes two
  processes starting together agree on the winner, because it never replaces an existing
  file. A filesystem without hard links falls back to `rename`, and the caller re-reads the
  file afterwards, which settles any disagreement. The file sits outside the database, so
  the data does not carry it. The `0600` mode is Unix only, which is why the code gates it
  on `cfg(unix)`; Windows inherits the config directory's ACL, which is already scoped to
  the account the app runs as.
- The derivation label stays `mausvoice-device-fallback-v1`. Rows written before this
  change hashed that label with the machine id, or with neither machine id nor install
  secret. `decryption_candidates` offers the device derivation, the pre-install derivation
  and the legacy derivation in that order, so those rows still open. The candidate list is
  a function rather than an inline `Vec` so a test can state what it contains.

## What it does not do

It does not use an OS keychain. A keychain lookup would be stronger, but it adds a
dependency, a permission prompt on first use, and a failure mode on hosts without a
session keyring. The per-install file reaches the same property, that a copied database is
not enough, with `std::fs` and no new crate. Revisit if a keychain becomes available
without a prompt.

## Evidence

`cargo test --lib -- system::` covers the file creation, reuse, the 0600 mode, the
unwritable-directory path, the derivation changing with the install secret, and the Linux
resolution order. The full local gate record is in the pull request that carries this
change.

## Reuse

A fallback that derives a key from the user profile alone is not protection at rest. When
adding material to a derivation, keep the label and add a candidate for the previous
derivation, or every row written before the change becomes undecryptable.
