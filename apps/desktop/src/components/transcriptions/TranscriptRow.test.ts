// @vitest-environment jsdom
import {
  openContextMenu,
  menuLabels,
} from "../../../test/helpers/context-menu";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { act } from "react";
import en from "../../i18n/locales/en.json";
import {
  ensureUiHarness,
  setMatchMedia as stubMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";

ensureUiHarness();
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@mui/material/styles";
import { theme } from "../../theme";
import { sampleTranscription } from "../../test/helpers/transcription-fixture";
import { INITIAL_APP_STATE } from "../../state/app.state";
import {
  getAppState,
  produceAppState,
  setAppState,
  useAppStore,
} from "../../store";
import { createDefaultPreferences } from "../../actions/user-actions-core";
import {
  TRANSCRIPT_FOOTER_HEIGHT,
  TRANSCRIPT_RESERVED_HEIGHT,
  transcriptionCardSx,
  transcriptionDetailsTriggerSx,
  transcriptionDividerSx,
  transcriptClickLayerSx,
} from "./transcription-card.styles";
import { TranscriptionRowSkeleton } from "./TranscriptionRowSkeleton";
import { Button, Dialog, DialogContent, DialogTitle } from "@mui/material";
import { HistoryListSkeleton } from "./HistoryListSkeleton";

const mocks = vi.hoisted(() => ({
  deleteTranscription: vi.fn(),
  scheduleTranscriptionDelete: vi.fn(),
  undoTranscriptionDelete: vi.fn(),
  openRetranscribeDialog: vi.fn(),
  openTranscriptionDetailsDialog: vi.fn(),
  invoke: vi.fn(() => Promise.resolve(true)),
  writeText: vi.fn(() => Promise.resolve()),
  pillPlayClick: vi.fn(),
  pillSliderKeyDown: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...actual,
    invoke: mocks.invoke,
  };
});

vi.mock("../../actions/remote-output.actions", () => ({
  sendTextToActiveRemoteTarget: vi.fn(),
}));

vi.mock("../../actions/transcriptions.actions", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../actions/transcriptions.actions")
    >();
  return {
    ...actual,
    openRetranscribeDialog: mocks.openRetranscribeDialog,
    openTranscriptionDetailsDialog: mocks.openTranscriptionDetailsDialog,
  };
});

vi.mock("../../repos", () => ({
  getTranscriptionRepo: () => ({
    deleteTranscription: mocks.deleteTranscription,
  }),
}));

vi.mock("../../utils/pending-transcription-delete", () => ({
  scheduleTranscriptionDelete: mocks.scheduleTranscriptionDelete,
  undoTranscriptionDelete: mocks.undoTranscriptionDelete,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("./AudioPlayerPill", async () => {
  const { createElement: h, useState } = await import("react");
  return {
    AudioPlayerPill: () => {
      const [playing, setPlaying] = useState(false);
      const [position, setPosition] = useState(0);
      return h(
        "div",
        {
          "data-testid": "audio-player-pill",
          "data-playing": playing ? "true" : "false",
        },
        h("button", {
          type: "button",
          "aria-label": "Play audio",
          onClick: mocks.pillPlayClick,
        }),
        h("div", {
          role: "slider",
          tabIndex: 0,
          "aria-label": "Playback position",
          "aria-valuemin": 0,
          "aria-valuemax": 100,
          "aria-valuenow": position,
          onKeyDown: (event: import("react").KeyboardEvent<HTMLDivElement>) => {
            // Mirrors AudioPlayerPill's handleScrubKeyDown: handles playback/seek
            // keys on the slider itself (preventDefault, not stopPropagation).
            mocks.pillSliderKeyDown(event.key);
            if (event.key === " ") {
              event.preventDefault();
              setPlaying((value) => !value);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              setPosition((value) => Math.min(100, value + 5));
            } else if (event.key === "ArrowLeft") {
              event.preventDefault();
              setPosition((value) => Math.max(0, value - 5));
            } else if (event.key === "Home") {
              event.preventDefault();
              setPosition(0);
            } else if (event.key === "End") {
              event.preventDefault();
              setPosition(100);
            }
          },
        }),
      );
    },
  };
});

import { TranscriptionRow } from "./TranscriptRow";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const seedRow = () => {
  produceAppState((draft) => {
    draft.transcriptionById["row-1"] = sampleTranscription("row-1");
    draft.transcriptions.transcriptionIds = ["row-1"];
  });
};

const seedPairedReceiver = () => {
  produceAppState((draft) => {
    draft.pairedRemoteDeviceById["device-1"] = {
      id: "device-1",
      name: "Kitchen tablet",
      platform: "macos",
      role: "receiver",
      sharedSecret: "secret",
      pairedAt: "2026-11-01T00:00:00.000Z",
      lastSeenAt: null,
      lastKnownAddress: null,
      trusted: true,
    };
    draft.userPrefs = {
      ...createDefaultPreferences(),
      remoteTargetDeviceId: "device-1",
    };
  });
};

const renderRow = async (container: HTMLElement) => {
  const root = createRoot(container);
  await act(() => {
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(TranscriptionRow, { id: "row-1" }),
          ),
        ),
      ),
    );
  });
  return root;
};

const openOptionsMenu = async (container: HTMLElement) => {
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]',
  );
  expect(trigger).not.toBeNull();
  await act(() => {
    trigger?.focus();
    trigger?.click();
  });
  const menu = document.body.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  return { trigger: trigger as HTMLButtonElement, menu: menu as HTMLElement };
};

/** MUI unmounts a closed popover from an effect; give it room to settle. */
const flushPopover = async () => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  });
};

