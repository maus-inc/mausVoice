import { useCallback, useEffect, useRef, useState } from "react";
import { settingAnchorId } from "./settings-routes";

const focusSettingRow = (row: HTMLElement, key: string): void => {
  const target = row.matches("button:not(:disabled)")
    ? row
    : row.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not(:disabled), button:not(:disabled), [role="combobox"]:not([aria-disabled="true"]), [tabindex="0"]',
      );
  if (target) {
    target.focus({ preventScroll: true });
    return;
  }
  row.setAttribute("tabindex", "-1");
  const label = document.getElementById(`${settingAnchorId(key)}-label`);
  if (label) row.setAttribute("aria-labelledby", label.id);
  row.focus({ preventScroll: true });
};

/** The anchor id a hash names, with or without a setting anchor's `#`. */
const anchorIdOf = (hash: string) =>
  hash.startsWith("#") ? hash.slice(1) : hash;

/** The setting key a hash names, or null for a hash in any other form. */
const settingKeyOf = (hash: string): string | null => {
  const anchor = anchorIdOf(hash);
  return anchor.startsWith("setting-") ? anchor.slice("setting-".length) : null;
};

/**
 * Whether the hash in the address owns the pane's scroll, and so the key the
 * pane resets on. A hash owns the scroll unless the lookup run for that very
 * hash finds no row: a stale deep link owns nothing, and the page must open
 * at its top like any other page change instead of inheriting the last one's
 * offset. A setting hash not yet judged, or judged under a different address,
 * is given the benefit of the doubt, which is what every valid deep link had
 * before. A hash in any other form is never looked up and never owns the scroll.
 */
const useAnchorScrollOwner = (hash: string, pagePath?: string) => {
  // The hash the last lookup judged, and whether it found its row. Kept as
  // one value so a report can never be read against a different hash.
  const [judged, setJudged] = useState<{ hash: string; found: boolean } | null>(
    null,
  );
  // Stable, so a caller that memoises on it never holds a stale closure. The
  // hash travels with the report, so a lookup is always filed against the
  // address it ran for, never the one on screen when it lands.
  const reportAnchorLookup = useCallback(
    (judgedHash: string, found: boolean) =>
      setJudged({ hash: judgedHash, found }),
    [],
  );
  // Only a setting anchor can own the scroll, and it does until its own
  // lookup says the row is not there. Any other hash is never looked up, so
  // it must not read as a pending anchor: it owns nothing.
  const isSettingAnchor = settingKeyOf(hash) !== null;
  const anchorFound = judged?.hash === hash ? judged.found : true;
  const owns = isSettingAnchor && anchorFound;
  return {
    reportAnchorLookup,
    paneResetKey: pagePath && !owns ? pagePath : null,
  };
};

/**
 * Brings the addressed row back when the search results close by hand on an
 * unchanged address that names a row, for a caller whose results stand in
 * for the page. A hit closes the results on its way to a row and brings it
 * in already, so it marks that closing through the returned callback, and
 * the row is not brought in twice.
 */
export const useSearchCloseAnchor = (
  hash: string,
  searching: boolean,
  focusSetting: (key: string) => void,
) => {
  // A close that carries its own destination skips the anchor restore: a hit
  // navigates, and the clear control hands focus back to the search field. Only
  // an unexplained close brings the addressed row back.
  const state = useRef({ open: false, hash: "", skipRestore: false });
  const markClosedWithoutRestore = useCallback(() => {
    state.current.skipRestore = true;
  }, []);
  useEffect(() => {
    const current = state.current;
    if (searching) {
      if (!current.open) {
        current.open = true;
        current.hash = hash;
        current.skipRestore = false;
      }
      return;
    }
    if (!current.open) {
      return;
    }
    current.open = false;
    if (current.skipRestore || hash !== current.hash) {
      return;
    }
    const key = settingKeyOf(hash);
    if (key !== null) {
      focusSetting(key);
    }
  }, [hash, searching, focusSetting]);
  return {
    closedByHit: markClosedWithoutRestore,
    closedByClear: markClosedWithoutRestore,
  };
};

