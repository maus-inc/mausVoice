// Unit tests for the storyboard `locale` option. A wrong locale does not fail the
// capture: the app quietly shows its default language, so the check has to happen
// here, before the browser starts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { localeOption } from "../../.agents/skills/ui-capture/scripts/context-options.mjs";

test("no locale in the storyboard leaves the browser default alone", () => {
  assert.deepEqual(localeOption({}), {});
});

test("a valid tag is passed to the browser context unchanged", () => {
  for (const locale of ["en", "pt-BR", "zh-TW", "zh-CN", "ko"]) {
    assert.deepEqual(localeOption({ locale }), { locale });
  }
});

test("a tag in non-canonical case is canonicalised", () => {
  assert.deepEqual(localeOption({ locale: "pt-br" }), { locale: "pt-BR" });
});

test("a non-string locale is rejected", () => {
  assert.throws(() => localeOption({ locale: 7 }), TypeError);
  assert.throws(() => localeOption({ locale: null }), TypeError);
});

test("a malformed tag is rejected instead of falling back to the default", () => {
  assert.throws(() => localeOption({ locale: "" }), RangeError);
  assert.throws(() => localeOption({ locale: "not a locale" }), RangeError);
  assert.throws(() => localeOption({ locale: "en_US" }), RangeError);
});
