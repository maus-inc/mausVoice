import { describe, expect, it } from "vitest";

import type { TranscriptionMode } from "../types/ai.types";
import type { TranscriptionSessionResult } from "../types/transcription-session.types";
import {
  capVoiceActivationSamples,
  clampVoiceActivationPhrase,
  DEFAULT_VOICE_ACTIVATION_START_PHRASE,
  DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
  derivePhraseFromTranscripts,
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  isVoiceActivationPhraseUsable,
  MAX_VOICE_ACTIVATION_SAMPLES,
  normalizePhrase,
  parseVoiceActivationSamples,
  replaceVoiceActivationSampleInList,
  sampleMatchesPhrase,
  serializeVoiceActivationSamples,
  shouldPlayActivationCue,
  stopBoundaryKnown,
  stopPhraseSealedNatively,
  trimVoiceActivatedResult,
  trimVoiceActivationPhrases,
  voiceTakeStartCue,
  validateVoiceActivationPhrases,
  type VoiceActivationSample,
} from "./voice-activation.utils";

const sample = (id: string, kind: "start" | "stop"): VoiceActivationSample => ({
  id,
  kind,
  durationMs: 900,
  createdAt: 1,
});

describe("normalizePhrase", () => {
  it("lowercases and collapses whitespace", () => {
    expect(normalizePhrase("  Hey   MAUS  ")).toBe("hey maus");
  });

  it("replaces punctuation with spaces but keeps apostrophes and hyphens", () => {
    expect(normalizePhrase("Hey, Maus!")).toBe("hey maus");
    expect(normalizePhrase("don't stop.")).toBe("don't stop");
    expect(normalizePhrase("start-stop")).toBe("start-stop");
  });

  it("normalizes curly apostrophes and keeps other Unicode punctuation as separators", () => {
    expect(normalizePhrase("don\u2019t stop")).toBe("don't stop");
    expect(normalizePhrase("start\u2013stop")).toBe("start stop");
  });

  it("treats decomposed accents as precomposed", () => {
    expect(normalizePhrase("cafe\u0301")).toBe("café");
    expect(normalizePhrase("café")).toBe("café");
  });
});

describe("validateVoiceActivationPhrases", () => {
  it("accepts distinct usable phrases", () => {
    expect(validateVoiceActivationPhrases("hey maus", "stop now")).toBeNull();
  });

  it("rejects empty, short, same and long phrases", () => {
    expect(validateVoiceActivationPhrases("  ", "stop")).toBe("empty-start");
    expect(validateVoiceActivationPhrases("go", "  ")).toBe("empty-stop");
    expect(validateVoiceActivationPhrases("a", "stop")).toBe("too-short");
    expect(validateVoiceActivationPhrases("---", "stop")).toBe("no-letters");
    expect(validateVoiceActivationPhrases("hey maus", "---")).toBe(
      "no-letters",
    );
    expect(validateVoiceActivationPhrases("hey maus", "Hey, Maus!")).toBe(
      "same",
    );
    expect(validateVoiceActivationPhrases("a".repeat(65), "stop")).toBe(
      "too-long",
    );
  });

  it("treats a final and medial sigma as the same letter, as native does", () => {
    // Native lowercases one character at a time, so a capital sigma at a word
    // end becomes U+03C3 and this pair collapses to one phrase there.
    expect(validateVoiceActivationPhrases("ΑΣ", "ασ")).toBe("same");
    expect(normalizePhrase("ΑΣ")).toBe(normalizePhrase("ασ"));
  });
});

describe("normalizePhrase parity with the Rust normalizer", () => {
  it("folds a dotted capital I to a plain i, as the Rust side does", () => {
    expect(normalizePhrase("\u0130stanbul")).toBe("istanbul");
    expect(normalizePhrase("HEY \u0130")).toBe("hey i");
  });
});

