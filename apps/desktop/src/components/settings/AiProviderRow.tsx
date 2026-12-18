import type { ApiKeyProvider } from "@maus-inc/types";
import { Chip } from "@mui/material";
import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import type { AiProviderSummary } from "../../utils/ai-provider-summary.utils";
import { providerRowContent } from "../../utils/ai-provider-row-content.utils";
import {
  hasProviderLogo,
  ProviderLogo,
} from "../common/provider-logos/ProviderLogo";
import { SettingRow } from "./SettingRow";
import { settingGlyphProps } from "./setting-row-chassis";

/**
 * The credential's condition, for the states that have one.
 *
 * The words are written out here rather than read from a table because the
 * message extractor only sees a literal `defaultMessage`; a lookup would ship
 * chips that never reach the catalog. A state with no credential — loading, a
 * local or switched-off task — has nothing for a chip to add, since the title
 * already says it.
 */
const ProviderStatusChip = ({ kind }: { kind: AiProviderSummary["kind"] }) => {
  switch (kind) {
    case "configured":
      // Success, as this chip has always read: the row is about whether the
      // task can run, and a neutral chip for "it can" reads as "nothing to
      // say" beside the warning chips it sits next to.
      return (
        <Chip
          size="small"
          color="success"
          label={<FormattedMessage defaultMessage="Configured" />}
        />
      );
    case "needs-reentry":
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Re-enter key" />}
        />
      );
    case "needs-attention":
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Needs attention" />}
        />
      );
    case "missing-key":
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Missing key" />}
        />
      );
    case "unknown-provider":
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Unsupported provider" />}
        />
      );
    case "needs-setup":
      // Warning, not success: the task is silently doing nothing until a model
      // is picked, which is exactly what the chip has to make visible.
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Model needed" />}
        />
      );
    case "unsupported-for-task":
      // Warning, not success: the task will not run as configured. The label
      // says what is wrong with this task rather than repeating the generic
      // "Needs attention", so the row and its chip do not say the same thing
      // twice.
      return (
        <Chip
          size="small"
          color="warning"
          label={<FormattedMessage defaultMessage="Cannot do this task" />}
        />
      );
    case "loading":
    case "local":
    case "off":
      return null;
  }
};

/**
 * The row's leading mark: the provider's own artwork when this build ships it,
 * and the job's glyph otherwise.
 *
 * Identity, not decoration: when the row says OpenAI, the mark should be the
 * OpenAI mark, and when the row says Off or On this computer there is no
 * provider to show. A provider without vendored artwork (a self-hosted server,
 * a newer provider) keeps the job's glyph so the row still leads with
 * something at the shared scale.
 */
const leadingMark = (provider: ApiKeyProvider | null, fallback: ReactNode) =>
  provider && hasProviderLogo(provider) ? (
    <ProviderLogo provider={provider} size={settingGlyphProps.size} />
  ) : (
    fallback
  );

/**
 * One task's provider row: which provider does this job and which saved key
 * answers for it.
 *
 * The title is the answer to "which provider", so it cannot be a fixed label
 * per task. The task moves into the description, because a page whose two rows
 * name OpenAI and Groq and never say what either is for leaves the reader to
 * infer it from the group heading above. The row opens the dialog that owns
 * the choice, so a person who wants another provider adds one there instead of
 * being handed a single provider's key form.
 */
export const AiProviderRow = ({
  settingKey,
  task,
  summary,
  fallbackGlyph,
  onClick,
  keyAttentionKind,
}: {
  settingKey: string;
  task: string;
  summary: AiProviderSummary;
  /** The job's own glyph, for the states with no provider mark to draw. */
  fallbackGlyph: ReactNode;
  onClick: () => void;
  /** When the row is in a credential-free mode (local/off) but the selected
   * key needs attention, this overrides the chip so the row stays actionable. */
  keyAttentionKind?: "needs-reentry" | "needs-attention" | null;
}) => {
  const provider = "provider" in summary ? summary.provider : null;
  const content = providerRowContent(summary, task);
  // A credential-free mode still needs to flag a key that needs repair:
  // the row stays actionable even when transcription is local or post
  // processing is off.
  const chipKind =
    (summary.kind === "local" || summary.kind === "off") && keyAttentionKind
      ? keyAttentionKind
      : summary.kind;

  return (
    <SettingRow
      settingKey={settingKey}
      title={content.title}
      description={content.description}
      icon={leadingMark(provider, fallbackGlyph)}
      control={<ProviderStatusChip kind={chipKind} />}
      onClick={onClick}
    />
  );
};
