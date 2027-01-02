// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { SignInForm } from "./SignInForm";
import { SignUpForm } from "./SignUpForm";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => setAppState(structuredClone(INITIAL_APP_STATE), true));

describe("password visibility controls", () => {
  it.each([
    ["sign in", SignInForm, false],
    ["sign up", SignUpForm, true],
  ])(
    "names and exposes the %s controls to keyboard users",
    (_, Form, confirm) => {
      setAppState(structuredClone(INITIAL_APP_STATE), true);
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      try {
        act(() =>
          root.render(
            createElement(
              IntlProvider,
              { locale: "en", messages: en },
              createElement(Form),
            ),
          ),
        );
        const inputs = [
          ...host.querySelectorAll<HTMLInputElement>('input[type="password"]'),
        ];
        expect(inputs).toHaveLength(confirm ? 2 : 1);
        const toggle = host.querySelector<HTMLButtonElement>(
          'button[aria-label="Show password"]',
        );
        expect(toggle).not.toBeNull();
        expect(toggle!.tabIndex).toBe(0);
        expect(toggle!.getAttribute("aria-pressed")).toBe("false");
        act(() => toggle!.click());
        expect(inputs[0]!.type).toBe("text");
        expect(toggle!.getAttribute("aria-pressed")).toBe("true");
        expect(toggle!.getAttribute("aria-label")).toBe("Hide password");
        if (confirm) {
          const confirmation = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Show confirmation password"]',
          );
          expect(confirmation).not.toBeNull();
          expect(confirmation!.tabIndex).toBe(0);
          expect(inputs[1]!.type).toBe("password");
          act(() => confirmation!.click());
          expect(inputs[1]!.type).toBe("text");
          expect(confirmation!.getAttribute("aria-pressed")).toBe("true");
          expect(confirmation!.getAttribute("aria-label")).toBe(
            "Hide confirmation password",
          );
        }
        act(() => toggle!.click());
        expect(inputs[0]!.type).toBe("password");
        expect(toggle!.getAttribute("aria-pressed")).toBe("false");
        expect(toggle!.getAttribute("aria-label")).toBe("Show password");
      } finally {
        act(() => root.unmount());
        host.remove();
      }
    },
  );
});