const menuItem = (menu: HTMLElement, name: string) =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (el) => el.textContent === name || el.textContent?.includes(name),
  );

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  resetState();
  seedRow();
  mocks.invoke.mockClear();
  mocks.invoke.mockResolvedValue(true);
  mocks.writeText.mockClear();
  mocks.writeText.mockImplementation(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.writeText },
  });
  mocks.openRetranscribeDialog.mockClear();
  mocks.openTranscriptionDetailsDialog.mockClear();
  mocks.scheduleTranscriptionDelete.mockClear();
  mocks.pillPlayClick.mockClear();
  mocks.pillSliderKeyDown.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  stubMatchMedia(false);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    root?.unmount();
  });
  root = null;
  container.remove();
  document.querySelectorAll('[role="menu"]').forEach((menu) => menu.remove());
  resetState();
});

describe("TranscriptionRow card composition", () => {
  it.each(["Copy text", "Retranscribe", "Options"])(
    "keeps the %s tooltip open when a focused action loses hover",
    async (label) => {
      root = await renderRow(container);
      const button = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      )!;
      expect(button).toBeTruthy();
      vi.useFakeTimers();
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        button.focus();
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const tooltip = [
        ...document.querySelectorAll<HTMLElement>('[role="tooltip"]'),
      ].find((node) => node.textContent === label)!;
      expect(tooltip).toBeTruthy();
      act(() => {
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        button.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        );
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect((tooltip.firstElementChild as HTMLElement).style.opacity).toBe(
        "1",
      );
      act(() =>
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect((tooltip.firstElementChild as HTMLElement).style.opacity).toBe(
        "0",
      );
      expect(document.activeElement).toBe(button);
      act(() => button.blur());
      act(() =>
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const hovered = [
        ...document.querySelectorAll<HTMLElement>('[role="tooltip"]'),
      ].find((node) => node.textContent === label)!;
      expect((hovered.firstElementChild as HTMLElement).style.opacity).toBe(
        "1",
      );
      act(() =>
        button.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect((hovered.firstElementChild as HTMLElement).style.opacity).toBe(
        "0",
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        button.focus();
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const focusedAgain = [
        ...document.querySelectorAll<HTMLElement>('[role="tooltip"]'),
      ].find((node) => node.textContent === label)!;
      expect(
        (focusedAgain.firstElementChild as HTMLElement).style.opacity,
      ).toBe("1");
      act(() => button.blur());
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(
        (focusedAgain.firstElementChild as HTMLElement).style.opacity,
      ).toBe("0");
    },
  );

  it("renders the time, transcript, player, footer date, quick icons, chevron and thin line separator", async () => {
    root = await renderRow(container);

    const row = container.querySelector("[data-transcription-row='row-1']");
    expect(row).not.toBeNull();
    const card = row?.querySelector(".MuiBox-root");
    expect(card).not.toBeNull();

    // The transcript fixture createdAt determines the rendered labels.
    const created = new Date(sampleTranscription("row-1").createdAt);
    const timeLabel = new Intl.DateTimeFormat("en", {
      hour: "numeric",
      minute: "2-digit",
    }).format(created);
    expect(card?.textContent).toContain(timeLabel);
    expect(card?.textContent).toContain(
      new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(created),
    );
    expect(
      container.querySelector('[data-testid="audio-player-pill"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Copy text"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Retranscribe"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-haspopup="menu"]'),
    ).not.toBeNull();
    expect(row?.querySelector("hr.MuiDivider-root")).not.toBeNull();

    // Equal flanking 1 1 0 lanes keep the audio pill horizontally centered in the top row.
    const topRow = card?.firstElementChild as HTMLElement | null;
    expect(topRow?.children).toHaveLength(3);
    const leftLane = topRow?.children[0] as HTMLElement;
    const rightLane = topRow?.children[2] as HTMLElement;
    expect(getComputedStyle(leftLane).flexGrow).toBe("1");
    expect(getComputedStyle(leftLane).flexBasis).toBe("0px");
    expect(getComputedStyle(rightLane).flexGrow).toBe("1");
    expect(getComputedStyle(rightLane).flexBasis).toBe("0px");
    expect(getComputedStyle(rightLane).justifyContent).toBe("flex-end");

    // Divider stays narrower than the card, centered, and fades smoothly at each end.
    const divider = row?.querySelector<HTMLElement>("hr.MuiDivider-root");
    if (!divider) {
      throw new Error("expected row divider");
    }
    const dividerStyle = getComputedStyle(divider);
    expect(dividerStyle.width).toBe("64%");
    expect(dividerStyle.height).toBe("1px");
    expect(dividerStyle.borderBottomWidth).toBe("0px");
    expect(dividerStyle.marginLeft).toBe("auto");
    expect(dividerStyle.marginRight).toBe("auto");

    // Chevron trigger matches the right half-semicircle section rather than a full circle.
    const copyButton = container.querySelector<HTMLElement>(
      'button[aria-label="Copy text"]',
    );
    const chevronButton = container.querySelector<HTMLElement>(
      'button[aria-haspopup="menu"]',
    );
    if (!copyButton || !chevronButton) {
      throw new Error("expected quick copy and chevron buttons");
    }
    expect(getComputedStyle(copyButton).borderRadius).toContain("999");
    const chevronStyle = getComputedStyle(chevronButton);
    expect(chevronStyle.height).toBe("26px");
    expect(chevronStyle.borderTopLeftRadius).toBe("0px");
    expect(chevronStyle.borderBottomLeftRadius).toBe("0px");
    expect(chevronStyle.borderTopRightRadius).toContain("999");
    expect(chevronStyle.borderBottomRightRadius).toContain("999");
  });

  it("uses an unlined card shell with a hover-only fading gradient", () => {
    const resolved =
      typeof transcriptionCardSx === "function"
        ? transcriptionCardSx(theme)
        : transcriptionCardSx;
    const styles = resolved as Record<string, unknown>;
    expect(styles.border).toBeUndefined();
    const before = styles["&::before"] as Record<string, unknown>;
    expect(before.opacity).toBe(0);
    const background = String(before.background);
    expect(background).toContain("linear-gradient(180deg");
    // The stops must resolve through the variable. A gradient handed to the hex
    // parser as `var(...)` parses to zero channels and paints an opaque black
    // band over the card, so no `rgba()` stop may appear here.
    expect(background).toContain("var(--app-palette-level1)");
    expect(background).toContain("color-mix(in srgb");
    expect(background).not.toContain("rgba(");
    expect(styles["&:hover::before, &[data-menu-open='true']::before"]).toEqual(
      {
        opacity: 1,
      },
    );
  });

  it("gives the details trigger a themed active press state", () => {
    const styles =
      typeof transcriptionDetailsTriggerSx === "function"
        ? transcriptionDetailsTriggerSx(theme)
        : transcriptionDetailsTriggerSx;
    const resolved = styles as Record<string, unknown>;
    expect(resolved["&:active"]).toEqual({
      backgroundColor: "action.selected",
    });
    // Press feedback must not move the full-card surface.
    const active = resolved["&:active"] as Record<string, unknown>;
    expect(active.transform).toBeUndefined();
  });

  it("gives the transcript click layer its own active press state", () => {
    const resolved = transcriptClickLayerSx as unknown as Record<
      string,
      unknown
    >;
    expect(resolved.position).toBe("relative");
    expect(resolved.zIndex).toBe(3);
    expect(resolved.cursor).toBe("pointer");
    // The layer sits above the trigger, so it must wash itself on press:
    // pointer-down over the transcript never reaches the trigger below.
    expect(resolved["&:active"]).toEqual({
      backgroundColor: "action.selected",
    });
  });

  it("reserves the same transcript block and footer lane on a saved row and a skeleton row", async () => {
    root = await renderRow(container);

    const savedBlock = requireElement<HTMLElement>(
      container,
      '[data-testid="transcript-reserve"]',
    );
    const savedFooter = requireElement<HTMLElement>(
      container,
      '[data-testid="transcript-footer"]',
    );

    const skeletonHost = document.createElement("div");
    document.body.appendChild(skeletonHost);
    const skeletonRoot = createRoot(skeletonHost);
    await act(() => {
      skeletonRoot.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(TranscriptionRowSkeleton, {
            firstLineWidth: "82%",
            secondLineWidth: "64%",
            thirdLineWidth: "48%",
          }),
        ),
      );
    });
    const skeletonBlock = requireElement<HTMLElement>(
      skeletonHost,
      '[data-testid="transcript-reserve"]',
    );
    const skeletonFooter = requireElement<HTMLElement>(
      skeletonHost,
      '[data-testid="transcript-footer"]',
    );

    const block = `${TRANSCRIPT_RESERVED_HEIGHT}px`;
    const footer = `${TRANSCRIPT_FOOTER_HEIGHT}px`;
    expect(getComputedStyle(savedBlock).minHeight).toBe(block);
    expect(getComputedStyle(skeletonBlock).minHeight).toBe(block);
    expect(getComputedStyle(savedFooter).minHeight).toBe(footer);
    expect(getComputedStyle(skeletonFooter).minHeight).toBe(footer);

    await act(() => {
      skeletonRoot.unmount();
    });
    skeletonHost.remove();
  });

  it("narrows and edge-fades the card divider across light and dark modes", () => {
    const dividerStyles = (transcriptionDividerSx() as Record<string, unknown>)[
      "&.MuiDivider-root"
    ] as Record<string, unknown>;
    expect(dividerStyles.width).toBe("64%");
    expect(dividerStyles.margin).toBe("4px auto");
    expect(dividerStyles.height).toBe("1px");
    expect(dividerStyles.borderWidth).toBe(0);
    expect(dividerStyles.borderBottomWidth).toBe(0);
    // One gradient for both schemes. Its stops read the registered ink
    // variable, which resolves to dark ink in light and white in dark, so a
    // scheme flip fades the fade instead of swapping it.
    expect(String(dividerStyles.background)).toContain("linear-gradient(90deg");
    expect(String(dividerStyles.background)).toContain(
      "var(--app-palette-text-primary)",
    );
    expect(Object.keys(dividerStyles).some((key) => key.includes("dark"))).toBe(
      false,
    );
  });

  it("marks remote and sent records with chips next to the date", async () => {
    produceAppState((draft) => {
      const record = draft.transcriptionById["row-1"];
      if (record) {
        record.remoteStatus = "received";
      }
    });
    root = await renderRow(container);
    expect(container.textContent).toContain("Remote");
    expect(container.textContent).not.toContain("Sent");
    await act(() => {
      root?.unmount();
    });
    root = null;

    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      const record = sampleTranscription("row-1");
      record.remoteStatus = "sent";
      draft.transcriptionById["row-1"] = record;
      draft.transcriptions.transcriptionIds = ["row-1"];
    });
    root = await renderRow(container);
    expect(container.textContent).toContain("Sent");
    expect(container.textContent).not.toContain("Remote");
  });

  it("omits the player and Retranscribe button for a row without stored audio but keeps Copy and Options", async () => {
    produceAppState((draft) => {
      const record = draft.transcriptionById["row-1"];
      if (record) {
        record.audio = undefined;
      }
    });
    root = await renderRow(container);

    expect(
      container.querySelector('[data-testid="audio-player-pill"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Retranscribe"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Copy text"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-haspopup="menu"]'),
    ).not.toBeNull();
  });
});

