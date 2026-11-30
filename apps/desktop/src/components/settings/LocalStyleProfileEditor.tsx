import { FormControlLabel, Stack, Switch, Typography } from "@mui/material";
import { useIntl } from "react-intl";
import { useLocalStorage } from "../../hooks/local-storage.hooks";
import { SettingSelect } from "./SettingRowControls";
import {
  DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS,
  LOCAL_STYLE_CLEANUP_OPTIONS,
  LOCAL_STYLE_CONCISION_OPTIONS,
  LOCAL_STYLE_CONTRACTIONS_OPTIONS,
  LOCAL_STYLE_CUSTOM_STORAGE_KEY,
  LOCAL_STYLE_FORMAT_OPTIONS,
  LOCAL_STYLE_PARAGRAPH_OPTIONS,
  LOCAL_STYLE_REGIONAL_OPTIONS,
  LOCAL_STYLE_REGISTER_OPTIONS,
  LOCAL_STYLE_STRICTNESS_OPTIONS,
  type LocalStyleCustomOptions,
} from "../../utils/local-style";

const LocalOptionRow = ({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) => (
  <Stack
    direction="row"
    spacing={2}
    sx={{ alignItems: "center", justifyContent: "space-between" }}
  >
    <Typography variant="body2" sx={{ color: "text.primary" }}>
      {label}
    </Typography>
    <Stack sx={{ minWidth: 190 }}>{children}</Stack>
  </Stack>
);

/**
 * The options behind the Local custom style.
 *
 * Device-local by design: a profile is a setting for this computer, and it
 * carries no transcript content. Every control maps to one engine option, so a
 * user can tell what changed without reading a prompt.
 */
export const LocalStyleProfileEditor = () => {
  const intl = useIntl();
  const [stored, setStored] = useLocalStorage<Partial<LocalStyleCustomOptions>>(
    LOCAL_STYLE_CUSTOM_STORAGE_KEY,
    DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS,
  );
  const value: LocalStyleCustomOptions = {
    ...DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS,
    ...stored,
    cleanup: {
      ...DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS.cleanup,
      ...stored.cleanup,
    },
  };

  const update = <Key extends keyof LocalStyleCustomOptions>(
    key: Key,
    next: LocalStyleCustomOptions[Key],
  ) => setStored({ ...value, [key]: next });

  return (
    <Stack spacing={1.5} sx={{ width: "100%" }}>
      <Typography variant="body2" color="text.secondary">
        {intl.formatMessage({
          defaultMessage:
            "These options apply to the Local custom style. Choose it in the style list to use them.",
        })}
      </Typography>
      <LocalOptionRow label={intl.formatMessage({ defaultMessage: "Format" })}>
        <SettingSelect
          value={value.format}
          options={LOCAL_STYLE_FORMAT_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("format", next)}
          ariaLabel={intl.formatMessage({ defaultMessage: "Local format" })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Register" })}
      >
        <SettingSelect
          value={value.register}
          options={LOCAL_STYLE_REGISTER_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("register", next)}
          ariaLabel={intl.formatMessage({ defaultMessage: "Local register" })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Concision" })}
      >
        <SettingSelect
          value={value.concision}
          options={LOCAL_STYLE_CONCISION_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("concision", next)}
          ariaLabel={intl.formatMessage({ defaultMessage: "Local concision" })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Correction strictness" })}
      >
        <SettingSelect
          value={value.strictness}
          options={LOCAL_STYLE_STRICTNESS_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("strictness", next)}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Local correction strictness",
          })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Contractions" })}
      >
        <SettingSelect
          value={value.contractions}
          options={LOCAL_STYLE_CONTRACTIONS_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("contractions", next)}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Local contractions",
          })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Regional spelling" })}
      >
        <SettingSelect
          value={value.regionalSpelling}
          options={LOCAL_STYLE_REGIONAL_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("regionalSpelling", next)}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Local regional spelling",
          })}
        />
      </LocalOptionRow>
      <LocalOptionRow
        label={intl.formatMessage({ defaultMessage: "Paragraphs" })}
      >
        <SettingSelect
          value={value.paragraphs}
          options={LOCAL_STYLE_PARAGRAPH_OPTIONS.map((option) => ({
            value: option.value,
            label: intl.formatMessage(option.label),
          }))}
          onChange={(next) => update("paragraphs", next)}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Local paragraphs",
          })}
        />
      </LocalOptionRow>
      <Typography
        variant="subtitle2"
        component="p"
        sx={{ color: "text.primary", pt: 1 }}
      >
        {intl.formatMessage({ defaultMessage: "Cleanup" })}
      </Typography>
      {LOCAL_STYLE_CLEANUP_OPTIONS.map((option) => {
        const controlId = `local-style-cleanup-${option.key}`;
        return (
          <FormControlLabel
            key={option.key}
            control={
              <Switch
                id={controlId}
                checked={value.cleanup[option.key]}
                onChange={(event) =>
                  update("cleanup", {
                    ...value.cleanup,
                    [option.key]: event.target.checked,
                  })
                }
              />
            }
            label={
              <Stack spacing={0}>
                <Typography variant="body2" sx={{ color: "text.primary" }}>
                  {intl.formatMessage(option.label)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {intl.formatMessage(option.description)}
                </Typography>
              </Stack>
            }
            sx={{ alignItems: "flex-start", mx: 0 }}
          />
        );
      })}
    </Stack>
  );
};
