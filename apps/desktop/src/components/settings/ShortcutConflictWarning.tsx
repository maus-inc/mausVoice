import { TriangleAlert } from "lucide-react";
import { Box, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

/**
 * A named counterpart in a conflict warning.
 *
 * The id is the counterpart's own identity (an action name, a style id, a
 * draft row id) rather than its position in the list, so a warning that gains
 * or loses a counterpart keeps the surviving names mounted instead of
 * re-keying every one of them.
 */
export type ShortcutConflictLabel = {
  id: string;
  label: ReactNode;
};

const joinLabels = (labels: ShortcutConflictLabel[]): ReactNode =>
  labels.map(({ id, label }, index) => (
    <span key={id}>
      {index > 0 ? ", " : ""}
      {label}
    </span>
  ));

/**
 * The one warning every shortcut surface shows when a binding overlaps another.
 *
 * It names the counterpart assignments so the reader knows which two actions a
 * single press may trigger, instead of a generic note that some shortcuts
 * overlap. The glyph and the wording are shared so the warning reads the same
 * in the shortcuts dialog, the style hotkeys and the language hotkeys.
 */
export const ShortcutConflictWarning = ({
  labels,
}: {
  labels: ShortcutConflictLabel[];
}) => {
  if (labels.length === 0) return null;
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "flex-start",
        gap: 0.75,
        color: "warning.main",
        maxWidth: "100%",
      }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{ display: "inline-flex", flexShrink: 0, mt: "2px" }}
      >
        <TriangleAlert size={16} strokeWidth={1.9} />
      </Box>
      <Typography variant="caption" sx={{ overflowWrap: "anywhere" }}>
        <FormattedMessage
          defaultMessage="Overlaps with {actions}. One press may trigger more than one action."
          values={{ actions: joinLabels(labels) }}
        />
      </Typography>
    </Box>
  );
};
