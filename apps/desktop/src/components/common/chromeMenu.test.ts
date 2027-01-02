import { expect, it } from "vitest";
import { chromeSelectMenuItemSx, withSelectListboxLabel } from "./chromeMenu";

it("keeps picker rows on the menu corner rung", () => {
  expect(chromeSelectMenuItemSx.borderRadius).toBe("12px");
});

it("names the Select listbox without dropping existing menu slot props", () => {
  const menuProps = {
    slotProps: {
      paper: { id: "picker-paper" },
      list: { id: "picker-options", "aria-label": "Old name" },
    },
  };
  const labelled = withSelectListboxLabel(menuProps, "Current name");
  expect(labelled.slotProps?.paper).toMatchObject({ id: "picker-paper" });
  const listProps = labelled.slotProps?.list;
  expect(typeof listProps).not.toBe("function");
  expect(listProps).toMatchObject({
    id: "picker-options",
    "aria-label": "Current name",
  });
});

it("preserves callback-based list slot props while replacing the stale label", () => {
  const labelled = withSelectListboxLabel(
    {
      slotProps: {
        list: () => ({ id: "callback-list", "aria-label": "Old name" }),
      },
    },
    "Current name",
  );
  const listSlot = labelled.slotProps?.list;
  expect(typeof listSlot).toBe("function");
  if (typeof listSlot !== "function")
    throw new Error("Expected list slot callback");
  expect(listSlot({} as never)).toMatchObject({
    id: "callback-list",
    "aria-label": "Current name",
  });
});
