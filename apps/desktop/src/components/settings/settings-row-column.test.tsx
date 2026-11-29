// @vitest-environment jsdom
import { Box } from "@mui/material";
import { createTheme } from "@mui/material/styles";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import en from "../../i18n/locales/en.json";
import {
  AssistantJobGlyph,
  MODEL_JOB_GLYPHS,
  PostProcessingJobGlyph,
  TranscriptionJobGlyph,
} from "./model-job-glyphs";
import { SettingRow } from "./SettingRow";
import { SettingSummaryRow } from "./SettingSummaryRow";
import {
  settingsCardContentInset,
  settingsRowLeadingSlotFloor,
  settingGlyphProps,
} from "./setting-row-chassis";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

ensureUiHarness();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/**
 * The two kinds of row have to agree on where their words start.
 *
 * `SettingRow` on a settings page and `SettingSummaryRow` in the Overview lead
 * with the same 22px mark, so they have to reserve the same lane before it.
 * They did not: one measured the glyph while the other measured a wider slot,
 * and a summary's title began 2px left of every title on the page behind it.
 * jsdom cannot lay out a line, so the contract is read off the computed lane
 * width the two components emit rather than off two rectangles.
 */
describe("settings row leading column", () => {
  const render = (children: React.ReactNode) => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            MemoryRouter,
            { initialEntries: ["/dashboard/settings/home"] },
            createElement(Box, null, children),
          ),
        ),
      );
    });
  };

  it("draws the same hidden lane on a page row and a summary row", () => {
    render(
      createElement(
        "div",
        null,
        createElement(SettingRow, {
          settingKey: "mic_device",
          title: "Microphone",
          icon: createElement(
            MODEL_JOB_GLYPHS.transcription,
            settingGlyphProps,
          ),
        }),
        createElement(SettingSummaryRow, {
          linksTo: "ai_transcription",
          title: "Whisper Tiny",
          subtitle: "AI transcription",
          icon: createElement(
            MODEL_JOB_GLYPHS.transcription,
            settingGlyphProps,
          ),
        }),
      ),
    );

    // One lane per row, in the same place: the row's first child, marked
    // decoration. The summary row used to put its mark inside the label block,
    // where it was neither hidden from assistive technology nor measured from
    // the same floor, and a `div` there would have been invalid inside a button.
    const lanes = Array.from(
      container.querySelectorAll('[aria-hidden="true"]'),
    ).filter((node) => node.firstElementChild?.tagName.toLowerCase() === "svg");

    expect(lanes).toHaveLength(2);
    for (const lane of lanes) {
      expect(lane.parentElement?.firstElementChild).toBe(lane);
      expect(lane.className.toString()).not.toContain("setting-row-label");
      // The same reserved width, not merely a lane somewhere on the row. This
      // is the number that decides where each title starts, and it is the one
      // that differed when the two rows measured two different things.
      expect(getComputedStyle(lane).minWidth).toBe(
        `${settingsRowLeadingSlotFloor}px`,
      );
    }
  });

  it("keeps the floor at least as wide as the glyph it holds", () => {
    // The floor is a reservation, not the icon size: if it ever fell below the
    // glyph, every row's mark would overhang the lane and the titles would
    // start on two columns again.
    expect(settingsRowLeadingSlotFloor).toBeGreaterThanOrEqual(
      settingGlyphProps.size,
    );
  });

  it("states the card's content edge in one place", () => {
    // The heading's action is inset by this and the rows are inset by this, so
    // a change to one has to move the other. A literal here would let them
    // drift apart by a pixel and only a screenshot would catch it.
    const theme = createTheme();
    expect(settingsCardContentInset(theme)).toContain(theme.spacing(2));
  });
});

/**
 * The glyph a job carries is a decision, not a local choice: the Overview card
 * and the page that owns the same three settings draw the same marks, and a
 * second spelling of "transcription" between them is how a vocabulary splits.
 */
describe("model job glyphs", () => {
  it("names all three jobs the models surfaces report", () => {
    expect(Object.keys(MODEL_JOB_GLYPHS).sort()).toEqual([
      "assistant",
      "postProcessing",
      "transcription",
    ]);
  });

  it("hands the page the very components the record holds", () => {
    // The page renders the named exports, because a JSX element type has to be
    // a PascalCase identifier, and the card reads the record. If the two ever
    // stopped pointing at the same bindings the vocabulary would split in
    // exactly the way this file exists to prevent, silently, because both
    // spellings would still be lucide icons.
    expect(MODEL_JOB_GLYPHS.transcription).toBe(TranscriptionJobGlyph);
    expect(MODEL_JOB_GLYPHS.postProcessing).toBe(PostProcessingJobGlyph);
    expect(MODEL_JOB_GLYPHS.assistant).toBe(AssistantJobGlyph);
  });

  it("gives each job a distinct mark", () => {
    // A robot for the assistant and a second robot-like mark for post
    // processing would put two machine glyphs next to each other, and the row
    // that says "Off" would look like the one that says "Whisper Tiny".
    const marks = Object.values(MODEL_JOB_GLYPHS);
    expect(new Set(marks).size).toBe(marks.length);
  });
});
