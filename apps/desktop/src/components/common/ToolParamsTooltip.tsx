import { Box, IconButton, Popover, Typography } from "@mui/material";
import { Info, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useIntl } from "react-intl";
import { FOCUS_OUTLINE_WIDTH, infoButtonFeedbackSx } from "../../styles/a11y";
import { chromeMenuPaperSx } from "./chromeMenu";

type ToolParamsTooltipProps = {
  params: Record<string, unknown>;
  iconColor?: string;
  iconSize?: number;
};

export const ToolParamsTooltip = ({
  params,
  iconColor = "text.secondary",
  iconSize = 16,
}: ToolParamsTooltipProps) => {
  const intl = useIntl();
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { reason: _, ...displayParams } = params;
  const hasParams = Object.keys(displayParams).length > 0;
  useEffect(() => {
    if (!hasParams) setAnchor(null);
  }, [hasParams]);
  if (!hasParams) return null;
  const label = intl.formatMessage({ defaultMessage: "Tool parameters" });

  return (
    <>
      <Box
        component="button"
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? id : undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{
          display: "inline-flex",
          flex: "none",
          alignItems: "center",
          justifyContent: "center",
          // Leave room for a 24px square inside the rounded hit area.
          minWidth: 30,
          minHeight: 30,
          color: iconColor,
          cursor: "pointer",
          background: "none",
          border: 0,
          p: 0,
          borderRadius: 0.5,
          ...infoButtonFeedbackSx,
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid currentColor`,
            outlineOffset: 2,
          },
        }}
      >
        <Info size={iconSize} strokeWidth={1.9} />
      </Box>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{
          paper: {
            id,
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": `${id}-title`,
            tabIndex: 0,
            sx: chromeMenuPaperSx,
          },
        }}
      >
        <Box sx={{ maxWidth: 400 }}>
          <Box
            sx={{
              position: "sticky",
              top: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              px: 1.5,
              py: 0.5,
              bgcolor: "background.paper",
            }}
          >
            <Typography id={`${id}-title`} component="h2" variant="subtitle2">
              {label}
            </Typography>
            <IconButton
              size="small"
              aria-label={intl.formatMessage({ defaultMessage: "Close" })}
              onClick={() => setAnchor(null)}
            >
              <X size={16} strokeWidth={1.9} />
            </IconButton>
          </Box>
          <Box
            component="pre"
            sx={{
              m: 0,
              px: 1.5,
              pb: 1.5,
              fontSize: "0.75rem",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {JSON.stringify(displayParams, null, 2)}
          </Box>
        </Box>
      </Popover>
    </>
  );
};
