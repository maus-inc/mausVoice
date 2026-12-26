// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Fragment, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { produceAppState, setAppState, useAppStore } from "../../store";

ensureUiHarness();

/**
 * A dialog must give focus back to the control that opened it.
 *
 * Source-level naming checks and selected rendered name tests cover other
 * aspects of dialogs; they do not prove all dialog interactions. These tests
 * exercise Escape and focus restoration for two different control patterns.
 *
 * It is easy to lose and hard to notice. MUI restores focus to whatever was
 * focused when the dialog mounted, so a component that re-renders while the
 * dialog is open and re-invokes the modal, or that portals a second modal, can
 * leave focus on `document.body` with every other assertion still green. A
 * keyboard user then tabs from the top of the page instead of from where they
 * were, which is the failure this file exists to catch.
 *
 * jsdom is enough for the assertion because MUI's own focus trap is the code
 * under test; the browser check confirmed the same behaviour end to end.
 */

/**
 * The catalogs are keyed by generated ids (`@formatjs/intl` refuses to format a
 * message declared only as `defaultMessage`), so the messages are rendered from
 * their `defaultMessage` here rather than from `en.json`. The text is not what
 * this file asserts; the element focus lands on is.
 */
vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    IntlProvider: ({ children }: { children: ReactNode }) => children,
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage ?? "",
      formatNumber: (value: number) => String(value),
    }),
  };
});

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const flush = async () => {
  // MUI restores focus in a `setTimeout`, not synchronously with the close.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  resetState();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  document.body.innerHTML = "";
  resetState();
});

/**
 * Renders a trigger that opens a dialog, presses Escape, and reports where
 * focus went.
 *
 * `open` and `close` are driven through the store because that is how these
 * dialogs are really controlled: none of them take an `open` prop, they read
 * their flag from app state. That also means the trigger button below is a
 * stand-in for the settings row that sets the same flag, which is what the
 * browser check used.
 */
const focusAfterEscape = async (
  render: (opened: boolean, close: () => void) => ReactNode,
  setStoreFlag: (open: boolean) => void,
): Promise<string | null> => {
  /**
   * `opened` is React state here rather than only app state, because the two
   * dialogs this covers are controlled differently: `AudioDialog` reads its flag
   * from the store and closes itself through `onClose`, while `AddTermDialog`
   * takes `open` and `onClose` as props. Driving both through state keeps the
   * harness from having to know which is which.
   */
  const Harness = () => {
    const [opened, setOpened] = useState(false);
    const close = () => {
      setOpened(false);
      setStoreFlag(false);
    };
    return createElement(
      Fragment,
      null,
      createElement(
        "button",
        {
          type: "button",
          onClick: () => {
            setOpened(true);
            setStoreFlag(true);
          },
        },
        "Open",
      ),
      render(opened, close),
    );
  };

  await act(async () => {
    root?.render(createElement(Harness));
  });

  const button = container.querySelector("button");
  button?.focus();
  await act(async () => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();

  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

  // Escape is MUI's own handler, attached to the modal root, so the event
  // starts inside the dialog and bubbles: a `document`-level dispatch never
  // reaches it, and an assertion after one would pass whatever the dialog did.
  await act(async () => {
    document.body
      .querySelector<HTMLElement>('[role="dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
  });
  await flush();
  await flush();
  // The closing transition can keep the dialog mounted in jsdom. Its focus
  // trap must nevertheless have released focus through the real Escape path.
  expect(document.activeElement).toBe(button);

  return document.activeElement?.textContent ?? null;
};

describe("a dismissed dialog returns focus to its trigger", () => {
  it("restores focus for the audio dialog", async () => {
    // Imported inside the test so the heavy children are only constructed once
    // the jsdom environment is set up by this file's directives.
    const { AudioDialog } = await import("../settings/AudioDialog");

    const label = await focusAfterEscape(
      () => createElement(AudioDialog),
      (open) =>
        produceAppState((draft) => {
          draft.settings.audioDialogOpen = open;
        }),
    );

    expect(label).toBe("Open");
    expect(useAppStore.getState().settings.audioDialogOpen).toBe(false);
  });

  it("restores focus for the add-term dialog", async () => {
    const { AddTermDialog } = await import("../dictionary/AddTermDialog");
    const onClose = vi.fn();

    const label = await focusAfterEscape(
      (opened, close) =>
        createElement(AddTermDialog, {
          open: opened,
          onClose: () => {
            onClose();
            close();
          },
          onAddGlossaryTerms: () => {},
          onAddReplacement: () => {},
        }),
      () => {},
    );

    expect(label).toBe("Open");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
