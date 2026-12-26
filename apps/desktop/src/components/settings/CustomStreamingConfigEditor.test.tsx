// @vitest-environment jsdom
import { act, createElement, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { CustomStreamingConfigEditor } from "./CustomStreamingConfigEditor";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../../utils/custom-streaming.utils";
import enMessages from "../../i18n/locales/en.json";

ensureUiHarness();

type EditorProps = ComponentProps<typeof CustomStreamingConfigEditor>;
const renderEditor = (root: Root, props: EditorProps) =>
  act(() => {
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: enMessages },
        createElement(CustomStreamingConfigEditor, props),
      ),
    );
  });

const renderControlledEditor = (root: Root, props: EditorProps) => {
  const onChange = vi.fn(props.onChange);
  const Harness = () => {
    const [value, setValue] = useState(props.value);
    return createElement(CustomStreamingConfigEditor, {
      ...props,
      value,
      onChange: (nextValue) => {
        onChange(nextValue);
        setValue(nextValue);
      },
    });
  };
  act(() => {
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: enMessages },
        createElement(Harness),
      ),
    );
  });
  return onChange;
};

const openSection = (container: HTMLElement, title: string) => {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
  ].find((candidate) => candidate.textContent?.includes(title));
  expect(button).toBeDefined();
  act(() => button?.click());
};

const selectOption = (
  container: HTMLElement,
  label: string,
  optionLabel: string,
) => {
  const control = [
    ...container.querySelectorAll<HTMLElement>("[role=combobox]"),
  ].find((candidate) =>
    candidate.closest(".MuiFormControl-root")?.textContent?.includes(label),
  );
  expect(control).toBeDefined();
  act(() => {
    control?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    control?.click();
  });
  const option = [
    ...document.querySelectorAll<HTMLElement>("li[role=option]"),
  ].find((candidate) => candidate.textContent?.trim() === optionLabel);
  expect(option).toBeDefined();
  act(() => option?.click());
};

