// Shared filesystem walking for the release scripts.
//
// The artifact guards and the manifest builder all answer the same question,
// "which files are under these paths", and they must agree on what a missing
// path means, so the walk lives here once.

import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Every file under the given paths, depth first.
 *
 * A path that does not exist comes back as `{ missing }` so the caller decides
 * whether that is a failure. A directory that disappears mid-walk reads as
 * empty, because a matrix leg that produced nothing leaves nothing to walk;
 * any other filesystem error is rethrown, since treating an unreadable bundle
 * directory as missing or empty is how a release ships without that platform.
 * That applies to `stat` as well as `readdir`: a directory can allow listing
 * and deny search on its children, and a caller that read that as absent would
 * drop the architecture those children belong to.
 *
 * @param {string[]} targets
 * @returns {Promise<Array<{file?: string, missing?: string}>>}
 */
export async function walkFiles(targets) {
  const found = [];
  const queue = [...targets];
  while (queue.length) {
    const current = queue.pop();
    const stats = await fs.stat(current).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stats) {
      found.push({ missing: current });
      continue;
    }
    if (stats.isDirectory()) {
      const entries = await fs
        .readdir(current, { withFileTypes: true })
        .catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
      for (const entry of entries) queue.push(path.join(current, entry.name));
    } else if (stats.isFile()) {
      found.push({ file: current });
    }
  }
  return found;
}

/** Every file under one directory, with an absent directory reading as empty. */
export async function walkDirectory(dir) {
  const entries = await walkFiles([dir]);
  return entries.filter((entry) => entry.file).map((entry) => entry.file);
}

/**
 * Prints a labelled failure list or a success line.
 *
 * @param {string} label
 * @param {string[]} problems
 * @param {string} success
 * @returns {number} the exit code the caller should set
 */
export function reportProblems(label, problems, success) {
  if (problems.length > 0) {
    console.error(
      `${label} failed:\n${problems.map((line) => `- ${line}`).join("\n")}`,
    );
    return 1;
  }
  console.log(success);
  return 0;
}
