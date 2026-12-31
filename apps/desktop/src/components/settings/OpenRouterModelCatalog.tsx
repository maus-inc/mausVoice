import {
  Box,
  Button,
  Divider,
  IconButton,
  InputAdornment,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { OpenRouterModel } from "@maus-inc/types";
import { Check, Search, Star, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { useNoHoverPointer } from "../../styles/motion";
import { activeRowSx } from "../../styles/selection";
import { compactDialogContainerQuery } from "../../styles/viewport";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";

export type OpenRouterModelListItem =
  | { type: "header"; label: string; count: number }
  | { type: "model"; model: OpenRouterModel; isFavorite: boolean }
  | { type: "divider" };

type ModelRowProps = {
  model: OpenRouterModel;
  selected: boolean;
  isFavorite: boolean;
  disabled: boolean;
  onSelect: () => void;
  onToggleFavorite: () => void;
  itemIndex: number;
  focusControl: "model" | "favorite" | null;
  focusRequestId: number | null;
  onFocusRequestComplete: (index: number, requestId: number) => void;
};

const MODEL_SKELETON_ROWS = [
  { nameWidth: "46%", idWidth: "62%" },
  { nameWidth: "54%", idWidth: "70%" },
  { nameWidth: "38%", idWidth: "56%" },
  { nameWidth: "50%", idWidth: "66%" },
  { nameWidth: "42%", idWidth: "58%" },
] as const;

const OpenRouterModelListSkeleton = () => {
  const intl = useIntl();
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({ defaultMessage: "Loading models..." })}
      data-testid="openrouter-models-skeleton"
      spacing={0.5}
      sx={{ height: 320, px: 1.5, py: 1.5, overflow: "hidden" }}
    >
      <Box sx={{ ...barSx, width: 88, height: 11, mb: 0.75 }} />
      {MODEL_SKELETON_ROWS.map((row) => (
        <Stack
          key={`${row.nameWidth}-${row.idWidth}`}
          spacing={0.5}
          sx={{ py: 1 }}
        >
          <Box sx={{ ...barSx, width: row.nameWidth, height: 13 }} />
          <Box sx={{ ...barSx, width: row.idWidth, height: 11 }} />
        </Stack>
      ))}
    </Stack>
  );
};

const ModelSelectionButton = ({
  model,
  selected,
  disabled,
  onSelect,
  buttonRef,
}: {
  model: OpenRouterModel;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) => (
  <Box
    component="button"
    type="button"
    ref={buttonRef}
    disabled={disabled}
    aria-pressed={selected}
    onClick={onSelect}
    sx={{
      flex: 1,
      minWidth: 0,
      border: 0,
      p: 0,
      bgcolor: "transparent",
      color: "inherit",
      font: "inherit",
      textAlign: "left",
      cursor: disabled ? "default" : "pointer",
      opacity: disabled ? 0.6 : 1,
      borderRadius: 0.5,
      "&:focus-visible": {
        outline: `${FOCUS_OUTLINE_WIDTH} solid`,
        outlineColor: "primary.main",
        outlineOffset: 2,
      },
    }}
  >
    <Typography
      variant="body2"
      noWrap
      sx={{ fontWeight: 500, lineHeight: 1.3 }}
    >
      {model.name}
    </Typography>
    <Typography
      variant="caption"
      noWrap
      sx={{ color: "text.secondary", lineHeight: 1.3 }}
    >
      {model.id}
    </Typography>
  </Box>
);

const ModelFavoriteButton = ({
  model,
  isFavorite,
  disabled,
  onToggle,
  buttonRef,
}: {
  model: OpenRouterModel;
  isFavorite: boolean;
  disabled: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) => {
  const intl = useIntl();
  const label = isFavorite
    ? intl.formatMessage({ defaultMessage: "Remove from favorites" })
    : intl.formatMessage({ defaultMessage: "Add to favorites" });
  return (
    <IconButton
      ref={buttonRef}
      size="small"
      aria-label={`${label}: ${model.name} (${model.id})`}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      sx={{ p: 0.5, color: isFavorite ? "warning.main" : "action.active" }}
    >
      <Star
        size={20}
        fill={isFavorite ? "currentColor" : "none"}
        strokeWidth={1.9}
      />
    </IconButton>
  );
};

const ModelRow = ({
  model,
  selected,
  isFavorite,
  disabled,
  onSelect,
  onToggleFavorite,
  itemIndex,
  focusControl,
  focusRequestId,
  onFocusRequestComplete,
}: ModelRowProps) => {
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const favoriteButtonRef = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const noHover = useNoHoverPointer();

  useEffect(() => {
    if (focusRequestId === null || !focusControl) return;
    const buttonRef =
      focusControl === "favorite" ? favoriteButtonRef : modelButtonRef;
    buttonRef.current?.focus();
    onFocusRequestComplete(itemIndex, focusRequestId);
  }, [focusControl, focusRequestId, itemIndex, onFocusRequestComplete]);

  const showFavorite =
    hovered || focused || isFavorite || noHover || focusControl === "favorite";

  return (
    <Box
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        setFocused(
          event.currentTarget.contains(event.relatedTarget as Node | null),
        );
      }}
      data-active={selected}
      data-openrouter-model-index={itemIndex}
      sx={{
        pl: 1.25,
        pr: 1.5,
        py: 1,
        display: "flex",
        alignItems: "center",
        gap: 1,
        borderRadius: 1,
        ...activeRowSx,
      }}
    >
      <ModelSelectionButton
        model={model}
        selected={selected}
        disabled={disabled}
        onSelect={onSelect}
        buttonRef={modelButtonRef}
      />
      {showFavorite && (
        <ModelFavoriteButton
          model={model}
          isFavorite={isFavorite}
          disabled={disabled}
          onToggle={onToggleFavorite}
          buttonRef={favoriteButtonRef}
        />
      )}
      {selected && <SelectedModelMark />}
    </Box>
  );
};

