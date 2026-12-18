const RESTART_REQUIRED_KEY = "mausvoice.restoreRestartRequired";

export const readRestartRequired = (): boolean => {
  try {
    return sessionStorage.getItem(RESTART_REQUIRED_KEY) === "1";
  } catch {
    return false;
  }
};

export const latchRestartRequired = (): void => {
  try {
    sessionStorage.setItem(RESTART_REQUIRED_KEY, "1");
  } catch {
    // The dialog still blocks this document when storage is unavailable.
  }
};
