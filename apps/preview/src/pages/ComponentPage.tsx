/** Detail page: states matrix + live spec editor + spec file + provenance. */
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  Grid,
  Paper,
  Stack,
  Typography,
  type ChipProps,
} from "@mui/material";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Link, useParams } from "react-router-dom";
import { SpecEditor } from "../components/spec-editor";
import { DEMOS } from "../demos/index";
import { CATEGORIES, entryById, type RegistryEntry } from "../lib/registry";

// Spec files are the human-editable source of truth (specs/*.md).
const SPEC_MODULES = import.meta.glob("../../specs/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The reused/recreated badge is one fact rendered two ways (label + colour).
 *  Keyed by the discriminant itself, so adding a status to RegistryEntry fails
 *  the build here instead of silently falling through a ternary. */
const STATUS_BADGE: Record<
  RegistryEntry["status"],
  { label: string; color: ChipProps["color"] }
> = {
  reused: { label: "reused · real component", color: "success" },
  recreated: { label: "recreated · pixel spec", color: "warning" },
};

const specMarkdown = (id: string): string =>
  SPEC_MODULES[`../../specs/${id}.md`] ??
  "_Spec file missing. Run `pnpm --filter @maus-inc/preview gen:specs`._";

export const ComponentPage = () => {
  const { id } = useParams();
  const entry = id ? entryById(id) : undefined;
  if (!entry) {
    return (
      <Box sx={{ p: 4 }}>
        <Typography variant="titleMedium">Unknown component “{id}”.</Typography>
        <Button
          component={Link}
          to="/"
          startIcon={<ArrowBackIcon />}
          sx={{ mt: 2 }}
        >
          Back to index
        </Button>
      </Box>
    );
  }
  const Demo = DEMOS[entry.demo];
  const category = CATEGORIES.find((c) => c.id === entry.category);
  const badge = STATUS_BADGE[entry.status];

  return (
    <Box
      data-preview-component={entry.id}
      sx={{ p: { xs: 2, md: 4 }, maxWidth: 1440 }}
    >
      <Button
        component={Link}
        to="/"
        startIcon={<ArrowBackIcon />}
        variant="text"
        sx={{ mb: 2 }}
      >
        Index
      </Button>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", flexWrap: "wrap", mb: 1 }}
      >
        <Typography variant="headlineSmall">{entry.name}</Typography>
        <Chip size="small" label={badge.label} color={badge.color} />
        {category && (
          <Chip size="small" label={category.label} variant="outlined" />
        )}
      </Stack>
      {entry.statusNote && (
        <Alert severity="warning" sx={{ mb: 2, maxWidth: 860 }}>
          {entry.statusNote}
        </Alert>
      )}
      <Grid container spacing={3}>
        {/* `minWidth: 0` keeps this column allowed to be narrower than a demo
            drawn at a fixed width, so the demo's own scroll container scrolls
            instead of the frame running under the spec panel. */}
        <Grid size={{ xs: 12, lg: 7.5, xl: 9 }} sx={{ minWidth: 0 }}>
          <Typography variant="titleSmall" sx={{ mb: 2 }}>
            States
          </Typography>
          {Demo ? (
            <Demo />
          ) : (
            <Typography color="text.secondary">No demo registered.</Typography>
          )}
          <Divider sx={{ my: 4 }} />
          <Typography variant="titleSmall" sx={{ mb: 1 }}>
            Spec file{" "}
            <Typography
              component="span"
              variant="bodySmall"
              color="text.secondary"
            >
              specs/{entry.id}.md
            </Typography>
          </Typography>
          <Paper
            variant="flat"
            sx={{
              p: 3,
              "& h1": { fontSize: 20 },
              "& h2": { fontSize: 16, mt: 3 },
              "& table": { fontSize: 13 },
              "& code": { fontSize: 12 },
            }}
          >
            <Box className="preview-markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {specMarkdown(entry.id)}
              </ReactMarkdown>
            </Box>
          </Paper>
        </Grid>
        <Grid size={{ xs: 12, lg: 4.5, xl: 3 }}>
          <Paper
            variant="flat"
            sx={{ p: 2.5, position: { lg: "sticky" }, top: 16 }}
          >
            <SpecEditor entry={entry} />
          </Paper>
          <Paper variant="flat" sx={{ p: 2.5, mt: 2 }}>
            <Typography
              variant="labelMedium"
              sx={{ display: "block", mb: 0.5 }}
            >
              Source of truth
            </Typography>
            {entry.sources.map((s) => (
              <Typography
                key={s}
                variant="bodySmall"
                sx={{
                  fontFamily: "monospace",
                  fontSize: 11.5,
                  display: "block",
                  // A repo path is one long word with no space to break at, so
                  // without this it overflows the panel and is cut off by the
                  // page edge. Wrap anywhere rather than clip.
                  overflowWrap: "anywhere",
                }}
              >
                {s}
              </Typography>
            ))}
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );
};
