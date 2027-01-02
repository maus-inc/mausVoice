import {
  ROUTE_WARMUP_DELAY_MS,
  useIntentWarmup,
} from "../../hooks/intent-warmup.hooks";
import {
  dashboardRouteLoaders,
  type DashboardRoute,
} from "../../utils/route-prefetch";
import { getVersion } from "@tauri-apps/api/app";
import { useAsyncData } from "../../hooks/async.hooks";
import { Box, List, Stack, Typography } from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import {
  BookMarked,
  CircleHelp,
  History,
  Home,
  MessageSquare,
  Palette,
  Settings,
  type IconNode,
} from "lucide";
import { useMemo } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useLocation, useNavigate } from "react-router-dom";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { hasPendingUpdate } from "../../state/updater.state";
import { useAppStore } from "../../store";
import { springSnappy } from "../../styles/motion";
import { chromeWash, inkSolid, surfaces } from "../../styles/palette";
import {
  hairline,
  insetRim,
  premiumSurface,
  raisedEdge,
} from "../../styles/shadows";
import { getIsAssistantModeEnabled } from "../../utils/assistant-mode.utils";
import { ListTile, type ListTileProps } from "../common/ListTile";
import { MorphNavIcon } from "../common/MorphNavIcon";
import { ScrollArea } from "../common/ScrollArea";
import { UpdateStatusControl } from "./UpdateStatusControl";

const SidebarTile = ({
  path,
  ...props
}: ListTileProps<"li"> & { path: DashboardRoute }) => {
  const location = useLocation();
  const intent = useIntentWarmup(
    dashboardRouteLoaders[path],
    location.key,
    ROUTE_WARMUP_DELAY_MS,
  );
  return <ListTile {...props} shellHandlers={intent} />;
};

const settingsPath = "/dashboard/settings";

type NavItem = {
  label: React.ReactNode;
  path: DashboardRoute;
  icon: IconNode;
};

const isSelectedPath = (pathname: string, path: string): boolean => {
  if (path === "/dashboard") {
    return pathname === "/dashboard";
  }
  return pathname === path || pathname.startsWith(`${path}/`);
};

const sidebarIndicatorSx = (dark: boolean, shadow: string) => ({
  position: "absolute" as const,
  inset: 0,
  borderRadius: 1,
  bgcolor: dark ? surfaces.dark.level2 : inkSolid.base,
  boxShadow: shadow,
  zIndex: 0,
  pointerEvents: "none" as const,
});

const ActiveIndicator = ({
  selected,
  reduced,
  dark,
  shadow,
}: {
  selected: boolean;
  reduced: boolean;
  dark: boolean;
  shadow: string;
}) => {
  if (!selected) return null;
  const sx = sidebarIndicatorSx(dark, shadow);
  return reduced ? (
    <Box sx={sx} />
  ) : (
    <Box
      component={motion.div}
      layoutId="sidebar-active"
      transition={springSnappy}
      sx={sx}
    />
  );
};

const railSx = (dark: boolean) => ({
  alignItems: "stretch" as const,
  height: "100%",
  // Flush against the window's left edge and full height, rounded only where the
  // rail faces the page. Rounding all four corners left a notch against
  // the window frame and made the rail read as a floating card that
  // happened to be clipped, rather than the edge of a plane.
  borderRadius: "0 16px 16px 0",
  // Only the edge that faces content carries a hairline. The other three
  // run into the window frame or into bare canvas, where a 1px line has
  // nothing to separate and reads as an artifact.
  borderRight: dark ? hairline.dark(0.05) : hairline.light(0.05),
  // Same wash as the title bar and the content panel, so all three read as
  // one material standing off the canvas. The rail is not contiguous with
  // the bar: the page header sits between them, so this is shared paint,
  // not one continuous L-shaped surface. The rim catches light along the
  // top edge and `raisedEdge` casts along the one edge that faces content.
  boxShadow: dark
    ? `${insetRim.dark}, ${raisedEdge.dark}`
    : `${insetRim.light}, ${raisedEdge.light}`,
  background: chromeWash,
});

export type DashboardMenuProps = {
  onChoose?: () => void;
};

