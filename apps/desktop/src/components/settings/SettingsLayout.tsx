import { isComposingKey } from "../common/ime-keyboard";
import { Search } from "lucide-react";
import { Box, InputAdornment, Stack, TextField } from "@mui/material";
import { FormattedMessage, useIntl } from "react-intl";
import {
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  SETTINGS_PAGES,
  searchSettings,
  type SettingHit,
  type SettingsPageId,
} from "../../utils/settings-registry";
import { FOCUS_OUTLINE_WIDTH, visuallyHidden } from "../../styles/a11y";
import { cssTransition } from "../../styles/motion";
import { CollapsingHeaderPage } from "../common/CollapsingHeaderPage";
import { useClearSearchFocus } from "../common/use-clear-search-focus";
import { useSettingsAvailability } from "./settings-availability";
import { SETTINGS_PAGE_COPY } from "./settings-page-copy";
import {
  rememberLastSettingsPage,
  resolveSettingsTarget,
  settingAnchorId,
  settingsPagePath,
  SETTINGS_BASE_PATH,
} from "./settings-routes";
import {
  SettingsFocusContext,
  SettingsHighlightContext,
} from "./settings-highlight";
import { useSettingsAnchor } from "./use-settings-anchor";
import { SettingsSearchResults } from "./SettingsSearchResults";
import { settingSearchGlyphProps } from "./setting-row-chassis";

const settingsWideLayoutQuery = "@container settings-layout (min-width: 680px)";

/**
 * The breathing room between the reading column and the scroll bar. The lane
 * reserves its own 12px, and this adds a further 24px (twice the lane) so the
 * cards never sit against the bar. It only applies once the container is wide
 * enough to keep the 416px reading column the wide layout promises, so the
 * 680px breakpoint is untouched. Band and pane body share it so the heading and
 * the cards keep the same right edge.
 */
const settingsReadingGutterQuery =
  "@container settings-layout (min-width: 720px)";
const settingsReadingGutter = {
  [settingsReadingGutterQuery]: { pr: 3 },
} as const;

/**
 * The reading column is already inset by the split's padding, so the band
 * carries no gutter of its own: a heading set in from the cards below it
 * reads as belonging to something else. It shares the gutter the pane body
 * uses at wide widths, so the two always meet the same right edge.
 */
const settingsBandContainerProps = {
  maxWidth: false,
  disableGutters: true,
  sx: settingsReadingGutter,
} as const;
const settingsDescriptionSx = { maxWidth: "72ch" };

/**
 * Rail entry for one page. Links, not buttons: each page is a route, the
 * browser owns back and forward, and `aria-current` marks where you are without
 * a scroll spy guessing.
 *
 * The highlight is the text itself and nothing else. A filled box around the
 * current row made the rail look like a control standing beside the page rather
 * than the list of pages it is — and at eight rows, eight boxes waiting to be
 * filled is more furniture than navigation. Colour (`text.primary` vs
 * `text.secondary`) carries "you are here"; weight stays constant so selecting
 * a page never shifts the label's glyph width (#406 §4).
 */
const SettingsRailLink = ({
  pageId,
  selected,
}: {
  pageId: (typeof SETTINGS_PAGES)[number]["id"];
  selected: boolean;
}) => (
  <Box
    component={Link}
    to={settingsPagePath(pageId)}
    aria-current={selected ? "page" : undefined}
    sx={{
      display: "flex",
      alignItems: "center",
      minHeight: 32,
      px: 1.5,
      borderRadius: 1,
      fontSize: "0.8125rem",
      fontWeight: 500,
      color: selected ? "text.primary" : "text.secondary",
      textDecoration: "none",
      whiteSpace: "nowrap",
      transition: cssTransition("color"),
      "&:hover": { color: "text.primary" },
      "&:focus-visible": {
        outline: `${FOCUS_OUTLINE_WIDTH} solid`,
        outlineColor: "primary.main",
        outlineOffset: -2,
      },
    }}
  >
    {SETTINGS_PAGE_COPY[pageId].title}
  </Box>
);

/**
 * Whether a keydown should move focus to the search box.
 *
 * A bare `/` from anywhere on the surface is the shortcut people expect from a
 * search box. A modified `/` belongs to the browser or the app, and a `/` typed
 * inside a field has to reach that field, so both are left alone.
 */
const isSearchShortcut = (event: KeyboardEvent): boolean => {
  if (
    event.key !== "/" ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isComposingKey(event) ||
    event.defaultPrevented
  ) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  return (
    !target ||
    (!/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) &&
      !target.isContentEditable &&
      !target.closest?.('[role="dialog"], [role="alertdialog"]'))
  );
};

