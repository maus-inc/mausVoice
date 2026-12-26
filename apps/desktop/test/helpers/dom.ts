/**
 * Small DOM helpers shared by the jsdom component tests.
 */

/**
 * The element a test asked for, or a failure that names it.
 *
 * Tests that query the rendered tree hands-free (`querySelector`, the
 * `querySelectorAll` plus `find` pair) get a nullable result, and unwrapping it
 * with a non-null assertion turns a missing element into "cannot read
 * properties of null" at the line that used it, which reads like a component
 * bug rather than a query that found nothing. This throws with the name of the
 * thing the test expected, so the failure says what went wrong.
 */
export const requireElement = <T extends Element>(
  element: T | null | undefined,
  description: string,
): T => {
  if (!element) {
    throw new Error(`Expected ${description} to be rendered`);
  }
  return element;
};

export const matchingMediaRules = (
  element: Element,
  condition: string,
): CSSStyleRule[] =>
  [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter(
      (rule): rule is CSSMediaRule =>
        rule instanceof CSSMediaRule && rule.conditionText === condition,
    )
    .flatMap((rule) => [...rule.cssRules])
    .filter(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule && element.matches(rule.selectorText),
    );

/** CSS Emotion has injected into the document, as one string. */
export const generatedStyles = (): string =>
  [...document.querySelectorAll("style")]
    .map((node) => node.textContent ?? "")
    .join("\n");

/**
 * The declaration block for `selector` scoped under a class on `element`, or an
 * empty string when Emotion emitted no such rule. MUI puts an `sx` class on the
 * component root, so a match proves the rule is scoped to that component.
 */
export const scopedRule = (element: Element, selector: string): string => {
  const styles = generatedStyles();
  for (const className of element.classList) {
    const start = styles.indexOf(`.${className} ${selector}`);
    if (start === -1) continue;
    const end = styles.indexOf("}", start);
    return styles.slice(start, end === -1 ? undefined : end + 1);
  }
  return "";
};
