import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { assertMigrated } from "./check-migrations.mjs";
import { configDir, databasePath, seedProfile } from "./seed-profile.mjs";

const created = [];

// The ledger the app writes has gaps, because migrations are retired and folded,
// and its newest version sits well above its row count. These are versions the
// repository registers, kept short enough to read.
const REGISTERED_VERSIONS = [1, 2, 3, 4, 5, 69, 70, 89, 99, 100, 101, 106];

const tempDb = ({
  ledger = true,
  profiles = true,
  versions = REGISTERED_VERSIONS,
  failed = [],
} = {}) => {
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
    db.exec(
      "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, success BOOLEAN NOT NULL, checksum BLOB NOT NULL, execution_time BIGINT NOT NULL)",
    );
    const insert = db.prepare(
      "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (?, ?, ?, ?, ?)",
    );
    for (const version of versions) {
      insert.run(
        version,
        `migration ${version}`,
        failed.includes(version) ? 0 : 1,
        new Uint8Array([0]),
        0,
      );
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
      path.win32.join(
        "C:\\Users\\dev\\AppData\\Roaming",
        "com.mausinc.desktop",
      ),
    );
    expect(
      configDir({ platform: "win32", env: {}, home: "C:\\Users\\dev" }),
    ).toBe(
      path.win32.join(
        "C:\\Users\\dev",
        "AppData",
        "Roaming",
        "com.mausinc.desktop",
      ),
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
    expect(assertMigrated({ dbPath: tempDb() })).toEqual({
      applied: REGISTERED_VERSIONS.length,
      newest: 106,
      failed: 0,
    });
  });

  it("fails when a migration row records a failure", () => {
    expect(() => assertMigrated({ dbPath: tempDb({ failed: [106] }) })).toThrow(
      /records 1 failed migration/,
    );
  });

  it("fails when the app was stopped before it created the ledger", () => {
    expect(() => assertMigrated({ dbPath: tempDb({ ledger: false }) })).toThrow(
      /No migration ledger/,
    );
  });

  it("fails when the ledger exists but records no migration", () => {
    expect(() => assertMigrated({ dbPath: tempDb({ versions: [] }) })).toThrow(
      /is empty/,
    );
  });

  it("fails when the ledger has rows but the profile table is missing", () => {
    expect(() =>
      assertMigrated({ dbPath: tempDb({ profiles: false }) }),
    ).toThrow(/only partly migrated/);
  });

  it("runs the script when it is started through a symlink", () => {
    // `process.argv[1]` keeps the symlink path while `import.meta.url` resolves
    // the real file, so the entry guard has to compare resolved paths or the
    // command exits zero without doing anything.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mausvoice-link-"));
    created.push(dir);
    const link = path.join(dir, "seed-profile.mjs");
    fs.symlinkSync(
      fileURLToPath(new URL("./seed-profile.mjs", import.meta.url)),
      link,
    );
    let message = "";
    try {
      execFileSync(process.execPath, [link], {
        // Each platform reads a different variable, and the child resolves its
        // own config directory, so all four point at the temp directory.
        env: {
          ...process.env,
          XDG_CONFIG_HOME: dir,
          APPDATA: dir,
          HOME: dir,
          USERPROFILE: dir,
        },
        stdio: "pipe",
      });
    } catch (error) {
      message = String(error.stderr);
    }
    // The seeded run finds no database and says so, which only `main` does.
    expect(message).toMatch(/No database at/);
  });
});
