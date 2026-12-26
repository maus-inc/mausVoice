// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { BackupNotice, BackupNoticeList, BackupStepRail } from "./BackupFlow";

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

const render = (node: ReturnType<typeof createElement>) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(IntlProvider, { locale: "en", messages: en }, node),
    ),
  );
};

describe("BackupNotice", () => {
  it("announces informational, success and warning tones politely", () => {
    for (const tone of ["info", "success", "warning"] as const) {
      render(
        createElement(BackupNotice, {
          tone,
          title: `${tone} title`,
          children: "Body",
        }),
      );
      const status = container?.querySelector('[role="status"]');
      expect(status?.textContent).toContain(`${tone} title`);
      expect(status?.textContent).toContain("Body");
      act(() => root!.unmount());
      container?.remove();
      root = null;
      container = null;
    }
  });

  it("announces the error tone as an alert", () => {
    render(
      createElement(BackupNotice, {
        tone: "error",
        title: "Error",
        children: "Body",
      }),
    );
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain(
      "Error",
    );
    expect(container?.querySelector('[role="status"]')).toBeNull();
  });
});

describe("BackupNoticeList", () => {
  it("renders every item as a list entry", () => {
    render(
      createElement(BackupNoticeList, {
        items: ["First warning", "Second warning"],
      }),
    );
    expect(
      [...(container?.querySelectorAll("li") ?? [])].map(
        (item) => item.textContent,
      ),
    ).toEqual(["First warning", "Second warning"]);
  });
});

describe("BackupStepRail", () => {
  it("marks the active step and checks completed steps", () => {
    render(
      createElement(BackupStepRail, { steps: ["First", "Second"], active: 1 }),
    );
    expect(container?.querySelector("ol")?.getAttribute("aria-label")).toBe(
      "Backup steps",
    );
    const current = container?.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Second");
    expect(container?.textContent).toContain("First");
    expect(container?.querySelector("svg")).not.toBeNull();
  });
});
