import { Box, Tab, Tabs, useTheme } from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import { SyntheticEvent, useId } from "react";
import { accent } from "../../styles/palette";
import { springSnappy } from "../../styles/motion";

export type SegmentedControlOption<Value extends string> = {
  value: Value;
  label: string;
  disabled?: boolean;
};

export type SegmentedControlAlign = "start" | "center";

export type SegmentedControlProps<Value extends string> = {
  value: Value;
  options: SegmentedControlOption<Value>[];
  onChange: (value: Value) => void;
  ariaLabel?: string;
  allowReselect?: boolean;
  /**
   * Horizontal placement of the track within its flex-column container.
   * Defaults to `start` so existing call sites are unaffected; `center` centres
   * the track alone and leaves full-width siblings below it untouched.
   */
  align?: SegmentedControlAlign;
};

const activeIndicatorSx = {
  position: "absolute",
  inset: 0,
  borderRadius: 1.5,
  bgcolor: "background.paper",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.7)",
  zIndex: 0,
  pointerEvents: "none",
} as const;

const activeIndicatorDarkSx = (theme: {
  applyStyles: (
    scheme: "dark",
    styles: { boxShadow: string },
  ) => Record<string, unknown>;
}) =>
  theme.applyStyles("dark", {
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06)",
  });

const tabSx = (theme: {
  applyStyles: (
    scheme: "dark",
    styles: Record<string, unknown>,
  ) => Record<string, unknown>;
}) => ({
  textTransform: "none",
  minHeight: "unset",
  minWidth: 0,
  // MUI tabs do not shrink by default, which clips longer translations when
  // the track reaches its container's width. Let labels wrap instead.
  flexShrink: 1,
  overflowWrap: "anywhere",
  py: 1.25,
  px: 2.5,
  borderRadius: 1.5,
  fontWeight: 600,
  color: "text.secondary",
  position: "relative",
  "&.Mui-selected": {
    color: "text.primary",
  },
  // MUI's own tab rule outranks the theme's single-class focus ring, so a tab
  // reached by Tab drew nothing. The ring cannot be an outline either: the
  // track clips its children, so an outward one survives as two crescents and
  // an inset one hides under the selected tab's indicator. Hence a layered
  // pseudo-element, at the specificity that wins.
  "&:focus-visible::after": {
    content: '""',
    position: "absolute",
    inset: 0,
    // Follows the tab's own radius, so the ring cannot drift from it.
    borderRadius: "inherit",
    border: "2px solid",
    // The chrome accent, the same tint `theme.ts` gives every other focus ring.
    // It is a literal rather than a token key because the accent is the one
    // palette entry with an alpha and a per-scheme pair, and a token key cannot
    // carry either. This element is also outside the theme's own focus rule, so
    // nothing else supplies it here.
    borderColor: `rgba(${accent.light.rgb}, 0.7)`,
    pointerEvents: "none",
    zIndex: 2,
    ...theme.applyStyles("dark", {
      borderColor: `rgba(${accent.dark.rgb}, 0.75)`,
    }),
  },
  "@media (hover: hover)": {
    "&:hover:not(.Mui-selected)": {
      color: "text.primary",
      bgcolor: "action.hover",
    },
  },
});

export const SegmentedControl = <Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  allowReselect = false,
  align = "start",
}: SegmentedControlProps<Value>) => {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  // Scoped per control instance so multiple SegmentedControls on one page
  // don't share a layout animation.
  const layoutId = `segmented-active-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const activeIndexCandidate = options.findIndex(
    (option) => option.value === value && !option.disabled,
  );
  const fallbackIndex = options.findIndex((option) => !option.disabled);
  const activeIndex =
    activeIndexCandidate >= 0
      ? activeIndexCandidate
      : Math.max(0, fallbackIndex);

  const handleChange = (_event: SyntheticEvent, index: number) => {
    const option = options[index];
    if (!option) {
      return;
    }

    if (option.disabled) {
      return;
    }

    if (option.value !== value) {
      onChange(option.value);
    }
  };

  const activeIndicator = (isActive: boolean) => {
    if (!isActive) {
      return null;
    }

    // Static fallback for reduced motion, matching the sidebar implementation.
    if (reduceMotion) {
      return <Box sx={[activeIndicatorSx, activeIndicatorDarkSx]} />;
    }

    // Shared-layout highlight: the selected-tab background slides between
    // tabs with the same spring used by the sidebar navigation.
    return (
      <Box
        component={motion.div}
        layoutId={layoutId}
        transition={springSnappy}
        sx={[activeIndicatorSx, activeIndicatorDarkSx]}
      />
    );
  };

  return (
    <Box
      sx={{
        display: "inline-flex",
        // Overrides the parent Stack's `alignItems`, so the track can centre
        // without the full-width controls beneath it following along.
        alignSelf: align === "center" ? "center" : "flex-start",
        bgcolor: "action.hover",
        borderRadius: 2,
        p: 0.5,
        border: 1,
        borderColor: "divider",
        maxWidth: "100%",
      }}
    >
      <Tabs
        value={activeIndex}
        onChange={handleChange}
        aria-label={ariaLabel}
        sx={{
          minHeight: "unset",
          "& .MuiTabs-indicator": {
            display: "none",
          },
        }}
      >
        {options.map((option, index) => (
          <Tab
            key={option.value}
            label={
              <>
                <Box sx={{ position: "relative", zIndex: 1 }}>
                  {option.label}
                </Box>
                {activeIndicator(index === activeIndex)}
              </>
            }
            sx={tabSx(theme)}
            onClick={
              allowReselect && option.value === value && !option.disabled
                ? () => onChange(option.value)
                : undefined
            }
            disabled={option.disabled}
          />
        ))}
      </Tabs>
    </Box>
  );
};
