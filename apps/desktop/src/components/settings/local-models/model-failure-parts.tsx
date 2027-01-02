import { Box, Button, Collapse, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { FormattedMessage } from "react-intl";
import { rowFocusRingSx } from "./model-row-styles";

export const ModelFailureToggle = ({
  open,
  onToggle,
  id,
}: {
  open: boolean;
  onToggle: () => void;
  id: string;
}) => (
  <Button
    size="small"
    variant="text"
    color="inherit"
    aria-expanded={open}
    aria-controls={id}
    onClick={onToggle}
    sx={{
      minWidth: 0,
      p: 0,
      ml: 0.5,
      typography: "caption",
      // Caption line height is 23.25 px, and a button keeps it, so the
      // disclosure would stand a third taller than the 13 px text beside it and
      // grow the 62 px row. Matches the note line's own 1.3.
      lineHeight: 1.3,
      minHeight: 0,
      color: "text.secondary",
      textDecoration: "underline",
      textUnderlineOffset: "2px",
      "&:hover": { bgcolor: "transparent", color: "text.primary" },
      ...rowFocusRingSx,
    }}
  >
    {open ? (
      <FormattedMessage defaultMessage="Hide details" />
    ) : (
      <FormattedMessage defaultMessage="Details" />
    )}
  </Button>
);

export const ModelFailureMessage = ({
  message,
  id,
  open,
  recovery,
}: {
  message: string | null;
  id: string;
  open: boolean;
  recovery: React.ReactNode;
}) => {
  const theme = useTheme();
  return message ? (
    // The shared short duration, so the disclosure matches the rest of the
    // app's motion rather than MUI's 220 ms default.
    <Collapse in={open} timeout={theme.transitions.duration.shorter}>
      <Box>
        <Typography
          id={id}
          component="pre"
          variant="caption"
          tabIndex={0}
          sx={{
            m: 0,
            maxHeight: 120,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            color: "text.secondary",
            ...rowFocusRingSx,
          }}
        >
          {message}
        </Typography>
        {recovery}
      </Box>
    </Collapse>
  ) : (
    // Nothing to disclose, so the recovery stands on its own rather than
    // waiting behind a Details toggle that has no text to open.
    <Box>{recovery}</Box>
  );
};
