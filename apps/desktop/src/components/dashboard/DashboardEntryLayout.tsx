import { Box, Container, Stack, type ContainerProps } from "@mui/material";
import { useRef } from "react";
import { collapsingHeaderDisabledQuery } from "../../styles/motion";
import {
  HeaderBandEdge,
  headerBandSurface,
  useHeaderBandEdge,
} from "../common/HeaderBandEdge";

export type DashboardEntryLayoutProps = {
  children: React.ReactNode;
  /**
   * Kept in view while the page scrolls, as a sticky band with the shared soft
   * grained edge under it. Home scrolls in the dashboard shell's content box
   * rather than opening its own pane, so the band is where the page header's
   * lower boundary lives.
   */
  header?: React.ReactNode;
  maxWidth?: ContainerProps["maxWidth"];
};
export const DashboardEntryLayout = ({
  children,
  header,
  maxWidth = "sm",
}: DashboardEntryLayoutProps) => {
  const bandRef = useRef<HTMLDivElement>(null);
  useHeaderBandEdge(bandRef);

  return (
    <Stack
      sx={{
        flexGrow: 1,
        minHeight: 0,
      }}
    >
      {header ? (
        <Box
          ref={bandRef}
          data-entry-header-band=""
          sx={(theme) => ({
            // The shell's canvas is `level0`, so the band sits on the same
            // tier or it reads as an off-colour seam over the page.
            backgroundColor: headerBandSurface(theme),
            position: "sticky",
            top: 0,
            zIndex: theme.zIndex.appBar,
            // Deliberately not `overflow: hidden`. The band's own contents are
            // clipped by the box below, which leaves the soft edge free to
            // paint over the body it is dissolving.
            overflowAnchor: "none",
            // A band this tall would cover every focusable row in a short
            // window, so it scrolls away instead of sticking over them.
            [`@media ${collapsingHeaderDisabledQuery}`]: {
              position: "relative",
            },
          })}
        >
          <Box sx={{ overflow: "hidden", overflowAnchor: "none" }}>
            <Container maxWidth={maxWidth} sx={{ pt: 1 }}>
              {header}
            </Container>
          </Box>
          <HeaderBandEdge />
        </Box>
      ) : null}
      <Container
        maxWidth={maxWidth}
        sx={{
          display: "flex",
          flexDirection: "column",
          pt: 1,
          pb: 8,
        }}
      >
        {children}
      </Container>
    </Stack>
  );
};
