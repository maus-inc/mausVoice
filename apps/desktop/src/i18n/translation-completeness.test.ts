import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createIntl } from "react-intl";
import manifest from "./manifest.json";
import { PREVIEW_SAMPLE_MESSAGE } from "../components/tones/tone-form.utils";

/**
 * Localization completeness contract: a message that is copied verbatim into
 * every non-English catalog has silently shipped untranslated UI. Model names
 * with sizes, brand fragments, and identifiers are expected to stay identical
 * and are allow-listed; anything else must be flagged here (translate it or
 * consciously allow-list it).
 */
const UNIVERSAL_SAFE = [
  // Model catalogs: brand + version + size tuples never translate. Placeholder
  // sentences (e.g. "Version {version} is available.") MUST still be
  // translated, so ICU placeholders are not an exemption.
  /^(SenseVoice|NVIDIA|Whisper)\b/,
];

// The hold-failure snackbars. Each has a fallback chain in the component, so a
// catalogue that lost one would not fail anything at runtime -- it would render
// the message id in a red-bordered debug string instead, or silently fall through
// to the generic wording and tell the user less than the code knows. Both were
// genuinely lost once: the component chose the text into a variable and called
// `formatMessage({ defaultMessage })` once, which the extractor cannot see, and
// the two keys it could not see were then pruned while the call sites still used
// them.
const HOLD_FAILURE_MESSAGES = [
  "another_application_is_using_the_microphone_close_it_then_tr",
  "microphone_access_is_blocked_allow_it_in_your_system_setting",
  "could_not_open_the_microphone_in_advance_dictation_still_wor",
] as const;

// These user-facing controls and feedback messages must not fall back to
// English in any supported locale.
const FAILURE_AUDIO_MESSAGES = [
  "audio_not_saved",
  "connection_unavailable_recording_continues_locally",
  "incomplete_result_audio_saved_for_retry",
  "keeps_the_audio_of_a_failed_transcription_so_you_can_replay",
  "no_audio_captured",
  "partial_result_audio_not_saved",
  "recording_not_kept",
  "preserve_audio_on_failure",
  "saved_for_retry",
];

