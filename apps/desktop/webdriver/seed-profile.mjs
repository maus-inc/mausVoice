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

// The separator flavour follows the target, not the host, so a POSIX runner can
// assert the Windows branch against a Windows-shaped path.
const pathFor = (platform) => (platform === "win32" ? path.win32 : path.posix);

/** Mirrors Tauri's `app_config_dir()` for the three desktop targets. */
export const configDir = ({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) => {
  const p = pathFor(platform);
  if (platform === "win32") {
    const appData = env.APPDATA ?? p.join(home, "AppData", "Roaming");
    return p.join(appData, APP_IDENTIFIER);
  }
  if (platform === "darwin") {
    return p.join(home, "Library", "Application Support", APP_IDENTIFIER);
  }
  const xdg = env.XDG_CONFIG_HOME ?? p.join(home, ".config");
  return p.join(xdg, APP_IDENTIFIER);
};

export const databasePath = (options = {}) =>
  pathFor(options.platform ?? process.platform).join(
    configDir(options),
    DB_FILENAME,
  );

// A fresh database is built from the consolidated schema, so a column that an
// older migration added may not exist here. Only `onboarded` is written, and
// the row is inserted only when the app did not create it at first launch.
const MARK_ONBOARDED = "UPDATE user_profiles SET onboarded = 1 WHERE id = ?";
const INSERT_PROFILE =
  "INSERT INTO user_profiles (id, name, bio, onboarded) VALUES (?, 'Emulator User', '', 1)";

/**
 * Marks the local profile as onboarded. Returns the row read back, so a caller
 * can fail on a write the database accepted but the app would not see.
 */
export const seedProfile = (dbPath) => {
  const db = new DatabaseSync(dbPath);
  try {
    const marked = db.prepare(MARK_ONBOARDED).run(LOCAL_USER_ID);
    if (marked.changes === 0) db.prepare(INSERT_PROFILE).run(LOCAL_USER_ID);
    const row = db
      .prepare("SELECT id, onboarded FROM user_profiles WHERE id = ?")
      .get(LOCAL_USER_ID);
    if (row?.onboarded !== 1) {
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
  // The path comes from the platform's config directory only. A caller-supplied
  // path would be an argument that reaches a database connection, and this
  // script has no reason to open a database the app does not own.
  const dbPath = databasePath();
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
