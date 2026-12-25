import {
  Box,
  Divider,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  type SxProps,
  type Theme,
} from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { hairline, premiumSurface } from "../../styles/shadows";
import {
  CHROME_MENU_FOCUS_RING,
  CHROME_MENU_RADIUS,
  CHROME_MENU_Z_INDEX,
} from "./chromeMenu";
import {
  DEFAULT_CONTEXT_MENU_LABEL,
  ITEM_HEIGHT,
  MENU_MAX_HEIGHT,
  MENU_MIN_WIDTH,
} from "./context-menu.constants";

export type ContextMenuActionItem = {
  kind?: "action";
  label: React.ReactNode;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  accelerator?: string;
};

export type ContextMenuDivider = {
  kind: "divider";
};

export type ContextMenuItem = ContextMenuActionItem | ContextMenuDivider;

interface ContextMenuProps {
  items: ContextMenuItem[];
  /** Purpose name announced when focus enters this menu. */
  ariaLabel?: string;
  /** Pass through for adding styling */
  sx?: SxProps<Theme>;
}

/**
 * A controlled context menu that renders at the given position.
 * Use `onContextMenu` handler on your surface to set position + items.
 *
 * For convenience, the `useContextMenu` hook wraps the state management.
 */
const iconColor = (item: ContextMenuItem): string => {
  if (item.kind === "divider") return "text.secondary";
  if (item.danger) return "error.main";
  if (item.disabled) return "text.disabled";
  return "text.secondary";
};

const MENU_NAVIGATION_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "Enter",
  " ",
  "Home",
  "End",
]);

type MenuKeyNavigation =
  | { kind: "index"; index: number }
  | { kind: "activate"; item: ContextMenuActionItem }
  | null;

const resolveMenuKeyNavigation = (
  key: string,
  activeIndex: number,
  actionableIndices: number[],
  items: ContextMenuItem[],
): MenuKeyNavigation => {
  const position = actionableIndices.indexOf(activeIndex);
  switch (key) {
    case "ArrowDown":
      return {
        kind: "index",
        index: actionableIndices[(position + 1) % actionableIndices.length],
      };
    case "ArrowUp":
      return {
        kind: "index",
        index:
          actionableIndices[
            position < 0
              ? actionableIndices.length - 1
              : (position - 1 + actionableIndices.length) %
                actionableIndices.length
          ],
      };
    case "Enter":
    case " ": {
      const item = items[activeIndex];
      if (
        activeIndex < 0 ||
        !item ||
        item.kind === "divider" ||
        item.disabled
      ) {
        return null;
      }
      return { kind: "activate", item };
    }
    case "Home":
      return { kind: "index", index: actionableIndices[0] };
    case "End":
      return { kind: "index", index: actionableIndices.at(-1) ?? 0 };
    default:
      // Any other key (Tab, printable characters, Escape, which is handled on
      // document in the capture phase) is not the menu's to act on.
      return null;
  }
};

/**
 * The context menu's paper.
 *
 * The corner comes from `CHROME_MENU_RADIUS`, the same rung the other menus use,
 * so the paper agrees with the rows inside it. A bare number here is read as a
 * multiple of the shape token, which is how `borderRadius: 1.5` produced a 21px
 * paper around 14px rows.
 */
export const buildContextMenuPaperSx = (): SxProps<Theme> => (theme) => ({
  position: "fixed",
  zIndex: CHROME_MENU_Z_INDEX,
  minWidth: `min(${MENU_MIN_WIDTH}px, calc(100vw - 24px))`,
  maxWidth: "calc(100vw - 24px)",
  maxHeight: `min(${MENU_MAX_HEIGHT}px, calc(100dvh - 24px))`,
  overflowY: "auto",
  py: 0.5,
  borderRadius: CHROME_MENU_RADIUS,
  boxShadow: premiumSurface.light.hover,
  border: hairline.light(),
  backgroundColor: "background.paper",
  outline: "none",
  '&[data-keyboard-navigation="true"] [role="menuitem"]:hover:not(.Mui-selected)':
    {
      backgroundColor: "transparent",
    },
  "&:focus-visible": {
    outline: `${CHROME_MENU_FOCUS_RING} solid`,
    outlineColor: "primary.main",
  },
  ...theme.applyStyles("dark", {
    boxShadow: premiumSurface.dark.hover,
    border: hairline.dark(),
  }),
});

