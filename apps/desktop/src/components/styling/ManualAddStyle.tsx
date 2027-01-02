import { Edit, PublicOutlined } from "@mui/icons-material";
import Add from "@mui/icons-material/Add";
import CheckBoxIcon from "@mui/icons-material/CheckBox";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import { Button, IconButton, Typography } from "@mui/material";
import type { Tone } from "@maus-inc/types";
import { useCallback, useId, useMemo } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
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
      <CheckBoxIcon
        fontSize="small"
        aria-hidden="true"
        sx={{ color: "text.disabled" }}
      />
    );
  }
  if (active) return <CheckBoxIcon fontSize="small" color="primary" />;
  return <CheckBoxOutlineBlankIcon fontSize="small" />;
};

const styleSubtitle = (isGlobal: boolean, isLastActive: boolean) => {
  if (!isGlobal && !isLastActive) return undefined;
  return (
    <>
      {isGlobal ? (
        <FormattedMessage defaultMessage="This style is managed by your organization." />
      ) : null}
      {isGlobal && isLastActive ? " " : null}
      {isLastActive ? (
        <FormattedMessage defaultMessage="At least one style must be selected." />
      ) : null}
    </>
  );
};

const managedBadge = (isGlobal: boolean) =>
  isGlobal ? (
    <PublicOutlined
      fontSize="small"
      aria-hidden="true"
      sx={{ color: "text.secondary" }}
    />
  ) : undefined;

const toneMenuFlags = (tone: Tone, activeSet: Set<string>) => {
  const isActive = activeSet.has(tone.id);
  const canDeselect = isActive && activeSet.size > 1;
  return {
    isActive,
    isGlobal: tone.isGlobal === true,
    isLastActive: isActive && !canDeselect,
    canDeselect,
  };
};

const toggleUnlessLastActive = (
  isActive: boolean,
  canDeselect: boolean,
  onToggle: () => void,
): void => {
  if (!isActive || canDeselect) onToggle();
};

const buildToneMenuItem = ({
  tone,
  activeSet,
  intl,
  onToggle,
  openEditorAfterMenu,
}: {
  tone: Tone;
  activeSet: Set<string>;
  intl: IntlShape;
  onToggle: (toneId: string) => void;
  openEditorAfterMenu: (
    toneId: string,
    closeThen: (action: () => void) => void,
  ) => (event: React.MouseEvent) => void;
}): MenuPopoverItem => {
  const { isActive, isGlobal, isLastActive, canDeselect } = toneMenuFlags(
    tone,
    activeSet,
  );
  return {
    id: `style-${tone.id}`,
    kind: "listItem",
    leading: <StyleSelectionIcon active={isActive} lastActive={isLastActive} />,
    title: (
      <Typography component="span" variant="body2" noWrap>
        {tone.name}
      </Typography>
    ),
    subtitle: styleSubtitle(isGlobal, isLastActive),
    checked: isActive,
    trailing: managedBadge(isGlobal),
    endAction: isToneReadOnly(tone)
      ? undefined
      : ({ closeThen }) => (
          <IconButton
            role="menuitem"
            tabIndex={-1}
            aria-label={`${intl.formatMessage({ defaultMessage: "Edit style" })}: ${tone.name}`}
            size="small"
            onClick={openEditorAfterMenu(tone.id, closeThen)}
          >
            <Edit fontSize="small" />
          </IconButton>
        ),
    onClick: () =>
      toggleUnlessLastActive(isActive, canDeselect, () => onToggle(tone.id)),
  };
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
      ...allTones.map((tone): MenuPopoverItem =>
        buildToneMenuItem({
          tone,
          activeSet,
          intl,
          onToggle: handleToggle,
          openEditorAfterMenu,
        }),
      ),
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
