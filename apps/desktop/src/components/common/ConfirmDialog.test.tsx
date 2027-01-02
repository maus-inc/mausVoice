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

import { ConfirmDialog } from "./ConfirmDialog";

ensureUiHarness();

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

// MUI's Dialog portals into document.body rather than the render container.
const confirmButton = (): HTMLButtonElement => {
  const button = [...document.querySelectorAll("button")].at(-1);
  if (!button) throw new Error("confirm button not rendered");
  return button as HTMLButtonElement;
};

const accessibleName = (button: HTMLButtonElement): string =>
  (button.textContent ?? "").trim();

const render = async (busy: boolean, confirmLabel?: string) => {
  await act(async () => {
    root.render(
      createElement(ConfirmDialog, {
        isOpen: true,
        title: "Delete account",
        content: "This cannot be undone.",
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
        busy,
        ...(confirmLabel ? { confirmLabel } : {}),
      }),
    );
  });
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("ConfirmDialog busy state", () => {
  it("retains focus and blocks both actions while busy", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const show = async (busy: boolean) => {
      await act(async () => {
        root.render(
          createElement(ConfirmDialog, {
            isOpen: true,
            title: "Delete style",
            content: "This cannot be undone.",
            onCancel,
            onConfirm,
            busy,
          }),
        );
      });
    };
    await show(false);
    const confirm = confirmButton();
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    )!;
    act(() => confirm.focus());
    await show(true);
    expect(document.activeElement).toBe(confirm);
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(cancel.disabled).toBe(false);
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      confirm.click();
      cancel.click();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    await show(false);
    act(() => confirm.click());
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("cannot bypass busy through caller-provided button handlers", async () => {
    const confirmClick = vi.fn();
    const cancelClick = vi.fn();
    await act(async () => {
      root.render(
        createElement(ConfirmDialog, {
          isOpen: true,
          title: "Delete style",
          content: "Details",
          onConfirm: vi.fn(),
          onCancel: vi.fn(),
          confirmButtonProps: { onClick: confirmClick },
          cancelButtonProps: { onClick: cancelClick },
          busy: true,
        }),
      );
    });
    const [cancel, confirm] = [...document.querySelectorAll("button")];
    act(() => {
      cancel.click();
      confirm.click();
    });
    expect(cancelClick).not.toHaveBeenCalled();
    expect(confirmClick).not.toHaveBeenCalled();
  });

  it("retains a caller's independent native disabled state", async () => {
    const confirmClick = vi.fn();
    await act(async () => {
      root.render(
        createElement(ConfirmDialog, {
          isOpen: true,
          title: "Confirm",
          content: "Details",
          onConfirm: confirmClick,
          onCancel: vi.fn(),
          confirmButtonProps: { disabled: true },
          busy: false,
        }),
      );
    });
    const confirm = confirmButton();
    expect(confirm.disabled).toBe(true);
    act(() => confirm.click());
    expect(confirmClick).not.toHaveBeenCalled();
  });

  it("keeps the confirm button's accessible name while it is busy", async () => {
    // The busy branch used to replace the label with a bare spinner, so the
    // disabled button had no accessible name at all and a screen reader
    // announced an unlabelled control with nothing to say what was in progress.
    await render(false);
    const idleName = accessibleName(confirmButton());
    expect(idleName).toBe("Confirm");

    await render(true);

    const button = confirmButton();
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(accessibleName(button)).toBe(idleName);
    // And the progress indicator is named, rather than an anonymous spinner.
    const progress = button.querySelector('[role="progressbar"]');
    expect(progress).not.toBeNull();
    expect(progress?.getAttribute("aria-label")).toBe("Working");
  });

  it("keeps a caller-supplied confirm label as the busy accessible name", async () => {
    await render(true, "Join beta");
    const button = confirmButton();
    expect(accessibleName(button)).toBe("Join beta");
    expect(button.getAttribute("aria-busy")).toBe("true");
  });
});

it("honours a requested cancel autofocus after entry without stealing another choice", async () => {
  const cancelRef = { current: null as HTMLButtonElement | null };
  const show = async (open: boolean) => {
    await act(async () => {
      root.render(
        createElement(ConfirmDialog, {
          isOpen: open,
          title: "Discard changes?",
          content: "Your draft will be lost.",
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
          cancelButtonProps: { autoFocus: true, ref: cancelRef },
        }),
      );
    });
  };
  await show(true);
  let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  act(() => dialog.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(cancelRef.current?.textContent).toBe("Cancel");
  expect(document.activeElement).toBe(cancelRef.current);
  await show(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  await show(true);
  dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const confirm = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Confirm",
  )!;
  act(() => confirm.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(document.activeElement).toBe(confirm);
});

it.each([
  { label: "not requested", autoFocus: false, busy: false },
  { label: "busy", autoFocus: true, busy: true },
])(
  "leaves focus on the paper when cancel autofocus is $label",
  async ({ autoFocus, busy }) => {
    await act(async () => {
      root.render(
        createElement(ConfirmDialog, {
          isOpen: true,
          title: "Confirm",
          content: "Details",
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
          busy,
          cancelButtonProps: { autoFocus },
        }),
      );
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => dialog.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.activeElement).toBe(dialog);
  },
);

it("lands on the explanation on entry without any help from the test", async () => {
  // The sibling test drives focus by hand. This one opens the dialog and does
  // nothing, so it proves MUI's own entry focus reaches the paper the guard
  // compares against, which is the premise the guard depends on.
  await act(async () => {
    root.render(
      createElement(ConfirmDialog, {
        isOpen: true,
        title: "Join beta?",
        content: "Beta builds may be unstable.",
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
        focusContentOnOpen: true,
      }),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const region = dialog.querySelector<HTMLElement>('[role="region"]')!;
  expect(region).not.toBeNull();
  expect(document.activeElement).toBe(region);
});

it("focuses a requested explanation without stealing a choice made during entry", async () => {
  const show = async (open: boolean) => {
    await act(async () => {
      root.render(
        createElement(ConfirmDialog, {
          isOpen: open,
          title: "Join beta?",
          content: "Beta builds may be unstable.",
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
          focusContentOnOpen: true,
        }),
      );
    });
  };
  await show(true);
  let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const region = dialog.querySelector<HTMLElement>('[role="region"]')!;
  act(() => dialog.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(document.activeElement).toBe(region);
  expect(region.getAttribute("aria-labelledby")).toBe(
    dialog.getAttribute("aria-labelledby"),
  );
  expect(region.getAttribute("aria-describedby")).toBe(
    dialog.getAttribute("aria-describedby"),
  );
  await show(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  await show(true);
  dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const confirm = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Confirm",
  )!;
  act(() => confirm.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(document.activeElement).toBe(confirm);
});