describe("TranscriptionRow quick actions", () => {
  it("copies the transcript when the Copy icon button is clicked", async () => {
    root = await renderRow(container);
    const copyButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy text"]',
    );
    expect(copyButton).not.toBeNull();

    await act(async () => {
      copyButton?.click();
      await Promise.resolve();
    });

    expect(mocks.writeText).toHaveBeenCalledWith(
      sampleTranscription("row-1").transcript,
    );
  });

  it("opens the retranscribe dialog when the Retranscribe icon button is clicked", async () => {
    root = await renderRow(container);
    const retranscribeButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Retranscribe"]',
    );
    expect(retranscribeButton).not.toBeNull();

    await act(() => {
      retranscribeButton?.click();
    });

    expect(mocks.openRetranscribeDialog).toHaveBeenCalledWith("row-1");
  });

  it("disables the Retranscribe icon button while the row is in flight", async () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds.push("row-1");
    });
    root = await renderRow(container);

    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Retranscribing audio clip"]',
    );
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(true);

    await act(() => {
      button?.click();
    });

    expect(mocks.openRetranscribeDialog).not.toHaveBeenCalled();
  });
});

describe("TranscriptionRow Options chevron menu", () => {
  it("opens from the chevron button and exposes Export, Transcription Details and Delete", async () => {
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);

    const card = container.querySelector(
      "[data-transcription-row='row-1'] > .MuiBox-root",
    );
    expect(card?.getAttribute("data-menu-open")).toBe("true");

    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
      (el) =>
        el.textContent?.replace(
          /^.*?(Export|Send to .+|Transcription Details|Delete).*$/s,
          "$1",
        ),
    );
    expect(labels).toEqual(["Export", "Transcription Details", "Delete"]);
    expect(menu.querySelector("hr")).not.toBeNull();
    expect(menu.textContent).not.toContain("Copy text");
    expect(menu.textContent).not.toContain("Retranscribe");
    expect(menu.textContent).not.toContain("Send to");
  });

  it("closes with Escape and returns focus to the chevron button", async () => {
    root = await renderRow(container);
    const { trigger, menu } = await openOptionsMenu(container);

    await act(() => {
      menu.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await flushPopover();

    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    const card = container.querySelector(
      "[data-transcription-row='row-1'] > .MuiBox-root",
    );
    expect(card?.getAttribute("data-menu-open")).toBeNull();
  });

  it("offers Send to {name} only when a receiver is active and the row is not remote", async () => {
    seedPairedReceiver();
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);
    expect(menu.textContent).toContain("Send to Kitchen tablet");
  });

  it("hides Send to {name} for received remote rows", async () => {
    seedPairedReceiver();
    produceAppState((draft) => {
      const record = draft.transcriptionById["row-1"];
      if (record) {
        record.remoteStatus = "received";
      }
    });
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);
    expect(menu.textContent).not.toContain("Send to");
  });

  it("invokes the export command with the row id from the menu", async () => {
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);

    await act(() => {
      menuItem(menu, "Export")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });

    expect(mocks.invoke).toHaveBeenCalledWith("export_transcription", {
      id: "row-1",
    });
    await flushPopover();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it("opens the details dialog from the menu", async () => {
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);

    await act(() => {
      menuItem(menu, "Transcription Details")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });

    expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith("row-1");
  });

  it("reports a blocked delete without announcing an undo window", async () => {
    mocks.scheduleTranscriptionDelete.mockImplementationOnce(() => {
      throw new Error("write blocked");
    });
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);
    await act(() => {
      menuItem(menu, "Delete")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    const requests = getAppState().snackbarRequests;
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      message: "Failed to schedule delete.",
      mode: "error",
    });
    expect(getAppState().transcriptionById["row-1"]).toBeDefined();
  });

  it("deletes the transcription from the menu and closes the menu", async () => {
    root = await renderRow(container);
    const { menu } = await openOptionsMenu(container);

    await act(() => {
      menuItem(menu, "Delete")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });

    expect(mocks.scheduleTranscriptionDelete).toHaveBeenCalledWith(
      sampleTranscription("row-1"),
      5000,
    );
    await flushPopover();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("TranscriptionRow retranscribe icon states", () => {
  it("shows the spinner while the row is in flight", async () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds.push("row-1");
    });
    root = await renderRow(container);

    const button = container.querySelector(
      'button[aria-label="Retranscribing audio clip"]',
    );
    expect(button?.querySelector(".MuiCircularProgress-root")).not.toBeNull();
  });

  it("shows a static hourglass instead of a spinner when motion is reduced", async () => {
    stubMatchMedia(true);
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds.push("row-1");
    });
    root = await renderRow(container);

    const button = container.querySelector(
      'button[aria-label="Retranscribing audio clip"]',
    );
    expect(button?.querySelector(".MuiCircularProgress-root")).toBeNull();
    expect(
      button?.querySelector('[data-testid="retranscribe-hourglass"]'),
    ).not.toBeNull();
  });

  it("shows a check once the row completed a retranscribe", async () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscriptionSuccessIds.push("row-1");
    });
    root = await renderRow(container);

    expect(
      container.querySelector('[data-testid="retranscribe-check"]'),
    ).not.toBeNull();
  });

  it("shows the replay icon while the row is idle", async () => {
    root = await renderRow(container);

    expect(
      container.querySelector('[data-testid="retranscribe-replay"]'),
    ).not.toBeNull();
  });
});

