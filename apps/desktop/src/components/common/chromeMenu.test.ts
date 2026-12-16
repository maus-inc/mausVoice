import { expect, it } from "vitest";
import { chromeSelectMenuItemSx } from "./chromeMenu";

it("keeps picker rows on the menu corner rung", () => {
  expect(chromeSelectMenuItemSx.borderRadius).toBe("12px");
});
