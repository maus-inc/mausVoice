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
  createBatch: vi.fn(),
  list: vi.fn(),
  error: vi.fn(),
  storage: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getTermRepo: () => ({
    listTerms: mocks.list,
    createTerm: mocks.create,
    createTermsAtomically: mocks.createBatch,
  }),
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

it("confirms a committed batch even if the optional checklist update throws", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.storage.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    written.push(...terms);
    return terms;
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
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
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

it("preserves the draft when a committed batch loses its response", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.storage.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    written.push(...terms);
    throw new Error("response lost after commit");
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
    expect(written.map((t) => t.sourceValue)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(field.value).toBe("first\nsecond\nthird");
    expect(field.readOnly).toBe(true);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    act(() => add.click());
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(
        getAppState()
          .dictionary.termIds.map(
            (id) => getAppState().termById[id].sourceValue,
          )
          .sort(),
      ).toEqual(["first", "second", "third"]),
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("holds the clear gate until the in-flight batch finishes", async () => {
  const { beginLocalDataClear, LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } =
    await import("../../utils/local-data-write-gate");
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let finishSecond!: () => void;
  mocks.list.mockImplementation(async () => [...written]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    await new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    written.push(...terms);
    return terms;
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
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
    });
    await Promise.resolve();
    expect(releaseClear).toBeUndefined();
    await act(async () => {
      finishSecond();
      await clearing;
    });
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    releaseClear?.();
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("warns that a pending atomic batch can finish after closing", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let finish!: () => void;
  mocks.list.mockResolvedValue([]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    written.push(...terms);
    return terms;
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
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
    ]);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("allows an in-flight atomic batch to finish after page unmount", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  let finish!: () => void;
  const written: Term[] = [];
  mocks.list.mockResolvedValue([]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    written.push(...terms);
    return terms;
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
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
    ]);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    if (mounted) act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("keeps duplicate input lines distinct when the batch outcome is uncertain", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  mocks.list.mockResolvedValue([]);
  const attempted: Term[] = [];
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    attempted.push(...terms);
    throw new Error("unknown outcome");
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
    expect(attempted.map((term) => term.sourceValue)).toEqual([
      "same",
      "same",
      "same",
    ]);
    expect(new Set(attempted.map((term) => term.id)).size).toBe(3);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(field.value).toBe("same\nsame\nsame");
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("publishes all saved rows together and prevents a concurrent reload from overwriting them", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let finish!: () => void;
  mocks.list.mockImplementation(async () => [...written]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    written.push(...terms);
    return terms;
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
    await act(async () => {
      add.click();
      await vi.waitFor(() => expect(finish).toBeDefined());
    });
    expect(getAppState().dictionary.termIds).toEqual([]);
    const initialListCalls = mocks.list.mock.calls.length;
    const loading = loadDictionary();
    await Promise.resolve();
    expect(mocks.list).toHaveBeenCalledTimes(initialListCalls);
    await act(async () => {
      finish();
      await loading;
    });
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(written.map((term) => term.sourceValue)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(
      getAppState()
        .dictionary.termIds.map((id) => getAppState().termById[id].sourceValue)
        .sort(),
    ).toEqual(["first", "second", "third"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("keeps an unsuccessful batch out of state while preserving its draft", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  mocks.list.mockResolvedValue([]);
  mocks.createBatch.mockRejectedValue(
    new Error("injected transaction failure"),
  );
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
      )!.set!.call(field, "one\ntwo");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    expect(field.value).toBe("one\ntwo");
    expect(field.readOnly).toBe(true);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    expect(getAppState().dictionary.termIds).toEqual([]);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.storage).not.toHaveBeenCalled();
    await act(async () => loadDictionary());
    expect(getAppState().dictionary.termIds).toEqual([]);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("confirms a replacement even if the optional checklist update throws", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.error.mockReset();
  mocks.storage.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.create.mockImplementation(async (term: Term) => {
    written.push(term);
    return term;
  });
  mocks.storage.mockImplementationOnce(() => {
    throw new Error("checklist failure");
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
    const mode = dialog.querySelector<HTMLInputElement>(
      'input[role="switch"]',
    )!;
    await act(async () => mode.click());
    const fields = [
      ...dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type="checkbox"]), textarea:not([aria-hidden])',
      ),
    ];
    expect(fields).toHaveLength(2);
    act(() => {
      for (const [field, value] of [
        [fields[0], "spoken"],
        [fields[1], "written"],
      ] as const) {
        const proto =
          field instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add",
    )!;
    await act(async () => add.click());
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      sourceValue: "spoken",
      destinationValue: "written",
      isReplacement: true,
    });
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(getAppState().dictionary.termIds).toContain(written[0].id);
    await act(async () => loadDictionary());
    expect(getAppState().dictionary.termIds).toContain(written[0].id);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("does not delay the uncertainty warning or retry if the background refresh hangs", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  mocks.list.mockResolvedValueOnce([]);
  let finishRead!: (terms: Term[]) => void;
  mocks.list.mockImplementation(
    () =>
      new Promise<Term[]>((resolve) => {
        finishRead = resolve;
      }),
  );
  mocks.createBatch.mockRejectedValue(new Error("unconfirmed"));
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
      )!.set!.call(field, "one\ntwo");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    expect(field.value).toBe("one\ntwo");
    expect(field.readOnly).toBe(true);
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
    expect(finishRead).toBeDefined();
    await act(async () => {
      finishRead([]);
      await Promise.resolve();
    });
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("refreshes the list after a committed replacement loses its response", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.create.mockImplementation(async (term: Term) => {
    written.push(term);
    throw new Error("response lost");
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
    await act(async () =>
      dialog.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
    );
    const fields = [
      ...dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type="checkbox"]), textarea:not([aria-hidden])',
      ),
    ];
    act(() => {
      for (const [field, value] of [
        [fields[0], "spoken"],
        [fields[1], "written"],
      ] as const) {
        const proto =
          field instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add",
    )!;
    await act(async () => add.click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    expect(fields.map((field) => field.value)).toEqual(["spoken", "written"]);
    expect(getAppState().dictionary.termIds).toContain(written[0].id);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});

it("does not treat an empty refresh as proof when an unconfirmed batch commits later", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  mocks.create.mockReset();
  mocks.createBatch.mockReset();
  mocks.list.mockReset();
  mocks.storage.mockReset();
  mocks.error.mockReset();
  const written: Term[] = [];
  let pending: Term[] = [];
  mocks.list.mockImplementation(async () => [...written]);
  mocks.createBatch.mockImplementation(async (terms: Term[]) => {
    pending = terms;
    throw new Error("transport rejected before outcome");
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
    await act(async () => add.click());
    expect(mocks.list.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(getAppState().dictionary.termIds).toEqual([]);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    expect(field.readOnly).toBe(true);
    written.push(...pending);
    await act(async () => loadDictionary());
    expect(getAppState().dictionary.termIds).toHaveLength(2);
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    expect(mocks.createBatch).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
