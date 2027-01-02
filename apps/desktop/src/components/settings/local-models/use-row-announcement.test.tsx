// @vitest-environment jsdom
import { IntlProvider, useIntl } from "react-intl";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import type { LocalModelPresentation } from "../../../utils/local-model-presentation";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { useRowAnnouncement } from "./use-row-announcement";

ensureUiHarness();

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const Probe = ({ presentation }: { presentation: LocalModelPresentation }) =>
  createElement(
    "span",
    null,
    useRowAnnouncement(presentation, "NVIDIA Parakeet", useIntl()),
  );

describe("useRowAnnouncement", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = async (presentation: LocalModelPresentation) => {
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: {} },
          createElement(Probe, { presentation }),
        ),
      );
    });
    return container.textContent;
  };

  it("says a delete finished once the model is gone", async () => {
    expect(await show({ kind: "deleting" })).toBe(
      "NVIDIA Parakeet, Deleting...",
    );
    expect(await show({ kind: "not-installed" })).toBe(
      "NVIDIA Parakeet, Deleted",
    );
  });

  it("keeps the delete word until a failed status read is retried", async () => {
    expect(await show({ kind: "deleting" })).toBe(
      "NVIDIA Parakeet, Deleting...",
    );
    expect(await show({ kind: "unknown" })).toBe("NVIDIA Parakeet, Checking");
    expect(await show({ kind: "not-installed" })).toBe(
      "NVIDIA Parakeet, Deleted",
    );
  });

  it("stays silent when a transfer leaves the row without a delete", async () => {
    expect(
      await show({
        kind: "downloading",
        progress: { downloadedBytes: 1, totalBytes: 2, percent: 0.5 },
      }),
    ).toContain("Downloading...");
    expect(await show({ kind: "not-installed" })).toBe("");
  });

  it("announces the state a failed read was retried into", async () => {
    expect(
      await show({
        kind: "downloading",
        progress: { downloadedBytes: 1, totalBytes: 2, percent: 0.5 },
      }),
    ).toContain("Downloading...");
    expect(await show({ kind: "unknown" })).toBe("NVIDIA Parakeet, Checking");
    // The transfer's history survives the failed read, so the state the retry
    // returned is the end of the work and gets a word of its own.
    expect(await show({ kind: "ready", active: false })).toBe(
      "NVIDIA Parakeet, Downloaded",
    );
  });
});
