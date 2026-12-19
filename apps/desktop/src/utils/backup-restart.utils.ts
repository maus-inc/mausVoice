const RESTART_REQUIRED_KEY = "mausvoice.restoreRestartRequired";

type RestartLatch = "none" | "stored" | "memory";

let restartLatch: RestartLatch = "none";

export const readRestartRequired = (): boolean => {
  if (restartLatch === "memory") return true;
  try {
    const stored = sessionStorage.getItem(RESTART_REQUIRED_KEY) === "1";
    restartLatch = stored ? "stored" : "none";
    return stored;
  } catch {
    return restartLatch === "stored";
  }
};

export const latchRestartRequired = (): void => {
  try {
    sessionStorage.setItem(RESTART_REQUIRED_KEY, "1");
    restartLatch = "stored";
  } catch {
    // A refused write leaves the latch in memory for this document.
    restartLatch = "memory";
  }
};
