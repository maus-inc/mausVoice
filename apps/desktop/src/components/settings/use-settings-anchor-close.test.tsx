// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { useSearchCloseAnchor } from "./use-settings-anchor";

ensureUiHarness();

const Probe = ({
  hash,
  searching,
  focus,
}: {
  hash: string;
  searching: boolean;
  focus: (key: string) => void;
}) => {
  const markClosedWithoutRestore = useSearchCloseAnchor(hash, searching, focus);
  return createElement(
    "div",
    null,
    createElement(
      "button",
      { onClick: markClosedWithoutRestore, type: "button" },
      "open a hit",
    ),
    createElement(
      "button",
      { onClick: markClosedWithoutRestore, type: "button", "data-clear": "" },
      "clear search",
    ),
  );
};

describe("search closing on an anchored Settings page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mount = () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const focus = vi.fn();
    const render = (hash: string, searching: boolean) => {
      act(() => {
        root.render(createElement(Probe, { hash, searching, focus }));
      });
    };
    const hit = () => {
      act(() => {
        container.querySelector("button")?.click();
      });
    };
    const clear = () => {
      act(() => {
        container.querySelector<HTMLButtonElement>("[data-clear]")?.click();
      });
    };
    const unmount = () => {
      act(() => root.unmount());
      container.remove();
    };
    return { render, hit, clear, unmount, focus };
  };

  it("brings the addressed row back when the results close by hand", () => {
    const { render, hit, unmount, focus } = mount();
    const hash = "#setting-hands_free_output_delay";
    try {
      render(hash, false);
      render(hash, true);
      render(hash, false);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledWith("hands_free_output_delay");

      // A hit marks its own closing, so the row is not brought in again.
      render(hash, true);
      hit();
      render(hash, false);
      expect(focus).toHaveBeenCalledTimes(1);

      // The next closing by hand brings the row back again.
      render(hash, true);
      render(hash, false);
      expect(focus).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
    }
  });

  it("does not scroll back to the addressed row when the results are cleared", () => {
    const { render, clear, unmount, focus } = mount();
    const hash = "#setting-hands_free_output_delay";
    try {
      render(hash, false);
      render(hash, true);
      // The clear control hands focus to the search field, so it must not also
      // restore the anchor row and scroll the pane away from that field.
      clear();
      render(hash, false);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });

  it("leaves a page without a setting anchor, or a changed address, alone", () => {
    const { render, unmount, focus } = mount();
    try {
      render("", true);
      render("", false);
      render("#overview", true);
      render("#overview", false);
      // A hit that navigates while the results are open changes the address.
      render("", true);
      render("#setting-hands_free_output_delay", false);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });
});
