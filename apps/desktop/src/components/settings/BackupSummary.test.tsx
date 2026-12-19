// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { BackupSummary } from "./BackupSummary";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

const counts = {
  transcriptions: 4,
  recordings: 3,
  missingRecordings: 2,
  dictionaryTerms: 1,
  tones: 0,
  apiKeys: 0,
  conversations: 2,
  chatMessages: 5,
  pairedDevices: 0,
  appTargets: 1,
  hotkeys: 2,
  dailyActivityDays: 6,
};

const included = {
  database: true,
  frontend: true,
  recordings: true,
  assets: true,
  models: false,
  credentials: true,
};

const renderSummary = () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(BackupSummary, { counts, included }),
      ),
    ),
  );
};

describe("BackupSummary", () => {
  it("shows missing recordings in a polite warning status", () => {
    renderSummary();

    const status = container?.querySelector<HTMLElement>('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain(
      "2 recordings were already missing when this backup was made.",
    );
  });

  it("draws warnings as a dashed outline without a filled surface", () => {
    renderSummary();

    const status = container?.querySelector<HTMLElement>('[role="status"]');
    const style = window.getComputedStyle(status!);
    expect(style.borderStyle).toBe("dashed");
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("groups the counts under history, library and setup", () => {
    renderSummary();

    const headings = [...(container?.querySelectorAll("section h4") ?? [])].map(
      (heading) => heading.textContent,
    );
    expect(headings).toEqual(["History", "Library", "Setup"]);
    expect(container?.textContent).toContain("Transcriptions");
    expect(container?.textContent).toContain("Dictionary terms");
    expect(container?.textContent).toContain("Stored API keys");
  });
});
