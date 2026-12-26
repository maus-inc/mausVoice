// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import {
  createMemoryRouter,
  Link,
  RouterProvider,
  useLocation,
} from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { PromptLeave } from "./PromptLeave";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

const CurrentPage = () => {
  const location = useLocation();
  return (
    <>
      <PromptLeave when />
      <Link to="/next">Navigate away</Link>
      <output data-testid="route">{location.pathname}</output>
    </>
  );
};

it("names the unsaved-changes dialog and treats Escape as Stay", async () => {
  const router = createMemoryRouter(
    [
      { path: "/edit", element: <CurrentPage /> },
      { path: "/next", element: <p>Next page</p> },
    ],
    { initialEntries: ["/edit"] },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <RouterProvider router={router} />
        </IntlProvider>,
      ),
    );
    const opener =
      document.querySelector<HTMLAnchorElement>('a[href="/next"]')!;
    act(() => {
      opener.focus();
      opener.click();
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe(
      "Unsaved Changes",
    );
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(router.state.location.pathname).toBe("/edit");
    expect(document.querySelector('[data-testid="route"]')?.textContent).toBe(
      "/edit",
    );
    expect(document.activeElement).toBe(opener);
  } finally {
    act(() => root.unmount());
    host.remove();
    router.dispose();
  }
});