describe("validateVoiceActivationPhrases overlap", () => {
  it("rejects a phrase that contains the other as whole words", () => {
    expect(validateVoiceActivationPhrases("computer", "computer please")).toBe(
      "overlap",
    );
    expect(validateVoiceActivationPhrases("hey maus now", "maus now")).toBe(
      "overlap",
    );
  });
  it("treats a CJK phrase inside another as overlap, matching the Rust validator", () => {
    expect(validateVoiceActivationPhrases("你好世界", "世界")).toBe("overlap");
    expect(validateVoiceActivationPhrases("世界", "你好世界")).toBe("overlap");
  });

  it("treats a Latin phrase inside a CJK run as overlap, as timed_spans does", () => {
    expect(validateVoiceActivationPhrases("你好stop世界", "stop")).toBe(
      "overlap",
    );
    expect(validateVoiceActivationPhrases("stop", "你好stop世界")).toBe(
      "overlap",
    );
  });

  it("allows a mixed phrase that only shares a word prefix, as timed_spans does", () => {
    expect(
      validateVoiceActivationPhrases("hey 你好 stop", "hey 你好世界 stop"),
    ).toBeNull();
  });

  it("allows phrases that share letters but not a whole-word run", () => {
    expect(validateVoiceActivationPhrases("hey maus", "mausoleum")).toBeNull();
    expect(validateVoiceActivationPhrases("hey maus", "they stop")).toBeNull();
  });

  it("finds an overlapping occurrence after a rejected boundary match", () => {
    // The first `hey hey` starts inside `they`, so the boundary check rejects
    // it; the occurrence at index 5 still overlaps and must be found.
    expect(validateVoiceActivationPhrases("they hey hey", "hey hey")).toBe(
      "overlap",
    );
  });

  it("does not treat a compact CJK match inside a longer Latin word as overlap", () => {
    // Native matching keeps the Latin edge, so `你好go` is not inside
    // `你好good`, and Settings must agree or it refuses a valid pair.
    expect(
      validateVoiceActivationPhrases("你好go", "你好good morning"),
    ).toBeNull();
    expect(validateVoiceActivationPhrases("xgo你好", "go你好")).toBeNull();
    expect(validateVoiceActivationPhrases("你好go", "你好go now")).toBe(
      "overlap",
    );
    // A supplementary CJK character is one code point but two UTF-16 units,
    // so the span map must count code points.
    expect(
      validateVoiceActivationPhrases("\u{20000}go", "\u{20000}good"),
    ).toBeNull();
    expect(
      validateVoiceActivationPhrases("\u{20000}go", "\u{20000}go now"),
    ).toBe("overlap");
  });
});

describe("isVoiceActivationPhraseUsable", () => {
  it("accepts a usable phrase and rejects each invalid shape", () => {
    expect(isVoiceActivationPhraseUsable("hey maus")).toBe(true);
    expect(isVoiceActivationPhraseUsable("  ")).toBe(false);
    expect(isVoiceActivationPhraseUsable("a")).toBe(false);
    expect(isVoiceActivationPhraseUsable("---")).toBe(false);
    expect(isVoiceActivationPhraseUsable("a".repeat(65))).toBe(false);
  });
});

describe("clampVoiceActivationPhrase", () => {
  it("counts supplementary characters once and keeps the shared limit", () => {
    const supplementary = "\u{20000}".repeat(33);
    expect([...clampVoiceActivationPhrase(supplementary)]).toHaveLength(33);
    expect(clampVoiceActivationPhrase("a".repeat(70))).toHaveLength(64);
  });

  it("keeps a phrase of supplementary characters usable", () => {
    expect(isVoiceActivationPhraseUsable("\u{20000}".repeat(33))).toBe(true);
  });
});

