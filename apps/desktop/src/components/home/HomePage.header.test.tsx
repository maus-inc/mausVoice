// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { LOCAL_USER_ID } from "../../utils/user.utils";

vi.mock("./HomeSideEffects", () => ({ HomeSideEffects: () => null }));
vi.mock("./GettingStartedList", () => ({ GettingStartedList: () => null }));
vi.mock("../common/DictationInstruction", () => ({
  DictationInstruction: () => (
    <div data-testid="dictation-instruction">Press your hotkey</div>
  ),
}));
vi.mock("../transcriptions/TranscriptRow", () => ({
  TranscriptionRow: () => null,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import HomePage from "./HomePage";

ensureUiHarness();

const previewUser: User = {
  id: LOCAL_USER_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  name: "Morgan Lee",
  bio: null,
  onboarded: true,
  playInteractionChime: true,
  hasFinishedTutorial: true,
  wordsThisMonth: 12_340,
  wordsThisMonthMonth: "2026-10",
  wordsTotal: 84_120,
  streak: 7,
  streakRecordedAt: "2026-10-08",
};

describe("HomePage caption band", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.auth = {
      uid: LOCAL_USER_ID,
      email: "preview@mausvoice.local",
      displayName: previewUser.name,
      providers: ["preview"],
    };
    state.userById[LOCAL_USER_ID] = previewUser;
    state.home.dailyActivityStatus = "success";
    setAppState(state, true);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("greets from the caption band and scrolls the frame under it", () => {
    // The page keeps its one h1 in the band; the sections below keep their own
    // lower headings, and none of them sits in the band.
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    const heading = requireElement(
      container.querySelector("h1"),
      "the greeting",
    );
    expect(heading.textContent).toBe("Welcome back, Morgan");
    expect(getComputedStyle(heading).fontWeight).toBe("500");

    const pane = requireElement(
      container.querySelector("[data-collapsing-header-page]"),
      "the page pane",
    );
    const scroller = requireElement(
      pane.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    const band = requireElement(scroller.firstElementChild, "the caption band");
    const instruction = requireElement(
      container.querySelector('[data-testid="dictation-instruction"]'),
      "the dictation instruction",
    );
    const frame = requireElement(
      container.querySelector('[data-testid="home-page-frame"]'),
      "the home frame",
    );

    // The greeting and the hotkey hint are the band: the hint fades as the
    // band collapses and the greeting stays. The frame is the page body.
    expect(band.contains(heading)).toBe(true);
    expect(band.contains(instruction)).toBe(true);
    expect(band.querySelectorAll("h1,h2,h3,h4,h5,h6")).toHaveLength(1);
    expect(heading.closest('[aria-hidden="true"]')).toBeNull();
    expect(
      band.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(getComputedStyle(band).position).toBe("sticky");
    expect(getComputedStyle(scroller).overflowY).toBe("auto");
  });

  it("keeps the band and the frame on the same column", () => {
    const heading = requireElement(
      container.querySelector("h1"),
      "the greeting",
    );
    const bandContainer = requireElement(
      heading.closest(".MuiContainer-root"),
      "the band container",
    );
    const frame = requireElement(
      container.querySelector('[data-testid="home-page-frame"]'),
      "the home frame",
    );
    const rules = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText.replace(/\s+/g, ""));

    // The frame is a 620px column inside the body container's default
    // gutters, which are 24px at every width the window can reach: its
    // minimum is 800px and the gutters step up at 600px. The band is that
    // same column in those same gutters: its box is the frame plus a gutter
    // each side and its padding is the gutter, so the greeting sits over the
    // left edge of the cards at every width, whether the band is expanded or
    // collapsed. jsdom cannot evaluate the 600px query, so the body's gutter
    // is stated here rather than read from it.
    const classRule = (element: Element, property: string) =>
      rules
        .find((rule) =>
          [...element.classList].some((name) => rule.startsWith(`.${name}{`)),
        )
        ?.includes(property);
    expect(classRule(frame, "max-width:620px")).toBe(true);
    expect(classRule(bandContainer, "max-width:668px")).toBe(true);
    expect(getComputedStyle(bandContainer).paddingLeft).toBe("24px");
    expect(getComputedStyle(bandContainer).paddingRight).toBe("24px");
  });
});
