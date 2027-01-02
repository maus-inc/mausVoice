/**
 * Read a border-radius declaration from matching stylesheet rules.
 * jsdom returns "0" for computed border-radius even when a rule sets it, so
 * these tests inspect emitted CSS instead. This is not a full cascade engine:
 * it handles top-level style rules in source order, not specificity, !important,
 * nested at-rules, or inline styles. Use a real browser for those cases.
 */
export const emittedBorderRadius = (el: HTMLElement): string | undefined => {
  let result: string | undefined;
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (rule.type !== CSSRule.STYLE_RULE) continue;
      const styleRule = rule as CSSStyleRule;
      try {
        if (
          el.matches(styleRule.selectorText) &&
          styleRule.style.borderRadius
        ) {
          result = styleRule.style.borderRadius;
        }
      } catch {
        // jsdom may not support every selector emitted by the styling engine.
      }
    }
  }
  return result;
};
