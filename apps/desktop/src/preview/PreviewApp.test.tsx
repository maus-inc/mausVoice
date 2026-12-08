// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const { createBrowserRouterMock, previewNavigateMock } = vi.hoisted(() => ({
  previewNavigateMock: vi.fn().mockResolvedValue(undefined),
  createBrowserRouterMock: vi.fn(),
}));
createBrowserRouterMock.mockReturnValue({ navigate: previewNavigateMock });

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  createBrowserRouter: createBrowserRouterMock,
}));

describe("preview router", () => {
  it("does not initialize the unused desktop router alongside the preview router", async () => {
    await import("./PreviewApp");
    expect(createBrowserRouterMock).toHaveBeenCalledTimes(1);
    const { navigateApp } = await import("../utils/app-navigation");
    await navigateApp("/dashboard/transcriptions");
    expect(previewNavigateMock).toHaveBeenCalledWith(
      "/dashboard/transcriptions",
    );
    expect(createBrowserRouterMock).toHaveBeenCalledTimes(1);

    const { getBrowserRouter } = await import("../router");
    getBrowserRouter();
    getBrowserRouter();
    expect(createBrowserRouterMock).toHaveBeenCalledTimes(2);
    // The import pulls the whole app graph through the transform pipeline, and
    // a full parallel run stretched that past 20s and timed out on a loaded
    // machine. The budget is for the import, not for the assertions.
  }, 60_000);
});
