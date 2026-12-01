import type { ChangeEvent, ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Zap } from "lucide-react";
import { Box } from "@mui/material";
import { ProviderLogo } from "../../common/provider-logos/ProviderLogo";
import { useAppStore } from "../../../store";
import { setFastStyleShortDictationsEnabled } from "../../../actions/user.actions";
import { logOnRejection } from "../../../utils/promise.utils";
import {
  isLocalOnlyPostProcessing,
  isPostProcessingOff,
} from "../../../utils/post-processing.utils";
import { getMyUserPreferences } from "../../../utils/user.utils";
import { PostProcessingJobGlyph } from "../model-job-glyphs";
import { SettingGroup, SettingRow, SettingToggleRow } from "../SettingRow";
import { useSettingsAvailability } from "../settings-availability";
import { LocalModeNotice } from "../../styling/LocalModeNotice";
import { LocalStylingNotice } from "../../styling/LocalStylingNotice";
import {
  settingGlyphProps,
  settingsRowLeadingSlotFloor,
} from "../setting-row-chassis";

const NoticeRow = ({ children }: { children: ReactNode }) => (
  <Box sx={{ display: "flex", gap: 2, px: 2, py: 1.5 }}>
    {/* The row's leading lane, held open so the notice starts on the same
        column as the titles it explains. */}
    <Box
      aria-hidden
      sx={{ width: settingsRowLeadingSlotFloor, flexShrink: 0 }}
    />
    {children}
  </Box>
);

export const PostProcessingGroup = ({
  groqKeyChip,
  attentionChip,
  onOpenGroqKey,
  onOpenDialog,
}: {
  groqKeyChip: ReactNode;
  attentionChip?: ReactNode;
  onOpenGroqKey: () => void;
  onOpenDialog: () => void;
}) => {
  const availability = useSettingsAvailability();
  const fastStyleShortDictationsEnabled = useAppStore(
    (state) =>
      getMyUserPreferences(state)?.fastStyleShortDictationsEnabled ?? true,
  );
  const postProcessingOff = useAppStore(isPostProcessingOff);
  const postProcessingLocal = useAppStore(isLocalOnlyPostProcessing);

  const handleToggleFastStyleShortDictations = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    logOnRejection(
      setFastStyleShortDictationsEnabled(event.target.checked),
      "settings page: setFastStyleShortDictationsEnabled",
    );
  };

  return (
    <SettingGroup title={<FormattedMessage defaultMessage="Post processing" />}>
      <SettingRow
        settingKey="groq_api_key"
        title={<FormattedMessage defaultMessage="Groq API key" />}
        description={
          <FormattedMessage defaultMessage="Your own Groq key, for transcription and text generation." />
        }
        icon={<ProviderLogo provider="groq" size={settingGlyphProps.size} />}
        control={groqKeyChip}
        onClick={onOpenGroqKey}
      />
      <SettingRow
        settingKey="ai_post_processing"
        title={<FormattedMessage defaultMessage="AI post processing" />}
        description={
          <FormattedMessage defaultMessage="Cleanup and rewriting applied to dictated text before it is inserted." />
        }
        icon={<PostProcessingJobGlyph {...settingGlyphProps} />}
        control={attentionChip}
        onClick={onOpenDialog}
      />
      {availability.fast_styling_for_short_dictations && (
        <SettingToggleRow
          settingKey="fast_styling_for_short_dictations"
          title={
            <FormattedMessage defaultMessage="Fast styling for short dictations" />
          }
          description={
            <FormattedMessage defaultMessage="Style a word, a sentence, or about two sentences on your device instead of waiting for the post-processing provider. Longer dictations use the provider, and a local style always runs on this device." />
          }
          icon={<Zap {...settingGlyphProps} />}
          checked={fastStyleShortDictationsEnabled}
          onChange={handleToggleFastStyleShortDictations}
        />
      )}
      {postProcessingLocal && (
        <NoticeRow>
          <LocalModeNotice />
        </NoticeRow>
      )}
      {postProcessingOff && (
        <NoticeRow>
          <LocalStylingNotice />
        </NoticeRow>
      )}
    </SettingGroup>
  );
};
