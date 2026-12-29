import enMessages from "../i18n/locales/en.json";

/**
 * One page per section of the settings surface. Each page is a route
 * (`/dashboard/settings/<id>`), owns a short list of groups, and is short
 * enough to scan without a scroll spy.
 *
 * `titleKey` and `descriptionKey` are en.json keys rather than strings:
 * the page headings are written as `FormattedMessage` literals in
 * `SettingsPageHeader`, so extraction creates the keys, and this registry
 * reads the same catalog the rest of the app renders from. A key that no
 * longer matches a literal fails `settings-registry.test.ts`.
 */
export type SettingsPageId =
  | "home"
  | "dictation"
  | "ai-models"
  | "shortcuts"
  | "appearance"
  | "privacy-data"
  | "system"
  | "account";

export type SettingsPageMeta = {
  id: SettingsPageId;
  titleKey: string;
  descriptionKey: string;
};

export const SETTINGS_PAGES: SettingsPageMeta[] = [
  {
    // The landing page: the two things a person checks most, and a way into
    // every page that owns them. It is named Overview rather than Home because
    // the app's own rail already has a Home, and two Homes one rail apart name
    // two different places.
    id: "home",
    titleKey: "overview",
    descriptionKey:
      "the_shortcuts_you_use_most_and_the_models_doing_the_work_rig",
  },
  {
    id: "dictation",
    titleKey: "dictation",
    descriptionKey:
      "how_mausvoice_listens_and_what_it_does_with_the_words_it_hea",
  },
  {
    id: "ai-models",
    titleKey: "ai_and_models",
    descriptionKey:
      "which_models_transcribe_your_speech_and_which_provider_polis",
  },
  {
    id: "shortcuts",
    titleKey: "shortcuts",
    descriptionKey:
      "the_keys_that_start_dictation_and_the_keys_that_switch_style",
  },
  {
    id: "appearance",
    titleKey: "appearance",
    descriptionKey:
      "how_the_pill_the_menu_bar_icon_and_celebrations_look_and_beh",
  },
  {
    id: "privacy-data",
    titleKey: "privacy_and_data",
    descriptionKey:
      "what_stays_on_this_computer_what_leaves_it_and_how_to_remove",
  },
  {
    id: "system",
    titleKey: "system",
    descriptionKey: "startup_input_permissions_updates_diagnostics_and_legal",
  },
  {
    id: "account",
    titleKey: "account",
    descriptionKey: "your_profile_your_sign_in_and_your_account",
  },
];

/**
 * The page a first-ever visit lands on. The surface remembers the last page
 * someone opened and reopens it, so this decides the landing once, not every
 * time: a returning person is not dragged back to the overview.
 */
export const DEFAULT_SETTINGS_PAGE: SettingsPageId = "home";

export const isSettingsPageId = (value: string): value is SettingsPageId =>
  SETTINGS_PAGES.some((page) => page.id === value);

/**
 * Group headings inside a page, in page order. Every entry below names one of
 * these keys, and the page components carry the matching literal, so a group
 * cannot be declared here and rendered nowhere.
 */
export type SettingGroupMeta = {
  key: string;
  page: SettingsPageId;
};

export const SETTING_GROUPS: SettingGroupMeta[] = [
  { key: "microphone_and_feedback", page: "dictation" },
  { key: "language", page: "dictation" },
  { key: "while_you_dictate", page: "dictation" },
  { key: "output", page: "dictation" },
  { key: "reminders", page: "dictation" },

  { key: "transcription", page: "ai-models" },
  { key: "post_processing", page: "ai-models" },
  { key: "assistant", page: "ai-models" },
  { key: "styles", page: "ai-models" },

  { key: "dictation", page: "shortcuts" },
  { key: "styles", page: "shortcuts" },

  { key: "pill", page: "appearance" },
  { key: "menu_bar", page: "appearance" },
  { key: "celebrations", page: "appearance" },

  { key: "what_leaves_your_device", page: "privacy-data" },
  { key: "history_and_storage", page: "privacy-data" },
  { key: "dictionary_learning", page: "privacy-data" },
  { key: "backup_and_restore", page: "privacy-data" },
  { key: "devices", page: "privacy-data" },

  { key: "startup", page: "system" },
  { key: "input_permissions", page: "system" },
  { key: "updates", page: "system" },
  { key: "support", page: "system" },
  { key: "legal", page: "system" },

  { key: "profile", page: "account" },
  { key: "security", page: "account" },
  { key: "danger_zone", page: "account" },
];