const REQUIRED_TRANSLATION_MESSAGES = [
  "the_microphone_preference_could_not_be_confirmed_and_may_cha",
  "the_style_change_could_not_be_confirmed_and_may_apply_later",
  "open_logs_folder",
  "tips",
  "deletion_was_not_confirmed_some_local_data_may_already_have",
  "logs_that_are_not_valid_utf_8_are_omitted_from_the_bundle",
  "select_or_type_a_model",
  "search",
  "the_support_bundle_includes_account_details_and_logs_review",
  "dismiss_notification",
  "earlier_transcript_save_result",
  "could_not_change_the_receiver_port_previous_settings_were_re",
  "could_not_restore_the_receiver_or_its_saved_port_check_its_s",
  "receiver_port_must_be_between_1_and_65535",
  "tool_parameters",
  "more_information_about_item",
  "about_the_v1_path_setting",
  "insertion_method_for_app",
  "paste_binding_for_app",
  "simulated_typing_speed_for_app",
  "use_default_typing_speed_for_app",
  "writing_style",
  "writing_style_for_appname",
  "some_terms_may_have_been_added_copy_your_text_check_your_dic",
  "saving_may_finish_after_you_close_cancel_to_copy_your_text_a",
  "teach_mausvoice_your_vocabulary",
  "add_names_and_terms_it_may_mishear_or_replace_a_word_automat",
  "add_term",
  "original_term",
  "what_you_say",
  "becomes",
  "replacement_term",
  "how_it_is_written",
  "replacement",
  "swap_what_you_said_for_the_spelling_you_want",
  "term_or_terms",
  "enter_a_term",
  "add_count_terms",
  "add",
  "saving",
  "discard_changes",
  "you_have_unsaved_changes_closing_now_loses_them",
  "discard",
  "cancel",
  "replace_one_word_or_phrase_with_another_whenever_mausvoice_h",
  "add_words_mausvoice_should_expect_so_it_spells_names_and_jar",
  "could_not_activate_the_current_hotkey_please_try_again",
  "could_not_load_shortcuts",
  "does_the_shortcut_highlight_when_pressed",
  "failed_to_load_hotkeys_please_try_again",
  "failed_to_save_hotkey_please_try_again",
  "mausvoice_is_taking_longer_than_expected_to_start",
  "reload_app",
  "try_again_or_restart_mausvoice_if_the_problem_continues",
  "preserve_audio_on_failure",
  "fast_styling_left_the_last_droppedchars_characters_of_that_d",
  "fast_styling_left_the_last_droppedchars_characters_of_the_au",
  "fast_styling_left_the_last_droppedchars_characters_unstyled",
  "balanced_applies_every_rule_conservative_keeps_a_phrase_unle",
  "local_styling_removed_the_whole_transcript_and_the_store_rej",
  "online_styling_could_not_be_used_for_this_dictation",
  "option_expands_contractions_in_formal_and_contracts_them_in",
  "online_styling_failed_because_reason_your_local_style_was_ap",
  "styling_failed_because_reason",
  "styling_failed_because_reason_the_app_did_not_insert_the_tra",
  "styling_failed_because_reason_the_raw_transcript_is_availabl",
  "styling_failed_because_reason_the_raw_transcript_is_saved_in",
  "styling_failed_because_reason_the_transcript_could_not_be_sa",
  "the_incomplete_styling_reply_was_discarded_at_the_model_s_ou",
  "the_invalid_styling_reply_was_discarded_and_the_raw_transcri",
  "the_online_styling_reply_was_unusable_and_the_transcript_cou",
  "the_online_styling_reply_was_unusable_the_original_transcrip",
  "the_original_transcript_was_saved_because_the_online_styling",
  "the_post_processing_provider_returned_an_error",
  "the_provider_could_not_be_reached",
  "the_provider_rate_limit_was_reached",
  "the_provider_rejected_authentication_or_access",
  "the_provider_reply_was_unusable_so_the_previous_transcript_w",
  "the_provider_reply_was_unusable_so_the_raw_transcript_was_sa",
  "the_provider_reply_was_unusable_the_raw_transcript_is_availa",
  "the_provider_reported_a_quota_or_billing_issue",
  "the_provider_request_or_usage_limit_was_reached",
  "the_request_timed_out",
  "the_request_was_cancelled",
  "the_truncated_styling_reply_was_discarded_at_the_model_s_out",
  "the_unreadable_styling_reply_was_discarded_leaving_the_previ",
] as const;

const REQUIRED_MESSAGE_PLACEHOLDERS: Record<string, readonly string[]> = {
  earlier_transcript_save_result: ["result"],
  more_information_about_item: ["item"],
  insertion_method_for_app: ["app"],
  paste_binding_for_app: ["app"],
  simulated_typing_speed_for_app: ["app"],
  use_default_typing_speed_for_app: ["app"],
  writing_style_for_appname: ["appName"],
  // A description that names option labels loses one when a translator drops
  // the placeholder, and the sentence then points at nothing.
  balanced_applies_every_rule_conservative_keeps_a_phrase_unle: [
    "balanced",
    "conservative",
  ],
  option_expands_contractions_in_formal_and_contracts_them_in: [
    "option",
    "formal",
    "casual",
  ],
  fast_styling_left_the_last_droppedchars_characters_of_that_d: [
    "droppedChars",
  ],
  fast_styling_left_the_last_droppedchars_characters_of_the_au: [
    "droppedChars",
  ],
  fast_styling_left_the_last_droppedchars_characters_unstyled: ["droppedChars"],
  online_styling_failed_because_reason_your_local_style_was_ap: ["reason"],
  styling_failed_because_reason: ["reason"],
  styling_failed_because_reason_the_app_did_not_insert_the_tra: ["reason"],
  styling_failed_because_reason_the_raw_transcript_is_availabl: ["reason"],
  styling_failed_because_reason_the_raw_transcript_is_saved_in: ["reason"],
  styling_failed_because_reason_the_transcript_could_not_be_sa: ["reason"],
};