describe("trimVoiceActivationPhrases", () => {
  it("removes the start and stop phrases and keeps the dictation", () => {
    expect(
      trimVoiceActivationPhrases(
        "Hey, Maus! open the pod bay doors, stop listening.",
        "Hey Maus",
        "stop listening",
      ),
    ).toEqual({ text: "open the pod bay doors", stopped: true });
  });

  it("trims a stop phrase that contains an apostrophe", () => {
    expect(
      trimVoiceActivationPhrases("hello world, don't stop", "", "don't stop"),
    ).toEqual({ text: "hello world", stopped: true });
  });

  it("trims a stop phrase spoken with extra whitespace", () => {
    expect(
      trimVoiceActivationPhrases(
        "hello world stop   listening",
        "",
        "stop listening",
      ),
    ).toEqual({ text: "hello world", stopped: true });
  });

  it("trims a CJK stop phrase beside a Latin letter, as the native matcher does", () => {
    expect(trimVoiceActivationPhrases("你好draft停止", "你好", "停止")).toEqual(
      {
        text: "draft",
        stopped: true,
      },
    );
  });

  it("trims a CJK start phrase that runs into a Latin word", () => {
    expect(trimVoiceActivationPhrases("开始draft", "开始", "")).toEqual({
      text: "draft",
      stopped: false,
    });
  });

  it("removes the separators beside a CJK phrase edge", () => {
    expect(
      trimVoiceActivationPhrases("开始，draft，停止", "开始", "停止"),
    ).toEqual({
      text: "draft",
      stopped: true,
    });
  });

  it("still rejects a Latin phrase inside a Latin word", () => {
    expect(trimVoiceActivationPhrases("heyday", "hey", "")).toEqual({
      text: "heyday",
      stopped: false,
    });
    expect(trimVoiceActivationPhrases("backstop", "", "stop")).toEqual({
      text: "backstop",
      stopped: false,
    });
  });

  it("leaves a transcript without the phrases untouched", () => {
    expect(
      trimVoiceActivationPhrases(
        "open the pod bay doors",
        "Hey Maus",
        "stop listening",
      ),
    ).toEqual({ text: "open the pod bay doors", stopped: false });
  });

  it("matches phrases across different punctuation and spacing", () => {
    expect(
      trimVoiceActivationPhrases("hey   MAUS  ship it", "Hey, Maus!", "never"),
    ).toEqual({ text: "ship it", stopped: false });
  });

  it("does not remove a phrase in the middle of the text", () => {
    expect(
      trimVoiceActivationPhrases(
        "please stop listening now",
        "hey",
        "stop listening",
      ),
    ).toEqual({ text: "please stop listening now", stopped: false });
  });

  it("does not strip a phrase that is only part of a word", () => {
    expect(trimVoiceActivationPhrases("heyday plans", "hey", "never")).toEqual({
      text: "heyday plans",
      stopped: false,
    });
    expect(trimVoiceActivationPhrases("the backstop", "never", "stop")).toEqual(
      { text: "the backstop", stopped: false },
    );
  });

  it("trims a phrase that contains a dotted capital İ", () => {
    expect(trimVoiceActivationPhrases("İki draft", "İki", "stop")).toEqual({
      text: "draft",
      stopped: false,
    });
    expect(trimVoiceActivationPhrases("ship it İki", "never", "İki")).toEqual({
      text: "ship it",
      stopped: true,
    });
  });

  it("does not strip a multi-word phrase from a hyphenated or apostrophized word", () => {
    expect(
      trimVoiceActivationPhrases("foo-bar please", "foo bar", "never"),
    ).toEqual({ text: "foo-bar please", stopped: false });
    expect(
      trimVoiceActivationPhrases("foo'bar please", "foo bar", "never"),
    ).toEqual({ text: "foo'bar please", stopped: false });
  });

  it("trims an English phrase glued to CJK without eating the CJK speech", () => {
    expect(
      trimVoiceActivationPhrases("Hey Maus你好 再说一遍", "Hey Maus", "never"),
    ).toEqual({ text: "你好 再说一遍", stopped: false });
  });

  it("detects a stop phrase preceded by CJK characters", () => {
    expect(
      trimVoiceActivationPhrases("打开文件你好stop", "never", "stop"),
    ).toEqual({ text: "打开文件你好", stopped: true });
  });

  it("trims a spaced CJK phrase from an unspaced transcript", () => {
    expect(
      trimVoiceActivationPhrases("这是内容停止", "never", "内容 停止"),
    ).toEqual({ text: "这是", stopped: true });
    expect(
      trimVoiceActivationPhrases("内容开始再说", "内容 开始", "never"),
    ).toEqual({ text: "再说", stopped: false });
  });

  it("trims a CJK phrase split by punctuation in the transcript", () => {
    expect(
      trimVoiceActivationPhrases("这是内容，停止", "never", "内容 停止"),
    ).toEqual({ text: "这是", stopped: true });
    expect(
      trimVoiceActivationPhrases("内容，开始再说", "内容 开始", "never"),
    ).toEqual({ text: "再说", stopped: false });
  });

  it("trims a mixed CJK and Latin phrase glued without a separator", () => {
    expect(
      trimVoiceActivationPhrases("你好stop", "never", "你好 stop"),
    ).toEqual({ text: "", stopped: true });
    expect(
      trimVoiceActivationPhrases("你好stop再说", "你好 stop", "never"),
    ).toEqual({ text: "再说", stopped: false });
  });

  it("trims a glued mixed phrase from a spaced transcript", () => {
    expect(
      trimVoiceActivationPhrases("这是内容 你好 stop", "never", "你好stop"),
    ).toEqual({ text: "这是内容", stopped: true });
    expect(
      trimVoiceActivationPhrases("你好 stop 再说", "你好stop", "never"),
    ).toEqual({ text: "再说", stopped: false });
  });

  it("matches a curly apostrophe in the transcript against an ASCII phrase", () => {
    expect(
      trimVoiceActivationPhrases("Let’s go, draft this", "Let's go", "never"),
    ).toEqual({ text: "draft this", stopped: false });
  });

  it("removes overlapping start and stop phrases from the original text", () => {
    expect(trimVoiceActivationPhrases("Hey Maus", "Hey Maus", "Maus")).toEqual({
      text: "",
      stopped: true,
    });
    expect(
      trimVoiceActivationPhrases("Hey Maus draft Maus", "Hey Maus", "Maus"),
    ).toEqual({ text: "draft", stopped: true });
  });
});