const SelectedModelMark = () => (
  <Check
    size={20}
    strokeWidth={1.9}
    style={{ color: "var(--app-palette-text-primary)", flexShrink: 0 }}
    aria-hidden="true"
  />
);

const EmptyModelListCopy = ({ searching }: { searching: boolean }) =>
  searching ? (
    <FormattedMessage defaultMessage="No models match that search." />
  ) : (
    <FormattedMessage defaultMessage="No models found" />
  );

const ModelSearchHeader = ({
  searchQuery,
  onSearchChange,
  onCollapse,
  disabled,
}: {
  searchQuery: string;
  onSearchChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onCollapse: () => void;
  disabled: boolean;
}) => {
  const intl = useIntl();
  const searchLabel = intl.formatMessage({
    defaultMessage: "Search models...",
  });
  const searchPlaceholder = intl.formatMessage({ defaultMessage: "Search" });
  return (
    <Box
      sx={{
        p: 1.5,
        borderBottom: 1,
        borderColor: "divider",
        [compactDialogContainerQuery]: {
          p: 0.5,
          "& .MuiInputAdornment-positionStart": { display: "none" },
          "& .MuiInputAdornment-positionEnd .MuiIconButton-root": {
            width: 24,
            height: 24,
            p: 0.25,
            "& svg": { width: 16, height: 16 },
          },
          "& .MuiInputBase-root, & .MuiInputBase-input": { minWidth: 0 },
        },
      }}
    >
      <TextField
        fullWidth
        size="small"
        sx={{ minWidth: 0 }}
        disabled={disabled}
        placeholder={searchPlaceholder}
        value={searchQuery}
        onChange={onSearchChange}
        autoFocus
        slotProps={{
          htmlInput: { "aria-label": searchLabel },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <Search
                  size={20}
                  strokeWidth={1.9}
                  style={{ color: "var(--app-palette-text-secondary)" }}
                />
              </InputAdornment>
            ),
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  size="small"
                  aria-label={intl.formatMessage({ defaultMessage: "Close" })}
                  onClick={onCollapse}
                  edge="end"
                >
                  <X size={20} strokeWidth={1.9} />
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
      />
    </Box>
  );
};

type OpenRouterCatalogDataProps = {
  listItems: OpenRouterModelListItem[];
  modelsStatus: "idle" | "loading" | "error" | "success";
  selectedModel: string | null;
  searchQuery: string;
  disabled: boolean;
  onModelSelect: (modelId: string) => void;
  onToggleFavorite: (modelId: string) => void;
  onRetry: () => void;
};

type OpenRouterModelCatalogProps = OpenRouterCatalogDataProps & {
  onSearchChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onCollapse: () => void;
};

const findNextModelIndex = (
  listItems: OpenRouterModelListItem[],
  currentIndex: number,
  backwards: boolean,
): number => {
  if (backwards) {
    for (let index = currentIndex - 1; index >= 0; index -= 1) {
      if (listItems[index]?.type === "model") return index;
    }
    return -1;
  }
  return listItems.findIndex(
    (item, index) => index > currentIndex && item.type === "model",
  );
};

type PendingModelFocus = {
  index: number;
  control: "model" | "favorite";
  requestId: number;
};

const findBoundaryModelIndex = (
  event: KeyboardEvent<HTMLDivElement>,
  listRef: RefObject<HTMLDivElement | null>,
): number | null => {
  if (event.key !== "Tab" || !(event.target instanceof HTMLElement))
    return null;
  const button = event.target.closest<HTMLButtonElement>(
    "button:not(:disabled)",
  );
  const list = listRef.current;
  if (!button || !list) return null;
  const buttons = list.querySelectorAll<HTMLButtonElement>(
    "button:not(:disabled)",
  );
  const boundary = event.shiftKey
    ? buttons.item(0)
    : buttons.item(buttons.length - 1);
  if (boundary !== button) return null;
  const row = button.closest<HTMLElement>("[data-openrouter-model-index]");
  const index = Number(row?.dataset.openrouterModelIndex);
  return Number.isFinite(index) ? index : null;
};

const requestFocusAfterVirtualScroll = (
  virtuoso: VirtuosoHandle,
  index: number,
  backwards: boolean,
  requestIdRef: MutableRefObject<number>,
  setPendingFocus: React.Dispatch<
    React.SetStateAction<PendingModelFocus | null>
  >,
) => {
  const requestId = requestIdRef.current + 1;
  requestIdRef.current = requestId;
  virtuoso.scrollIntoView({
    index,
    align: "start",
    behavior: "auto",
    done: () => {
      if (requestIdRef.current !== requestId) return;
      setPendingFocus({
        index,
        control: backwards ? "favorite" : "model",
        requestId,
      });
    },
  });
};

const useVirtualizedTabHandoff = (
  listItems: OpenRouterModelListItem[],
  onSearchChange: (event: ChangeEvent<HTMLInputElement>) => void,
) => {
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const [pendingFocus, setPendingFocus] = useState<PendingModelFocus | null>(
    null,
  );

  useEffect(
    () => () => {
      requestIdRef.current += 1;
    },
    [],
  );

  const handleSearchChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      requestIdRef.current += 1;
      setPendingFocus(null);
      onSearchChange(event);
    },
    [onSearchChange],
  );

  const handleFocusRequestComplete = useCallback(
    (index: number, requestId: number) => {
      setPendingFocus((pending) =>
        pending?.index === index && pending.requestId === requestId
          ? null
          : pending,
      );
    },
    [],
  );

  const handleKeyboardTab = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const currentIndex = findBoundaryModelIndex(event, listRef);
      if (currentIndex === null) return;
      const targetIndex = findNextModelIndex(
        listItems,
        currentIndex,
        event.shiftKey,
      );
      const virtuoso = virtuosoRef.current;
      if (targetIndex < 0 || !virtuoso) return;

      event.preventDefault();
      requestFocusAfterVirtualScroll(
        virtuoso,
        targetIndex,
        event.shiftKey,
        requestIdRef,
        setPendingFocus,
      );
    },
    [listItems],
  );

  return {
    virtuosoRef,
    listRef,
    pendingFocus,
    handleSearchChange,
    handleFocusRequestComplete,
    handleKeyboardTab,
  };
};

