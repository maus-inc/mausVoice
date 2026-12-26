// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import en from "../../i18n/locales/en.json";
import es from "../../i18n/locales/es.json";
import { showErrorSnackbar } from "../../actions/app.actions";
import { requireElement } from "../../../test/helpers/dom";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { HotkeySetting } from "./HotkeySetting";

vi.mock("../../actions/app.actions", () => ({ showErrorSnackbar: vi.fn() }));
vi.mock("../../utils/local-data-write-gate", async (original) => ({
  ...(await original<typeof import("../../utils/local-data-write-gate")>()),
  beginLocalDataWrite: () => null,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
ensureUiHarness();
it("names the primary and additional recorders using their setting and ordinal", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary", "extra"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    extra: { id: "extra", actionName: "dictate", keys: ["KeyB"] },
  };
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(HotkeySetting, {
            title: "Hold to dictate",
            description: "Hold a key",
            actionName: "dictate",
          }),
        ),
      ),
    );
    const recorders = Array.from(
      host.querySelectorAll('[role="textbox"][tabindex="0"]'),
    );
    expect(recorders).toHaveLength(2);
    const name = (node: Element) =>
      (node.getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(name(recorders[0])).toBe("Hold to dictate Primary shortcut");
    expect(name(recorders[1])).toBe("Hold to dictate Additional shortcut 1");
    for (const recorder of recorders) {
      expect(
        document.getElementById(recorder.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBeTruthy();
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("reflows labels and recorder controls instead of creating horizontal scroll", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary", "extra"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    extra: { id: "extra", actionName: "dictate", keys: ["KeyB"] },
  };
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(HotkeySetting, {
            title: "Hold to dictate",
            description: "Hold a key",
            actionName: "dictate",
          }),
        ),
      ),
    );

    const recorders = Array.from(
      host.querySelectorAll<HTMLElement>('[role="textbox"]'),
    );
    expect(recorders).toHaveLength(2);
    const labelledBy = recorders[0].getAttribute("aria-labelledby") ?? "";
    const title = requireElement(
      document.getElementById(labelledBy.split(" ")[0]),
      "the recorder title",
    );
    const labelStack = requireElement(
      requireElement(title.parentElement, "the title row").parentElement,
      "the label stack",
    );
    const settingRow = requireElement(
      labelStack.parentElement,
      "the setting row",
    );
    const controls = requireElement(
      requireElement(recorders[0].parentElement, "the recorder row")
        .parentElement,
      "the recorder controls",
    );

    expect(getComputedStyle(settingRow).flexWrap).toBe("wrap");
    expect(getComputedStyle(labelStack).minWidth).toBe("min(240px, 100%)");
    expect(getComputedStyle(labelStack).overflowWrap).toBe("anywhere");
    expect(controls).toBe(
      requireElement(
        requireElement(
          recorders[1].parentElement,
          "the additional recorder row",
        ).parentElement,
        "the additional recorder controls",
      ),
    );
    expect(getComputedStyle(controls).maxWidth).toBe("100%");
    for (const recorder of recorders) {
      // The revert/delete action wraps below the 200px recorder only when the
      // available row cannot hold both. Normal desktop rows stay on one line.
      const recorderRow = requireElement(
        recorder.parentElement,
        "the recorder action row",
      );
      expect(getComputedStyle(recorderRow).flexWrap).toBe("wrap");
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("translates the delete failure when a local write cannot start", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "custom", keys: ["KeyA"] },
  };
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "es", messages: es },
          createElement(HotkeySetting, {
            title: "Atajo",
            description: "",
            actionName: "custom",
          }),
        ),
      ),
    );
    // The delete control is the one named for it; the glyph inside is lucide's
    // and carries no test id, so the translated name is what identifies it.
    const button = host.querySelector('button[aria-label="Eliminar atajo"]');
    expect(button).toBeTruthy();
    act(() =>
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(showErrorSnackbar).toHaveBeenCalledWith(
      "No se pudo eliminar el atajo. Inténtalo de nuevo.",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
