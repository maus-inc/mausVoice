/**
 * Reading a style back out of the cascade.
 *
 * `sx` and `styleOverrides` reach the page through emotion, so an element styled
 * that way has an empty `style` attribute and `getComputedStyle` is no help in
 * jsdom. The value is in a `<style>` sheet, keyed by one of the element's
 * generated classes, which is what these read.
 *
 * This exists because a test that asserted the *builder's* return value could not
 * tell "applied verbatim" from "applied verbatim and then overridden" — the
 * menu-radius and the 196px findings both turned on that difference. Asserting
 * what renders is the only version of these tests that catches a regression.
 */

const rulesFor = (el: HTMLElement): CSSStyleRule[] => {
  const classes = [...el.classList];
  const matched: CSSStyleRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // A cross-origin sheet throws on access; nothing here is one, but a
      // throw would abort the whole scan for an unrelated reason.
      continue;
    }
    for (const rule of Array.from(rules)) {
      const selector = (rule as CSSStyleRule).selectorText ?? "";
      if (classes.some((cls) => selector.includes(`.${cls}`))) {
        matched.push(rule as CSSStyleRule);
      }
    }
  }
  return matched;
};

/** The `border-radius` a sheet declares for the element, if any. */
export const emittedBorderRadius = (el: HTMLElement): string | undefined => {
  for (const rule of rulesFor(el)) {
    const radius = rule.style?.borderRadius;
    if (radius) return radius;
  }
  return undefined;
};
