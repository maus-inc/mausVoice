import { createMessageId } from "./formatjs-id.mjs";

const sortEntries = (entries) =>
  entries.sort(([idA], [idB]) => idA.localeCompare(idB));

// The extractor hands each message over under either the `id` the message names
// for itself or a generated placeholder. The prefix is on the placeholder, so a
// key that has it needs its id derived from the text and one that does not keeps
// the name it declared.
const GENERATED_ID_PREFIX = "auto_";

const idFor = (key, defaultMessage) =>
  key.startsWith(GENERATED_ID_PREFIX) ? createMessageId(defaultMessage) : key;

export function format(messages) {
  const nextEntries = Object.entries(messages).map(([key, descriptor]) => {
    const defaultMessage = descriptor.defaultMessage ?? "";
    return [
      idFor(key, defaultMessage),
      {
        defaultMessage,
        description: descriptor.description,
      },
    ];
  });

  const sorted = sortEntries(nextEntries);

  return sorted.reduce((acc, [id, descriptor]) => {
    const message = descriptor.defaultMessage ?? "";
    if (Object.hasOwn(acc, id) && acc[id] !== message) {
      throw new Error(
        `Message ID collision for "${id}". Use distinct message text.`,
      );
    }
    acc[id] = message;
    return acc;
  }, {});
}
