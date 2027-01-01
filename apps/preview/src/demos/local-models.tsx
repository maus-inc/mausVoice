/**
 * Local model catalogue, recreated from the real header, row and scale.
 *
 * `LocalModelManager` reads the store and the sidecar, so a demo cannot mount
 * it. The pieces it composes are prop-driven, and those are the pieces a
 * reviewer needs to see: the masthead, every row state, and the two comparative
 * columns. The frame copies the shipped dialog's paper, width and footer so the
 * capture matches what a person sees.
 */
import { Box, Button, Divider, Paper, Stack } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { useState } from "react";
import { useIntl } from "react-intl";
import { LocalSidecarDevice } from "@desktop/sidecars";
import { dialogPaperSx } from "@desktop/styles/dialog-paper";
import { ModelCatalogueList } from "@desktop/components/settings/local-models/ModelCatalogueList";
import {
  filterModelCatalogue,
  LOCAL_MODEL_CATALOGUE,
  type LocalModelCatalogueEntry,
} from "@desktop/components/settings/local-models/model-catalogue";
import { ModelCatalogueHeader } from "@desktop/components/settings/local-models/ModelCatalogueHeader";
import { ModelRow } from "@desktop/components/settings/local-models/ModelRow";
import { catalogueColumnSx } from "@desktop/components/settings/local-models/model-row-styles";
import type { LocalModelPresentation } from "@desktop/utils/local-model-presentation";
import type { SystemCapabilities } from "@desktop/types/system-capabilities.types";
import {
  getModelFit,
  getRecommendedModel,
  type HardwareSummary,
  type ModelFit,
} from "@desktop/utils/model-recommendation.utils";
import { DemoSection, State } from "../components/demo-ui";

const SUMMARY: HardwareSummary = {
  ramGb: 16,
  cpuCores: 8,
  gpu: {
    name: "NVIDIA GeForce RTX 4060",
    vendor: 0x10de,
    device: 1,
    deviceType: "DiscreteGpu",
    backend: "Vulkan",
  },
};

const DEVICES: LocalSidecarDevice[] = [
  { id: "cpu", name: "CPU", mode: "cpu" },
  { id: "gpu:0", name: "NVIDIA GeForce RTX 4060", mode: "gpu" },
];

/**
 * The machine the design boards were drawn on: 8 GB, four cores, no GPU. It is
 * also the common case, and it is the only scenario in which the header has no
 * device picker and no CPU note, so the surface here matches the boards.
 */
const CPU_ONLY_SUMMARY: HardwareSummary = {
  ramGb: 8,
  cpuCores: 4,
  gpu: null,
};

const CPU_ONLY_DEVICES: LocalSidecarDevice[] = [
  { id: "cpu", name: "CPU", mode: "cpu" },
];

/** The same machine as capabilities, so the board's badges come from the rules. */
const CPU_ONLY_CAPABILITIES: SystemCapabilities = {
  ramGb: 8,
  cpuCores: 4,
  gpus: [],
};

const entry = (
  id: LocalModelCatalogueEntry["id"],
): LocalModelCatalogueEntry => {
  const found = LOCAL_MODEL_CATALOGUE.find((item) => item.id === id);
  if (!found) {
    throw new Error(`No catalogue entry for ${id}`);
  }
  return found;
};

const progress = (percent: number, total: number) => ({
  percent,
  downloadedBytes: Math.round((percent / 100) * total),
  totalBytes: total,
});

/**
 * The board's own row mix, so the anatomy can be compared row for row: two
 * installed sizes, a transfer in flight, the selected model, and one more size.
 */
const BOARD_ROW_PRESENTATIONS: Partial<
  Record<LocalModelCatalogueEntry["id"], LocalModelPresentation>
> = {
  turbo: { kind: "ready", active: false },
  large: { kind: "ready", active: false },
  "parakeet-tdt-0.6b": {
    kind: "downloading",
    progress: progress(80, 1_030_000_000),
  },
  "canary-1b": { kind: "ready", active: true },
  "sense-voice": { kind: "ready", active: false },
};

const PRESENTATIONS: Array<{
  label: string;
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  fit?: ModelFit | null;
  recommended?: boolean;
}> = [
  {
    label: "ready · selected",
    entry: entry("tiny"),
    presentation: { kind: "ready", active: true },
    recommended: false,
  },
  {
    label: "ready · installed",
    entry: entry("base"),
    presentation: { kind: "ready", active: false },
    recommended: true,
    fit: { level: "recommended", tierGap: 1 },
  },
  {
    label: "downloading",
    entry: entry("parakeet-tdt-0.6b"),
    presentation: { kind: "downloading", progress: progress(80, 639_000_000) },
  },
  {
    label: "starting",
    entry: entry("small"),
    presentation: { kind: "pending" },
  },
  {
    label: "paused",
    entry: entry("small"),
    presentation: { kind: "paused", progress: progress(42, 639_000_000) },
  },
  {
    label: "deleting",
    entry: entry("base"),
    presentation: { kind: "deleting" },
  },
  {
    label: "verifying",
    entry: entry("medium"),
    presentation: { kind: "verifying", cause: "download" },
  },
  {
    label: "not installed",
    entry: entry("turbo"),
    presentation: { kind: "not-installed" },
  },
  {
    label: "download failed",
    entry: entry("canary-1b"),
    presentation: {
      kind: "download-failed",
      message: "Request failed: connection reset by peer",
    },
  },
  {
    label: "check failed",
    entry: entry("large"),
    presentation: {
      kind: "validation-failed",
      message: "cannot validate 'large' without a working ONNX Runtime",
      runtimeUnavailable: true,
    },
    fit: { level: "discouraged", tierGap: -2 },
  },
  {
    label: "not checked",
    entry: entry("sense-voice"),
    presentation: { kind: "unchecked" },
  },
  {
    label: "checking",
    entry: entry("parakeet-ctc-0.6b"),
    presentation: { kind: "unknown" },
  },
];

