/** App-wide clipboard menu; surfaces can also create their own context menus. */
import {
  ClipboardCopy,
  ClipboardPaste,
  Scissors,
  SquareDashedMousePointer,
} from "lucide-react";
import { useEffect } from "react";
import { useIntl } from "react-intl";
import { useContextMenu } from "./useContextMenu";

export { ContextMenu } from "./ContextMenuSurface";
export type { ContextMenuItem } from "./ContextMenuSurface";
export { useContextMenu } from "./useContextMenu";

/**
 * The editable element a right-click acted on, plus its captured selection.
 * Captured at `contextmenu` time because the menu's `autoFocus` steals focus,
 * and `window.getSelection()` does NOT reflect `<input>`/`<textarea>`
 * selections (those live in `selectionStart`/`selectionEnd`).
 */
type EditableTarget = {
  el: HTMLElement;
  /** Selected text ("" when nothing selected). */
  text: string;
  /** Input/textarea selection bounds (only meaningful for inputs). */
  start: number;
  end: number;
  /** contenteditable selection snapshot (null for inputs). */
  range: Range | null;
};

/**
 * Input types a person types into. `selectionStart` is null for every type
 * outside this set, so a null test cannot stand in for "this holds text": it
 * also rejected `email` and `number`, which are text fields whose selection the
 * DOM simply does not expose, and right-clicking the sign-in email field lost
 * Cut, Copy, Paste and Select All.
 */
const TEXT_ENTRY_INPUT_TYPES: ReadonlySet<string> = new Set([
  "text",
  "search",
  "url",
  "tel",
  "password",
  "email",
  "number",
]);

/** Whether `el` is a text field, whether or not the DOM exposes its selection. */
const isTextField = (
  el: HTMLElement,
): el is HTMLInputElement | HTMLTextAreaElement =>
  el.tagName === "TEXTAREA" ||
  (el.tagName === "INPUT" &&
    TEXT_ENTRY_INPUT_TYPES.has((el as HTMLInputElement).type));

/**
 * Whether `el`'s selection can be read and set through `selectionStart`.
 *
 * A checkbox, radio, button, range, colour or file input reports `null` and
 * throws `InvalidStateError` from `setSelectionRange`, so only the fields that
 * pass this test may have their range restored programmatically. The rest fall
 * back to the browser's own clipboard commands, which act on the real selection.
 */
const hasSelectionApi = (
  el: HTMLElement,
): el is HTMLInputElement | HTMLTextAreaElement =>
  el.tagName === "TEXTAREA" ||
  (el.tagName === "INPUT" && (el as HTMLInputElement).selectionStart !== null);

/**
 * Whether a text field holds text whose selection the browser owns because the
 * DOM does not expose it (`email`, `number`). Clipboard commands still apply,
 * they just run through the browser rather than reading `selectionStart`.
 *
 * A number field can show text it refuses to report: typing `1e` leaves
 * `value === ""` while the field still displays the characters and
 * `validity.badInput` is true. Judging that field by `value` alone disabled Cut
 * and Copy on a visible selection, so the flag counts as text too.
 */
const browserSelectionHasText = (el: HTMLElement): boolean =>
  isTextField(el) &&
  el.selectionStart === null &&
  (el.value.length > 0 || el.validity.badInput);

/** Snapshot the current selection for a contenteditable element. */
const contentEditableSelection = (): { text: string; range: Range | null } => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return { text: "", range: null };
  return { text: sel.toString(), range: sel.getRangeAt(0).cloneRange() };
};

/**
 * Return the owning contenteditable host for `target`. An explicit nested
 * `contenteditable="false"` is a boundary: it must not inherit the outer
 * editor's clipboard menu.
 */
const getContentEditableHost = (target: HTMLElement): HTMLElement | null => {
  for (
    let current: HTMLElement | null = target;
    current;
    current = current.parentElement
  ) {
    const value = current.getAttribute("contenteditable");
    if (value === "false") return null;
    if (value === "" || value === "true") return current;
  }
  return null;
};

/**
 * Resolve the editable root for a right-click target. Returns null when the
 * click is not on (or inside) an editable surface.
 */
const resolveEditableTarget = (target: HTMLElement): EditableTarget | null => {
  if (isTextField(target)) {
    const start = target.selectionStart ?? -1;
    const end = target.selectionEnd ?? -1;
    return {
      el: target,
      text: start >= 0 ? target.value.slice(start, end) : "",
      start,
      end,
      range: null,
    };
  }

  const host = getContentEditableHost(target);
  if (!host) return null;
  const selection = contentEditableSelection();
  // A selection that lives outside the host being right-clicked belongs to
  // another surface. Copying it here would put text on the clipboard that the
  // user did not click on, so only a selection inside this host counts.
  const inside =
    selection.range !== null &&
    host.contains(selection.range.commonAncestorContainer);
  return {
    el: host,
    text: inside ? selection.text : "",
    start: -1,
    end: -1,
    range: inside ? selection.range : null,
  };
};

