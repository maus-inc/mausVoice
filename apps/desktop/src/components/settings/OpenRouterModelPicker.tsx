import { Check, ChevronDown, Search, Star, X } from "lucide-react";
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
import { OPENROUTER_FAVORITE_MODELS } from "@maus-inc/voice-ai";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Virtuoso } from "react-virtuoso";
import {
  getOpenRouterConfigForKey,
  loadOpenRouterModels,
  setOpenRouterSearchQuery,
  toggleOpenRouterFavoriteModel,
} from "../../actions/openrouter.actions";
import { useAppStore } from "../../store";
import { useNoHoverPointer } from "../../styles/motion";
import { activeRowSx } from "../../styles/selection";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";

type OpenRouterModelPickerProps = {
  apiKeyId: string;
  selectedModel: string | null;
  onModelSelect: (modelId: string) => void;
  disabled?: boolean;
};

type ModelRowProps = {
  model: OpenRouterModel;
  selected: boolean;
  isFavorite: boolean;
  onSelect: () => void;
  onToggleFavorite: () => void;
};

// Types for unified list items
type ListItem =
  | { type: "header"; label: string; count: number }
  | { type: "model"; model: OpenRouterModel; isFavorite: boolean }
  | { type: "divider" };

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

const ModelRow = ({
  model,
  selected,
  isFavorite,
  onSelect,
  onToggleFavorite,
}: ModelRowProps) => {
  const intl = useIntl();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const noHover = useNoHoverPointer();
  const favoriteLabel = isFavorite
    ? intl.formatMessage({ defaultMessage: "Remove from favorites" })
    : intl.formatMessage({ defaultMessage: "Add to favorites" });

  return (
    <Box
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      data-active={selected}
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
      <Box
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
        sx={{
          flex: 1,
          minWidth: 0,
          cursor: "pointer",
          borderRadius: 0.5,
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <Typography
          variant="body2"
          noWrap
          sx={{
            // `activeRowSx` on the row and the trailing check carry selection;
            // changing weight on select shifts the text width (#406 §4).
            fontWeight: 500,
            lineHeight: 1.3,
          }}
        >
          {model.name}
        </Typography>
        <Typography
          variant="caption"
          noWrap
          sx={{
            color: "text.secondary",
            lineHeight: 1.3,
          }}
        >
          {model.id}
        </Typography>
      </Box>
      {(hovered || focused || isFavorite || noHover) && (
        <IconButton
          size="small"
          aria-label={favoriteLabel}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite();
          }}
          sx={{
            p: 0.5,
            color: isFavorite ? "warning.main" : "action.active",
          }}
        >
          {isFavorite ? (
            <Star size={20} fill="currentColor" strokeWidth={1.9} />
          ) : (
            <Star size={20} strokeWidth={1.9} />
          )}
        </IconButton>
      )}
      {selected && (
        <Check
          size={20}
          strokeWidth={1.9}
          style={{ color: "var(--app-palette-text-primary)", flexShrink: 0 }}
          aria-label={intl.formatMessage({ defaultMessage: "Selected" })}
        />
      )}
    </Box>
  );
};

