import { Box, Tab, Tabs, type Theme } from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import { SyntheticEvent, useId } from "react";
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

const tabSx = (theme: Theme) => ({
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
  // The theme's global `:focus-visible` ring is a single-class rule, and MUI's
  // own tab rule outranks it, so a tab reached by Tab was drawing no ring at
  // all. Restated here at the specificity that wins, in the brand accent the
  // design document names for focus.
  // The track clips its children, so an outward ring survives as two
  // crescents; an inset one is painted under the selected tab's own white
  // indicator. A ring drawn on a layered pseudo-element clears both.
  "&:focus-visible::after": {
    content: '""',
    position: "absolute",
    inset: 0,
    borderRadius: 1.5,
    border: `2px solid ${theme.vars.palette.text.primary}`,
    pointerEvents: "none",
    zIndex: 2,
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
            sx={tabSx}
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
