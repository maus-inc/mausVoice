import { Tooltip, Typography } from "@mui/material";
import { Box, type SxProps } from "@mui/system";
import { forwardRef, useEffect, useRef, useState } from "react";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

const toSxArray = (sx: SxProps | undefined) => {
  if (sx == null) return [];
  return Array.isArray(sx) ? sx : [sx];
};

type OverflowTypographyProps = Omit<
  React.ComponentProps<typeof Typography>,
  "noWrap" | "classes" | "sx"
> & {
  maxRows?: number;
  sx?: SxProps;
  /** A containing action owns keyboard focus; do not nest a tab stop. */
  parentFocus?: boolean;
};

export const OverflowTypography = forwardRef<
  HTMLDivElement,
  OverflowTypographyProps
>(({ maxRows = 1, sx, parentFocus, ...rest }, ref) => {
  const triggerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [isOverflow, setIsOverflow] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (parentFocus !== undefined) setOpen(parentFocus && isOverflow);
  }, [parentFocus, isOverflow]);

  // Overflow ending closes the tooltip. Without this the stale open state
  // reopens it on the next layout change, with no hover to explain it.
  useEffect(() => {
    if (!isOverflow) setOpen(false);
  }, [isOverflow]);

  const getOverflow = () => {
    if (!containerRef.current || !textRef.current) return false;

    const containerHeight = containerRef.current.offsetHeight;
    const textHeight = textRef.current.offsetHeight;

    const containterWidth = containerRef.current.offsetWidth;
    const textWidth = textRef.current.offsetWidth;
    return textHeight > containerHeight || textWidth > containterWidth;
  };

  useEffect(() => {
    const containerResizeObserver = new ResizeObserver(() =>
      setIsOverflow(getOverflow()),
    );
    const textResizeObserver = new ResizeObserver(() =>
      setIsOverflow(getOverflow()),
    );

    if (containerRef.current)
      containerResizeObserver.observe(containerRef.current);
    if (textRef.current) textResizeObserver.observe(textRef.current);

    return () => {
      containerResizeObserver.disconnect();
      textResizeObserver.disconnect();
    };
  }, []);

  const textSx: SxProps =
    maxRows > 1
      ? {
          display: "-webkit-box",
          WebkitLineClamp: maxRows,
          WebkitBoxOrient: "vertical",
          textOverflow: "ellipsis",
        }
      : {
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        };

  return (
    <Tooltip
      title={isOverflow ? rest.children : undefined}
      open={open && isOverflow}
      onOpen={() => setOpen(true)}
      onClose={(event) => {
        if (
          event.type === "mouseleave" &&
          (parentFocus || document.activeElement === triggerRef.current)
        )
          return;
        setOpen(false);
      }}
      {...rest}
    >
      <Box
        ref={triggerRef}
        tabIndex={isOverflow && parentFocus === undefined ? 0 : undefined}
        sx={[
          ...toSxArray(sx),
          {
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: -2,
            },
          },
        ]}
      >
        <Box
          sx={{
            overflow: "hidden",
            position: "relative",
          }}
          ref={containerRef}
        >
          <Box
            sx={{ visibility: "hidden", position: "absolute", top: 0, left: 0 }}
          >
            <Typography {...rest} ref={textRef} />
          </Box>
          <Box sx={{ ...textSx }}>
            <Typography {...rest} ref={ref} sx={textSx} />
          </Box>
        </Box>
      </Box>
    </Tooltip>
  );
});
