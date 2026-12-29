import { getWindowChromeRepo } from "../repos";
import type { MaximizeHitRect } from "../repos/window-chrome.repo";

/**
 * Serialises every rectangle sent to the one native overlay.
 *
 * The overlay belongs to the window rather than to a render pass, so an effect
 * that is replaced and its replacement both write to the same child window.
 * Chaining the commands in call order, across every caller, is what keeps a
 * clear from landing after the rectangle a newer effect already sent.
 */
let reportTail: Promise<unknown> = Promise.resolve();

export const setMaximizeHitRect = (
  rect: MaximizeHitRect | null,
): Promise<void> => {
  const sent = reportTail.then(() =>
    getWindowChromeRepo().setMaximizeHitRect(rect),
  );
  reportTail = sent.catch(() => undefined);
  return sent;
};