/**
 * The settings surface: a rail of pages, a search field, and the current page.
 *
 * In the wide layout the rail stays beside the scrolling page. In compact
 * layouts it scrolls above the page so enlarged navigation cannot consume the
 * whole viewport or obscure the settings underneath. The page uses a
 * side rail only when its own content area leaves enough room for readable
 * settings rows. The dashboard navigation reduces that area, so the application
 * window width is not a useful breakpoint. In compact mode, page links wrap to
 * another row instead of hiding in a horizontal scroll strip.
 */
const useRememberLastSettingsPage = (
  activePage: ReturnType<typeof useSettingsActivePage>,
) => {
  useEffect(() => {
    if (activePage) rememberLastSettingsPage(activePage.id);
  }, [activePage]);
};

const useSearchShortcut = (
  searchInput: React.RefObject<HTMLInputElement | null>,
) => {
  // `/` reaches search from anywhere on the surface, which is the shortcut
  // people already expect from search boxes.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event)) return;
      event.preventDefault();
      searchInput.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchInput]);
};

const useSettingsActivePage = () => {
  const pageMatch = useMatch(`${SETTINGS_BASE_PATH}/:page`);
  return SETTINGS_PAGES.find((page) => page.id === pageMatch?.params.page);
};

const handleSearchKeyDown = (
  event: React.KeyboardEvent,
  {
    hits,
    setQuery,
    openHit,
  }: {
    hits: SettingHit[];
    setQuery: (query: string) => void;
    openHit: (hit: SettingHit) => void;
  },
): void => {
  // A key pressed while an input method editor is composing belongs
  // to the IME, not to the search box: for Korean and Chinese that
  // is how a candidate list is confirmed, and for Japanese how a
  // conversion is committed. Chrome reports the boundary as key
  // code 229 with an empty `key`, and the composing flag stays true
  // on the event that ends the composition, so both are checked
  // before anything acts on the key.
  if (isComposingKey(event.nativeEvent)) {
    return;
  }
  if (event.key === "Escape") {
    setQuery("");
    return;
  }
  // Enter opens the first result, the way a search box behaves
  // everywhere else: the panel is one Tab away for anyone who
  // would rather pick a different row.
  if (event.key === "Enter" && hits.length > 0) {
    event.preventDefault();
    openHit(hits[0]);
  }
};

type SettingsRailProps = {
  query: string;
  activePageId: string | undefined;
  searchInput: React.RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onSearchKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
};

/**
 * Search and the page links. Sticky above the reading column in the wide
 * layout, wrapped above it in the compact one. In compact layouts it scrolls
 * away so the full settings page remains reachable at large zoom.
 */
const SettingsRail = ({
  query,
  activePageId,
  searchInput,
  onQueryChange,
  onSearchKeyDown,
}: SettingsRailProps) => {
  const intl = useIntl();
  return (
    <Stack
      className="settings-layout-rail"
      spacing={2}
      sx={{
        width: "100%",
        flexShrink: 0,
        position: "static",
        top: 0,
        // Selected segmented buttons can have their own stacking order;
        // the sticky rail must remain above the scrolled page controls.
        zIndex: 10,
        bgcolor: "background.default",
        alignSelf: "flex-start",
        [settingsWideLayoutQuery]: {
          // At 680px of page space, 208px plus the 32px gap leaves a
          // 416px reading column after the 24px outer inset.
          width: 208,
          position: "sticky",
        },
      }}
    >
      <TextField
        inputRef={searchInput}
        className="settings-layout-search"
        sx={{
          width: "100%",
          maxWidth: 360,
          "& input::placeholder": {
            color: "text.secondary",
            opacity: 1,
          },
        }}
        fullWidth
        size="small"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onSearchKeyDown}
        placeholder={intl.formatMessage({
          defaultMessage: "Search settings",
        })}
        slotProps={{
          htmlInput: {
            "aria-label": intl.formatMessage({
              defaultMessage: "Search settings",
            }),
          },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <Search {...settingSearchGlyphProps} />
              </InputAdornment>
            ),
          },
        }}
      />
      <Stack
        className="settings-layout-navigation"
        component="nav"
        aria-label={intl.formatMessage({
          defaultMessage: "Settings sections",
        })}
        direction="row"
        spacing={0.25}
        useFlexGap
        sx={{
          flexWrap: "wrap",
          pb: 0.5,
          [settingsWideLayoutQuery]: {
            flexDirection: "column",
            flexWrap: "nowrap",
            pb: 0,
          },
        }}
      >
        {SETTINGS_PAGES.map((page) => (
          <SettingsRailLink
            key={page.id}
            pageId={page.id}
            selected={page.id === activePageId}
          />
        ))}
      </Stack>
    </Stack>
  );
};

