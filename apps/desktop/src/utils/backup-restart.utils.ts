const RESTART_REQUIRED_KEY = "mausvoice.restoreRestartRequired";

let restartRequiredInMemory = false;

export const readRestartRequired = (): boolean => {
  if (restartRequiredInMemory) return true;
  try {
    return sessionStorage.getItem(RESTART_REQUIRED_KEY) === "1";
  } catch {
    return false;
  }
};

export const latchRestartRequired = (): void => {
  try {
    sessionStorage.setItem(RESTART_REQUIRED_KEY, "1");
    restartRequiredInMemory = false;
  } catch {
    // The in-memory latch keeps this document blocked when storage is unavailable.
    restartRequiredInMemory = true;
  }
};
