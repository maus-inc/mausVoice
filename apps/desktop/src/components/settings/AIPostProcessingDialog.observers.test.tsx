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

  // One width for API, Local and Off. The Local panel is a container query
  // surface, so at the sm measure it stacks its preview below the controls
  // instead of needing the dialog widened for that one mode. Widening the
  // dialog only for Local stretched the API key cards and the Off notice
  // to fill a width their sections were never measured for. Each mode is
  // seeded in the store the dialog reads, so a future mode branch on
  // `maxWidth` fails the matching case instead of slipping through.
  it.each(["api", "local", "none"] as const)(
    "stays at the sm width in %s mode, so no section stretches to an md dialog",
    (mode) => {
      produceAppState((draft) => {
        draft.settings.aiPostProcessing.mode = mode;
      });

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      act(() => {
        root.render(createElement(AIPostProcessingDialog));
      });

      const paper = document.querySelector<HTMLElement>(".MuiDialog-paper");
      expect(paper?.classList.contains("MuiDialog-paperWidthSm")).toBe(true);
      expect(paper?.classList.contains("MuiDialog-paperWidthMd")).toBe(false);
      expect(paper?.classList.contains("MuiDialog-paperFullWidth")).toBe(true);

      act(() => {
        root.unmount();
      });
      container.remove();
    },
  );
});
