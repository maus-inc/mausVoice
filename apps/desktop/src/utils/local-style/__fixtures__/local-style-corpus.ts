/**
 * A representative evaluation corpus for the local engine.
 *
 * It holds text that needs correction and text that is already correct. The
 * clean half is the precision guard: a rule that fires on it is a false
 * positive, and a false positive costs more than a missed correction.
 */

export type LocalStyleCorpusCase = {
  id: string;
  input: string;
  profileId: string;
  /** Substrings the corrected output must contain. */
  mustInclude?: string[];
  /** Substrings the corrected output must not contain. */
  mustNotInclude?: string[];
  /** Spans that must survive unchanged, checked by exact substring. */
  protectedText?: string[];
  /** Already-correct text whose output must equal the input. */
  clean?: boolean;
};

export const LOCAL_STYLE_CORPUS: readonly LocalStyleCorpusCase[] = [
  {
    id: "filler-conversational",
    input: "um so I need to send the report by friday",
    profileId: "local-standard",
    mustInclude: ["I need to send the report by Friday"],
    mustNotInclude: ["um "],
  },
  {
    id: "stutter-repeat",
    input: "I I think we we should ship the the release",
    profileId: "local-clean",
    mustInclude: ["I think we should ship the release"],
  },
  {
    id: "self-correction-plain",
    input: "move the meeting to tuesday no wait thursday",
    profileId: "local-standard",
    mustInclude: ["Move the meeting to Thursday"],
    mustNotInclude: ["Tuesday"],
  },
  {
    id: "self-correction-punctuated",
    input: "the deadline is friday, actually, thursday",
    profileId: "local-standard",
    mustInclude: ["The deadline is Thursday"],
  },
  {
    id: "spoken-number",
    input: "we need twenty three units by march",
    profileId: "local-standard",
    mustInclude: ["23"],
  },
  {
    id: "spoken-currency",
    input: "the budget is two hundred and fifty dollars",
    profileId: "local-standard",
    mustInclude: ["$250"],
  },
  {
    id: "spoken-time",
    input: "stand up is at nine thirty",
    profileId: "local-standard",
    mustInclude: ["9:30"],
  },
  {
    id: "spoken-symbol",
    input: "post it with hashtag launch and at sign design",
    profileId: "local-standard",
    mustInclude: ["#launch", "@design"],
  },
  {
    id: "spoken-emoji",
    input: "that launch was great fire emoji",
    profileId: "local-standard",
    mustInclude: ["🔥"],
    mustNotInclude: ["fire emoji"],
  },
  {
    id: "spoken-question",
    input: "is the build green question mark",
    profileId: "local-standard",
    mustInclude: ["Is the build green?"],
  },
  {
    id: "typo-and-apostrophe",
    input: "teh report doesnt look definately ready",
    profileId: "local-standard",
    mustInclude: ["The report doesn't look definitely ready"],
  },
  {
    id: "article-sound",
    input: "a hour later an user reported a API error",
    profileId: "local-standard",
    mustInclude: ["An hour", "a user", "an API"],
  },
  {
    id: "agreement",
    input: "he dont know why they was late",
    profileId: "local-standard",
    mustInclude: ["He doesn't know why they were late"],
  },
  {
    id: "word-confusion",
    input: "I could of sent it but irregardless its a lot",
    profileId: "local-standard",
    mustInclude: ["could have", "regardless", "it's a lot"],
  },
  {
    id: "punctuation-pronoun",
    input: "i sent it ,but i forgot the attachment",
    profileId: "local-standard",
    mustInclude: ["I sent it, but I forgot the attachment"],
  },
  {
    id: "formal-register",
    input: "we are gonna ship it and we're ready",
    profileId: "local-professional",
    mustInclude: ["going to ship it", "we are ready"],
  },
  {
    id: "concision",
    input: "I think we did it in order to fix the bug",
    profileId: "concise",
    mustInclude: ["We did it to fix the bug"],
  },
  {
    id: "bullets",
    input: "first idea. second idea. third idea.",
    profileId: "bullets",
    mustInclude: ["- First idea", "- Second idea", "- Third idea"],
  },
  {
    id: "notes-actions",
    input: "the sky is blue. we need to ship today.",
    profileId: "notes",
    mustInclude: ["- The sky is blue", "- [ ] We need to ship today"],
  },
  {
    id: "email-sections",
    input: "hi team. the release is ready. thanks.",
    profileId: "email",
    mustInclude: ["Hi team", "Thanks"],
  },
  {
    id: "url-protected",
    input: "the docs are at https://example.com/guide?x=1 today",
    profileId: "local-standard",
    protectedText: ["https://example.com/guide?x=1"],
  },
  {
    id: "email-protected",
    input: "send it to hello@example.com before noon",
    profileId: "local-standard",
    protectedText: ["hello@example.com"],
  },
  {
    id: "path-protected",
    input: "open src/utils/fast-style.utils.ts and check it",
    profileId: "local-standard",
    protectedText: ["src/utils/fast-style.utils.ts"],
  },
  {
    id: "code-protected",
    input: "call `get_user_id` with the session",
    profileId: "local-standard",
    protectedText: ["`get_user_id`"],
  },
  {
    id: "identifier-protected",
    input: "the orderId and user_id columns must match",
    profileId: "local-standard",
    protectedText: ["orderId", "user_id"],
  },
  {
    id: "numbers-protected",
    input: "the invoice is $1,250.00 due 2026-11-30 with 15% off",
    profileId: "local-standard",
    protectedText: ["$1,250.00", "2026-11-30", "15%"],
  },
  {
    id: "acronym-protected",
    input: "ask the API and SDK team about the SLA",
    profileId: "local-standard",
    protectedText: ["API", "SDK", "SLA"],
  },
  {
    id: "quoted-protected",
    input: 'the sign said "teh end" in big letters',
    profileId: "local-standard",
    protectedText: ['"teh end"'],
  },
  {
    id: "dictionary-protected",
    input: "we use mausvoice every day",
    profileId: "local-standard",
    protectedText: ["mausVoice"],
  },
  {
    id: "clean-prose",
    input:
      "The team reviewed the launch plan and agreed to keep the date. They will share the final copy tomorrow.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-technical",
    input:
      "The API returns a 429 when the limit is reached. Retry after 30 seconds.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-question",
    input: "Should we ship on Friday or wait for the next release?",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-contractions",
    input: "We don't have a date yet, but it's still on track.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-uncertainty",
    input: "I think the server is down.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-quantified-kind",
    input: "One kind of tool is enough.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-fragment",
    input: "Ship it today. No excuses.",
    profileId: "local-standard",
    clean: true,
  },
  {
    id: "clean-with-unit",
    input: "The package weighs 5 kg and arrives in 3 days.",
    profileId: "local-standard",
    clean: true,
  },
];
