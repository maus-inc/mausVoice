import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { databasePath } from "./seed-profile.mjs";

// The database file appears before the migrations finish, so a caller that
// stops the app as soon as the file exists can leave `_sqlx_migrations` half
// applied. This waits for the ledger to stop growing, which is the only signal
// the app publishes without a second process to ask.

const QUIET_MS = 3_000;
const TIMEOUT_MS = 120_000;
const POLL_MS = 500;

const readLedger = (db) => {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .get();
  if (!table) return null;
  return db
    .prepare(
      "SELECT COUNT(*) AS applied, COALESCE(MAX(version), 0) AS newest FROM _sqlx_migrations",
    )
    .get();
};

const describe = (ledger) =>
  ledger === null
    ? "no migration ledger yet"
    : `${ledger.applied} applied, newest ${ledger.newest}`;

export const waitForMigrations = async ({
  dbPath = databasePath(),
  quietMs = QUIET_MS,
  timeoutMs = TIMEOUT_MS,
  pollMs = POLL_MS,
} = {}) => {
  // Read-only, because the app is still running and owns the writes. A reader
  // can still meet `SQLITE_BUSY` while a migration commits, so an unreadable
  // poll restarts the quiet window instead of failing the run.
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const deadline = Date.now() + timeoutMs;
  let previous = null;
  let stableSince = null;
  let lastError = null;
  try {
    for (;;) {
      let ledger = null;
      try {
        ledger = readLedger(db);
        lastError = null;
      } catch (error) {
        lastError = error;
        stableSince = null;
        previous = null;
      }
      const current = JSON.stringify(ledger);
      if (lastError === null) {
        if (current !== previous) {
          previous = current;
          stableSince = Date.now();
        } else if (
          ledger !== null &&
          stableSince !== null &&
          Date.now() - stableSince >= quietMs
        ) {
          return ledger;
        }
      }
      if (Date.now() > deadline) {
        const reason =
          lastError === null ? describe(ledger) : `unreadable: ${lastError}`;
        throw new Error(
          `the migration ledger did not settle in ${timeoutMs}ms: ${reason}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  } finally {
    db.close();
  }
};

const main = async () => {
  const dbPath = databasePath();
  const ledger = await waitForMigrations({ dbPath });
  console.log(`Migrations settled at ${dbPath}: ${describe(ledger)}`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
