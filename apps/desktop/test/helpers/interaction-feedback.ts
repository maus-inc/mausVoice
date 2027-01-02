const matchesPseudo = (
  element: HTMLElement,
  rule: CSSStyleRule,
  pseudo: string,
): boolean => {
  for (const selector of rule.selectorText.split(",")) {
    if (!selector.endsWith(pseudo)) continue;
    if (element.matches(selector.slice(0, -pseudo.length))) return true;
  }
  return false;
};

export const interactionFeedback = (element: HTMLElement, pseudo: string) => {
  for (const sheet of Array.from(document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (!(rule instanceof CSSStyleRule)) continue;
      if (matchesPseudo(element, rule, pseudo)) return rule.style;
    }
  }
  return null;
};
