/** CSS Emotion has injected for the current document. */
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
