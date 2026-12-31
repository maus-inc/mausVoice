import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { assertMigrated } from "./check-migrations.mjs";
import { configDir, databasePath, seedProfile } from "./seed-profile.mjs";

const created = [];

const tempDb = ({ ledger = true, profiles = true, rows = 2 } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mausvoice-seed-"));
  created.push(dir);
  const dbPath = path.join(dir, "mausvoice.db");
  const db = new DatabaseSync(dbPath);
  if (profiles) {
    db.exec(
      "CREATE TABLE user_profiles (id TEXT PRIMARY KEY, name TEXT, bio TEXT, onboarded INTEGER NOT NULL DEFAULT 0)",
    );
  }
  if (ledger) {
    db.exec("CREATE TABLE _sqlx_migrations (version INTEGER PRIMARY KEY)");
    for (let version = 1; version <= rows; version += 1) {
      db.exec(`INSERT INTO _sqlx_migrations VALUES (${version})`);
    }
  }
  db.close();
  return dbPath;
};

afterEach(() => {
  for (const dir of created.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("configDir", () => {
  it("matches Tauri's config directory on each desktop platform", () => {
    expect(
      configDir({
        platform: "win32",
        env: { APPDATA: "C:\\Users\\dev\\AppData\\Roaming" },
        home: "C:\\Users\\dev",
      }),
    ).toBe(
      path.join("C:\\Users\\dev\\AppData\\Roaming", "com.mausinc.desktop"),
    );
    expect(configDir({ platform: "darwin", env: {}, home: "/Users/dev" })).toBe(
      path.join(
        "/Users/dev",
        "Library",
        "Application Support",
        "com.mausinc.desktop",
      ),
    );
    expect(
      configDir({
        platform: "linux",
        env: { XDG_CONFIG_HOME: "/home/dev/.config" },
        home: "/home/dev",
      }),
    ).toBe(path.join("/home/dev/.config", "com.mausinc.desktop"));
    expect(configDir({ platform: "linux", env: {}, home: "/home/dev" })).toBe(
      path.join("/home/dev", ".config", "com.mausinc.desktop"),
    );
  });

  it("puts the database beside the config directory", () => {
    expect(
      databasePath({ platform: "linux", env: {}, home: "/home/dev" }),
    ).toBe(
      path.join("/home/dev", ".config", "com.mausinc.desktop", "mausvoice.db"),
    );
  });
});

describe("seedProfile", () => {
  it("inserts the local profile when first launch did not create it", () => {
    const dbPath = tempDb();

    expect(seedProfile(dbPath)).toEqual({ id: "local-user-id", onboarded: 1 });

    const check = new DatabaseSync(dbPath, { readOnly: true });
    const row = check
      .prepare("SELECT name, onboarded FROM user_profiles WHERE id = ?")
      .get("local-user-id");
    check.close();
    expect(row).toEqual({ name: "Emulator User", onboarded: 1 });
  });

  it("marks the row the app created rather than adding a second one", () => {
    const dbPath = tempDb();
    const db = new DatabaseSync(dbPath);
    db.prepare(
      "INSERT INTO user_profiles (id, name, bio, onboarded) VALUES (?, ?, ?, 0)",
    ).run("local-user-id", "Signed Out", "");
    db.close();

    expect(seedProfile(dbPath)).toEqual({ id: "local-user-id", onboarded: 1 });

    const check = new DatabaseSync(dbPath, { readOnly: true });
    const rows = check.prepare("SELECT COUNT(*) AS n FROM user_profiles").get();
    check.close();
    expect(rows).toEqual({ n: 1 });
  });
});

describe("assertMigrated", () => {
  it("reports the ledger a completed first launch wrote", () => {
    expect(assertMigrated({ dbPath: tempDb({ rows: 88 }) })).toEqual({
      applied: 88,
      newest: 88,
    });
  });

  it("fails when the app was stopped before it created the ledger", () => {
    expect(() => assertMigrated({ dbPath: tempDb({ ledger: false }) })).toThrow(
      /No migration ledger/,
    );
  });

  it("fails when the ledger exists but records no migration", () => {
    expect(() => assertMigrated({ dbPath: tempDb({ rows: 0 }) })).toThrow(
      /is empty/,
    );
  });

  it("fails when the ledger has rows but the profile table is missing", () => {
    expect(() =>
      assertMigrated({ dbPath: tempDb({ profiles: false }) }),
    ).toThrow(/only partly migrated/);
  });
});