describe("TranscriptionRow context menu", () => {
  const openMenu = async () => {
    root = await renderRow(container);
    return openContextMenu(container);
  };

  it("opens a context menu with common verbs first and Delete last", async () => {
    const menu = await openMenu();
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("aria-label")).toBe("Context menu");
    expect(menuLabels(menu)).toEqual([
      "Copy text",
      "Copy ID",
      "Transcription Details",
      "Retranscribe",
      "Delete",
    ]);
    // Divider sits between Retranscribe and Delete.
    expect(menu?.querySelector("hr")).not.toBeNull();
    const items = menu?.querySelectorAll('[role="menuitem"]') ?? [];
    expect(items[items.length - 1].textContent).toBe("Delete");
  });

  it("disables Retranscribe in the context menu while the row is in flight", async () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds.push("row-1");
    });
    const menu = await openMenu();
    const item = Array.from(
      menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    ).find((el) => el.textContent?.includes("Retranscribing"));
    expect(item?.getAttribute("aria-disabled")).toBe("true");

    await act(() => {
      item?.click();
    });

    expect(mocks.openRetranscribeDialog).not.toHaveBeenCalled();
  });

  it("omits Retranscribe for a row without stored audio", async () => {
    // Incognito import memory records and failure rows stored with audio
    // retention off have nothing to replay, and the retranscribe flow loads
    // audio from the repository by id, which fails for them.
    produceAppState((draft) => {
      const record = draft.transcriptionById["row-1"];
      if (record) {
        record.audio = undefined;
      }
    });
    const menu = await openMenu();
    expect(menu).not.toBeNull();
    expect(menuLabels(menu)).toEqual([
      "Copy text",
      "Copy ID",
      "Transcription Details",
      "Delete",
    ]);
  });

  it("deletes the transcription when the Delete item is clicked", async () => {
    const menu = await openMenu();
    const deleteItem = Array.from(
      menu?.querySelectorAll('[role="menuitem"]') ?? [],
    ).find((el) => el.textContent === "Delete") as HTMLElement | undefined;
    expect(deleteItem).toBeTruthy();

    await act(() => {
      deleteItem?.click();
    });

    expect(mocks.scheduleTranscriptionDelete).toHaveBeenCalledWith(
      sampleTranscription("row-1"),
      5000,
    );
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("TranscriptionRow footer expansion control", () => {
  let scrollHeightDescriptor: PropertyDescriptor | undefined;

  const stubOverflow = () => {
    scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      value: 320,
    });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element, pseudo?: string | null) => {
        const styles = real(el, pseudo);
        return new Proxy(styles, {
          get: (target, prop) =>
            prop === "lineHeight"
              ? "20px"
              : (target as unknown as Record<PropertyKey, unknown>)[
                  prop as PropertyKey
                ],
        });
      },
    );
  };

  afterEach(() => {
    vi.restoreAllMocks();
    if (scrollHeightDescriptor) {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollHeight",
        scrollHeightDescriptor,
      );
    } else {
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
  });

  it("offers the expansion control only when the transcript clamps, and expands in place", async () => {
    stubOverflow();
    root = await renderRow(container);

    const showMore = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((el) => /show more/i.test(el.textContent ?? ""));
    expect(showMore).toBeDefined();

    await act(() => {
      showMore?.click();
    });
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some(
        (el) => /show less/i.test(el.textContent ?? ""),
      ),
    ).toBe(true);

    const showLess = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((el) => /show less/i.test(el.textContent ?? ""));
    await act(() => {
      showLess?.click();
    });
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some(
        (el) => /show more/i.test(el.textContent ?? ""),
      ),
    ).toBe(true);
  });

  it("keeps the footer free of the expansion control when nothing clamps", async () => {
    root = await renderRow(container);

    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>("button")).some(
        (el) => /show (more|less)/i.test(el.textContent ?? ""),
      ),
    ).toBe(false);
  });
});

