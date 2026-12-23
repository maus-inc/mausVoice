// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
vi.mock("../root/AppSideEffects", () => ({ AppSideEffects: () => null }));
vi.mock("../../utils/analytics.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/analytics.utils")>()),
  trackOnboardingStep: vi.fn(),
  trackOnboardingOutcome: vi.fn(),
  trackButtonClick: vi.fn(),
}));
vi.mock("../login/LoginForm", () => ({ LoginForm: () => null }));

const motionSpy = vi.hoisted(() => ({
  animatePresenceCustom: undefined as unknown,
  variants: undefined as
    | { gone?: (custom: unknown) => { transition?: { duration?: number } } }
    | undefined,
  deferExit: false,
  pendingExitCount: 0,
  flushListeners: new Set<() => void>(),
}));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  const { isValidElement, useEffect, useRef, useState } = await import("react");
  const getChildKey = (node: unknown) =>
    isValidElement(node) ? node.key : null;
  const MockAnimatePresence = ({
    custom,
    mode,
    children,
  }: {
    custom?: unknown;
    mode?: string;
    children: React.ReactNode;
  }) => {
    const [, setTick] = useState(0);
    const heldRef = useRef<React.ReactNode | null>(null);
    const holdingRef = useRef(false);
    if (custom !== undefined) motionSpy.animatePresenceCustom = custom;
    useEffect(() => {
      const listener = () => setTick((n) => n + 1);
      motionSpy.flushListeners.add(listener);
      return () => {
        motionSpy.flushListeners.delete(listener);
      };
    }, []);
    const shouldHold =
      motionSpy.deferExit &&
      mode === "wait" &&
      heldRef.current !== null &&
      getChildKey(children) !== getChildKey(heldRef.current);
    if (shouldHold) {
      if (!holdingRef.current) {
        holdingRef.current = true;
        motionSpy.pendingExitCount += 1;
      }
      return heldRef.current;
    }
    if (holdingRef.current) {
      holdingRef.current = false;
      motionSpy.pendingExitCount -= 1;
    }
    heldRef.current = children;
    return children;
  };
  return {
    ...actual,
    AnimatePresence: MockAnimatePresence,
    motion: {
      ...actual.motion,
      create: actual.motion.create,
      div: ({
        variants,
        children,
      }: {
        variants?: typeof motionSpy.variants;
        children?: React.ReactNode;
      }) => {
        if (variants) motionSpy.variants = variants;
        return createElement("div", null, children);
      },
      span: ({
        style,
        children,
      }: {
        style?: React.CSSProperties;
        children?: React.ReactNode;
      }) => createElement("span", { style }, children),
    },
  };
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import OnboardingPage from "./OnboardingPage";

ensureUiHarness();
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.initialized = true;
  state.onboarding.currentPage = "signIn";
  state.onboarding.title = "Old title";
  state.onboarding.company = "Old company";
  state.onboarding.name = "Maria Garcia";
  state.onboarding.firstName = "Maria";
  state.onboarding.lastName = "Garcia";
  state.onboarding.lastNameEnabled = true;
  state.local.onboardingResumePage = null;
  state.local.onboardingNameDraft = "Maria Garcia";
  state.local.onboardingNameDraftUserId = "first-user-id";
  state.auth = {
    uid: "first-user-id",
    email: "first@example.com",
    displayName: "Maria Garcia",
    providers: ["password"],
  };
  state.userById["first-user-id"] = {
    id: "first-user-id",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "Maria Garcia",
    onboarded: false,
    playInteractionChime: true,
    hasFinishedTutorial: false,
    wordsThisMonth: 0,
    wordsTotal: 0,
  };
  setAppState(state, true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  motionSpy.deferExit = false;
  motionSpy.pendingExitCount = 0;
  act(() => root.unmount());
  container.remove();
});

