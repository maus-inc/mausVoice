// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ScrollListPage } from "./ScrollListPage";

describe("ScrollListPage loading vs empty state", () => {
  it("renders loadingState instead of emptyState while loading with zero items", () => {
    const html = renderToStaticMarkup(
      <ScrollListPage
        title="History"
        items={[]}
        loading
        loadingState={<div data-testid="skeleton">Loading rows</div>}
        emptyState={<div data-testid="empty">No transcriptions yet.</div>}
        renderItem={(id: string) => <div>{id}</div>}
      />,
    );

    expect(html).toContain('data-testid="skeleton"');
    expect(html).not.toContain('data-testid="empty"');
    expect(html).not.toContain("No transcriptions yet.");
  });

  it("renders emptyState once loading has settled with zero items", () => {
    const html = renderToStaticMarkup(
      <ScrollListPage
        title="History"
        items={[]}
        loading={false}
        loadingState={<div data-testid="skeleton">Loading rows</div>}
        emptyState={<div data-testid="empty">No transcriptions yet.</div>}
        renderItem={(id: string) => <div>{id}</div>}
      />,
    );

    expect(html).toContain('data-testid="empty"');
    expect(html).not.toContain('data-testid="skeleton"');
  });

  it("keeps settled items visible even if loading is true during a refresh", () => {
    // Never re-skeleton over data the user already has (#406 §4, NN/g).
    const html = renderToStaticMarkup(
      <ScrollListPage
        title="History"
        items={["row-1"]}
        loading
        loadingState={<div data-testid="skeleton">Loading rows</div>}
        emptyState={<div data-testid="empty">No transcriptions yet.</div>}
        renderItem={(id) => <div data-testid={id}>{id}</div>}
      />,
    );

    expect(html).toContain('data-testid="row-1"');
    expect(html).not.toContain('data-testid="skeleton"');
    expect(html).not.toContain('data-testid="empty"');
  });
});