export type SettingEntry = {
  /** The setting's identity; it is also the row's message id unless `titleKey` is set. */
  key: string;
  /**
   * en.json key of the row title, when the title copy has moved on from the
   * setting key. Defaults to `key`. Use only where the key's derived id no
   * longer matches the wording the row should show.
   */
  titleKey?: string;
  page: SettingsPageId;
  /** en.json key of the group heading this row renders under. */
  group: string;
  /** Lowercase synonyms the title alone would miss. */
  aliases: string[];
};

/** Rows whose title copy has changed since their setting key was minted. */
const SETTING_TITLE_KEYS: Record<string, string> = {
  show_pill_position_with_modifier_double_tap:
    "point_out_the_pill_with_a_double_tap",
  pill_boundary_deformation: "give_way_at_window_edges",
};

const settingsForGroup = (
  page: SettingsPageId,
  group: string,
  aliasesByKey: Record<string, string[]>,
): SettingEntry[] =>
  Object.entries(aliasesByKey).map(([key, aliases]) => ({
    key,
    ...(SETTING_TITLE_KEYS[key] ? { titleKey: SETTING_TITLE_KEYS[key] } : {}),
    page,
    group,
    aliases,
  }));

/** en.json key that names this row's title. */
export const settingTitleKeyOf = (entry: SettingEntry): string =>
  entry.titleKey ?? entry.key;

