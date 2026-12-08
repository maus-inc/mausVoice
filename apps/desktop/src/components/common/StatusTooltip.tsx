import { IconButton, Tooltip } from "@mui/material";
import { useState, type ReactNode } from "react";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

/** An informational status, reachable without relying on hover. */
export const StatusTooltip = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      title={label}
      disableInteractive
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
    >
      <IconButton
        size="small"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((previous) => !previous);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
        sx={{
          color: "text.secondary",
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
};