type ModelListItemProps = {
  item: OpenRouterModelListItem;
  itemIndex: number;
  selectedModel: string | null;
  disabled: boolean;
  pendingFocus: PendingModelFocus | null;
  onModelSelect: (modelId: string) => void;
  onToggleFavorite: (modelId: string) => void;
  onFocusRequestComplete: (index: number, requestId: number) => void;
};

const ModelListItem = ({
  item,
  itemIndex,
  selectedModel,
  disabled,
  pendingFocus,
  onModelSelect,
  onToggleFavorite,
  onFocusRequestComplete,
}: ModelListItemProps) => {
  if (item.type === "header") {
    return (
      <Box sx={{ px: 1.5, pt: 1.5, pb: 0.5 }}>
        <Typography
          component="h3"
          variant="caption"
          sx={{ color: "text.secondary", fontWeight: 600 }}
        >
          {item.label}
          <Typography
            component="span"
            variant="caption"
            sx={{ color: "text.secondary", ml: 0.5 }}
          >
            ({item.count})
          </Typography>
        </Typography>
      </Box>
    );
  }
  if (item.type === "divider") return <Divider sx={{ my: 1 }} />;
  const request = pendingFocus?.index === itemIndex ? pendingFocus : null;
  return (
    <ModelRow
      model={item.model}
      selected={selectedModel === item.model.id}
      isFavorite={item.isFavorite}
      disabled={disabled}
      onSelect={() => onModelSelect(item.model.id)}
      onToggleFavorite={() => onToggleFavorite(item.model.id)}
      itemIndex={itemIndex}
      focusControl={request?.control ?? null}
      focusRequestId={request?.requestId ?? null}
      onFocusRequestComplete={onFocusRequestComplete}
    />
  );
};

