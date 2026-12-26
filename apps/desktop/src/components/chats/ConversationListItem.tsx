import { Ellipsis, Trash2 } from "lucide-react";
import { Box, IconButton, ListItemButton, ListItemText } from "@mui/material";
import { useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { Conversation } from "@maus-inc/types";
import { formatShortDate, formatShortTime } from "../../utils/date.utils";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import { surfaces, text } from "../../styles/palette";
import {
  MenuPopoverBuilder,
  type MenuPopoverItem,
} from "../common/MenuPopover";
import {
  isEditableTarget,
  useContextMenu,
  type ContextMenuItem,
} from "../common/ContextMenu";

type ConversationListItemProps = {
  conversation: Conversation;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
};

type TimestampTextProps = {
  value: string;
  hidden: boolean;
  /** Vertical offset while hidden, so the swap reads as a slide, not a blink. */
  hiddenShift: number;
};

const TimestampText = ({ value, hidden, hiddenShift }: TimestampTextProps) => (
  <Box
    component="span"
    aria-hidden={hidden ? "true" : undefined}
    sx={{
      gridArea: "1 / 1",
      opacity: hidden ? 0 : 1,
      transform: hidden ? `translateY(${hiddenShift}px)` : "none",
      transition: [cssTransition("opacity"), cssTransition("transform")].join(
        ", ",
      ),
      // Users who prefer reduced motion get an instant swap with no slide.
      "@media (prefers-reduced-motion: reduce)": {
        transform: "none",
        transition: "none",
      },
    }}
  >
    {value}
  </Box>
);

export const ConversationListItem = ({
  conversation,
  selected,
  onSelect,
  onDelete,
}: ConversationListItemProps) => {
  const intl = useIntl();
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const ctxMenu = useContextMenu();

  // The row rests on the short date. Hover, row selection, or an open
  // options menu reveals the precise time.
  const showTime = hovered || selected || menuOpen;

  // No rename entry point exists for conversations (chat.actions has no
  // renameConversation), so the context menu carries only Delete. Reuses the
  // page-wired `onDelete` handler (which calls deleteConversation) rather than
  // forking the delete path.
  const contextMenuItems = useMemo<ContextMenuItem[]>(
    () => [
      {
        label: intl.formatMessage({ defaultMessage: "Delete conversation" }),
        icon: <Trash2 size={16} strokeWidth={1.9} />,
        danger: true,
        onClick: onDelete,
      },
    ],
    [onDelete, intl],
  );

  const menuItems = useMemo<MenuPopoverItem[]>(
    () => [
      {
        id: "delete",
        kind: "listItem",
        title: intl.formatMessage({ defaultMessage: "Delete" }),
        leading: <Trash2 size={16} strokeWidth={1.9} />,
        onClick: ({ close }) => {
          close();
          onDelete();
        },
      },
    ],
    [intl, onDelete],
  );

  return (
    <Box
      component="div"
      data-conversation-row={conversation.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      sx={{ position: "relative" }}
      onContextMenu={(e) => {
        // Yield right-clicks on editable text to the provider's clipboard menu.
        if (isEditableTarget(e.target)) return;
        ctxMenu.handleContextMenu(
          e.nativeEvent,
          contextMenuItems,
          intl.formatMessage({ defaultMessage: "Context menu" }),
        );
      }}
    >
      <ListItemButton
        selected={selected}
        data-conversation-select
        aria-current={selected ? "true" : undefined}
        data-active={selected ? "true" : undefined}
        onClick={onSelect}
        sx={{
          borderRadius: 1.5,
          py: 0.75,
          px: 1,
          minHeight: 36,
          pr: 4.25,
          "&:hover": {
            bgcolor: "action.hover",
          },
        }}
      >
        {/* ListItemText slots are required here. The MuiListItemButton theme
           re-colors `.MuiListItemText-primary/secondary` when the row is
           selected, which keeps the timestamp readable on the inverted
           selected background in light mode. Hand-rolled Typography children
           keep `text.secondary` there and turn invisible. */}
        <ListItemText
          primary={conversation.title}
          secondary={
            <Box component="span" sx={{ display: "inline-grid" }}>
              <TimestampText
                value={formatShortDate(intl, conversation.updatedAt)}
                hidden={showTime}
                hiddenShift={-3}
              />
              <TimestampText
                value={formatShortTime(intl, conversation.updatedAt)}
                hidden={!showTime}
                hiddenShift={3}
              />
            </Box>
          }
          slotProps={{
            primary: {
              variant: "body2",
              noWrap: true,
              sx: { lineHeight: 1.3 },
            },
            secondary: {
              variant: "caption",
              sx: { lineHeight: 1.2 },
            },
          }}
          sx={{ my: 0 }}
        />
      </ListItemButton>
      <MenuPopoverBuilder
        items={menuItems}
        onOpenChange={setMenuOpen}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {({ ref, open, isOpen }) => (
          <IconButton
            ref={ref}
            size="small"
            aria-label={intl.formatMessage(
              { defaultMessage: "More options for {title}" },
              {
                title:
                  conversation.title.trim() ||
                  intl.formatMessage({ defaultMessage: "New conversation" }),
              },
            )}
            aria-haspopup="menu"
            aria-expanded={isOpen}
            onMouseDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              open(e);
            }}
            sx={(theme) => ({
              position: "absolute",
              right: 4,
              top: "50%",
              transform: "translateY(-50%)",
              color: selected ? surfaces.light.level1 : undefined,
              ...theme.applyStyles("dark", {
                color: selected ? text.dark.primary : undefined,
              }),
              opacity: hovered || selected || isOpen ? 1 : 0,
              pointerEvents: hovered || selected || isOpen ? "auto" : "none",
              "@media (hover: hover)": {
                "[data-conversation-row]:hover &": {
                  opacity: 1,
                  pointerEvents: "auto",
                },
              },
              "&:focus-within, &:focus-visible": {
                opacity: 1,
                pointerEvents: "auto",
              },
              transition: cssTransition("opacity", duration.fast, easeOutQuint),
              "@media (prefers-reduced-motion: reduce)": {
                transition: "none",
              },
            })}
          >
            <Ellipsis size={16} strokeWidth={1.9} />
          </IconButton>
        )}
      </MenuPopoverBuilder>
      {ctxMenu.renderMenu()}
    </Box>
  );
};
