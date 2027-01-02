import { Stack } from "@mui/material";
import { useCallback } from "react";
import {
  setPreferredTranscriptionApiKeyId,
  setPreferredTranscriptionMode,
} from "../../actions/user.actions";
import { useAppStore } from "../../store";
import { type TranscriptionMode } from "../../types/ai.types";
import { getEffectiveTranscriptionMode } from "../../utils/user.utils";
import { AnimateSwitch } from "../common/AnimateIn";
import { SegmentedControl } from "../common/SegmentedControl";
import { ApiKeyList } from "./ApiKeyList";
import { LocalModelManager } from "./local-models/LocalModelManager";

/**
 * The transcription configuration shared by Settings and onboarding: a mode
 * switch over two panels. The local panel owns its catalogue, device summary
 * and download lifecycle; this shell only decides which panel is on screen and
 * keeps the API key selection untouched.
 */
export const AITranscriptionConfiguration = ({
  compactCards = false,
}: {
  compactCards?: boolean;
}) => {
  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);

  const handleModeChange = useCallback((mode: TranscriptionMode) => {
    void setPreferredTranscriptionMode(mode).catch(() => {});
  }, []);

  const handleApiKeyChange = useCallback((id: string | null) => {
    void setPreferredTranscriptionApiKeyId(id).catch(() => {});
  }, []);

  return (
    <Stack
      spacing={3}
      sx={{
        alignItems: "flex-start",
        width: "100%",
      }}
    >
      <SegmentedControl<TranscriptionMode>
        value={effectiveMode}
        onChange={handleModeChange}
        options={[
          { value: "api", label: "API" },
          { value: "local", label: "Local" },
        ]}
        ariaLabel="Processing mode"
        align="center"
      />

      <AnimateSwitch activeKey={effectiveMode}>
        {effectiveMode === "local" && (
          <LocalModelManager compact={compactCards} />
        )}

        {effectiveMode === "api" && (
          <ApiKeyList
            selectedApiKeyId={transcription.selectedApiKeyId}
            onChange={handleApiKeyChange}
            context="transcription"
            compactCards={compactCards}
          />
        )}
      </AnimateSwitch>
    </Stack>
  );
};
