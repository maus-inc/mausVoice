/** Backup and restore flow, recreated from the real dialog components. */
import {
  Box,
  Button,
  DialogActions,
  DialogContent,
  Paper,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { FolderOpen, LockKeyhole, TriangleAlert } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import type {
  BackupCountsView,
  BackupCreateResult,
  BackupIncludedView,
  BackupPreview,
} from "@maus-inc/desktop-native-apis";
import { DialogTitleWithClose } from "@desktop/components/common/DialogTitleWithClose";
import { SettingSection } from "@desktop/components/common/SettingSection";
import { BackupPasswordField } from "@desktop/components/settings/BackupPasswordField";
import {
  BackupDialogSection,
  BackupFileField,
  BackupInlineNote,
} from "@desktop/components/settings/BackupDialogFields";
import {
  BackupArchiveHeader,
  BackupCoverageList,
  BackupFlowHeader,
  BackupFooterHint,
  BackupNotice,
  BackupNoticeList,
  BackupOperationStage,
  BackupStepRail,
} from "@desktop/components/settings/BackupFlow";
import { BackupSummary } from "@desktop/components/settings/BackupSummary";
import { ConfirmationField } from "@desktop/components/settings/ConfirmationField";
import { hairline, premiumSurface } from "@desktop/styles/shadows";
import { DemoSection } from "../components/demo-ui";

const COUNTS: BackupCountsView = {
  transcriptions: 128,
  recordings: 126,
  missingRecordings: 2,
  dictionaryTerms: 34,
  tones: 6,
  apiKeys: 3,
  conversations: 12,
  chatMessages: 48,
  pairedDevices: 1,
  appTargets: 5,
  hotkeys: 8,
  dailyActivityDays: 21,
};

const INCLUDED: BackupIncludedView = {
  database: true,
  frontend: true,
  recordings: true,
  assets: true,
  models: true,
  credentials: true,
};

const PREVIEW: BackupPreview = {
  formatVersion: 1,
  appVersion: "0.1.6",
  sourcePlatform: "macos",
  createdAt: "2026-12-07T05:00:00.000Z",
  included: INCLUDED,
  counts: COUNTS,
  databaseSchemaVersion: 12,
  databaseSchemaSupported: true,
  archiveSizeBytes: 1_284_112_384,
  archiveModifiedMs: 1_765_083_600_000,
  archiveSha256: "a".repeat(64),
  compatibilityWarnings: [
    "This backup was created by mausVoice 0.1.5. It will be upgraded when restored.",
  ],
  credentialIssues: [
    "OpenAI API key could not be decrypted and will need to be entered again.",
  ],
};

const RESULT: BackupCreateResult = {
  path: "/Users/preview/Documents/mausVoice-backup.mvbackup",
  sizeBytes: 1_284_112_384,
  counts: COUNTS,
  included: INCLUDED,
  warnings: ["2 recordings could not be found and were skipped."],
};

type FlowState =
  | "create-destination"
  | "create-password"
  | "create-progress"
  | "create-result"
  | "restore-open"
  | "restore-review"
  | "restore-progress"
  | "clear";

const STATES: { id: FlowState; label: string }[] = [
  { id: "create-destination", label: "Create · destination" },
  { id: "create-password", label: "Create · password" },
  { id: "create-progress", label: "Create · progress" },
  { id: "create-result", label: "Create · result" },
  { id: "restore-open", label: "Restore · open" },
  { id: "restore-review", label: "Restore · review" },
  { id: "restore-progress", label: "Restore · progress" },
  { id: "clear", label: "Clear local data" },
];

const dialogPaperSx = (theme: Theme) => ({
  width: "100%",
  maxWidth: 600,
  mx: "auto",
  backgroundColor: theme.vars.palette.level1,
  borderRadius: "18px",
  border: hairline.light(),
  boxShadow: premiumSurface.light.hover,
  overflow: "hidden",
  ...theme.applyStyles("dark", {
    border: hairline.dark(),
    boxShadow: premiumSurface.dark.hover,
  }),
});

const PasswordFixture = ({
  label,
  value,
  autoComplete,
  helperText,
}: {
  label?: string;
  value: string;
  autoComplete: "new-password" | "current-password";
  helperText?: string;
}) => {
  const [current, setCurrent] = useState(value);
  return (
    <BackupPasswordField
      value={current}
      onChange={setCurrent}
      autoComplete={autoComplete}
      label={label}
      helperText={helperText}
    />
  );
};

const ConfirmationFixture = ({ phrase }: { phrase: string }) => {
  const [value, setValue] = useState("");
  return (
    <ConfirmationField phrase={phrase} value={value} onChange={setValue} />
  );
};

const Frame = ({
  title,
  steps,
  children,
  hint,
  actions,
  footer,
}: {
  title: string;
  steps?: { labels: string[]; active: number };
  children: ReactNode;
  hint: string | null;
  actions: ReactNode;
  footer?: ReactNode;
}) => (
  <Paper elevation={0} sx={dialogPaperSx}>
    <DialogTitleWithClose
      onClose={() => undefined}
      sx={{ pb: steps ? 1 : undefined }}
    >
      {title}
    </DialogTitleWithClose>
    {steps ? (
      <Box sx={{ px: 3, pb: 2 }}>
        <BackupStepRail steps={steps.labels} active={steps.active} />
      </Box>
    ) : null}
    <DialogContent dividers>
      <Stack spacing={3} sx={{ pt: 0.5 }}>
        {children}
      </Stack>
    </DialogContent>
    <DialogActions
      sx={{
        display: footer ? "block" : undefined,
        px: footer ? 3 : undefined,
        py: footer ? 2 : undefined,
        justifyContent: footer ? undefined : "space-between",
        gap: 2,
      }}
    >
      {footer ? (
        <Stack spacing={1.5}>
          {footer}
          <Stack
            direction="row"
            spacing={2}
            sx={{ alignItems: "center", justifyContent: "space-between" }}
          >
            <BackupFooterHint>{hint}</BackupFooterHint>
            <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
              {actions}
            </Stack>
          </Stack>
        </Stack>
      ) : (
        <>
          <BackupFooterHint>{hint}</BackupFooterHint>
          <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
            {actions}
          </Stack>
        </>
      )}
    </DialogActions>
  </Paper>
);

const CreateDestination = () => (
  <Frame
    title="Create a backup"
    steps={{ labels: ["Where it goes", "Protect it"], active: 0 }}
    hint="Next, protect the file with a password."
    actions={
      <>
        <Button>Cancel</Button>
        <Button variant="contained">Continue</Button>
      </>
    }
  >
    <BackupFlowHeader
      title="Choose where it goes"
      description="One encrypted file with everything mausVoice stores for you on this computer."
    />
    <BackupFileField
      label="Save to"
      placeholder="Choose a folder and file name"
      value="/Users/preview/Documents/mausVoice-backup.mvbackup"
      chooseLabel="Choose"
      onChoose={() => undefined}
    />
    <SettingSection
      titleComponent="h3"
      title="Include downloaded models"
      description="Adds several gigabytes. Without them, mausVoice downloads what it needs after restoring."
      action={
        <Switch
          checked
          readOnly
          slotProps={{
            input: {
              role: "switch",
              "aria-label": "Include downloaded models",
            },
          }}
        />
      }
      sx={{ alignItems: "flex-start" }}
    />
    <BackupDialogSection title="What's included">
      <BackupCoverageList
        items={[
          "History and recordings",
          "Preferences and writing styles",
          "Dictionary",
          "Stored API keys",
          "Downloaded models",
        ]}
      />
    </BackupDialogSection>
  </Frame>
);

const CreatePassword = () => (
  <Frame
    title="Create a backup"
    steps={{ labels: ["Where it goes", "Protect it"], active: 1 }}
    hint={null}
    actions={
      <>
        <Button>Back</Button>
        <Button variant="contained">Create backup</Button>
      </>
    }
  >
    <BackupFlowHeader
      title="Protect the file"
      description="This password is the only way to open the backup. Store it somewhere safe."
    />
    <Stack spacing={1.5}>
      <PasswordFixture
        value="correct horse battery"
        autoComplete="new-password"
        helperText="At least 8 characters."
      />
      <PasswordFixture
        label="Confirm password"
        value="correct horse battery"
        autoComplete="new-password"
      />
      <BackupInlineNote icon={<LockKeyhole size={16} strokeWidth={1.9} />}>
        mausVoice cannot recover this password. Without it, the backup cannot be
        opened.
      </BackupInlineNote>
    </Stack>
    <BackupDialogSection title="Saving to">
      <Typography
        variant="body2"
        sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
      >
        /Users/preview/Documents/mausVoice-backup.mvbackup
      </Typography>
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        Downloaded models included.
      </Typography>
    </BackupDialogSection>
  </Frame>
);

const CreateProgress = () => (
  <Frame
    title="Create a backup"
    hint="No file is saved if you stop."
    actions={<Button>Stop backup</Button>}
  >
    <BackupOperationStage
      title="Saving your backup"
      description="mausVoice is packing your data into one encrypted file. Keep the app open."
      state={{ stage: "recordings", processedBytes: 42, totalBytes: 100 }}
    />
  </Frame>
);

const CreateResult = () => (
  <Frame
    title="Create a backup"
    hint={null}
    actions={
      <>
        <Button>Create another</Button>
        <Button variant="contained">Done</Button>
      </>
    }
  >
    <BackupNotice tone="success" title="Backup ready">
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", overflowWrap: "anywhere" }}
      >
        Saved to {RESULT.path} (1.2 GB).
      </Typography>
      <Button
        variant="text"
        size="small"
        startIcon={<FolderOpen size={18} strokeWidth={1.9} />}
        sx={{ mt: 0.5, px: 0.5 }}
      >
        Show in folder
      </Button>
    </BackupNotice>
    <BackupSummary
      counts={RESULT.counts}
      included={RESULT.included}
      sizeBytes={RESULT.sizeBytes}
      showMissingRecordings={false}
    />
    <BackupNotice tone="warning" title="Some items need attention">
      <BackupNoticeList items={RESULT.warnings} />
    </BackupNotice>
  </Frame>
);

const RestoreOpen = () => (
  <Frame
    title="Restore from a backup"
    steps={{ labels: ["Open the file", "Review"], active: 0 }}
    hint={null}
    actions={
      <>
        <Button>Cancel</Button>
        <Button variant="contained">Open backup</Button>
      </>
    }
  >
    <BackupFlowHeader
      title="Open a backup"
      description="Choose a backup file and enter its password. mausVoice checks the file before anything changes."
    />
    <BackupFileField
      label="Backup file"
      placeholder="Choose a .mvbackup file"
      value="/Users/preview/Downloads/mausVoice-backup.mvbackup"
      chooseLabel="Choose"
      onChoose={() => undefined}
    />
    <Stack spacing={1.5}>
      <PasswordFixture
        value="preview archive phrase"
        autoComplete="current-password"
      />
      <BackupInlineNote icon={<LockKeyhole size={16} strokeWidth={1.9} />}>
        Nothing changes until the backup opens successfully.
      </BackupInlineNote>
    </Stack>
  </Frame>
);

const RestoreReview = () => (
  <Frame
    title="Restore from a backup"
    steps={{ labels: ["Open the file", "Review"], active: 1 }}
    hint={null}
    footer={<ConfirmationFixture phrase="restore" />}
    actions={
      <>
        <Button>Back</Button>
        <Button color="error" variant="contained" disabled>
          Restore backup
        </Button>
      </>
    }
  >
    <BackupFlowHeader
      title="Review this backup"
      description="This backup replaces what is on this computer now."
    />
    <BackupSummary
      counts={PREVIEW.counts}
      included={PREVIEW.included}
      header={
        <BackupArchiveHeader
          path="/Users/preview/Downloads/mausVoice-backup.mvbackup"
          preview={PREVIEW}
        />
      }
    />
    <BackupNotice tone="warning" title="Before you restore">
      <BackupNoticeList items={PREVIEW.compatibilityWarnings} />
      <Typography variant="body2" component="p" sx={{ mt: 1 }}>
        Some stored keys need to be entered again.
      </Typography>
      <BackupNoticeList items={PREVIEW.credentialIssues} />
    </BackupNotice>
    <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
      <Box aria-hidden sx={{ color: "warning.main", flexShrink: 0, mt: "2px" }}>
        <TriangleAlert size={16} strokeWidth={1.9} />
      </Box>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        This replaces your current data. It cannot be undone here.
      </Typography>
    </Stack>
  </Frame>
);

const RestoreProgress = () => (
  <Frame
    title="Restore from a backup"
    hint="Your current data stays in place if you stop."
    actions={<Button>Stop</Button>}
  >
    <BackupOperationStage
      title="Restoring your backup"
      description="Your current data is being replaced. Keep the app open."
      state={{ stage: "restoring", processedBytes: 64, totalBytes: 100 }}
    />
  </Frame>
);

const ClearState = () => (
  <Frame
    title="Clear local data"
    hint={null}
    actions={
      <>
        <Button>Cancel</Button>
        <Button color="error" variant="contained" disabled>
          Clear local data
        </Button>
      </>
    }
  >
    <BackupFlowHeader
      title="Reset this device"
      description="This cannot be undone. Your account and sign-in stay as they are."
    />
    <BackupNotice tone="warning" title="This removes">
      <BackupNoticeList
        items={[
          "Preferences and settings",
          "Your profile name and photo",
          "Dictionary entries",
          "Saved transcriptions and audio",
        ]}
      />
    </BackupNotice>
    <ConfirmationFixture phrase="clear" />
  </Frame>
);

const STATE_COMPONENTS: Record<FlowState, ComponentType> = {
  "create-destination": CreateDestination,
  "create-password": CreatePassword,
  "create-progress": CreateProgress,
  "create-result": CreateResult,
  "restore-open": RestoreOpen,
  "restore-review": RestoreReview,
  "restore-progress": RestoreProgress,
  clear: ClearState,
};

export const BackupFlowDemo = () => {
  const [state, setState] = useState<FlowState>("create-destination");
  const Current = STATE_COMPONENTS[state];
  return (
    <DemoSection
      title="Backup and restore"
      hint="One frame, one vocabulary. These states reuse the real dialog chrome and the real shared components; the data is fixture."
    >
      <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", mb: 3 }}>
        {STATES.map((option) => (
          <Button
            key={option.id}
            size="small"
            variant={option.id === state ? "contained" : "outlined"}
            onClick={() => setState(option.id)}
          >
            {option.label}
          </Button>
        ))}
      </Stack>
      <Current />
    </DemoSection>
  );
};
