// @vitest-environment jsdom
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});
import {
  ContextMenuProvider,
  isEditableTarget,
  useContextMenu,
} from "./ContextMenu";
import {
  fixture,
  nativeContextMenu,
  queryRequired,
} from "./context-menu-test-utils";

describe("ContextMenuProvider", () => {
  it("shows the clipboard menu on input right-click without throwing", () => {
    act(() => {
      fixture.root.render(
        createElement(
          ContextMenuProvider,
          null,
          createElement("input", { defaultValue: "hello" }),
        ),
      );
    });

    const input = queryRequired(fixture.container, "input");
    // Regression: the provider passes a NATIVE MouseEvent to handleContextMenu,
    // which previously dereferenced the React-only `nativeEvent` property and
    // threw a TypeError (suppressing the menu after preventDefault()).
    expect(() => nativeContextMenu(input)).not.toThrow();

    const menu = queryRequired(document, '[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu.getAttribute("aria-label")).toBe("Context menu");
    expect(menu.textContent).toContain("Copy");
    expect(menu.textContent).toContain("Paste");
    expect(menu.textContent).toContain("Select All");
  });

  const copyItem = (): HTMLElement | undefined =>
    Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Copy"),
    ) as HTMLElement | undefined;

  it("enables Copy only when the input actually has a selection", () => {
    const render = (select: boolean) => {
      act(() => {
        fixture.root.render(
          createElement(
            ContextMenuProvider,
            null,
            createElement("input", { defaultValue: "hello world" }),
          ),
        );
      });
      const input = queryRequired<HTMLInputElement>(fixture.container, "input");
      if (select) {
        // window.getSelection() does NOT reflect <input> selection — the menu
        // must read selectionStart/selectionEnd instead (regression: Copy was
        // previously always disabled for inputs).
        input.setSelectionRange(0, 5);
      }
      nativeContextMenu(input);
    };

    render(false);
    expect(copyItem()?.getAttribute("aria-disabled")).toBe("true");

    render(true);
    expect(copyItem()?.getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps Copy enabled for a number field holding text it will not report", () => {
    act(() => {
      fixture.root.render(
        createElement(
          ContextMenuProvider,
          null,
          createElement("input", { type: "number" }),
        ),
      );
    });

    const input = queryRequired<HTMLInputElement>(fixture.container, "input");
    // A number field can display `1e` while `value` reads "" and the browser reports
    // the text as unparsable. jsdom cannot produce that state, so it is declared.
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => "",
    });
    Object.defineProperty(input, "validity", {
      configurable: true,
      get: () => ({ badInput: true }),
    });
    expect(input.selectionStart).toBeNull();

    nativeContextMenu(input);

    expect(copyItem()?.getAttribute("aria-disabled")).toBeNull();
  });

  it("leaves non-input surfaces to the default webview menu", () => {
    act(() => {
      fixture.root.render(
        createElement(
          ContextMenuProvider,
          null,
          createElement("div", null, "plain surface"),
        ),
      );
    });

    const surface = queryRequired(fixture.container, "div");
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 50,
    });
    act(() => {
      surface.dispatchEvent(event);
    });

    // preventDefault() must NOT fire for non-inputs, so the webview's native
    // menu is preserved (no custom menu is rendered either).
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("isEditableTarget", () => {
  it("returns true for inputs/textareas and false for plain elements", () => {
    const input = document.createElement("input");
    expect(isEditableTarget(input)).toBe(true);
    const textarea = document.createElement("textarea");
    expect(isEditableTarget(textarea)).toBe(true);
    const div = document.createElement("div");
    expect(isEditableTarget(div)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it("treats an email or number input as an editable text field", () => {
    // Both report `selectionStart === null`, so a null test excluded them and
    // right-clicking the sign-in email field lost Cut, Copy, Paste and Select
    // All. jsdom reports null here as well, which is what makes this a
    // regression test rather than a jsdom artefact.
    for (const type of [
      "email",
      "number",
      "text",
      "search",
      "tel",
      "password",
    ]) {
      const input = document.createElement("input");
      input.type = type;
      expect(isEditableTarget(input)).toBe(true);
    }
  });

  it("still excludes input types that hold no text", () => {
    for (const type of ["checkbox", "radio", "range", "color", "file"]) {
      const input = document.createElement("input");
      input.type = type;
      expect(isEditableTarget(input)).toBe(false);
    }
  });

  it("returns true for contenteditable hosts and their descendants", () => {
    const host = document.createElement("div");
    host.setAttribute("contenteditable", "true");
    expect(isEditableTarget(host)).toBe(true);
    const child = document.createElement("span");
    child.textContent = "x";
    host.appendChild(child);
    expect(isEditableTarget(child)).toBe(true);
  });
});

describe("surface yields editable right-clicks to the provider", () => {
  it("shows the clipboard menu (not the surface menu) on an input", () => {
    const SurfaceHarness = () => {
      const menu = useContextMenu();
      return createElement(
        "div",
        {
          // A surface that yields editable targets to the provider, matching
          // the wired surfaces (TranscriptRow/DictionaryRow/…).
          onContextMenu: (e: React.MouseEvent) => {
            if (isEditableTarget(e.target)) return;
            menu.handleContextMenu(e.nativeEvent, [
              {
                label: "Delete",
                danger: true,
                onClick: () => undefined,
              },
            ]);
          },
        },
        createElement("input", { defaultValue: "hello" }),
        menu.renderMenu(),
      );
    };

    act(() => {
      fixture.root.render(
        createElement(ContextMenuProvider, null, createElement(SurfaceHarness)),
      );
    });

    const input = queryRequired(fixture.container, "input");
    nativeContextMenu(input);

    const menu = queryRequired(document, '[role="menu"]');
    expect(menu).not.toBeNull();
    // The provider's clipboard menu wins over the surface's Delete item.
    expect(menu.textContent).toContain("Copy");
    expect(menu.textContent).toContain("Paste");
    expect(menu.textContent).not.toContain("Delete");
  });
});
