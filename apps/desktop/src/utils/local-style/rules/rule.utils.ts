/**
 * Helpers shared by the rule modules.
 */

import type {
  LocalStyleEdit,
  LocalStyleRuleCategory,
} from "../local-style.types";

type EditArgs = {
  ruleId: string;
  category: LocalStyleRuleCategory;
  start: number;
  end: number;
  replacement: string;
  priority?: number;
  confidence?: number;
};

export const makeEdit = ({
  ruleId,
  category,
  start,
  end,
  replacement,
  priority = 50,
  confidence = 0.9,
}: EditArgs): LocalStyleEdit => ({
  ruleId,
  category,
  start,
  end,
  replacement,
  priority,
  confidence,
});

export type MatchSpan = {
  start: number;
  end: number;
  groups: Array<string | undefined>;
};

export const collectMatches = (text: string, pattern: RegExp): MatchSpan[] => {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const expression = new RegExp(pattern.source, flags);
  const matches: MatchSpan[] = [];
  for (const match of text.matchAll(expression)) {
    if (match.index === undefined) continue;
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      groups: match.slice(1),
    });
  }
  return matches;
};

export type EditTemplate = {
  ruleId: string;
  category: LocalStyleRuleCategory;
  replacement: (match: MatchSpan) => string;
  priority?: number;
  confidence?: number;
};

export const editsFor = (
  text: string,
  pattern: RegExp,
  template: EditTemplate,
): LocalStyleEdit[] =>
  collectMatches(text, pattern).map((match) =>
    makeEdit({
      ruleId: template.ruleId,
      category: template.category,
      start: match.start,
      end: match.end,
      replacement: template.replacement(match),
      priority: template.priority,
      confidence: template.confidence,
    }),
  );

export const capitalizeLike = (source: string, value: string): string => {
  const first = source.charAt(0);
  if (first.length === 0 || first !== first.toUpperCase()) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
};

export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

export const fillGroups = (
  replacement: string,
  groups: Array<string | undefined>,
): string =>
  replacement.replace(
    /\$(\d)/g,
    (_whole, index: string) => groups[Number(index) - 1] ?? "",
  );
