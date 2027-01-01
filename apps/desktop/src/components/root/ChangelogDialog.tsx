import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { getVersion } from "@tauri-apps/api/app";
import { openExternalUrl } from "../../utils/open-url.utils";
import { formatMediumDate } from "../../utils/format.utils";
import { LAYERS } from "../../styles/layers";
import { GITHUB_RELEASES_PAGE_URL } from "@maus-inc/desktop-utils";
import { useCallback, useEffect, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { ReleaseNotesMarkdown } from "./ReleaseNotesMarkdown";
import {
  ChangelogEntry,
  ChangelogFetchError,
  fetchChangelog,
} from "../../actions/changelog.actions";
import { OVERLAY_RADIUS } from "../../styles/overlay";

const ChangelogErrorMessage = ({ error }: { error: unknown }) => {
  if (error instanceof ChangelogFetchError) {
    switch (error.code) {
      case "network":
        return (
          <FormattedMessage defaultMessage="Could not reach the release history." />
        );
      case "http":
        return (
          <FormattedMessage
            defaultMessage="The release history returned status {status}."
            values={{ status: error.status }}
          />
        );
      case "rate-limited":
        return (
          <FormattedMessage defaultMessage="GitHub is rate-limiting release history requests from this network. Try again later, or read the notes on the releases page." />
        );
      case "invalid-response":
        return (
          <FormattedMessage defaultMessage="The release history had an unexpected response." />
        );
    }
  }
  return <FormattedMessage defaultMessage="Could not load the changelog." />;
};

const normalizeVersion = (value: string): string =>
  value.replace(/^mausvoice[\s\-_]*v?/i, "").trim();

const ReleaseRow = ({
  entry,
  installed,
}: {
  entry: ChangelogEntry;
  installed: boolean;
}) => {
  const date = formatMediumDate(entry.date);
  return (
    <Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 0.5 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          {entry.version}
        </Typography>
        <Chip
          size="small"
          label={
            entry.prerelease ? (
              <FormattedMessage defaultMessage="Beta" />
            ) : (
              <FormattedMessage defaultMessage="Stable" />
            )
          }
          color={entry.prerelease ? "warning" : "success"}
          variant="outlined"
        />
        {installed && (
          <Chip
            size="small"
            label={<FormattedMessage defaultMessage="Installed" />}
            color="primary"
          />
        )}
        {date && (
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", ml: "auto" }}
          >
            {date}
          </Typography>
        )}
      </Stack>
      {entry.body ? (
        <ReleaseNotesMarkdown>{entry.body}</ReleaseNotesMarkdown>
      ) : (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="No notes for this release." />
        </Typography>
      )}
      <Button
        size="small"
        variant="text"
        sx={{ mt: 0.5, px: 0 }}
        onClick={() => openExternalUrl(entry.url, "the release notes page")}
      >
        <FormattedMessage defaultMessage="View on GitHub" />
      </Button>
    </Box>
  );
};

const CHANGELOG_SKELETON_RELEASES = [
  { id: "release-latest", versionWidth: 68, lines: ["88%", "74%", "56%"] },
  { id: "release-previous", versionWidth: 80, lines: ["82%", "64%"] },
] as const;

const ChangelogDialogSkeleton = () => {
  const intl = useIntl();
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({
        defaultMessage: "Loading release history...",
      })}
      data-testid="changelog-dialog-skeleton"
      spacing={2}
      divider={<Divider flexItem />}
      sx={{ pt: 1 }}
    >
      {CHANGELOG_SKELETON_RELEASES.map((release) => (
        <Box key={release.id}>
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", mb: 1 }}
          >
            <Box sx={{ ...barSx, width: release.versionWidth, height: 18 }} />
            <Box
              sx={{
                ...barSx,
                width: 48,
                height: 22,
                borderRadius: OVERLAY_RADIUS.pill,
              }}
            />
            <Box sx={{ ...barSx, width: 76, height: 12, ml: "auto" }} />
          </Stack>
          <Stack spacing={0.75}>
            {release.lines.map((lineWidth) => (
              <Box
                key={lineWidth}
                sx={{ ...barSx, width: lineWidth, height: 13 }}
              />
            ))}
          </Stack>
          <Box sx={{ ...barSx, width: 96, height: 14, mt: 1.25 }} />
        </Box>
      ))}
    </Stack>
  );
};

const ChangelogDialogBody = ({
  status,
  entries,
  error,
  installed,
  onRetry,
}: {
  status: "idle" | "loading" | "done" | "error";
  entries: ChangelogEntry[];
  error: unknown;
  installed: string;
  onRetry: () => void;
}) => {
  if (status === "loading" && entries.length === 0) {
    return <ChangelogDialogSkeleton />;
  }
  if (status === "error") {
    return (
      <Stack spacing={2} sx={{ py: 2 }}>
        <Alert severity="error">
          <ChangelogErrorMessage error={error} />
        </Alert>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" size="small" onClick={onRetry}>
            <FormattedMessage defaultMessage="Retry" />
          </Button>
          <Button
            variant="text"
            size="small"
            onClick={() =>
              openExternalUrl(GITHUB_RELEASES_PAGE_URL, "the releases page")
            }
          >
            <FormattedMessage defaultMessage="Open releases page" />
          </Button>
        </Stack>
      </Stack>
    );
  }
  if (status !== "done" && entries.length === 0) {
    return null;
  }
  if (entries.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
        <FormattedMessage defaultMessage="No releases found yet." />
      </Typography>
    );
  }
  return (
    <Stack spacing={2} divider={<Divider flexItem />} sx={{ pt: 1 }}>
      {entries.map((entry) => (
        <ReleaseRow
          key={entry.tag}
          entry={entry}
          installed={
            installed.length > 0 && normalizeVersion(entry.tag) === installed
          }
        />
      ))}
    </Stack>
  );
};

export const ChangelogDialog = ({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) => {
  const intl = useIntl();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down("sm"));
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">(
    "idle",
  );
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [installedVersion, setInstalledVersion] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    setStatus("loading");
    setError(null);
    getVersion()
      .then((version) => {
        if (!controller.signal.aborted) {
          setInstalledVersion(version);
        }
      })
      .catch(() => undefined);
    fetchChangelog(controller.signal).then(
      (rows) => {
        if (controller.signal.aborted) {
          return;
        }
        setEntries(rows);
        setStatus("done");
      },
      (fetchError: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setError(fetchError);
        setStatus("error");
      },
    );
    return () => controller.abort();
  }, [open, nonce]);

  const handleRetry = useCallback(() => {
    setNonce((value) => value + 1);
  }, []);

  const installed = normalizeVersion(installedVersion ?? "");

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      fullScreen={fullScreen}
      sx={{ zIndex: LAYERS.dialogRaised }}
    >
      <DialogTitle>
        <FormattedMessage defaultMessage="What's new" />
      </DialogTitle>
      <DialogContent
        dividers
        role="region"
        aria-label={intl.formatMessage({ defaultMessage: "What's new" })}
        tabIndex={0}
        sx={{
          minHeight: 0,
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
        }}
      >
        <ChangelogDialogBody
          status={status}
          entries={entries}
          error={error}
          installed={installed}
          onRetry={handleRetry}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="text" onClick={onClose}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