const ModelSearchHeader = ({
  searchQuery,
  onSearchChange,
  onCollapse,
}: {
  searchQuery: string;
  onSearchChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onCollapse: () => void;
}) => {
  const intl = useIntl();
  return (
    <Box sx={{ p: 1.5, borderBottom: 1, borderColor: "divider" }}>
      <TextField
        fullWidth
        size="small"
        placeholder={intl.formatMessage({
          defaultMessage: "Search models...",
        })}
        value={searchQuery}
        onChange={onSearchChange}
        autoFocus
        slotProps={{
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <Search
                  size={20}
                  strokeWidth={1.9}
                  style={{
                    color: "var(--app-palette-text-secondary)",
                  }}
                />
              </InputAdornment>
            ),
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  size="small"
                  aria-label={intl.formatMessage({
                    defaultMessage: "Close",
                  })}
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

// An empty picker means two different things: nothing matches what was typed,
// or the provider has returned no models at all.
const EmptyModelListCopy = ({ searching }: { searching: boolean }) =>
  searching ? (
    <FormattedMessage defaultMessage="No models match that search." />
  ) : (
    <FormattedMessage defaultMessage="No models found" />
  );

export const OpenRouterModelPicker = ({
  apiKeyId,
  selectedModel,
  onModelSelect,
  disabled = false,
}: OpenRouterModelPickerProps) => {
  const [expanded, setExpanded] = useState(false);
  const models = useAppStore((state) => state.settings.openRouterModels);
  const modelsStatus = useAppStore(
    (state) => state.settings.openRouterModelsStatus,
  );
  const searchQuery = useAppStore(
    (state) => state.settings.openRouterSearchQuery,
  );

  // Get user favorites from the API key config
  const config = getOpenRouterConfigForKey(apiKeyId);
  const userFavorites = config?.favoriteModels;

  // Use user's favorites if they've customized them, otherwise use defaults
  // This allows users to remove default favorites by toggling them off
  const allFavoriteIds = useMemo(() => {
    if (userFavorites !== undefined) {
      // User has customized favorites - use only their list
      return new Set(userFavorites);
    }
    // No customization yet - use defaults
    return new Set<string>(OPENROUTER_FAVORITE_MODELS);
  }, [userFavorites]);

  // Filter models based on search query
  const filteredModels = useMemo(() => {
    if (!searchQuery.trim()) {
      return models;
    }
    const query = searchQuery.toLowerCase();
    return models.filter(
      (m) =>
        m.name.toLowerCase().includes(query) ||
        m.id.toLowerCase().includes(query),
    );
  }, [models, searchQuery]);

  // Split into favorites and non-favorites
  const favoriteModels = useMemo(() => {
    return filteredModels.filter((m) => allFavoriteIds.has(m.id));
  }, [filteredModels, allFavoriteIds]);

  const otherModels = useMemo(() => {
    return filteredModels.filter((m) => !allFavoriteIds.has(m.id));
  }, [filteredModels, allFavoriteIds]);

  // Build unified list items for single scrollable list
  const listItems = useMemo((): ListItem[] => {
    const items: ListItem[] = [];

    if (favoriteModels.length > 0) {
      items.push({
        type: "header",
        label: "Favorites",
        count: favoriteModels.length,
      });
      favoriteModels.forEach((model) => {
        items.push({ type: "model", model, isFavorite: true });
      });
      items.push({ type: "divider" });
    }

    items.push({
      type: "header",
      label: "All Models",
      count: otherModels.length,
    });
    otherModels.forEach((model) => {
      items.push({ type: "model", model, isFavorite: false });
    });

    return items;
  }, [favoriteModels, otherModels]);

  // Get selected model name for collapsed display
  const selectedModelData = useMemo(() => {
    return models.find((m) => m.id === selectedModel);
  }, [models, selectedModel]);

  // Load models when expanded for the first time
  useEffect(() => {
    if (expanded && modelsStatus === "idle") {
      void loadOpenRouterModels();
    }
  }, [expanded, modelsStatus]);

  const handleExpand = useCallback(() => {
    if (!disabled) {
      setExpanded(true);
    }
  }, [disabled]);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
    setOpenRouterSearchQuery("");
  }, []);

  const handleModelSelect = useCallback(
    (modelId: string) => {
      onModelSelect(modelId);
      handleCollapse();
    },
    [onModelSelect, handleCollapse],
  );

  const handleToggleFavorite = useCallback(
    (modelId: string) => {
      void toggleOpenRouterFavoriteModel(apiKeyId, modelId);
    },
    [apiKeyId],
  );

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setOpenRouterSearchQuery(event.target.value);
    },
    [],
  );

  // Collapsed state - looks like a Select
  if (!expanded) {
    return (
      <Paper
        component="button"
        type="button"
        disabled={disabled}
        aria-expanded="false"
        variant="outlined"
        onClick={handleExpand}
        sx={{
          width: "100%",
          textAlign: "left",
          font: "inherit",
          color: "inherit",
          bgcolor: "background.paper",
          px: 1.5,
          py: 1,
          cursor: disabled ? "default" : "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          opacity: disabled ? 0.5 : 1,
          "&:hover": {
            borderColor: disabled ? "divider" : "action.active",
          },
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Model" />
          </Typography>
          <Typography variant="body2" noWrap>
            {selectedModelData?.name ?? selectedModel ?? (
              <FormattedMessage defaultMessage="Select a model" />
            )}
          </Typography>
        </Box>
        <ChevronDown
          size={20}
          strokeWidth={1.9}
          style={{ color: "var(--app-palette-text-secondary)" }}
        />
      </Paper>
    );
  }

  // Expanded state - search + list
  return (
    <Paper
      variant="outlined"
      sx={{
        overflow: "hidden",
      }}
    >
      {/* Header with search */}
      <ModelSearchHeader
        searchQuery={searchQuery}
        onSearchChange={handleSearchChange}
        onCollapse={handleCollapse}
      />

      {/* Loading state */}
      {(modelsStatus === "idle" || modelsStatus === "loading") && (
        <OpenRouterModelListSkeleton />
      )}

      {/* Error state */}
      {modelsStatus === "error" && (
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
            onClick={() => void loadOpenRouterModels()}
          >
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        </Stack>
      )}

      {/* Models list - single scrollable container */}
      {modelsStatus === "success" && (
        <Box sx={{ height: 320 }}>
          {listItems.length > 1 ? (
            <Virtuoso
              style={{ height: "100%" }}
              data={listItems}
              itemContent={(_index, item) => {
                if (item.type === "header") {
                  return (
                    <Box sx={{ px: 1.5, pt: 1.5, pb: 0.5 }}>
                      <Typography
                        variant="caption"
                        sx={{
                          color: "text.secondary",
                          fontWeight: 600,
                        }}
                      >
                        {item.label}
                        <Typography
                          component="span"
                          variant="caption"
                          sx={{
                            color: "text.secondary",
                            ml: 0.5,
                          }}
                        >
                          ({item.count})
                        </Typography>
                      </Typography>
                    </Box>
                  );
                }
                if (item.type === "divider") {
                  return <Divider sx={{ my: 1 }} />;
                }
                return (
                  <ModelRow
                    model={item.model}
                    selected={selectedModel === item.model.id}
                    isFavorite={item.isFavorite}
                    onSelect={() => handleModelSelect(item.model.id)}
                    onToggleFavorite={() => handleToggleFavorite(item.model.id)}
                  />
                );
              }}
            />
          ) : (
            <Box sx={{ px: 1.5, py: 2 }}>
              <Typography
                variant="body2"
                sx={{
                  color: "text.secondary",
                }}
              >
                <EmptyModelListCopy searching={searchQuery.trim().length > 0} />
              </Typography>
            </Box>
          )}
        </Box>
      )}
    </Paper>
  );
};
