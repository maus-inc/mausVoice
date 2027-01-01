import { Box, Paper, Stack, Typography } from "@mui/material";
import { ChevronDown } from "lucide-react";
import { OPENROUTER_FAVORITE_MODELS } from "@maus-inc/voice-ai";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  getOpenRouterConfigForKey,
  loadOpenRouterModels,
  setOpenRouterSearchQuery,
  toggleOpenRouterFavoriteModel,
} from "../../actions/openrouter.actions";
import { useAppStore } from "../../store";
import {
  OpenRouterModelCatalog,
  type OpenRouterModelListItem,
} from "./OpenRouterModelCatalog";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

type OpenRouterModelPickerProps = {
  apiKeyId: string;
  selectedModel: string | null;
  onModelSelect: (modelId: string) => void;
  disabled?: boolean;
};

export const OpenRouterModelPicker = ({
  apiKeyId,
  selectedModel,
  onModelSelect,
  disabled = false,
}: OpenRouterModelPickerProps) => {
  const [expanded, setExpanded] = useState(false);
  const intl = useIntl();
  const triggerId = useId();
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreTriggerFocus = useRef(false);
  const models = useAppStore((state) => state.settings.openRouterModels);
  const modelsStatus = useAppStore(
    (state) => state.settings.openRouterModelsStatus,
  );
  const searchQuery = useAppStore(
    (state) => state.settings.openRouterSearchQuery,
  );

  const config = getOpenRouterConfigForKey(apiKeyId);
  const userFavorites = config?.favoriteModels;
  const allFavoriteIds = useMemo(
    () =>
      new Set(
        userFavorites !== undefined
          ? userFavorites
          : OPENROUTER_FAVORITE_MODELS,
      ),
    [userFavorites],
  );

  const filteredModels = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return models;
    return models.filter(
      (model) =>
        model.name.toLowerCase().includes(query) ||
        model.id.toLowerCase().includes(query),
    );
  }, [models, searchQuery]);

  const favoriteModels = useMemo(
    () => filteredModels.filter((model) => allFavoriteIds.has(model.id)),
    [allFavoriteIds, filteredModels],
  );
  const otherModels = useMemo(
    () => filteredModels.filter((model) => !allFavoriteIds.has(model.id)),
    [allFavoriteIds, filteredModels],
  );

  const listItems = useMemo((): OpenRouterModelListItem[] => {
    const items: OpenRouterModelListItem[] = [];
    if (favoriteModels.length > 0) {
      items.push({
        type: "header",
        label: intl.formatMessage({ defaultMessage: "Favorites" }),
        count: favoriteModels.length,
      });
      favoriteModels.forEach((model) => {
        items.push({ type: "model", model, isFavorite: true });
      });
      items.push({ type: "divider" });
    }

    items.push({
      type: "header",
      label: intl.formatMessage({ defaultMessage: "All Models" }),
      count: otherModels.length,
    });
    otherModels.forEach((model) => {
      items.push({ type: "model", model, isFavorite: false });
    });
    return items;
  }, [favoriteModels, intl, otherModels]);

  const selectedModelData = useMemo(
    () => models.find((model) => model.id === selectedModel),
    [models, selectedModel],
  );

  useEffect(() => {
    if (expanded && modelsStatus === "idle") void loadOpenRouterModels();
  }, [expanded, modelsStatus]);

  const handleExpand = useCallback(() => {
    if (!disabled) setExpanded(true);
  }, [disabled]);

  const handleCollapse = useCallback(() => {
    restoreTriggerFocus.current = true;
    setExpanded(false);
    setOpenRouterSearchQuery("");
  }, []);

  useEffect(() => {
    if (expanded || !restoreTriggerFocus.current) return;
    triggerRef.current?.focus();
    restoreTriggerFocus.current = false;
  }, [expanded]);

  const handleModelSelect = useCallback(
    (modelId: string) => {
      if (disabled) return;
      onModelSelect(modelId);
      handleCollapse();
    },
    [disabled, handleCollapse, onModelSelect],
  );

  const handleToggleFavorite = useCallback(
    (modelId: string) => {
      if (!disabled) void toggleOpenRouterFavoriteModel(apiKeyId, modelId);
    },
    [apiKeyId, disabled],
  );

  const handleTriggerClick = useCallback(() => {
    if (expanded) {
      handleCollapse();
      return;
    }
    handleExpand();
  }, [expanded, handleCollapse, handleExpand]);

  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setOpenRouterSearchQuery(event.target.value);
    },
    [],
  );

  return (
    <Stack spacing={expanded ? 0.5 : 0} sx={{ width: "100%", minWidth: 0 }}>
      <Paper
        ref={triggerRef}
        id={triggerId}
        component="button"
        type="button"
        disabled={disabled}
        aria-expanded={expanded}
        aria-controls={panelId}
        variant="outlined"
        onClick={handleTriggerClick}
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
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <Box component="span" sx={{ minWidth: 0, flex: 1, display: "block" }}>
          <Typography
            component="span"
            variant="caption"
            sx={{ display: "block", color: "text.secondary" }}
          >
            <FormattedMessage defaultMessage="Model" />
          </Typography>
          <Typography
            component="span"
            variant="body2"
            noWrap
            sx={{ display: "block" }}
          >
            {selectedModelData?.name ?? selectedModel ?? (
              <FormattedMessage defaultMessage="Select a model" />
            )}
          </Typography>
        </Box>
        <ChevronDown
          size={20}
          strokeWidth={1.9}
          style={{
            color: "var(--app-palette-text-secondary)",
            transform: expanded ? "rotate(180deg)" : undefined,
          }}
        />
      </Paper>
      <Box
        id={panelId}
        role="region"
        aria-labelledby={triggerId}
        hidden={!expanded}
        sx={{ width: "100%", minWidth: 0 }}
      >
        {expanded && (
          <OpenRouterModelCatalog
            listItems={listItems}
            modelsStatus={modelsStatus}
            selectedModel={selectedModel}
            searchQuery={searchQuery}
            disabled={disabled}
            onSearchChange={handleSearchChange}
            onCollapse={handleCollapse}
            onModelSelect={handleModelSelect}
            onToggleFavorite={handleToggleFavorite}
            onRetry={() => void loadOpenRouterModels()}
          />
        )}
      </Box>
    </Stack>
  );
};
