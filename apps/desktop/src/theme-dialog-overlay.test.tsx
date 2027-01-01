// @vitest-environment jsdom
import {
  Autocomplete,
  Dialog,
  DialogContent,
  TextField,
  ThemeProvider,
} from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ensureUiHarness } from "../test/helpers/jsdom-ui-harness";
import {
  TITLE_BAR_INSET_VAR,
  titleBarInsetCss,
} from "./components/root/titleBarGeometry";
import { APP_CONTENT_ID, LAYERS } from "./styles/layers";
import { theme } from "./theme";

ensureUiHarness();

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

const renderDialog = (fullScreen = false) => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <ThemeProvider theme={theme}>
        <Dialog open fullScreen={fullScreen} onClose={() => undefined}>
          <DialogContent>Body</DialogContent>
        </Dialog>
      </ThemeProvider>,
    ),
  );
  return {
    backdrop: document.querySelector(".MuiDialog-root .MuiBackdrop-root"),
    dialogContainer: document.querySelector(".MuiDialog-container"),
  };
};

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty(TITLE_BAR_INSET_VAR);
  container = null;
  root = null;
});

describe("dialog overlay and the title bar", () => {
  it("reads the inset expression, with a zero fallback for a window without a bar", () => {
    const { backdrop } = renderDialog();
    expect(backdrop).not.toBeNull();
    // jsdom does not resolve `var()`, so this pins the expression the backdrop
    // reads. `TitleBar.test.tsx` proves the bar publishes the property, and the
    // resolved geometry is measured in the browser probe on the pull request.
    expect(getComputedStyle(backdrop as Element).top).toBe(titleBarInsetCss);
    expect(titleBarInsetCss).toBe(`var(${TITLE_BAR_INSET_VAR}, 0px)`);
  });

  it("keeps a fullScreen dialog out of the chrome band", () => {
    document.documentElement.style.setProperty(TITLE_BAR_INSET_VAR, "40px");
    const { dialogContainer } = renderDialog(true);
    expect(dialogContainer).not.toBeNull();
    expect(getComputedStyle(dialogContainer as Element).paddingTop).toBe(
      titleBarInsetCss,
    );
  });

  it("gives an autocomplete popper the transient surface rung", () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        <ThemeProvider theme={theme}>
          <Autocomplete
            open
            options={["alpha", "beta"]}
            renderInput={(params) => <TextField {...params} />}
          />
        </ThemeProvider>,
      ),
    );
    const popper = document.querySelector(".MuiAutocomplete-popper");
    expect(popper).not.toBeNull();
    expect(getComputedStyle(popper as Element).zIndex).toBe(
      String(LAYERS.popover),
    );
  });

  it("hides the page, not the title bar, from assistive technology", () => {
    const shell = document.createElement("div");
    const bar = document.createElement("div");
    bar.id = "title-bar";
    const content = document.createElement("div");
    content.id = APP_CONTENT_ID;
    const page = document.createElement("div");
    content.append(page);
    shell.append(bar, content);
    document.body.append(shell);

    renderDialog();

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(content.contains(dialog)).toBe(true);
    expect(page.getAttribute("aria-hidden")).toBe("true");
    expect(bar.getAttribute("aria-hidden")).toBeNull();
    expect(shell.getAttribute("aria-hidden")).toBeNull();

    shell.remove();
  });

  it("covers the whole window when there is no content region", () => {
    renderDialog();
    expect(document.querySelector(".MuiDialog-root")?.parentElement).toBe(
      document.body,
    );
  });

  it("leaves a centred dialog's container alone", () => {
    const { dialogContainer } = renderDialog();
    expect(dialogContainer).not.toBeNull();
    expect(
      Number.parseFloat(
        getComputedStyle(dialogContainer as Element).paddingTop,
      ),
    ).toBe(0);
  });
});
