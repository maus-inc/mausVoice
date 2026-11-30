import { Stack } from "@mui/material";
import { useCallback } from "react";
import { useIntl } from "react-intl";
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
import { LocalModeNotice } from "../styling/LocalModeNotice";
import { ApiKeyList } from "./ApiKeyList";
import { LocalStyleProfileEditor } from "./LocalStyleProfileEditor";

export const AIPostProcessingConfiguration = () => {
  const intl = useIntl();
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
          {
            value: "api",
            label: intl.formatMessage({ defaultMessage: "API" }),
          },
          {
            value: "local",
            label: intl.formatMessage({ defaultMessage: "Local" }),
          },
          {
            value: "none",
            label: intl.formatMessage({ defaultMessage: "Off" }),
          },
        ]}
        ariaLabel={intl.formatMessage({
          defaultMessage: "Post-processing mode",
        })}
        align="center"
      />

      <AnimateSwitch activeKey={effectiveMode}>
        {effectiveMode === "none" && <LocalStylingNotice />}

        {effectiveMode === "local" && (
          <Stack spacing={2} sx={{ width: "100%" }}>
            <LocalModeNotice />
            <LocalStyleProfileEditor />
          </Stack>
        )}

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
