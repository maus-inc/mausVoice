// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import de from "../../i18n/locales/de.json";
import en from "../../i18n/locales/en.json";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import type { UpdaterStatus } from "../../state/updater.state";
import { produceAppState, useAppStore } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { DashboardMenu } from "./DashboardMenu";

ensureUiHarness();

const renderMenu = (path: string, locale: "en" | "de" = "en") => {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <IntlProvider locale={locale} messages={locale === "de" ? de : en}>
      <MemoryRouter initialEntries={[path]}>
        <DashboardMenu />
      </MemoryRouter>
    </IntlProvider>,
  );
  return container;
};

const expectCurrentTile = (
  menu: HTMLDivElement,
  labels: {
    navigation: string;
    pages: string;
    settings: string;
    current: string;
  },
) => {
  const nav = menu.querySelector(`nav[aria-label="${labels.navigation}"]`);
  expect(nav).not.toBeNull();
  const pages = nav?.querySelector(`ul[aria-label="${labels.pages}"]`);
  const settings = nav?.querySelector(`ul[aria-label="${labels.settings}"]`);
  expect(pages?.querySelector(":scope > li")).toBeTruthy();
  expect(settings?.querySelector(":scope > li")?.textContent).toContain(
    labels.settings,
  );

  // Locate the destination first: aria-current belongs on its tile, not the
  // nav or list ancestor (whose text also contains every destination label).
  // Select the tile structurally, independent of MUI's generated classes.
  const tiles = nav?.querySelectorAll("ul > li > *");
  const currentTile = Array.from(tiles ?? []).find((tile) =>
    tile.textContent?.includes(labels.current),
  );
  expect(currentTile, `${labels.current} tile must exist`).toBeDefined();
  expect(currentTile?.getAttribute("aria-current")).toBe("page");
  expect(nav?.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
};

describe("DashboardMenu accessibility", () => {
  it.each([
    ["/dashboard", "Home"],
    ["/dashboard/dictionary", "Dictionary"],
    ["/dashboard/transcriptions", "History"],
    ["/dashboard/settings", "Settings"],
  ])("announces %s as the current page", (path, label) => {
    expectCurrentTile(renderMenu(path), {
      navigation: en.dashboard_navigation,
      pages: en.pages,
      settings: en.settings,
      current: label,
    });
  });

  it("resolves navigation labels and destinations from the German catalog", () => {
    expectCurrentTile(renderMenu("/dashboard/dictionary", "de"), {
      navigation: de.dashboard_navigation,
      pages: de.pages,
      settings: de.settings,
      current: de.dictionary,
    });
  });
});

describe("update control in the sidebar footer", () => {
  const roots: Root[] = [];

  afterEach(() => {
    act(() => roots.splice(0).forEach((root) => root.unmount()));
    useAppStore.setState(INITIAL_APP_STATE, true);
    document.body.innerHTML = "";
  });

  const seedUpdater = (status: UpdaterStatus, downloadProgress = 0.42) => {
    produceAppState((draft) => {
      draft.updater = {
        ...draft.updater,
        status,
        availableVersion: "0.1.7",
        downloadProgress,
      };
    });
  };

  const renderLive = async (): Promise<HTMLDivElement> => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <DashboardMenu />
          </MemoryRouter>
        </IntlProvider>,
      ),
    );
    return container;
  };

  const updateButton = (menu: HTMLDivElement): HTMLElement | null =>
    menu.querySelector("button[aria-label]");

  it("keeps one entry point beside the installed version through every state", async () => {
    const expected: Partial<Record<UpdaterStatus, string>> = {
      available: "Update available, version 0.1.7",
      downloading: "Downloading update, version 0.1.7, 42 percent",
      awaitingInstall: "Update ready to install, version 0.1.7",
      installing: "Installing update, version 0.1.7",
      error: "Update failed, version 0.1.7",
    };

    for (const [status, label] of Object.entries(expected)) {
      seedUpdater(status as UpdaterStatus);
      act(() => roots.splice(0).forEach((root) => root.unmount()));
      const menu = await renderLive();
      const control = updateButton(menu);
      expect(control, `${status} must keep the update control`).not.toBeNull();
      expect(control?.getAttribute("aria-label")).toBe(label);
    }
  });

  it("leaves the footer alone when no update needs attention", async () => {
    seedUpdater("idle");
    expect(updateButton(await renderLive())).toBeNull();
  });

  it("keeps the failure entry point only while an offer is still installable", async () => {
    seedUpdater("error");
    produceAppState((draft) => {
      draft.updater.availableVersion = null;
    });
    expect(updateButton(await renderLive())).toBeNull();
  });
});
