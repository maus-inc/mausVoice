import { commands } from "@maus-inc/desktop-native-apis";

/**
 * Ask the native pill to publish its current geometry on
 * `pill-position-changed`. Throws when this session has no native pill.
 */
export const requestPillPosition = async (): Promise<void> => {
  const result = await commands.requestPillPosition();
  if (result.status === "error") {
    throw new Error(result.error);
  }
};

/**
 * Whether this session runs the native pill overlay.
 *
 * The desktop answers from the pill's own readiness handshake, waiting for it
 * when the sidecar is still starting. Asking the pill for its position cannot
 * answer this: the desktop holds that request until the pill is ready, so a
 * pill that fails a moment later would already have been reported as
 * available and the review would open on a surface that never appears.
 *
 * Only a native answer is final. A composer answer is provisional in two ways:
 * a probe can time out while the pill is still starting and go on to succeed,
 * and a rejected command says nothing about the next attempt. So a native
 * answer is cached for the session and a composer answer is asked again, which
 * costs nothing once the pill has settled as unavailable.
 */
let availability: Promise<boolean> | null = null;

export const isNativePillAvailable = (): Promise<boolean> => {
  availability ??= commands.getPillSurfaceStatus().then(
    (status) => {
      const native = status.surface === "native";
      if (!native) availability = null;
      return native;
    },
    () => {
      availability = null;
      return false;
    },
  );
  return availability;
};
