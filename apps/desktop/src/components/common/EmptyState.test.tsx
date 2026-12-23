// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { EmptyState } from "./EmptyState";
import { EmptyStateArt } from "./empty-state-art";

ensureUiHarness();

const mount = (element: React.ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

describe("EmptyState", () => {
  it("names the surface with a heading and explains why it is empty", () => {
    const { host, unmount } = mount(
      <EmptyState title="No terms yet" description="Add one to begin." />,
    );
    try {
      expect(host.querySelector("h2")?.textContent).toBe("No terms yet");
      expect(host.textContent).toContain("Add one to begin.");
    } finally {
      unmount();
    }
  });

  it("renders no action when the surface offers none", () => {
    const { host, unmount } = mount(<EmptyState title="Nothing here" />);
    try {
      expect(host.querySelector("button")).toBeNull();
    } finally {
      unmount();
    }
  });

  it("leads with the figure that previews the surface, above the title", () => {
    const { host, unmount } = mount(
      <EmptyState
        art={<EmptyStateArt variant="dictionary" />}
        title="No terms yet"
      />,
    );
    try {
      const frame = host.querySelector("[data-state-message]");
      const children = [...(frame?.children ?? [])];
      expect(children[0]?.getAttribute("data-empty-art")).toBe("dictionary");
      expect(children[1]?.tagName).toBe("H2");
    } finally {
      unmount();
    }
  });

  it("runs the action that fills the surface", () => {
    const onClick = vi.fn();
    const { host, unmount } = mount(
      <EmptyState
        title="No dictionary terms yet"
        action={{ label: "Add a term", onClick }}
      />,
    );
    try {
      const button = host.querySelector("button");
      expect(button?.textContent).toBe("Add a term");
      act(() => button?.click());
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });
});
