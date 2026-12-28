import { readFile } from "node:fs/promises";

/** Preserve Markdown structure while normalizing transport whitespace. */
export const normalizeReleaseNotes = (notes) =>
  (notes ?? "").replace(/\r\n?/g, "\n").trim();

/**
 * Reads the one normalized notes artifact the release pipeline shares between
 * the GitHub body, the updater manifest and changelog.json.
 *
 * The file written by generate-release-body.mjs is the publishing path; the
 * inline value exists for standalone runs and tests. Neither present is an
 * error, because an empty `notes` field would ship a release with no notes and
 * no signal that the canonical entry was never read.
 */
export const readReleaseNotes = async (env = process.env) => {
  let notes = "";
  if (env.RELEASE_NOTES_FILE) {
    notes = normalizeReleaseNotes(
      await readFile(env.RELEASE_NOTES_FILE, "utf8"),
    );
  } else if (typeof env.RELEASE_NOTES === "string") {
    notes = normalizeReleaseNotes(env.RELEASE_NOTES);
  }
  if (!notes) {
    throw new Error(
      "No release notes available. Set RELEASE_NOTES_FILE (the artifact written by " +
        "generate-release-body.mjs) or RELEASE_NOTES for a standalone run, and make " +
        "sure the value is not empty.",
    );
  }
  return notes;
};
