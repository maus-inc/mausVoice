import { expect } from "vitest";
import { matchingMediaRules } from "./dom";

export const expectShortcutRetryTouchTarget = (element: HTMLElement) => {
  expect(getComputedStyle(element).whiteSpace).toBe("nowrap");
  const rules = matchingMediaRules(element, "(any-pointer: coarse)");
  expect(
    rules.map((rule) => rule.style.getPropertyValue("min-height")),
  ).toContain("48px");
};
