import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from "lucide-react";
import {
  Box,
  Button,
  Checkbox,
  Collapse,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Radio,
  RadioGroup,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import { OpenRouterProviderRouting as ProviderRoutingType } from "@maus-inc/types";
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
  loadOpenRouterProviders,
  updateOpenRouterProviderRouting,
} from "../../actions/openrouter.actions";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
import { useAppStore } from "../../store";
import { cssTransition, duration } from "../../styles/motion";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

const useReducedCollapseTimeout = (): number | "auto" =>
  usePrefersReducedMotion() ? 0 : "auto";

type OpenRouterProviderRoutingProps = {
  apiKeyId: string;
  disabled?: boolean;
};

const ProviderOrderRow = ({
  providerName,
  isFirst,
  isLast,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  providerName: string;
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
}) => {
  const intl = useIntl();
  return (
    <Paper
      variant="outlined"
      sx={{
        px: 1.5,
        py: 0.75,
        display: "flex",
        alignItems: "center",
        gap: 1,
      }}
    >
      <Stack direction="row" spacing={0.25}>
        <IconButton
          size="small"
          aria-label={intl.formatMessage({ defaultMessage: "Move up" })}
          disabled={isFirst}
          onClick={onMoveUp}
          sx={{ p: 0.25 }}
        >
          <ArrowUp size={20} strokeWidth={1.9} />
        </IconButton>
        <IconButton
          size="small"
          aria-label={intl.formatMessage({ defaultMessage: "Move down" })}
          disabled={isLast}
          onClick={onMoveDown}
          sx={{ p: 0.25 }}
        >
          <ArrowDown size={20} strokeWidth={1.9} />
        </IconButton>
      </Stack>
      <Typography variant="body2" sx={{ flex: 1 }}>
        {providerName}
      </Typography>
      <IconButton
        size="small"
        aria-label={intl.formatMessage({ defaultMessage: "Remove provider" })}
        onClick={onRemove}
        sx={{ p: 0.25 }}
      >
        <X size={20} strokeWidth={1.9} />
      </IconButton>
    </Paper>
  );
};