type VirtualizedModelListProps = {
  listItems: OpenRouterModelListItem[];
  selectedModel: string | null;
  searchQuery: string;
  disabled: boolean;
  pendingFocus: PendingModelFocus | null;
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  listRef: RefObject<HTMLDivElement | null>;
  onModelSelect: (modelId: string) => void;
  onToggleFavorite: (modelId: string) => void;
  onFocusRequestComplete: (index: number, requestId: number) => void;
};

const VirtualizedModelList = ({
  listItems,
  selectedModel,
  searchQuery,
  disabled,
  pendingFocus,
  virtuosoRef,
  listRef,
  onModelSelect,
  onToggleFavorite,
  onFocusRequestComplete,
}: VirtualizedModelListProps) => {
  if (listItems.length <= 1) {
    return (
      <Box sx={{ height: 320, px: 1.5, py: 2 }}>
        <Typography
          role="status"
          variant="body2"
          sx={{ color: "text.secondary" }}
        >
          <EmptyModelListCopy searching={searchQuery.trim().length > 0} />
        </Typography>
      </Box>
    );
  }
  const renderRow = (itemIndex: number, item: OpenRouterModelListItem) => (
    <ModelListItem
      item={item}
      itemIndex={itemIndex}
      selectedModel={selectedModel}
      disabled={disabled}
      pendingFocus={pendingFocus}
      onModelSelect={onModelSelect}
      onToggleFavorite={onToggleFavorite}
      onFocusRequestComplete={onFocusRequestComplete}
    />
  );

  return (
    <Box ref={listRef} sx={{ height: 320 }}>
      <Virtuoso
        ref={virtuosoRef}
        style={{ height: "100%" }}
        data={listItems}
        itemContent={renderRow}
      />
    </Box>
  );
};

type ModelResultsProps = OpenRouterCatalogDataProps & {
  pendingFocus: PendingModelFocus | null;
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  listRef: RefObject<HTMLDivElement | null>;
  onFocusRequestComplete: (index: number, requestId: number) => void;
};

const ModelResults = (props: ModelResultsProps) => {
  if (props.modelsStatus === "idle" || props.modelsStatus === "loading") {
    return <OpenRouterModelListSkeleton />;
  }
  if (props.modelsStatus === "error") {
    return (
      <Stack
        role="alert"
        data-testid="openrouter-models-error"
        spacing={1}
        sx={{
          height: 320,
          alignItems: "center",
          justifyContent: "center",
          px: 2,
        }}
      >
        <Typography variant="body2" color="error">
          <FormattedMessage defaultMessage="Failed to load models" />
        </Typography>
        <Button
          size="small"
          variant="outlined"
          disabled={props.disabled}
          onClick={props.onRetry}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  return (
    <VirtualizedModelList
      listItems={props.listItems}
      selectedModel={props.selectedModel}
      searchQuery={props.searchQuery}
      disabled={props.disabled}
      pendingFocus={props.pendingFocus}
      virtuosoRef={props.virtuosoRef}
      listRef={props.listRef}
      onModelSelect={props.onModelSelect}
      onToggleFavorite={props.onToggleFavorite}
      onFocusRequestComplete={props.onFocusRequestComplete}
    />
  );
};

export const OpenRouterModelCatalog = (props: OpenRouterModelCatalogProps) => {
  const navigation = useVirtualizedTabHandoff(
    props.listItems,
    props.onSearchChange,
  );
  return (
    <Paper
      variant="outlined"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          props.onCollapse();
          return;
        }
        navigation.handleKeyboardTab(event);
      }}
      sx={{
        overflow: "hidden",
        containerType: "inline-size",
        width: "100%",
        minWidth: 0,
        alignSelf: "stretch",
        boxSizing: "border-box",
        "@media (max-width: 360px)": { p: 0.5 },
      }}
    >
      <ModelSearchHeader
        searchQuery={props.searchQuery}
        onSearchChange={navigation.handleSearchChange}
        onCollapse={props.onCollapse}
        disabled={props.disabled}
      />
      <ModelResults
        {...props}
        pendingFocus={navigation.pendingFocus}
        virtuosoRef={navigation.virtuosoRef}
        listRef={navigation.listRef}
        onFocusRequestComplete={navigation.handleFocusRequestComplete}
      />
    </Paper>
  );
};
