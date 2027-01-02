// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setUserName: vi.fn(),
  setMyProfileImage: vi.fn(),
  useMyUser: vi.fn(),
  useMyProfileImage: vi.fn(),
  readAvatarFile: vi.fn(),
}));

vi.mock("../../actions/user.actions", () => ({
  setUserName: (...args: unknown[]) => mocks.setUserName(...args),
  setMyProfileImage: (...args: unknown[]) => mocks.setMyProfileImage(...args),
}));

vi.mock("../../hooks/user.hooks", () => ({
  useMyUser: () => mocks.useMyUser(),
  useMyProfileImage: () => mocks.useMyProfileImage(),
}));

// The decode needs a canvas, so the dialog test drives the wiring around it:
// what the component does with a decoded photo, and what it does with a refusal.
vi.mock("../../utils/avatar.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/avatar.utils")>()),
  readAvatarFile: (file: File) => mocks.readAvatarFile(file),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { ProfileDialog } from "./ProfileDialog";

ensureUiHarness();

const USER = {
  id: "user-1",
  name: "Morgan Lee",
  email: "morgan@example.com",
};

/**
 * The profile dialog is the one place the name and the photo are edited, so
 * these cover the promises the dialog makes: it says what the file can be, it
 * answers a bad file without closing, and it commits on Enter because it is a
 * form.
 */