describe("sample descriptors", () => {
  it("round-trips valid samples", () => {
    const samples = [sample("a", "start"), sample("b", "stop")];
    expect(
      parseVoiceActivationSamples(serializeVoiceActivationSamples(samples)),
    ).toEqual(samples);
  });

  it("treats malformed input as empty", () => {
    expect(parseVoiceActivationSamples("not json")).toEqual([]);
    expect(parseVoiceActivationSamples('{"id":"a"}')).toEqual([]);
    expect(parseVoiceActivationSamples(null)).toEqual([]);
  });

  it("keeps the phrase a clip was recorded for", () => {
    const withPhrase = { ...sample("a", "start"), phrase: "Hey Maus" };
    expect(
      parseVoiceActivationSamples(
        serializeVoiceActivationSamples([withPhrase]),
      ),
    ).toEqual([withPhrase]);
  });

  it("drops a clip whose phrase is not a string", () => {
    const raw = JSON.stringify([{ ...sample("a", "start"), phrase: 7 }]);
    expect(parseVoiceActivationSamples(raw)).toEqual([]);
  });

  it("matches a clip recorded for the current phrase", () => {
    const clip = { ...sample("a", "start"), phrase: "Hey, Maus!" };
    expect(sampleMatchesPhrase(clip, "hey maus")).toBe(true);
  });

  it("marks a clip recorded for a different phrase stale", () => {
    const clip = { ...sample("a", "start"), phrase: "Hey Maus" };
    expect(sampleMatchesPhrase(clip, "Hello Maus")).toBe(false);
  });

  it("treats a clip saved before the phrase field as current", () => {
    expect(sampleMatchesPhrase(sample("a", "start"), "Hey Maus")).toBe(true);
  });
});

describe("default phrases", () => {
  it("uses the stored phrase when it has content", () => {
    expect(effectiveVoiceActivationStartPhrase("  Wake up  ")).toBe("Wake up");
    expect(effectiveVoiceActivationStopPhrase("Enough")).toBe("Enough");
  });

  it("falls back to the default when the stored phrase is empty", () => {
    expect(effectiveVoiceActivationStartPhrase(null)).toBe(
      DEFAULT_VOICE_ACTIVATION_START_PHRASE,
    );
    expect(effectiveVoiceActivationStartPhrase("   ")).toBe(
      DEFAULT_VOICE_ACTIVATION_START_PHRASE,
    );
    expect(effectiveVoiceActivationStopPhrase(undefined)).toBe(
      DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
    );
  });

  it("ships defaults that validate against each other", () => {
    expect(
      validateVoiceActivationPhrases(
        DEFAULT_VOICE_ACTIVATION_START_PHRASE,
        DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
      ),
    ).toBeNull();
  });
});

describe("capVoiceActivationSamples", () => {
  it("keeps every sample below the cap", () => {
    const samples = [sample("a", "start"), sample("b", "stop")];
    expect(capVoiceActivationSamples(samples)).toEqual({
      keep: samples,
      overflow: [],
    });
  });

  it("keeps the newest samples and reports the oldest as overflow", () => {
    const samples = Array.from(
      { length: MAX_VOICE_ACTIVATION_SAMPLES + 2 },
      (_, index) => sample(String(index), "start"),
    );
    const { keep, overflow } = capVoiceActivationSamples(samples);
    expect(keep).toHaveLength(MAX_VOICE_ACTIVATION_SAMPLES);
    expect(keep[0]?.id).toBe("2");
    expect(overflow.map((entry) => entry.id)).toEqual(["0", "1"]);
  });
});

