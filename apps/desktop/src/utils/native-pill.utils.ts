import { getNativeRepo } from "../repos/native.repo";
import type { DesktopRecoveryStep } from "./desktop-lifecycle";

/**
 * Ask the native pill to publish its current geometry on
 * `pill-position-changed`. Throws when this session has no native pill.
 */
export const requestPillPosition = async (): Promise<void> => {
  await getNativeRepo().requestPillPosition();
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

/**
 * Drop the cached answer so the next caller asks again.
 *
 * A native answer is final for the session because the desktop settles the
 * surface once per launch, and a resume episode is the one thing that can change
 * that: it replaces a pill process that died, and reports a failed replacement.
 * Clearing on that failure is what sends the next review to the composer instead
 * of a window that is gone.
 */
export const forgetNativePillAvailability = (): void => {
  availability = null;
};

/**
 * Whether a recovery episode replaced the pill process.
 *
 * `ok` on the pill step means the adapter started a new child, so the surface
 * the renderer had been talking to is gone and the replacement holds none of its
 * state. `skipped` covers a platform where the pill runs inside this process or
 * was never running, and `failed` means there is no surface to send to.
 */
export const pillRecoveryReplacedProcess = (
  steps: DesktopRecoveryStep[],
): boolean =>
  steps.some((step) => step.subsystem === "pill" && step.outcome === "ok");

/**
 * Whether a recovery episode left the pill surface unrecoverable, which is what
 * sends the next review to the composer.
 */
export const pillRecoveryLostSurface = (
  steps: DesktopRecoveryStep[],
): boolean =>
  steps.some((step) => step.subsystem === "pill" && step.outcome === "failed");

export const isNativePillAvailable = (): Promise<boolean> => {
  availability ??= getNativeRepo()
    .pillSurfaceStatus()
    .then(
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
