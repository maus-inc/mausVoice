import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

// A fresh install lands on onboarding, which renders no title bar and no
// profile dialog, so the window-chrome specs skip there. Seeding the local
// profile as onboarded is what lets a WebDriver run exercise the bar with a
// dialog open. `getIsOnboarded` reads `user_profiles.onboarded` for the
// effective user, and a signed-out app resolves that to `LOCAL_USER_ID`.

export const LOCAL_USER_ID = "local-user-id";
export const APP_IDENTIFIER = "com.mausinc.desktop";
export const DB_FILENAME = "mausvoice.db";

/** Mirrors Tauri's `app_config_dir()` for the three desktop targets. */
export const configDir = ({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) => {
  if (platform === "win32") {
    const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
    return path.join(appData, APP_IDENTIFIER);
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", APP_IDENTIFIER);
  }
  const xdg = env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return path.join(xdg, APP_IDENTIFIER);
};

export const databasePath = (options) =>
  path.join(configDir(options), DB_FILENAME);

const SEED_SQL = `
INSERT INTO user_profiles (id, name, bio, onboarded, has_finished_tutorial, onboarded_at, created_at)
VALUES (?, 'Emulator User', '', 1, 1, datetime('now'), datetime('now'))
ON CONFLICT(id) DO UPDATE SET
  onboarded = 1,
  has_finished_tutorial = 1,
  onboarded_at = COALESCE(user_profiles.onboarded_at, datetime('now'));
`;

/**
 * Marks the local profile as onboarded. Returns the row read back, so a caller
 * can fail on a write the database accepted but the app would not see.
 */
export const seedProfile = (dbPath) => {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(SEED_SQL).run(LOCAL_USER_ID);
    const row = db
      .prepare(
        "SELECT id, onboarded, has_finished_tutorial FROM user_profiles WHERE id = ?",
      )
      .get(LOCAL_USER_ID);
    if (!row || row.onboarded !== 1) {
      throw new Error(
        `seeded profile is not onboarded: ${JSON.stringify(row ?? null)}`,
      );
    }
    return row;
  } finally {
    db.close();
  }
};

const main = () => {
  const dbPath = process.argv[2] ?? databasePath();
  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `No database at "${dbPath}". Launch the app once so it creates the file and runs the migrations, then seed it.`,
    );
  }
  const row = seedProfile(dbPath);
  console.log(`Seeded ${dbPath}: ${JSON.stringify(row)}`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
