import type { SxProps, Theme } from "@mui/material";
import type { MenuProps as MuiMenuProps } from "@mui/material/Menu";
import type { SystemStyleObject } from "@mui/system";
import { OVERLAY_RADIUS } from "../../styles/overlay";
import { activeRowSx } from "../../styles/selection";
import { hairline, premiumSurface } from "../../styles/shadows";

/**
 * Vertical space reserved outside an open menu: the 40px title bar plus the
 * dialog margins and padding a picker usually opens inside. Keeping it in one
 * named constant stops the two paper variants from drifting apart.
 */
const MENU_VIEWPORT_INSET = 96;

/**
 * Menu paper radius.
 *
 * The rung now lives in `styles/overlay.ts` with the rest of the ladder. It is a
 * length rather than a bare number on purpose: a number handed to a themed `sx`
 * `borderRadius` is multiplied by the shape scale, which is how the old
 * `borderRadius: 1.5` here rendered the paper at 21px around 14px rows.
 */
export const CHROME_MENU_RADIUS = OVERLAY_RADIUS.menu;

/**
 * Stacking layer for a menu and its portal wrapper.
 *
 * Above MUI's modal layer (1300), but below its snackbar layer (1400), so a
 * context menu opened from a standard dialog stays above it without competing
 * with notifications. The paper and its portal wrapper share this value; a
 * child cannot escape the stacking context created by the wrapper.
 */
export const CHROME_MENU_Z_INDEX = 1399;

/**
 * Focus ring width for a menu surface.
 *
 * A menu draws its ring as an `outline` rather than a shadow, because the paper
 * clips its children and a shadow ring would be cut off by that clip. Two pixels
 * matches the ring width the rest of the app uses for focus-visible. It is a
 * length here rather than a bare number for the usual reason: an outline is not
 * multiplied, but keeping the unit explicit stops the next reader wondering.
 */
export const CHROME_MENU_FOCUS_RING = "2px";

/** Watermelon dropdown paper: hairline + rest lift, not hover-stage chrome. */
const chromeMenuPaperStyles = (theme: Theme): SystemStyleObject<Theme> => ({
  borderRadius: CHROME_MENU_RADIUS,
  py: 0.5,
  mt: 0.5,
  // Every chrome menu bounds itself and scrolls. Without a maxHeight the
  // language paper ran past the window's bottom edge and clipped mid-row;
  // the horizontal axis stays hidden so the rounded corners still clip the
  // content, and `auto` on the vertical axis gives the paper a themed
  // scrollbar only when it actually overflows.
  maxHeight: `min(400px, calc(100vh - ${MENU_VIEWPORT_INSET}px))`,
  overflowX: "hidden",
  overflowY: "auto",
  border: hairline.light(0.06),
  boxShadow: premiumSurface.light.rest,
  backgroundColor: "background.paper",
  ...theme.applyStyles("dark", {
    border: hairline.dark(0.05),
    boxShadow: premiumSurface.dark.rest,
  }),
});

export const chromeMenuPaperSx = chromeMenuPaperStyles;

const chromeStyleSelectMenuPaperSx: SxProps<Theme> = (theme) => ({
  ...chromeMenuPaperStyles(theme),
  maxHeight: `min(360px, calc(100vh - ${MENU_VIEWPORT_INSET}px))`,
});

/**
 * Compact picker row: 14px type on a 4px rhythm lands in DESIGN.md's dense
 * 32-36px row band, matching the Attio/Linear-class pickers this chrome was
 * measured against. Symmetric radius, no stripes.
 */
const chromeMenuItemSx = {
  borderRadius: CHROME_MENU_RADIUS,
  mx: 0.5,
  my: 0.25,
  py: 0.75,
  fontSize: "0.875rem",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 1,
} as const;

export const chromeSelectMenuItemSx = {
  ...chromeMenuItemSx,
  ...activeRowSx,
  "&.Mui-selected": {
    fontWeight: 600,
  },
} as const;

export const selectedOptionLabel = <Option>(
  value: string,
  options: readonly Option[],
  idOf: (option: Option) => string,
  labelOf: (option: Option) => string,
): string => {
  const match = options.find((option) => idOf(option) === value);
  return match ? labelOf(match) : "";
};

export const chromeSelectMenuProps = {
  slotProps: {
    paper: {
      sx: chromeMenuPaperSx,
    },
  },
} as const;

/**
 * MUI Select applies `labelId` to both its combobox and popup listbox, but an
 * `aria-label` on the Select names only the combobox. Mirror that same
 * localized purpose on the listbox, preserving the caller's paper and other
 * menu settings.
 */
export const withSelectListboxLabel = (
  menuProps: Partial<MuiMenuProps>,
  accessibleName: string,
): Partial<MuiMenuProps> => {
  const listSlotProps = menuProps.slotProps?.list;
  return {
    ...menuProps,
    slotProps: {
      ...menuProps.slotProps,
      list:
        typeof listSlotProps === "function"
          ? (ownerState) => ({
              ...listSlotProps(ownerState),
              "aria-label": accessibleName,
            })
          : {
              ...listSlotProps,
              "aria-label": accessibleName,
            },
    },
  };
};

export const chromeStyleSelectMenuProps = {
  slotProps: {
    paper: {
      sx: chromeStyleSelectMenuPaperSx,
    },
  },
} as const;

/**
 * A large dialog's paper, the second rung of the dialog radius ladder.
 *
 * DESIGN.md keeps two dialog sizes apart by corner: 14 for a standard dialog,
 * 28 for a large one. The value is derived from the shape token and formatted
 * as a length, so it stays tied to the ladder. A bare `2` here would have been
 * read as a scale multiple and rendered 28px by accident, and `1.5` rendered
 * 21px, which is how the menu paper drifted off the ladder.
 */
export const chromeDialogPaperSx: SxProps<Theme> = (theme) => ({
  borderRadius: `${Number(theme.shape.borderRadius) * 2}px`,
});
