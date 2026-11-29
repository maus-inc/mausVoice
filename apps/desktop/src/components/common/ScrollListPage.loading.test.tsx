// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { ScrollListPage } from "./ScrollListPage";
ensureUiHarness();

const render = (ui: React.ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(ui));
  return {
    host,
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

const page = (props: { items: string[]; loading?: boolean }) => (
  <ScrollListPage
    title="History"
    items={props.items}
    loading={props.loading}
    loadingState={<div>LOADING_PLACEHOLDER</div>}
    emptyState={<div>EMPTY_PLACEHOLDER</div>}
    renderItem={(item) => <div>ROW_{item}</div>}
  />
);

describe("ScrollListPage loading branch", () => {
  it("shows the loading placeholder, not the empty state, while loading with no rows", () => {
    const { host, cleanup } = render(page({ items: [], loading: true }));
    try {
      expect(host.textContent).toContain("LOADING_PLACEHOLDER");
      expect(host.textContent).not.toContain("EMPTY_PLACEHOLDER");
    } finally {
      cleanup();
    }
  });

  it("shows the empty state once a load settles with no rows", () => {
    const { host, cleanup } = render(page({ items: [], loading: false }));
    try {
      expect(host.textContent).toContain("EMPTY_PLACEHOLDER");
      expect(host.textContent).not.toContain("LOADING_PLACEHOLDER");
    } finally {
      cleanup();
    }
  });

  it("keeps settled rows during a background refresh instead of re-skeletoning", () => {
    const { host, cleanup } = render(page({ items: ["a"], loading: true }));
    try {
      expect(host.textContent).toContain("ROW_a");
      expect(host.textContent).not.toContain("LOADING_PLACEHOLDER");
      expect(host.textContent).not.toContain("EMPTY_PLACEHOLDER");
    } finally {
      cleanup();
    }
  });
});
