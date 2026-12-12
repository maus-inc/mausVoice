CREATE TABLE IF NOT EXISTS link_host_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    device_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS link_devices (
    device_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    credential_id TEXT NOT NULL UNIQUE,
    credential_salt TEXT NOT NULL,
    credential_ciphertext TEXT NOT NULL,
    scopes TEXT NOT NULL,
    paired_at TEXT NOT NULL,
    last_seen_at TEXT,
    revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_link_devices_paired_at
    ON link_devices(paired_at);

CREATE TABLE IF NOT EXISTS link_sync_records (
    group_id TEXT NOT NULL,
    id TEXT NOT NULL,
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    schema_version INTEGER NOT NULL,
    origin_device_id TEXT NOT NULL,
    origin_seq INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL,
    deletion_seq INTEGER,
    payload TEXT,
    UNIQUE(group_id, id)
);

CREATE INDEX IF NOT EXISTS idx_link_sync_records_group_revision
    ON link_sync_records(group_id, revision);

CREATE TABLE IF NOT EXISTS link_delivery_receipts (
    device_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    PRIMARY KEY(device_id, event_id)
);

CREATE TABLE IF NOT EXISTS link_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
