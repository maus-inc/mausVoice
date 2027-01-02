import {
  Box,
  Divider,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Popover,
  type PopoverOrigin,
  type PopoverPosition,
  type PopoverReference,
  Stack,
  type SxProps,
} from "@mui/material";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { chromeMenuPaperSx } from "./chromeMenu";
import { ListTile } from "./ListTile";
import { crampedPopoverContainerQuery } from "../../styles/viewport";
import { keyboardMenuSx, useMenuNavigation } from "./use-menu-navigation";

export type MenuPopoverCallbackArgs = {
  close: () => void;
  closeThen: (action: () => void) => void;
  event: React.MouseEvent<HTMLElement>;
};

export type MenuPopoverListItem = {
  id: string;
  kind: "listItem";
  title?: React.ReactNode;
  /** Optional supporting text, visible and announced with the item. */
  subtitle?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  /** A separate focusable action alongside the primary menu item. */
  endAction?:
    | React.ReactNode
    | ((args: { closeThen: (action: () => void) => void }) => React.ReactNode);
  checked?: boolean;
  /** Dims the item and removes it from pointer and keyboard activation. */
  disabled?: boolean;
  onClick?: (args: MenuPopoverCallbackArgs) => void;
};

export type MenuPopoverDivider = {
  id: string;
  kind: "divider";
};

export type MenuPopoverGenericItem = {
  id: string;
  kind: "genericItem";
  builder: (args: { close: () => void }) => React.ReactNode;
};

export type MenuPopoverSubMenu = {
  id: string;
  kind: "subMenu";
  title?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  children: MenuPopoverItem[];
};

export type MenuPopoverItem =
  | MenuPopoverListItem
  | MenuPopoverDivider
  | MenuPopoverGenericItem
  | MenuPopoverSubMenu;

type MenuPopoverItemRendProps = {
  item: MenuPopoverItem;
  close: () => void;
  closeThen: (action: () => void) => void;
};

type MenuPopoverSubMenuItemProps = {
  item: MenuPopoverSubMenu;
  close: () => void;
  closeThen: (action: () => void) => void;
};

function MenuPopoverSubMenuItem({
  item,
  close,
  closeThen,
}: Readonly<MenuPopoverSubMenuItemProps>) {
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const submenuTriggerId = useId();
  const buttonRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);

  const menuNavigation = useMenuNavigation(
    submenuOpen,
    close,
    keyboardOpen,
    () => {
      setSubmenuOpen(false);
      setKeyboardOpen(false);
    },
  );

  const openSubmenu = (keyboard = false): void => {
    if (keyboard) setKeyboardOpen(true);
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setSubmenuOpen(true);
  };

  const closeSubmenu = (): void => {
    hideTimerRef.current = window.setTimeout(() => {
      setSubmenuOpen(false);
      setKeyboardOpen(false);
    }, 80);
  };

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  return (
    <>
      <div
        ref={buttonRef}
        onMouseEnter={() => openSubmenu()}
        onMouseLeave={closeSubmenu}
      >
        <ListItemButton
          id={submenuTriggerId}
          role="menuitem"
          tabIndex={-1}
          aria-haspopup="menu"
          aria-expanded={submenuOpen}
          onClick={(event) => openSubmenu(event.detail === 0)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" ||
              event.key === " " ||
              event.key === "ArrowRight"
            ) {
              event.preventDefault();
              openSubmenu(true);
            }
          }}
        >
          {item.leading && <ListItemIcon>{item.leading}</ListItemIcon>}
          <ListItemText primary={item.title} />
          {item.trailing}
        </ListItemButton>
      </div>
      <Popover
        open={submenuOpen}
        anchorEl={buttonRef.current}
        onClose={() => {
          setSubmenuOpen(false);
          setKeyboardOpen(false);
        }}
        disableScrollLock
        disableAutoFocus={!keyboardOpen}
        disableEnforceFocus={!keyboardOpen}
        disableRestoreFocus={!keyboardOpen}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        slotProps={{
          paper: {
            onMouseEnter: () => openSubmenu(),
            onMouseLeave: closeSubmenu,
            sx: chromeMenuPaperSx,
          },
        }}
      >
        <Stack
          role="menu"
          aria-labelledby={submenuTriggerId}
          ref={menuNavigation.ref}
          data-keyboard-navigation={menuNavigation.keyboardNavigation}
          onKeyDown={menuNavigation.onKeyDown}
          onMouseMove={menuNavigation.onMouseMove}
          sx={keyboardMenuSx}
        >
          {item.children.map((child) => (
            <Box key={child.id}>
              <MenuPopoverItemRend
                item={child}
                close={close}
                closeThen={closeThen}
              />
            </Box>
          ))}
        </Stack>
      </Popover>
    </>
  );
}

