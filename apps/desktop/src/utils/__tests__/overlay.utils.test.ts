import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() =>
  vi.fn(
    async (_command: string, _args?: unknown): Promise<unknown> => undefined,
  ),
);

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../actions/toast.actions", () => ({
  enqueuePillBannerCommand: vi.fn(),
  runToast: vi.fn(),
  showToast: vi.fn(),
}));

const { sendPillStageText } = await import("../overlay.utils");

const stageWrites = () =>
  invokeMock.mock.calls
    .filter(([command]) => command === "sync_native_pill_assistant")
    .map(
      ([, args]) =>
        (
          JSON.parse((args as { payload: string }).payload) as {
            text: string | null;
          }
        ).text,
    );

describe("the pill stage channel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sendPillStageText(null);
    invokeMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the first label straight through", () => {
    sendPillStageText("Starting");
    expect(stageWrites()).toEqual(["Starting"]);
  });

  it("holds a label for its readable time before the next one is written", () => {
    sendPillStageText("Transcribing");
    sendPillStageText("Polishing");
    expect(stageWrites()).toEqual(["Transcribing"]);
    vi.advanceTimersByTime(449);
    expect(stageWrites()).toEqual(["Transcribing"]);
    vi.advanceTimersByTime(1);
    expect(stageWrites()).toEqual(["Transcribing", "Polishing"]);
  });

  it("clears the label the moment the take ends", () => {
    sendPillStageText("Inserting");
    sendPillStageText(null);
    expect(stageWrites()).toEqual(["Inserting", null]);
  });
});
