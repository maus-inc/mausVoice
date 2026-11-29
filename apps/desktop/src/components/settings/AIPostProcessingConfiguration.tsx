import { Stack } from "@mui/material";
import { useCallback } from "react";
import {
  setPreferredPostProcessingApiKeyId,
  setPreferredPostProcessingMode,
} from "../../actions/user.actions";
import { useAppStore } from "../../store";
import { getEffectivePostProcessingMode } from "../../utils/user.utils";
import { type PostProcessingMode } from "../../types/ai.types";
import { AnimateSwitch } from "../common/AnimateIn";
import { SegmentedControl } from "../common/SegmentedControl";
import { LocalStylingNotice } from "../styling/LocalStylingNotice";
import { ApiKeyList } from "./ApiKeyList";

export function maybeArrayElements<T>(visible: boolean, values: T[]): T[] {
  return visible ? values : [];
}

export const AIPostProcessingConfiguration = () => {
  const postProcessing = useAppStore(
    (state) => state.settings.aiPostProcessing,
  );
  const effectiveMode = useAppStore(getEffectivePostProcessingMode);

  const handleModeChange = useCallback((mode: PostProcessingMode) => {
    void setPreferredPostProcessingMode(mode).catch(() => {});
  }, []);

  const handleApiKeyChange = useCallback((id: string | null) => {
    void setPreferredPostProcessingApiKeyId(id).catch(() => {});
  }, []);

  return (
    <Stack
      spacing={3}
      sx={{
        alignItems: "flex-start",
        width: "100%",
      }}
    >
      <SegmentedControl<PostProcessingMode>
        value={effectiveMode}
        onChange={handleModeChange}
        options={[
          { value: "api", label: "API" },
          { value: "none", label: "Off" },
        ]}
        ariaLabel="Post-processing mode"
        align="center"
      />

      <AnimateSwitch activeKey={effectiveMode}>
        {effectiveMode === "none" && <LocalStylingNotice />}

        {effectiveMode === "api" && (
          <ApiKeyList
            selectedApiKeyId={postProcessing.selectedApiKeyId}
            onChange={handleApiKeyChange}
            context="post-processing"
          />
        )}
      </AnimateSwitch>
    </Stack>
  );
};