function MenuPopoverItemRend({
  item,
  close,
  closeThen,
}: Readonly<MenuPopoverItemRendProps>): React.ReactNode {
  if (item.kind === "listItem") {
    const tile = (
      <ListTile
        itemRole={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
        ariaChecked={item.checked}
        leading={item.leading}
        title={item.title}
        subtitle={item.subtitle}
        trailing={item.trailing}
        disabled={item.disabled}
        onClick={(e) => item.onClick?.({ close, closeThen, event: e })}
        sx={
          item.endAction ? { flex: 1, minWidth: 0, width: "auto" } : undefined
        }
      />
    );
    return item.endAction ? (
      <Stack direction="row" sx={{ alignItems: "center" }}>
        {tile}
        {typeof item.endAction === "function"
          ? item.endAction({ closeThen })
          : item.endAction}
      </Stack>
    ) : (
      tile
    );
  }

  if (item.kind === "divider") {
    return <Divider />;
  }

  if (item.kind === "genericItem") {
    return item.builder({ close });
  }

  if (item.kind === "subMenu") {
    return (
      <MenuPopoverSubMenuItem item={item} close={close} closeThen={closeThen} />
    );
  }

  return null;
}

type MenuPopoverProps = {
  open: boolean;
  anchorEl?: HTMLElement | null;
  onClose: () => void;
  items: MenuPopoverItem[];
  menuAriaLabelledBy?: string;
  /** Use a viewport-bounded surface when the available space is very small. */
  compactViewportFallback?: boolean;
  sx?: SxProps;
  anchorOrigin?: PopoverOrigin;
  transformOrigin?: PopoverOrigin;
  anchorReference?: PopoverReference;
  anchorPosition?: PopoverPosition;
  disableScrollLock?: boolean;
};

type SharedProps = Omit<MenuPopoverProps, "open" | "anchorEl" | "onClose">;

export const MenuPopover = ({
  open,
  anchorEl,
  onClose,
  items,
  menuAriaLabelledBy,
  compactViewportFallback = false,
  sx,
  anchorOrigin,
  transformOrigin,
  disableScrollLock = true,
  ...rest
}: MenuPopoverProps) => {
  const menuNavigation = useMenuNavigation(open, onClose);
  const afterClose = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (open) afterClose.current = null;
  }, [open]);
  const closeThen = (action: () => void) => {
    afterClose.current = action;
    onClose();
  };
  const handleClose = (event: React.MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    onClose?.();
  };

  const stopPropagation = (event: React.MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
  };

  return (
    <Popover
      open={open}
      anchorEl={anchorEl}
      onClose={handleClose}
      onMouseDown={stopPropagation}
      disableScrollLock={disableScrollLock}
      anchorOrigin={
        anchorOrigin ?? {
          vertical: "bottom",
          horizontal: "center",
        }
      }
      transformOrigin={
        transformOrigin ?? {
          vertical: "top",
          horizontal: "center",
        }
      }
      slotProps={{
        root: compactViewportFallback
          ? { sx: { containerType: "size" } }
          : undefined,
        paper: {
          sx: [
            chromeMenuPaperSx,
            ...(compactViewportFallback
              ? [
                  {
                    // MUI positions the paper using viewport coordinates; in a
                    // tiny zoomed viewport that can place it outside the window.
                    // Keep it below the desktop title bar and bound the scrollable
                    // surface so every action remains reachable.
                    [crampedPopoverContainerQuery]: {
                      top: "48px !important",
                      left: "16px !important",
                      right: "16px !important",
                      maxWidth: "calc(100% - 32px) !important",
                      maxHeight: "calc(100% - 64px) !important",
                    },
                  },
                ]
              : []),
          ],
        },
        transition: {
          onExited: () => {
            const action = afterClose.current;
            afterClose.current = null;
            action?.();
          },
        },
      }}
      {...rest}
    >
      <Stack
        sx={[...(Array.isArray(sx) ? sx : [sx ?? {}]), keyboardMenuSx]}
        role="menu"
        aria-labelledby={menuAriaLabelledBy}
        ref={menuNavigation.ref}
        data-keyboard-navigation={menuNavigation.keyboardNavigation}
        onKeyDown={menuNavigation.onKeyDown}
        onMouseMove={menuNavigation.onMouseMove}
      >
        {items.map((item) => (
          <Box key={item.id}>
            <MenuPopoverItemRend
              item={item}
              close={onClose}
              closeThen={closeThen}
            />
          </Box>
        ))}
      </Stack>
    </Popover>
  );
};

