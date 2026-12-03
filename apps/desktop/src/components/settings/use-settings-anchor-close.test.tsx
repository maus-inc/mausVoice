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
  const closedByHit = useSearchCloseAnchor(hash, searching, focus);
  return createElement(
    "button",
    { onClick: closedByHit, type: "button" },
    "open a hit",
  );
};

describe("search closing on an anchored Settings page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mount = async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const focus = vi.fn();
    const render = async (hash: string, searching: boolean) => {
      await act(async () => {
        root.render(createElement(Probe, { hash, searching, focus }));
      });
    };
    const hit = async () => {
      await act(async () => {
        container.querySelector("button")?.click();
      });
    };
    const unmount = () => {
      act(() => root.unmount());
      container.remove();
    };
    return { render, hit, unmount, focus };
  };

  it("brings the addressed row back when the results close by hand", async () => {
    const { render, hit, unmount, focus } = await mount();
    const hash = "#setting-hands_free_output_delay";
    try {
      await render(hash, false);
      await render(hash, true);
      await render(hash, false);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledWith("hands_free_output_delay");

      // A hit marks its own closing, so the row is not brought in again.
      await render(hash, true);
      await hit();
      await render(hash, false);
      expect(focus).toHaveBeenCalledTimes(1);

      // The next closing by hand brings the row back again.
      await render(hash, true);
      await render(hash, false);
      expect(focus).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
    }
  });

  it("leaves a page without a setting anchor, or a changed address, alone", async () => {
    const { render, unmount, focus } = await mount();
    try {
      await render("", true);
      await render("", false);
      await render("#overview", true);
      await render("#overview", false);
      // A hit that navigates while the results are open changes the address.
      await render("", true);
      await render("#setting-hands_free_output_delay", false);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });
});