/**
 * The band names what sits under it: the page, or the results while a query
 * is open. A page name the registry does not know is on its way to the entry
 * redirect, so the surface's own name stands in for that one frame.
 */
const SettingsBandTitle = ({
  searching,
  pageId,
}: {
  searching: boolean;
  pageId: SettingsPageId | undefined;
}) => {
  if (searching) {
    return <FormattedMessage defaultMessage="Search settings" />;
  }
  if (!pageId) {
    return <FormattedMessage defaultMessage="Settings" />;
  }
  return SETTINGS_PAGE_COPY[pageId].title;
};

/** The page's description, which the results view has no use for. */
const settingsBandDescription = (
  searching: boolean,
  pageId: SettingsPageId | undefined,
): ReactNode =>
  searching || !pageId ? undefined : SETTINGS_PAGE_COPY[pageId].description;

/** Announces how many settings a query found, without showing the count. */
const SearchStatus = ({
  searching,
  count,
}: {
  searching: boolean;
  count: number;
}) => (
  <Box component="span" role="status" sx={visuallyHidden}>
    {searching && (
      <FormattedMessage
        defaultMessage="{count, plural, =0 {No settings found.} one {# setting found.} other {# settings found.}}"
        values={{ count }}
      />
    )}
  </Box>
);

const SettingsPaneBody = ({
  searching,
  hits,
  onSelect,
  onClear,
}: {
  searching: boolean;
  hits: SettingHit[];
  onSelect: (hit: SettingHit) => void;
  onClear: () => void;
}) =>
  searching ? (
    <SettingsSearchResults hits={hits} onSelect={onSelect} onClear={onClear} />
  ) : (
    <Outlet />
  );