/**
 * True when the right-click target is, or is inside, an editable surface
 * (input/textarea/contenteditable). Surfaces use this to yield those
 * right-clicks to the provider's clipboard menu (Cut/Copy/Paste/Select All)
 * instead of showing their own row/context menu.
 */
export const isEditableTarget = (target: EventTarget | null): boolean => {
  return (
    target instanceof HTMLElement && resolveEditableTarget(target) !== null
  );
};

/** Focus the editable and restore its selection so clipboard commands act on it. */
const focusEditable = (t: EditableTarget): void => {
  t.el.focus();
  if (isTextField(t.el)) {
    if (hasSelectionApi(t.el) && t.start >= 0) {
      t.el.setSelectionRange(t.start, t.end);
    }
    return;
  }
  if (t.range) {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(t.range);
  }
};

/**
 * Provider that owns the app-wide context-menu instance. Surfaces render their
 * own menus through `useContextMenu()`; this provider additionally handles
 * right-clicks on editable surfaces (inputs/textareas/contenteditable) by
 * showing a localized clipboard menu (Cut/Copy/Paste/Select All). Non-editable
 * right-clicks are left to the platform's native menu.
 */
export const ContextMenuProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const ctxMenu = useContextMenu();
  const intl = useIntl();

  // Platform detection for accelerator display. `navigator.platform` is
  // deprecated; prefer `userAgentData` where available (a newer, not-yet-typed
  // API) and fall back to the legacy property.
  const userAgentDataPlatform =
    typeof navigator !== "undefined"
      ? (
          navigator as Navigator & {
            userAgentData?: { platform: string };
          }
        ).userAgentData?.platform
      : undefined;
  const isMac =
    typeof userAgentDataPlatform === "string"
      ? /mac/i.test(userAgentDataPlatform)
      : typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  const modKey = isMac ? "\u2318" : "Ctrl";

  // Global right-click handler - suppress default on ALL elements
  useEffect(() => {
    const handleGlobalContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const editable = resolveEditableTarget(target);
      if (!editable) return;

      // Suppress the default webview menu only where we have a real menu to
      // show (clipboard actions). Elsewhere we keep the native menu — an
      // empty custom menu is worse than the platform default.
      e.preventDefault();

      const hasSelection = editable.text.length > 0;
      const canActOnSelection =
        hasSelection || browserSelectionHasText(editable.el);
      const copySelection = () => {
        if (!hasSelection) {
          focusEditable(editable);
          document.execCommand("copy"); // NOSONAR: the selection is not readable here
          return;
        }
        // `writeText` can reject (permission denied in some webviews); swallow
        // it rather than surface an unhandled rejection.
        void navigator.clipboard
          .writeText(editable.text)
          .catch(() => undefined);
      };

      ctxMenu.handleContextMenu(
        e,
        [
          {
            label: intl.formatMessage({ defaultMessage: "Cut" }),
            icon: <Scissors size={16} strokeWidth={1.9} />,
            disabled: !canActOnSelection,
            onClick: () => {
              // Restore focus + selection to the editable so the native cut
              // operates on it, not on the (auto-focused) menu.
              focusEditable(editable);
              document.execCommand("cut"); // NOSONAR: no non-deprecated API for Cut
              copySelection();
            },
            accelerator: modKey + "+X",
          },
          {
            label: intl.formatMessage({ defaultMessage: "Copy" }),
            icon: <ClipboardCopy size={16} strokeWidth={1.9} />,
            disabled: !canActOnSelection,
            onClick: copySelection,
            accelerator: modKey + "+C",
          },
          { kind: "divider" },
          {
            label: intl.formatMessage({ defaultMessage: "Paste" }),
            icon: <ClipboardPaste size={16} strokeWidth={1.9} />,
            onClick: () => {
              // `readText` can reject (permission denied / no clipboard access);
              // swallow it rather than surface an unhandled rejection.
              void navigator.clipboard
                .readText()
                .then((text) => {
                  focusEditable(editable);
                  document.execCommand("insertText", false, text); // NOSONAR: no non-deprecated paste API
                })
                .catch(() => undefined);
            },
            accelerator: modKey + "+V",
          },
          { kind: "divider" },
          {
            label: intl.formatMessage({ defaultMessage: "Select All" }),
            icon: <SquareDashedMousePointer size={16} strokeWidth={1.9} />,
            onClick: () => {
              focusEditable(editable);
              if (isTextField(editable.el)) {
                editable.el.select();
              } else {
                document.execCommand("selectAll"); // NOSONAR: no non-deprecated API for Select All
              }
            },
            accelerator: modKey + "+A",
          },
        ],
        intl.formatMessage({ defaultMessage: "Context menu" }),
      );
    };

    document.addEventListener("contextmenu", handleGlobalContextMenu);
    return () => {
      document.removeEventListener("contextmenu", handleGlobalContextMenu);
    };
  }, [ctxMenu, intl]);

  return (
    <>
      {children}
      {ctxMenu.renderMenu()}
    </>
  );
};
