import { throwHttpError } from "@maus-inc/utilities";
import type { CustomFetch } from "./types";

export type ProviderProbeArgs = {
  /** Provider name as the user sees it, used in the error message. */
  label: string;
  url: string;
  init: RequestInit;
  customFetch?: CustomFetch;
};

/**
 * Probe a provider endpoint with the user's credential. A non-2xx answer throws
 * with the status as data, so the retry policy can tell a dead key from a flaky
 * network, and the body is read only when the endpoint sent one.
 */
export const probeProviderEndpoint = async ({
  label,
  url,
  init,
  customFetch = fetch,
}: ProviderProbeArgs): Promise<boolean> => {
  const response = await customFetch(url, init);
  if (!response.ok) {
    await throwHttpError(response, {
      fallback: "",
      message: (detail) =>
        detail
          ? `${label} responded ${response.status}: ${detail}`
          : `${label} responded with status ${response.status}`,
    });
  }
  return true;
};

/** A probe answers within this window, so a hung endpoint cannot hold a settings page. */
const PROVIDER_PROBE_TIMEOUT_MS = 10_000;

export type CredentialProbeArgs = {
  /** Provider name as the user sees it, used in the failure message. */
  label: string;
  url: string;
  init: RequestInit;
  customFetch?: CustomFetch;
  timeoutMs?: number;
};

/** Statuses that mean the provider rejected the credential rather than failing. */
const REJECTED_CREDENTIAL_STATUSES = new Set([401, 403]);

/**
 * Answer whether a credential probe succeeded, bounded in time and with the
 * unused body released.
 *
 * A rejected credential answers `false`, because the settings page turns that
 * into "provide a valid API key". Every other failure throws, because a provider
 * that answered 500 is not evidence about the key: reporting it as a bad key sent
 * users to replace a working credential during an outage.
 *
 * Nothing reads the body, and a webview that leaves it open keeps the connection
 * alive until its own timeout, so it is cancelled best-effort. A cancel that
 * fails does not change the answer, and neither does one that never settles: a
 * stream cancel may wait on asynchronous cleanup, and the answer is already known
 * from the status, so the cancel is started and not awaited. The abort above
 * bounds the request, not that promise.
 */
export const probeCredentialStatus = async ({
  label,
  url,
  init,
  customFetch = fetch,
  timeoutMs = PROVIDER_PROBE_TIMEOUT_MS,
}: CredentialProbeArgs): Promise<boolean> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await customFetch(url, {
      ...init,
      signal: controller.signal,
    });
    const { ok, status } = response;
    void response.body?.cancel().catch(() => undefined);
    if (ok || REJECTED_CREDENTIAL_STATUSES.has(status)) return ok;
    throw new Error(`${label} responded with status ${status}`);
  } finally {
    clearTimeout(timer);
  }
};
