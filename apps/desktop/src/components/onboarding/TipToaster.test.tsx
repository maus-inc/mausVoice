// @vitest-environment jsdom
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { TIP_STACK_INSET_VAR } from "../../styles/tip-stack-inset";
import { THEME_PROVIDER_CONFIG, theme } from "../../theme";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

const mocks = vi.hoisted(() => ({
  state: {
    local: { dismissedTipIds: [] as string[] },
    voiceTypingTipPrompt: null as
      import("../../utils/voice-typing-tip").VoiceTypingTipPromptState | null,
  },
  dismissTip: vi.fn(),
}));

vi.mock("../../store", () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector(mocks.state),
}));

vi.mock("../../actions/onboarding.actions", () => ({
  dismissTip: mocks.dismissTip,
}));

vi.mock("../../utils/platform.utils", () => ({
  getPlatform: () => "macos",
}));

// jsdom cannot play the real exit animation, so the presence wrapper keeps
// the removed child mounted (as the real library does while it exits) and
// reports completion one tick later — the same contract `TipCard`'s deferred
// `dismissTip` relies on.
vi.mock("framer-motion", async () => {
  const React = await import("react");
  const AnimatePresence = ({
    children,
    onExitComplete,
  }: {
    children: ReactNode;
    onExitComplete?: () => void;
  }) => {
    const [exiting, setExiting] = React.useState<ReactNode | null>(null);
    const previous = React.useRef<ReactNode | null>(null);
    const timerId = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const live = children ?? null;
    React.useEffect(() => {
      if (live) {
        previous.current = live;
        setExiting((current) => (current === null ? current : null));
        return;
      }
      if (previous.current === null || timerId.current !== null) return;
      setExiting(previous.current);
      previous.current = null;
      // No per-render cleanup: the re-render caused by `setExiting` would
      // cancel the very completion it is waiting for.
      timerId.current = globalThis.setTimeout(() => {
        timerId.current = null;
        onExitComplete?.();
      }, 0);
    });
    React.useEffect(
      () => () => {
        if (timerId.current !== null) {
          globalThis.clearTimeout(timerId.current);
          timerId.current = null;
        }
      },
      [],
    );
    return live ?? exiting ?? null;
  };
  return {
    useReducedMotion: () => true,
    AnimatePresence,
    motion: {
      div: ({
        children,
        style,
        role,
        tabIndex,
        "aria-label": label,
        "data-voice-typing-tip": dataTip,
      }: {
        children: ReactNode;
        style?: React.CSSProperties;
        role?: string;
        tabIndex?: number;
        "aria-label"?: string;
        "data-voice-typing-tip"?: string;
      }) =>
        React.createElement(
          "div",
          {
            style,
            role,
            tabIndex,
            "aria-label": label,
            "data-voice-typing-tip": dataTip,
          },
          children,
        ),
    },
  };
});

import { TipToaster } from "./TipToaster";
import { setTipAction } from "./tip-actions";

ensureUiHarness();
setMatchMedia(false);

let container: HTMLDivElement;
let root: Root | null;

const renderToaster = (path: string) =>
  act(() => {
    root?.render(
      createElement(
        ThemeProvider,
        { theme, ...THEME_PROVIDER_CONFIG },
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(TipToaster),
        ),
      ),
    );
  });

/**
 * Mounts `TipToaster` under a real, still-live router navigation instead of
 * `MemoryRouter`'s `initialEntries` (which only seeds the very first
 * location; re-rendering with a new value does not navigate an already
 * mounted router). Exposes the router's own `navigate` so a test can move
 * between tip routes the same way the app does, without unmounting
 * `TipToaster` itself.
 */
const renderNavigable = (initialPath: string) => {
  let navigateRef: ((to: string) => void) | null = null;
  const Harness = () => {
    const navigate = useNavigate();
    useEffect(() => {
      navigateRef = navigate;
    }, [navigate]);
    return createElement(TipToaster);
  };
  act(() => {
    root?.render(
      createElement(
        ThemeProvider,
        { theme, ...THEME_PROVIDER_CONFIG },
        createElement(
          MemoryRouter,
          { initialEntries: [initialPath] },
          createElement(Harness),
        ),
      ),
    );
  });
  return (to: string) => act(() => navigateRef?.(to));
};