/** Scroll and highlight only once the requested row has actually mounted. */
export const useSettingsAnchor = (
  hash: string,
  page: string | undefined,
  availability: unknown,
  clearQuery: () => void,
  /**
   * What identifies "this page" to the pane: its path, not its registry id,
   * so two unknown page names never share a key. Omitted, the pane is never
   * reset by this hook, which suits a caller that owns no pane.
   */
  pagePath?: string,
  /**
   * Whether search results stand in for the page just now. Closed by hand
   * on an unchanged address that names a row, they would leave the page at
   * their own offset while the address still names the row, since the hash
   * effect runs only on a navigation; the hook brings that row back.
   */
  searching = false,
) => {
  const [highlight, setHighlight] = useState<string | null>(null);
  const { reportAnchorLookup, paneResetKey } = useAnchorScrollOwner(
    hash,
    pagePath,
  );
  const pending = useRef<string | null>(null);
  const anchorHash = useRef("");
  const requestedFocus = useRef<{ key: string; origin: Element | null } | null>(
    null,
  );
  const frame = useRef<number | null>(null);
  const timer = useRef<number | null>(null);

  const focusSetting = useCallback(
    (key: string) => {
      clearQuery();
      pending.current = key;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        const row = document.getElementById(settingAnchorId(key));
        if (pending.current !== key) return;
        // No row after the page has committed: the link is stale. The request
        // stays pending so a row that mounts when its provider keys load can
        // still claim it, and that claim reports the hit below.
        reportAnchorLookup(anchorHash.current, row !== null);
        if (!row) return;
        pending.current = null;
        const request = requestedFocus.current;
        const active = document.activeElement;
        // Focus moves to the row when the request came from inside the
        // settings surface, and also when nothing holds focus at all: a link
        // from another page takes its button away with the route, leaving
        // focus on <body> and a keyboard user at the top of a page they did
        // not choose. A person who has since focused something real keeps it.
        const isUnclaimed =
          active === null ||
          active === document.body ||
          active === document.documentElement ||
          !active.isConnected;
        if (request?.key === key) {
          requestedFocus.current = null;
          // Don't take focus back if the person moved it while a row was loading.
          if (active === request.origin || isUnclaimed) {
            focusSettingRow(row, key);
          }
        } else if (request === null && isUnclaimed) {
          focusSettingRow(row, key);
        }
        const reduceMotion = window.matchMedia?.(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        row.scrollIntoView({
          behavior: reduceMotion ? "instant" : "smooth",
          block: "center",
        });
        setHighlight(key);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setHighlight(null), 2400);
      });
    },
    [clearQuery],
  );
  const { closedByHit, closedByClear } = useSearchCloseAnchor(
    hash,
    searching,
    focusSetting,
  );

  const requestFocus = useCallback((key: string) => {
    requestedFocus.current = { key, origin: document.activeElement };
  }, []);

  const cancelPendingFocus = useCallback(() => {
    pending.current = null;
    requestedFocus.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  useEffect(() => {
    pending.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (timer.current !== null) window.clearTimeout(timer.current);
    setHighlight(null);
    const anchor = anchorIdOf(hash);
    anchorHash.current = hash;
    if (
      requestedFocus.current &&
      settingAnchorId(requestedFocus.current.key) !== anchor
    ) {
      requestedFocus.current = null;
    }
    if (anchor.startsWith("setting-")) focusSetting(anchor.slice(8));
  }, [hash, page, focusSetting]);

  // Provider-dependent rows mount only after keys have loaded. Retry only a
  // still-pending target, not a row that was already revealed to the user.
  useEffect(() => {
    if (pending.current) focusSetting(pending.current);
  }, [availability, focusSetting]);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return {
    highlight,
    paneResetKey,
    focusSetting,
    requestFocus,
    cancelPendingFocus,
    closedByHit,
    closedByClear,
  };
};
