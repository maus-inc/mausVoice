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
 *
 * The region stays mounted and only its content swaps, so a conflict detected
 * while focus is still on the recorder is announced rather than appearing in
 * silence. While there is nothing to say it is visually hidden, not
 * display:none: a clipped, absolutely positioned box still sits in the
 * accessibility tree, so the live region is present before the first conflict
 * and the later content change is announced, yet it generates no layout box and
 * the surrounding Stack's spacing is unchanged. The accent stays on the glyph;
 * the sentence itself is set in the body ink because the warning hue clears 3:1
 * against the light paper but not the 4.5:1 a caption needs, in either scheme.
 */
export const ShortcutConflictWarning = ({
  labels,
}: {
  labels: ShortcutConflictLabel[];
}) => {
  const hasConflict = labels.length > 0;
  return (
    <Box
      role="status"
      aria-live="polite"
      aria-atomic="true"
      sx={{
        alignItems: "flex-start",
        gap: 0.75,
        maxWidth: "100%",
        ...(hasConflict
          ? { display: "flex" }
          : {
              position: "absolute",
              width: "1px",
              height: "1px",
              padding: 0,
              margin: "-1px",
              overflow: "hidden",
              clip: "rect(0, 0, 0, 0)",
              whiteSpace: "nowrap",
              border: 0,
            }),
      }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          display: "inline-flex",
          flexShrink: 0,
          mt: "2px",
          color: "warning.main",
        }}
      >
        <TriangleAlert size={16} strokeWidth={1.9} />
      </Box>
      <Typography
        variant="caption"
        sx={{ overflowWrap: "anywhere", color: "text.primary" }}
      >
        {hasConflict ? (
          <FormattedMessage
            defaultMessage="Overlaps with {actions}. One press may trigger more than one action."
            values={{ actions: joinLabels(labels) }}
          />
        ) : null}
      </Typography>
    </Box>
  );
};