export const SETTING_ENTRIES: SettingEntry[] = [
  ...settingsForGroup("dictation", "microphone_and_feedback", {
    microphone: ["mic", "input device", "capture"],
    audio: ["sound", "speaker", "volume", "chime"],
  }),
  ...settingsForGroup("dictation", "language", {
    dictation_language: ["language", "locale", "multilingual"],
    multiple_languages: ["multilingual", "language hotkeys", "switch language"],
  }),
  ...settingsForGroup("dictation", "while_you_dictate", {
    spoken_commands: ["voice commands", "new line", "punctuation"],
    silence_hallucination_filter: ["hallucination", "noise", "filter"],
    switch_style_while_dictating: ["cycle styles", "arrow keys"],
  }),
  ...settingsForGroup("dictation", "output", {
    text_insertion_options: ["paste", "typing", "insert", "apps"],
    real_time_output: ["realtime", "streaming", "live"],
    review_before_insert: ["review", "composer", "approve"],
    dictation_limit: ["max length", "timeout", "limit"],
    hands_free_output_delay: ["delay", "handsfree", "wait"],
  }),
  ...settingsForGroup("dictation", "reminders", {
    voice_typing_tip: [
      "typing tip",
      "reminder",
      "nudge",
      "snooze",
      "no thanks",
      "voice typing",
    ],
  }),

  ...settingsForGroup("ai-models", "transcription", {
    // One row, titled by whichever provider is selected, and this key is its
    // anchor. The standalone provider-key rows are gone: a key is created
    // inside the task's own dialog, so this row is where both "which provider"
    // and "which key" are answered, and every provider name is an alias.
    ai_transcription: [
      "stt",
      "speech to text",
      "model",
      "local",
      "whisper",
      "assemblyai",
      "elevenlabs",
      "gladia",
      "azure",
      "gemini",
      "openai",
      "openrouter",
      "speaches",
      "xai",
      "grok",
      "soniox",
      "groq",
      "speechmatics",
      "custom websocket",
      "custom-websocket",
      // Transcription-capable providers that had no alias, so their key row
      // was reachable only if the person knew the row was called "AI
      // transcription". "OpenAI compatible" covers both the words and the
      // `openai-compatible` id a base-URL server is stored under.
      "aldea",
      "openai compatible",
      "openai-compatible",
      // Deepgram and the rest of the provider names are aliases because the
      // row's title is a provider: someone looking for where their AssemblyAI
      // key lives searches for AssemblyAI.
      "deepgram",
      // People managing keys look for "api key"; the row is where keys are
      // created and chosen, so it must be reachable that way too.
      "api key",
      "apikey",
      "api-key",
      // Combined provider-and-key searches: someone looking for "groq api key"
      // or "deepgram api key" finds this row too, alongside the individual
      // aliases above.
      "groq api key",
      "deepgram api key",
    ],
  }),
  ...settingsForGroup("ai-models", "post_processing", {
    // Same shape as the transcription row above.
    ai_post_processing: [
      "polish",
      "cleanup",
      "llm",
      "openai",
      "openrouter",
      "ollama",
      "azure",
      "deepseek",
      "gemini",
      "claude",
      "anthropic",
      "cerebras",
      // xAI transcribes and post-processes; only the transcription row carried
      // the name, so this reversed the id-only case.
      "xai",
      // Groq is one of the providers this row can name.
      "groq",
      // People managing keys look for "api key"; the row is where keys are
      // created and chosen, so it must be reachable that way too.
      "api key",
      "apikey",
      "api-key",
      // Combined provider-and-key searches: someone looking for "groq api key"
      // or "deepgram api key" finds this row too, alongside the individual
      // aliases above.
      "groq api key",
      "deepgram api key",
    ],
    fast_styling_for_short_dictations: [
      "short dictation",
      "fast style",
      "local",
    ],
  }),
  ...settingsForGroup("ai-models", "assistant", {
    assistant_mode: ["agent", "chat", "assistant", "claude", "gpt"],
  }),
  ...settingsForGroup("ai-models", "styles", {
    styling_mode: ["app styles", "manual styles"],
    automatic_style_loading: ["auto load style"],
  }),

  ...settingsForGroup("shortcuts", "dictation", {
    hotkey_shortcuts: ["hotkey", "keyboard", "keybind"],
  }),
  ...settingsForGroup("shortcuts", "styles", {
    style_hotkeys: ["style keys"],
  }),

  ...settingsForGroup("appearance", "pill", {
    dictation_pill_visibility: ["pill", "show pill", "hide pill"],
    pill_placement: ["pill position", "top", "bottom", "anchor"],
    pill_loading_indicator: [
      "loading indicator",
      "loading",
      "spinner",
      "circular",
      "circular only",
      "verbatim",
      "text only",
      "moving line",
      "progress",
      "activity",
      "transcribing",
    ],
    // The setting key is this row's stable identity. Its title is the message id
    // from SETTING_TITLE_KEYS, so the title keeps its wording: a rename there would
    // make the row unfindable. The aliases carry the plainer words a person searches
    // with instead.
    show_pill_position_with_modifier_double_tap: [
      "pill position",
      "modifier",
      "find pill",
      "locate pill",
      "point pill",
      "flash pill",
      "alt",
      "alternate",
      "option",
      "shift",
      "ctrl",
      "control",
      "double tap",
      "off",
      "disabled",
    ],
    reset_pill_position: ["pill monitor", "move pill"],
    pill_boundary_deformation: [
      "edge",
      "window edge",
      "squeeze",
      "deform",
      "shape",
      "lean",
      "pill edge",
      "pill deformation",
    ],
  }),
  ...settingsForGroup("appearance", "menu_bar", {
    show_menu_bar_icon: ["tray", "menu bar", "taskbar"],
  }),
  ...settingsForGroup("appearance", "celebrations", {
    streak_celebrations: ["flame", "fireworks", "rewards"],
  }),

  ...settingsForGroup("privacy-data", "what_leaves_your_device", {
    where_your_dictation_audio_goes: [
      "audio",
      "audio sent",
      "microphone upload",
      "provider",
      "recording upload",
      "streaming",
    ],
    elevenlabs_keyterms: ["keyterms", "surcharge", "elevenlabs"],
  }),
  ...settingsForGroup("privacy-data", "history_and_storage", {
    incognito_mode: ["private", "incognito", "no history"],
    include_incognito_in_stats: ["stats", "usage"],
    preserve_audio_on_failure: ["failed audio", "replay", "snapshot"],
    voquill_migration: [
      "voquill",
      "migration",
      "import",
      "legacy",
      "re-enter api keys",
    ],
  }),
  ...settingsForGroup("privacy-data", "backup_and_restore", {
    create_a_backup: [
      "backup",
      "export",
      "portable",
      "encrypted",
      "migrate",
      "move computer",
    ],
    restore_from_a_backup: [
      "restore",
      "import",
      "recover",
      "migrate",
      "move computer",
    ],
  }),
  ...settingsForGroup("privacy-data", "dictionary_learning", {
    auto_learn_dictionary: ["autolearn", "dictionary", "corrections"],
    learn_from_corrections: ["watch edits"],
  }),
  ...settingsForGroup("privacy-data", "devices", {
    multi_device: ["pair", "remote", "phone"],
  }),
  ...settingsForGroup("system", "startup", {
    start_on_system_startup: ["autostart", "launch", "boot"],
    start_minimized: ["minimized", "tray", "hidden", "menu bar"],
    always_run_as_administrator: ["admin", "elevated", "uac"],
  }),
  ...settingsForGroup("system", "input_permissions", {
    configure_input_permissions: ["setup permissions", "uinput", "udev"],
  }),
  ...settingsForGroup("system", "updates", {
    software_update: ["check for updates", "version", "check now"],
    automatically_show_updates: ["auto update", "update popup"],
    update_channel: ["beta", "stable", "prerelease", "channel"],
  }),
  ...settingsForGroup("system", "support", {
    diagnostics: ["debug", "logs", "troubleshoot"],
  }),
  ...settingsForGroup("system", "legal", {
    terms_conditions: ["licence", "license", "legal"],
  }),

  ...settingsForGroup("account", "profile", {
    name: ["profile", "username", "display name"],
  }),
  ...settingsForGroup("account", "security", {
    change_password: ["password", "reset"],
    sign_out: ["log out", "logout", "sign out"],
  }),
  ...settingsForGroup("account", "danger_zone", {
    clear_local_data: [
      "danger zone",
      "delete data",
      "reset",
      "wipe",
      "history",
    ],
    delete_account: ["remove account", "close account"],
  }),
];

