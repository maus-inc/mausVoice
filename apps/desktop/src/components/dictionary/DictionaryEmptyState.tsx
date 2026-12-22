import { Box, Button, Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";

const DictionaryWireframe = () => (
  <Box
    aria-hidden="true"
    data-dictionary-empty-illustration=""
    sx={(theme) => ({
      width: { xs: 224, sm: 256 },
      maxWidth: "100%",
      color: theme.palette.primary.main,
      "@keyframes dictionary-flow": {
        to: { strokeDashoffset: -32 },
      },
      "@keyframes dictionary-node": {
        "0%, 100%": { opacity: 0.35, transform: "scale(0.82)" },
        "50%": { opacity: 0.9, transform: "scale(1)" },
      },
      "& .dictionary-flow": {
        strokeDasharray: "2 6",
        animation: "dictionary-flow 3.6s linear 1 both",
      },
      "& .dictionary-node": {
        transformBox: "fill-box",
        transformOrigin: "center",
        animation: "dictionary-node 2.6s ease-in-out 1 both",
      },
      "& .dictionary-node-last": {
        animationDelay: "1.3s",
      },
      "@media (prefers-reduced-motion: reduce)": {
        "& *": { animation: "none !important" },
      },
    })}
  >
    <svg
      viewBox="0 0 256 152"
      width="100%"
      role="presentation"
      focusable="false"
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {/* A quiet construction grid gives the cards a technical, wireframe feel. */}
        <g strokeWidth="1" opacity="0.14">
          <path d="M29 121h198M47 128h162M64 135h128" />
          <path d="m49 116 20 12m31-17 18 11m38-18 15 11m20-19 13 9" />
        </g>

        {/* Spoken form: an isometric tile with a small waveform on its face. */}
        <g strokeWidth="1.45">
          <path d="m30 48 39-15 39 15v47l-39 15-39-15z" opacity="0.76" />
          <path d="m30 48 39 16 39-16M69 64v46" opacity="0.55" />
          <path d="m42 76 6-2 4 8 5-16 5 13 5-8 5 4" />
          <path d="m42 89 9 3m7-1 7 3m7-1 5 2" opacity="0.48" />
          <path d="m39 41 30-12 30 12" opacity="0.3" />
        </g>

        {/* The conversion path is dotted so the relationship reads as a mapping. */}
        <path
          className="dictionary-flow"
          d="M113 71h30m-7-7 7 7-7 7"
          strokeWidth="1.7"
        />
        <circle
          className="dictionary-node"
          cx="117"
          cy="71"
          r="2.2"
          fill="currentColor"
          stroke="none"
        />
        <circle
          className="dictionary-node dictionary-node-last"
          cx="139"
          cy="71"
          r="2.2"
          fill="currentColor"
          stroke="none"
        />

        {/* Preferred spelling: a second tile with editable-looking text lines. */}
        <g strokeWidth="1.45">
          <path d="m148 48 39-15 39 15v47l-39 15-39-15z" opacity="0.76" />
          <path d="m148 48 39 16 39-16m-39 16v46" opacity="0.55" />
          <path d="m160 72 20 8m-20 1 17 7m-17 0 11 4" />
          <path d="m194 72 20-8m-20 17 20-8m-20 18 20-8" opacity="0.48" />
          <path d="m157 41 30-12 30 12" opacity="0.3" />
        </g>

        {/* Corner marks and registration points make the drawing feel drafted, not stock. */}
        <g strokeWidth="1.15" opacity="0.42">
          <path d="M22 42v-5h7m176 0h7v5M22 101v5h7m176 0h7v-5" />
          <path d="M128 24v5m0 89v5" />
        </g>
      </g>
    </svg>
  </Box>
);

export const DictionaryEmptyState = ({ onAdd }: { onAdd: () => void }) => (
  <Stack
    spacing={2}
    sx={{
      alignItems: "center",
      px: 2,
      py: { xs: 2, sm: 3 },
      textAlign: "center",
    }}
  >
    <DictionaryWireframe />
    <Stack spacing={0.75} sx={{ alignItems: "center", maxWidth: 440 }}>
      <Typography variant="h5" component="h2" sx={{ fontWeight: 650 }}>
        <FormattedMessage defaultMessage="Teach mausVoice your vocabulary" />
      </Typography>
      <Typography variant="body1" color="text.secondary">
        <FormattedMessage defaultMessage="Add names and terms it may mishear, or replace a word automatically with your preferred spelling." />
      </Typography>
    </Stack>
    <Button data-dictionary-add variant="contained" onClick={onAdd}>
      <FormattedMessage defaultMessage="Add your first term" />
    </Button>
  </Stack>
);
