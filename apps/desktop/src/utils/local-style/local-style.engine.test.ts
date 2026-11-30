import { describe, expect, it } from "vitest";
import {
  applyLocalStyle,
  localStyleProfileForTone,
  localStyleProfileFromOptions,
} from "./index";

const run = (
  text: string,
  toneId = "local-standard",
  profile = localStyleProfileForTone(toneId) ?? undefined,
) => applyLocalStyle({ text, toneId, profile }).text;

const custom = (
  overrides: Parameters<typeof localStyleProfileFromOptions>[0],
) => localStyleProfileFromOptions(overrides);

describe("local engine speech cleanup", () => {
  it("removes filler sounds and discourse markers", () => {
    expect(run("um I need to, you know, send the report")).toBe(
      "I need to, send the report.",
    );
  });

  it("keeps a filler-looking word that is content", () => {
    expect(run("I like ice cream and I know you know the answer")).toBe(
      "I like ice cream and I know you know the answer.",
    );
  });

  it("collapses stutters but not legitimate repeats", () => {
    expect(run("I I need the the report")).toBe("I need the report.");
    expect(run("He had had enough")).toBe("He had had enough.");
  });

  it("keeps the corrected value after a spoken correction", () => {
    expect(run("send it by tuesday no wait thursday")).toBe(
      "Send it by Thursday.",
    );
  });

  it("keeps a literal no wait that is not a correction", () => {
    expect(run("there is no wait at the clinic")).toBe(
      "There is no wait at the clinic.",
    );
  });

  it("writes spoken numbers, times and currency", () => {
    expect(run("meet at three thirty and bring two hundred dollars")).toContain(
      "3:30",
    );
    expect(run("meet at three thirty and bring two hundred dollars")).toContain(
      "$200",
    );
  });

  it("writes spoken symbols, emoji and terminal punctuation", () => {
    expect(run("hashtag launch and at sign team fire emoji")).toContain(
      "#launch",
    );
    expect(run("hashtag launch and at sign team fire emoji")).toContain(
      "@team",
    );
    expect(run("hashtag launch and at sign team fire emoji")).toContain("🔥");
    expect(run("is that working question mark")).toBe("Is that working?");
  });

  it("does not turn a new line of products into a line break", () => {
    expect(run("we shipped a new line of products")).toBe(
      "We shipped a new line of products.",
    );
  });
});

describe("local engine language correction", () => {
  it("fixes common spelling and apostrophes", () => {
    expect(run("teh report is definately ready dont worry")).toBe(
      "The report is definitely ready don't worry.",
    );
  });

  it("fixes articles by sound", () => {
    expect(run("a hour ago an user asked a API question")).toBe(
      "An hour ago a user asked an API question.",
    );
  });

  it("fixes agreement without rewriting ordinary sentences", () => {
    expect(run("he dont know and they was late")).toBe(
      "He doesn't know and they were late.",
    );
    expect(run("if I were you I would wait")).toBe(
      "If I were you I would wait.",
    );
  });

  it("fixes common word confusions", () => {
    expect(run("I could of sent it but irregardless its a lot")).toBe(
      "I could have sent it but regardless it's a lot.",
    );
  });

  it("applies regional spelling only when asked", () => {
    expect(run("the color of the center")).toBe("The color of the center.");
    expect(
      run(
        "the color of the center",
        "local-custom",
        custom({
          regionalSpelling: "british",
        }),
      ),
    ).toBe("The colour of the centre.");
    expect(
      run(
        "the colour of the centre",
        "local-custom",
        custom({
          regionalSpelling: "american",
        }),
      ),
    ).toBe("The color of the center.");
  });

  it("applies concision and register from the profile", () => {
    expect(
      run(
        "I think we shipped it in order to fix a bug",
        "local-custom",
        custom({
          concision: "light",
        }),
      ),
    ).toBe("I think we shipped it to fix a bug.");
    expect(
      run(
        "we are gonna ship it, we're ready",
        "local-custom",
        custom({
          register: "formal",
          contractions: "expand",
        }),
      ),
    ).toBe("We are going to ship it, we are ready.");
  });

  it("leaves a quote and a code identifier alone", () => {
    const input =
      'Call the function `get_user_id` and say "teh color" exactly.';
    expect(run(input)).toBe(
      'Call the function `get_user_id` and say "teh color" exactly.',
    );
  });
});

