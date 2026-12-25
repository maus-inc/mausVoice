import {
  InputAdornment,
  MenuItem,
  Select,
  TextField,
  type SelectChangeEvent,
  type SxProps,
  type Theme,
} from "@mui/material";
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import {
  chromeSelectMenuItemSx,
  chromeSelectMenuProps,
  chromeMenuPaperSx,
  withSelectListboxLabel,
} from "../common/chromeMenu";
import { settingAnchorId } from "./settings-routes";

/**
 * The two controls the settings rows share.
 *
 * Both fill the row's control column, so a select on one row and a number
 * field on the next line up on the same edges instead of each taking whatever
 * width its contents happened to need.
 */

export type SettingSelectOption<Value extends string> = {
  value: Value;
  label: string;
  /** Rendered in place of `label` inside the menu row. */
  node?: ReactNode;
  /** Accessible name for the menu row when `node` replaces the visible text. */
  ariaLabel?: string;
  /** Stable hook for capture scripts. Never shown and never translated. */
  testId?: string;
};

export const SettingSelect = <Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  displayEmpty,
  renderValue,
  minWidth,
  menuMinWidth,
  testId,
}: {
  value: Value;
  options: SettingSelectOption<Value>[];
  onChange: (value: Value) => unknown;
  ariaLabel: string;
  /** Keeps a placeholder value selectable when no option matches. */
  displayEmpty?: boolean;
  /** Replaces the trigger's text, for a value that reads better as a glyph. */
  renderValue?: (value: Value) => ReactNode;
  minWidth?: number | Record<string, number>;
  /**
   * Floor for the open menu's width. The menu otherwise matches the trigger,
   * so rows whose options carry a preview need a wider menu to fit the label.
   */
  menuMinWidth?: number;
  /** Stable hook for capture scripts, on the trigger. */
  testId?: string;
}) => (
  <Select<Value>
    size="small"
    fullWidth
    value={value}
    aria-label={ariaLabel}
    displayEmpty={displayEmpty}
    renderValue={renderValue}
    sx={minWidth === undefined ? undefined : { minWidth }}
    SelectDisplayProps={
      (testId === undefined
        ? {}
        : { "data-setting-select": testId }) as HTMLAttributes<HTMLDivElement>
    }
    onChange={(event: SelectChangeEvent) => {
      void Promise.resolve(onChange(event.target.value as Value)).catch(
        () => {},
      );
    }}
    // MUI pins the open menu to the trigger's width unless autoWidth is set, which
    // clips option labels wider than the trigger. With a floor, the menu sizes
    // from its content and never drops below the floor.
    autoWidth={menuMinWidth !== undefined}
    MenuProps={withSelectListboxLabel(
      menuMinWidth === undefined
        ? chromeSelectMenuProps
        : {
            slotProps: {
              paper: {
                sx: [
                  chromeMenuPaperSx,
                  { minWidth: menuMinWidth },
                ] as SxProps<Theme>,
              },
            },
          },
      ariaLabel,
    )}
  >
    {options.map((option) => (
      <MenuItem
        key={option.value}
        value={option.value}
        aria-label={option.ariaLabel}
        data-option-id={option.testId}
        sx={chromeSelectMenuItemSx}
      >
        {option.node ?? option.label}
      </MenuItem>
    ))}
  </Select>
);

export type SettingNumberFieldProps = {
  /** The owning row supplies the visible label and description. */
  rowKey: string;
  value: string;
  onChange: (value: string) => void;
  /** Committed on blur and on Enter, never on each keystroke. */
  onCommit: () => void;
  /** Unit shown inside the field, so the number is never unitless. */
  unit?: string;
  /** Shown under the field when the value cannot be saved. */
  error?: string | null;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
};

export const SettingNumberField = ({
  rowKey,
  value,
  onChange,
  onCommit,
  unit,
  error,
  min,
  max,
  step = 1,
  disabled,
}: SettingNumberFieldProps) => {
  const rowId = settingAnchorId(rowKey);
  const inputId = `${rowId}-input`;
  const inputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  // An error can extend below a short viewport after Enter. Reveal it only
  // while this field still has focus; a blur must not pull the page away from
  // whatever the person clicked next.
  useEffect(() => {
    if (error && document.activeElement === inputRef.current) {
      errorRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [error]);

  return (
    <TextField
      id={inputId}
      inputRef={inputRef}
      size="small"
      fullWidth
      type="number"
      value={value}
      disabled={disabled}
      error={Boolean(error)}
      helperText={error ?? undefined}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          onCommit();
        }
      }}
      slotProps={{
        htmlInput: {
          min,
          max,
          step,
          inputMode: "numeric",
          "aria-labelledby": `${rowId}-label`,
          "aria-describedby": [
            `${rowId}-description`,
            error && `${inputId}-helper-text`,
          ]
            .filter(Boolean)
            .join(" "),
        },
        input: unit
          ? {
              endAdornment: (
                <InputAdornment position="end">{unit}</InputAdornment>
              ),
            }
          : undefined,
        formHelperText: error ? { role: "alert", ref: errorRef } : undefined,
      }}
      sx={{
        "& .MuiFormHelperText-root": {
          marginLeft: 0,
          textAlign: "right",
        },
      }}
    />
  );
};
