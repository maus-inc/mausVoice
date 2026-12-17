# Android link review triage: keep the cleartext and migration boundaries narrow

Date: 2026-12-12
Status: accepted

## Context

The Kilo review on pull request 466 raised four items that the Android and link
code intentionally leaves as they are. Three are security boundaries, and one
is a bounded queue. Changing any of them for a review warning would widen a
boundary the app already keeps small.

## Decision

- Direct IPv6 literal provider URLs stay rejected. `localhost` is on the
  cleartext allowlist and reaches both `127.0.0.1` and `::1`; adding `::1` or
  `[::1]` to `network_security_config.xml` widens the cleartext domain list
  without adding a reachable provider. The pair URI host parser still accepts
  compressed IPv6 such as `fe80::1` because that host is compared, not fetched
  over cleartext HTTP.
- The offline change queue stays capped at 5,000 entries. Eviction is a
  documented tradeoff, not silent corruption: the local sync store retains the
  record, and the cap protects the phone from unbounded preference growth. A
  user-facing overflow notice needs a UI surface and is follow-up work.
- SQLite migrations stay forward-only. Version 103 adds `link_v2_host` and
  version 104 adds sync capture with `IF NOT EXISTS`; `db/mod.rs` records each
  applied version. A down migration would violate the repository migration
  policy and cannot be exercised by the app.
- TLS keeps `with_no_client_auth()`. The desktop authenticates to the phone by
  leaf-certificate pinning, and the phone authenticates inside the application
  protocol with its per-device credential. There is no client certificate to
  present before pairing exists.

## Consequences

The review threads for these items are answered with this reasoning rather
than code changes. Any future change to these boundaries needs a named
consumer, a security review, and an update to this record.
