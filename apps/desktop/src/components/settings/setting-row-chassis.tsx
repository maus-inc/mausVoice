import { Box, Typography, type Theme } from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import type { ReactNode } from "react";
import { cssTransition } from "../../styles/motion";
import { premiumSurface } from "../../styles/shadows";

/**
 * The chassis every row on the settings surface is built from.
 *
 * These are typed as style *objects* rather than `SxProps`: an `SxProps`-typed
 * value is the whole union — a bare object, a callback, or an array of either —
 * and TypeScript cannot narrow a value imported from another module into the
 * array form `sx={[a, b]}` needs. Every consumer composes these into an array,
 * so the object form is the one contract that fits them all.
 *
 * A row is one shape: a label column that takes the remaining width and a
 * control column that holds whatever the row reports or offers. Keeping the
 * shape here rather than inside one row component is what lets an anchored
 * settings row and an unanchored summary row line up in the same card without
 * copying numbers.
 */

/** The border a settings card draws, in pixels. */
const settingsCardBorderWidth = 1;

/** The horizontal inset a row takes inside its card, in theme spacing units. */
const settingsRowInset = 2;

/** The gap between a row's leading mark and the words beside it, in spacing units. */
const settingsRowLabelGap = 2;

/** The distance from the card's outside edge to the row's content edge. */
export const settingsCardContentInset = (theme: Theme): string =>
  `calc(${theme.spacing(settingsRowInset)} + ${settingsCardBorderWidth}px)`;

/**
 * The width of a row's leading slot, in pixels.
 *
 * Fixed rather than sized to the glyph inside it. An icon is what says a row
 * opens or leaves, and only some rows have one. A row that sized its own slot
 * would start its label on a different column from the row above it, which is
 * exactly what the label column exists to prevent.
 *
 * Not exported: the only reader is the floor below, and a second caller would
 * need the floor rather than the raw slot to land on the same column.
 */
const settingsRowLeadingSlotWidth = 24;

export const rowSx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  width: "100%",
  minHeight: 56,
  px: settingsRowInset,
  py: 1.25,
  m: 0,
  border: 0,
  background: "none",
  font: "inherit",
  color: "inherit",
  textAlign: "left",
  textDecoration: "none",
};

/** Which of the two card surfaces a group draws. */
export type SettingsCardSurface = "raised" | "flat";

const settingsCardOutlineSx: SystemStyleObject<Theme> = {
  border: `${settingsCardBorderWidth}px solid`,
  borderColor: "divider",
  borderRadius: 1,
  overflow: "hidden",
  "& > * + *": {
    borderTop: `${settingsCardBorderWidth}px solid`,
    borderColor: "divider",
  },
};

/**
 * The card a group of settings sits in on a page, and the card a search result
 * panel draws.
 *
 * One declaration for both: a search result is a settings row under a heading,
 * and it used to be drawn by hand with a radius from the large-dialog step,
 * which made the same surface change its shape depending on how you reached
 * it. Sharing the card is what keeps the two from drifting apart again.
 */
export const settingsCardSx = (theme: Theme): SystemStyleObject<Theme> => ({
  ...settingsCardOutlineSx,
  bgcolor: "level1",
  boxShadow: premiumSurface.light.rest,
  ...theme.applyStyles("dark", { boxShadow: premiumSurface.dark.rest }),
});

/**
 * The same card inside a floating surface, where it is an outline rather than
 * a plate.
 *
 * A dialog already carries the elevation: `premiumSurface.hover`, its hairline
 * and the scrim behind it. A group that repeats the inset rim and the cast in
 * that picture stacks a second light source inside the first, which is what
 * makes a settings page dropped into a modal read as raised cards on a raised
 * card. So the face stays the dialog's own paper, the hairline carries the
 * edge, and the group is read as one region of the dialog rather than as an
 * object resting on it.
 */
export const settingsCardFlatSx = (theme: Theme): SystemStyleObject<Theme> => ({
  ...settingsCardOutlineSx,
  bgcolor: theme.vars?.palette?.background?.paper ?? "background.paper",
});