describe("ProfileDialog", () => {
  let container: HTMLDivElement;
  let dialogOpener: HTMLButtonElement | null = null;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(ProfileDialog),
        ),
      );
    });
    assertDialogName();
  };
  const assertDialogName = () => {
    const currentDialog =
      document.querySelector<HTMLElement>('[role="dialog"]');
    if (!currentDialog) return;
    const titleId = currentDialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe("Edit profile");
  };

  const dialog = () =>
    document.querySelector<HTMLElement>('[role="dialog"]') ?? null;

  const nameInput = () =>
    document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[type="text"]',
    );

  /**
   * Types into a field the way a person does. Setting `.value` directly leaves
   * React's value tracker thinking nothing changed, so the native setter is the
   * only way the change reaches state.
   */
  const type = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };

  /** A decode the test resolves by hand, to hold the dialog mid-pick. */
  const deferredDecode = () => {
    let settle!: (result: { ok: true; dataUrl: string }) => void;
    const promise = new Promise<{ ok: true; dataUrl: string }>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  };

  const button = (label: string) =>
    [...(dialog()?.querySelectorAll("button") ?? [])].find(
      (candidate) => candidate.textContent?.trim() === label,
    );

  const previewImage = () =>
    dialog()?.querySelector<HTMLImageElement>("img") ?? null;

  const pick = async (file: File) => {
    const input = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[type="file"]',
    );
    if (!input) {
      throw new Error("no file input");
    }
    // `setInputFiles` is Playwright's API; jsdom needs the change event by hand.
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
      // The chosen file is decoded off-thread and the dialog commits in a
      // microtask after the change event, so the callback has to await a tick
      // for that commit to land before the assertions run.
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    mocks.setUserName.mockReset();
    mocks.setUserName.mockResolvedValue(undefined);
    mocks.setMyProfileImage.mockReset();
    mocks.useMyUser.mockReset();
    mocks.useMyUser.mockReturnValue(USER);
    mocks.useMyProfileImage.mockReset();
    mocks.useMyProfileImage.mockReturnValue(null);
    mocks.readAvatarFile.mockReset();
    // Default to a refusal, so a test that does not care about the decode still
    // exercises the branch the dialog has to answer.
    mocks.readAvatarFile.mockResolvedValue({
      ok: false,
      error: "unsupported-type",
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    dialogOpener?.remove();
    dialogOpener = null;
  });

  const open = () => {
    produceAppState((draft) => {
      draft.settings.profileDialogOpen = true;
    });
    render();
  };

  it("does not restore an externally cleared photo when saving a name", async () => {
    mocks.useMyProfileImage.mockReturnValue("data:image/png;base64,old");
    open();
    await type(requireElement(nameInput(), "name input"), "New name");
    mocks.useMyProfileImage.mockReturnValue(null);
    render();
    expect(previewImage()).toBeNull();
    await act(async () => button("Save")?.click());
    expect(mocks.setUserName).toHaveBeenCalledWith("New name");
    expect(mocks.setMyProfileImage).not.toHaveBeenCalled();
  });

  it("lets the decorative camera badge pass pointer events to the photo button", () => {
    open();
    const button = requireElement(
      document.querySelector('[aria-label="Change photo"]'),
      "photo button",
    );
    const badge = requireElement(button.nextElementSibling, "camera badge");
    expect(getComputedStyle(badge).pointerEvents).toBe("none");
  });

  it("gives the photo circle and the change button one name", () => {
    open();
    const circle = requireElement(
      document.querySelector('button[aria-label="Change photo"]'),
      "photo circle",
    );
    const textButton = [...document.querySelectorAll("button")].filter(
      (node) => node.textContent?.trim() === "Change photo",
    );
    expect(textButton).toHaveLength(1);
    expect(circle.getAttribute("aria-label")).toBe(
      textButton[0].textContent?.trim(),
    );
    expect(
      document.querySelector('[aria-label="Change profile photo"]'),
    ).toBeNull();
  });

  it("lets the content shrink inside the form while keeping actions in it", () => {
    open();
    const form = requireElement(
      dialog()?.querySelector("form"),
      "the profile form",
    );
    expect(getComputedStyle(form).display).toBe("flex");
    expect(getComputedStyle(form).minHeight).toBe("0px");
    expect(form.querySelector(".MuiDialogContent-root")).not.toBeNull();
    expect(form.querySelector('button[type="submit"]')).not.toBeNull();
  });

  it("says what the picture may be, and starts from the saved name", () => {
    open();

    expect(dialog()?.textContent).toContain(
      "PNG, JPG, or WebP, up to 5 MB. Cropped to a square.",
    );
    expect(nameInput()?.value).toBe("Morgan Lee");
  });

  it("names the problem with a file it cannot use, and keeps the dialog open", async () => {
    open();

    await pick(new File(["notes"], "notes.txt", { type: "text/plain" }));

    expect(dialog()?.textContent).toContain(
      "Choose a PNG, JPG, or WebP image.",
    );
    expect(dialog()).not.toBeNull();
  });

  it("refuses Escape while the save it started is still landing", async () => {
    let settle!: () => void;
    mocks.setUserName.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );

    open();
    await type(requireElement(nameInput(), "the name field"), "Morgan Lee Jr.");
    const form = requireElement(dialog()?.querySelector("form"), "the form");
    await act(async () => {
      form.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    // Escape is the path the disabled Cancel button cannot cover, and it must
    // not report a cancellation the dialog cannot deliver. MUI listens for it
    // on the modal root, so the event has to start inside the dialog and
    // bubble — a `document`-level dispatch never reaches that handler, and an
    // assertion after one would pass whatever the dialog did.
    act(() => {
      requireElement(dialog(), "the open dialog").dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(getAppState().settings.profileDialogOpen).toBe(true);

    await act(async () => {
      settle();
    });
    expect(mocks.setUserName).toHaveBeenCalledWith("Morgan Lee Jr.");
    expect(getAppState().settings.profileDialogOpen).toBe(false);
  });

  it("commits on Enter, because the body is a form", async () => {
    open();

    await type(requireElement(nameInput(), "the name field"), "Morgan Lee Jr.");
    const form = requireElement(dialog()?.querySelector("form"), "the form");
    await act(async () => {
      form.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(mocks.setUserName).toHaveBeenCalledWith("Morgan Lee Jr.");
  });

  it("previews the decoded photo and saves it with the name", async () => {
    mocks.readAvatarFile.mockResolvedValue({
      ok: true,
      dataUrl: "data:image/jpeg;base64,NEW",
    });
    open();

    await pick(new File(["x"], "photo.png", { type: "image/png" }));

    // The circle itself is the preview: the decoded photo has to be the image
    // the dialog is drawing, not just something state is holding.
    expect(previewImage()?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,NEW",
    );
    // The line under the circle reports what is about to be saved, and the
    // save arms only because the photo differs from the stored one.
    expect(dialog()?.textContent).toContain("New photo ready to save.");
    expect(button("Save")?.hasAttribute("disabled")).toBe(false);

    await type(requireElement(nameInput(), "the name field"), "Morgan Lee Jr.");
    // Awaited, so the save's own state updates land inside the act: the dialog
    // is mounted until its exit transition finishes.
    await act(async () => {
      requireElement(dialog()?.querySelector("form"), "the form").dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    await vi.waitFor(() => {
      expect(mocks.setMyProfileImage).toHaveBeenCalledWith(
        "data:image/jpeg;base64,NEW",
      );
    });
    expect(mocks.setUserName).toHaveBeenCalledWith("Morgan Lee Jr.");
  });

  it("saves only the photo when the name is unchanged", async () => {
    mocks.readAvatarFile.mockResolvedValue({
      ok: true,
      dataUrl: "data:image/jpeg;base64,NEW",
    });
    open();

    await pick(new File(["x"], "photo.png", { type: "image/png" }));
    // Awaited, so the save's own state updates land inside the act: the dialog
    // is mounted until its exit transition finishes.
    await act(async () => {
      requireElement(dialog()?.querySelector("form"), "the form").dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    await vi.waitFor(() => {
      expect(mocks.setMyProfileImage).toHaveBeenCalledWith(
        "data:image/jpeg;base64,NEW",
      );
    });
    expect(mocks.setUserName).not.toHaveBeenCalled();
  });

  // A save that lands while the decode is still running would compare the
  // previous photo against the stored one, find nothing to write, and drop the
  // photo that was a moment away from being ready.
  it("keeps Save out of reach until the picked photo finishes decoding", async () => {
    const decode = deferredDecode();
    mocks.readAvatarFile.mockReturnValue(decode.promise);
    open();

    // The name change arms Save on its own, which is what makes the race real:
    // without the decode being part of the gate, this save would go through
    // while `image` still held the previous photo, and the pick would be lost.
    await type(requireElement(nameInput(), "the name field"), "Morgan Lee Jr.");
    expect(button("Save")?.hasAttribute("disabled")).toBe(false);

    await pick(new File(["x"], "photo.png", { type: "image/png" }));

    expect(dialog()?.textContent).toContain("Preparing photo...");
    expect(button("Save")?.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      decode.settle({ ok: true, dataUrl: "data:image/jpeg;base64,SLOW" });
    });

    expect(dialog()?.textContent).toContain("New photo ready to save.");
    expect(button("Save")?.hasAttribute("disabled")).toBe(false);

    // Both edits go in together now that the decode has landed.
    await act(async () => {
      requireElement(dialog()?.querySelector("form"), "the form").dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => {
      expect(mocks.setMyProfileImage).toHaveBeenCalledWith(
        "data:image/jpeg;base64,SLOW",
      );
    });
    expect(mocks.setUserName).toHaveBeenCalledWith("Morgan Lee Jr.");
  });

  // Two picks in a row: a large file chosen first can decode after a small one
  // chosen second. The second choice is the one the person made, so it wins.
  it("keeps the photo picked last when an earlier decode lands after it", async () => {
    const first = deferredDecode();
    const second = deferredDecode();
    mocks.readAvatarFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    open();

    await pick(new File(["slow"], "slow.png", { type: "image/png" }));
    await pick(new File(["quick"], "quick.png", { type: "image/png" }));

    await act(async () => {
      second.settle({ ok: true, dataUrl: "data:image/jpeg;base64,QUICK" });
    });
    await act(async () => {
      first.settle({ ok: true, dataUrl: "data:image/jpeg;base64,SLOW" });
    });

    expect(previewImage()?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,QUICK",
    );
  });

  // Removing is a decision about what the dialog will save, so a pick still
  // decoding must not undo it a moment later.
  it("lets an explicit removal settle a pick that is still decoding", async () => {
    const decode = deferredDecode();
    mocks.readAvatarFile.mockReturnValue(decode.promise);
    mocks.useMyProfileImage.mockReturnValue("data:image/png;base64,OLD");
    open();

    await pick(new File(["x"], "photo.png", { type: "image/png" }));
    act(() => {
      requireElement(button("Remove photo"), "the Remove photo button").click();
    });

    await act(async () => {
      decode.settle({ ok: true, dataUrl: "data:image/jpeg;base64,SLOW" });
    });

    expect(dialog()?.textContent).toContain("Photo will be removed on save.");
    expect(previewImage()).toBeNull();
  });

  it("arms removal when the photo is removed", async () => {
    mocks.useMyProfileImage.mockReturnValue("data:image/png;base64,OLD");
    open();

    const remove = [...(dialog()?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Remove photo",
    );
    act(() => {
      requireElement(remove, "the Remove photo button").click();
    });

    expect(dialog()?.textContent).toContain("Photo will be removed on save.");

    // Awaited, so the save's own state updates land inside the act: the dialog
    // is mounted until its exit transition finishes.
    await act(async () => {
      requireElement(dialog()?.querySelector("form"), "the form").dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    await vi.waitFor(() => {
      expect(mocks.setMyProfileImage).toHaveBeenCalledWith(null);
    });
  });

  it("saves nothing on Cancel", async () => {
    open();

    await type(requireElement(nameInput(), "the name field"), "Someone Else");
    const cancel = requireElement(
      [...(dialog()?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === "Cancel",
      ),
      "the Cancel button",
    );
    act(() => {
      cancel.click();
    });

    expect(getAppState().settings.profileDialogOpen).toBe(true);
    const discard = requireElement(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Discard",
      ),
      "the Discard confirmation",
    );
    act(() => discard.click());
    expect(mocks.setUserName).not.toHaveBeenCalled();
    // The editor closes after the confirmation's exit transition.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(getAppState().settings.profileDialogOpen).toBe(false);
  });
  it("keeps a draft when Escape opens confirmation and it is cancelled", async () => {
    open();
    await type(requireElement(nameInput(), "the name field"), "Draft name");
    act(() =>
      requireElement(nameInput(), "the name field").dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    const confirmation = [...document.querySelectorAll('[role="dialog"]')].find(
      (element) => element.textContent?.includes("Discard changes?"),
    );
    expect(confirmation).toBeDefined();
    const keep = requireElement(
      [...confirmation!.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Cancel",
      ),
      "keep editing",
    );
    act(() => keep.click());
    expect(getAppState().settings.profileDialogOpen).toBe(true);
    expect(nameInput()?.value).toBe("Draft name");
  });

  it("returns focus to the opener after the draft is discarded", async () => {
    // Outside the React root, since React owns the container's children, and
    // tracked so `afterEach` removes it even when an assertion throws.
    const opener = document.createElement("button");
    opener.textContent = "Open profile";
    document.body.appendChild(opener);
    dialogOpener = opener;
    opener.focus();
    open();
    await type(requireElement(nameInput(), "the name field"), "Draft name");
    act(() =>
      requireElement(nameInput(), "the name field").dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    act(() =>
      requireElement(
        [...document.querySelectorAll("button")].find(
          (button) => button.textContent?.trim() === "Discard",
        ),
        "the Discard confirmation",
      ).click(),
    );
    // The exit choreography spans two nesting modals, so the flag flips and
    // focus moves only once their transitions finish. Flush React work in
    // bounded steps instead of sleeping for a fixed wall-clock guess.
    for (
      let attempt = 0;
      attempt < 80 &&
      (getAppState().settings.profileDialogOpen ||
        document.activeElement !== opener);
      attempt += 1
    ) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(getAppState().settings.profileDialogOpen).toBe(false);
    // The discard path hands focus back through two nesting modals, which is
    // the step a keyboard user feels. It has to land on the opener.
    expect(document.activeElement).toBe(opener);
  });

  it("closes without confirmation when unchanged", () => {
    open();
    act(() => requireElement(button("Cancel"), "Cancel").click());
    expect(getAppState().settings.profileDialogOpen).toBe(false);
    expect(document.body.textContent).not.toContain("Discard changes?");
  });

  it("guards an in-flight photo and ignores its result after discard", async () => {
    const pending = deferredDecode();
    mocks.readAvatarFile.mockReturnValue(pending.promise);
    open();
    await pick(new File(["photo"], "photo.png", { type: "image/png" }));
    act(() => requireElement(button("Cancel"), "Cancel").click());
    expect(document.body.textContent).toContain("Discard changes?");
    const discard = requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Discard",
      ),
      "Discard",
    );
    act(() => discard.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(getAppState().settings.profileDialogOpen).toBe(false);
    await act(async () => {
      pending.settle({ ok: true, dataUrl: "data:image/png;base64,WA==" });
      await pending.promise;
    });
    expect(getAppState().settings.profileDialogOpen).toBe(false);
    expect(mocks.setMyProfileImage).not.toHaveBeenCalled();
  });
});
