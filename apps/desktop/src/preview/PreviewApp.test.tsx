// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const {
  createAppRouterMock,
  getBrowserRouterMock,
  previewNavigateMock,
  registerAppNavigationMock,
} = vi.hoisted(() => ({
  previewNavigateMock: vi.fn().mockResolvedValue(undefined),
  createAppRouterMock: vi.fn(),
  getBrowserRouterMock: vi.fn(),
  registerAppNavigationMock: vi.fn(),
}));
createAppRouterMock.mockReturnValue({ navigate: previewNavigateMock });

vi.mock("../router", () => ({
  createAppRouter: createAppRouterMock,
  getBrowserRouter: getBrowserRouterMock,
}));
vi.mock("../utils/app-navigation", () => ({
  registerAppNavigation: registerAppNavigationMock,
}));
vi.mock("./PreviewRoot", () => ({ PreviewRoot: () => null }));

describe("preview router", () => {
  // Importing the entry used to pull the whole desktop route tree, which costs
  // several seconds to evaluate and lost its deadline whenever the rest of the
  // suite loaded the machine. The invariant does not need those pages, so the
  // router module is stubbed and the structural half below reads the real
  // sources.
  it("builds one router from the preview root and never asks for the desktop one", async () => {
    await import("./PreviewApp");

    expect(createAppRouterMock).toHaveBeenCalledTimes(1);
    expect(getBrowserRouterMock).not.toHaveBeenCalled();

    const navigate = registerAppNavigationMock.mock.calls[0]?.[0];
    if (typeof navigate !== "function") {
      throw new Error(
        "the preview root did not register a navigation function",
      );
    }
    navigate("/dashboard/transcriptions");
    expect(previewNavigateMock).toHaveBeenCalledWith(
      "/dashboard/transcriptions",
    );
  });

  it("keeps the desktop router lazy and memoized", () => {
    const routerSource = readFileSync(
      new URL("../router.tsx", import.meta.url),
      "utf8",
    );
    // The route tree pulls every page, so this half reads the source instead of
    // importing it. Counting the creation sites catches a second one that the
    // substring check alone would miss.
    expect(routerSource.match(/createAppRouter\(\)/g) ?? []).toHaveLength(1);
    expect(routerSource).toContain("desktopRouter ??= createAppRouter()");

    const appSource = readFileSync(
      new URL("./PreviewApp.tsx", import.meta.url),
      "utf8",
    );
    expect(appSource).not.toContain("getBrowserRouter");
  });
});