export type SettingHit = {
  entry: SettingEntry;
  title: string;
  pageTitle: string;
  groupTitle: string;
};

export type SettingAvailability = Readonly<Partial<Record<string, boolean>>>;
export type SettingsSearchOptions = {
  availability?: SettingAvailability;
  messages?: Readonly<Record<string, unknown>>;
};

const englishMessages = enMessages as Record<string, string>;

export const settingTitleOf = (
  key: string,
  messages?: SettingsSearchOptions["messages"],
): string => {
  const localized = messages?.[key];
  return typeof localized === "string"
    ? localized
    : (englishMessages[key] ?? key);
};

const pageMetaOf = (page: SettingsPageId): SettingsPageMeta | undefined =>
  SETTINGS_PAGES.find((entry) => entry.id === page);

export const pageTitleOf = (
  page: SettingsPageId,
  messages?: SettingsSearchOptions["messages"],
): string => {
  const meta = pageMetaOf(page);
  return meta ? settingTitleOf(meta.titleKey, messages) : page;
};

const groupTitleOf = (
  group: string,
  messages?: SettingsSearchOptions["messages"],
): string => settingTitleOf(group, messages);

export const settingEntryOf = (key: string): SettingEntry | undefined =>
  SETTING_ENTRIES.find((entry) => entry.key === key);

/** Groups for one page, in page order, that have at least one visible row. */
export const groupsForPage = (
  page: SettingsPageId,
  availability?: SettingAvailability,
): string[] => {
  const visible = SETTING_ENTRIES.filter(
    (entry) =>
      entry.page === page && isSettingAvailable(entry.key, availability),
  );
  return SETTING_GROUPS.filter((group) => group.page === page)
    .map((group) => group.key)
    .filter((key) => visible.some((entry) => entry.group === key));
};

export const isSettingAvailable = (
  key: string,
  availability?: SettingAvailability,
): boolean => availability?.[key] !== false;

/**
 * Match available controls using localized titles and shared search aliases.
 * Explicitly unknown availability is excluded until a row can render. Deep
 * links can still retain an unknown target while its data loads.
 */
export const searchSettings = (
  query: string,
  { availability, messages }: SettingsSearchOptions = {},
): SettingHit[] => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return SETTING_ENTRIES.filter((entry) =>
    availability && Object.hasOwn(availability, entry.key)
      ? availability[entry.key] === true
      : isSettingAvailable(entry.key, availability),
  )
    .map((entry) => ({
      entry,
      title: settingTitleOf(settingTitleKeyOf(entry), messages),
      pageTitle: pageTitleOf(entry.page, messages),
      groupTitle: groupTitleOf(entry.group, messages),
    }))
    .filter(
      ({ entry, title, pageTitle, groupTitle }) =>
        title.toLowerCase().includes(needle) ||
        pageTitle.toLowerCase().includes(needle) ||
        groupTitle.toLowerCase().includes(needle) ||
        entry.aliases.some((alias) => alias.includes(needle)),
    );
};

/** Search hits grouped by page, in page order, for the results list. */
export const searchResultsByPage = (
  hits: SettingHit[],
): { page: SettingsPageMeta; hits: SettingHit[] }[] =>
  SETTINGS_PAGES.map((page) => ({
    page,
    hits: hits.filter((hit) => hit.entry.page === page.id),
  })).filter((group) => group.hits.length > 0);
