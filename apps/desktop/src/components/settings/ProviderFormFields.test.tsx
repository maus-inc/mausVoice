// @vitest-environment jsdom
import { Dialog, DialogTitle } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { ProviderFormFields } from "./ProviderFormFields";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => vi.useRealTimers());

it("names the path switch and exposes its explanation to focus and activation", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onIncludeV1PathChange = vi.fn();
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ProviderFormFields
            config={{
              displayName: "Compatible",
              fields: [],
              showIncludeV1Path: true,
              testIntegration: async () => true,
            }}
            values={{}}
            onChange={() => {}}
            disabled={false}
            onIncludeV1PathChange={onIncludeV1PathChange}
          />
        </IntlProvider>,
      ),
    );
    const input = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const label = document.getElementById(
      input.getAttribute("aria-labelledby")!,
    );
    expect(label?.textContent).toBe("Include /v1 path");
    expect(input.checked).toBe(true);
    act(() => input.click());
    expect(onIncludeV1PathChange).toHaveBeenCalledWith(false);
    const help = host.querySelector<HTMLButtonElement>(
      'button[aria-label="About the /v1 path setting"]',
    )!;
    vi.useFakeTimers();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      help.focus();
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    let tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("appends /v1 to the Base URL");
    expect(help.getAttribute("aria-describedby")).toBe(tooltip?.id);
    // A pointer leaving while keyboard focus remains must not hide the help.
    act(() => {
      help.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      help.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("appends /v1 to the Base URL");
    expect(help.getAttribute("aria-describedby")).toBe(tooltip?.id);
    act(() => help.blur());
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(help.getAttribute("aria-describedby")).toBeNull();
    act(() => {
      help.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(help.getAttribute("aria-describedby")).not.toBeNull();
    act(() => {
      help.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(help.getAttribute("aria-describedby")).toBeNull();
    act(() => help.click());
    tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("appends /v1 to the Base URL");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("dismisses path help before the containing dialog on Escape", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <Dialog open onClose={onClose}>
            <DialogTitle>Provider</DialogTitle>
            <ProviderFormFields
              config={{
                displayName: "Compatible",
                fields: [],
                showIncludeV1Path: true,
                testIntegration: async () => true,
              }}
              values={{}}
              onChange={() => {}}
              disabled={false}
            />
          </Dialog>
        </IntlProvider>,
      ),
    );
    const help = document.querySelector<HTMLButtonElement>(
      'button[aria-label="About the /v1 path setting"]',
    )!;
    act(() => {
      help.focus();
      help.click();
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() =>
      help.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(help);
    act(() =>
      help.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("does not reopen the path help after the switch leaves and returns", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const withSwitch = {
    displayName: "Compatible",
    fields: [],
    showIncludeV1Path: true,
    testIntegration: async () => true,
  };
  const render = (showIncludeV1Path: boolean) =>
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ProviderFormFields
            config={{ ...withSwitch, showIncludeV1Path }}
            values={{}}
            onChange={() => {}}
            disabled={false}
            onIncludeV1PathChange={() => {}}
          />
        </IntlProvider>,
      ),
    );
  try {
    render(true);
    const help = host.querySelector<HTMLButtonElement>(
      'button[aria-label="About the /v1 path setting"]',
    )!;
    vi.useFakeTimers();
    act(() => help.click());
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

    render(false);
    render(true);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  } finally {
    vi.useRealTimers();
    act(() => root.unmount());
    host.remove();
  }
});
