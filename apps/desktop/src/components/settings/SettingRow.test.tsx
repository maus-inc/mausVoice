// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { ThemeProvider } from "@mui/material/styles";
import { theme } from "../../theme";
import { premiumSurface } from "../../styles/shadows";
import {
  columnFor,
  SettingGroup,
  SettingRow,
  SettingToggleRow,
} from "./SettingRow";
import { SettingsHighlightContext } from "./settings-highlight";
import {
  contentControlColumnSx,
  controlColumnSx,
  settingsCardContentInset,
  settingsRowLeadingSlotFloor,
  SettingRowText,
  trailingGlyphColumnSx,
} from "./setting-row-chassis";
import { SegmentedControl } from "../common/SegmentedControl";

ensureUiHarness();

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const click = (element: Element) =>
  act(() => {
    (element as HTMLElement).click();
  });

// Emotion drops the fallback colour that MUI appends to a theme variable.
const withoutFallback = (token: string) => token.replace(/,.*\)$/, ")");

describe("SettingRow", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (children: ReactNode) =>
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          children as never,
        ),
      );
    });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("uses phrasing content for text inside interactive rows", () => {
    render(
      <button>
        <SettingRowText
          title="Example"
          description="Details"
          subtitle="Group"
        />
      </button>,
    );
    const button = requireElement(container.querySelector("button"), "row");
    expect(button.querySelector("div, p")).toBeNull();
    expect(button.textContent).toBe("GroupExampleDetails");
  });

  it("allows a control row to wrap when its label needs more room", () => {
    render(
      createElement(SettingRow, {
        settingKey: "example",
        title: "Example",
        description: "A description beside a wide control.",
        control: createElement("button", null, "Control"),
      }),
    );
    const row = requireElement(
      container.querySelector("#setting-example"),
      "the control row",
    );
    expect(getComputedStyle(row).flexWrap).toBe("wrap");
    const label = requireElement(
      row.querySelector(".setting-row-label"),
      "the row text",
    );
    const control = requireElement(row.lastElementChild, "the control column");
    expect(getComputedStyle(label).flexBasis).toBe("min(200px, 100%)");
    expect(getComputedStyle(control).flexBasis).not.toBe("min(200px, 100%)");
  });

  it("lets segmented options shrink and wrap in a constrained control column", () => {
    render(
      <SettingRow
        settingKey="example"
        title="Example"
        control={
          <SegmentedControl
            value="first"
            onChange={() => undefined}
            options={[
              { value: "first", label: "Current monitor" },
              { value: "second", label: "Monitor des Mauszeigers" },
            ]}
          />
        }
      />,
    );
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(getComputedStyle(tab).flexShrink).toBe("1");
      expect(getComputedStyle(tab).overflowWrap).toBe("anywhere");
    }
  });

  it("uses the app's resting surface for regular and destructive groups", () => {
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup title="Regular">
          <SettingRow settingKey="normal" title="Normal" />
        </SettingGroup>
        <SettingGroup title="Danger" danger>
          <SettingRow settingKey="danger" title="Dangerous" />
        </SettingGroup>
      </ThemeProvider>,
    );
    for (const key of ["normal", "danger"]) {
      const card = requireElement(
        container.querySelector(`#setting-${key}`)?.parentElement,
        `${key} group card`,
      );
      expect(getComputedStyle(card).boxShadow.replace(/\s+/g, "")).toBe(
        premiumSurface.light.rest.replace(/\s+/g, ""),
      );
    }
  });

  it("draws an outline, not a plate, for a group inside a dialog", () => {
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup title="Inside a dialog" surface="flat">
          <SettingRow settingKey="flat" title="Flat" />
        </SettingGroup>
      </ThemeProvider>,
    );
    const card = requireElement(
      container.querySelector("#setting-flat")?.parentElement,
      "flat group card",
    );
    expect(getComputedStyle(card).boxShadow).toBe("");
    expect(getComputedStyle(card).borderTopStyle).toBe("solid");
  });

  it("centres the leading slot on the label block for every row kind", () => {
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup title="Rows">
          <SettingRow
            settingKey="described"
            title="Described"
            description="Why it exists"
            icon={<span data-testid="described-glyph" />}
          />
          <SettingRow
            settingKey="plain"
            title="Plain"
            icon={<span data-testid="plain-glyph" />}
          />
          <SettingRow
            settingKey="controlled"
            title="Controlled"
            description="A wide control can wrap beneath this label"
            icon={<span data-testid="controlled-glyph" />}
            control={<button type="button">Open</button>}
          />
          <SettingToggleRow
            settingKey="toggle"
            title="Toggle"
            description="Why it exists"
            icon={<span data-testid="toggle-glyph" />}
            checked
            onChange={() => undefined}
          />
          <SettingRow
            settingKey="danger"
            title="Danger"
            description="Why it exists"
            iconTone="danger"
            icon={<span data-testid="danger-glyph" />}
          />
        </SettingGroup>
      </ThemeProvider>,
    );
    const rowOf = (key: string) =>
      requireElement(container.querySelector(`#setting-${key}`), `${key} row`);
    const slotOf = (key: string) =>
      requireElement(rowOf(key).firstElementChild, `${key} leading slot`);
    for (const key of [
      "described",
      "plain",
      "controlled",
      "toggle",
      "danger",
    ]) {
      // The row centres its flex items and the slot carries no per-row
      // override, so every glyph sits on its label block's vertical axis,
      // whether the row can wrap a control beneath it or not.
      expect(getComputedStyle(rowOf(key)).alignItems).toBe("center");
      expect(getComputedStyle(slotOf(key)).alignSelf).toBe("auto");
      expect(getComputedStyle(slotOf(key)).minWidth).toBe(
        `${settingsRowLeadingSlotFloor}px`,
      );
    }
    expect(getComputedStyle(slotOf("danger")).color).toBe(
      withoutFallback(theme.vars.palette.error.main),
    );
    expect(getComputedStyle(slotOf("described")).color).toBe(
      withoutFallback(theme.vars.palette.text.secondary),
    );
  });

  it("insets and rounds a highlighted search target inside its group", () => {
    render(
      <SettingsHighlightContext.Provider value="microphone">
        <SettingGroup title="Audio">
          <SettingRow settingKey="microphone" title="Microphone" />
        </SettingGroup>
      </SettingsHighlightContext.Provider>,
    );
    const row = requireElement(
      container.querySelector("#setting-microphone"),
      "target row",
    );
    expect(getComputedStyle(row).outlineOffset).toBe("-4px");
    expect(
      Number.parseFloat(getComputedStyle(row).borderRadius),
    ).toBeGreaterThan(0);
  });

  it("anchors the row and names its label and description", () => {
    render(
      createElement(SettingRow, {
        settingKey: "hands_free_output_delay",
        title: "Hands-free output delay",
        description: "How long mausVoice waits.",
      }),
    );

    const row = container.querySelector("#setting-hands_free_output_delay");
    expect(row).not.toBeNull();
    expect(
      container.querySelector("#setting-hands_free_output_delay-label")
        ?.textContent,
    ).toBe("Hands-free output delay");
    expect(
      container.querySelector("#setting-hands_free_output_delay-description")
        ?.textContent,
    ).toBe("How long mausVoice waits.");
  });

  it("breaks an unbroken name in a description instead of painting over the control", () => {
    render(
      createElement(SettingRow, {
        settingKey: "local_style_profile",
        title: "Style to tune",
        description: `Applies to ${"x".repeat(120)} wherever you use it.`,
      }),
    );

    const description = container.querySelector(
      "#setting-local_style_profile-description",
    );
    expect(getComputedStyle(description!).overflowWrap).toBe("break-word");
  });

  it("makes a row with an action one button, and a statement row not a button", () => {
    render(
      createElement(
        "div",
        null,
        createElement(SettingRow, {
          settingKey: "plan",
          title: "Plan",
          value: "Pro",
        }),
        createElement(SettingRow, {
          settingKey: "name",
          title: "Name",
          onClick: () => undefined,
        }),
      ),
    );

    expect(container.querySelector('[id="setting-plan"]')?.tagName).not.toBe(
      "BUTTON",
    );
    expect(container.querySelector('[id="setting-name"]')?.tagName).toBe(
      "BUTTON",
    );
  });

  it("fires the action once per press", () => {
    const onClick = vi.fn();
    render(
      createElement(SettingRow, {
        settingKey: "name",
        title: "Name",
        onClick,
      }),
    );

    click(
      requireElement(
        container.querySelector('[id="setting-name"]'),
        "the name row",
      ),
    );
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire the action while the row is disabled", () => {
    const onClick = vi.fn();
    render(
      createElement(SettingRow, {
        settingKey: "name",
        title: "Name",
        onClick,
        disabled: true,
      }),
    );

    click(
      requireElement(
        container.querySelector('[id="setting-name"]'),
        "the name row",
      ),
    );
    expect(onClick).not.toHaveBeenCalled();
  });

  it("names a row's action instead of leaving it to a chevron", () => {
    render(
      createElement(SettingRow, {
        settingKey: "name",
        title: "Name",
        action: { label: "Edit" },
        onClick: () => undefined,
      }),
    );

    const row = container.querySelector('[id="setting-name"]');
    expect(row?.textContent).toContain("Edit");
    // The affordance is not a button: the row is the button, and nesting one
    // inside the other is neither valid markup nor keyboard reachable.
    expect(row?.querySelector("button button")).toBeNull();
    expect(row?.querySelector(".setting-row-action")?.tagName).toBe("SPAN");
  });

  it("hides an action pill's mark from assistive technology", () => {
    // The mark repeats the verb beside it, so the pill's text is the whole name. Left
    // announced, a lucide glyph contributes nothing and the name is read twice over.
    render(
      createElement(SettingRow, {
        settingKey: "name",
        title: "Name",
        action: {
          label: "Edit",
          icon: createElement("svg", { "data-testid": "pill-mark" }),
        },
        onClick: () => undefined,
      }),
    );

    const pill = container.querySelector(".setting-row-action");
    const mark = container.querySelector('[data-testid="pill-mark"]');
    expect(mark).not.toBeNull();
    expect(mark?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(pill?.textContent).toBe("Edit");
  });

  it("prints a destructive group's heading as a label, not a section heading", () => {
    render(
      <SettingGroup title="Danger zone" danger>
        <SettingRow settingKey="clear_local_data" title="Clear local data" />
      </SettingGroup>,
    );

    const heading = container.querySelector("h2");
    expect(heading?.textContent).toBe("Danger zone");
    expect(heading?.tagName).toBe("H2");
  });

  it("labels a toggle row's switch from the row title", () => {
    render(
      createElement(SettingToggleRow, {
        settingKey: "spoken_commands",
        title: "Spoken commands",
        description: "Turns phrases into formatting.",
        checked: false,
        onChange: () => undefined,
      }),
    );

    const input = container.querySelector<HTMLInputElement>(
      "#setting-spoken_commands input",
    );
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-labelledby")).toBe(
      "setting-spoken_commands-label",
    );
    expect(input?.getAttribute("aria-describedby")).toBe(
      "setting-spoken_commands-description",
    );
  });

  it("toggles from the switch", () => {
    const onChange = vi.fn();
    render(
      createElement(SettingToggleRow, {
        settingKey: "spoken_commands",
        title: "Spoken commands",
        checked: false,
        onChange,
      }),
    );

    click(container.querySelector("#setting-spoken_commands input") as Element);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("opens every row with the same leading column, icon or not", () => {
    render(
      <SettingGroup title="Mixed">
        <SettingRow
          settingKey="with_icon"
          title="Leaves"
          icon={<span>*</span>}
        />
        <SettingRow settingKey="without_icon" title="Stays" />
        <SettingToggleRow
          settingKey="toggles"
          title="Toggles"
          checked={false}
          onChange={() => undefined}
        />
      </SettingGroup>,
    );

    const widths = ["with_icon", "without_icon", "toggles"].map((key) => {
      const row = requireElement(
        container.querySelector(`#setting-${key}`),
        `the ${key} row`,
      );
      const slot = requireElement(
        row.firstElementChild,
        `the ${key} row's leading slot`,
      );
      expect(slot.getAttribute("aria-hidden")).toBe("true");
      // The label follows the slot in every row. A row that sized its own
      // slot, or dropped it when it had no icon, started its words on a
      // different column from the row beside it.
      expect(row.children[1]?.classList.contains("setting-row-label")).toBe(
        true,
      );
      // The slot's width is a floor, so jsdom cannot resolve a used width for it.
      // What the browser resolves is the emitted rule, and one shared rule is the
      // claim: every row's slot is the same size, so the words share a column.
      const generated = Array.from(slot.classList).find((name) =>
        name.startsWith("css-"),
      );
      const css = Array.from(document.querySelectorAll("style"))
        .map((style) => style.textContent ?? "")
        .join("");
      const rule = css.slice(css.indexOf(`.${generated}{`));
      return rule.slice(0, rule.indexOf("}"));
    });

    expect(new Set(widths).size).toBe(1);
    expect(widths[0]).toContain("min-width");
  });

  it("keeps a group heading on the card edge and its action on the row content edge", () => {
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup
          title="Audio"
          description="How the microphone behaves."
          action={<a href="/audio">All audio</a>}
        >
          <SettingRow settingKey="audio" title="Audio" />
        </SettingGroup>
      </ThemeProvider>,
    );

    const heading = requireElement(
      container.querySelector("h2"),
      "the group heading",
    );
    const headingLine = requireElement(
      heading.parentElement,
      "the heading's line",
    );
    const description = requireElement(
      container.querySelector("h2 + p") ?? headingLine.nextElementSibling,
      "the group description",
    );

    // The heading and description remain on the card's outer edge; only its
    // action uses the same inset as the row content. jsdom exposes the applied
    // margin even though it cannot lay out the link's visual edge.
    const action = requireElement(
      headingLine.querySelector("a"),
      "the group action",
    );
    const actionInset = requireElement(
      action.parentElement,
      "the action's inset wrapper",
    );
    expect(Number.parseFloat(getComputedStyle(headingLine).paddingLeft)).toBe(
      0,
    );
    expect(getComputedStyle(actionInset).marginRight).toBe(
      settingsCardContentInset(theme).replace(
        /var\((--app-spacing), [^)]+\)/,
        "var($1)",
      ),
    );
    expect(Number.parseFloat(getComputedStyle(description).paddingLeft)).toBe(
      0,
    );
  });

  it("lets a group that is one card in a row give up its spacing", () => {
    // The Overview puts two groups side by side, and a group's own bottom
    // margin falls outside that row and does nothing. Side by side the page's
    // gap is what a person sees between the cards, so `flush` is how the card
    // stops carrying space that only ever applied when it was one of a column.
    //
    // What this proves is the margin the two sections emit: one cleared, one
    // kept. It cannot prove the space a person sees, because jsdom lays nothing
    // out and there are no rectangles to subtract, so the 32px a reader sees
    // between the two cards is measured from the rendered window by
    // `scripts/verify/shot-settings.mjs`, which fails the gate when the gap and
    // the row's own `gap` disagree.
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup title="Shortcuts" flush>
          <SettingRow settingKey="hotkey_shortcuts" title="Hold to dictate" />
        </SettingGroup>
        <SettingGroup title="Your models">
          <SettingRow settingKey="ai_transcription" title="Whisper Tiny" />
        </SettingGroup>
      </ThemeProvider>,
    );

    const sections = Array.from(container.querySelectorAll("section"));
    expect(sections).toHaveLength(2);
    expect(getComputedStyle(sections[0]).marginBottom).toBe("0px");
    // A group in a column keeps the rhythm every other settings page has. The
    // theme hands jsdom a `calc(4 * var(--app-spacing))` string, and
    // `Number.parseFloat` on that is NaN for every value it could hold, so an
    // expectation built on the parsed number would compare NaN with NaN and
    // hold whatever the margin was. Comparing the length itself, with the
    // variable's fallback stripped the way the action-inset case above does,
    // is the only form here that can fail.
    expect(getComputedStyle(sections[1]).marginBottom).toBe(
      theme.spacing(4).replace(/var\((--app-spacing), [^)]+\)/, "var($1)"),
    );
    expect(getComputedStyle(sections[1]).marginBottom).not.toBe("0px");
  });

  it("draws nothing for a group with no rows to show", () => {
    render(
      <ThemeProvider theme={theme}>
        <SettingGroup title="Security">{false}</SettingGroup>
        <SettingGroup title="Danger zone">{[]}</SettingGroup>
      </ThemeProvider>,
    );

    expect(container.textContent).toBe("");
  });

  it("renders a group heading that a search result can name", () => {
    render(
      <SettingGroup title="Microphone and feedback">
        <SettingRow settingKey="microphone" title="Microphone" />
      </SettingGroup>,
    );

    expect(container.textContent).toContain("Microphone and feedback");
    expect(container.querySelector('[id="setting-microphone"]')).not.toBeNull();
  });
});

describe("SettingRow control column width", () => {
  it("sizes an action-only row to its pill instead of the fixed value column", () => {
    // A two-word verb pill in the fixed 240px column left a large blank gap,
    // which is the misalignment the Name and danger-zone rows showed.
    expect(columnFor({ action: { label: "Edit" } })).toBe(
      contentControlColumnSx,
    );
  });

  it("sizes a short value beside an action to its content", () => {
    expect(columnFor({ value: "nuel", action: { label: "Edit" } })).toBe(
      contentControlColumnSx,
    );
  });

  it("keeps the fixed value column for a value-only row so values line up", () => {
    expect(columnFor({ value: "nuel" })).toBe(controlColumnSx);
  });

  it("gives a control the content-width column", () => {
    expect(columnFor({ control: createElement("span") })).toBe(
      contentControlColumnSx,
    );
  });

  it("leaves a pointing row with only its trailing glyph column", () => {
    expect(columnFor({})).toBe(trailingGlyphColumnSx);
  });
});