export const SettingsLayout = () => {
  const intl = useIntl();
  const location = useLocation();
  const navigate = useNavigate();
  const activePage = useSettingsActivePage();
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement | null>(null);
  const availability = useSettingsAvailability();
  const hits = useMemo(
    () => searchSettings(query, { availability, messages: intl.messages }),
    [query, availability, intl.messages],
  );

  const clearQuery = useCallback(() => setQuery(""), []);
  const searching = query.trim().length > 0;
  const {
    highlight,
    paneResetKey,
    focusSetting,
    requestFocus,
    cancelPendingFocus,
    markClosedWithoutRestore,
  } = useSettingsAnchor(
    location.hash,
    activePage?.id,
    availability,
    clearQuery,
    location.pathname,
    searching,
  );
  // The clear control hands focus back to the field, so it must not also let the
  // anchor restore scroll the pane back to the row named in the address.
  const clearSearchAndFocus = useClearSearchFocus(
    setQuery,
    searchInput,
    markClosedWithoutRestore,
  );
  useRememberLastSettingsPage(activePage);
  useSearchShortcut(searchInput);

  // A query belongs to the page it was typed on. Without this, picking a page
  // from the rail while a search is open leaves the results panel standing in
  // for the page that was just chosen, because the rail only changes the route.
  useEffect(() => {
    setQuery("");
  }, [location.pathname]);

  const openHit = (hit: SettingHit) => {
    requestFocus(hit.entry.key);
    markClosedWithoutRestore();
    setQuery("");
    const target = `${settingsPagePath(hit.entry.page)}#${settingAnchorId(
      hit.entry.key,
    )}`;
    // A hit for a row on the page already open, with that row already in the
    // address, is a navigation to where we are: the router would change
    // nothing, the hash effect below would not run, and the row the person
    // picked would neither light up nor scroll into view. So the one case the
    // effect cannot see is handled here, with the same call it makes.
    if (`${location.pathname}${location.hash}` === target) {
      focusSetting(hit.entry.key);
      return;
    }
    navigate(target);
  };

  // The results panel is another content under the band, which its title
  // says. Like a page change it opens at the top: typed on a scrolled page,
  // the first matches would otherwise sit above the offset the page was read
  // at. When the page comes back the key is the anchor hook's again, so a
  // live anchor still owns the scroll.
  const paneKey = searching ? "search-results" : paneResetKey;
  return (
    <SettingsFocusContext.Provider value={focusSetting}>
      <SettingsHighlightContext.Provider value={highlight}>
        <Box
          className="settings-layout-frame"
          sx={{
            width: "100%",
            minWidth: 0,
            height: "100%",
            containerName: "settings-layout",
            // A size container lets the compact reading pane match the
            // available height, independently of how tall the rail becomes.
            containerType: "size",
            overflowY: "auto",
          }}
        >
          <Stack
            className="settings-layout-split"
            direction="column"
            spacing={2}
            useFlexGap
            sx={{
              alignItems: "flex-start",
              // Compact column layout: the split keeps the same inset on every
              // side so the rail's search field and links are not flush to the
              // frame. In the wide row the right inset is zero so the page's
              // own scroll lane fills it and the bar reaches the window edge,
              // exactly as the dashboard's does; the lane then is the cards'
              // right gap (a page that fits carries none, the ScrollArea
              // contract). #539. The compact pane lets the outer container
              // scroll; the wide row pins itself to full height.
              pt: { xs: 0, sm: 1.5 },
              pb: { xs: 0, sm: 1.5 },
              pl: { xs: 0, sm: 1.5 },
              pr: { xs: 0, sm: 1.5 },
              height: "auto",
              minHeight: "100%",
              [settingsWideLayoutQuery]: {
                height: "100%",
                flexDirection: "row",
                gap: 4,
                pr: 0,
              },
            }}
          >
            <SettingsRail
              query={query}
              activePageId={activePage?.id}
              searchInput={searchInput}
              onQueryChange={(next) => {
                cancelPendingFocus();
                setQuery(next);
              }}
              onSearchKeyDown={(event) =>
                handleSearchKeyDown(event, { hits, setQuery, openHit })
              }
            />
            <SearchStatus searching={searching} count={hits.length} />
            <Box
              sx={{
                flexGrow: 1,
                minWidth: 0,
                width: "100%",
                // The rail and reading pane share the outer scrollport in
                // compact mode. The pane itself remains a full-height scroller.
                height: "100cqh",
                flex: "none",
                minHeight: 0,
                // At the top of the inner page, wheel and touch scrolling
                // must be able to continue into the compact navigation.
                "& [data-collapsing-header-scroller]": {
                  overscrollBehaviorY: "auto",
                },
                [settingsWideLayoutQuery]: {
                  height: "auto",
                  flex: "1 1 0%",
                  alignSelf: "stretch",
                  "& [data-collapsing-header-scroller]": {
                    overscrollBehaviorY: "contain",
                  },
                },
              }}
            >
              {/* Every page starts on the same line. The heading used to take
                  `auto` margins so a short page centred in the window, which
                  meant the heading sat at a different height on every page and
                  Shortcuts, the shortest of them, floated halfway down the
                  window while the long pages started at the top. The heading
                  still belongs to the page it names: it shrinks and sticks
                  rather than scrolling away from it. */}
              <CollapsingHeaderPage
                title={
                  <SettingsBandTitle
                    searching={searching}
                    pageId={activePage?.id}
                  />
                }
                subtitle={settingsBandDescription(searching, activePage?.id)}
                subtitleSx={settingsDescriptionSx}
                headerContainerProps={settingsBandContainerProps}
                // The shell stays mounted across pages, so a new page would
                // otherwise open at the previous one's scroll position. The
                // anchor hook says who owns the scroll: a live anchor, or the
                // page when there is none or the link is stale.
                resetKey={paneKey}
              >
                <Box sx={settingsReadingGutter}>
                  <SettingsPaneBody
                    searching={searching}
                    hits={hits}
                    onSelect={openHit}
                    onClear={clearSearchAndFocus}
                  />
                </Box>
              </CollapsingHeaderPage>
            </Box>
          </Stack>
        </Box>
      </SettingsHighlightContext.Provider>
    </SettingsFocusContext.Provider>
  );
};

/**
 * `/dashboard/settings` on its own, plus any unknown page name under it.
 *
 * Resolves `?setting=` and `?section=` links to the page that owns them and the
 * row to land on, and otherwise reopens the last page visited. Old links keep
 * working, and `Cmd+,` stops resetting the surface to the first page every
 * time.
 */
export const SettingsEntryRedirect = () => {
  const [params] = useSearchParams();
  const availability = useSettingsAvailability();
  const target = resolveSettingsTarget(
    { setting: params.get("setting"), section: params.get("section") },
    availability,
  );
  const to = target.setting
    ? `${settingsPagePath(target.page)}#${settingAnchorId(target.setting.key)}`
    : settingsPagePath(target.page);
  return <Navigate to={to} replace />;
};
