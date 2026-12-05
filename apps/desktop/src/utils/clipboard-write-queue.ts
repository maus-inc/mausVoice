let clipboardWriteQueue: Promise<void> = Promise.resolve();

/** Serialize native clipboard writes so the most recently requested write wins. */
export const runClipboardWriteInOrder = <T>(
  operation: () => Promise<T>,
): Promise<T> => {
  const next = clipboardWriteQueue.then(operation);
  clipboardWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};
