/**
 * Reading a style back out of the cascade.
 *
 * `sx` and `styleOverrides` reach the page through emotion, so an element styled
 * that way has an empty `style` attribute, which makes the value look absent.
 * All of these helpers therefore ask the cascade rather than the class list.
 *
 * This exists because a test that asserted the *builder's* return value could not
 * tell "applied verbatim" from "applied verbatim and then overridden" — the
 * menu-radius and the 196px findings both turned on that difference. Asserting
 * what renders is the only version of these tests that catches a regression.
 */

/**
 * The `border-radius` the element actually resolves to.
 *
 * The sheet is the primary source, and the reason is measured rather than
 * assumed: jsdom does not implement `border-radius` in its computed style. An
 * element with a matching `border-radius: 12px` rule comes back from
 * `getComputedStyle` as `"0"` — not `"0px"`, and not `12px` — so a computed
 * read would report every radius as zero and make the assertion vacuous.
 * `width` and `height` are implemented, which is what makes the distinction
 * easy to miss.
 *
 * So the winning declaration is read from the sheet instead. An earlier version
 * returned the *first* declaration it found, so a paper with a `12px` base rule
 * followed by a `21px` override came back as `12px` and the test passed while
 * the pixels disagreed; this keeps the last matching declaration in source
 * order, which is the one that wins among equally specific rules.
 */
export const emittedBorderRadius = (el: HTMLElement): string | undefined =>
  declaredBorderRadius(el);

/**
 * The `border-radius` a stylesheet declares in the rule that most specifically
 * matches the element, without requiring it to be attached to a rendered tree.
 *
 * Kept for the tests that inspect an emotion sheet for a selector the element
 * cannot express — a `:hover` rule, or a scheme-qualified selector. It walks the
 * matched rules in source order and keeps the last declaration, which is the one
 * that wins among rules of equal specificity.
 */
export const declaredBorderRadius = (el: HTMLElement): string | undefined => {
  const classes = [...el.classList];
  let winner: string | undefined;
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
      // The class has to appear as a compound part of the selector, not as a
      // substring of a longer class name.
      // The class has to be the whole identifier, not a prefix of a longer
      // one. `(?![\\w-])` would reject emotion's own
      // `css-15gsjfb-MuiPaper-root` for containing the class as a prefix, so
      // the boundary is anything that can end a class name.
      const matches = classes.some((cls) =>
        new RegExp(`\\.${cls}(?![A-Za-z0-9_-])`).test(selector),
      );
      const radius = (rule as CSSStyleRule).style?.borderRadius;
      if (matches && radius) winner = radius;
    }
  }
  return winner;
};
