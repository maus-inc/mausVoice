import { readFile } from "node:fs/promises";

/** Preserve Markdown structure while normalizing transport whitespace. */
export const normalizeReleaseNotes = (notes) =>
  (notes ?? "").replace(/\r\n?/g, "\n").trim();

/**
 * Reads the one normalized notes artifact the release pipeline shares between
 * the GitHub body, the updater manifest and changelog.json.
 *
 * The file written by generate-release-body.mjs is the only accepted input, so
 * every channel publishes the CHANGELOG.md entry and nothing else. A missing or
 * empty file is an error, because an empty `notes` field would ship a release
 * with no notes and no signal that the canonical entry was never read.
 */
export const readReleaseNotes = async (env = process.env) => {
  const notes = env.RELEASE_NOTES_FILE
    ? normalizeReleaseNotes(await readFile(env.RELEASE_NOTES_FILE, "utf8"))
    : "";
  if (!notes) {
    throw new Error(
      "No release notes available. Set RELEASE_NOTES_FILE to the artifact " +
        "written by generate-release-body.mjs from CHANGELOG.md, and make sure " +
        "the value is not empty.",
    );
  }
  return notes;
};
