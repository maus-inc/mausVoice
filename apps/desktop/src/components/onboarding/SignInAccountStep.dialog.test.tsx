// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { SignInAccountStep } from "./SignInAccountStep";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../login/LoginForm", () => ({
  LoginForm: () => <div>Account form</div>,
}));
vi.mock("../login/TermsNotice", () => ({
  TermsNotice: () => null,
}));
vi.mock("./OnboardingCommon", () => ({
  BackButton: () => null,
  OnboardingFormLayout: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

ensureUiHarness();
afterEach(() => vi.useRealTimers());

it("names the email sign-up dialog and routes Close and Escape to its owner", async () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  const onOpenChange = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const Harness = () => {
    const [open, setOpen] = useState(false);
    return (
      <ThemeProvider theme={theme}>
        <IntlProvider locale="en" messages={en}>
          <SignInAccountStep
            emailDialogOpen={open}
            onEmailDialogOpenChange={(nextOpen) => {
              onOpenChange(nextOpen);
              setOpen(nextOpen);
            }}
          />
        </IntlProvider>
      </ThemeProvider>
    );
  };
  const render = () => act(() => root.render(<Harness />));
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

  try {
    render();
    const openEmail = [
      ...host.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Sign up with email")!;
    act(() => {
      openEmail.focus();
      openEmail.click();
    });
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Create your account");
    expect(dialog.querySelector('[aria-label="Close"]')).not.toBeNull();
    expect(dialog.textContent).toContain("Account form");

    act(() =>
      dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
    );
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(openEmail);

    onOpenChange.mockClear();
    act(() => {
      openEmail.focus();
      openEmail.click();
    });
    await settle();
    const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() =>
      reopened.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(openEmail);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