export const interactiveSx: SystemStyleObject<Theme> = {
  cursor: "pointer",
  transition: cssTransition("background-color"),
  "& .setting-row-action": {
    transition: cssTransition("background-color"),
  },
  "&:hover": { backgroundColor: "action.hover" },
  "&:hover .setting-row-action": { backgroundColor: "action.selected" },
  "&:active": { backgroundColor: "action.selected" },
  "&:disabled": { cursor: "not-allowed", opacity: 0.5 },
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "primary.main",
    outlineOffset: -2,
  },
};

/** Shared control column: one width, right aligned, for every row. */
export const controlColumnSx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 1,
  // Kept clear of the label column on top of the row's own gap. A control has
  // an outline of its own, and a segmented track that starts a word away from
  // the description beside it reads as one crowded block rather than as a
  // label and the thing it sets.
  pl: 1,
  flexShrink: 0,
  width: { xs: "auto", md: 240 },
  maxWidth: "60%",
};

/**
 * The control column for a row whose control is wider than the shared width.
 *
 * The fixed 240px above is right for a settings page, where values line up down
 * a long list, but it is a *column* width, not a budget for what a control may
 * draw: a segmented control holds as many options as the setting has, in
 * whatever language the person is reading, and one that does not fit is clipped
 * mid-word rather than wrapped. So a control sizes to its content, and the label
 * column — which can wrap — gives up the difference. Values and controls are
 * both right aligned, so the edge they share still lines up either way.
 */
export const contentControlColumnSx: SystemStyleObject<Theme> = {
  ...controlColumnSx,
  width: "auto",
  // The cap is the label's floor: a value that grows eats the label beside it,
  // and the ellipsis on the value says so. A control is not a value — it is as
  // wide as its options and no wider, because the text inside it cannot be
  // shortened — so there the cap only ever cuts a control in half, which is the
  // clipping this column exists to stop. The floor still matters where the row
  // has nothing to spare, which is why the cap stays on the narrowest sizes.
  maxWidth: { xs: "60%", sm: "none" },
};

/**
 * The size and stroke every settings glyph is drawn at.
 *
 * Spread it into the lucide icon rather than typing a size per row: a card holds
 * icons from several groups, and one row at 20px beside one at 24px reads as two
 * icon sets. Third-party provider marks are the exception, since a mark is
 * fitted into its own square and carries no stroke.
 */
export const settingGlyphProps = { size: 22, strokeWidth: 1.9 } as const;

/**
 * The width a row reserves before its title, mark or no mark.
 *
 * Every row draws its mark through `SettingRowLabel`, whose lane has this as a
 * floor, so a page row and an overview row whose marks are the same size must
 * land their titles on the same column. They did not while the floor was the
 * glyph size in one component and this slot in the other: the summary rows
 * started their words 2px left of every page below them, which reads as a
 * wobble rather than as a decision.
 */
export const settingsRowLeadingSlotFloor = Math.max(
  settingGlyphProps.size,
  settingsRowLeadingSlotWidth,
);

/**
 * The one glyph that is not a row's leading mark: the magnifier inside the
 * settings search field.
 *
 * It sits inside an input at the same stroke and a smaller size, so it is a
 * second entry in the same vocabulary rather than a per-call literal. Written
 * here instead of next to the field so the two sizes are read together and a
 * change to the stroke cannot land on only one of them.
 */
export const settingSearchGlyphProps = {
  size: 16,
  strokeWidth: settingGlyphProps.strokeWidth,
} as const;

/**
 * A glyph on a control that cannot be used right now.
 *
 * MUI's icons took a `color="disabled"` prop, and lucide has no colour of its own,
 * so dropping the prop left four hotkey controls drawing at full contrast beside
 * their disabled labels. The tone lives here rather than at each call site so the
 * next disabled glyph reads one name instead of a literal per file.
 */
export const settingDisabledGlyphProps = {
  ...settingGlyphProps,
  style: { color: "var(--app-palette-action-disabled)" },
} as const;

