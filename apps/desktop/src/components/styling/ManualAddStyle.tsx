import { Edit, PublicOutlined } from "@mui/icons-material";
import Add from "@mui/icons-material/Add";
import CheckBoxIcon from "@mui/icons-material/CheckBox";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import { Button, IconButton, Tooltip, Typography } from "@mui/material";
import type { Tone } from "@maus-inc/types";
import { useCallback, useId, useMemo } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { openToneEditorDialog } from "../../actions/tone.actions";
import { toggleActiveTone } from "../../actions/user.actions";
import { logOnRejection } from "../../utils/promise.utils";
import { useAppStore } from "../../store";
import {
  getActiveManualToneIds,
  getSortedToneIds,
  isToneReadOnly,
} from "../../utils/tone.utils";
import {
  MenuPopoverBuilder,
  type MenuPopoverItem,
} from "../common/MenuPopover";

const StyleSelectionIcon = ({
  active,
  lastActive,
}: {
  active: boolean;
  lastActive: boolean;
}) => {
  if (lastActive) {
    return (
      <Tooltip
        disableInteractive
        title={
          <FormattedMessage defaultMessage="At least one style must be selected." />
        }
      >
        <CheckBoxIcon fontSize="small" sx={{ color: "text.disabled" }} />
      </Tooltip>
    );
  }
  if (active) return <CheckBoxIcon fontSize="small" color="primary" />;
  return <CheckBoxOutlineBlankIcon fontSize="small" />;
};

export function ManualAddStyle() {
  const intl = useIntl();
  const triggerId = useId();
  const toneById = useAppStore((state) => state.toneById);
  const sortedToneIds = useAppStore((state) => getSortedToneIds(state));
  const activeToneIds = useAppStore((state) => getActiveManualToneIds(state));

  const allTones = useMemo(
    () => sortedToneIds.map((id) => toneById[id]).filter(Boolean) as Tone[],
    [sortedToneIds, toneById],
  );

  const activeSet = useMemo(() => new Set(activeToneIds), [activeToneIds]);

  const handleToggle = useCallback((toneId: string) => {
    logOnRejection(toggleActiveTone(toneId), "toggle active style");
  }, []);

  const openEditorAfterMenu = useCallback(
    (toneId: string, closeThen: (action: () => void) => void) =>
      (event: React.MouseEvent) => {
        event.stopPropagation();
        closeThen(() => openToneEditorDialog({ mode: "edit", toneId }));
      },
    [],
  );

  const menuItems = useMemo((): MenuPopoverItem[] => {
    const items: MenuPopoverItem[] = [];

    items.push({
      id: "create-style",
      kind: "listItem",
      leading: <Add fontSize="small" />,
      title: <FormattedMessage defaultMessage="New style" />,
      onClick: ({ closeThen }) => {
        closeThen(() => openToneEditorDialog({ mode: "create" }));
      },
    });
    items.push(
      { id: "available-styles", kind: "divider" },
      ...allTones.map((tone): MenuPopoverItem => {
        const isActive = activeSet.has(tone.id);
        const isGlobal = tone.isGlobal === true;
        const canEdit = !isToneReadOnly(tone);
        const canDeselect = isActive && activeSet.size > 1;
        const isLastActive = isActive && !canDeselect;

        return {
          id: `style-${tone.id}`,
          kind: "listItem",
          leading: (
            <StyleSelectionIcon active={isActive} lastActive={isLastActive} />
          ),
          title: (
            <Typography component="span" variant="body2" noWrap>
              {tone.name}
            </Typography>
          ),
          subtitle:
            isGlobal || isLastActive ? (
              <>
                {isGlobal && (
                  <FormattedMessage defaultMessage="This style is managed by your organization." />
                )}
                {isGlobal && isLastActive ? " " : null}
                {isLastActive && (
                  <FormattedMessage defaultMessage="At least one style must be selected." />
                )}
              </>
            ) : undefined,
          checked: isActive,
          trailing: isGlobal ? (
            <Tooltip
              disableInteractive
              title={
                <FormattedMessage defaultMessage="This style is managed by your organization." />
              }
            >
              <span>
                <IconButton size="small" disabled>
                  <PublicOutlined fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          ) : undefined,
          endAction: canEdit
            ? ({ closeThen }) => (
                <IconButton
                  role="menuitem"
                  tabIndex={-1}
                  aria-label={`${intl.formatMessage({ defaultMessage: "Edit style" })}: ${tone.name}`}
                  size="small"
                  onClick={openEditorAfterMenu(tone.id, closeThen)}
                >
                  <Edit fontSize="small" />
                </IconButton>
              )
            : undefined,
          onClick: () => {
            if (!isActive || canDeselect) handleToggle(tone.id);
          },
        };
      }),
    );

    return items;
  }, [allTones, activeSet, handleToggle, intl, openEditorAfterMenu]);

  return (
    <MenuPopoverBuilder
      items={menuItems}
      menuAriaLabelledBy={triggerId}
      compactViewportFallback
    >
      {({ ref, open, isOpen }) => (
        <Button
          id={triggerId}
          ref={ref}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          data-manual-style-add=""
          onClick={open}
          variant="contained"
          startIcon={<Add />}
        >
          <FormattedMessage defaultMessage="Add Style" />
        </Button>
      )}
    </MenuPopoverBuilder>
  );
}