/** The fixed corner stack: the only fixed-position element the toaster adds. */
const stack = (): HTMLElement => {
  const found = Array.from(document.body.children).find(
    (el) =>
      el instanceof HTMLElement && getComputedStyle(el).position === "fixed",
  );
  if (!(found instanceof HTMLElement)) {
    throw new Error("Tip stack not found");
  }
  return found;
};

const noteCount = () =>
  document.querySelectorAll('[data-tip-frame="true"]').length;

/** The hidden live region `TipToaster` announces a newly shown tip through. */
const liveRegion = (): HTMLElement => {
  const region = document.querySelector('[role="status"]');
  if (!(region instanceof HTMLElement)) {
    throw new Error("Live region not found");
  }
  return region;
};

/**
 * The dismiss control sits on the card's pattern-image header
 * (`data-tip-card`), a sibling of the `data-tip-frame` row `TipCardFrame`
 * renders for the icon, title, and body, not a descendant of it.
 */
const dismissButtonIn = (titleText: string): HTMLButtonElement => {
  const cards = Array.from(
    document.querySelectorAll<HTMLElement>('[data-tip-card="true"]'),
  );
  const card = cards.find((c) => c.textContent?.includes(titleText));
  const button = card?.querySelector<HTMLButtonElement>(
    'button[aria-label="Dismiss tip"]',
  );
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Dismiss control for "${titleText}" not found`);
  }
  return button;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.local.dismissedTipIds = [];
  mocks.state.voiceTypingTipPrompt = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  document.body.innerHTML = "";
});

describe("TipToaster", () => {
  it("shows the route's tip on the styling route", async () => {
    await renderToaster("/dashboard/styling");

    expect(noteCount()).toBe(1);
    expect(document.body.textContent).toContain(
      "Teach mausVoice how you write",
    );
  });

  it("bounds the compact tip through its motion wrapper without blocking the page", async () => {
    await renderToaster("/dashboard/styling");
    const card = document.querySelector<HTMLElement>('[data-tip-card="true"]')!;
    const motion = card.parentElement!;
    const wrapper = motion.parentElement!;
    expect(motion.style.height).toBe("100%");
    expect(getComputedStyle(stack()).pointerEvents).toBe("none");
    const mediaRules = [...document.styleSheets].flatMap((sheet) =>
      [...sheet.cssRules].flatMap((rule) =>
        rule instanceof CSSMediaRule &&
        rule.conditionText === "(max-height: 500px)"
          ? [...rule.cssRules].filter(
              (child): child is CSSStyleRule =>
                child instanceof CSSStyleRule &&
                wrapper.matches(child.selectorText),
            )
          : [],
      ),
    );
    expect(mediaRules.some((rule) => rule.style.maxHeight === "60%")).toBe(
      true,
    );
  });

  it("keeps the existing tip focused while a voice prompt joins a scrollable stack", async () => {
    await renderToaster("/dashboard/styling");
    const card = document.querySelector<HTMLElement>('[data-tip-card="true"]')!;
    card.focus();
    mocks.state.voiceTypingTipPrompt = {
      id: 11,
      variantIndex: 0,
      ctaKind: "try",
      shortcutCombo: null,
      shownAtMs: 1,
      noThanksRevealAtMs: 2,
      noThanksVisible: true,
      mirroredOnPill: false,
    };
    await renderToaster("/dashboard/styling");
    const region = document.querySelector<HTMLElement>(
      '[role="region"][aria-label="Tips"]',
    )!;
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(getComputedStyle(region).overflowY).toBe("auto");
    expect(region.contains(card)).toBe(true);
    expect(document.activeElement).toBe(card);
    expect(region.textContent).toContain("Try voice typing");
    mocks.state.voiceTypingTipPrompt = null;
    await renderToaster("/dashboard/styling");
    expect(document.querySelector('[aria-label="Tips"]')).toBeNull();
    expect(document.querySelector('[data-tip-card="true"]')).toBe(card);
    expect(document.activeElement).toBe(card);
  });

  it("matches the route even with a trailing slash", async () => {
    // React Router renders existing routes with a trailing slash and keeps
    // it in `pathname`; the match must still hold or the tip hides there.
    await renderToaster("/dashboard/styling/");

    expect(noteCount()).toBe(1);
    expect(document.body.textContent).toContain(
      "Teach mausVoice how you write",
    );
  });

  it("shows nothing on a route with no tip", async () => {
    await renderToaster("/dashboard/help");

    expect(noteCount()).toBe(0);
  });

  it("shows the AI-provider tip on the AI models page", async () => {
    await renderToaster("/dashboard/settings/ai-models");

    expect(noteCount()).toBe(1);
    expect(document.body.textContent).toContain(
      "Add an AI provider for polishing",
    );
  });

  it("shows the update-channel tip on the system page, not the AI models page", async () => {
    // The settings surface is routed, so each tip anchors to the page where
    // its feature lives rather than stacking both on the bare settings route.
    await renderToaster("/dashboard/settings/system");

    expect(noteCount()).toBe(1);
    expect(document.body.textContent).toContain("Try beta builds early");
  });

  it("hides a dismissed tip", async () => {
    mocks.state.local.dismissedTipIds = ["writing-styles"];
    await renderToaster("/dashboard/styling");

    expect(noteCount()).toBe(0);
  });

  it("reserves the stack's height for the page so content scrolls clear", () => {
    // jsdom lays nothing out, so the height is stubbed. The inset must carry
    // the measured height plus the corner offset and the gap, or a pane that
    // pads its own end would still end under the card.
    const height = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(120);
    try {
      const navigate = renderNavigable("/dashboard/styling");

      expect(
        document.documentElement.style.getPropertyValue(TIP_STACK_INSET_VAR),
      ).toBe("144px");

      navigate("/dashboard/help");

      expect(
        document.documentElement.style.getPropertyValue(TIP_STACK_INSET_VAR),
      ).toBe("0px");
    } finally {
      height.mockRestore();
    }
  });

  it("anchors the stack to the bottom-right corner, under overlays", async () => {
    await renderToaster("/dashboard/styling");

    const style = getComputedStyle(stack());
    expect(style.position).toBe("fixed");
    expect(style.right).toBe("16px");
    // The corner offset plus whatever a bottom bar on this route published:
    // with no bar mounted the lift is zero and the card sits at the corner.
    expect(style.bottom).toBe("calc(16px + var(--tip-stack-lift, 0px))");
    // Below the transient Sonner toasts and the MUI overlay surfaces, above
    // the page content: a toast may sit on a tip, a tip never on a toast.
    expect(style.zIndex).toBe("1100");
  });

  it("re-docks the voice tip to the bottom-left when scrolling moves the focused field under it", async () => {
    mocks.state.voiceTypingTipPrompt = {
      id: 7,
      variantIndex: 0,
      ctaKind: "try",
      shortcutCombo: ["AltLeft", "Space"],
      shownAtMs: Date.now(),
      noThanksRevealAtMs: Date.now() + 10_000,
      noThanksVisible: false,
      mirroredOnPill: false,
    };

    const rectAt = (left: number, top: number): DOMRect =>
      ({
        left,
        right: left + 200,
        top,
        bottom: top + 100,
        width: 200,
        height: 100,
      }) as DOMRect;

    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();
    input.getBoundingClientRect = () => rectAt(0, 0);

    await renderToaster("/dashboard/help");

    expect(
      document.querySelector('[data-voice-typing-tip-dock="bottom-right"]'),
    ).not.toBeNull();

    // Scrolling moves the still-focused field into the toast corner without
    // any resize or focus event, so the dock must recompute on scroll alone.
    input.getBoundingClientRect = () =>
      rectAt(window.innerWidth - 250, window.innerHeight - 150);
    await act(() => {
      input.dispatchEvent(new Event("scroll"));
    });

    const leftDock = document.querySelector<HTMLElement>(
      '[data-voice-typing-tip-dock="bottom-left"]',
    )!;
    expect(leftDock).not.toBeNull();
    const scrollRegion = leftDock.querySelector<HTMLElement>(
      '[role="region"][aria-label="Voice typing tip"]',
    )!;
    expect(scrollRegion.getAttribute("tabindex")).toBe("0");
    await act(async () => {
      scrollRegion.focus();
    });
    expect(document.activeElement).toBe(scrollRegion);
    await act(async () => {
      scrollRegion.dispatchEvent(new Event("scroll"));
    });
    expect(
      document.querySelector('[data-voice-typing-tip-dock="bottom-left"]'),
    ).toBe(leftDock);
    input.remove();
  });

  it("persists the dismissal once the exit finishes and clears the slot", async () => {
    await renderToaster("/dashboard/styling");

    act(() => {
      dismissButtonIn("Teach mausVoice how you write").click();
    });
    expect(mocks.dismissTip).not.toHaveBeenCalled();

    await vi.waitFor(() => {
      expect(mocks.dismissTip).toHaveBeenCalledWith("writing-styles");
    });
    // The store mock is not subscribed live, so mirror the persistence it
    // recorded and re-render: with the id dismissed, the slot clears.
    mocks.state.local.dismissedTipIds = ["writing-styles"];
    await renderToaster("/dashboard/styling");
    expect(noteCount()).toBe(0);
  });

  it("persists the dismissal if the route changes mid-exit", async () => {
    await renderToaster("/dashboard/styling");

    act(() => {
      dismissButtonIn("Teach mausVoice how you write").click();
    });
    expect(mocks.dismissTip).not.toHaveBeenCalled();

    // Navigating away unmounts the toaster's tip mid-exit; the choice must
    // still persist or the tip reappears on the next visit.
    act(() => root?.unmount());

    expect(mocks.dismissTip).toHaveBeenCalledTimes(1);
    expect(mocks.dismissTip).toHaveBeenCalledWith("writing-styles");
  });

  it("runs the in-page action without consuming the tip", async () => {
    const onAction = vi.fn();
    const unregister = setTipAction("generative-provider", onAction);
    try {
      await renderToaster("/dashboard/settings/ai-models");

      const addButton = Array.from(
        document.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent === "Add API key");
      expect(addButton).toBeTruthy();
      act(() => {
        addButton?.click();
      });

      expect(onAction).toHaveBeenCalledTimes(1);
      expect(mocks.dismissTip).not.toHaveBeenCalled();
      // The action completes the task; the tip stays on screen.
      expect(noteCount()).toBe(1);
    } finally {
      unregister();
    }
  });

  it("mounts a hidden live region before any tip ever shows", async () => {
    // A live region only announces content that changes after it exists;
    // it has to be present (even empty) on a route with no tip at all.
    await renderToaster("/dashboard/help");

    expect(liveRegion()).toBeTruthy();
    expect(liveRegion().textContent).toBe("");
  });

  it("announces a tip's title and body the moment it first appears", async () => {
    await renderToaster("/dashboard/styling");

    await vi.waitFor(() => {
      expect(liveRegion().textContent).toContain(
        "Teach mausVoice how you write",
      );
    });
  });

  it("announces the next tip after navigating to a different tip's route", async () => {
    const navigate = renderNavigable("/dashboard/styling");
    await vi.waitFor(() => {
      expect(liveRegion().textContent).toContain(
        "Teach mausVoice how you write",
      );
    });

    navigate("/dashboard/settings/ai-models");
    await vi.waitFor(() => {
      expect(liveRegion().textContent).toContain(
        "Add an AI provider for polishing",
      );
    });
  });

  it("does not keep re-announcing the same tip across unrelated re-renders", async () => {
    await renderToaster("/dashboard/styling");
    await vi.waitFor(() => {
      expect(liveRegion().textContent).toContain(
        "Teach mausVoice how you write",
      );
    });

    // A render that leaves the same tip visible (no dismissal, no route
    // change) must not touch the announcement; nothing new happened for a
    // screen reader to hear again.
    const before = liveRegion().textContent;
    await renderToaster("/dashboard/styling");
    expect(liveRegion().textContent).toBe(before);
  });

  it("announces the delayed No thanks reveal through the same live region", async () => {
    const prompt: import("../../utils/voice-typing-tip").VoiceTypingTipPromptState =
      {
        id: 9,
        variantIndex: 0,
        ctaKind: "try",
        shortcutCombo: ["AltLeft", "Space"],
        shownAtMs: Date.now(),
        noThanksRevealAtMs: Date.now() + 10_000,
        noThanksVisible: false,
        mirroredOnPill: false,
      };
    mocks.state.voiceTypingTipPrompt = prompt;
    await renderToaster("/dashboard/help");

    // The prompt itself is announced first, without the hidden action.
    expect(liveRegion().textContent).toContain("Tip:");
    expect(liveRegion().textContent).not.toContain("No thanks");

    // The reveal is its own announcement through the same region, and
    // unrelated re-renders do not replay it.
    mocks.state.voiceTypingTipPrompt = { ...prompt, noThanksVisible: true };
    await renderToaster("/dashboard/help");
    expect(liveRegion().textContent).toContain(
      'The "No thanks" option is now available.',
    );
    const afterReveal = liveRegion().textContent;
    await renderToaster("/dashboard/help");
    expect(liveRegion().textContent).toBe(afterReveal);
  });
});
