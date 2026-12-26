import { describe, expect, it } from "vitest";
import { recoveredTranscriptSuffix } from "./recovered-transcript";

describe("recoveredTranscriptSuffix", () => {
  it("emits the whole transcript when nothing was streamed", () => {
    expect(recoveredTranscriptSuffix("", "hello world")).toEqual({
      kind: "emit",
      text: "hello world",
    });
    expect(recoveredTranscriptSuffix("   ", "hi")).toEqual({
      kind: "emit",
      text: "hi",
    });
  });

  it("emits only the unstreamed part and strips one leading separator", () => {
    expect(recoveredTranscriptSuffix("hello", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
    expect(recoveredTranscriptSuffix("hello ", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
    expect(recoveredTranscriptSuffix("hello", "hello\tworld")).toEqual({
      kind: "emit",
      text: "world",
    });
  });

  it("keeps newlines in the recovered suffix", () => {
    expect(recoveredTranscriptSuffix("hello", "hello\nworld")).toEqual({
      kind: "emit",
      text: "\nworld",
    });
  });

  it("flags a conflict when recovery does not continue the streamed text", () => {
    expect(recoveredTranscriptSuffix("hello", "goodbye")).toEqual({
      kind: "conflict",
    });
  });

  it("returns none when recovery adds nothing", () => {
    expect(recoveredTranscriptSuffix("hello", "hello")).toEqual({
      kind: "none",
    });
    expect(recoveredTranscriptSuffix("hello", "hello   ")).toEqual({
      kind: "none",
    });
  });

  it("trims trailing whitespace from the delivered text before comparing", () => {
    expect(recoveredTranscriptSuffix("hello   ", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
  });
});