const ProviderAddControl = ({
  hasLoadedProviders,
  providersStatus,
  availableToAdd,
  onAddProvider,
}: {
  hasLoadedProviders: boolean;
  providersStatus: "idle" | "loading" | "success" | "error";
  availableToAdd: Array<{ slug: string; name: string }>;
  onAddProvider: (slug: string) => void;
}) => {
  const intl = useIntl();
  const labelId = useId();
  const barSx = useSkeletonBarSx();
  if (!hasLoadedProviders && providersStatus === "loading") {
    return (
      <Box
        role="status"
        aria-busy="true"
        aria-label={intl.formatMessage({ defaultMessage: "Loading providers" })}
        data-testid="openrouter-providers-skeleton"
        sx={{ ...barSx, width: 200, height: 40, borderRadius: 1.5 }}
      />
    );
  }
  if (!hasLoadedProviders && providersStatus === "error") {
    return (
      <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
        <Typography variant="body2" color="text.secondary" role="status">
          <FormattedMessage defaultMessage="Couldn't load providers." />
        </Typography>
        <Button size="small" onClick={() => void loadOpenRouterProviders()}>
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  if (availableToAdd.length === 0) return null;
  return (
    <FormControl size="small" sx={{ minWidth: 200 }}>
      <InputLabel id={labelId}>
        <FormattedMessage defaultMessage="Add provider" />
      </InputLabel>
      <Select
        labelId={labelId}
        value=""
        label={<FormattedMessage defaultMessage="Add provider" />}
        onChange={(e) => onAddProvider(e.target.value)}
        startAdornment={
          <Plus
            size={20}
            strokeWidth={1.9}
            style={{ marginRight: 4, flexShrink: 0 }}
          />
        }
      >
        {availableToAdd.map((provider) => (
          <MenuItem key={provider.slug} value={provider.slug}>
            {provider.name}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
};

export const OpenRouterProviderRouting = ({
  apiKeyId,
  disabled = false,
}: OpenRouterProviderRoutingProps) => {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const savingRef = useRef(false);
  const collapseTimeout = useReducedCollapseTimeout();

  // Get providers from state
  const providers = useAppStore((state) => state.settings.openRouterProviders);
  const providersStatus = useAppStore(
    (state) => state.settings.openRouterProvidersStatus,
  );

  // Load providers when expanded
  useEffect(() => {
    if (expanded && providersStatus === "idle") {
      void loadOpenRouterProviders();
    }
  }, [expanded, providersStatus]);

  // Get current config
  const config = getOpenRouterConfigForKey(apiKeyId);
  const routing = config?.providerRouting ?? {};

  const providerOrder = routing.order ?? [];
  const allowFallbacks = routing.allow_fallbacks ?? true;
  const dataCollection = routing.data_collection ?? "allow";

  // Available providers not yet in the order list
  const availableToAdd = useMemo(() => {
    return providers.filter((p) => !providerOrder.includes(p.slug));
  }, [providers, providerOrder]);

  // Helper to get provider name by slug
  const getProviderName = useCallback(
    (slug: string) => {
      const provider = providers.find((p) => p.slug === slug);
      return provider?.name ?? slug;
    },
    [providers],
  );

  // Summary for collapsed state
  const summary = useMemo(() => {
    if (providerOrder.length === 0) {
      return null;
    }
    const names = providerOrder.map(getProviderName);
    if (names.length <= 2) {
      return names.join(", ");
    }
    return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  }, [providerOrder, getProviderName]);

  // A disabled row cannot save, so leaving its panel open would offer
  // controls that look actionable and silently drop every edit.
  useEffect(() => {
    if (disabled) setExpanded(false);
  }, [disabled]);

  const handleToggleExpand = useCallback(() => {
    if (!disabled) {
      setExpanded((prev) => !prev);
    }
  }, [disabled]);

  const saveRouting = useCallback(
    async (newRouting: ProviderRoutingType) => {
      // Pointer events are suppressed while saving, but keyboard activation
      // can still reach the controls. Guard the write itself as well.
      if (savingRef.current || disabled) return;
      savingRef.current = true;
      setSaveError(false);
      setSaving(true);
      try {
        await updateOpenRouterProviderRouting(apiKeyId, newRouting);
      } catch {
        // The write gate can reject before the API-key action reports an error.
        setSaveError(true);
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [apiKeyId, disabled],
  );

  const handleAddProvider = useCallback(
    (provider: string) => {
      const newOrder = [...providerOrder, provider];
      void saveRouting({
        ...routing,
        order: newOrder,
      });
    },
    [providerOrder, routing, saveRouting],
  );

  const handleRemoveProvider = useCallback(
    (index: number) => {
      const newOrder = providerOrder.filter((_, i) => i !== index);
      void saveRouting({
        ...routing,
        order: newOrder.length > 0 ? newOrder : undefined,
      });
    },
    [providerOrder, routing, saveRouting],
  );

  const handleMoveProvider = useCallback(
    (index: number, direction: "up" | "down") => {
      const newOrder = [...providerOrder];
      const newIndex = direction === "up" ? index - 1 : index + 1;
      if (newIndex < 0 || newIndex >= newOrder.length) {
        return;
      }
      [newOrder[index], newOrder[newIndex]] = [
        newOrder[newIndex],
        newOrder[index],
      ];
      void saveRouting({
        ...routing,
        order: newOrder,
      });
    },
    [providerOrder, routing, saveRouting],
  );

  const handleFallbacksChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      void saveRouting({
        ...routing,
        allow_fallbacks: event.target.checked,
      });
    },
    [routing, saveRouting],
  );

  const handleDataCollectionChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      void saveRouting({
        ...routing,
        data_collection: event.target.value as "allow" | "deny",
      });
    },
    [routing, saveRouting],
  );

  return (
    <Box sx={{ mt: 1.5 }}>
      {/* Collapsed header */}
      <Box
        component="button"
        type="button"
        disabled={disabled}
        aria-expanded={expanded}
        onClick={handleToggleExpand}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          cursor: disabled ? "default" : "pointer",
          opacity: disabled ? 0.5 : 1,
          py: 0.5,
          px: 0,
          border: 0,
          background: "transparent",
          font: "inherit",
          textAlign: "left",
          borderRadius: 1,
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
          // The chevron rests muted and lifts to the title's tone on hover, so
          // the header answers the pointer. Without the resting colour it would
          // inherit `text.primary` and the hover rule would change nothing.
          "& .expand-icon": {
            color: disabled ? "action.disabled" : "text.secondary",
          },
          "&:hover": {
            "& .expand-icon": {
              color: disabled ? "action.disabled" : "text.primary",
            },
          },
        }}
      >
        <ChevronDown
          className="expand-icon"
          size={20}
          strokeWidth={1.9}
          style={{
            transition: cssTransition("transform", duration.base),
            transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
          }}
        />
        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            fontWeight: 500,
          }}
        >
          <FormattedMessage defaultMessage="Advanced Routing" />
        </Typography>
        {summary && !expanded && (
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              ml: 1,
            }}
          >
            ({summary})
          </Typography>
        )}
      </Box>

      {/* Expanded content */}
      <Collapse in={expanded} timeout={collapseTimeout}>
        <Paper
          variant="outlined"
          aria-busy={saving || undefined}
          aria-disabled={saving || disabled || undefined}
          sx={{
            mt: 1,
            p: 2,
            opacity: saving ? 0.7 : 1,
            pointerEvents: saving ? "none" : "auto",
          }}
        >
          <Stack spacing={2.5}>
            {saveError && (
              <Typography role="alert" variant="body2" color="error">
                <FormattedMessage defaultMessage="Couldn't save routing. Please try again." />
              </Typography>
            )}
            {/* Provider Priority */}
            <Box>
              <Typography
                variant="body2"
                sx={{
                  fontWeight: 600,
                  mb: 1,
                }}
              >
                <FormattedMessage defaultMessage="Provider Priority" />
              </Typography>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  mb: 1.5,
                  display: "block",
                }}
              >
                <FormattedMessage defaultMessage="Set preferred providers in order of priority" />
              </Typography>

              {providerOrder.length > 0 && (
                <Stack spacing={0.5} sx={{ mb: 1.5 }}>
                  {providerOrder.map((provider, index) => (
                    <ProviderOrderRow
                      key={provider}
                      providerName={getProviderName(provider)}
                      isFirst={index === 0}
                      isLast={index === providerOrder.length - 1}
                      onMoveUp={() => handleMoveProvider(index, "up")}
                      onMoveDown={() => handleMoveProvider(index, "down")}
                      onRemove={() => handleRemoveProvider(index)}
                    />
                  ))}
                </Stack>
              )}

              <ProviderAddControl
                hasLoadedProviders={providers.length > 0}
                providersStatus={providersStatus}
                availableToAdd={availableToAdd}
                onAddProvider={handleAddProvider}
              />
            </Box>

            {/* Allow Fallbacks */}
            <Box>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={allowFallbacks}
                    onChange={handleFallbacksChange}
                    size="small"
                  />
                }
                label={
                  <Box>
                    <Typography variant="body2">
                      <FormattedMessage defaultMessage="Allow fallbacks" />
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{
                        color: "text.secondary",
                      }}
                    >
                      <FormattedMessage defaultMessage="Use other providers if preferred ones are unavailable" />
                    </Typography>
                  </Box>
                }
                sx={{ alignItems: "flex-start", ml: 0 }}
              />
            </Box>

            {/* Data Collection */}
            <Box>
              <Typography
                variant="body2"
                sx={{
                  fontWeight: 600,
                  mb: 0.5,
                }}
              >
                <FormattedMessage defaultMessage="Data Collection" />
              </Typography>
              <RadioGroup
                value={dataCollection}
                onChange={handleDataCollectionChange}
              >
                <FormControlLabel
                  value="allow"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2">
                        <FormattedMessage defaultMessage="Allow" />
                      </Typography>
                      <Typography
                        variant="caption"
                        sx={{
                          color: "text.secondary",
                        }}
                      >
                        <FormattedMessage defaultMessage="Help improve OpenRouter" />
                      </Typography>
                    </Box>
                  }
                  sx={{ alignItems: "flex-start", ml: 0 }}
                />
                <FormControlLabel
                  value="deny"
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2">
                        <FormattedMessage defaultMessage="Deny" />
                      </Typography>
                      <Typography
                        variant="caption"
                        sx={{
                          color: "text.secondary",
                        }}
                      >
                        <FormattedMessage defaultMessage="More private, no data collection" />
                      </Typography>
                    </Box>
                  }
                  sx={{ alignItems: "flex-start", ml: 0 }}
                />
              </RadioGroup>
            </Box>
          </Stack>
        </Paper>
      </Collapse>
    </Box>
  );
};
