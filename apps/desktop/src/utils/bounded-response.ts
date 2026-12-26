export type BoundedJsonReadOptions = {
  maxBytes: number;
  invalidMessage: string;
  oversizeMessage: string;
};

export const cancelResponseBody = (response: Response): void => {
  try {
    // Native fetch implementations may not settle cancellation while a body
    // read is stalled. Cleanup is best-effort and must not outlive the request
    // deadline or delay reporting an already-known response error.
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // A consumed or already-aborted response has nothing left to release.
  }
};

const readAbortableChunk = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> => {
  if (signal.aborted) throw signal.reason;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        onAbort = () => {
          void reader.cancel(signal.reason).catch(() => undefined);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
};

const readBoundedChunks = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  options: BoundedJsonReadOptions,
): Promise<{ chunks: Uint8Array[]; byteLength: number }> => {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await readAbortableChunk(reader, signal);
      if (signal.aborted) throw signal.reason;
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > options.maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error(options.oversizeMessage);
      }
      chunks.push(value);
    }
    return { chunks, byteLength };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A pending native read may still be settling after cancellation.
    }
  }
};

const joinResponseChunks = (
  chunks: Uint8Array[],
  byteLength: number,
): Uint8Array => {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/** Reads and parses a JSON response body without buffering past `maxBytes`. */
export const readBoundedJsonResponse = async (
  response: Response,
  signal: AbortSignal,
  options: BoundedJsonReadOptions,
): Promise<unknown> => {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > options.maxBytes) {
    cancelResponseBody(response);
    throw new Error(options.oversizeMessage);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(options.invalidMessage);
  const { chunks, byteLength } = await readBoundedChunks(
    reader,
    signal,
    options,
  );
  const body = new TextDecoder().decode(joinResponseChunks(chunks, byteLength));
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(options.invalidMessage);
  }
};