/**
 * The one lane a row's leading mark sits in.
 *
 * A glyph names the kind of thing a row controls, so it is part of the row's
 * shape rather than decoration on it. The lane's width has a floor at the shared
 * glyph size, so every glyph is 22px and the titles share one edge.
 *
 * The floor is a `minWidth`, not a `width`. A fixed lane centres whatever is
 * wider than it, and the identity row leads with a 48px avatar: centred in 22px
 * it reached 13px into the 16px gutter, leaving 3px of air against its own
 * title and 3px from the card edge, which reads as a crammed row. A minimum lets
 * that one mark take a lane of its own, keeping both gutters at 16px and paying
 * only the honest cost of a 48px avatar, which is that its title starts 26px
 * right of the rows below it.
 */
const leadingGlyphSx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  flexShrink: 0,
  // A floor, not a width. Every glyph is 22px, so the lane measures the
  // reserved slot and the titles share one edge; the one mark wider than that,
  // the identity row's avatar, widens its own lane instead of being centred
  // through both of its neighbours. Centred in a fixed 22px box a 48px picture
  // reached 13px into the 16px gap, left 3px of air against its title, and
  // pushed its own left edge 13px outside the lane every other mark starts on.
  minWidth: settingsRowLeadingSlotFloor,
  height: settingGlyphProps.size,
  color: "text.secondary",
  // A flex item shrinks by default, so without this the wider avatar would be
  // squeezed to the floor and the face cropped.
  "& > *": { flexShrink: 0 },
};

/** A destructive row's glyph, in the palette's destructive colour. */
const dangerGlyphSx: SystemStyleObject<Theme> = { color: "error.main" };

/** The label block: the glyph lane, then the row's own text column. */
const settingRowLabelSx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  gap: settingsRowLabelGap,
  flexGrow: 1,
  minWidth: 0,
  // The identity row's avatar is wider than the glyph lane and is meant to
  // overhang it. Clipping here would crop the picture, so the label block keeps
  // its own overflow visible and the lane's fixed width does the aligning.
  overflow: "visible",
};

export type SettingIconTone = "secondary" | "danger";

/**
 * The label half of a row: the glyph lane, then the title and description.
 *
 * It is one element so that the wrap a wide control needs moves the whole label
 * as a block. Left as siblings, the glyph would stay behind on the control's
 * line while its own text moved below, which is the alignment the icon lane
 * exists to prevent. The `component` follows the host row's content model:
 * phrasing inside the label and button rows, a block inside a static row.
 */
export const SettingRowLabel = ({
  icon,
  iconTone = "secondary",
  rootComponent = "span",
  children,
}: {
  icon?: ReactNode;
  iconTone?: SettingIconTone;
  rootComponent?: "span" | "div";
  children: ReactNode;
}) => (
  <Box
    component={rootComponent}
    className="setting-row-label"
    sx={settingRowLabelSx}
  >
    {/* A row with no mark keeps the card's own inset rather than reserving an
        empty lane for one: the lane is where a glyph sits, and 40px of gutter
        with nothing in it reads as a mistake rather than as a column. The
        summary rows on the Overview are the case this serves — they lead with
        the key itself, not with a picture of what the key does. */}
    {icon && (
      <Box
        component="span"
        aria-hidden
        sx={[leadingGlyphSx, ...(iconTone === "danger" ? [dangerGlyphSx] : [])]}
      >
        {icon}
      </Box>
    )}
    {children}
  </Box>
);

/**
 * The control column for a row whose only trailing thing is the glyph that says
 * the row goes somewhere.
 *
 * The fixed column above is a *value* column: it is what keeps reported values
 * on one line down a page. A chevron is not a value, and holding the whole
 * column for one was taking the width away from the label. In the default
 * window a two-sentence description wrapped every six words while a third of
 * the row stayed empty beside it. Sizing the column to the glyph gives that
 * width back, and the glyph still lands on the card's content edge, because
 * the label column takes whatever is left.
 */