describe("OnboardingPage auth handoff", () => {
  it("resets account-scoped onboarding state when the UID changes", async () => {
    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(OnboardingPage)),
      );
    });

    const next = structuredClone(getAppState());
    next.auth = {
      uid: "second-user-id",
      email: "second@example.com",
      displayName: "Bob Jones",
      providers: ["password"],
    };
    next.userById["second-user-id"] = {
      id: "second-user-id",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      name: "Bob Jones",
      onboarded: false,
      playInteractionChime: true,
      hasFinishedTutorial: false,
      wordsThisMonth: 0,
      wordsTotal: 0,
    };
    next.authSessionNonce += 1;
    act(() => setAppState(next, true));

    expect(getAppState().onboarding.name).toBe("Bob Jones");
    expect(getAppState().onboarding.title).toBe("");
    expect(getAppState().onboarding.company).toBe("");
    expect(getAppState().local.onboardingResumePage).toBe(
      "chooseTranscription",
    );
    expect(getAppState().local.onboardingNameDraft).toBe("Bob Jones");
    expect(getAppState().local.onboardingNameDraftUserId).toBe(
      "second-user-id",
    );
  });

  it("passes live departure exit timing through AnimatePresence custom prop", async () => {
    const start = structuredClone(getAppState());
    start.onboarding.currentPage = "signIn";
    start.onboarding.lastNavigationWasKeyboard = false;
    setAppState(start, true);

    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(OnboardingPage)),
      );
    });
    expect(
      motionSpy.variants?.gone?.(motionSpy.animatePresenceCustom)?.transition
        ?.duration,
    ).toBeGreaterThan(0);

    const kbDeparture = structuredClone(getAppState());
    kbDeparture.onboarding.currentPage = "chooseTranscription";
    kbDeparture.onboarding.lastNavigationWasKeyboard = true;
    act(() => setAppState(kbDeparture, true));
    expect(
      motionSpy.variants?.gone?.(motionSpy.animatePresenceCustom)?.transition
        ?.duration,
    ).toBe(0);

    const mouseDeparture = structuredClone(getAppState());
    mouseDeparture.onboarding.currentPage = "personalCredentials";
    mouseDeparture.onboarding.lastNavigationWasKeyboard = false;
    act(() => setAppState(mouseDeparture, true));
    expect(
      motionSpy.variants?.gone?.(motionSpy.animatePresenceCustom)?.transition
        ?.duration,
    ).toBeGreaterThan(0);
  });

  it("exposes aria-current=step on the progress list item and focuses new step heading after transition", async () => {
    const start = structuredClone(getAppState());
    start.onboarding.currentPage = "chooseTranscription";
    start.onboarding.history = ["signIn"];
    setAppState(start, true);

    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(OnboardingPage)),
      );
    });

    expect(document.activeElement).toBe(document.body);
    expect(container.querySelectorAll('li[aria-current="step"]')).toHaveLength(
      1,
    );
    expect(container.querySelectorAll('div[aria-current="step"]')).toHaveLength(
      0,
    );

    const initialHeading = container.querySelector<HTMLElement>(
      '[data-onboarding-step-heading="true"]',
    );
    expect(initialHeading).not.toBeNull();

    const nextStep = structuredClone(getAppState());
    nextStep.onboarding.currentPage = "personalCredentials";
    nextStep.onboarding.history = ["signIn", "chooseTranscription"];
    motionSpy.deferExit = true;
    act(() => setAppState(nextStep, true));

    // While mode="wait" is holding the exiting step, focus stays on body and
    // the outgoing step heading remains mounted until exit completes.
    expect(motionSpy.pendingExitCount).toBeGreaterThan(0);
    expect(document.activeElement).toBe(document.body);
    expect(
      container.querySelector<HTMLElement>(
        '[data-onboarding-step-heading="true"]',
      ),
    ).toBe(initialHeading);

    act(() => {
      motionSpy.deferExit = false;
      motionSpy.flushListeners.forEach((listener) => listener());
    });

    const heading = container.querySelector<HTMLElement>(
      '[data-onboarding-step-heading="true"]',
    );
    expect(heading).not.toBeNull();
    expect(heading).not.toBe(initialHeading);
    expect(document.activeElement).toBe(heading);
    expect(container.querySelectorAll('li[aria-current="step"]')).toHaveLength(
      1,
    );
  });
});
