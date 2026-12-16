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
    expect(mocks.error).not.toHaveBeenCalled();
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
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

it("preserves the draft and stops after an ambiguous partial write", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.storage.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.create.mockImplementation(async (term: Term) => {
    written.push(term);
    if (term.sourceValue === "second")
      throw new Error("response lost after commit");
    return term;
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
      )!.set!.call(field, "first\nsecond\nthird");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    expect(written.map((t) => t.sourceValue)).toEqual(["first", "second"]);
    expect(field.value).toBe("first\nsecond\nthird");
    expect(field.readOnly).toBe(true);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    act(() => add.click());
    expect(mocks.create).toHaveBeenCalledTimes(2);
    await act(async () => loadDictionary());
    expect(
      getAppState()
        .dictionary.termIds.map((id) => getAppState().termById[id].sourceValue)
        .sort(),
    ).toEqual(["first", "second"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("stops the batch when a local-data clear begins between term writes", async () => {
  const { beginLocalDataClear, LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } =
    await import("../../utils/local-data-write-gate");
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let finishSecond!: () => void;
  mocks.list.mockImplementation(async () => [...written]);
  mocks.create.mockImplementation(async (term: Term) => {
    if (term.sourceValue === "second")
      await new Promise<void>((resolve) => {
        finishSecond = resolve;
      });
    written.push(term);
    return term;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let releaseClear: (() => void) | undefined;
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
      )!.set!.call(field, "first\nsecond\nthird");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => {
      add.click();
      await vi.waitFor(() => expect(finishSecond).toBeDefined());
    });
    const clearing = beginLocalDataClear();
    await act(async () => {
      finishSecond();
      await clearing.then((release) => {
        releaseClear = release;
      });
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(dialog.querySelector('[role="alert"]')).not.toBeNull(),
      );
    });
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
    ]);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(field.value).toBe("first\nsecond\nthird");
  } finally {
    localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseClear?.();
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("lets a pending save be closed with a warning and does not start later terms", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let finish!: () => void;
  mocks.list.mockResolvedValue([]);
  mocks.create.mockImplementation(async (term: Term) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    written.push(term);
    return term;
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
      )!.set!.call(field, "first\nsecond");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => {
      add.click();
      await vi.waitFor(() => expect(finish).toBeDefined());
    });
    await act(async () =>
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")!
        .click(),
    );
    const confirmation = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((el) => el.textContent?.includes("Saving may finish"))!;
    expect(confirmation).toBeDefined();
    await act(async () =>
      [...confirmation.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Discard")!
        .click(),
    );
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(written.map((term) => term.sourceValue)).toEqual(["first"]);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("does not start the next batch item after the page unmounts", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  let finish!: () => void;
  const written: Term[] = [];
  mocks.list.mockResolvedValue([]);
  mocks.create.mockImplementation(async (term: Term) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    written.push(term);
    return term;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let mounted = true;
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
      )!.set!.call(field, "first\nsecond");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => {
      add.click();
      await vi.waitFor(() => expect(finish).toBeDefined());
    });
    act(() => {
      root.unmount();
      mounted = false;
    });
    await act(async () => {
      finish();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(written.map((term) => term.sourceValue)).toEqual(["first"]);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  } finally {
    if (mounted) act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("keeps duplicate input lines distinct when a later write is uncertain", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  mocks.list.mockResolvedValue([]);
  const attempted: Term[] = [];
  mocks.create.mockImplementation(async (term: Term) => {
    attempted.push(term);
    if (attempted.length === 2) throw new Error("unknown outcome");
    return term;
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
      )!.set!.call(field, "same\nsame\nsame");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    expect(attempted.map((term) => term.sourceValue)).toEqual(["same", "same"]);
    expect(attempted[0].id).not.toBe(attempted[1].id);
    expect(field.value).toBe("same\nsame\nsame");
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
