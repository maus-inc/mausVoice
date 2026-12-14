import { ThemeProvider } from "@mui/material";
import { theme } from "@desktop/theme";
import { premiumSurface } from "@desktop/styles/shadows";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { SnackbarPreview } from "./snackbar";

it("uses the app toast elevation in both color schemes", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        <ThemeProvider theme={theme}>
          <SnackbarPreview message="Saved" open />
        </ThemeProvider>,
      );
    });
    const toast = container.querySelector('[role="status"]');
    expect(toast).not.toBeNull();
    const className = [...(toast?.classList ?? [])].find((name) =>
      name.startsWith("css-"),
    );
    expect(className).toBeDefined();
    const css = [...document.querySelectorAll("style[data-emotion]")]
      .map((el) => el.textContent ?? "")
      .join("\n");
    const normalize = (value: string) => value.replace(/\s+/g, "");
    const light = normalize(premiumSurface.light.hover);
    const dark = normalize(premiumSurface.dark.hover);
    const rules = normalize(css);
    const baseRule = rules.match(new RegExp(`\\.${className}\\{[^}]*\\}`))?.[0];
    const darkRule = rules.match(
      new RegExp(
        `:where\\(\\[data-mui-color-scheme="dark"\\]\\)\\.${className}\\{[^}]*\\}`,
      ),
    )?.[0];
    expect(baseRule).toContain(`box-shadow:${light}`);
    expect(darkRule).toContain(`box-shadow:${dark}`);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