describe("local engine protected spans", () => {
  it("leaves URLs, emails and paths unchanged", () => {
    const input =
      "send it to hello@example.com or see https://example.com/a?b=1 and open src/utils/fast-style.utils.ts";
    const output = run(input);
    expect(output).toContain("hello@example.com");
    expect(output).toContain("https://example.com/a?b=1");
    expect(output).toContain("src/utils/fast-style.utils.ts");
  });

  it("leaves numbers, currencies and dates unchanged", () => {
    const input = "the invoice is $1,250.00 on 2026-11-30 and 15% off";
    const output = run(input);
    expect(output).toContain("$1,250.00");
    expect(output).toContain("2026-11-30");
    expect(output).toContain("15%");
  });

  it("keeps dictionary terms at their canonical casing", () => {
    const output = applyLocalStyle({
      text: "we use mausvoice and github every day",
      toneId: "local-standard",
      dictionaryTerms: ["mausVoice", "GitHub"],
    }).text;
    expect(output).toContain("mausVoice");
    expect(output).toContain("GitHub");
  });

  it("does not rewrite a typo inside a quoted span", () => {
    const output = run('the sign said "teh end"');
    expect(output).toContain('"teh end"');
  });
});

describe("local engine formats", () => {
  it("formats bullets", () => {
    const output = run(
      "first idea. second idea. third idea.",
      "local-custom",
      custom({
        format: "bullets",
      }),
    );
    expect(output.split("\n")).toHaveLength(3);
    expect(output.startsWith("- ")).toBe(true);
  });

  it("formats a numbered list", () => {
    const output = run(
      "first idea. second idea.",
      "local-custom",
      custom({
        format: "numbered",
      }),
    );
    expect(output).toBe("1. First idea\n2. Second idea");
  });

  it("formats notes with actions last", () => {
    const output = run("the sky is blue. we need to ship today.", "notes");
    expect(output).toContain("- The sky is blue");
    expect(output).toContain("- [ ] We need to ship today");
  });

  it("formats an email without inventing a greeting", () => {
    const output = run("the release is ready. please review it.", "email");
    expect(output).toContain("The release is ready.");
    expect(output).not.toMatch(/^Hi|Hello|Dear/);
  });

  it("honours an explicitly dictated greeting and sign-off", () => {
    const output = run("hi team. the release is ready. thanks.", "email");
    expect(output).toContain("Hi team");
    expect(output).toContain("Thanks");
  });
});

describe("local engine guarantees", () => {
  const samples = [
    "um so I need to send the teh report by friday no wait thursday",
    "we shipped a new line of products and the color is fine",
    "the sky is blue",
    "call get_user_id at 3:30",
  ];

  it("is deterministic", () => {
    for (const sample of samples) {
      expect(run(sample)).toBe(run(sample));
    }
  });

  it("is idempotent for the same profile", () => {
    for (const sample of samples) {
      const once = run(sample);
      expect(run(once)).toBe(once);
    }
  });

  it("never returns empty for content-bearing input", () => {
    for (const sample of samples) {
      expect(run(sample).trim().length).toBeGreaterThan(0);
    }
  });

  it("drops nothing from a long dictation", () => {
    const tail = "zztaillowzz";
    const input = `${"a sentence with some filler um in it. ".repeat(700)} ${tail}.`;
    const output = run(input, "local-standard");
    expect(input.length).toBeGreaterThan(15000);
    expect(output.toLowerCase()).toContain(tail);
  });

  it("keeps clean prose byte-identical apart from formatting", () => {
    const clean =
      "We reviewed the launch plan and agreed to keep the date. The team will share the final copy tomorrow.";
    expect(run(clean)).toBe(clean);
  });

  it("stays fast on a realistic dictation", () => {
    const input =
      "um so I think we should probably send the report to the team by friday no wait thursday and I will follow up with the client after that.";
    const durations: number[] = [];
    for (let index = 0; index < 25; index += 1) {
      const started = performance.now();
      run(input);
      durations.push(performance.now() - started);
    }
    durations.sort((left, right) => left - right);
    expect(durations[Math.floor(durations.length / 2)]).toBeLessThan(25);
  });
});

describe("local profile options", () => {
  it("keeps uncertainty in the standard profile", () => {
    expect(run("I think the server is down")).toBe(
      "I think the server is down.",
    );
  });

  it("keeps a quantified kind of phrase under strong concision", () => {
    expect(
      run(
        "one kind of tool is enough",
        "local-custom",
        custom({
          concision: "strong",
        }),
      ),
    ).toBe("One kind of tool is enough.");
  });

  it("applies concision for the concise style", () => {
    expect(run("I think we did it in order to fix the bug", "concise")).toBe(
      "We did it to fix the bug.",
    );
  });

  it("keeps a prose dictation as one block when paragraphs are kept", () => {
    const input =
      "One idea is here. Two ideas are here. Three ideas are here. Four ideas are here.";
    const kept = run(
      input,
      "local-custom",
      custom({ format: "prose", paragraphs: "keep" }),
    );
    expect(kept).not.toContain("\n\n");
  });

  it("splits a long prose dictation when paragraphs are split", () => {
    const input =
      "One idea is here. Two ideas are here. Three ideas are here. Four ideas are here.";
    const split = run(
      input,
      "local-custom",
      custom({ format: "prose", paragraphs: "split" }),
    );
    expect(split).toContain("\n\n");
  });
});
