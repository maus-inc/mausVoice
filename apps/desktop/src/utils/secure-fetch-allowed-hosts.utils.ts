/**
 * HTTPS hosts exposed to plugin-http by the desktop http:default capability.
 * Keep this preflight list within the capability's curated scope; the native
 * capability remains authoritative when requests are made.
 */
export const SECURE_FETCH_ALLOWED_HOSTS = [
  "*.googleapis.com",
  "accounts.google.com",
  "securetoken.googleapis.com",
  "identitytoolkit.googleapis.com",
  "generativelanguage.googleapis.com",
  "*.firebaseio.com",
  "*.firebase.com",
  "*.firebaseapp.com",
  "*.firebasestorage.app",
  "api.openai.com",
  "*.openai.azure.com",
  "api.anthropic.com",
  "api.github.com",
  "api.groq.com",
  "api.cerebras.ai",
  "api.deepseek.com",
  "openrouter.ai",
  "api.elevenlabs.io",
  "api.deepgram.com",
  "api.gladia.io",
  "api.assemblyai.com",
  "streaming.assemblyai.com",
  "api.x.ai",
  "api.aldea.ai",
  "api.soniox.com",
  "mp.speechmatics.com",
  "eu1.asr.api.speechmatics.com",
  "*.stt.speech.microsoft.com",
  "*.ingest.sentry.io",
  "github.com",
  "objects.githubusercontent.com",
] as const;

export const isSecureFetchDestinationAllowed = (url: URL): boolean => {
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  return SECURE_FETCH_ALLOWED_HOSTS.some((pattern) => {
    if (!pattern.startsWith("*.")) return hostname === pattern;
    const suffix = pattern.slice(1);
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  });
};
