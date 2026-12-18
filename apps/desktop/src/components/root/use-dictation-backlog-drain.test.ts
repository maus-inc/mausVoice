// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import type { BaseStrategy } from "../../strategies/base.strategy";
import { DictationStrategy } from "../../strategies/dictation.strategy";
import { useDictationBacklogDrain } from "./use-dictation-backlog-drain";

ensureUiHarness();

// The poll runs once a second; this window leaves room for five of them.
const POLL_WINDOW_MS = 5_000;

let container: HTMLDivElement;
let root: Root;

const renderPoll = async (
  strategyRef: { current: BaseStrategy | null },
  enabled: boolean,
) => {
  const Probe = () => {
    useDictationBacklogDrain(strategyRef, enabled);
    return createElement("div");
  };
  await act(async () => {
    root.render(createElement(Probe));
  });
};

const poll = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(POLL_WINDOW_MS);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useDictationBacklogDrain", () => {
  it("drains a strategy that is holding text it could not paste", async () => {
    const strategy = new DictationStrategy();
    vi.spyOn(strategy, "hasPendingBacklog").mockReturnValue(true);
    const drain = vi
      .spyOn(strategy, "checkAndDrainBacklog")
      .mockResolvedValue(undefined);

    await renderPoll({ current: strategy }, true);
    await poll();

    expect(drain).toHaveBeenCalled();
  });

  it("leaves a strategy with nothing pending alone", async () => {
    const strategy = new DictationStrategy();
    vi.spyOn(strategy, "hasPendingBacklog").mockReturnValue(false);
    const drain = vi
      .spyOn(strategy, "checkAndDrainBacklog")
      .mockResolvedValue(undefined);

    await renderPoll({ current: strategy }, true);
    await poll();

    expect(drain).not.toHaveBeenCalled();
  });

  it("does not poll while no session is active", async () => {
    const strategy = new DictationStrategy();
    vi.spyOn(strategy, "hasPendingBacklog").mockReturnValue(true);
    const drain = vi
      .spyOn(strategy, "checkAndDrainBacklog")
      .mockResolvedValue(undefined);

    await renderPoll({ current: strategy }, false);
    await poll();

    expect(drain).not.toHaveBeenCalled();
  });

  it("ignores an agent strategy, which has no backlog to drain", async () => {
    const agent = {
      hasPendingBacklog: vi.fn(() => true),
      checkAndDrainBacklog: vi.fn(() => Promise.resolve()),
    };

    await renderPoll({ current: agent as unknown as BaseStrategy }, true);
    await poll();

    expect(agent.hasPendingBacklog).not.toHaveBeenCalled();
    expect(agent.checkAndDrainBacklog).not.toHaveBeenCalled();
  });
});
