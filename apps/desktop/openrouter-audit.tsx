import { CssBaseline } from "@mui/material";
import { LocalApiKeyRepo } from "./src/repos/api-key.repo";
import { OllamaRepo, OpenAICompatibleRepo } from "./src/repos/ollama.repo";
import { ThemeProvider } from "@mui/material/styles";
import { createRoot } from "react-dom/client";
import { RawIntlProvider } from "react-intl";
import { AIAgentModeDialog } from "./src/components/settings/AIAgentModeDialog";
import { AIPostProcessingDialog } from "./src/components/settings/AIPostProcessingDialog";
import { getIntl, matchSupportedLocale } from "./src/i18n/intl";
import { INITIAL_APP_STATE } from "./src/state/app.state";
import { getAppState, setAppState } from "./src/store";
import { THEME_PROVIDER_CONFIG, theme } from "./src/theme";
import "./src/styles/fonts.css";

const state = structuredClone(INITIAL_APP_STATE);
const params = new URLSearchParams(window.location.search);
const provider = params.get("provider") ?? "openrouter";
const locale = matchSupportedLocale(params.get("locale")) ?? "en";
const isFixtureProvider = (
  value: string,
): value is "ollama" | "openai-compatible" =>
  value === "ollama" || value === "openai-compatible";
const fixtureKey = {
  id: `fixture-${provider}-key`,
  provider: isFixtureProvider(provider) ? provider : ("openrouter" as const),
  name: `Fixture ${provider}`,
  keyFull: "fixture-provider-key",
  keySuffix: "fixture",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const fixtureModels = [
  "fixture/long-context-model-with-pricing-metadata-128k",
  "fixture/another-provider-model-with-a-long-identifier",
  "fixture/small-fast-model",
];
for (const repo of [OllamaRepo, OpenAICompatibleRepo]) {
  repo.prototype.checkAvailability = () => Promise.resolve(true);
  repo.prototype.getAvailableModels = () => Promise.resolve(fixtureModels);
}
// The browser harness has no Tauri invoke bridge. Keep model selection useful
// for focus/layout audits without suggesting this fixture is persisted.
LocalApiKeyRepo.prototype.updateApiKey = function (payload) {
  const current = getAppState().settings.apiKeys.find(
    (apiKey) => apiKey.id === payload.id,
  );
  if (!current) {
    return Promise.reject(new Error("Audit fixture API key not found"));
  }
  return Promise.resolve({ ...current, ...payload });
};
state.settings.apiKeys = [fixtureKey];
state.settings.apiKeysStatus = "success";
const agentMode = params.get("dialog") === "agent";
state.settings.aiPostProcessingDialogOpen = !agentMode;
state.settings.agentModeDialogOpen = agentMode;
state.settings.aiPostProcessing = {
  ...state.settings.aiPostProcessing,
  mode: "api",
  selectedApiKeyId: fixtureKey.id,
};
state.settings.agentMode = {
  ...state.settings.agentMode,
  mode: "api",
  selectedApiKeyId: fixtureKey.id,
};
state.settings.openRouterModelsStatus = "success";
state.settings.openRouterModels = Array.from({ length: 80 }, (_, index) => ({
  id: `fixture/provider-model-${index}-long-context-window-128k-pricing-tier`,
  name: `Provider model ${String(index).padStart(2, "0")} with extended inference metadata`,
  context_length: 32000,
  pricing: { prompt: "0", completion: "0" },
}));
state.settings.openRouterProvidersStatus = "success";
state.settings.openRouterProviders = [];
setAppState(state, true);

const root = document.getElementById("root");
if (!root) throw new Error("Missing audit root");

createRoot(root).render(
  <RawIntlProvider value={getIntl(locale)}>
    <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
      <CssBaseline />
      {agentMode ? <AIAgentModeDialog /> : <AIPostProcessingDialog />}
    </ThemeProvider>
  </RawIntlProvider>,
);
