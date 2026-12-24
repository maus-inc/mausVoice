import { Edit, Public } from "@mui/icons-material";
import {
  Box,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Tooltip,
  Typography,
  type SxProps,
  type Theme,
} from "@mui/material";
import type { Tone } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { setLocalStorageValue } from "../../actions/local-storage.actions";
import { openToneEditorDialog } from "../../actions/tone.actions";
import { useAppStore } from "../../store";
import { visuallyHidden } from "../../styles/a11y";
import {
  MenuPopoverBuilder,
  type MenuPopoverItem,
} from "../common/MenuPopover";
import { toneNeedsLlm } from "../../utils/post-processing.utils";
import { getSortedToneIds, isToneReadOnly } from "../../utils/tone.utils";
import { getMyUserPreferences } from "../../utils/user.utils";

type ToneSelectProps = {
  value: string | null | undefined;
  onToneChange: (toneId: string | null) => void;
  addToneTargetId?: string | null;
  disabled?: boolean;
  formControlSx?: SxProps<Theme>;
  selectSize?: "small" | "medium";
  trueDefault?: boolean;
  /**
   * Whether AI post-processing is off. Styles that only a provider can apply
   * then say so in the menu instead of promising text the app will not produce.
   */
  postProcessingOff?: boolean;
} & (
  { label: string; ariaLabel?: never } | { label?: never; ariaLabel: string }
);

type ToneOptionLabelProps = {
  tone: Tone;
  postProcessingOff: boolean;
};

const ToneOptionLabel = ({ tone, postProcessingOff }: ToneOptionLabelProps) => {
  const intl = useIntl();

  return (
    <Stack
      direction="row"
      sx={{
        alignItems: "center",
        justifyContent: "space-between",
        width: "100%",
      }}
    >
      <Stack sx={{ minWidth: 0 }}>
        <div>{tone.name}</div>
        {tone.isGlobal && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ whiteSpace: "normal", overflowWrap: "anywhere" }}
          >
            <FormattedMessage defaultMessage="This is a global style and cannot be edited" />
          </Typography>
        )}
        {postProcessingOff && toneNeedsLlm(tone) && (
          <Typography variant="caption" color="text.secondary">
            <FormattedMessage defaultMessage="Needs AI" />
          </Typography>
        )}
      </Stack>
      {tone.isGlobal ? (
        <Tooltip
          title={intl.formatMessage({
            defaultMessage: "This is a global style and cannot be edited",
          })}
        >
          <Public fontSize="small" sx={{ color: "text.secondary" }} />
        </Tooltip>
      ) : null}
    </Stack>
  );
};

type ToneValueInput = {
  trueDefault?: boolean;
  defaultTone?: Tone | null;
  toneById: Record<string, Tone>;
};

/** What the closed control shows: the style name, or a default label. */
const renderToneValue = (
  selected: string | null,
  { trueDefault, defaultTone, toneById }: ToneValueInput,
) => {
  if (!selected) {
    return defaultTone && !trueDefault ? (
      <FormattedMessage
        defaultMessage="Default ({toneName})"
        values={{ toneName: defaultTone.name }}
      />
    ) : (
      <FormattedMessage defaultMessage="Default" />
    );
  }

  return toneById[selected]?.name ?? selected;
};

const ToneSelectLabel = ({
  label,
  ariaLabel,
  id,
}: {
  label?: string;
  ariaLabel?: string;
  id: string;
}) =>
  label ? (
    <InputLabel id={id} shrink>
      {label}
    </InputLabel>
  ) : (
    <Box component="span" id={id} sx={visuallyHidden}>
      {ariaLabel}
    </Box>
  );

const useToneSelection = (onToneChange: ToneSelectProps["onToneChange"]) => {
  const [menuOpen, setMenuOpen] = useState(false);

  const handleToneChange = useCallback(
    (event: SelectChangeEvent<string>) => {
      const toneId = event.target.value === "" ? null : event.target.value;
      setLocalStorageValue("mausvoice:checklist-writing-style", true);
      onToneChange(toneId);
    },
    [onToneChange],
  );

  const handleSelectOpen = useCallback(() => setMenuOpen(true), []);
  const handleSelectClose = useCallback(() => setMenuOpen(false), []);

  return {
    menuOpen,
    handleToneChange,
    handleSelectOpen,
    handleSelectClose,
  };
};

