// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import AppsPage from "./AppsPage";

describe("AppsPage empty state", () => {
  it("names what the page will hold instead of the generic filler", () => {
    const html = renderToStaticMarkup(<AppsPage />);

    expect(html).toContain("No integrations yet");
    expect(html).toContain("MCP servers and integrations appear here");
    expect(html).not.toContain("It&#x27;s quiet in here");
    expect(html).not.toContain("There are no items to display.");
  });
});
