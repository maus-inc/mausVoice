// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
vi.mock("../../actions/updater.actions", () => ({
  dismissUpdateDialog: vi.fn(),
  installAvailableUpdate: vi.fn(),
}));
vi.mock("./ChangelogDialog", () => ({
  ChangelogDialog: ({ open }: { open: boolean }) =>
    open
      ? createElement("div", { "data-history": true }, "Release history")
      : null,
}));
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { UpdateDialog } from "./UpdateDialog";

ensureUiHarness();
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});
describe("update release-history entry point", () => {
  it("renders the canonical notes delivered by the updater manifest", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.updater = {
      ...state.updater,
      dialogOpen: true,
      status: "ready",
      releaseNotes: "### Fixed\n\n- Canonical updater notes.",
    };
    setAppState(state, true);
    await act(async () => root.render(createElement(UpdateDialog)));
    expect(document.body.textContent).toContain("Canonical updater notes.");
    expect(document.body.textContent).not.toContain("What's changed");
  });

  it.each([null, "", "Release notes"])(
    "opens history when notes are %s",
    async (releaseNotes) => {
      const state = structuredClone(INITIAL_APP_STATE);
      state.updater = {
        ...state.updater,
        dialogOpen: true,
        status: "ready",
        releaseNotes,
      };
      setAppState(state, true);
      await act(async () => root.render(createElement(UpdateDialog)));
      const history = Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent === "View past releases",
      );
      if (!history) {
        throw new Error('Expected a "View past releases" button to render');
      }
      await act(async () => history.click());
      expect(document.querySelector("[data-history]")).not.toBeNull();
    },
  );
});

it("exposes release notes as a named keyboard-scrollable region without hiding its actions", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.updater = {
    ...state.updater,
    dialogOpen: true,
    status: "ready",
    releaseNotes: "First synthetic note.\n\nFinal synthetic note.",
  };
  setAppState(state, true);
  await act(async () => root.render(createElement(UpdateDialog)));
  const dialog = document.querySelector('[role="dialog"]')!;
  const region = dialog.querySelector<HTMLElement>('[role="region"]');
  expect(region).not.toBeNull();
  expect(region?.tabIndex).toBe(0);
  const title = document.getElementById(
    region!.getAttribute("aria-labelledby")!,
  );
  expect(title?.textContent).toBe("Update available");
  expect(region?.textContent).toContain("Final synthetic note.");
  expect(region?.querySelector("button")?.textContent).toBe(
    "View past releases",
  );
  expect(
    Array.from(dialog.querySelectorAll("button")).map(
      (button) => button.textContent,
    ),
  ).toEqual(expect.arrayContaining(["View past releases", "Later", "Update"]));
});