function requireElement<T extends Element>(
  root: ParentNode,
  selector: string,
): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`Expected element matching ${selector}`);
  return found;
}

const detailsRowCard = (rowId: string) =>
  requireElement<HTMLElement>(
    document,
    `[data-transcription-row='${rowId}'] > .MuiBox-root`,
  );

const DetailsFocusHarness = ({ id }: { id: string }) => {
  const detailsOpen = useAppStore(
    (state) => state.transcriptions.detailsDialogOpen,
  );
  const closeDetails = () =>
    produceAppState((draft) => {
      draft.transcriptions.detailsDialogOpen = false;
    });
  return createElement(
    "div",
    null,
    createElement(TranscriptionRow, { id }),
    createElement(
      Dialog,
      { open: detailsOpen, onClose: closeDetails },
      createElement(DialogTitle, null, "Transcription Details"),
      createElement(
        DialogContent,
        null,
        createElement(Button, { onClick: closeDetails }, "Close details"),
      ),
    ),
  );
};

describe("TranscriptionRow card details surface", () => {
  const mountNodes = async (nodes: ReturnType<typeof createElement>[]) => {
    const mounted = createRoot(container);
    await act(() => {
      mounted.render(
        createElement(
          StrictMode,
          null,
          createElement(
            ThemeProvider,
            { theme },
            createElement(
              IntlProvider,
              { locale: "en", messages: en },
              ...nodes,
            ),
          ),
        ),
      );
    });
    return mounted;
  };

  const mountSingleRow = () =>
    mountNodes([
      createElement(TranscriptionRow, { key: "row-1", id: "row-1" }),
    ]);

  const mountDetailsHarness = async () => {
    const mounted = createRoot(container);
    await act(() => {
      mounted.render(
        createElement(
          StrictMode,
          null,
          createElement(
            ThemeProvider,
            { theme },
            createElement(
              IntlProvider,
              { locale: "en", messages: en },
              createElement(DetailsFocusHarness, { id: "row-1" }),
            ),
          ),
        ),
      );
    });
    return mounted;
  };

  const stubOverflowForThisDescribe = () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      value: 320,
    });
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element, pseudo?: string | null) => {
        const computed = realGetComputedStyle(el, pseudo);
        return new Proxy(computed, {
          get: (target, prop) =>
            prop === "lineHeight"
              ? "20px"
              : (target as unknown as Record<PropertyKey, unknown>)[
                  prop as PropertyKey
                ],
        });
      },
    );
    return () => {
      vi.restoreAllMocks();
      if (descriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          descriptor,
        );
      } else {
        delete (HTMLElement.prototype as { scrollHeight?: number })
          .scrollHeight;
      }
    };
  };

  it("renders one native details button stretched over the card without nesting controls", async () => {
    root = await mountSingleRow();
    const card = detailsRowCard("row-1");
    const triggers = card.querySelectorAll<HTMLButtonElement>(
      "button[data-details-trigger]",
    );
    expect(triggers).toHaveLength(1);

    const trigger = triggers[0];
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.type).toBe("button");
    expect(trigger.getAttribute("role")).toBeNull();
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.getAttribute("tabindex")).not.toBe("-1");
    expect(trigger.getAttribute("aria-label")).toBe(
      `Transcription Details: ${new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
      }).format(
        new Date(sampleTranscription("row-1").createdAt),
      )} ${new Intl.DateTimeFormat("en", {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(sampleTranscription("row-1").createdAt))}`,
    );
    expect(trigger.parentElement).toBe(card);
    expect(trigger.childElementCount).toBe(0);
    expect(trigger.textContent).toBe("");
    expect(
      trigger.querySelector("button, a, input, [role], [tabindex]"),
    ).toBeNull();

    // Card and outer row stay plain layout containers, never role=button wrappers.
    expect(card.getAttribute("role")).toBeNull();
    expect(card.hasAttribute("tabindex")).toBe(false);
    const row = requireElement<HTMLElement>(
      document,
      "[data-transcription-row='row-1']",
    );
    expect(row.getAttribute("role")).toBeNull();

    // Every other interactive element is a DOM sibling-branch node, never a child.
    const otherControls = Array.from(
      row.querySelectorAll<HTMLElement>(
        "button, [role='slider'], a[href], input, [tabindex]",
      ),
    ).filter((el) => el !== trigger);
    expect(otherControls.length).toBeGreaterThanOrEqual(5);
    for (const control of otherControls) {
      expect(trigger.contains(control)).toBe(false);
      expect(control.closest("[data-details-trigger]")).toBeNull();
    }

    // Layering contract: header time and footer date stay below trigger z2 so
    // their area opens details; the transcript, player and options wrappers sit
    // at z3 above the trigger in the same context.
    expect(getComputedStyle(trigger).position).toBe("absolute");
    expect(getComputedStyle(trigger).zIndex).toBe("2");
    expect(getComputedStyle(trigger).cursor).toBe("pointer");

    const topRow = card.firstElementChild as HTMLElement;
    expect(getComputedStyle(topRow).zIndex).toBe("auto");
    const audioLayer = topRow.children[1] as HTMLElement;
    expect(
      audioLayer.querySelector('[data-testid="audio-player-pill"]'),
    ).not.toBeNull();
    expect(Number(getComputedStyle(audioLayer).zIndex)).toBe(3);

    const rightLane = topRow.children[2] as HTMLElement;
    expect(getComputedStyle(rightLane).zIndex).toBe("auto");
    const optionsLayer = rightLane.firstElementChild as HTMLElement;
    expect(
      optionsLayer.querySelector('button[aria-label="Options"]'),
    ).not.toBeNull();
    expect(Number(getComputedStyle(optionsLayer).zIndex)).toBe(3);

    const created = new Date(sampleTranscription("row-1").createdAt);
    const dateText = new Intl.DateTimeFormat("en", {
      dateStyle: "medium",
    }).format(created);
    const dateNode = Array.from(card.querySelectorAll("span")).find(
      (node) => node.textContent === dateText,
    );
    expect(dateNode).toBeDefined();
    expect(trigger.contains(dateNode ?? null)).toBe(false);
    expect(getComputedStyle(dateNode as HTMLElement).zIndex).toBe("auto");

    // The transcript layer rises above the trigger so drags stay selectable.
    const transcriptLayer = card.children[1] as HTMLElement;
    expect(Number(getComputedStyle(transcriptLayer).zIndex)).toBe(3);
    expect(getComputedStyle(transcriptLayer).cursor).toBe("pointer");

    const cardStyles = (
      typeof transcriptionCardSx === "function"
        ? transcriptionCardSx(theme)
        : transcriptionCardSx
    ) as Record<string, unknown>;
    expect(cardStyles["& > *"]).toBeUndefined();
  });

  it("opens only the clicked row's details through its details trigger and focuses it", async () => {
    produceAppState((draft) => {
      draft.transcriptionById["row-2"] = {
        ...sampleTranscription("row-2"),
        transcript: "second row transcript",
      };
      draft.transcriptions.transcriptionIds.push("row-2");
    });
    root = await mountNodes([
      createElement(TranscriptionRow, { key: "row-1", id: "row-1" }),
      createElement(TranscriptionRow, { key: "row-2", id: "row-2" }),
    ]);

    const trigger1 = requireElement<HTMLButtonElement>(
      detailsRowCard("row-1"),
      "[data-details-trigger]",
    );
    const trigger2 = requireElement<HTMLButtonElement>(
      detailsRowCard("row-2"),
      "[data-details-trigger]",
    );
    expect(trigger1).not.toBe(trigger2);

    await act(() => {
      trigger2.click();
    });
    expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
    expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith("row-2");
    expect(document.activeElement).toBe(trigger2);

    await act(() => {
      trigger1.click();
    });
    expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(2);
    expect(mocks.openTranscriptionDetailsDialog).toHaveBeenLastCalledWith(
      "row-1",
    );
    expect(document.activeElement).toBe(trigger1);
  });

  it("forwards a plain transcript click to the one details trigger", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const trigger = requireElement<HTMLButtonElement>(
        detailsRowCard("row-1"),
        "[data-details-trigger]",
      );
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;
      expect(Number(getComputedStyle(transcriptLayer).zIndex)).toBeGreaterThan(
        Number(getComputedStyle(trigger).zIndex),
      );

      await act(() => {
        transcriptLayer.click();
      });
      // Forwarding waits out the double-click window first.
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
        "row-1",
      );
      expect(document.activeElement).toBe(trigger);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens details from a click on the transcript text itself", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;
      const paragraph = requireElement<HTMLParagraphElement>(
        transcriptLayer,
        "p",
      );
      expect(paragraph.textContent).toBe(
        sampleTranscription("row-1").transcript,
      );

      // The pointer lands on the text, not the layer's padding, so the forward
      // has to read the layer through the bubble rather than the event target.
      await act(() => {
        paragraph.click();
      });
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
        "row-1",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits out a double-click before forwarding a transcript click", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;

      await act(() => {
        transcriptLayer.click();
      });
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

      // The second press of a double-click cancels the pending forward, so
      // the word selection it triggers is never preempted by the dialog.
      await act(() => {
        transcriptLayer.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
        );
      });
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

      // A later plain click still opens once the delay elapses.
      await act(() => {
        transcriptLayer.click();
      });
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
        "row-1",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a pending forward when a selection appears during the delay", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;
      const selectionSpy = vi.spyOn(window, "getSelection");
      try {
        selectionSpy.mockReturnValue({
          isCollapsed: true,
        } as unknown as Selection);
        await act(() => {
          transcriptLayer.click();
        });
        selectionSpy.mockReturnValue({
          isCollapsed: false,
        } as unknown as Selection);
        await act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
      } finally {
        selectionSpy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a pending forward when another pointer or key lands in the delay", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;

      await act(() => {
        transcriptLayer.click();
      });
      await act(() => {
        document.body.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
        );
      });
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

      await act(() => {
        transcriptLayer.click();
      });
      await act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true }),
        );
      });
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a stale forward from stealing another row's details", async () => {
    vi.useFakeTimers();
    try {
      produceAppState((draft) => {
        draft.transcriptionById["row-2"] = {
          ...sampleTranscription("row-2"),
          transcript: "second row transcript",
        };
        draft.transcriptions.transcriptionIds.push("row-2");
      });
      root = await mountNodes([
        createElement(TranscriptionRow, { key: "row-1", id: "row-1" }),
        createElement(TranscriptionRow, { key: "row-2", id: "row-2" }),
      ]);
      const layer1 = detailsRowCard("row-1").children[1] as HTMLElement;
      const trigger2 = requireElement<HTMLButtonElement>(
        detailsRowCard("row-2"),
        "[data-details-trigger]",
      );

      await act(() => {
        layer1.click();
      });
      // Row 2's own activation is a real pointer press first; that press must
      // cancel row 1's pending forward before row 2 opens.
      await act(() => {
        trigger2.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
        );
      });
      await act(() => {
        trigger2.click();
      });
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
        "row-2",
      );
      await act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
      expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
        "row-2",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a transcript selection drag from opening details", async () => {
    vi.useFakeTimers();
    try {
      root = await mountSingleRow();
      const transcriptLayer = detailsRowCard("row-1")
        .children[1] as HTMLElement;
      const selectionSpy = vi.spyOn(window, "getSelection");
      try {
        selectionSpy.mockReturnValue({
          isCollapsed: false,
        } as unknown as Selection);
        await act(() => {
          transcriptLayer.click();
        });
        expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

        selectionSpy.mockReturnValue({
          isCollapsed: true,
        } as unknown as Selection);
        await act(() => {
          transcriptLayer.click();
        });
        await act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledTimes(1);
        expect(mocks.openTranscriptionDetailsDialog).toHaveBeenCalledWith(
          "row-1",
        );
      } finally {
        selectionSpy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Copy, Retranscribe and disabled in-flight Retranscribe off details", async () => {
    root = await mountSingleRow();
    const trigger = requireElement<HTMLButtonElement>(
      detailsRowCard("row-1"),
      "[data-details-trigger]",
    );

    const copyButton = requireElement<HTMLButtonElement>(
      document,
      'button[aria-label="Copy text"]',
    );
    await act(() => {
      copyButton.click();
    });
    expect(mocks.writeText).toHaveBeenCalledWith(
      sampleTranscription("row-1").transcript,
    );
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    expect(trigger.contains(copyButton)).toBe(false);

    const retranscribe = requireElement<HTMLButtonElement>(
      document,
      'button[aria-label="Retranscribe"]',
    );
    await act(() => {
      retranscribe.click();
    });
    expect(mocks.openRetranscribeDialog).toHaveBeenCalledWith("row-1");
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

    await act(() => {
      produceAppState((draft) => {
        draft.transcriptions.retranscribingIds.push("row-1");
      });
    });
    const inFlight = requireElement<HTMLButtonElement>(
      document,
      'button[aria-label="Retranscribing audio clip"]',
    );
    expect(inFlight.disabled).toBe(true);
    await act(() => {
      inFlight.click();
    });
    expect(mocks.openRetranscribeDialog).toHaveBeenCalledTimes(1);
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    // Even if disabled styles set pointer-events: none on the button, its
    // enclosing options pill layer is still above the details trigger.
    const topRow = detailsRowCard("row-1").firstElementChild as HTMLElement;
    const optionsLayer = topRow.children[2].firstElementChild as HTMLElement;
    expect(optionsLayer.contains(inFlight)).toBe(true);
    expect(Number(getComputedStyle(optionsLayer).zIndex)).toBe(3);
  });

  it("keeps playback button and waveform slider keyboard keys off details", async () => {
    root = await mountSingleRow();
    const trigger = requireElement<HTMLButtonElement>(
      detailsRowCard("row-1"),
      "[data-details-trigger]",
    );

    const play = requireElement<HTMLButtonElement>(
      document,
      'button[aria-label="Play audio"]',
    );
    await act(() => {
      play.click();
    });
    expect(mocks.pillPlayClick).toHaveBeenCalledTimes(1);
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    expect(trigger.contains(play)).toBe(false);

    const slider = requireElement<HTMLElement>(
      document,
      '[role="slider"][aria-label="Playback position"]',
    );
    expect(trigger.contains(slider)).toBe(false);
    const audioLayer = (
      detailsRowCard("row-1").firstElementChild as HTMLElement
    ).children[1] as HTMLElement;
    expect(audioLayer.contains(play)).toBe(true);
    expect(audioLayer.contains(slider)).toBe(true);
    expect(Number(getComputedStyle(audioLayer).zIndex)).toBe(3);

    await act(() => {
      slider.focus();
    });
    expect(document.activeElement).toBe(slider);

    const pressKey = (key: string) =>
      act(() => {
        slider.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      });

    await pressKey("ArrowRight");
    expect(slider.getAttribute("aria-valuenow")).toBe("5");
    await pressKey("ArrowLeft");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await pressKey("End");
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
    await pressKey("Home");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await pressKey(" ");
    const pill = requireElement(document, '[data-testid="audio-player-pill"]');
    expect(pill.getAttribute("data-playing")).toBe("true");
    expect(mocks.pillSliderKeyDown.mock.calls.map(([key]) => key)).toEqual([
      "ArrowRight",
      "ArrowLeft",
      "End",
      "Home",
      " ",
    ]);
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
  });

  it("expands and collapses Show more without opening details", async () => {
    const restore = stubOverflowForThisDescribe();
    try {
      root = await mountSingleRow();
      const trigger = requireElement<HTMLButtonElement>(
        detailsRowCard("row-1"),
        "[data-details-trigger]",
      );
      const findToggle = (label: string) =>
        Array.from(
          detailsRowCard("row-1").querySelectorAll<HTMLButtonElement>("button"),
        ).find((el) => el.textContent?.trim() === label);

      const showMore = findToggle("Show more");
      expect(showMore).toBeDefined();
      expect(trigger.contains(showMore as HTMLElement)).toBe(false);
      expect(
        Number(getComputedStyle(showMore as HTMLElement).zIndex),
      ).toBeGreaterThan(Number(getComputedStyle(trigger).zIndex));
      // Target-size fix: the toggle's clickable box reaches at least 24px tall.
      expect(
        parseFloat(getComputedStyle(showMore as HTMLElement).minHeight),
      ).toBeGreaterThanOrEqual(24);

      await act(() => {
        (showMore as HTMLButtonElement).click();
      });
      expect(findToggle("Show less")).toBeDefined();
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

      await act(() => {
        (findToggle("Show less") as HTMLButtonElement).click();
      });
      expect(findToggle("Show more")).toBeDefined();
      expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("opens the context menu on right-click on the card without opening details", async () => {
    root = await renderRow(container);
    const trigger = requireElement<HTMLButtonElement>(
      detailsRowCard("row-1"),
      "[data-details-trigger]",
    );

    // Right-click lands on the overlay button; contextmenu bubbles to row handler.
    await act(() => {
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 60,
          clientY: 40,
        }),
      );
    });
    let menu = document.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menuLabels(menu)).toEqual([
      "Copy text",
      "Copy ID",
      "Transcription Details",
      "Retranscribe",
      "Delete",
    ]);
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();

    const findMenuItem = (name: string) =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).find(
        (el) => el.textContent === name || el.textContent?.startsWith(name),
      );

    const copyText = findMenuItem("Copy text");
    expect(copyText).toBeDefined();
    await act(async () => {
      (copyText as HTMLElement).click();
      await Promise.resolve();
    });
    expect(mocks.writeText).toHaveBeenCalledWith(
      sampleTranscription("row-1").transcript,
    );
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    await flushPopover();

    // Copy ID item also runs its own action without details.
    menu = await openContextMenu(container);
    expect(menu).not.toBeNull();
    const copyId = findMenuItem("Copy ID");
    expect(copyId).toBeDefined();
    await act(async () => {
      (copyId as HTMLElement).click();
      await Promise.resolve();
    });
    expect(mocks.writeText).toHaveBeenCalledWith("row-1");
    expect(mocks.openTranscriptionDetailsDialog).not.toHaveBeenCalled();
    await flushPopover();
  });

  it("returns focus to the card details trigger when details closes", async () => {
    const openDetailsInStore = (rowId: string) =>
      produceAppState((draft) => {
        draft.transcriptions.detailsDialogTranscriptionId = rowId;
        draft.transcriptions.detailsDialogOpen = true;
      });
    mocks.openTranscriptionDetailsDialog
      .mockImplementationOnce(openDetailsInStore)
      .mockImplementationOnce(openDetailsInStore);

    root = await mountDetailsHarness();
    const trigger = requireElement<HTMLButtonElement>(
      detailsRowCard("row-1"),
      "[data-details-trigger]",
    );

    const waitUntil = async (ready: () => boolean) => {
      for (let attempt = 0; attempt < 200 && !ready(); attempt += 1) {
        await act(async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, 10);
          });
        });
      }
    };

    // Cycle 1: close via Escape on the focused element inside the dialog.
    await act(() => {
      trigger.click();
    });
    await waitUntil(() =>
      requireElement(document.body, '[role="dialog"]').contains(
        document.activeElement,
      ),
    );
    const dialog1 = requireElement(document.body, '[role="dialog"]');
    expect(dialog1.textContent).toContain("Transcription Details");
    expect(dialog1.contains(document.activeElement)).toBe(true);

    const focusTarget1 = document.activeElement as HTMLElement;
    await act(() => {
      focusTarget1.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await waitUntil(
      () =>
        document.body.querySelector('[role="dialog"]') === null &&
        document.activeElement === trigger,
    );
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Cycle 2: open again from the trigger and close via dialog Close button.
    await act(() => {
      trigger.click();
    });
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const closeButton = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        '[role="dialog"] button',
      ),
    ).find((el) => el.textContent?.includes("Close details"));
    expect(closeButton).toBeDefined();
    await act(() => {
      (closeButton as HTMLButtonElement).click();
    });
    await waitUntil(() => document.activeElement === trigger);
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps History loading skeleton cards free of focusables and pointer actions", async () => {
    root = await mountNodes([
      createElement(HistoryListSkeleton, { key: "skeleton", rows: 3 }),
    ]);
    const skeleton = requireElement<HTMLElement>(
      document,
      '[data-testid="history-list-skeleton"]',
    );
    expect(skeleton.getAttribute("role")).toBe("status");
    expect(skeleton.getAttribute("aria-busy")).toBe("true");
    expect(
      skeleton.querySelectorAll(
        "button, [data-details-trigger], [role='button'], [role='slider'], [tabindex], a[href]",
      ),
    ).toHaveLength(0);
    expect(skeleton.querySelectorAll("a")).toHaveLength(0);

    const skeletonRows = Array.from(skeleton.children) as HTMLElement[];
    expect(skeletonRows).toHaveLength(3);
    for (const rowWrapper of skeletonRows) {
      const shell = rowWrapper.firstElementChild as HTMLElement;
      expect(getComputedStyle(shell).position).toBe("relative");
      expect(getComputedStyle(shell).pointerEvents).toBe("none");
    }
  });
});
