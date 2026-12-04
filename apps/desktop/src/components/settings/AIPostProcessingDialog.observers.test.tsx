// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

// The configuration tree is not what this file is about: it drags its own
// repos and IPC surface, and the assertion only reads the observers.
vi.mock("./AIPostProcessingConfiguration", () => ({
  AIPostProcessingConfiguration: () => null,
}));
vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});

import { AIPostProcessingDialog } from "./AIPostProcessingDialog";

ensureUiHarness();

type FakeObserver = {
  observed: Element[];
  disconnected: boolean;
  callback: ResizeObserverCallback;
};

let observers: FakeObserver[] = [];

beforeEach(() => {
  observers = [];
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    private readonly entry: FakeObserver;
    constructor(callback: ResizeObserverCallback) {
      this.entry = { observed: [], disconnected: false, callback };
      observers.push(this.entry);
    }
    observe(node: Element) {
      this.entry.observed.push(node);
    }
    unobserve(node: Element) {
      this.entry.observed = this.entry.observed.filter(
        (candidate) => candidate !== node,
      );
    }
    disconnect() {
      this.entry.disconnected = true;
    }
  };
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.aiPostProcessingDialogOpen = true;
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the post-processing dialog scroll cue", () => {
  it("disconnects every observer when the dialog unmounts", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(createElement(AIPostProcessingDialog));
    });

    // The scroller and the body are both watched, so a change in either one
    // refreshes the cue.
    expect(observers).toHaveLength(2);
    expect(observers.every((entry) => entry.observed.length === 1)).toBe(true);
    expect(observers.some((entry) => entry.disconnected)).toBe(false);

    act(() => {
      root.unmount();
    });

    expect(observers.every((entry) => entry.disconnected)).toBe(true);
    container.remove();
  });
});
