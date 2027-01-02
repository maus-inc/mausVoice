# Issue #437: Dictionary row context menu — current-tree Chromium check

This records one `DictionaryRow` instance in the broader overlay audit, not a completed audit of all context menus or dictionary interactions.

Correction (2026-12-26): `DictionaryRow` no longer renders a row context menu,
so the observation below describes the tree as it stood on 2026-12-05 and not
current behaviour. It stays as the record of that capture.

## Preview-route observations (2026-12-05)

On the actual `/dashboard/dictionary` production route in the desktop browser preview, used a seeded preview term and did not activate Delete or alter the dictionary. A row right-click at 800×600 and 360×380 opened the row's one-item Delete context menu. In a separate keyboard path, focused the actual row's Delete button and pressed Shift+F10; Chromium generated the contextmenu event and the same menu opened. At both sizes and in light and dark mode, the 180×65 menu remained inside the viewport. ArrowDown set `aria-activedescendant` to the Delete item; Escape closed the menu and restored focus to the Delete button that invoked it. No menu action was activated. Captures: [light](../assets/437-dictionary-context-menu-current-chromium/light-keyboard-360x380.png) and [dark](../assets/437-dictionary-context-menu-current-chromium/dark-keyboard-360x380.png).

This behavior aligns with the [WAI-ARIA APG Menu and Menubar Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/): context-specific menus can be opened by a command such as Shift+F10, focus must move into the menu, arrow keys navigate, and Escape returns focus to the invoking element or context. The tested Shift+F10 path and keyboard dismissal met those observable expectations in this Chromium preview. This evidence does not establish native WebView or assistive-technology behavior.

One bounded pointer observation: right-clicking a non-focusable blank area of the row from a fresh page (with no previously focused element) opened the row menu; after Escape, focus was on `body`, which was also the prior active element. There was no pre-existing keyboard target to restore. This is distinct from the keyboard invocation through the Delete button, whose focus return passed. The row context menu's data and action state are preview fixtures; no Delete operation, real persistence, or native-device behavior was tested. Continue to audit other callers individually, especially their action sets and alternative keyboard paths.