type Messages = Record<string, string>;

const loadLocales = (): Record<string, Messages> => {
  const locales: Record<string, Messages> = {};
  for (const locale of manifest.supportedLocales as string[]) {
    locales[locale] = JSON.parse(
      readFileSync(
        new URL(`./locales/${locale}.json`, import.meta.url),
        "utf8",
      ),
    );
  }
  return locales;
};

/**
 * The message table for one locale.
 *
 * `loadLocales` only fills in the locales the manifest lists, so a lookup that
 * comes up empty means the manifest and these assertions disagree -- worth a
 * message naming both. These reads used to be `locales[locale]!`, which handed
 * the next line `undefined` and surfaced as a `TypeError` naming neither.
 */
const messagesFor = (
  locales: Record<string, Messages>,
  locale: string,
): Messages => {
  const messages = locales[locale];
  if (!messages) {
    throw new Error(
      `Expected the manifest to list "${locale}", loaded: ${Object.keys(locales).join(", ")}`,
    );
  }
  return messages;
};

/** `react-intl` types a descriptor's `id` as optional; these fixtures need it. */
const messageId = (descriptor: { id?: string }): string => {
  if (!descriptor.id) {
    throw new Error(
      `Expected the message descriptor to carry an id, got ${JSON.stringify(descriptor)}`,
    );
  }
  return descriptor.id;
};