/** Creation and editing commands stay outside the style-selection listbox. */
const ToneManagementMenu = ({
  tones,
  labelId,
  addToneTargetId,
  disabled,
}: {
  tones: Tone[];
  labelId: string;
  addToneTargetId: string | null;
  disabled: boolean;
}) => {
  const intl = useIntl();
  const manageLabelId = useId();
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const manageRef = useRef<HTMLButtonElement>(null);
  const editableTones = tones.filter((tone) => !isToneReadOnly(tone));
  const editItems: MenuPopoverItem[] = editableTones.map((tone) => ({
    id: tone.id,
    kind: "listItem",
    title: tone.name,
    onClick: ({ closeThen }) =>
      closeThen(() => openToneEditorDialog({ mode: "edit", toneId: tone.id })),
  }));
  const manageItems: MenuPopoverItem[] = [
    {
      id: "create-tone",
      kind: "listItem",
      title: intl.formatMessage({ defaultMessage: "New style" }),
      onClick: ({ closeThen }) =>
        closeThen(() =>
          openToneEditorDialog({ mode: "create", targetId: addToneTargetId }),
        ),
    },
    ...(editItems.length
      ? [{ id: "tone-divider", kind: "divider" as const }, ...editItems]
      : []),
  ];
  return (
    <MenuPopoverBuilder
      items={manageItems}
      sx={{ maxWidth: 320 }}
      menuAriaLabelledBy={`${manageLabelId} ${labelId}`}
    >
      {({ ref, open, isOpen }) => (
        <Tooltip
          disableInteractive
          title={intl.formatMessage({ defaultMessage: "Manage styles" })}
          open={tooltipOpen && !isOpen}
          onOpen={() => setTooltipOpen(true)}
          onClose={(event) => {
            if (
              event.type === "mouseleave" &&
              document.activeElement === manageRef.current
            )
              return;
            setTooltipOpen(false);
          }}
        >
          <span>
            <IconButton
              ref={(node) => {
                manageRef.current = node;
                ref(node);
              }}
              size="small"
              disabled={disabled}
              aria-labelledby={`${manageLabelId} ${labelId}`}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={(event) => {
                setTooltipOpen(false);
                open(event);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && tooltipOpen && !isOpen) {
                  event.stopPropagation();
                  setTooltipOpen(false);
                }
              }}
            >
              <Box component="span" id={manageLabelId} sx={visuallyHidden}>
                {intl.formatMessage({ defaultMessage: "Manage styles" })}
              </Box>
              <Edit fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      )}
    </MenuPopoverBuilder>
  );
};

export const ToneSelect = ({
  value,
  onToneChange,
  addToneTargetId = null,
  disabled = false,
  formControlSx,
  selectSize = "small",
  label,
  ariaLabel,
  trueDefault,
  postProcessingOff = false,
}: ToneSelectProps) => {
  const labelId = useId();
  const toneById = useAppStore((state) => state.toneById);
  const defaultTone = useAppStore((state) => {
    const userPreferences = getMyUserPreferences(state);
    return getRec(state.toneById, userPreferences?.activeToneId);
  });

  const sortedToneIds = useAppStore((state) => getSortedToneIds(state));
  const tones = useMemo(
    () => sortedToneIds.map((id) => toneById[id]).filter(Boolean) as Tone[],
    [sortedToneIds, toneById],
  );

  const { menuOpen, handleToneChange, handleSelectOpen, handleSelectClose } =
    useToneSelection(onToneChange);

  const resolvedValue = getRec(toneById, value)?.id ?? "default";

  return (
    <Stack
      direction="row"
      spacing={0.5}
      sx={{ alignItems: "center", minWidth: 0 }}
    >
      <FormControl size={selectSize} sx={formControlSx}>
        <ToneSelectLabel label={label} ariaLabel={ariaLabel} id={labelId} />
        <Select
          labelId={labelId}
          open={menuOpen}
          onOpen={handleSelectOpen}
          onClose={handleSelectClose}
          value={resolvedValue}
          displayEmpty
          onChange={handleToneChange}
          size={selectSize}
          disabled={disabled}
          label={label}
          renderValue={(selected) =>
            renderToneValue(selected, {
              trueDefault,
              defaultTone,
              toneById,
            })
          }
        >
          {tones.map((tone) => (
            <MenuItem key={tone.id} value={tone.id}>
              <ToneOptionLabel
                tone={tone}
                postProcessingOff={postProcessingOff}
              />
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <ToneManagementMenu
        tones={tones}
        labelId={labelId}
        addToneTargetId={addToneTargetId}
        disabled={disabled}
      />
    </Stack>
  );
};
