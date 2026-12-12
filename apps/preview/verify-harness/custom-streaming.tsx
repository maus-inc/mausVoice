/**
 * Verification surface for the custom WebSocket configuration editor.
 *
 * Open `/verify-harness/custom-streaming.html?theme=light` or `?theme=dark`.
 * This keeps the real editor, controlled form state, disabled actions, and
 * scrollable body/sticky footer together without requiring the native Tauri
 * WebSocket plugin. It is a visual and manual-interaction harness, not a native
 * connection test.
 */
import { Box, Button, Paper, Stack, Typography } from "@mui/material";
import { useState } from "react";
import { CustomStreamingConfigEditor } from "@desktop/components/settings/CustomStreamingConfigEditor";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "@desktop/utils/custom-streaming.utils";
import { renderHarness } from "./harness-kit";

const CustomStreamingHarness = () => {
  const [value, setValue] = useState(() =>
    JSON.stringify(DEFAULT_CUSTOM_WEBSOCKET_CONFIG(), null, 2),
  );
  const [invalidJson, setInvalidJson] = useState(false);
  const [status, setStatus] = useState("");

  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        p: { xs: 1, sm: 3 },
        bgcolor: "background.default",
      }}
    >
      <Paper
        variant="outlined"
        sx={{
          width: "min(100%, 680px)",
          height: "min(820px, calc(100vh - 32px))",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          borderRadius: 2,
        }}
      >
        <Box sx={{ px: 2.5, py: 2, borderBottom: 1, borderColor: "divider" }}>
          <Typography variant="h6">Custom WebSocket provider</Typography>
          <Typography variant="body2" color="text.secondary">
            Configure the streaming protocol. Expand a section to edit its
            settings; the footer stays available while the form scrolls.
          </Typography>
        </Box>
        <Box sx={{ flex: 1, minHeight: 0, overflow: "auto", p: 2.5 }}>
          <CustomStreamingConfigEditor
            value={value}
            onChange={setValue}
            onInvalidJsonChange={setInvalidJson}
          />
        </Box>
        <Stack
          direction="row"
          sx={{
            px: 2.5,
            py: 1.5,
            justifyContent: "space-between",
            alignItems: "center",
            borderTop: 1,
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          <Typography role="status" variant="caption" color="text.secondary">
            {status}
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button
              size="small"
              disabled={invalidJson}
              onClick={() => setStatus("Test action is available.")}
            >
              Test
            </Button>
            <Button
              size="small"
              variant="contained"
              disabled={invalidJson}
              onClick={() => setStatus("Configuration saved in this preview.")}
            >
              Save
            </Button>
          </Stack>
        </Stack>
      </Paper>
    </Box>
  );
};

renderHarness(<CustomStreamingHarness />);