export type MenuPopoverBuilderArgs = {
  ref: React.RefCallback<HTMLElement | null>;
  isOpen: boolean;
  open: (
    eventOrElement?: React.SyntheticEvent<HTMLElement> | HTMLElement,
  ) => void;
  close: () => void;
};

export type MenuPopoverBuilderProps = SharedProps & {
  children?: (args: MenuPopoverBuilderArgs) => React.ReactNode;
  onOpenChange?: (isOpen: boolean) => void;
};

export const MenuPopoverBuilder = ({
  children,
  items,
  onOpenChange,
  menuAriaLabelledBy,
  ...rest
}: MenuPopoverBuilderProps) => {
  const triggerRef = useRef<HTMLElement | null>(null);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const menuTriggerLabelId = useRef<string | null>(null);
  const generatedTriggerId = useId();
  const isOpen = Boolean(anchorEl);

  const setRefCallback = useCallback((node: HTMLElement | null) => {
    triggerRef.current = node;
  }, []);

  const handleOpen = useCallback(
    (
      eventOrElement?: React.SyntheticEvent<HTMLElement> | HTMLElement,
    ): void => {
      let target: HTMLElement | null = null;
      if (
        eventOrElement &&
        "currentTarget" in eventOrElement &&
        eventOrElement.currentTarget instanceof HTMLElement
      ) {
        target = eventOrElement.currentTarget;
      } else if (eventOrElement instanceof HTMLElement) {
        target = eventOrElement;
      } else {
        target = triggerRef.current;
      }
      if (target) {
        // A menu needs its own accessible name. Reuse an explicit trigger id,
        // or mint one for this trigger so `aria-labelledby` can always point
        // back to the control that opened it.
        if (!target.id) target.id = generatedTriggerId;
        menuTriggerLabelId.current = target.id;
        setAnchorEl(target);
        onOpenChange?.(true);
      }
    },
    [generatedTriggerId, onOpenChange],
  );

  const handleClose = useCallback((): void => {
    setAnchorEl(null);
    onOpenChange?.(false);
  }, [onOpenChange]);

  return (
    <>
      {children?.({
        ref: setRefCallback,
        open: handleOpen,
        isOpen,
        close: handleClose,
      })}
      <MenuPopover
        open={isOpen}
        anchorEl={anchorEl}
        onClose={handleClose}
        items={items}
        menuAriaLabelledBy={
          menuAriaLabelledBy ??
          (isOpen ? (menuTriggerLabelId.current ?? undefined) : undefined)
        }
        {...rest}
      />
    </>
  );
};
