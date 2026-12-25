/** Overlay scrollbar demo — the real ScrollArea from the desktop app. */
import { Box, Typography } from "@mui/material";
import { ScrollArea } from "@desktop/components/common/ScrollArea";
import { DemoSection, Matrix, State } from "../components/demo-ui";

const Rows = ({ count }: { count: number }) => (
  <Box sx={{ p: 2 }}>
    {Array.from({ length: count }, (_, i) => (
      <Typography key={i} variant="body2" sx={{ py: 0.75 }}>
        Row {i + 1} of {count}
      </Typography>
    ))}
  </Box>
);

export const ScrollAreaDemo = () => (
  <DemoSection
    title="ScrollArea"
    hint="Overlay thumb in a reserved 12px lane. Native wheel, keys and drag stay; the thumb reveals on scroll and brightens on hover."
  >
    <Matrix>
      <State label="overflows (scrollable)" wide>
        <Box
          sx={{
            height: 220,
            width: 320,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
          }}
        >
          <ScrollArea sx={{ height: "100%", width: "100%" }}>
            <Rows count={40} />
          </ScrollArea>
        </Box>
      </State>
      <State label="fits (no lane)">
        <Box
          sx={{
            height: 120,
            width: 320,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
          }}
        >
          <ScrollArea sx={{ height: "100%", width: "100%" }}>
            <Rows count={2} />
          </ScrollArea>
        </Box>
      </State>
    </Matrix>
  </DemoSection>
);
