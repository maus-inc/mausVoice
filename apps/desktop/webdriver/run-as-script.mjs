import { fileURLToPath } from "node:url";

/**
 * Runs `main` when this module's file is the process entry point, and stays
 * quiet when a test imports it. Both scripts in this folder are run by the
 * workflow and imported by their tests, so the guard and the error reporting
 * live here once.
 */
export const runAsScript = (moduleUrl, main) => {
  if (process.argv[1] !== fileURLToPath(moduleUrl)) return;
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
};
