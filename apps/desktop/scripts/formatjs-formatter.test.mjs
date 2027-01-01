import { describe, expect, it } from "vitest";
import { format } from "./formatjs-formatter.mjs";

/**
 * The settings registry binds a row to its search key, and the search key is
 * that row's message id. A row that names an id keeps it after its visible
 * wording changes, which is how the pill gesture row stayed findable when its
 * title was reworded. Whether the extractor reports a generated placeholder or
 * a declared name decides that, so it is tested here rather than assumed.
 */
describe("formatjs formatter", () => {
  it("keeps an id a message names for itself", () => {
    const result = format({
      some_pinned_key: { defaultMessage: "Some new words" },
    });
    expect(result).toEqual({ some_pinned_key: "Some new words" });
  });

  it("derives the id when the extractor generated a placeholder", () => {
    const result = format({
      auto_yV2kMq: { defaultMessage: "Reset pill position" },
    });
    expect(result).toEqual({ reset_pill_position: "Reset pill position" });
  });

  it("refuses two messages that land on one id with different text", () => {
    expect(() =>
      format({
        reset_pill_position: { defaultMessage: "First" },
        auto_aaa: { defaultMessage: "Reset pill position" },
      }),
    ).toThrow(/collision/);
  });
});