describe("i18n catalogs", () => {
  it.each(manifest.supportedLocales.filter((locale) => locale !== "en"))(
    "localizes %s controls identified in accepted feedback",
    (locale) => {
      const locales = loadLocales();
      const keys = [
        "allowed",
        "denied",
        "basics",
        "fix_the_grammar_in_my_last_dictation",
        "summarize_my_last_dictation_briefly",
        "preview_failed",
        "this_style_changed_elsewhere_close_and_reopen_the_editor_bef",
        "i_just_got_back_from_the_store_and_uh_we_need_milk_eggs_and",
        "behavior",
        "define",
        "discard",
        "discard_changes",
        "examples",
        "first_name",
        "installed",
        "join_beta",
        "last_name",
        "remote",
        "review",
        "run_preview",
        "stable",
        "test_style",
        "try_it",
        "tune",
        "update_channel",
        "writing_tips",
        "describe_how_the_style_should_sound",
        "give_the_style_a_name",
        "name_the_voice_first_then_the_rules_one_sentence_of_example",
        "no_text_generation_provider_is_configured_so_the_preview_can",
        "sample_dictation_to_restyle",
        "styling_the_sample",
        "test_and_review",
        "the_prompt_runs_as_the_style_instruction_on_every_post_proce",
        "you_have_unsaved_changes_closing_now_loses_them",
      ];
      for (const key of keys) {
        expect(locales[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
        // "Stable" is also the French name of the stable release channel.
        if (locale === "fr" && key === "stable") {
          expect(locales[locale][key]).toBe("Stable");
        } else {
          expect(locales[locale][key], `${locale}:${key}`).not.toBe(
            locales.en[key],
          );
        }
      }
    },
  );

  it.each(manifest.supportedLocales)(
    "formats distinct style hints and provider guidance in %s",
    (locale) => {
      const locales = loadLocales();
      const intl = createIntl({
        locale,
        messages: locales[locale],
        onError: (error) => {
          throw error;
        },
      });
      expect(intl.formatMessage(PREVIEW_SAMPLE_MESSAGE)).toBe(
        messagesFor(locales, locale)[messageId(PREVIEW_SAMPLE_MESSAGE)],
      );
      const dualKey =
        "use_backwardhotkey_or_forwardhotkey_while_dictating_to_switc";
      const singleKey =
        "choose_different_writing_styles_to_change_how_you_sound_whil";
      const dual = intl.formatMessage(
        { id: dualKey },
        {
          backwardHotkey: "Ctrl+Left",
          forwardHotkey: "Ctrl+Right",
        },
      );
      expect(dual).toContain("Ctrl+Left");
      expect(dual).toContain("Ctrl+Right");
      expect(
        intl.formatMessage({ id: singleKey }, { hotkey: "Ctrl+Down" }),
      ).toContain("Ctrl+Down");
      for (const key of [
        dualKey,
        "you_can_create_this_style_without_a_preview_configure_a_text",
      ]) {
        expect(locales[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
        if (locale !== "en")
          expect(locales[locale][key]).not.toBe(locales.en[key]);
      }
    },
  );

  it.each(manifest.supportedLocales)(
    "translates the pairing failure guidance in %s",
    (locale) => {
      const locales = loadLocales();
      for (const key of [
        "pairing_did_not_finish_check_trusted_devices_the_invite_and",
        "could_not_finish_saving_check_your_trusted_devices_before_tr",
      ]) {
        expect(locales[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
        if (locale !== "en")
          expect(locales[locale][key]).not.toBe(locales.en[key]);
      }
    },
  );

  it.each(manifest.supportedLocales)(
    "provides distinct password visibility labels in %s",
    (locale) => {
      const locales = loadLocales();
      const messages = messagesFor(locales, locale);
      for (const key of ["show_password", "show_confirmation_password"]) {
        expect(messages[key]?.trim(), `${locale}:${key}`).toBeTruthy();
        if (locale !== "en") expect(messages[key]).not.toBe(locales.en[key]);
      }
      expect(messages.show_password).not.toBe(
        messages.show_confirmation_password,
      );
    },
  );

  it("uses the translated tip prefix in onboarding announcements", () => {
    const locales = loadLocales();
    for (const locale of manifest.supportedLocales as string[]) {
      const messages = locales[locale];
      expect(messages.tip, locale).toBeTruthy();
      expect(
        messages.tip_choose_a_stronger_model_for_better_results_smaller_or_we.startsWith(
          messages.tip,
        ),
        locale,
      ).toBe(true);
    }
  });

  it("localizes the dashboard navigation landmark and page list", () => {
    const locales = loadLocales();
    for (const locale of manifest.supportedLocales.filter(
      (value) => value !== "en",
    )) {
      expect(locales[locale].dashboard_navigation?.trim()).toBeTruthy();
      expect(locales[locale].dashboard_navigation).not.toBe(
        locales.en.dashboard_navigation,
      );
      // "Pages" is also the correct French translation.
      expect(locales[locale].pages?.trim()).toBeTruthy();
    }
  });

  it("localizes the monitor selector and its accessible name in every translated catalog", () => {
    const locales = loadLocales();
    for (const locale of Object.keys(locales).filter(
      (value) => value !== "en",
    )) {
      for (const key of [
        "current_monitor",
        "cursor_monitor",
        "reset_pill_position_monitor",
      ]) {
        expect(locales[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
        expect(locales[locale][key], `${locale}:${key}`).not.toBe(
          locales.en[key],
        );
      }
    }
  });

  it("translates changelog failures and retains the status placeholder", () => {
    const locales = loadLocales();
    for (const [locale, messages] of Object.entries(locales)) {
      for (const key of [
        "could_not_load_the_changelog",
        "could_not_reach_the_release_history",
        "the_release_history_had_an_unexpected_response",
        "the_release_history_returned_status_status",
      ]) {
        expect(messages[key]?.trim(), `${locale}:${key}`).toBeTruthy();
        if (locale !== "en")
          expect(messages[key], `${locale}:${key}`).not.toBe(locales.en[key]);
      }
      expect(messages.the_release_history_returned_status_status).toContain(
        "{status}",
      );
    }
    const source = readFileSync(
      new URL("../components/root/ChangelogDialog.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/id="changelog\./);
  });

  it("manifest and on-disk locale files agree", () => {
    const onDisk = readdirSync(new URL("./locales/", import.meta.url))
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.replace(/\.json$/, ""));
    expect([...onDisk].sort()).toEqual(
      [...(manifest.supportedLocales as string[])].sort(),
    );
  });

  it("formats heatmap activity counts in every locale", () => {
    const locales = loadLocales();
    const activeDaysMessage = {
      id: "count_plural_one_active_day_other_active_days",
      defaultMessage:
        "{count, plural, one {# active day} other {# active days}}",
    };
    const activitySummaryMessage = {
      id: "daily_word_activity_activedays_plural_one_active_day_other_a",
      defaultMessage:
        "Daily word activity: {activeDays, plural, one {# active day} other {# active days}} and {totalWords, number} words in the past year.",
    };

    for (const locale of manifest.supportedLocales as string[]) {
      const intl = createIntl({
        locale,
        messages: locales[locale],
        onError: (error) => {
          throw error;
        },
      });
      for (const count of [0, 1, 2]) {
        const label = intl.formatMessage(activeDaysMessage, { count });
        const summary = intl.formatMessage(activitySummaryMessage, {
          activeDays: count,
          totalWords: 42,
        });
        expect(label, `${locale}:${count}`).toBeTruthy();
        expect(label, `${locale}:${count}`).not.toContain("{count");
        expect(summary, `${locale}:${count}`).toContain(intl.formatNumber(42));
        expect(summary, `${locale}:${count}`).not.toMatch(
          /\{(?:activeDays|totalWords)/,
        );
      }
    }
  });

  it("flags messages still English in every translated locale", () => {
    const locales = loadLocales();
    const keyedEnglish = messagesFor(locales, manifest.defaultLocale);
    const translatedCodes = (manifest.supportedLocales as string[]).filter(
      (code) => code !== manifest.defaultLocale,
    );

    const untranslatedEverywhere: string[] = [];
    for (const [key, message] of Object.entries(keyedEnglish)) {
      if (UNIVERSAL_SAFE.some((re) => re.test(message))) continue;
      const allIdentical = translatedCodes.every(
        (code) => locales[code]?.[key] === message,
      );
      // A one-word label ("Notes", "Bullets") may legitimately coincide with
      // its translation, but a sentence never does.
      if (allIdentical && message.trim().split(/\s+/).length > 2) {
        untranslatedEverywhere.push(key);
      }
    }

    expect(
      untranslatedEverywhere,
      `These keys are untranslated in ALL locales (translate them or extend UNIVERSAL_SAFE):\n${untranslatedEverywhere.join("\n")}`,
    ).toEqual([]);
  });

  it("names the transcript as text in ko, not as captured audio", () => {
    // The Korean catalog carried two spellings of one concept. 녹음 내용 reads as
    // the original *audio*, which is not what these messages are about, and
    // 트랜스크립트 was a third spelling of the same thing. The catalog already
    // said 텍스트 for the text in copy_transcript, delete_transcript and
    // final_transcript_unavailable, so that is the word these now use too.
    //
    // Asserted against the English rather than as a fixed key list, so a new
    // message that mistranslates "transcript" the same way fails here rather
    // than waiting for a native reader to notice.
    const locales = loadLocales();
    const english = messagesFor(locales, manifest.defaultLocale);
    const korean = messagesFor(locales, "ko");
    const audioWording = /녹음\s*내용|트랜스크립트/u;

    const mistranslated = Object.keys(english).filter((key) => {
      const source = english[key] ?? "";
      const translation = korean[key];
      return (
        /transcript/i.test(source) &&
        typeof translation === "string" &&
        audioWording.test(translation)
      );
    });

    expect(
      mistranslated,
      "these ko messages say transcript with a word that means captured audio",
    ).toEqual([]);

    // And every transcript message is covered, so the guard above cannot pass
    // by those keys falling out of the catalog.
    for (const key of [
      "could_not_open_the_review_window_your_transcript_was_saved_t",
      "review_expired_the_transcript_is_kept_in_your_history",
      "styling_failed_because_reason_the_raw_transcript_is_saved_in",
      "styling_failed_because_reason_the_app_did_not_insert_the_tra",
      "styling_failed_because_reason_the_raw_transcript_is_availabl",
      "styling_failed_because_reason_the_transcript_could_not_be_sa",
      "the_online_styling_reply_was_unusable_and_the_transcript_cou",
      "the_online_styling_reply_was_unusable_the_original_transcrip",
      "the_provider_reply_was_unusable_the_raw_transcript_is_availa",
      "could_not_copy_the_reviewed_text_the_review_remains_open_so",
    ]) {
      expect(korean[key], `ko:${key} must exist`).toBeTypeOf("string");
      expect(korean[key], `ko:${key}`).not.toMatch(audioWording);
    }
  });

  it("translates the live-provider Connecting status in every locale", () => {
    const locales = loadLocales();
    const english = messagesFor(locales, manifest.defaultLocale);
    expect(english.connecting).toBe("Connecting");

    for (const locale of (manifest.supportedLocales as string[]).filter(
      (code) => code !== manifest.defaultLocale,
    )) {
      expect(locales[locale]?.connecting, `${locale}:connecting`).toBeTruthy();
      expect(locales[locale]?.connecting, `${locale}:connecting`).not.toBe(
        english.connecting,
      );
    }
  });

  it("keeps every hold-failure message present and translated", () => {
    const locales = loadLocales();
    const english = messagesFor(locales, manifest.defaultLocale);

    for (const key of HOLD_FAILURE_MESSAGES) {
      // Present in English at all: an absent key is the pruning defect, and it
      // is invisible to every other assertion here because they start from the
      // catalogue rather than from the call site.
      expect(english[key], `en:${key} must exist`).toBeTypeOf("string");
      for (const locale of (manifest.supportedLocales as string[]).filter(
        (code) => code !== manifest.defaultLocale,
      )) {
        const translation = locales[locale]?.[key];
        expect(translation, `${locale}:${key} must exist`).toBeTypeOf("string");
        expect(translation, `${locale}:${key}`).not.toBe(english[key]);
      }
    }
  });

  it("translates failed-transcription audio controls in every locale", () => {
    const locales = loadLocales();
    const keyedEnglish = messagesFor(locales, manifest.defaultLocale);
    const translatedCodes = (manifest.supportedLocales as string[]).filter(
      (code) => code !== manifest.defaultLocale,
    );

    for (const key of FAILURE_AUDIO_MESSAGES) {
      for (const locale of translatedCodes) {
        const translation = locales[locale]?.[key];
        expect(translation, `${locale}:${key} must exist`).toBeTypeOf("string");
        expect(translation, `${locale}:${key}`).not.toBe(keyedEnglish[key]);
      }
    }
  });

  it("translates audio-preservation controls and fast-style feedback in every locale", () => {
    const locales = loadLocales();
    const keyedEnglish = messagesFor(locales, manifest.defaultLocale);
    const translatedCodes = (manifest.supportedLocales as string[]).filter(
      (code) => code !== manifest.defaultLocale,
    );

    for (const key of REQUIRED_TRANSLATION_MESSAGES) {
      for (const locale of translatedCodes) {
        const translation = locales[locale]?.[key];
        expect(translation, `${locale}:${key} must exist`).toBeTypeOf("string");
        expect(translation, `${locale}:${key}`).not.toBe(keyedEnglish[key]);
        for (const placeholder of REQUIRED_MESSAGE_PLACEHOLDERS[key] ?? []) {
          expect(translation, `${locale}:${key}`).toContain(`{${placeholder}}`);
        }
      }
    }
  });

  it("never ships em dashes or non-range en dashes in any locale catalog", () => {
    const locales = loadLocales();
    const prohibitedDash =
      /\u2014|\u2015|(?<!\d)\u2013|\u2013(?!\d)|&[mn]dash;|&#(?:8211|8212|x2013|x2014);/i;

    const offenders: string[] = [];
    for (const locale of manifest.supportedLocales as string[]) {
      const catalog = locales[locale] ?? {};
      for (const [key, value] of Object.entries(catalog)) {
        if (typeof value === "string" && prohibitedDash.test(value)) {
          offenders.push(`${locale}:${key}=${JSON.stringify(value)}`);
        }
      }
    }

    expect(
      offenders,
      "locale catalogs must never ship em dashes or non-range en dashes",
    ).toEqual([]);
  });
});