export const ContextMenu = ({
  items,
  ariaLabel = DEFAULT_CONTEXT_MENU_LABEL,
  sx,
}: ContextMenuProps) => {
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const revealKeyboardItem = useRef(false);

  // Reset active index when items change
  useEffect(() => {
    setActiveIndex(-1);
  }, [items]);

  // Focus the menu on open so keyboard navigation (arrows/Enter) works.
  // Focus explicitly after the portal commits, not via a DOM autoFocus prop.
  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (activeIndex < 0 || !revealKeyboardItem.current) return;
    revealKeyboardItem.current = false;
    const menu = menuRef.current;
    const item = menu?.querySelector<HTMLElement>(
      `#context-menu-item-${activeIndex}`,
    );
    if (!menu || !item) return;
    const menuRect = menu.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < menuRect.top)
      menu.scrollTop -= menuRect.top - itemRect.top;
    else if (itemRect.bottom > menuRect.bottom)
      menu.scrollTop += itemRect.bottom - menuRect.bottom;
  }, [activeIndex]);

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const actionableIndices = items
        .map((item, i) => (item.kind === "divider" || item.disabled ? -1 : i))
        .filter((i) => i >= 0);

      if (actionableIndices.length === 0) return;

      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        revealKeyboardItem.current = true;
        setKeyboardNavigation(true);
      }
      if (MENU_NAVIGATION_KEYS.has(e.key)) {
        e.preventDefault();
      }
      const navigation = resolveMenuKeyNavigation(
        e.key,
        activeIndex,
        actionableIndices,
        items,
      );
      if (!navigation) return;
      if (navigation.kind === "index") {
        setActiveIndex(navigation.index);
        return;
      }
      navigation.item.onClick();
    },
    [items, activeIndex],
  );

  return (
    <Paper
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      data-keyboard-navigation={keyboardNavigation}
      tabIndex={-1}
      aria-activedescendant={
        activeIndex >= 0 ? `context-menu-item-${activeIndex}` : undefined
      }
      onKeyDown={handleKeyDown}
      sx={[buildContextMenuPaperSx(), ...(Array.isArray(sx) ? sx : [sx])]}
    >
      {items.map((item, index) => {
        if (item.kind === "divider") {
          // NOSONAR: a divider carries no identity — `ContextMenuDivider` is
          // only `{ kind: "divider" }`, so there is no stable id to key on and
          // any substitute would be as unstable as the index. The index is
          // safe here because the array is fixed for the menu's lifetime:
          // `renderMenu` returns null when closed (so the list unmounts between
          // opens), `state.items` is only ever replaced wholesale by
          // `handleContextMenu`, every action row's key also embeds its label,
          // and `activeIndex` — the only state keyed by position — is reset to
          // -1 by the effect above whenever `items` changes identity.
          //
          // This sits on the line ABOVE the keyed element, not up at the top of
          // the block. `deepsource-disable-next-line` suppresses the line that
          // FOLLOWS the comment, so placed at the top of the `if` it would
          // suppress a comment and leave the real finding reported.
          // deepsource-disable-next-line JS-0437
          return <Divider key={"divider-" + index} sx={{ my: 0.5 }} />;
        }

        // Index-prefixed keys stay unique even when two items share a label.
        const itemKey =
          "item-" +
          index +
          "-" +
          (typeof item.label === "string" ? item.label : "");
        const isActive = activeIndex === index;
        return (
          <ListItemButton
            id={`context-menu-item-${index}`}
            key={itemKey}
            role="menuitem"
            // Focus stays on the menu's active-descendant container; keeping
            // rows out of the page Tab order avoids a second, competing focus
            // model inside this composite menu.
            tabIndex={-1}
            disabled={item.disabled}
            selected={isActive}
            onClick={() => {
              if (!item.disabled) {
                item.onClick();
              }
            }}
            onMouseEnter={() => {
              if (!keyboardNavigation) {
                revealKeyboardItem.current = false;
                setActiveIndex(index);
              }
            }}
            onMouseMove={(event) => {
              if (!event.movementX && !event.movementY) return;
              revealKeyboardItem.current = false;
              setKeyboardNavigation(false);
              setActiveIndex(index);
            }}
            sx={{
              px: 2,
              borderRadius: CHROME_MENU_RADIUS,
              minHeight: ITEM_HEIGHT,
              color: item.danger ? "error.main" : "text.primary",
              "&.Mui-disabled": {
                opacity: 0.4,
              },
            }}
          >
            {item.icon && (
              <ListItemIcon
                sx={{
                  minWidth: 32,
                  color: iconColor(item),
                }}
              >
                {item.icon}
              </ListItemIcon>
            )}
            <ListItemText
              primary={item.label}
              slotProps={{
                primary: {
                  variant: "body2",
                  noWrap: true,
                },
              }}
            />
            {item.accelerator && (
              <Box
                component="span"
                sx={{
                  ml: 4,
                  fontSize: "0.75rem",
                  color: "text.disabled",
                  letterSpacing: "0.02em",
                }}
              >
                {item.accelerator}
              </Box>
            )}
          </ListItemButton>
        );
      })}
    </Paper>
  );
};
