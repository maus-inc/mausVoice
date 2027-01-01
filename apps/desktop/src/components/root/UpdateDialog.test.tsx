// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../actions/updater.actions", () => ({
  cancelUpdateDownload: vi.fn(),
  closeUpdateDialog: vi.fn(),
  dismissUpdateDialog: vi.fn(),
  installAvailableUpdate: vi.fn(),
  retryAvailableUpdate: vi.fn(),
}));
vi.mock("./ChangelogDialog", () => ({
  ChangelogDialog: ({ open }: { open: boolean }) =>
    open
      ? createElement("div", { "data-history": true }, "Release history")
      : null,
}));
import {
  cancelUpdateDownload,
  closeUpdateDialog,
  dismissUpdateDialog,
  installAvailableUpdate,
  retryAvailableUpdate,
} from "../../actions/updater.actions";
import { INITIAL_APP_STATE } from "../../state/app.state";
import type { UpdaterState } from "../../state/updater.state";
import { setAppState } from "../../store";
import { UpdateDialog } from "./UpdateDialog";

ensureUiHarness();

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

const openWith = async (updater: Partial<UpdaterState>) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.updater = {
    ...state.updater,
    dialogOpen: true,
    availableVersion: "0.1.7",
    currentVersion: "0.1.6",
    ...updater,
  };
  setAppState(state, true);
  await act(async () =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en" },
        createElement(UpdateDialog),
      ),
    ),
  );
};

const button = (label: string): HTMLButtonElement | null =>
  [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  ) ?? null;

describe("update release-history entry point", () => {
  it("renders the canonical notes delivered by the updater manifest", async () => {
    await openWith({
      status: "available",
      releaseNotes: "### Fixed\n\n- Canonical updater notes.",
    });
    expect(document.body.textContent).toContain("Canonical updater notes.");
    expect(document.body.textContent).not.toContain("What's changed");
  });

  it.each([null, "", "Release notes"])(
    "opens history when notes are %s",
    async (releaseNotes) => {
      await openWith({ status: "available", releaseNotes });
      const history = button("View past releases");
      if (!history) {
        throw new Error('Expected a "View past releases" button to render');
      }
      await act(async () => history.click());
      expect(document.querySelector("[data-history]")).not.toBeNull();
    },
  );
});

describe("update dialog lifecycle", () => {
  it("shows measured progress with both ways out of a running download", async () => {
    await openWith({
      status: "downloading",
      downloadedBytes: 1048576,
      totalBytes: 2097152,
      downloadProgress: 0.42,
    });

    expect(document.body.textContent).toContain("Downloading update...");
    expect(document.body.textContent).toContain("1.00 MB of 2.00 MB (42%)");
    expect(button("Cancel Download")).not.toBeNull();
    expect(button("Continue in Background")).not.toBeNull();
    // Neither escape may be the blocked path the old dialog offered.
    expect(button("Later")).toBeNull();
  });

  it("hides the dialog without cancelling the transfer", async () => {
    await openWith({ status: "downloading", downloadProgress: 0.2 });

    await act(async () => button("Continue in Background")?.click());

    expect(closeUpdateDialog).toHaveBeenCalledTimes(1);
    expect(cancelUpdateDownload).not.toHaveBeenCalled();
    expect(dismissUpdateDialog).not.toHaveBeenCalled();
  });

  it("cancels the transfer without hiding the dialog or installing", async () => {
    await openWith({ status: "downloading", downloadProgress: 0.2 });

    await act(async () => button("Cancel Download")?.click());

    expect(cancelUpdateDownload).toHaveBeenCalledTimes(1);
    expect(closeUpdateDialog).not.toHaveBeenCalled();
    expect(installAvailableUpdate).not.toHaveBeenCalled();
  });

  it("omits a percentage when the total size is unknown", async () => {
    await openWith({
      status: "downloading",
      downloadedBytes: 1048576,
      totalBytes: null,
      downloadProgress: null,
    });

    expect(document.body.textContent).toContain("Downloading update...");
    expect(document.body.textContent).not.toContain("%");
  });

  it("explains that a verified package is waiting for the app to be idle", async () => {
    await openWith({
      status: "awaitingInstall",
      downloadedBytes: 2097152,
      totalBytes: 2097152,
      downloadProgress: 1,
    });

    expect(document.body.textContent).toContain(
      "mausVoice will install it as soon as your current task finishes.",
    );
    expect(button("Cancel Download")).toBeNull();
    expect(button("Close")).not.toBeNull();
  });

  it("does not offer a cancel once installation has started", async () => {
    await openWith({ status: "installing" });

    expect(document.body.textContent).toContain("Installing update...");
    expect(document.body.textContent).toContain(
      "mausVoice 0.1.7 is installing.",
    );
    expect(document.body.textContent).not.toContain("is ready to install");
    expect(button("Cancel Download")).toBeNull();
    expect(button("Continue in Background")).toBeNull();
    expect(button("Close")).not.toBeNull();
  });

  it("keeps the failure and its retry reachable", async () => {
    await openWith({
      status: "error",
      errorMessage: "signature verification failed",
    });

    expect(document.body.textContent).toContain(
      "signature verification failed",
    );
    await act(async () => button("Retry")?.click());
    expect(retryAvailableUpdate).toHaveBeenCalledTimes(1);
    expect(button("Later")).not.toBeNull();
  });

  it("does not claim a failed transfer is ready or will restart the app", async () => {
    await openWith({
      status: "error",
      errorMessage: "signature verification failed",
    });

    const text = document.body.textContent ?? "";
    expect(text).toContain("Update failed");
    expect(text).not.toContain("ready to install");
    expect(text).not.toContain("will restart");
    expect(text).toContain("You're currently on version 0.1.6.");
  });

  it("names an untouched offer as available rather than ready", async () => {
    await openWith({ status: "available" });

    const text = document.body.textContent ?? "";
    expect(text).toContain("mausVoice 0.1.7 is available.");
    expect(text).not.toContain("will restart");
  });

  it("offers Download & Install for an untouched offer and Later to snooze it", async () => {
    await openWith({ status: "available" });

    await act(async () => button("Later")?.click());
    expect(dismissUpdateDialog).toHaveBeenCalledTimes(1);
    expect(installAvailableUpdate).not.toHaveBeenCalled();

    await act(async () => button("Download & Install")?.click());
    expect(installAvailableUpdate).toHaveBeenCalledTimes(1);
  });

  it("offers a retry after a cancelled download without clearing the offer", async () => {
    await openWith({ status: "cancelled", downloadProgress: null });

    expect(document.body.textContent).toContain("0.1.7");
    expect(button("Download & Install")).not.toBeNull();
  });
});