export const DashboardMenu = ({ onChoose }: DashboardMenuProps) => {
  const version = useAsyncData(getVersion, []);
  const location = useLocation();
  const intl = useIntl();
  const nav = useNavigate();
  const reduceMotion = useReducedMotion();
  const dark = useIsDarkMode();

  const hasUpdate = useAppStore((state) => hasPendingUpdate(state.updater));
  const assistantModeEnabled = useAppStore(getIsAssistantModeEnabled);

  const navItems = useMemo<NavItem[]>(
    () => [
      {
        label: <FormattedMessage defaultMessage="Home" />,
        path: "/dashboard",
        icon: Home,
      },
      {
        label: <FormattedMessage defaultMessage="History" />,
        path: "/dashboard/transcriptions",
        icon: History,
      },
      {
        label: <FormattedMessage defaultMessage="Dictionary" />,
        path: "/dashboard/dictionary",
        icon: BookMarked,
      },
      {
        label: <FormattedMessage defaultMessage="Styles" />,
        path: "/dashboard/styling",
        icon: Palette,
      },
      {
        label: <FormattedMessage defaultMessage="Help" />,
        path: "/dashboard/help",
        icon: CircleHelp,
      },
      ...(assistantModeEnabled
        ? [
            {
              label: <FormattedMessage defaultMessage="Chats" />,
              path: "/dashboard/chats" as const,
              icon: MessageSquare,
            },
          ]
        : []),
    ],
    [assistantModeEnabled],
  );

  const onChooseHandler = (path: string) => {
    onChoose?.();
    nav(path);
  };

  const selectedShadow = dark
    ? premiumSurface.dark.selected
    : premiumSurface.light.selected;

  const indicator = (selected: boolean) => (
    <ActiveIndicator
      selected={selected}
      reduced={Boolean(reduceMotion)}
      dark={dark}
      shadow={selectedShadow}
    />
  );

  const list = (
    <List
      aria-label={intl.formatMessage({ defaultMessage: "Pages" })}
      sx={{ px: 1.5, pb: 2, pt: 0.5 }}
    >
      {navItems.map(({ label, path, icon }) => {
        const selected = isSelectedPath(location.pathname, path);
        return (
          <SidebarTile
            path={path}
            key={path}
            component="li"
            onClick={() => onChooseHandler(path)}
            selected={selected}
            ariaCurrent={selected ? "page" : undefined}
            leading={<MorphNavIcon icon={icon} />}
            title={label}
            disableRipple
            indicator={indicator(selected)}
            sx={{
              mb: 0.5,
              "& .MuiListItemButton-root": {
                "&.Mui-selected": {
                  backgroundColor: "transparent",
                  boxShadow: "none",
                },
                "&.Mui-selected:hover": {
                  backgroundColor: "transparent",
                },
              },
            }}
          />
        );
      })}
    </List>
  );

  const settingsSelected = isSelectedPath(location.pathname, settingsPath);

  return (
    <Stack
      component="nav"
      aria-label={intl.formatMessage({
        defaultMessage: "Dashboard navigation",
      })}
      sx={railSx(dark)}
    >
      <ScrollArea sx={{ flexGrow: 1 }} viewportSx={{ pt: 0.5 }}>
        {list}
      </ScrollArea>
      <Box sx={{ mt: 1, p: 1.5, pt: 0, flexShrink: 0 }}>
        <List
          aria-label={intl.formatMessage({ defaultMessage: "Settings" })}
          disablePadding
        >
          <SidebarTile
            path={settingsPath}
            key={settingsPath}
            component="li"
            onClick={() => onChooseHandler(settingsPath)}
            selected={settingsSelected}
            ariaCurrent={settingsSelected ? "page" : undefined}
            leading={<MorphNavIcon icon={Settings} />}
            title={<FormattedMessage defaultMessage="Settings" />}
            disableRipple
            indicator={indicator(settingsSelected)}
            sx={{
              "& .MuiListItemButton-root": {
                "&.Mui-selected": {
                  backgroundColor: "transparent",
                  boxShadow: "none",
                },
                "&.Mui-selected:hover": {
                  backgroundColor: "transparent",
                },
              },
            }}
          />
        </List>
        {(version.state === "success" || hasUpdate) && (
          <Stack
            direction="row"
            sx={{
              mt: 1,
              px: 2,
              minHeight: 32,
              alignItems: "center",
              gap: 1,
            }}
          >
            {version.state === "success" && (
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  overflowWrap: "anywhere",
                }}
              >{`v${version.data}`}</Typography>
            )}
            {hasUpdate && (
              <Box sx={{ ml: "auto", display: "flex" }}>
                <UpdateStatusControl />
              </Box>
            )}
          </Stack>
        )}
      </Box>
    </Stack>
  );
};
