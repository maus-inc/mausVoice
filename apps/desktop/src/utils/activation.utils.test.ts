import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivationController, debouncedToggle } from "./activation.utils";

/**
 * The debounce window protects the pill from a double press, and nothing else.
 *
 * It used to be scoped by the control alone, so the start that follows a stop --
 * which the pill now invites the moment the previous take is handed off, well
 * inside 100ms -- was swallowed as if it were the second half of a double click.
 * The window is per operation now, and these cases pin that.
 */

const createController = () => {
  const toggle = vi.fn();
  return { controller: { toggle } as unknown as ActivationController, toggle };
};

describe("debouncedToggle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a repeated press of the same operation", () => {
    const { controller, toggle } = createController();

    expect(debouncedToggle("double-press", controller, "start")).toBe(true);
    expect(debouncedToggle("double-press", controller, "start")).toBe(false);

    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("accepts the start that follows a stop inside the same window", () => {
    const { controller, toggle } = createController();

    debouncedToggle("stop-then-start", controller, "stop");
    debouncedToggle("stop-then-start", controller, "start");

    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("drops a stop that follows an admitted start inside the window", () => {
    // The key can arrive twice, and the second one resolves to a stop once the
    // start has set the recording mode. Dropping it keeps a bounce from ending
    // the take it just began.
    const { controller, toggle } = createController();

    expect(debouncedToggle("start-then-bounce", controller, "start")).toBe(
      true,
    );
    expect(debouncedToggle("start-then-bounce", controller, "stop")).toBe(
      false,
    );

    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("accepts a stop once the window after a start has passed", () => {
    const { controller, toggle } = createController();

    debouncedToggle("start-then-stop", controller, "start");
    vi.advanceTimersByTime(101);
    expect(debouncedToggle("start-then-stop", controller, "stop")).toBe(true);

    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("accepts the same operation again once the window has passed", () => {
    const { controller, toggle } = createController();

    debouncedToggle("window-expiry", controller, "stop");
    vi.advanceTimersByTime(101);
    debouncedToggle("window-expiry", controller, "stop");

    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("keeps two controls apart", () => {
    const dictation = createController();
    const agent = createController();

    debouncedToggle("control-dictation", dictation.controller, "start");
    debouncedToggle("control-agent", agent.controller, "start");

    expect(dictation.toggle).toHaveBeenCalledTimes(1);
    expect(agent.toggle).toHaveBeenCalledTimes(1);
  });
});
