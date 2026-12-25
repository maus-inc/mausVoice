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
import { getAppState, produceAppState, setAppState } from "../../store";
import { createDefaultPreferences } from "../../actions/user-actions-core";
import {
  transcriptionCardSx,
  transcriptionDividerSx,
} from "./transcription-card.styles";

const mocks = vi.hoisted(() => ({
  deleteTranscription: vi.fn(),
  scheduleTranscriptionDelete: vi.fn(),
  undoTranscriptionDelete: vi.fn(),
  openRetranscribeDialog: vi.fn(),
  openTranscriptionDetailsDialog: vi.fn(),
  invoke: vi.fn(() => Promise.resolve(true)),
  writeText: vi.fn(() => Promise.resolve()),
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

vi.mock("./AudioPlayerPill", () => ({
  AudioPlayerPill: () =>
    createElement("div", { "data-testid": "audio-player-pill" }),
}));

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
    expect(String(before.background)).toContain("linear-gradient(180deg");
    expect(styles["&:hover::before, &[data-menu-open='true']::before"]).toEqual(
      {
        opacity: 1,
      },
    );
  });

  it("narrows and edge-fades the card divider across light and dark modes", () => {
    const dividerStyles = (
      transcriptionDividerSx(theme) as Record<string, unknown>
    )["&.MuiDivider-root"] as Record<string, unknown>;
    expect(dividerStyles.width).toBe("64%");
    expect(dividerStyles.margin).toBe("4px auto");
    expect(dividerStyles.height).toBe("1px");
    expect(dividerStyles.borderWidth).toBe(0);
    expect(dividerStyles.borderBottomWidth).toBe(0);
    expect(String(dividerStyles.background)).toContain("linear-gradient(90deg");
    const darkRules = Object.entries(dividerStyles).find(([key]) =>
      key.includes("dark"),
    )?.[1] as Record<string, unknown> | undefined;
    expect(String(darkRules?.background)).toContain("linear-gradient(90deg");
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