describe("replaceVoiceActivationSampleInList", () => {
  it("keeps every unrelated clip when replacing at the cap", () => {
    const samples = Array.from(
      { length: MAX_VOICE_ACTIVATION_SAMPLES },
      (_, index) => sample(String(index), "start"),
    );
    const { keep, overflow } = replaceVoiceActivationSampleInList(
      samples,
      "3",
      sample("new", "start"),
    );
    expect(overflow).toHaveLength(0);
    expect(keep).toHaveLength(MAX_VOICE_ACTIVATION_SAMPLES);
    expect(keep.map((entry) => entry.id)).not.toContain("3");
    expect(keep.map((entry) => entry.id)).toContain("new");
    expect(keep.map((entry) => entry.id)).toContain("0");
    expect(keep.map((entry) => entry.id)).toContain("9");
  });

  it("does not restore a deleted clip or evict another one", () => {
    const samples = Array.from(
      { length: MAX_VOICE_ACTIVATION_SAMPLES },
      (_, index) => sample(String(index), "start"),
    );
    const { keep, overflow, replaced } = replaceVoiceActivationSampleInList(
      samples,
      "missing",
      sample("new", "start"),
    );
    expect(replaced).toBe(false);
    expect(keep).toEqual(samples);
    expect(overflow).toHaveLength(0);
  });
});

describe("sample detection fields", () => {
  it("round-trips detected and transcript", () => {
    const withDetection: VoiceActivationSample = {
      ...sample("a", "start"),
      phrase: "hey maus",
      detected: true,
      transcript: "hey mouse",
    };
    expect(
      parseVoiceActivationSamples(
        serializeVoiceActivationSamples([withDetection]),
      ),
    ).toEqual([withDetection]);
  });

  it("drops a sample whose detected flag is not a boolean", () => {
    const parsed = parseVoiceActivationSamples(
      JSON.stringify([
        {
          id: "a",
          kind: "start",
          durationMs: 900,
          createdAt: 1,
          detected: "yes",
        },
      ]),
    );
    expect(parsed).toEqual([]);
  });
});

describe("derivePhraseFromTranscripts", () => {
  it("picks the most frequent transcript", () => {
    expect(
      derivePhraseFromTranscripts(["hey mouse", "hey maus", "hey maus"]),
    ).toBe("hey maus");
  });

  it("counts transcripts that differ only in case and punctuation together", () => {
    expect(
      derivePhraseFromTranscripts(["Hey Maus", "hey, maus", "hey maus"]),
    ).toBe("Hey Maus");
  });

  it("ignores empty transcripts", () => {
    expect(derivePhraseFromTranscripts(["", "  ", "stop now"])).toBe(
      "stop now",
    );
  });

  it("keeps the first transcript on a tie", () => {
    expect(derivePhraseFromTranscripts(["hey maus", "stop now"])).toBe(
      "hey maus",
    );
  });
});

