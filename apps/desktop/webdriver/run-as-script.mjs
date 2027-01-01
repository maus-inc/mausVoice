import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// `process.argv[1]` keeps the path the caller typed, which can be a symlink,
// while `import.meta.url` resolves the real file. Comparing the resolved paths
// means a symlinked invocation still runs `main`.
const samePath = (left, right) => realpathSync(left) === realpathSync(right);

const isEntryPoint = (moduleUrl) => {
  if (process.argv[1] === undefined) return false;
  return samePath(process.argv[1], fileURLToPath(moduleUrl));
};

/**
 * Runs `main` when this module's file is the process entry point, and stays
 * quiet when a test imports it. Both scripts in this folder are run by the
 * workflow and imported by their tests, so the guard and the error reporting
 * live here once.
 */
export const runAsScript = (moduleUrl, main) => {
  if (!isEntryPoint(moduleUrl)) return;
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
};
