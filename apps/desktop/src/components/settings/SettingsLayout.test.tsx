// @vitest-environment jsdom
import { createTheme } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no Tauri platform, and the surface reads it to decide which rows
// the rail's pages may show.
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { LAST_SETTINGS_PAGE_STORAGE_KEY } from "../../utils/local-storage.utils";
import { SettingsEntryRedirect, SettingsLayout } from "./SettingsLayout";

ensureUiHarness();

const cssRuleBodies = (styles: string, selector: string): string[] => {
  const marker = `${selector}{`;
  const bodies: string[] = [];
  let searchFrom = 0;

  while (true) {
    const start = styles.indexOf(marker, searchFrom);
    if (start === -1) return bodies;

    let depth = 1;
    for (let index = start + marker.length; index < styles.length; index += 1) {
      if (styles[index] === "{") depth += 1;
      if (styles[index] === "}" && --depth === 0) {
        bodies.push(styles.slice(start + marker.length, index));
        searchFrom = index + 1;
        break;
      }
    }
  }
};

/**
 * The settings surface is a shell around routed pages, so what matters here is
 * the shell's own behaviour: which page it says you are on, what a deep link
 * does, and what the search box does with the keyboard. Each page's rows are
 * covered by the registry and route tests.
 */
describe("SettingsLayout", () => {
  let container: HTMLDivElement;
  let root: Root;

  // Async because the bare-path case renders a redirect, and react-router
  // commits that navigation in an effect: awaiting the act flushes it.
  const render = async (path: string) => {
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            MemoryRouter,
            { initialEntries: [path] },
            createElement(
              Routes,
              null,
              createElement(
                Route,
                {
                  path: "/dashboard/settings",
                  element: createElement(SettingsLayout),
                },
                // The same shape the router builds: an index redirect for the
                // bare path, one page route per registry page, and a catch-all
                // that resolves unknown page names the same way.
                createElement(Route, {
                  index: true,
                  element: createElement(SettingsEntryRedirect),
                }),
                createElement(Route, {
                  path: ":page",
                  element: createElement("div", null),
                }),
              ),
            ),
          ),
        ),
      );
    });
  };

  const searchInput = () => container.querySelector<HTMLInputElement>("input");

  const nextFrame = () =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });

  // The same tree as `render`, with the router kept in a ref so a test can
  // navigate without remounting the shell, which is what the app does.
  const renderInPlace = async (path: string) => {
    const controls: { navigate: (to: string) => void } = {
      navigate: () => undefined,
    };
    const Probe = () => {
      controls.navigate = useNavigate();
      return null;
    };
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            MemoryRouter,
            { initialEntries: [path] },
            // Beside the routes rather than as one, so it renders on every
            // path and its navigator is live before the first navigation.
            createElement(Probe),
            createElement(
              Routes,
              null,
              createElement(
                Route,
                {
                  path: "/dashboard/settings",
                  element: createElement(SettingsLayout),
                },
                createElement(Route, {
                  index: true,
                  element: createElement(SettingsEntryRedirect),
                }),
                createElement(Route, {
                  path: ":page",
                  // A page with one real row, so a deep link to it has
                  // something to find where a stale one has nothing.
                  element: createElement("div", {
                    id: "setting-dictation_hotkey",
                  }),
                }),
              ),
            ),
          ),
        ),
      );
    });
    return controls;
  };

  const setQuery = (value: string) => {
    const input = searchInput();
    if (!input) {
      throw new Error("Expected the search field to be rendered");
    }
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };

  const press = (key: string, init: KeyboardEventInit = {}) => {
    const input = searchInput();
    if (!input) {
      throw new Error("Expected the search field to be rendered");
    }
    act(() => {
      input.dispatchEvent(
        new window.KeyboardEvent("keydown", { key, bubbles: true, ...init }),
      );
    });
  };

  const railCurrent = () =>
    container.querySelector('[aria-current="page"]')?.textContent ?? null;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("marks the page you are on in the rail", async () => {
    await render("/dashboard/settings/account");

    expect(railCurrent()).toBe("Account");
  });

  it("names the page you are on and describes it", async () => {
    await render("/dashboard/settings/privacy-data");

    expect(container.textContent).toContain("Privacy and data");
  });

  it("switches to a side rail only when the Settings area has room for its content", async () => {
    await render("/dashboard/settings/shortcuts");

    const frame = requireElement(
      container.querySelector(".settings-layout-frame"),
      "the named settings container",
    );
    const rail = requireElement(
      container.querySelector(".settings-layout-rail"),
      "the settings rail",
    );
    const split = requireElement(
      container.querySelector(".settings-layout-split"),
      "the settings layout",
    );
    const navigation = requireElement(
      container.querySelector(".settings-layout-navigation"),
      "the compact settings navigation",
    );
    const findClass = (element: Element) =>
      Array.from(element.classList).find((name) => name.startsWith("css-"));
    const frameClass = findClass(frame);
    const railClass = findClass(rail);
    const splitClass = findClass(split);
    const navigationClass = findClass(navigation);
    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    )
      .join("\n")
      .replace(/\s+/g, "");
    const frameRule = generatedStyles.match(
      new RegExp(`\\.${frameClass}\\{[^}]*\\}`),
    )?.[0];
    const wideQueryRules = cssRuleBodies(
      generatedStyles,
      "@containersettings-layout(min-width:680px)",
    );

    expect(frameClass).toBeDefined();
    expect(railClass).toBeDefined();
    expect(splitClass).toBeDefined();
    expect(navigationClass).toBeDefined();
    expect(frameRule).toContain("container-name:settings-layout;");
    expect(frameRule).toContain("container-type:size;");
    expect(frameRule).toContain("overflow-y:auto;");
    expect(frame.contains(split)).toBe(true);
    const readingPane = requireElement(split.lastElementChild, "reading pane");
    const readingClass = findClass(readingPane);
    expect(readingClass).toBeDefined();
    expect(generatedStyles).toMatch(
      new RegExp(`\\.${readingClass}\\{[^}]*height:100cqh;`),
    );
    expect(generatedStyles).toContain(
      `.${readingClass}[data-collapsing-header-scroller]{overscroll-behavior-y:auto;}`,
    );
    expect(
      wideQueryRules.some((rule) =>
        rule.includes(
          `.${readingClass}[data-collapsing-header-scroller]{overscroll-behavior-y:contain;}`,
        ),
      ),
    ).toBe(true);
    expect(generatedStyles).toMatch(
      new RegExp(`\\.${splitClass}\\{[^}]*height:auto;min-height:100%;`),
    );
    expect(
      wideQueryRules.some(
        (rule) =>
          rule.includes(`.${splitClass}{`) &&
          rule.includes("-webkit-flex-direction:row;") &&
          rule.includes("flex-direction:row;gap:32px;"),
      ),
    ).toBe(true);
    expect(
      wideQueryRules.some((rule) =>
        rule.includes(`.${railClass}{width:208px;`),
      ),
    ).toBe(true);
    expect(generatedStyles).toMatch(
      new RegExp(`\\.${navigationClass}\\{[^}]*flex-wrap:wrap;`),
    );
    expect(generatedStyles).not.toMatch(/overflow-x:(?:auto|scroll|overlay)/);
    const secondaryTextColor = createTheme().palette.text.secondary.replace(
      /\s+/g,
      "",
    );
    const placeholderRules = Array.from(
      generatedStyles.matchAll(/input::placeholder\{([^}]*)\}/g),
      (match) => match[1],
    );
    expect(placeholderRules).toContain(
      `color:${secondaryTextColor};opacity:1;`,
    );
    expect(generatedStyles).not.toContain("@media(min-width:900px)");
  });

  it("reopens the page the settings routes remembered", async () => {
    window.localStorage.setItem(LAST_SETTINGS_PAGE_STORAGE_KEY, "shortcuts");

    // The redirect that resolves the bare path reads the remembered page, so
    // the rail has to be showing it too.
    await render("/dashboard/settings");
    expect(railCurrent()).toBe("Shortcuts");
  });

  it("says where a deep link landed by remembering its page", async () => {
    await render("/dashboard/settings/system#setting-update_channel");

    expect(window.localStorage.getItem(LAST_SETTINGS_PAGE_STORAGE_KEY)).toBe(
      "system",
    );
  });

  it("does not steal the slash key from a dialog", async () => {
    await render("/dashboard/settings/shortcuts");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const recorder = document.createElement("div");
    recorder.tabIndex = 0;
    dialog.appendChild(recorder);
    document.body.appendChild(dialog);
    try {
      recorder.focus();
      const event = new KeyboardEvent("keydown", {
        key: "/",
        bubbles: true,
        cancelable: true,
      });
      act(() => recorder.dispatchEvent(event));
      expect(document.activeElement).toBe(recorder);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      dialog.remove();
    }
  });

  it.each([
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { isComposing: true },
    { keyCode: 229 },
  ])("leaves a modified or composing slash alone (%o)", async (init) => {
    await render("/dashboard/settings/shortcuts");
    const event = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    act(() => container.dispatchEvent(event));
    expect(document.activeElement).not.toBe(searchInput());
    expect(event.defaultPrevented).toBe(false);
  });

  it("focuses search on bare slash outside a field", async () => {
    await render("/dashboard/settings/shortcuts");
    const event = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
    });
    act(() => container.dispatchEvent(event));
    expect(document.activeElement).toBe(searchInput());
    expect(event.defaultPrevented).toBe(true);
  });

  it("keeps a page heading for search results, including an empty search", async () => {
    await render("/dashboard/settings/account");
    setQuery("microphone");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Search settings");
    setQuery("no-such-setting-xyz");
    expect(container.querySelector("h1")?.textContent).toBe("Search settings");
    setQuery("");
    expect(container.querySelector("h1")?.textContent).toBe("Account");
  });

  it("names the surface itself while a page the registry does not know resolves", async () => {
    await render("/dashboard/settings/no-such-page-xyz");

    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Settings");
  });

  it("returns focus to the search field when the empty results are cleared", async () => {
    await render("/dashboard/settings/account");
    setQuery("no-matching-setting-xyz");

    const clear = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Clear search",
    );
    act(() => requireElement(clear, "the clear-search action").click());

    expect(searchInput()?.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
  });

  it("announces search results and clears the status when search ends", async () => {
    await render("/dashboard/settings/account");
    const status = requireElement(
      container.querySelector('[role="status"]'),
      "search status",
    );
    expect(status.textContent).toBe("");
    setQuery("incognito");
    expect(status.textContent).toMatch(/\d+ settings? found\./);
    setQuery("no-matching-setting-xyz");
    expect(status.textContent).toBe("No settings found.");
    press("Escape");
    expect(status.textContent).toBe("");
  });

  it("opens the first result when Enter is pressed", async () => {
    await render("/dashboard/settings/account");

    setQuery("incognito");
    press("Enter");

    // The row lives on Privacy and data, so landing there is the proof that the
    // first hit was opened rather than the query simply being dropped.
    expect(railCurrent()).toBe("Privacy and data");
    expect(searchInput()?.value).toBe("");
  });

  // Korean, Chinese and Japanese input goes through an IME, and there Enter
  // belongs to the composition: it confirms a candidate, it does not submit.
  // Opening the first hit on that keystroke would navigate away mid-word.
  it("leaves Enter to the input method while a composition is running", async () => {
    await render("/dashboard/settings/account");

    setQuery("incognito");
    press("Enter", { isComposing: true });

    expect(railCurrent()).toBe("Account");
    expect(searchInput()?.value).toBe("incognito");
  });

  // Engines report the composition boundary as key code 229, and the key it
  // carries can still read as Enter, which is the case the composition flag
  // alone does not cover.
  it("ignores the key the browser sends at a composition boundary", async () => {
    await render("/dashboard/settings/account");

    setQuery("incognito");
    press("Enter", { keyCode: 229 });

    expect(railCurrent()).toBe("Account");
    expect(searchInput()?.value).toBe("incognito");
  });

  it("shows the page when one is chosen from the rail mid-search", async () => {
    await render("/dashboard/settings/appearance");
    setQuery("incognito");
    expect(container.textContent).toContain("Privacy and data");

    // The rail changes the route without touching the query, so the results
    // panel would otherwise keep standing in for the page that was chosen.
    const railLink = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Shortcuts",
    );
    act(() => {
      requireElement(railLink, "the Shortcuts rail link").dispatchEvent(
        new window.MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    expect(searchInput()?.value).toBe("");
    expect(railCurrent()).toBe("Shortcuts");
    // The results panel labels each group with an overline; the page header
    // does not, so its absence is what says the page is back.
    expect(container.querySelector(".MuiTypography-overline")).toBeNull();
  });

  it("lights up a hit that is already the address", async () => {
    // A row on the page already open, already in the address bar: navigating
    // there changes nothing, so the hash effect never runs and the row the
    // person just picked would stay dark.
    const row = document.createElement("div");
    row.id = "setting-hands_free_output_delay";
    const scrollIntoView = vi.fn();
    row.scrollIntoView = scrollIntoView;
    document.body.appendChild(row);

    try {
      await render(
        "/dashboard/settings/dictation#setting-hands_free_output_delay",
      );
      // The deep link itself lands on the row on mount, which is what the
      // first call is. What is under test here is what a picked hit does
      // afterwards, so the record starts empty.
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      scrollIntoView.mockClear();

      setQuery("hands-free output");
      press("Enter");

      // The scroll is deferred to the next frame, after the row is painted.
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });

      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      row.remove();
    }
  });

  it("returns to the address's row when the results close by hand", async () => {
    // Typing hides the page for the results, then Escape closes them on the
    // same address, which names a row. The hash effect does not run, so
    // without the closing effect the page would come back where the results
    // had it, and the row the address names would stay out of view.
    const row = document.createElement("div");
    row.id = "setting-hands_free_output_delay";
    const scrollIntoView = vi.fn();
    row.scrollIntoView = scrollIntoView;
    document.body.appendChild(row);

    try {
      await render(
        "/dashboard/settings/dictation#setting-hands_free_output_delay",
      );
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      scrollIntoView.mockClear();

      setQuery("hands-free output");
      press("Escape");
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      // A hit closes the results and brings its own row in, so the closing
      // effect leaves it alone.
      setQuery("hands-free output");
      press("Enter");
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(2);

      // A closing by hand on the same address brings the row back again.
      setQuery("hands-free output");
      press("Escape");
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(3);
    } finally {
      row.remove();
    }
  });

  it("lets compact navigation scroll with the page rather than obscuring it", async () => {
    await render("/dashboard/settings/appearance");
    const rail = requireElement(
      container.querySelector('nav[aria-label="Settings sections"]'),
      "the rail",
    );
    const column = requireElement(rail.parentElement, "the rail column");
    expect(column.contains(searchInput())).toBe(true);
    expect(getComputedStyle(column).position).toBe("static");
  });

  it("keeps the heading with its page, at the top of the surface", async () => {
    await render("/dashboard/settings/appearance");

    const heading = requireElement(
      container.querySelector("h1"),
      "the page heading",
    );
    const rail = requireElement(
      container.querySelector('nav[aria-label="Settings sections"]'),
      "the rail",
    );

    /** The deepest element both are inside. */
    const commonAncestor = (a: Element, b: Element): Element => {
      let node: Element | null = a;
      while (node && !node.contains(b)) {
        node = node.parentElement;
      }
      return requireElement(node, "a common ancestor");
    };

    // The rail and the heading are the two columns of the surface; the heading
    // lives in the content one.
    const surface = commonAncestor(rail, heading);
    const contentColumn = requireElement(
      Array.from(surface.children).find((child) => child.contains(heading)),
      "the content column",
    );

    // The heading and the page are wrapped in a block of their own rather than
    // standing as two separate children of the column: the heading names the
    // page below it, so the two scroll together and a page never slides under
    // a heading that has stopped naming it.
    expect(contentColumn.children).toHaveLength(1);
    const block = requireElement(
      contentColumn.firstElementChild,
      "the heading-and-page block",
    );
    expect(block.contains(heading)).toBe(true);
    expect(block.children.length).toBeGreaterThan(1);

    // And that block starts at the top of the surface. It used to take `auto`
    // margins, which centred a short page in the window: the heading then sat
    // at a different height on every page, and the shortest page floated
    // halfway down while the longest one started at the top.
    expect(parseFloat(getComputedStyle(block).marginTop)).toBe(0);
    expect(parseFloat(getComputedStyle(block).marginBottom)).toBe(0);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves Escape to an active input method (%o)",
    async (composition) => {
      await render("/dashboard/settings/appearance");
      setQuery("incognito");
      press("Escape", composition);
      expect(searchInput()?.value).toBe("incognito");
      expect(railCurrent()).toBe("Appearance");
    },
  );

  it("clears the query on Escape without leaving the page", async () => {
    await render("/dashboard/settings/appearance");

    setQuery("incognito");
    press("Escape");

    expect(searchInput()?.value).toBe("");
    expect(railCurrent()).toBe("Appearance");
  });

  it("names the page from a caption band that sticks while the column scrolls", async () => {
    await render("/dashboard/settings/appearance");

    const pane = requireElement(
      container.querySelector("[data-collapsing-header-page]"),
      "the page pane",
    );
    const scroller = requireElement(
      pane.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    const band = requireElement(scroller.firstElementChild, "the caption band");
    const heading = requireElement(
      container.querySelector("h1"),
      "the heading",
    );
    const rail = requireElement(
      container.querySelector('nav[aria-label="Settings sections"]'),
      "the rail",
    );
    const frame = requireElement(
      container.querySelector(".settings-layout-frame"),
      "the settings frame",
    );

    // The pane is the reading column: the band and the page scroll inside it,
    // and the rail is not part of it.
    expect(band.contains(heading)).toBe(true);
    expect(band.textContent).toContain("How the pill, the menu bar icon");
    expect(pane.contains(rail)).toBe(false);
    expect(getComputedStyle(band).position).toBe("sticky");
    expect(getComputedStyle(scroller).overflowY).toBe("auto");
    // The frame has to be as tall as the window pane it is given, or the pane
    // inside it would grow with its page and never scroll.
    expect(getComputedStyle(frame).height).toBe("100%");
    // The band's inset is the column's: a gutter of its own would set the
    // heading in from the cards below it.
    const bandContainer = requireElement(
      heading.closest(".MuiContainer-root"),
      "the band container",
    );
    expect(getComputedStyle(bandContainer).paddingLeft).toBe("0");
  });

  it("names search results from the band without a description, then restores the page", async () => {
    await render("/dashboard/settings/appearance");

    const band = () =>
      requireElement(
        container.querySelector("[data-collapsing-header-scroller]")
          ?.firstElementChild,
        "the caption band",
      );
    expect(band().querySelectorAll("[data-header-collapse-anim]")).toHaveLength(
      2,
    );

    setQuery("incognito");
    expect(band().querySelector("h1")?.textContent).toBe("Search settings");
    expect(band().querySelectorAll("[data-header-collapse-anim]")).toHaveLength(
      1,
    );

    setQuery("");
    expect(band().querySelector("h1")?.textContent).toBe("Appearance");
    expect(band().querySelectorAll("[data-header-collapse-anim]")).toHaveLength(
      2,
    );
  });

  it("returns the column to the top when the page changes, unless an anchor owns the scroll", async () => {
    await render("/dashboard/settings/dictation");

    const scroller = requireElement(
      container.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 300;

    const account = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Account",
    );
    act(() => {
      requireElement(account, "the Account rail link").dispatchEvent(
        new window.MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(railCurrent()).toBe("Account");
    expect(scroller.scrollTop).toBe(0);

    // A search hit navigates to the row's anchor. The shell must leave that
    // scroll to the anchor rather than snap the column to the top first.
    setQuery("incognito");
    scroller.scrollTop = 300;
    press("Enter");
    expect(railCurrent()).toBe("Privacy and data");
    expect(scroller.scrollTop).toBe(300);
  });

  it("returns the column to the top when a search replaces the page", async () => {
    await render("/dashboard/settings/dictation");
    const scroller = requireElement(
      container.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    const bandTitle = () =>
      container.querySelector("[data-collapsing-header-scroller] h1")
        ?.textContent;
    scroller.scrollTop = 300;

    // The results are another content under the band. Typed on a scrolled
    // page, the first matches must not open above the offset the page was
    // read at, out of sight.
    setQuery("incognit");
    expect(bandTitle()).toBe("Search settings");
    expect(scroller.scrollTop).toBe(0);

    // Typing on narrows the same results, which must stay where they were
    // scrolled to.
    scroller.scrollTop = 120;
    setQuery("incognito");
    expect(scroller.scrollTop).toBe(120);

    // Clearing the query is the page coming back, and it opens at its top
    // like any other change of content under the band.
    scroller.scrollTop = 200;
    setQuery("");
    expect(bandTitle()).toBe("Dictation");
    expect(scroller.scrollTop).toBe(0);
  });

  it("returns the column to the top for a link to a row the page does not have", async () => {
    // The shell stays mounted across pages, so this drives the router in
    // place: scroll Dictation, then follow a stale deep link to Shortcuts.
    const controls = await renderInPlace("/dashboard/settings/dictation");
    const scroller = requireElement(
      container.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    scroller.scrollTop = 300;
    act(() => {
      controls.navigate(
        "/dashboard/settings/shortcuts#setting-not_on_this_page",
      );
    });
    // One frame for the hash effect's lookup, one for its report to commit.
    await act(async () => {
      await nextFrame();
      await nextFrame();
    });
    expect(railCurrent()).toBe("Shortcuts");
    expect(
      container.querySelector("[data-collapsing-header-scroller] h1")
        ?.textContent,
    ).toBe("Shortcuts");
    // Nothing on the page owns the scroll, so the previous page's offset must
    // not survive into this one.
    expect(scroller.scrollTop).toBe(0);

    // A link to a row that is on the page keeps its own scroll destination.
    scroller.scrollTop = 300;
    await act(async () => {
      controls.navigate(
        "/dashboard/settings/dictation#setting-dictation_hotkey",
      );
      await nextFrame();
    });
    expect(scroller.scrollTop).toBe(300);
  });

  it("returns the column to the top for a hash that names no setting row", async () => {
    // A hash that is not a setting anchor is never looked up, so it can never
    // be found: it must not hold the previous page's scroll offset in place.
    const controls = await renderInPlace("/dashboard/settings/dictation");
    const scroller = requireElement(
      container.querySelector("[data-collapsing-header-scroller]"),
      "the pane scroller",
    );
    scroller.scrollTop = 300;
    act(() => {
      controls.navigate("/dashboard/settings/appearance#removed-section");
    });
    await act(async () => {
      await nextFrame();
      await nextFrame();
    });
    expect(railCurrent()).toBe("Appearance");
    expect(scroller.scrollTop).toBe(0);

    // The same hash on the page already on screen resets nothing it does not
    // own: the reader's position is kept, as for any other page change.
    scroller.scrollTop = 200;
    await act(async () => {
      controls.navigate("/dashboard/settings/appearance#removed-section");
      await nextFrame();
    });
    expect(scroller.scrollTop).toBe(200);
  });
});
