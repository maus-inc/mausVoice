/** Keep the action visible while exposing the beginning of longer feedback. */
function revealPartly(parent: HTMLElement, action: DOMRect, alert: DOMRect) {
  const bounds = parent.getBoundingClientRect();
  const top = Math.max(0, bounds.top);
  const bottom = Math.min(window.innerHeight, bounds.bottom);
  if (
    action.top < top ||
    action.bottom > bottom ||
    alert.top < action.bottom ||
    parent.offsetHeight <= 0
  )
    return;
  const scale = bounds.height / parent.offsetHeight;
  if (scale <= 0) return;
  const movement = Math.min(
    action.top - top,
    Math.max(0, alert.bottom - bottom),
  );
  parent.scrollTop += movement / scale;
}

/**
 * Reveal feedback adjacent to a focused action without scrolling that action
 * away. If both do not fit, expose as much of the beginning as possible while
 * keeping the action visible; the feedback remains keyboard-focusable where
 * callers need the rest to be reachable.
 */
export function revealAdjacentFeedback(
  button: HTMLElement,
  alert: HTMLElement,
) {
  const actionRect = button.getBoundingClientRect();
  const alertRect = alert.getBoundingClientRect();
  const span =
    Math.max(actionRect.bottom, alertRect.bottom) -
    Math.min(actionRect.top, alertRect.top);
  if (actionRect.top < 0 || actionRect.bottom > window.innerHeight) return;
  for (
    let parent = alert.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const overflow = getComputedStyle(parent).overflowY;
    if (
      (overflow !== "auto" && overflow !== "scroll") ||
      parent.scrollHeight <= parent.clientHeight
    )
      continue;
    const bounds = parent.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(window.innerHeight, bounds.bottom);
    if (actionRect.top < top || actionRect.bottom > bottom) return;
    if (span > bottom - top) {
      revealPartly(parent, actionRect, alertRect);
      return;
    }
  }
  if (span <= window.innerHeight) {
    alert.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
}
