// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import type { Term } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import en from "../../i18n/locales/en.json";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  error: vi.fn(),
  storage: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getTermRepo: () => ({ listTerms: mocks.list, createTerm: mocks.create }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../actions/local-storage.actions", () => ({
  setLocalStorageValue: mocks.storage,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
import { loadDictionary } from "../../actions/dictionary.actions";
import DictionaryPage from "./DictionaryPage";
ensureUiHarness();

it("keeps a created term visible if the later checklist callback throws", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.storage.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.create.mockImplementation(async (term: Term) => {
    written.push(term);
    return term;
  });
  const callbackError = new Error("synthetic checklist failure");
  mocks.storage.mockImplementationOnce(() => {
    throw callbackError;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <DictionaryPage />
        </IntlProvider>,
      ),
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("button[data-dictionary-add]")!
        .click(),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const field = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(field, "synthetic term");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add",
    )!;
    await act(async () => add.click());
    expect(written).toHaveLength(1);
    expect(mocks.error).toHaveBeenCalledWith(callbackError);
    const id = written[0].id;
    expect(getAppState().dictionary.termIds).toContain(id);
    expect(getAppState().termById[id].sourceValue).toBe("synthetic term");
    await act(async () => loadDictionary());
    expect(getAppState().dictionary.termIds).toContain(id);
    expect(getAppState().termById[id].sourceValue).toBe("synthetic term");
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
