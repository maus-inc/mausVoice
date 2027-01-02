// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
import { AddTermDialog } from "./AddTermDialog";
ensureUiHarness();

/**
 * The accessible name of a field, resolved the way a screen reader does it:
 * an explicit `aria-label`, else the `<label>` bound to the control.
 *
 * AddTermDialog used to carry its field names only in placeholders, so the
 * name was read from there and vanished from the document as soon as the
 * person typed. These helpers assert the name comes from a visible label and
 * that the placeholder is not standing in for one.
 */
const accessibleName = (field: HTMLInputElement | HTMLTextAreaElement) =>
  field.getAttribute("aria-label") ??
  [...document.querySelectorAll("label")]
    .filter((label) => label.htmlFor && label.htmlFor === field.id)
    .map((label) => label.textContent?.trim())
    .join(" ");

const setFieldValue = (
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) => {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("preserves switch presentation, term modes, callbacks and reset behavior", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  const onAddGlossaryTerms = vi.fn();
  const onAddReplacement = vi.fn();
  const renderDialog = (open: boolean) =>
    root.render(
      <AddTermDialog
        open={open}
        onClose={onClose}
        onAddGlossaryTerms={onAddGlossaryTerms}
        onAddReplacement={onAddReplacement}
      />,
    );
  try {
    await act(async () => renderDialog(true));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const titleId = dialog.getAttribute("aria-labelledby")!;
    expect(document.getElementById(titleId)?.textContent).toBe("Add term");
    expect(document.querySelectorAll(`[id="${titleId}"]`)).toHaveLength(1);
    const toggle = dialog.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(toggle.type).toBe("checkbox");
    expect(toggle.checked).toBe(false);
    act(() => toggle.focus());
    expect(document.activeElement).toBe(toggle);
    expect(
      toggle
        .closest(".MuiSwitch-root")
        ?.classList.contains("MuiSwitch-sizeMedium"),
    ).toBe(true);
    expect(
      document.getElementById(toggle.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Replacement");
    const glossaryFieldInAddMode = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    expect(accessibleName(glossaryFieldInAddMode)).toBe("Term or terms");
    // The placeholder is an example, never the name.
    expect(glossaryFieldInAddMode.getAttribute("placeholder")).not.toBe(
      accessibleName(glossaryFieldInAddMode),
    );

    act(() => toggle.click());
    expect(toggle.checked).toBe(true);
    const replacementFields = [
      ...dialog.querySelectorAll<HTMLInputElement>(
        'input:not([role="switch"])',
      ),
    ];
    expect(replacementFields.map(accessibleName)).toEqual([
      "Original term",
      "Replacement term",
    ]);
    setFieldValue(replacementFields[0], " before ");
    setFieldValue(replacementFields[1], " after ");
    await act(async () => {
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim().startsWith("Add"))!
        .click();
    });
    expect(onAddReplacement).toHaveBeenCalledWith(
      "before",
      "after",
      expect.any(AbortSignal),
    );
    expect(onAddGlossaryTerms).not.toHaveBeenCalled();

    await act(async () => renderDialog(false));
    await act(async () => renderDialog(true));
    const reopenedDialog =
      document.querySelector<HTMLElement>('[role="dialog"]')!;
    const reopenedToggle =
      reopenedDialog.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(reopenedToggle.checked).toBe(false);
    const glossaryField = reopenedDialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    expect(accessibleName(glossaryField)).toBe("Term or terms");
    setFieldValue(glossaryField, "alpha\n\nbeta");
    await act(async () => {
      [...reopenedDialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim().startsWith("Add"))!
        .click();
    });
    expect(onAddGlossaryTerms).toHaveBeenCalledWith(
      ["alpha", "beta"],
      expect.any(AbortSignal),
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps focus on the mode switch as fields change, then restores initial focus on reopening", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const renderDialog = (open: boolean) =>
    root.render(
      <AddTermDialog
        open={open}
        onClose={() => {}}
        onAddGlossaryTerms={() => {}}
        onAddReplacement={() => {}}
      />,
    );
  try {
    await act(async () => renderDialog(true));
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    let glossary = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    expect(document.activeElement).toBe(glossary);
    const toggle = dialog.querySelector<HTMLInputElement>('[role="switch"]')!;
    act(() => {
      toggle.focus();
      toggle.click();
    });
    expect(document.activeElement).toBe(toggle);
    const original = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="What you say"]',
    )!;
    setFieldValue(original, "draft");
    act(() => {
      toggle.focus();
      toggle.click();
    });
    expect(document.activeElement).toBe(toggle);
    act(() => toggle.click());
    expect(document.activeElement).toBe(toggle);
    expect(
      dialog.querySelector<HTMLInputElement>(
        'input[placeholder="What you say"]',
      )?.value,
    ).toBe("draft");
    await act(async () => renderDialog(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await act(async () => renderDialog(true));
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    glossary = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    expect(document.activeElement).toBe(glossary);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("moves focus from the dialog paper to the term field after entry without stealing an explicit choice", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const renderDialog = (open: boolean) =>
    root.render(
      <AddTermDialog
        open={open}
        onClose={() => {}}
        onAddGlossaryTerms={() => {}}
        onAddReplacement={() => {}}
      />,
    );
  try {
    await act(async () => renderDialog(true));
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => dialog.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.activeElement).toBe(
      dialog.querySelector("textarea:not([aria-hidden])"),
    );

    await act(async () => renderDialog(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    await act(async () => renderDialog(true));
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const toggle = dialog.querySelector<HTMLInputElement>('[role="switch"]')!;
    act(() => toggle.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.activeElement).toBe(toggle);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("returns focus to the draft field after cancelling the nested discard dialog", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <AddTermDialog
          open
          onClose={() => {}}
          onAddGlossaryTerms={() => {}}
          onAddReplacement={() => {}}
        />,
      );
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const glossary = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(glossary, "draft");
    act(() => glossary.focus());
    act(() =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );

    const confirmation = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((element) => element.textContent?.includes("Discard changes?"))!;
    const cancel = [...confirmation.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Cancel",
    )!;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.activeElement).toBe(cancel);

    await act(async () => {
      cancel.click();
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.activeElement).toBe(glossary);
    expect(glossary.value).toBe("draft");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("asks before discarding drafts from either mode and keeps them when cancelled", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  try {
    await act(async () => {
      root.render(
        <AddTermDialog
          open
          onClose={onClose}
          onAddGlossaryTerms={() => {}}
          onAddReplacement={() => {}}
        />,
      );
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const glossary = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(glossary, "a draft");
    const toggle = dialog.querySelector<HTMLInputElement>('[role="switch"]')!;
    act(() => toggle.click());
    setFieldValue(
      dialog.querySelector<HTMLInputElement>(
        'input[placeholder="What you say"]',
      )!,
      "original draft",
    );
    act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Discard changes?");
    const confirm = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((element) => element.textContent?.includes("Discard changes?"))!;
    act(() => {
      [...confirm.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")!
        .click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(
      dialog.querySelector<HTMLInputElement>(
        'input[placeholder="What you say"]',
      )?.value,
    ).toBe("original draft");
    act(() => toggle.click());
    expect(
      dialog.querySelector<HTMLTextAreaElement>("textarea:not([aria-hidden])")
        ?.value,
    ).toBe("a draft");
    act(() => {
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")!
        .click();
    });
    expect(document.body.textContent).toContain("Discard changes?");
    const reopened = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((element) => element.textContent?.includes("Discard changes?"))!;
    act(() => {
      [...reopened.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Discard")!
        .click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(["Cancel", "close", "backdrop"])(
  "asks before discarding a draft on %s",
  async (method) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onClose = vi.fn();
    try {
      await act(async () => {
        root.render(
          <AddTermDialog
            open
            onClose={onClose}
            onAddGlossaryTerms={() => {}}
            onAddReplacement={() => {}}
          />,
        );
      });
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      setFieldValue(
        dialog.querySelector<HTMLTextAreaElement>(
          "textarea:not([aria-hidden])",
        )!,
        "draft",
      );
      if (method === "backdrop") {
        const backdrop = dialog
          .closest(".MuiDialog-root")!
          .querySelector<HTMLElement>(".MuiBackdrop-root")!;
        act(() => {
          backdrop.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true }),
          );
          backdrop.click();
        });
      } else {
        const button =
          method === "Cancel"
            ? [...dialog.querySelectorAll("button")].find(
                (item) => item.textContent?.trim() === "Cancel",
              )!
            : dialog.querySelector<HTMLButtonElement>(
                'button[aria-label="Close"]',
              )!;
        act(() => button.click());
      }
      expect(onClose).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Discard changes?");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);

it("keeps the draft and prevents duplicate submission when saving is uncertain", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  let fail!: (error: Error) => void;
  const onAddGlossaryTerms = vi.fn(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  try {
    await act(async () =>
      root.render(
        <AddTermDialog
          open
          onClose={onClose}
          onAddGlossaryTerms={onAddGlossaryTerms}
          onAddReplacement={() => {}}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const field = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(field, "first\nsecond");
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => {
      add.click();
      add.click();
    });
    expect(onAddGlossaryTerms).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => fail(new Error("synthetic response failure")));
    expect(onClose).not.toHaveBeenCalled();
    expect(field.value).toBe("first\nsecond");
    expect(dialog.querySelector('[role="alert"]')?.textContent).toMatch(
      /may have been added/i,
    );
    act(() => add.click());
    expect(onAddGlossaryTerms).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("provides an explicit draft copy action after an uncertain save", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const clipboardWrite = vi.fn(async (_text: string) => {});
  const previousClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWrite },
  });
  let fail!: (error: Error) => void;
  try {
    await act(async () =>
      root.render(
        <AddTermDialog
          open
          onClose={() => {}}
          onAddGlossaryTerms={() =>
            new Promise<void>((_, reject) => {
              fail = reject;
            })
          }
          onAddReplacement={() => {}}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const field = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(field, "first\nsecond");
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    await act(async () => fail(new Error("response lost")));

    const copy = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Copy text",
    )!;
    await act(async () => copy.click());
    expect(clipboardWrite).toHaveBeenCalledWith("first\nsecond");
    expect(copy.textContent).toContain("Copied to clipboard");

    clipboardWrite.mockRejectedValueOnce(new Error("permission denied"));
    await act(async () => copy.click());
    expect(dialog.textContent).toContain(
      "Copy failed. Select the text and copy it manually.",
    );
    expect(field.readOnly).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    if (previousClipboard) {
      Object.defineProperty(navigator, "clipboard", previousClipboard);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  }
});

it("copies replacement drafts in source-then-destination order", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const clipboardWrite = vi.fn(async (_text: string) => {});
  const previousClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWrite },
  });
  try {
    await act(async () =>
      root.render(
        <AddTermDialog
          open
          onClose={() => {}}
          onAddGlossaryTerms={() => {}}
          onAddReplacement={() => Promise.reject(new Error("response lost"))}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() =>
      dialog.querySelector<HTMLInputElement>('[role="switch"]')!.click(),
    );
    const fields = dialog.querySelectorAll<HTMLInputElement>(
      'input:not([role="switch"])',
    );
    setFieldValue(fields[0], "Maus");
    setFieldValue(fields[1], "mausVoice");
    const add = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add"),
    )!;
    await act(async () => add.click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      "may have been added",
    );
    const copy = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Copy text",
    )!;
    await act(async () => copy.click());
    expect(clipboardWrite).toHaveBeenCalledWith(
      "Original term: Maus\nReplacement term: mausVoice",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    if (previousClipboard) {
      Object.defineProperty(navigator, "clipboard", previousClipboard);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  }
});

it("ignores completion from an older dialog session", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  let complete!: () => void;
  const onAddGlossaryTerms = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const render = (open: boolean) =>
    root.render(
      <AddTermDialog
        open={open}
        onClose={onClose}
        onAddGlossaryTerms={onAddGlossaryTerms}
        onAddReplacement={() => {}}
      />,
    );
  try {
    await act(async () => render(true));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const field = dialog.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(field, "older draft");
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add",
    )!;
    act(() => {
      add.focus();
      add.click();
    });
    expect(document.activeElement).toBe(add);
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add.textContent).toContain("Saving");
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      "Saving",
    );
    expect(
      dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
        ?.disabled,
    ).toBe(false);
    await act(async () => render(false));
    await act(async () => render(true));
    const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const newField = reopened.querySelector<HTMLTextAreaElement>(
      "textarea:not([aria-hidden])",
    )!;
    setFieldValue(newField, "newer draft");
    await act(async () => complete());
    expect(onClose).not.toHaveBeenCalled();
    expect(newField.value).toBe("newer draft");
    expect(reopened.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("retains both replacement fields if saving cannot be confirmed", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  const onAddReplacement = vi
    .fn()
    .mockRejectedValue(new Error("synthetic failure"));
  try {
    await act(async () =>
      root.render(
        <AddTermDialog
          open
          onClose={onClose}
          onAddGlossaryTerms={() => {}}
          onAddReplacement={onAddReplacement}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() =>
      dialog.querySelector<HTMLInputElement>('[role="switch"]')!.click(),
    );
    const source = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="What you say"]',
    )!;
    const destination = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="How it is written"]',
    )!;
    setFieldValue(source, "spoken");
    setFieldValue(destination, "written");
    const add = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add",
    )!;
    await act(async () => add.click());
    expect(onAddReplacement).toHaveBeenCalledExactlyOnceWith(
      "spoken",
      "written",
      expect.any(AbortSignal),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect([source.value, destination.value]).toEqual(["spoken", "written"]);
    expect(source.readOnly && destination.readOnly).toBe(true);
    // The alert is a live region and never takes focus; the recovery action is
    // what the user needs next.
    expect(
      dialog.querySelector('[role="alert"]')!.hasAttribute("tabindex"),
    ).toBe(false);
    expect(
      [...dialog.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Copy text",
      ),
    ).toBe(document.activeElement);
    act(() => add.click());
    expect(onAddReplacement).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps focus in the discard confirmation if a pending save fails", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let fail!: (error: Error) => void;
  const onAddGlossaryTerms = () =>
    new Promise<void>((_, reject) => {
      fail = reject;
    });
  try {
    await act(async () =>
      root.render(
        <AddTermDialog
          open
          onClose={() => {}}
          onAddGlossaryTerms={onAddGlossaryTerms}
          onAddReplacement={() => {}}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    setFieldValue(
      dialog.querySelector<HTMLTextAreaElement>("textarea:not([aria-hidden])")!,
      "draft",
    );
    act(() =>
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Add")!
        .click(),
    );
    await act(async () =>
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")!
        .click(),
    );
    const confirmation = [
      ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
    ].find((el) => el.textContent?.includes("Saving may finish"))!;
    const cancel = [...confirmation.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Cancel",
    )!;
    act(() => cancel.focus());
    await act(async () => fail(new Error("synthetic failure")));
    expect(confirmation.contains(document.activeElement)).toBe(true);
    expect(confirmation.textContent).toContain(
      "adding it again could create duplicates",
    );
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => {
      cancel.click();
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(
      [...dialog.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Copy text",
      ),
    ).toBe(document.activeElement);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
