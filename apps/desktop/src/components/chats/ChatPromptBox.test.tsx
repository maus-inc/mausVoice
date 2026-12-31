// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
const mocks = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue(undefined),
  abort: vi.fn(),
  onSend: vi.fn(),
  showError: vi.fn(),
  logError: vi.fn(),
}));
vi.mock("../../actions/chat.actions", () => ({
  sendChatMessage: mocks.send,
  abortAgent: mocks.abort,
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.showError,
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({ error: mocks.logError }),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
import { TIP_STACK_LIFT_VAR } from "../../styles/tip-stack-inset";
import { ChatPromptBox } from "./ChatPromptBox";
ensureUiHarness();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.send
    .mockReset()
    .mockImplementation(
      (_id: string, _text: string, onPersisted?: () => void) =>
        Promise.resolve(onPersisted?.()),
    );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = async (running: boolean) => {
  await act(async () =>
    root.render(
      createElement(ChatPromptBox, {
        conversationId: "chat",
        running,
        onSend: mocks.onSend,
      }),
    ),
  );
  const input = container.querySelector("input");
  if (!input) throw new Error("Expected the composer input to be rendered");
  return input;
};
const type = async (input: HTMLInputElement, text = "draft") => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (!setter) {
      throw new Error(
        "Expected HTMLInputElement.prototype.value to have a setter",
      );
    }
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const pressEnter = async (input: HTMLInputElement) => {
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
};
describe("ChatPromptBox", () => {
  it("keeps a translated accessible name on the actual input after typing", async () => {
    const input = await render(false);
    await type(input);
    expect(input.value).toBe("draft");
    expect(input.getAttribute("aria-label")).toBe("Type a message…");
  });
  it("blocks Enter while an agent runs and allows it after the run stops", async () => {
    const input = await render(true);
    await type(input);
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(mocks.send).not.toHaveBeenCalled();
    await render(false);
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(mocks.send.mock.calls[0].slice(0, 2)).toEqual(["chat", "draft"]);
  });
  it("retains an unsaved draft, reports storage failure and permits retry", async () => {
    const input = await render(false);
    await type(input);
    const error = new Error("storage failed: private transcript and token");
    mocks.send.mockRejectedValueOnce(error);
    await pressEnter(input);
    expect(input.value).toBe("draft");
    // A repository or provider error can carry the submitted text or a
    // credential, so the snackbar gets a localized sentence and the raw error
    // goes only to the log.
    expect(mocks.showError.mock.calls).toEqual([
      ["Failed to send message. Please try again."],
    ]);
    expect(JSON.stringify(mocks.showError.mock.calls)).not.toContain(
      "private transcript and token",
    );
    expect(mocks.logError.mock.calls).toEqual([["Failed to send message"]]);
    expect(mocks.onSend).not.toHaveBeenCalled();
    await pressEnter(input);
    expect(input.value).toBe("");
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    "clears only the persisted draft, before generation ends (edited=%s)",
    async (edited) => {
      let acknowledge!: () => void;
      let finish!: () => void;
      mocks.send.mockImplementationOnce(
        (_id: string, _text: string, callback: () => void) => {
          acknowledge = callback;
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
      );
      const input = await render(false);
      await type(input);
      await pressEnter(input);
      expect(input.value).toBe("draft");
      expect(mocks.onSend).not.toHaveBeenCalled();
      if (edited) await type(input, "next draft");
      await act(async () => acknowledge());
      expect(input.value).toBe(edited ? "next draft" : "");
      expect(mocks.onSend).toHaveBeenCalledWith("draft");
      await type(input, "next draft");
      await act(async () => finish());
      expect(input.value).toBe("next draft");
    },
  );
  it("does not restore a persisted draft when agent setup fails", async () => {
    mocks.send.mockImplementationOnce(
      async (_id: string, _text: string, saved: () => void) => {
        saved();
        throw new Error("No provider configured");
      },
    );
    const input = await render(false);
    await type(input);
    await pressEnter(input);
    expect(input.value).toBe("");
    expect(mocks.onSend).toHaveBeenCalledTimes(1);
    expect(mocks.showError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.showError.mock.calls)).not.toContain(
      "No provider configured",
    );
  });

  it("does not submit when Enter accepts an IME composition candidate", async () => {
    // An Enter carrying `isComposing` is the user picking a candidate, not
    // asking to send. Submitting there posted a half-finished word and threw the
    // composition away.
    const input = await render(false);
    await type(input, "にほん");
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          // jsdom's KeyboardEvent does not read `isComposing` from init, so it
          // is defined the way the browser exposes it.
          isComposing: true,
        } as KeyboardEventInit),
      );
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(input.value).toBe("にほん");

    // Once the composition is committed, Enter sends as usual.
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(mocks.send.mock.calls[0].slice(0, 2)).toEqual(["chat", "にほん"]);
  });
  it("reserves the send synchronously against duplicate Enter events", async () => {
    const input = await render(false);
    await type(input);
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});

describe("ChatPromptBox and the floating tip stack", () => {
  it("publishes its own height so the stack lifts above it", async () => {
    // jsdom lays nothing out, so the composer reports a zero height and the
    // published lift is the gap alone. The contract is that the property is
    // set while the composer is mounted and cleared when it unmounts, because
    // a stale lift would leave the stack floating over an empty corner.
    await render(false);

    expect(
      document.documentElement.style.getPropertyValue(TIP_STACK_LIFT_VAR),
    ).toBe("8px");

    act(() => root.unmount());
    root = createRoot(container);

    expect(
      document.documentElement.style.getPropertyValue(TIP_STACK_LIFT_VAR),
    ).toBe("0px");
  });
});
