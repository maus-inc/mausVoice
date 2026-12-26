// Retry decisions for a server that has not answered yet. Kept pure so the
// timeout behaviour is testable without opening a socket.

export const isReachableStatus = (statusCode) =>
  typeof statusCode === "number" && statusCode >= 200 && statusCode < 500;

export const shouldRetry = (startedAt, timeoutMs, now = Date.now()) =>
  now - startedAt < timeoutMs;
