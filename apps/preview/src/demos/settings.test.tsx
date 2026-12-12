// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AiProviderSummary } from "@desktop/utils/ai-provider-summary.utils";
import {
  AI_POST_PROCESSING_STATES,
  AI_TRANSCRIPTION_STATES,
  SettingsRowDemo,
} from "./settings";

let container: HTMLDivElement;
let root: Root;

/**
 * The accessible name of a control, assembled the way a screen reader does.
 *
 * jsdom implements no accessibility tree, so the name is resolved from the
 * attributes this chassis actually uses: `aria-labelledby` first, refs then
 * their text, then `aria-label`, then the element's own text. It is a small
 * resolver on purpose; the claim under test is that the name a person hears is
 * the title and not the mark beside it.
 */
const nameOf = (element: Element): string => {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .join(" ");
  }
  return (
    element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""
  );
};

const requireSwitch = (name: string): Element => {
  const match = Array.from(container.querySelectorAll("[role='switch']")).find(
    (element) => nameOf(element) === name,
  );
  if (!match) {
    throw new Error(
      `No switch named "${name}" among: ${Array.from(
        container.querySelectorAll("[role='switch']"),
      )
        .map((element) => JSON.stringify(nameOf(element)))
        .join(", ")}`,
    );
  }
  return match;
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/**
 * The demo mixes all four row shapes, so mounting it is the check that the real
 * chassis still renders inside the preview surface: the switch rows need the
 * label wrapper, the destructive rows need the tint, and every row must still
 * be anchored.
 */
describe("SettingsRowDemo", () => {
  it("mounts every row shape and keeps the glyph out of the name", () => {
    act(() => {
      root.render(
        <IntlProvider locale="en" defaultLocale="en" messages={{}}>
          <MemoryRouter>
            <SettingsRowDemo />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    // One anchor per row, so the demo exercises the same ids a page does.
    const anchors = [
      "preview_microphone",
      "preview_language",
      "preview_limit",
      "preview_spoken_commands",
      "preview_streaming",
      "preview_clear_data",
      "preview_delete_account",
      "preview_audio_route",
      "preview_usage",
    ];
    for (const key of anchors) {
      expect(container.querySelector(`#setting-${key}`)).not.toBeNull();
    }

    // The glyph lane is one aria-hidden slot per row, and it leads the row: the
    // lane is a sibling of the label block, so every row's words start on the
    // same column whether or not the row carries a mark.
    const lanes = anchors.map((key) =>
      container.querySelector(`#setting-${key} > [aria-hidden]`),
    );
    expect(lanes.filter(Boolean)).toHaveLength(anchors.length);

    // Switch rows keep the glyph beside their name rather than inside it. The
    // switch is found by its role and the name a person hears, not by the id
    // attribute alone: an `aria-labelledby` pointing at a missing or empty
    // element passes an id comparison and still announces nothing.
    const spoken = requireSwitch("Spoken commands");
    expect(spoken.getAttribute("aria-labelledby")).toBe(
      "setting-preview_spoken_commands-label",
    );

    // The name is real text, and the glyph beside it contributes nothing to it:
    // the description says nothing about a microphone, so a glyph that leaked
    // into the name would show up here.
    const name = nameOf(spoken);
    expect(name).toBe("Spoken commands");
    // The row's own description does not leak into the name either.
    expect(name).not.toContain("Turns phrases");
    expect(nameOf(requireSwitch("Real-time output"))).toBe("Real-time output");
  });
});

/**
 * The provider-row matrix is copied from the page, and its whole value is that
 * it shows every state at once. A state the resolver grows that this matrix
 * does not carry would be a page shape nobody has looked at, so the count is
 * pinned to the union rather than to a number that drifts.
 */
const previewKey = {
  id: "preview-openai",
  name: "Work OpenAI",
  provider: "openai" as const,
  keyFull: "sk-preview",
  keySuffix: "9f2c",
  credentialStatus: "usable" as const,
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("AI provider row states", () => {
  it("shows a row for every state the resolver can report", () => {
    // Compile-time exhaustive mapping: every `AiProviderSummary["kind"]` must
    // appear as a key in this record, or TypeScript flags a missing kind.
    const byKind: Record<AiProviderSummary["kind"], AiProviderSummary> = {
      configured: {
        kind: "configured",
        provider: "openai",
        providerName: "OpenAI",
        apiKey: previewKey,
      },
      "needs-reentry": {
        kind: "needs-reentry",
        provider: "groq",
        providerName: "Groq",
        apiKey: previewKey,
      },
      "needs-attention": {
        kind: "needs-attention",
        provider: "openai-compatible",
        providerName: "OpenAI Compatible",
        apiKey: previewKey,
      },
      "missing-key": { kind: "missing-key" },
      "not-configured": { kind: "not-configured" },
      local: { kind: "local" },
      "unknown-provider": { kind: "unknown-provider" },
      "unsupported-for-task": {
        kind: "unsupported-for-task",
        provider: "claude",
        providerName: "Claude",
        apiKey: previewKey,
      },
      loading: { kind: "loading" },
      "needs-setup": {
        // Only Ollama and OpenAI Compatible require an explicit model; Groq
        // has a default and runs without one, so it is the wrong example here.
        kind: "needs-setup",
        provider: "ollama",
        providerName: "Ollama",
        apiKey: previewKey,
      },
      off: { kind: "off" },
    };

    // Every state in the mapping must be rendered somewhere in the matrix.
    const allStates = [
      ...AI_TRANSCRIPTION_STATES,
      ...AI_POST_PROCESSING_STATES,
    ];
    const allKinds = new Set(allStates.map((s) => s.summary.kind));
    expect(allKinds.size).toBe(Object.keys(byKind).length);
    for (const state of allStates) {
      expect(byKind[state.summary.kind]).toBeDefined();
    }

    act(() => {
      root.render(
        <IntlProvider locale="en" defaultLocale="en" messages={{}}>
          <MemoryRouter>
            <SettingsRowDemo />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    // Anchors are `setting-*` ids and a row's markup carries the state's own
    // label twice, so match the anchor element rather than every descendant.
    const allIds = [
      ...AI_TRANSCRIPTION_STATES.map((s) => `preview_ai_transcription_${s.id}`),
      ...AI_POST_PROCESSING_STATES.map(
        (s) => `preview_ai_post_processing_${s.id}`,
      ),
    ];
    const rendered = allIds.map((id) =>
      container.querySelector(`[id="setting-${id}"]`),
    );
    expect(rendered.filter(Boolean)).toHaveLength(allIds.length);
  });
});
