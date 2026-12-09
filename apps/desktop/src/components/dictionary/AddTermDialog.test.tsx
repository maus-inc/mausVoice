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
    act(() => {
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim().startsWith("Add"))!
        .click();
    });
    expect(onAddReplacement).toHaveBeenCalledWith("before", "after");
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
    act(() => {
      [...reopenedDialog.querySelectorAll("button")]
        .find((button) => button.textContent?.trim().startsWith("Add"))!
        .click();
    });
    expect(onAddGlossaryTerms).toHaveBeenCalledWith(["alpha", "beta"]);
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