export const trailingGlyphColumnSx: SystemStyleObject<Theme> = {
  ...controlColumnSx,
  width: "auto",
  maxWidth: "none",
};

const labelColumnSx: SystemStyleObject<Theme> = {
  flexGrow: 1,
  minWidth: 0,
};

export const SettingRowText = ({
  subtitle,
  title,
  description,
  titleId,
  descriptionId,
  rootComponent = "span",
  titleHeadingLevel,
}: {
  /**
   * What the row's subject is, above it: "AI transcription" over the model that
   * answers it.
   *
   * A summary of a setting on another page has to say both which thing it is
   * about and which one is chosen, and the thing it is about is not the row's
   * value — it is the shape of the answer. The word goes above in small muted
   * type so the eye lands on the answer first and reads the label only when it
   * needs to, which is the opposite of what a row's title would do with it.
   */
  subtitle?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /**
   * Ids exist so a row that owns a control can point the control at its own
   * label. A row that is itself the control is named by its contents, so it
   * passes neither.
   */
  titleId?: string;
  descriptionId?: string;
  /**
   * `div` for a row that is already a block, `span` for a row that is a
   * button, where only phrasing content is valid.
   */
  rootComponent?: "span" | "div";
  /**
   * Renders the title as a native heading element. Used where the settings
   * document outline needs this row named, rather than a `role="heading"` span.
   */
  titleHeadingLevel?: 2 | 3 | 4 | 5 | 6;
}) => (
  <Box
    component={rootComponent}
    className="setting-row-label"
    sx={{ ...labelColumnSx, display: "block" }}
  >
    {subtitle && (
      <Typography
        variant="caption"
        component="span"
        sx={{ display: "block", color: "text.secondary", lineHeight: 1.4 }}
      >
        {subtitle}
      </Typography>
    )}
    <Typography
      id={titleId}
      component={titleHeadingLevel ? `h${titleHeadingLevel}` : "span"}
      variant="body1"
      sx={{
        display: "block",
        fontWeight: 600,
        ...(subtitle ? { lineHeight: 1.4, overflowWrap: "anywhere" } : {}),
      }}
    >
      {title}
    </Typography>
    {description && (
      <Typography
        id={descriptionId}
        component="span"
        variant="body2"
        sx={{
          display: "block",
          color: "text.secondary",
          mt: 0.25,
          // The same measure the page and group descriptions take, so a long
          // explanation wraps at a readable line instead of running the width
          // of a wide card.
          maxWidth: "72ch",
          // A description can carry a name the user typed, and one unbroken
          // token has no space to wrap at, so it paints over the control beside
          // the row instead of moving to a second line.
          overflowWrap: "break-word",
        }}
      >
        {description}
      </Typography>
    )}
  </Box>
);

/**
 * A trailing glyph, tinted by the row rather than by the icon library.
 *
 * lucide draws in `currentColor`, so the colour rides the wrapper and matches
 * the app's one icon family (stroke 1.9) instead of an icon component's own
 * colour prop.
 */
export const TrailingGlyph = ({ children }: { children: ReactNode }) => (
  <Box
    component="span"
    sx={{ display: "flex", alignItems: "center", color: "text.secondary" }}
  >
    {children}
  </Box>
);

/**
 * A row's reported value: one line, ellipsised, right aligned before whatever
 * follows it.
 *
 * The row that owns a setting and the summary row that reports one from another
 * page carried identical copies of this — same variant, same three truncation
 * properties — so a change to how a value reads had to be made twice or it
 * landed in one surface only.
 */
export const SettingRowValue = ({
  value,
  tone = "secondary",
}: {
  value?: ReactNode;
  /**
   * `primary` for a row whose value is the thing the row is about, such as the
   * phrase a disclosure edits, rather than a setting reported from elsewhere.
   */
  tone?: "primary" | "secondary";
}) =>
  value == null ? null : (
    <Typography
      variant="body2"
      sx={{
        color: tone === "primary" ? "text.primary" : "text.secondary",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {value}
    </Typography>
  );
