// @vitest-environment jsdom
import { act, useState } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generatedStyles,
  requireElement,
  scopedRule,
} from "../../../test/helpers/dom";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { mountWithTheme } from "../../../test/helpers/render";
import en from "../../i18n/locales/en.json";
import { BackupPasswordField } from "./BackupPasswordField";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

ensureUiHarness();

const Harness = ({ disabled }: { disabled?: boolean }) => {
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(false);
  return (
    <BackupPasswordField
      value={value}
      onChange={setValue}
      visible={visible}
      onVisibleChange={setVisible}
      autoComplete="new-password"
      disabled={disabled}
    />
  );
};

const mounted: Array<() => void> = [];

const renderField = ({ disabled }: { disabled?: boolean } = {}) => {
  const { container, unmount } = mountWithTheme(
    <IntlProvider locale="en" messages={en}>
      <Harness disabled={disabled} />
    </IntlProvider>,
  );
  mounted.push(unmount);
  const input = requireElement(
    container.querySelector<HTMLInputElement>("input"),
    "the password input",
  );
  const toggle = requireElement(
    container.querySelector<HTMLButtonElement>("button"),
    "the visibility toggle",
  );
  return { container, input, toggle };
};

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
});

describe("BackupPasswordField", () => {
  it("masks the value and reveals it from the labelled toggle", async () => {
    const { input, toggle } = renderField();
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    await act(async () => toggle.click());
    expect(input.type).toBe("text");
    expect(toggle.getAttribute("aria-label")).toBe("Hide password");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    await act(async () => toggle.click());
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("hides the Edge reveal control on this input and nowhere else", () => {
    const { input } = renderField();
    const root = input.closest<HTMLElement>(".MuiOutlinedInput-root");
    if (!root) throw new Error("Expected the password field root");

    expect(scopedRule(root, "input::-ms-reveal")).toContain("display:none");
    expect(generatedStyles()).not.toMatch(
      /(?:^|[{}])\s*input::-ms-reveal\s*\{/m,
    );
  });

  it("keeps the input and its toggle disabled together", async () => {
    const { input, toggle } = renderField({ disabled: true });
    expect(input.disabled).toBe(true);
    expect(toggle.disabled).toBe(true);

    await act(async () => toggle.click());
    expect(input.type).toBe("password");
  });
});