const noop = () => {};

const DEMO_ACTIONS = {
  onSelect: noop,
  onDownload: noop,
  onPause: noop,
  onResume: noop,
  onCancel: noop,
  onDelete: noop,
};

const RowFixture = ({
  item,
  compact = false,
}: {
  item: (typeof PRESENTATIONS)[number];
  compact?: boolean;
}) => (
  <ModelRow
    entry={item.entry}
    presentation={item.presentation}
    fit={item.fit ?? null}
    recommended={item.recommended ?? false}
    compact={compact}
    onSelect={noop}
    onDownload={noop}
    onPause={noop}
    onResume={noop}
    onCancel={noop}
    onDelete={noop}
  />
);

const CatalogueSurface = ({ compact = false }: { compact?: boolean }) => {
  const intl = useIntl();
  const [search, setSearch] = useState("");
  const entries = filterModelCatalogue(LOCAL_MODEL_CATALOGUE, search, intl);

  return (
    <Paper
      variant="flat"
      sx={(theme: Theme) => ({
        ...dialogPaperSx(theme),
        width: "100%",
        maxWidth: 795,
        overflow: "hidden",
      })}
    >
      <Stack spacing={2} sx={{ px: 5, pt: 5 }}>
        <ModelCatalogueHeader
          search={search}
          onSearchChange={setSearch}
          onClearSearch={() => setSearch("")}
          summary={CPU_ONLY_SUMMARY}
          summaryLoading={false}
          devices={CPU_ONLY_DEVICES}
          devicesLoading={false}
          device="cpu"
          onDeviceChange={noop}
          matchCount={entries.length}
          totalCount={LOCAL_MODEL_CATALOGUE.length}
        />
        <ModelCatalogueList
          items={entries.map((item) => ({
            entry: item,
            presentation: BOARD_ROW_PRESENTATIONS[item.id] ?? {
              kind: "not-installed",
            },
            fit: getModelFit(CPU_ONLY_CAPABILITIES, item.id),
            recommended: getRecommendedModel(CPU_ONLY_CAPABILITIES) === item.id,
          }))}
          actions={DEMO_ACTIONS}
          compact={compact}
          search={search}
          onClearSearch={() => setSearch("")}
        />
      </Stack>
      <Divider sx={{ mt: 2 }} />
      <Stack
        direction="row"
        sx={{ px: 3, py: 1.5, justifyContent: "flex-end" }}
      >
        <Button>Done</Button>
      </Stack>
    </Paper>
  );
};

export const LocalModelCatalogueDemo = () => (
  <Box>
    <DemoSection
      title="Catalogue surface"
      hint="Header, ten rows and the fixed footer at the shipped 795 px dialog width."
    >
      <Box sx={{ width: "100%", overflowX: "auto" }}>
        <Box sx={{ width: 795, minWidth: 795 }}>
          <CatalogueSurface />
        </Box>
      </Box>
    </DemoSection>

    <DemoSection
      title="On a GPU machine"
      hint="The same header with an adapter present. The device picker appears only when there is a choice, and the GPU fact carries the note about which runtimes can use it."
    >
      <Stack spacing={1.25} sx={{ width: "100%", maxWidth: 795 }}>
        <Box
          sx={(theme: Theme) => ({
            ...dialogPaperSx(theme),
            width: "100%",
            maxWidth: 795,
            px: 5,
            py: 3,
          })}
        >
          <ModelCatalogueHeader
            search=""
            onSearchChange={noop}
            onClearSearch={noop}
            summary={SUMMARY}
            summaryLoading={false}
            devices={DEVICES}
            devicesLoading={false}
            device="gpu:0"
            onDeviceChange={noop}
            matchCount={LOCAL_MODEL_CATALOGUE.length}
            totalCount={LOCAL_MODEL_CATALOGUE.length}
          />
        </Box>
      </Stack>
    </DemoSection>

    <DemoSection
      title="Row states"
      hint="One row per presentation the sidecar can report. Every row keeps the same columns, so only the action slot changes."
    >
      <Stack spacing={1.25} sx={{ width: "100%", maxWidth: 795 }}>
        {PRESENTATIONS.map((item) => (
          <State key={item.label} label={item.label} wide>
            <Box sx={{ width: "100%", ...catalogueColumnSx }}>
              <RowFixture item={item} />
            </Box>
          </State>
        ))}
      </Stack>
    </DemoSection>

    <DemoSection
      title="Narrow window"
      hint="The dialog at 420 px, the width a small window leaves after the margins. The comparison columns drop out, the model name wraps instead of eliding, the count takes its own line, and the size and action stay on the row."
    >
      <Box sx={{ width: 420 }}>
        <CatalogueSurface />
      </Box>
    </DemoSection>

    <DemoSection
      title="Onboarding column"
      hint="Compact rows drop the comparative columns and keep the action."
    >
      <Stack spacing={1.25} sx={{ width: "100%", maxWidth: 720 }}>
        {PRESENTATIONS.slice(0, 4).map((item) => (
          <RowFixture key={item.label} item={item} compact />
        ))}
      </Stack>
    </DemoSection>
  </Box>
);