describe("trimVoiceActivatedResult", () => {
  const phrases = { startPhrase: "Hey Maus", stopPhrase: "Stop listening" };
  const result = (
    transcriptionMode: TranscriptionMode,
    rawTranscript: string,
  ): TranscriptionSessionResult => ({
    rawTranscript,
    warnings: [],
    metadata: { transcriptionMode },
  });

  it("keeps a stop phrase in a local transcript, which was sealed out of the audio", () => {
    // The user said the stop phrase as their own words in a sentence; the
    // local session already removed the command audio, so it stays.
    const local = result("local", "I'll stop listening. Stop listening");
    expect(trimVoiceActivatedResult(local, phrases, true, false, true)).toBe(
      local,
    );
  });

  it("trims a local transcript when a rebuilt sink left the stop phrase in the audio", () => {
    // The deferred stop carried KEEP_ALL, so native capture kept the whole
    // capture and the local transcript still heard the command.
    const local = result("local", "Send the report. Stop listening");
    const trimmed = trimVoiceActivatedResult(
      local,
      phrases,
      true,
      false,
      false,
    );
    expect(trimmed).not.toBe(local);
    expect(trimmed?.rawTranscript).toBe("Send the report");
  });

  it("trims a trailing stop phrase from a cloud transcript that heard it live", () => {
    const cloud = result("api", "Send the report. Stop listening");
    const trimmed = trimVoiceActivatedResult(cloud, phrases, true, false, true);
    expect(trimmed).not.toBe(cloud);
    expect(trimmed?.rawTranscript).toBe("Send the report");
  });

  it("drops processed text so a trimmed take cannot insert the stop phrase", () => {
    const cloud: TranscriptionSessionResult = {
      rawTranscript: "Send the report. Stop listening",
      processedTranscript: "Send the report. Stop listening",
      warnings: [],
      metadata: { transcriptionMode: "api" },
    };
    const trimmed = trimVoiceActivatedResult(cloud, phrases, true, false, true);
    expect(trimmed?.processedTranscript).toBeNull();
  });

  it("keeps processed text when only whitespace or NFC normalisation differs", () => {
    const spaced: TranscriptionSessionResult = {
      rawTranscript: "  Send the report.  ",
      processedTranscript: "Send the report.",
      warnings: [],
      metadata: { transcriptionMode: "api" },
    };
    expect(trimVoiceActivatedResult(spaced, phrases, false, false, true)).toBe(
      spaced,
    );

    const decomposed = "Cafe\u0301 report";
    const accented: TranscriptionSessionResult = {
      rawTranscript: decomposed,
      processedTranscript: "Café report",
      warnings: [],
      metadata: { transcriptionMode: "api" },
    };
    expect(
      trimVoiceActivatedResult(accented, phrases, false, false, true),
    ).toBe(accented);
  });

  it("leaves the transcript alone when the stop command was not accepted", () => {
    const cloud = result("api", "Send the report. Stop listening");
    expect(trimVoiceActivatedResult(cloud, phrases, false, false, true)).toBe(
      cloud,
    );
  });
});

describe("stopPhraseSealedNatively", () => {
  it("confirms sealing only when native trimmed a tail", () => {
    expect(stopPhraseSealedNatively(true, 4_800)).toBe(true);
  });

  it("keeps the text fallback when the rebuilt sink trimmed nothing", () => {
    // The worker accepted the boundary, but a generation change dropped it, so
    // the capture still holds the phrase.
    expect(stopPhraseSealedNatively(true, 0)).toBe(false);
    expect(stopPhraseSealedNatively(true, undefined)).toBe(false);
  });

  it("reports no seal when the worker accepted no boundary", () => {
    expect(stopPhraseSealedNatively(false, 4_800)).toBe(false);
  });
});

describe("stopBoundaryKnown", () => {
  it("accepts a real sample index and rejects the keep-all sentinel", () => {
    expect(stopBoundaryKnown(8_000)).toBe(true);
    expect(stopBoundaryKnown(undefined)).toBe(false);
    // `u64::MAX` arrives above the safe integer range once serialized.
    expect(stopBoundaryKnown(18_446_744_073_709_552_000)).toBe(false);
  });
});

describe("voiceTakeStartCue", () => {
  it("passes the pending cue through for a voice take", () => {
    expect(voiceTakeStartCue(true, "start")).toBe("start");
  });

  it("plays no chime for a voice start with audible feedback off", () => {
    expect(shouldPlayActivationCue("start", "start", false)).toBe(false);
  });

  it("plays the chime for a manual start after a rejected wake", () => {
    // The rejected wake left no cue, so the manual take is not suppressed even
    // with audible feedback off.
    expect(shouldPlayActivationCue("start", null, false)).toBe(true);
    expect(shouldPlayActivationCue("start", null, true)).toBe(true);
  });

  it("plays a voice chime when audible feedback is on", () => {
    expect(shouldPlayActivationCue("start", "start", true)).toBe(true);
    expect(shouldPlayActivationCue("stop", "stop", undefined)).toBe(true);
  });

  it("drops a stale cue for a manual start so its own chime is not suppressed", () => {
    // A skipped voice start leaves "start" pending. A manual start reading it
    // would skip the start chime when feedback is silent.
    expect(voiceTakeStartCue(false, "start")).toBeNull();
    expect(voiceTakeStartCue(false, null)).toBeNull();
  });
});