describe("CustomStreamingConfigEditor", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
  });

  it("marks saved non-object JSON as invalid until it is corrected", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onInvalidJsonChange = vi.fn();
    const onChange = vi.fn();

    renderEditor(root, {
      value: "[]",
      onChange,
      onInvalidJsonChange,
      required: true,
    });

    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);
    expect(
      container.querySelector('[role="group"][aria-required="true"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Streaming configuration (JSON)*");
    expect(container.textContent).toContain("must be a JSON object");

    renderEditor(root, {
      value: JSON.stringify(DEFAULT_CUSTOM_WEBSOCKET_CONFIG()),
      onChange,
      onInvalidJsonChange,
      required: true,
    });
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps structurally invalid JSON in repair mode instead of crashing the editor", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onInvalidJsonChange = vi.fn();
    const malformed = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      keywords: null,
    };

    renderEditor(root, {
      value: JSON.stringify(malformed),
      onChange: vi.fn(),
      onInvalidJsonChange,
      required: true,
    });

    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "must be a JSON object",
    );
  });

  it("keeps invalid JSON drafts blocking after another setting updates the config", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onInvalidJsonChange = vi.fn();
    const config = DEFAULT_CUSTOM_WEBSOCKET_CONFIG();
    const onChange = renderControlledEditor(root, {
      value: JSON.stringify(config),
      onChange: vi.fn(),
      onInvalidJsonChange,
    });

    openSection(container, "Session initialization");
    const payloadLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Initialization payload"));
    const payload = document.getElementById(
      payloadLabel?.htmlFor ?? "",
    ) as HTMLTextAreaElement;
    expect(payload).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(payload, "{");
      payload.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);

    openSection(container, "Model and audio");
    const modelLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Model identifier"));
    const model = document.getElementById(
      modelLabel?.htmlFor ?? "",
    ) as HTMLInputElement;
    expect(model).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(model, "updated-model");
      model.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledOnce();
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
  });

  it("keeps the JSON error visible after its accordion section is collapsed", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      keepalive: {
        mode: "json" as const,
        intervalMs: 30_000,
        payload: { ok: true },
      },
    };
    renderEditor(root, {
      value: JSON.stringify(config),
      onChange: vi.fn(),
      onInvalidJsonChange: vi.fn(),
    });

    openSection(container, "Audio transmission");
    const payloadLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Keepalive payload"));
    const payload = document.getElementById(
      payloadLabel?.htmlFor ?? "",
    ) as HTMLTextAreaElement;
    expect(payload).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(payload, "{");
      payload.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
    openSection(container, "Audio transmission");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
  });

  it("releases invalid drafts that are hidden when keepalive is disabled", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const onInvalidJsonChange = vi.fn();
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      keepalive: {
        mode: "json" as const,
        intervalMs: 30_000,
        payload: { ok: true },
      },
    };
    renderEditor(root, {
      value: JSON.stringify(config),
      onChange: vi.fn(),
      onInvalidJsonChange,
    });

    const section = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ].find((button) => button.textContent?.includes("Audio transmission"));
    expect(section).toBeDefined();
    act(() => section?.click());
    const payloadLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Keepalive payload"));
    const payload = document.getElementById(
      payloadLabel?.htmlFor ?? "",
    ) as HTMLTextAreaElement;
    expect(payload).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(payload, "{");
      payload.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);

    const mode = [
      ...container.querySelectorAll<HTMLElement>("[role=combobox]"),
    ].find((element) =>
      element
        .closest(".MuiFormControl-root")
        ?.textContent?.includes("Keepalive"),
    );
    expect(mode).toBeDefined();
    act(() => {
      mode?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      mode?.click();
    });
    const disabledOption = [
      ...document.querySelectorAll<HTMLElement>("li[role=option]"),
    ].find((option) => option.textContent?.trim() === "Disabled");
    expect(disabledOption).toBeDefined();
    act(() => disabledOption?.click());
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(false);
    expect(container.textContent).not.toContain(
      "Enter valid JSON before saving",
    );
  });

  it("stores the default name when selecting a token target", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://auth.example.test/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 10_000,
      },
    };
    const onChange = renderControlledEditor(root, {
      value: JSON.stringify(config),
      onChange: vi.fn(),
    });

    openSection(container, "Authentication");
    selectOption(container, "WebSocket token target", "Named header");
    expect(
      JSON.parse(onChange.mock.calls.at(-1)?.[0] ?? "{}").auth.headerName,
    ).toBe("X-Session-Token");

    selectOption(container, "WebSocket token target", "Query parameter");
    expect(
      JSON.parse(onChange.mock.calls.at(-1)?.[0] ?? "{}").auth.parameterName,
    ).toBe("token");
  });

  it("clears an invalid token-payload draft when switching authentication off", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://auth.example.test/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 10_000,
      },
    };
    const onInvalidJsonChange = vi.fn();
    renderControlledEditor(root, {
      value: JSON.stringify(config),
      onChange: vi.fn(),
      onInvalidJsonChange,
    });

    openSection(container, "Authentication");
    const payloadLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) =>
      label.textContent?.includes("Token request JSON payload"),
    );
    const payload = document.getElementById(
      payloadLabel?.htmlFor ?? "",
    ) as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(payload, "{");
      payload.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(true);

    selectOption(container, "Authentication method", "No authentication");

    expect(onInvalidJsonChange).toHaveBeenLastCalledWith(false);
    expect(container.textContent).not.toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
  });

  it("keeps section headers keyboard-focusable and disables editor controls", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderEditor(root, {
      value: JSON.stringify(DEFAULT_CUSTOM_WEBSOCKET_CONFIG()),
      onChange: vi.fn(),
      disabled: true,
    });

    const summary = container.querySelector<HTMLButtonElement>(
      "button[aria-expanded]",
    );
    expect(summary).not.toBeNull();
    expect(summary?.tabIndex).toBe(0);
    expect(summary?.getAttribute("aria-expanded")).toBe("true");
    act(() => summary?.focus());
    expect(document.activeElement).toBe(summary);

    const accordion = summary?.closest<HTMLElement>(".MuiAccordion-root");
    expect(accordion).not.toBeNull();
    expect(accordion && getComputedStyle(accordion).width).toBe("100%");
    const displayNameLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Provider display name"));
    const displayName = document.getElementById(
      displayNameLabel?.htmlFor ?? "",
    ) as HTMLInputElement | null;
    expect(displayName?.disabled).toBe(true);
  });

  it("presents the custom protocol as grouped settings instead of one raw config editor", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderEditor(root, {
      value: JSON.stringify(DEFAULT_CUSTOM_WEBSOCKET_CONFIG()),
      onChange: vi.fn(),
    });

    const text = container.textContent ?? "";
    expect(text).toContain("Connection");
    expect(text).not.toMatch(
      /[1-7]\. (Connection|Authentication|Model and audio|Session initialization|Audio transmission|Transcript mapping|Finalization)/,
    );
    expect(
      container
        .querySelector<HTMLButtonElement>("button[aria-expanded]")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(text).toContain("Authentication");
    expect(text).toContain("Model and audio");
    expect(text).toContain("Session initialization");
    expect(text).toContain("Audio transmission");
    expect(text).toContain("Transcript mapping");
    expect(text).toContain("Finalization");
    expect(text).not.toContain("Streaming configuration JSON");
    const chevron = container.querySelector<SVGElement>(
      ".MuiAccordionSummary-expandIconWrapper svg",
    );
    expect(chevron?.getAttribute("width")).toBe("20");
    expect(chevron?.getAttribute("stroke-width")).toBe("1.9");
    expect(text).toContain("1,000 to 60,000 ms");
    expect(text).not.toContain("–");
  });
});
