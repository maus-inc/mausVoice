import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { databasePath } from "./seed-profile.mjs";

// The launch step waits for the app's own `startup stage=setup-complete` log
// line before it stops the app, which is when the migrations have finished.
// This asserts the ledger that run wrote is usable, so a database stopped
// early fails here with a named reason instead of inside the seed.

export const readLedger = (db) => {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .get();
  if (!table) return null;
  // A failed migration keeps its row, so counting rows would report a broken
  // database as migrated. `success` is what separates the two.
  const row = db
    .prepare(
      `SELECT COUNT(*) AS rows,
              COALESCE(SUM(CASE WHEN success THEN 1 ELSE 0 END), 0) AS applied,
              COALESCE(MAX(CASE WHEN success THEN version END), 0) AS newest
         FROM _sqlx_migrations`,
    )
    .get();
  return {
    applied: row.applied,
    newest: row.newest,
    failed: row.rows - row.applied,
  };
};

export const assertMigrated = ({ dbPath = databasePath() } = {}) => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const ledger = readLedger(db);
    if (ledger === null) {
      throw new Error(
        `No migration ledger at "${dbPath}". The app creates it on first launch, so this database was never opened by the app.`,
      );
    }
    if (ledger.failed > 0) {
      throw new Error(
        `The migration ledger at "${dbPath}" records ${ledger.failed} failed migration(s), so the database is only partly migrated.`,
      );
    }
    if (ledger.applied === 0) {
      throw new Error(
        `The migration ledger at "${dbPath}" is empty. The app was stopped before it applied any migration.`,
      );
    }
    const profiles = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_profiles'",
      )
      .get();
    if (!profiles) {
      throw new Error(
        `The migration ledger at "${dbPath}" has ${ledger.applied} rows but no user_profiles table, so the database is only partly migrated.`,
      );
    }
    return ledger;
  } finally {
    db.close();
  }
};

const main = () => {
  const dbPath = databasePath();
  const ledger = assertMigrated({ dbPath });
  console.log(
    `Migrations complete at ${dbPath}: ${ledger.applied} applied, newest ${ledger.newest}`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
