import { MetalChrome } from "../common/MetalChrome";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import {
  IconButton,
  Menu,
  MenuItem,
  Stack,
  Typography,
  useColorScheme,
} from "@mui/material";
import {
  Monitor as MonitorNode,
  Moon as MoonNode,
  Sun as SunNode,
  type IconNode,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { useCallback, useId, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { changeThemeScheme } from "../../utils/theme-transition.utils";
import { cssTransition } from "../../styles/motion";
import { crampedPopoverContainerQuery } from "../../styles/viewport";
import { OVERLAY_RADIUS } from "../../styles/overlay";

type ThemeChoice = "light" | "dark" | "system";

function getMorphIcon(choice: ThemeChoice): IconNode {
  if (choice === "dark") return MoonNode;
  if (choice === "light") return SunNode;
  return MonitorNode;
}

const menuItemSx = {
  py: 1,
  px: 1.5,
  borderRadius: OVERLAY_RADIUS.menu,
  mx: 0.5,
  my: 0.25,
  gap: 1.25,
  "&.Mui-selected": {
    backgroundColor: "action.selected",
  },
} as const;

const themeChoiceItems = ({
  activeChoice,
  onSelect,
}: {
  activeChoice: ThemeChoice;
  onSelect: (choice: ThemeChoice, event: React.MouseEvent<HTMLElement>) => void;
}) => [
  <MenuItem
    key="light"
    onClick={(event) => onSelect("light", event)}
    selected={activeChoice === "light"}
    role="menuitemradio"
    aria-checked={activeChoice === "light"}
    sx={menuItemSx}
  >
    <Stack
      direction="row"
      spacing={1.25}
      sx={{
        alignItems: "center",
        flex: 1,
      }}
    >
      <Sun size={16} strokeWidth={1.9} />
      <Typography
        variant="body2"
        sx={{
          fontWeight: 500,
        }}
      >
        <FormattedMessage defaultMessage="Light" />
      </Typography>
    </Stack>
    {activeChoice === "light" && <Check size={16} strokeWidth={1.9} />}
  </MenuItem>,
  <MenuItem
    key="dark"
    onClick={(event) => onSelect("dark", event)}
    selected={activeChoice === "dark"}
    role="menuitemradio"
    aria-checked={activeChoice === "dark"}
    sx={menuItemSx}
  >
    <Stack
      direction="row"
      spacing={1.25}
      sx={{
        alignItems: "center",
        flex: 1,
      }}
    >
      <Moon size={16} strokeWidth={1.9} />
      <Typography
        variant="body2"
        sx={{
          fontWeight: 500,
        }}
      >
        <FormattedMessage defaultMessage="Dark" />
      </Typography>
    </Stack>
    {activeChoice === "dark" && <Check size={16} strokeWidth={1.9} />}
  </MenuItem>,
  <MenuItem
    key="system"
    onClick={(event) => onSelect("system", event)}
    selected={activeChoice === "system"}
    role="menuitemradio"
    aria-checked={activeChoice === "system"}
    sx={menuItemSx}
  >
    <Stack
      direction="row"
      spacing={1.25}
      sx={{
        alignItems: "center",
        flex: 1,
      }}
    >
      <Monitor size={16} strokeWidth={1.9} />
      <Typography
        variant="body2"
        sx={{
          fontWeight: 500,
        }}
      >
        <FormattedMessage defaultMessage="System" />
      </Typography>
    </Stack>
    {activeChoice === "system" && <Check size={16} strokeWidth={1.9} />}
  </MenuItem>,
];

export const ThemeModeToggle = () => {
  const { mode, setMode } = useColorScheme();
  const intl = useIntl();
  const triggerId = useId();
  const menuId = useId();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const open = Boolean(anchorEl);

  const handleOpen = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    setAnchorEl(e.currentTarget);
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handleSelect = useCallback(
    (choice: ThemeChoice, event: React.MouseEvent<HTMLElement>) => {
      // A keyboard activation reports detail 0. DESIGN.md says keyboard-invoked
      // actions never animate, so only pointer choices crossfade.
      changeThemeScheme(() => setMode(choice), {
        animate: event.detail !== 0,
      });
      handleClose();
    },
    [setMode, handleClose],
  );

  const activeChoice: ThemeChoice =
    mode === "light" || mode === "dark" || mode === "system" ? mode : "system";

  const morphIcon = useMemo(() => getMorphIcon(activeChoice), [activeChoice]);

  const ariaLabel = intl.formatMessage({
    defaultMessage: "Theme settings",
  });
  const choiceLabels: Record<ThemeChoice, string> = {
    light: intl.formatMessage({ defaultMessage: "Light" }),
    dark: intl.formatMessage({ defaultMessage: "Dark" }),
    system: intl.formatMessage({ defaultMessage: "System" }),
  };
  const choiceLabel = choiceLabels[activeChoice];
  const tooltipTitle = intl.formatMessage(
    { defaultMessage: "Theme: {mode}" },
    { mode: choiceLabel },
  );

  return (
    <>
      <MetalChrome variant="circle">
        <IconButton
          id={triggerId}
          onClick={handleOpen}
          aria-label={ariaLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          size="small"
          title={tooltipTitle}
          sx={{
            width: 28,
            height: 28,
            borderRadius: 1.5,
            color: "text.secondary",
            // Motion per DESIGN.md: 120-180ms ease-out, no spring-bounce on tools.
            transition: [
              cssTransition("background-color"),
              cssTransition("color"),
              cssTransition("transform"),
            ].join(", "),
            "&:hover": {
              backgroundColor: "action.hover",
              color: "text.primary",
            },
            "&:active": { transform: "scale(0.96)" },
          }}
        >
          {/*
          `snappy` is the least bouncy MorphIcon spring, which keeps the icon
          transition in line with the "no spring-bounce on a tool" motion rule.
        */}
          <MorphIcon
            icon={morphIcon}
            size={18}
            strokeWidth={1.9}
            spring="snappy"
          />
        </IconButton>
      </MetalChrome>
      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        slotProps={{
          root: { sx: { containerType: "size" } },
          list: { id: menuId, "aria-labelledby": triggerId },
          paper: {
            sx: {
              minWidth: 140,
              mt: 0.5,
              borderRadius: OVERLAY_RADIUS.menu,
              [crampedPopoverContainerQuery]: {
                top: "24px !important",
                left: "16px !important",
                right: "16px !important",
                minWidth: 0,
                maxWidth: "calc(100% - 32px) !important",
                maxHeight: "calc(100% - 48px) !important",
              },
            },
          },
        }}
      >
        {themeChoiceItems({ activeChoice, onSelect: handleSelect })}
      </Menu>
    </>
  );
};
