import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Typography,
} from "@mui/material";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import type { CustomStreamingAuth } from "@maus-inc/types";

export const section = (
  format: (copy: string) => string,
  title: string,
  description: string,
  children: ReactNode,
  defaultExpanded = false,
) => (
  <Accordion
    disableGutters
    key={title}
    defaultExpanded={defaultExpanded}
    sx={{
      width: "100%",
      minWidth: 0,
      backgroundColor: "transparent",
      backgroundImage: "none",
      boxShadow: "none !important",
      border: "0 !important",
      borderBottom: (theme) =>
        `1px solid ${theme.vars?.palette.divider ?? theme.palette.divider} !important`,
      borderRadius: "0 !important",
      "&::before": { display: "none" },
      "&:last-of-type": { borderBottom: 0 },
      "&.Mui-expanded": { margin: 0 },
    }}
  >
    <AccordionSummary
      expandIcon={<ChevronDown size={20} strokeWidth={1.9} />}
      sx={{
        minHeight: 52,
        px: 0,
        py: 0.5,
        "&.Mui-expanded": { minHeight: 52 },
        "& .MuiAccordionSummary-content": {
          my: 0.75,
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 2,
        },
        "& .MuiAccordionSummary-expandIconWrapper": { ml: 1 },
      }}
    >
      <Typography variant="body2" sx={{ flexShrink: 0, fontWeight: 600 }}>
        {format(title)}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{
          minWidth: 0,
          textAlign: "right",
          display: { xs: "none", sm: "block" },
        }}
      >
        {format(description)}
      </Typography>
    </AccordionSummary>
    <AccordionDetails
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          sm: "repeat(2, minmax(0, 1fr))",
        },
        gap: 1.5,
        px: 0,
        pt: 0.5,
        pb: 2.5,
      }}
    >
      {children}
    </AccordionDetails>
  </Accordion>
);

export const renderWhen = (
  condition: boolean,
  render: () => ReactNode,
): ReactNode => (condition ? render() : null);

export const renderWhenDefined = <T,>(
  value: T | null | undefined,
  render: (value: T) => ReactNode,
): ReactNode => (value === null || value === undefined ? null : render(value));

export const renderAuthType = <T extends CustomStreamingAuth["type"]>(
  auth: CustomStreamingAuth,
  type: T,
  render: (value: Extract<CustomStreamingAuth, { type: T }>) => ReactNode,
): ReactNode =>
  auth.type === type
    ? render(auth as Extract<CustomStreamingAuth, { type: T }>)
    : null;

export const renderTokenTarget = (
  auth: CustomStreamingAuth,
  target: "header" | "query" | "subprotocol",
  render: (
    value: Extract<CustomStreamingAuth, { type: "temporary-token" }>,
  ) => ReactNode,
): ReactNode =>
  auth.type === "temporary-token" && auth.tokenTarget === target
    ? render(auth)
    : null;
