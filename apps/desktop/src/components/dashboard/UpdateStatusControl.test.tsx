// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  openUpdateDialog: vi.fn(() => Promise.resolve()),
  reduceMotion: false,
}));

vi.mock("../../actions/updater.actions", () => ({
  openUpdateDialog: mocks.openUpdateDialog,
}));

// The hook caches the media query at module load, so a per-test browser stub
// cannot reach it. Every other test drives the real one.
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return {
    ...actual,
    useReducedMotion: () => mocks.reduceMotion,
  };
});

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import {
  INITIAL_UPDATER_STATE,
  type UpdaterState,
} from "../../state/updater.state";
import { produceAppState, useAppStore } from "../../store";
import { theme } from "../../theme";
import { UpdateStatusControl } from "./UpdateStatusControl";

ensureUiHarness();

const VERSION = "0.1.7";
const RING_RADIUS = (26 - 2) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const seedUpdater = (updater: Partial<UpdaterState>) => {
  produceAppState((draft) => {
    draft.updater = {
      ...INITIAL_UPDATER_STATE,
      availableVersion: VERSION,
      ...updater,
    };
  });
};

describe("UpdateStatusControl", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useAppStore.setState(INITIAL_APP_STATE, true);
    setMatchMedia(false);
    mocks.reduceMotion = false;
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    useAppStore.setState(INITIAL_APP_STATE, true);
    container.remove();
  });

  const renderControl = async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en" },
            createElement(UpdateStatusControl),
          ),
        ),
      );
    });
  };

  const control = (): HTMLButtonElement => {
    const button = container.querySelector("button");
    if (!button) throw new Error("Update control not rendered");
    return button;
  };

  const arc = (): SVGCircleElement => {
    const circles = container.querySelectorAll("circle");
    const drawn = circles[1];
    if (!drawn) throw new Error("Progress ring not rendered");
    return drawn as unknown as SVGCircleElement;
  };

  const arcFraction = (): number => {
    const offset = Number(arc().getAttribute("stroke-dashoffset"));
    return 1 - offset / RING_CIRCUMFERENCE;
  };

  it("names the available release and opens the interface on click", async () => {
    seedUpdater({ status: "available" });
    await renderControl();

    expect(control().getAttribute("aria-label")).toBe(
      "Update available, version 0.1.7",
    );

    await act(async () => {
      control().click();
    });
    expect(mocks.openUpdateDialog).toHaveBeenCalledTimes(1);
  });

  it("reports the live percentage while downloading", async () => {
    seedUpdater({
      status: "downloading",
      downloadedBytes: 420,
      totalBytes: 1000,
      downloadProgress: 0.42,
    });
    await renderControl();

    expect(control().getAttribute("aria-label")).toBe(
      "Downloading update, version 0.1.7, 42 percent",
    );
    expect(arcFraction()).toBeCloseTo(0.42, 2);
    // Measured progress must not also spin: the arc is the answer, and a
    // rotating arc reads as a value that keeps restarting.
    expect(getComputedStyle(arc()).animation).not.toContain("updaterRingSpin");
  });

  it("draws exactly the reported fraction so an empty transfer reads as empty", async () => {
    seedUpdater({
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: 1000,
      downloadProgress: 0,
    });
    await renderControl();

    expect(arcFraction()).toBeCloseTo(0, 3);
  });

  it("spins a quarter arc when the total size is unknown and never invents a percentage", async () => {
    seedUpdater({
      status: "downloading",
      downloadedBytes: 420,
      totalBytes: null,
      downloadProgress: null,
    });
    await renderControl();

    const label = control().getAttribute("aria-label") ?? "";
    expect(label).toBe("Downloading update, version 0.1.7");
    expect(label).not.toContain("percent");
    expect(arcFraction()).toBeCloseTo(0.25, 2);
    expect(getComputedStyle(arc()).animation).toContain("updaterRingSpin");
  });

  it("stops the spin when the person asked for reduced motion", async () => {
    mocks.reduceMotion = true;
    seedUpdater({
      status: "downloading",
      downloadedBytes: 420,
      totalBytes: null,
      downloadProgress: null,
    });
    await renderControl();

    expect(getComputedStyle(arc()).animation).not.toContain("updaterRingSpin");
    expect(control().getAttribute("aria-label")).toBe(
      "Downloading update, version 0.1.7",
    );
  });

  it("distinguishes a verified package waiting to install from a running install", async () => {
    seedUpdater({ status: "awaitingInstall", downloadProgress: 1 });
    await renderControl();
    expect(control().getAttribute("aria-label")).toBe(
      "Update ready to install, version 0.1.7",
    );
    expect(container.querySelector("circle")).toBeNull();

    act(() => {
      seedUpdater({ status: "installing" });
    });
    await renderControl();
    expect(control().getAttribute("aria-label")).toBe(
      "Installing update, version 0.1.7",
    );
    expect(container.querySelector("circle")).toBeNull();
  });

  it("keeps a failed offer reachable and opens the failure detail", async () => {
    seedUpdater({ status: "error", errorMessage: "signature mismatch" });
    await renderControl();

    expect(control().getAttribute("aria-label")).toBe(
      "Update failed, version 0.1.7",
    );

    await act(async () => {
      control().click();
    });
    expect(mocks.openUpdateDialog).toHaveBeenCalledTimes(1);
  });

  it("announces the ready state to a screen reader without being focused", async () => {
    seedUpdater({ status: "downloading", downloadProgress: 0.4 });
    await renderControl();

    const status = () => container.querySelector("[role='status']");
    expect(status()?.getAttribute("aria-live")).toBe("polite");
    // Progress is not spoken: it would announce on every percent.
    expect(status()?.textContent).toBe("");

    await act(async () => {
      seedUpdater({ status: "awaitingInstall", downloadProgress: 1 });
    });

    // The ready state waits for an idle moment, so it can sit in the rail
    // unseen; the live region is what makes it audible.
    expect(status()?.textContent).toBe(
      "Update ready to install, version 0.1.7",
    );
  });

  it("renders the same state in dark mode", async () => {
    setMatchMedia((query) => query.includes("prefers-color-scheme: dark"));
    seedUpdater({
      status: "downloading",
      downloadedBytes: 500,
      totalBytes: 1000,
      downloadProgress: 0.5,
    });
    await renderControl();

    expect(control().getAttribute("aria-label")).toBe(
      "Downloading update, version 0.1.7, 50 percent",
    );
    expect(arcFraction()).toBeCloseTo(0.5, 2);
  });
});
