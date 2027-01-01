import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultPreferences } from "../actions/user.actions";
import { POST_PROCESS_ERROR_CATEGORY } from "../actions/post-process-error-category";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import type { HandleTranscriptParams } from "../types/strategy.types";
import { LOCAL_USER_ID } from "../utils/user.utils";
import { DictationStrategy } from "./dictation.strategy";
import {
  OutputDeliveryError,
  TypingDeliveryError,
} from "../utils/output-routing.utils";

const {
  invokeMock,
  routeTranscriptOutputMock,
  resolveInsertionMethodMock,
  appendToDictationBacklogMock,
  claimDictationBacklogMock,
  drainDictationBacklogMock,
  hasDictationBacklogMock,
  releaseDictationBacklogMock,
  ownsDictationBacklogMock,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  routeTranscriptOutputMock: vi.fn(
    (
      args: { text: string },
      _trace?: unknown,
      _hooks?: {
        onSimulatedTypingStart?: () => void;
        onSimulatedTypingEnd?: () => void;
      },
    ) =>
      Promise.resolve({
        delivered: true,
        remote: false,
        deliveredText: args.text.length > 0 ? args.text : null,
      }),
  ),
  resolveInsertionMethodMock: vi.fn(
    (
      currentApp?: { insertionMethod?: string | null } | null,
      prefs?: { insertionMethod?: string | null } | null,
    ) => currentApp?.insertionMethod ?? prefs?.insertionMethod ?? "paste",
  ),
  appendToDictationBacklogMock: vi.fn(),
  claimDictationBacklogMock: vi.fn(),
  drainDictationBacklogMock: vi.fn(async () => ({
    delivered: true,
    copiedToClipboard: false,
  })),
  hasDictationBacklogMock: vi.fn(() => false),
  releaseDictationBacklogMock: vi.fn(),
  ownsDictationBacklogMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

vi.mock("../utils/output-routing.utils", () => {
  class TypingDeliveryError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "TypingDeliveryError";
    }
  }
  class OutputDeliveryError extends Error {
    readonly cause: unknown;

    constructor(message: string, cause?: unknown) {
      super(message);
      this.name = "OutputDeliveryError";
      this.cause = cause;
    }
  }
  return {
    TypingDeliveryError,
    OutputDeliveryError,
    routeTranscriptOutput: routeTranscriptOutputMock,
    resolveInsertionMethod: resolveInsertionMethodMock,
    appendToDictationBacklog: appendToDictationBacklogMock,
    claimDictationBacklog: claimDictationBacklogMock,
    drainDictationBacklog: drainDictationBacklogMock,
    hasDictationBacklog: hasDictationBacklogMock,
    releaseDictationBacklog: releaseDictationBacklogMock,
    ownsDictationBacklog: ownsDictationBacklogMock,
  };
});

vi.mock("../actions/app.actions", () => ({
  showSnackbar: vi.fn(),
  showErrorSnackbar: vi.fn(),
}));
vi.mock("../i18n/intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n/intl")>();
  return {
    ...actual,
    getIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});
vi.mock("../actions/toast.actions", async () => ({
  runToast: (await import("../../test/helpers/toast-mock")).runToastMock,
  showToast: vi.fn(),
}));
vi.mock("../actions/app-target.actions", () => ({
  tryRegisterCurrentAppTarget: vi.fn(async () => null),
}));
vi.mock("../actions/transcribe.actions", () => ({
  postProcessTranscript: vi.fn(),
  appendTranscriptionWarnings: vi.fn(),
}));

// The strategy logs expected failures in these tests; keep the native log
// bridge out of the node environment.
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    verbose: () => undefined,
    info: () => undefined,
    warning: () => undefined,
    error: () => undefined,
  }),
}));
vi.mock("../utils/overlay.utils", () => ({
  sendPillStageText: vi.fn(),
}));
vi.mock("../i18n/intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../i18n/intl")>();
  return {
    ...actual,
    getIntl: () => ({
      // Interpolates values the way react-intl does, so a test asserting the
      // rendered string cannot pass against a `{placeholder}` left unfilled.
      formatMessage: (
        descriptor: { defaultMessage: string },
        values?: Record<string, string>,
      ) =>
        Object.entries(values ?? {}).reduce(
          (text, [key, value]) => text.replaceAll(`{${key}}`, String(value)),
          descriptor.defaultMessage,
        ),
    }),
  };
});

const seedState = () => {
  const state = structuredClone(INITIAL_APP_STATE);
  // Real-time interim routing runs only in Verbatim with a manually selected
  // style; seed exactly that shape so handleInterimSegment does not bail.
  state.toneById = {
    verbatim: {
      id: "verbatim",
      name: "Verbatim",
      promptTemplate: "",
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    },
  };
  state.userById[LOCAL_USER_ID] = {
    id: LOCAL_USER_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "Tester",
    onboarded: true,
    playInteractionChime: false,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
    stylingMode: "manual",
    selectedToneId: "verbatim",
    activeToneIds: ["verbatim"],
  };
  state.userPrefs = {
    ...createDefaultPreferences(),
    userId: LOCAL_USER_ID,
    realtimeOutputEnabled: true,
    spokenCommandsEnabled: true,
    hallucinationFilterEnabled: false,
  };
  setAppState(state, true);
};

const setTargetState = (state: "editable" | "not_editable" | "unknown") => {
  invokeMock.mockImplementation((command: string) => {
    if (command === "check_focused_paste_target") {
      return Promise.resolve(state);
    }
    return Promise.resolve(undefined);
  });
};

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const createHandleTranscriptParams = (
  overrides: Partial<HandleTranscriptParams> = {},
): HandleTranscriptParams => ({
  rawTranscript: "raw transcript",
  toneId: null,
  a11yInfo: null,
  currentApp: null,
  loadingToken: null,
  audio: { samples: [], sampleRate: 16000 },
  transcriptionMetadata: {},
  transcriptionWarnings: [],
  ...overrides,
});

describe("DictationStrategy backlog lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasDictationBacklogMock.mockReturnValue(false);
    drainDictationBacklogMock.mockResolvedValue({
      delivered: true,
      copiedToClipboard: false,
    });
    seedState();
    setTargetState("editable");
  });

  it("awaits app-target resolution before onBeforeStart completes", async () => {
    const targetRequested = deferred<void>();
    const targetGate = deferred<null>();
    const { tryRegisterCurrentAppTarget } =
      await import("../actions/app-target.actions");
    vi.mocked(tryRegisterCurrentAppTarget).mockImplementationOnce(() => {
      targetRequested.resolve();
      return targetGate.promise;
    });

    const strategy = new DictationStrategy();
    let settled = false;
    const startPromise = strategy.onBeforeStart().then(() => {
      settled = true;
    });

    await targetRequested.promise;
    expect(settled).toBe(false);
    // A start must not touch the shared backlog: an earlier utterance may still
    // be waiting to deliver the text it could not paste while paused. The lease
    // is the mutation that matters; the append is the one that would lose text.
    expect(claimDictationBacklogMock).not.toHaveBeenCalled();
    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();

    targetGate.resolve(null);
    await startPromise;
    expect(settled).toBe(true);
  });

  it("gives up the shared backlog lease on cleanup", async () => {
    const strategy = new DictationStrategy();
    releaseDictationBacklogMock.mockClear();
    await strategy.cleanup();
    // Cleanup clears this take's own text through the lease, so a drain queued
    // by an older take cannot deliver into whatever comes next.
    expect(releaseDictationBacklogMock).toHaveBeenCalledTimes(1);
  });

  // The remote interim path had no test at all, which is why it shipped without
  // `isInterim`. `RouteTranscriptOutputArgs.isInterim` documents that a realtime
  // interim segment must bypass the hands-free delay, and all three consequences of
  // omitting it are in `output-routing.utils.ts`: `:217` awaits up to
  // `MAX_HANDS_FREE_DELAY_MS` (60s) per segment and those waits serialise on the
  // paste queue, so remote interim text arrived as one burst at the end; `:178`
  // fires the "Inserting" pill stage; `:237` calls `beginEditWatch`, a clipboard
  // read and a toast dismissal.
  it("marks a remote interim segment as interim so it skips the hands-free delay", async () => {
    seedState();
    const state = getAppState();
    // Built the way `seedState` builds it rather than by spreading the seeded
    // prefs: `userPrefs` is `Nullable<UserPreferences>`, so spreading it widens the
    // required `userId` to `string | undefined` and does not type-check.
    state.userPrefs = {
      ...createDefaultPreferences(),
      userId: LOCAL_USER_ID,
      realtimeOutputEnabled: true,
      spokenCommandsEnabled: true,
      hallucinationFilterEnabled: false,
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "device-1",
    };
    setAppState(state, true);
    const strategy = new DictationStrategy();

    // `handleInterimSegment` dispatches through `void this.enqueuePasteWork(...)`,
    // so the routing lands on a later tick. My first version of this test asserted
    // synchronously and saw zero calls, which reads exactly like a product bug and
    // is not one.
    strategy.handleInterimSegment("remote interim");

    await vi.waitFor(() => {
      expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
        expect.objectContaining({ isInterim: true }),
        null,
        expect.any(Object),
      );
    });

    // `isInterim: true` on its own does not prove the REMOTE branch ran, because
    // the local branch sets the same flag -- switching remote output off left this
    // assertion green. That is the control that has to fail. The remote branch is
    // documented as bypassing the backlog, so the backlog probes are what
    // distinguish it. Without them the test would keep passing if the remote
    // condition broke and every segment silently took the local path instead,
    // which is the same class of bug this is meant to catch.
    expect(hasDictationBacklogMock).not.toHaveBeenCalled();
    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("warns when a remote interim segment never reaches the device", async () => {
    seedState();
    const state = getAppState();
    state.userPrefs = {
      ...createDefaultPreferences(),
      userId: LOCAL_USER_ID,
      realtimeOutputEnabled: true,
      spokenCommandsEnabled: true,
      hallucinationFilterEnabled: false,
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "device-1",
    };
    setAppState(state, true);
    routeTranscriptOutputMock.mockRejectedValueOnce(
      new OutputDeliveryError("receiver unreachable"),
    );
    const strategy = new DictationStrategy();

    strategy.handleInterimSegment("remote interim");
    await strategy.whenIdle();

    const result = await strategy.handleTranscript(
      createHandleTranscriptParams({ rawTranscript: "remote interim" }),
    );

    // The remote branch bypasses the backlog, so nothing retries the segment
    // and the final result is the only place the person can learn it is gone.
    expect(result.deliveryWarnings).toContain(
      "Some dictated text did not reach the paired device. Check the receiving device for missing text.",
    );
    expect(result.postProcessWarnings).toEqual(result.deliveryWarnings);
  });

  it("gives a local interim segment the take's live cancellation answer", async () => {
    seedState();
    setTargetState("editable");
    const strategy = new DictationStrategy();
    let cancelled = false;
    strategy.setCancellationCheck(() => cancelled);

    strategy.handleInterimSegment("local interim");
    await vi.waitFor(() => {
      expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
        expect.objectContaining({ text: "local interim " }),
        null,
        expect.any(Object),
      );
    });

    const args = routeTranscriptOutputMock.mock.calls.at(-1)?.[0] as {
      isCancelled?: () => boolean;
    };
    // The answer is read live, not captured: the cancel lands after the route
    // was called, inside the clipboard queue the router rechecks in. Before
    // this, only the remote branch carried it, so a cancelled take's last
    // interim segment could still be pasted.
    expect(args.isCancelled?.()).toBe(false);
    cancelled = true;
    expect(args.isCancelled?.()).toBe(true);
  });

  it("keeps pasting interim segments after a queued callback rejects", async () => {
    const strategy = new DictationStrategy();
    const firstBacklogAttempt = deferred<void>();
    const secondSegmentRouted = deferred<void>();
    setTargetState("not_editable");
    appendToDictationBacklogMock.mockImplementationOnce(() => {
      firstBacklogAttempt.resolve();
      throw new Error("store blew up");
    });

    strategy.handleInterimSegment("first");
    await firstBacklogAttempt.promise;

    setTargetState("editable");
    hasDictationBacklogMock.mockReturnValue(false);
    routeTranscriptOutputMock.mockImplementationOnce(async () => {
      secondSegmentRouted.resolve();
      return {
        delivered: true,
        remote: false,
        deliveredText: "second ",
      };
    });
    strategy.handleInterimSegment("second");
    await secondSegmentRouted.promise;

    expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: "second " }),
      null,
      expect.any(Object),
    );
  });

  it("does not queue an interim segment after a typing failure", async () => {
    const strategy = new DictationStrategy();
    const routed = deferred<void>();
    routeTranscriptOutputMock.mockImplementationOnce(async () => {
      routed.resolve();
      throw new TypingDeliveryError("could not type character at position 1");
    });

    strategy.handleInterimSegment("partial");
    await routed.promise;
    await Promise.resolve();

    // The failure has to have been observed for the assertion below to mean
    // anything: the route was attempted once, with this segment's text.
    expect(routeTranscriptOutputMock).toHaveBeenCalledTimes(1);
    expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: "partial ", isInterim: true }),
      null,
      expect.any(Object),
    );
    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("carries a warning in the final result when streamed typing fails", async () => {
    const strategy = new DictationStrategy();
    setTargetState("editable");
    routeTranscriptOutputMock.mockImplementationOnce(async () => {
      throw new TypingDeliveryError("could not type character at position 1");
    });

    strategy.handleInterimSegment("partial words");
    await strategy.whenIdle();

    const result = await strategy.handleTranscript(
      createHandleTranscriptParams({ rawTranscript: "partial words" }),
    );

    expect(result.postProcessWarnings).toContain(
      "Some dictated text may not have reached the focused field because typing stopped partway. Check the field for missing text.",
    );
  });

  it("warns when a paste failure leaves the final backlog undelivered", async () => {
    const strategy = new DictationStrategy();
    // A non-editable target parks the segment, so finalize has a backlog to
    // drain and that drain is the one that fails.
    setTargetState("not_editable");
    strategy.handleInterimSegment("hello");
    await strategy.whenIdle();

    hasDictationBacklogMock.mockReturnValue(true);
    drainDictationBacklogMock.mockImplementationOnce(async () => {
      throw new OutputDeliveryError("paste failed");
    });
    setTargetState("editable");

    const result = await strategy.handleTranscript(
      createHandleTranscriptParams({ rawTranscript: "hello" }),
    );

    expect(result.postProcessWarnings).toContain(
      "Some dictated text did not reach the focused field because the paste was blocked.",
    );
  });

  it("drops the paste warning once a later drain delivers the backlog", async () => {
    const strategy = new DictationStrategy();
    setTargetState("editable");
    hasDictationBacklogMock.mockReturnValue(true);
    drainDictationBacklogMock.mockImplementationOnce(async () => {
      throw new OutputDeliveryError("paste failed");
    });

    strategy.handleInterimSegment("hello");
    await strategy.whenIdle();

    await strategy.checkAndDrainBacklog();

    const result = await strategy.handleTranscript(
      createHandleTranscriptParams({ rawTranscript: "hello" }),
    );

    expect(result.postProcessWarnings).not.toContain(
      "Some dictated text did not reach the focused field because the paste was blocked.",
    );
  });

  it("does not re-queue a drain that failed after typing part of the text", async () => {
    const strategy = new DictationStrategy();
    setTargetState("editable");
    hasDictationBacklogMock.mockReturnValue(true);
    drainDictationBacklogMock.mockImplementationOnce(async () => {
      throw new TypingDeliveryError("could not type character at position 2");
    });

    strategy.handleInterimSegment("partial");
    // Wait for the serial queue to settle rather than a guessed microtask
    // count: the assertion must run after `deliverThroughBacklog` has had its
    // chance to re-queue, or removing the early return would not fail here.
    await strategy.whenIdle();

    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("serializes the finalize drain with a polled drain (no double delivery)", async () => {
    const strategy = new DictationStrategy();
    const firstSegmentBacklogged = deferred<void>();

    // One segment lands in the backlog.
    setTargetState("not_editable");
    appendToDictationBacklogMock.mockImplementationOnce(() => {
      firstSegmentBacklogged.resolve();
    });
    strategy.handleInterimSegment("hello");
    await firstSegmentBacklogged.promise;
    expect(appendToDictationBacklogMock).toHaveBeenCalledTimes(1);

    // The finalize drain blocks mid-delivery; a poll that fired during it
    // must not start a second concurrent drain of the same snapshot.
    let backlog = true;
    const drainStarted = deferred<void>();
    const drainRelease = deferred<{
      delivered: boolean;
      copiedToClipboard: boolean;
    }>();
    hasDictationBacklogMock.mockImplementation(() => backlog);
    drainDictationBacklogMock.mockImplementation(() => {
      drainStarted.resolve();
      return drainRelease.promise.then((result) => {
        backlog = false;
        return result;
      });
    });
    setTargetState("editable");

    const finalized = strategy.handleTranscript(
      createHandleTranscriptParams({ rawTranscript: "hello" }),
    );
    await drainStarted.promise;
    const polled = strategy.checkAndDrainBacklog();

    drainRelease.resolve({ delivered: true, copiedToClipboard: false });
    await finalized;
    await polled;

    expect(drainDictationBacklogMock).toHaveBeenCalledTimes(1);
  });

  it("persists the edited review text as soon as it is delivered", async () => {
    const persistReviewedTranscript = vi.fn().mockResolvedValue(true);
    routeTranscriptOutputMock.mockResolvedValueOnce({
      delivered: true,
      remote: false,
      deliveredText: "edited in the pill",
    });

    const result = await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        processedTranscript: "clean transcript",
        serverPostProcessMetadata: { postProcessModel: "review-model" },
        persistReviewedTranscript,
      }),
    );

    expect(persistReviewedTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: "edited in the pill",
        sanitizedTranscript: "raw transcript",
        postProcessMetadata: { postProcessModel: "review-model" },
      }),
    );
    expect(result).toMatchObject({
      transcript: "edited in the pill",
      historyOwner: "review",
    });
  });

  it("reports the review as the row's owner when its persistence failed", async () => {
    // The failure toast tells the user the transcript is still on the pill to
    // retry from, so the row is the pill's. Reporting it as unowned would let
    // the stop path write it too, and the retry would duplicate it.
    const persistReviewedTranscript = vi.fn().mockResolvedValue(false);
    routeTranscriptOutputMock.mockResolvedValueOnce({
      delivered: true,
      remote: false,
      deliveredText: "edited in the pill",
    });

    const result = await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        processedTranscript: "clean transcript",
        persistReviewedTranscript,
      }),
    );

    expect(result).toMatchObject({
      transcript: "edited in the pill",
      historyOwner: "pill",
    });
  });

  it("leaves the row to the stop path when no review edit was made", async () => {
    const result = await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({ processedTranscript: "clean transcript" }),
    );

    expect(result).toMatchObject({ historyOwner: "stop-path" });
  });

  it("signals an in-flight streamed typing route when final handling begins", async () => {
    const state = getAppState();
    setAppState(
      {
        userPrefs: {
          ...(state.userPrefs ?? createDefaultPreferences()),
          insertionMethod: "type",
        },
      },
      false,
    );
    const routeResult = deferred<{
      delivered: boolean;
      remote: boolean;
      deliveredText: string;
    }>();
    routeTranscriptOutputMock.mockImplementationOnce((_args, _trace, hooks) => {
      hooks?.onSimulatedTypingStart?.();
      return routeResult.promise.finally(() => hooks?.onSimulatedTypingEnd?.());
    });
    const strategy = new DictationStrategy();
    strategy.handleInterimSegment("streamed words");
    await vi.waitFor(() =>
      expect(routeTranscriptOutputMock).toHaveBeenCalledTimes(1),
    );

    const onSimulatedTypingStart = vi.fn();
    const finalHandling = strategy.handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "streamed words",
        onSimulatedTypingStart,
      }),
    );
    expect(onSimulatedTypingStart).toHaveBeenCalledOnce();

    routeResult.resolve({
      delivered: true,
      remote: false,
      deliveredText: "streamed words ",
    });
    await finalHandling;
  });

  it("forwards the simulated-typing route lifecycle to the stop handler", async () => {
    const onSimulatedTypingStart = vi.fn();
    routeTranscriptOutputMock.mockImplementationOnce((args, _trace, hooks) => {
      hooks?.onSimulatedTypingStart?.();
      hooks?.onSimulatedTypingEnd?.();
      return Promise.resolve({
        delivered: true,
        remote: false,
        deliveredText: args.text,
      });
    });

    await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        processedTranscript: "clean transcript",
        onSimulatedTypingStart,
      }),
    );

    expect(onSimulatedTypingStart).toHaveBeenCalledOnce();
  });

  describe("concurrent history persistence", () => {
    it("starts the History write during delivery instead of after it", async () => {
      // Delivery is held open; the persistence hook must already have run
      // before it resolves, which is the whole point of the overlap.
      const releaseRouting = deferred<{
        delivered: boolean;
        remote: boolean;
        deliveredText: string;
      }>();
      routeTranscriptOutputMock.mockImplementationOnce(
        () => releaseRouting.promise,
      );
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });

      const pending = new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );
      await vi.waitFor(() =>
        expect(persistTranscriptNow).toHaveBeenCalledTimes(1),
      );
      expect(routeTranscriptOutputMock).toHaveBeenCalledTimes(1);

      releaseRouting.resolve({
        delivered: true,
        remote: false,
        deliveredText: "clean transcript ",
      });
      const result = await pending;

      expect(persistTranscriptNow).toHaveBeenCalledWith(
        expect.objectContaining({ transcript: "clean transcript" }),
      );
      expect(result).toMatchObject({
        historyOwner: "concurrent",
        transcript: "clean transcript",
      });
      await expect(result.pendingPersistence).resolves.toMatchObject({
        wordCount: 2,
      });
    });

    it("uses preferences when the current app has no registered delivery target", async () => {
      const state = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(state.userPrefs ?? createDefaultPreferences()),
            insertionMethod: "type",
          },
        },
        false,
      );
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          currentApp: {
            id: "missing-app",
            name: "Stale app target",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: null,
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: "paste",
            typingSpeedMs: null,
          },
          persistTranscriptNow,
        }),
      );

      expect(resolveInsertionMethodMock).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ insertionMethod: "type" }),
      );
      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
    });

    it("defers History persistence for simulated typing so a late Incognito change takes effect", async () => {
      const initial = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(initial.userPrefs ?? createDefaultPreferences()),
            insertionMethod: "type",
            incognitoModeEnabled: false,
          },
        },
        false,
      );
      const releaseRouting = deferred<{
        delivered: boolean;
        remote: boolean;
        deliveredText: string;
      }>();
      routeTranscriptOutputMock.mockImplementationOnce(
        () => releaseRouting.promise,
      );
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });

      const pending = new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );
      await vi.waitFor(() =>
        expect(routeTranscriptOutputMock).toHaveBeenCalledTimes(1),
      );
      expect(persistTranscriptNow).not.toHaveBeenCalled();

      const duringTyping = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(duringTyping.userPrefs ?? createDefaultPreferences()),
            incognitoModeEnabled: true,
          },
        },
        false,
      );
      releaseRouting.resolve({
        delivered: true,
        remote: false,
        deliveredText: "clean transcript ",
      });

      const result = await pending;
      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
      expect(result.pendingPersistence).toBeUndefined();
    });

    it("defers History persistence while a hands-free delay holds delivery", async () => {
      // CodeAnt Major: the delay is long enough for Incognito to flip, so the
      // write must stay on the stop path and re-read the preference after
      // delivery settles, exactly like simulated typing.
      const initial = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(initial.userPrefs ?? createDefaultPreferences()),
            handsFreeDelayMs: 2_000,
            incognitoModeEnabled: false,
          },
        },
        false,
      );
      const releaseRouting = deferred<{
        delivered: boolean;
        remote: boolean;
        deliveredText: string;
      }>();
      routeTranscriptOutputMock.mockImplementationOnce(
        () => releaseRouting.promise,
      );
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });

      const pending = new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );
      await vi.waitFor(() =>
        expect(routeTranscriptOutputMock).toHaveBeenCalledTimes(1),
      );
      expect(persistTranscriptNow).not.toHaveBeenCalled();

      releaseRouting.resolve({
        delivered: true,
        remote: false,
        deliveredText: "clean transcript ",
      });

      const result = await pending;
      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
      expect(result.pendingPersistence).toBeUndefined();
    });

    it("pins skipReview while the concurrent row is being written", async () => {
      // A review opened mid-delivery would persist an edited second row; the
      // routing call must carry skipReview so that cannot happen.
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });

      await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );

      const [routeArgs] = routeTranscriptOutputMock.mock.calls[0] ?? [];
      expect(routeArgs).toMatchObject({ skipReview: true });
    });

    it("keeps the serial path when review-before-insert is on", async () => {
      const state = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(state.userPrefs ?? createDefaultPreferences()),
            reviewBeforeInsert: true,
          },
        },
        false,
      );
      const persistTranscriptNow = vi.fn();

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );

      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
      expect(result.pendingPersistence).toBeUndefined();
      const [routeArgs] = routeTranscriptOutputMock.mock.calls[0] ?? [];
      expect(routeArgs).not.toMatchObject({ skipReview: true });
    });

    it("keeps the serial path when a remote target is paired", async () => {
      const state = getAppState();
      setAppState(
        {
          userPrefs: {
            ...(state.userPrefs ?? createDefaultPreferences()),
            remoteOutputEnabled: true,
            remoteTargetDeviceId: "device-1",
          },
        },
        false,
      );
      const persistTranscriptNow = vi.fn();

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );

      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
    });

    it("keeps the serial path when no persistence hook is provided", async () => {
      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
        }),
      );

      expect(result).toMatchObject({ historyOwner: "stop-path" });
      expect(result.pendingPersistence).toBeUndefined();
    });

    it("keeps the serial path when a receiver is paired during post-processing", async () => {
      // The gate re-reads preferences after the post-processing await rather
      // than trusting the values captured before it: a receiver paired while
      // the transcript was being polished must still take the serial path, so
      // the row records the remote delivery instead of racing it.
      const { postProcessTranscript } =
        await import("../actions/transcribe.actions");
      vi.mocked(postProcessTranscript).mockImplementationOnce(async () => {
        await Promise.resolve();
        const state = getAppState();
        setAppState(
          {
            userPrefs: {
              ...(state.userPrefs ?? createDefaultPreferences()),
              remoteOutputEnabled: true,
              remoteTargetDeviceId: "device-late",
            },
          },
          false,
        );
        return { transcript: "clean transcript", warnings: [], metadata: {} };
      });
      routeTranscriptOutputMock.mockResolvedValueOnce({
        delivered: true,
        remote: true,
        deliveredText: "clean transcript ",
      });
      const persistTranscriptNow = vi.fn();

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          rawTranscript: "raw transcript",
          persistTranscriptNow,
        }),
      );

      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        historyOwner: "stop-path",
        remoteStatus: "sent",
        remoteDeviceId: "device-late",
      });
    });

    it("attaches a delivery failure to the concurrent row", async () => {
      // Routing rejects after the row was already written concurrently. The
      // failure cannot ride on the original store call, so it must be appended
      // to the stored row once the write settles.
      const { appendTranscriptionWarnings } =
        await import("../actions/transcribe.actions");
      const appendMock = vi.mocked(appendTranscriptionWarnings);
      appendMock.mockClear();
      appendMock.mockResolvedValue(undefined);
      const persistTranscriptNow = vi.fn().mockResolvedValue({
        transcription: { id: "row-1" },
        wordCount: 2,
      });
      routeTranscriptOutputMock.mockRejectedValueOnce(
        new Error("paste failed"),
      );

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );

      expect(result).toMatchObject({ historyOwner: "concurrent" });
      await vi.waitFor(() =>
        expect(appendMock).toHaveBeenCalledWith("row-1", ["paste failed"]),
      );
    });

    it("never rejects the pending write when persistence itself fails", async () => {
      const persistTranscriptNow = vi
        .fn()
        .mockRejectedValue(new Error("disk full"));

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          processedTranscript: "clean transcript",
          persistTranscriptNow,
        }),
      );

      expect(result).toMatchObject({ historyOwner: "concurrent" });
      await expect(result.pendingPersistence).resolves.toEqual({
        transcription: null,
        wordCount: 0,
      });
    });

    it("does not persist concurrently when post-processing failed", async () => {
      // The failed row is still stored, but by the stop path: concurrent
      // persistence only starts on the delivery branch.
      const { postProcessTranscript } =
        await import("../actions/transcribe.actions");
      vi.mocked(postProcessTranscript).mockResolvedValueOnce({
        transcript: "raw text",
        warnings: [POST_PROCESS_ERROR_CATEGORY.quotaOrPayment],
        metadata: {
          postProcessFailed: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
        },
      });
      const persistTranscriptNow = vi.fn();

      const result = await new DictationStrategy().handleTranscript(
        createHandleTranscriptParams({
          rawTranscript: "raw text",
          toneId: "custom-tone",
          persistTranscriptNow,
        }),
      );

      expect(persistTranscriptNow).not.toHaveBeenCalled();
      expect(result).toMatchObject({ historyOwner: "stop-path" });
    });
  });

  it("uses the text inserted after review as the History transcript", async () => {
    routeTranscriptOutputMock.mockResolvedValueOnce({
      delivered: true,
      remote: false,
      deliveredText: "edited in the pill",
    });

    const args: HandleTranscriptParams = {
      rawTranscript: "raw transcript",
      processedTranscript: "clean transcript",
      toneId: null,
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    };
    const result = await new DictationStrategy().handleTranscript(args);

    expect(result).toMatchObject({
      transcript: "edited in the pill",
      sanitizedTranscript: "raw transcript",
    });
  });

  it("preserves the fallback transcript without inserting after post-processing fails", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "fallback raw text",
      warnings: [POST_PROCESS_ERROR_CATEGORY.quotaOrPayment],
      metadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });
    const { showToast } = await import("../actions/toast.actions");

    const args: HandleTranscriptParams = {
      rawTranscript: "fallback raw text",
      toneId: "custom-tone",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    };
    const result = await new DictationStrategy().handleTranscript(args);

    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      transcript: "fallback raw text",
      postProcessMetadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });
  });

  it("routes the original transcript when the provider reply was unusable", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "so um I went to the store",
      warnings: ["Post-processing returned an unusable response."],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
      },
    });
    const { showToast } = await import("../actions/toast.actions");
    vi.mocked(showToast).mockClear();

    await new DictationStrategy().handleTranscript({
      rawTranscript: "so um I went to the store",
      toneId: "custom-tone",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    } satisfies HandleTranscriptParams);

    expect(routeTranscriptOutputMock).toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("routes local fast-style output before post-process feedback is shown", async () => {
    // The strategy routes the local output; the root side effect shows feedback
    // only after the transcript's persistence outcome is known.
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "I went to the store",
      warnings: ["Fast local style applied instead of the LLM post-processor."],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });
    const { showToast } = await import("../actions/toast.actions");
    vi.mocked(showToast).mockClear();

    await new DictationStrategy().handleTranscript({
      rawTranscript: "I went to the store",
      toneId: "custom-tone",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    } satisfies HandleTranscriptParams);

    expect(routeTranscriptOutputMock).toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("routes final output without an arbitrary delay", async () => {
    const routed = deferred<void>();
    routeTranscriptOutputMock.mockImplementationOnce(async () => {
      routed.resolve();
      return {
        delivered: true,
        remote: false,
        deliveredText: "clean transcript ",
      };
    });
    const strategy = new DictationStrategy();
    const completion = strategy.handleTranscript(
      createHandleTranscriptParams({ processedTranscript: "clean transcript" }),
    );

    // A final transcript has no readiness event to wait for here. Routing it
    // must proceed in the same task rather than depend on an unexplained
    // fixed delay that slows every dictation and makes the outcome timer-led.
    await routed.promise;
    expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: "clean transcript " }),
      null,
      expect.any(Object),
    );
    await expect(completion).resolves.toMatchObject({
      transcript: "clean transcript",
    });
  });

  it("re-backlogs the new segment when the combined drain fails", async () => {
    const strategy = new DictationStrategy();
    const firstSegmentBacklogged = deferred<void>();
    const secondSegmentBacklogged = deferred<void>();

    const backlog: string[] = [];
    appendToDictationBacklogMock.mockImplementation((text: string) => {
      backlog.push(text);
      if (text === "alpha") {
        firstSegmentBacklogged.resolve();
      } else if (text === "beta") {
        secondSegmentBacklogged.resolve();
      }
    });
    hasDictationBacklogMock.mockImplementation(() => backlog.length > 0);

    // First segment: target not editable → backlogged.
    setTargetState("not_editable");
    strategy.handleInterimSegment("alpha");
    await firstSegmentBacklogged.promise;
    expect(backlog).toEqual(["alpha"]);

    // Second segment: target editable again but the combined drain fails.
    setTargetState("editable");
    drainDictationBacklogMock.mockResolvedValueOnce({
      delivered: false,
      copiedToClipboard: false,
    });
    strategy.handleInterimSegment("beta");
    await secondSegmentBacklogged.promise;

    // The failed delivery must not silently drop the newer segment.
    expect(backlog).toEqual(["alpha", "beta"]);
  });

  it("updates transcript to reviewed text when output routing returns edited text", async () => {
    const strategy = new DictationStrategy();
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "original text",
      warnings: [],
      metadata: {},
    } as never);
    routeTranscriptOutputMock.mockResolvedValueOnce({
      delivered: true,
      remote: false,
      deliveredText: "edited text",
    });

    const result = await strategy.handleTranscript({
      rawTranscript: "original text",
      toneId: null,
      currentApp: null,
    } as never);

    expect(result.transcript).toBe("edited text");
    expect(result.sanitizedTranscript).toBe("original text");
  });

  it("preserves the classified reason and provider metadata without showing feedback early", async () => {
    // The provider message for a retired Groq model names the model id and
    // both causes. The strategy preserves only the fixed category for History;
    // the root side effect shows feedback after the row's save result is known.
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "fallback raw text",
      warnings: [POST_PROCESS_ERROR_CATEGORY.provider],
      metadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.provider,
      },
    });

    const { showToast } = await import("../actions/toast.actions");

    const result = await new DictationStrategy().handleTranscript({
      rawTranscript: "fallback raw text",
      toneId: "custom-tone",
      currentApp: null,
    } as never);

    expect(showToast).not.toHaveBeenCalled();
    // The stored category is the constant itself. That no raw provider prose
    // (a retired model id, say) can become the persisted string is pinned
    // against the real classifier in post-process-error-category.test.ts;
    // this suite only sees the mocked constant.
    expect(result.postProcessMetadata).toMatchObject({
      postProcessFailed: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.provider,
    });
  });

  it("preserves a missing category for the shared feedback fallback", async () => {
    // A failure that never reached `recordPostProcessFailure` leaves the field
    // null. The shared feedback formatter supplies the localized default reason.
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "fallback raw text",
      warnings: [],
      metadata: { postProcessFailed: true, postProcessError: null },
    });

    const { showToast } = await import("../actions/toast.actions");

    const result = await new DictationStrategy().handleTranscript({
      rawTranscript: "fallback raw text",
      toneId: "custom-tone",
      currentApp: null,
    } as never);

    expect(showToast).not.toHaveBeenCalled();
    expect(result.postProcessMetadata.postProcessFailed).toBe(true);
    expect(result.postProcessMetadata.postProcessError).toBeNull();
  });

  it("blocks insertion and defers post-processing feedback until persistence", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "fallback raw text",
      warnings: [POST_PROCESS_ERROR_CATEGORY.quotaOrPayment],
      metadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    const { showToast } = await import("../actions/toast.actions");

    const strategy = new DictationStrategy();
    const result = await strategy.handleTranscript({
      rawTranscript: "fallback raw text",
      toneId: "custom-tone",
      currentApp: null,
    } as never);

    // Insertion is blocked: routeTranscriptOutput is NOT called
    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
    // The root side effect shows feedback after it knows whether the row saved.
    expect(showToast).not.toHaveBeenCalled();
    // Transcript is preserved for storage in history
    expect(result.transcript).toBe("fallback raw text");
    expect(result.postProcessMetadata.postProcessFailed).toBe(true);
  });

  it("blocks insertion when a provider edit batch is partial", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "complete raw transcript",
      warnings: [
        "Applied 1 of 2 post-processing edits; 1 could not be applied",
      ],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessEditFailed: true,
        postProcessEditFailureCount: 1,
      },
    });
    const { showToast } = await import("../actions/toast.actions");

    const result = await new DictationStrategy().handleTranscript({
      rawTranscript: "complete raw transcript",
      toneId: "custom-tone",
      currentApp: null,
    } as never);

    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
    // The strategy stays silent here: the History wording depends on whether
    // storage actually produced a row, which only the caller knows.
    expect(showToast).not.toHaveBeenCalled();
    expect(result.transcript).toBe("complete raw transcript");
    expect(result.postProcessMetadata.postProcessEditFailed).toBe(true);
  });

  it("drops in-flight interim paste work when cleanup runs while target probe is pending", async () => {
    const strategy = new DictationStrategy();
    const probeStarted = deferred<void>();
    const probeGate = deferred<"editable">();

    invokeMock.mockImplementation((command: string) => {
      if (command === "check_focused_paste_target") {
        probeStarted.resolve();
        return probeGate.promise;
      }
      return Promise.resolve(undefined);
    });

    strategy.handleInterimSegment("stale-interim-text");
    await probeStarted.promise;

    // Cleanup runs while probe is still waiting!
    await strategy.cleanup();

    // Now resolve the probe
    probeGate.resolve("editable");

    // Wait microtasks to let any queued work run
    await new Promise((r) => setTimeout(r, 10));

    // Must NOT have called routeTranscriptOutput or appendToDictationBacklog
    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("announces Polishing only when a post-processing path actually runs", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    const { sendPillStageText } = await import("../utils/overlay.utils");

    vi.mocked(sendPillStageText).mockClear();
    vi.mocked(postProcessTranscript).mockImplementationOnce((input) => {
      input.onPolishStart?.();
      return Promise.resolve({
        transcript: "polished output",
        warnings: [],
        metadata: { postProcessMode: "api" },
      });
    });

    const baseArgs: HandleTranscriptParams = {
      rawTranscript: "raw input",
      toneId: "default",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    };
    const strategy = new DictationStrategy();
    await strategy.handleTranscript(baseArgs);
    expect(sendPillStageText).toHaveBeenCalledWith("Polishing");

    // When the tone disables post-processing (Verbatim), Polishing must not be announced.
    produceAppState((draft) => {
      draft.toneById.verbatim = {
        ...draft.toneById.verbatim,
        shouldDisablePostProcessing: true,
      };
    });
    vi.mocked(sendPillStageText).mockClear();
    vi.mocked(postProcessTranscript).mockImplementationOnce((input) => {
      input.onPolishStart?.();
      return Promise.resolve({
        transcript: "raw input",
        warnings: [],
        metadata: { postProcessMode: "none" },
      });
    });

    await strategy.handleTranscript({
      ...baseArgs,
      toneId: "verbatim",
    });
    expect(sendPillStageText).not.toHaveBeenCalledWith("Polishing");

    // When no generation repository exists and applyFastLocalStyle returns null
    // (mode "none"), postProcessTranscript must not invoke onPolishStart.
    const actualTranscribeActions = await vi.importActual<
      typeof import("../actions/transcribe.actions")
    >("../actions/transcribe.actions");
    const repos = await import("../repos");
    const repoSpy = vi.spyOn(repos, "getGenerateTextRepo").mockReturnValueOnce({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: [],
    } as unknown as ReturnType<typeof repos.getGenerateTextRepo>);
    vi.mocked(sendPillStageText).mockClear();
    vi.mocked(postProcessTranscript).mockImplementationOnce((input) =>
      actualTranscribeActions.postProcessTranscript(input),
    );

    await strategy.handleTranscript({
      ...baseArgs,
      // Filler-only input causes applyFastLocalStyle to return null when no LLM repo exists.
      rawTranscript: "um uh er",
      toneId: "default",
    });
    repoSpy.mockRestore();
    expect(sendPillStageText).not.toHaveBeenCalledWith("Polishing");
  });

  it("announces Inserting when draining streaming backlog on finalize", async () => {
    const { sendPillStageText } = await import("../utils/overlay.utils");
    vi.mocked(sendPillStageText).mockClear();

    const strategy = new DictationStrategy();
    invokeMock.mockImplementation((command: string) => {
      if (command === "check_focused_paste_target") {
        return Promise.resolve("not_editable");
      }
      return Promise.resolve();
    });
    hasDictationBacklogMock.mockReturnValue(true);

    strategy.handleInterimSegment("first chunk");
    await new Promise((r) => setTimeout(r, 10));

    await strategy.handleTranscript({
      rawTranscript: "first chunk",
      toneId: "verbatim",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    });

    expect(sendPillStageText).toHaveBeenCalledWith("Inserting");
    expect(drainDictationBacklogMock).toHaveBeenCalled();
  });

  it("does not treat another take's backlog as its own pending work", () => {
    // Two takes can overlap, but only one owns the shared buffer. Polling for
    // someone else's text would queue drain attempts behind a barrier none of
    // them can help.
    const strategy = new DictationStrategy();
    hasDictationBacklogMock.mockReturnValue(true);
    ownsDictationBacklogMock.mockReturnValue(false);

    expect(strategy.hasPendingBacklog()).toBe(false);

    ownsDictationBacklogMock.mockReturnValue(true);
    expect(strategy.hasPendingBacklog()).toBe(true);
    ownsDictationBacklogMock.mockReturnValue(true);
    hasDictationBacklogMock.mockReturnValue(false);
  });

  it("does not park a cancelled take's text in the next take's backlog", async () => {
    // The slot is released at cancel time, so the next take can own the buffer
    // while this one is still finishing a paste. Its words must not surface in
    // that take's position in the field.
    const strategyAttribute = new DictationStrategy();
    strategyAttribute.setCancellationCheck(() => true);
    routeTranscriptOutputMock.mockResolvedValueOnce({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
    appendToDictationBacklogMock.mockClear();

    strategyAttribute.handleInterimSegment("words nobody wants");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(appendToDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("inserts nothing when the take was cancelled before delivery", async () => {
    const strategy = new DictationStrategy();
    strategy.setCancellationCheck(() => true);
    routeTranscriptOutputMock.mockClear();

    await strategy.handleTranscript({
      rawTranscript: "cancelled words",
      toneId: "default",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16_000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    });

    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
  });

  it("draws no label when the take outlived its own recording", async () => {
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    const { sendPillStageText } = await import("../utils/overlay.utils");
    vi.mocked(sendPillStageText).mockClear();
    vi.mocked(postProcessTranscript).mockImplementationOnce((input) => {
      input.onPolishStart?.();
      return Promise.resolve({
        transcript: "polished output",
        warnings: [],
        metadata: { postProcessMode: "api" },
      });
    });

    const strategy = new DictationStrategy();
    // The surface marks a take detached when it releases the pill at stop; a
    // recording may already own the pill by the time the label is drawn.
    strategy.markDetached();
    await strategy.handleTranscript({
      rawTranscript: "um uh er spoken words",
      toneId: "default",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16_000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    });

    // The pill renders stage text inside its loading presentation, which this
    // take gave up at stop: a label would be invisible, or worse, land on the
    // recording that took the pill over.
    expect(sendPillStageText).not.toHaveBeenCalled();
  });

  it("does not claim the backlog when the take was cancelled before the drain", async () => {
    // The slot is released at cancel time, so the next take can own the buffer
    // while this finalize is still queued. Claiming here would clear that
    // take's undelivered text and take its lease.
    claimDictationBacklogMock.mockClear();
    drainDictationBacklogMock.mockClear();

    const strategy = new DictationStrategy();
    invokeMock.mockImplementation((command: string) => {
      if (command === "check_focused_paste_target") {
        return Promise.resolve("not_editable");
      }
      return Promise.resolve();
    });
    hasDictationBacklogMock.mockReturnValue(true);
    strategy.setCancellationCheck(() => true);

    strategy.handleInterimSegment("first chunk");
    await new Promise((r) => setTimeout(r, 10));

    await strategy.handleTranscript({
      rawTranscript: "first chunk",
      toneId: "verbatim",
      a11yInfo: null,
      currentApp: null,
      loadingToken: null,
      audio: { samples: [], sampleRate: 16000 },
      transcriptionMetadata: {},
      transcriptionWarnings: [],
    });

    expect(claimDictationBacklogMock).not.toHaveBeenCalled();
    expect(drainDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("stops an interim paste cancelled while the target probe is pending", async () => {
    // A detached take's generation is frozen until its finalization ends, so a
    // cancel that lands during the probe cannot be seen by the generation check.
    const probeStarted = deferred<true>();
    const probeGate = deferred<"editable">();
    invokeMock.mockImplementation((command: string) => {
      if (command === "check_focused_paste_target") {
        probeStarted.resolve(true);
        return probeGate.promise;
      }
      return Promise.resolve();
    });
    routeTranscriptOutputMock.mockClear();
    const strategy = new DictationStrategy();
    let cancelled = false;
    strategy.setCancellationCheck(() => cancelled);
    strategy.markDetached();

    strategy.handleInterimSegment("words the user withdrew");
    await probeStarted.promise;

    cancelled = true;
    probeGate.resolve("editable");
    await new Promise((r) => setTimeout(r, 10));

    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
  });

  it("does not drain the backlog for a poll cancelled while the probe was pending", async () => {
    // A detached take keeps its backlog lease and its generation until its
    // finalize ends, so neither check above can see a cancel that lands during
    // the probe. Draining then pastes the text the user withdrew.
    const probeStarted = deferred<true>();
    const probeGate = deferred<"editable">();
    invokeMock.mockImplementation((command: string) => {
      if (command === "check_focused_paste_target") {
        probeStarted.resolve(true);
        return probeGate.promise;
      }
      return Promise.resolve();
    });
    hasDictationBacklogMock.mockReturnValue(true);
    drainDictationBacklogMock.mockClear();
    const strategy = new DictationStrategy();
    let cancelled = false;
    strategy.setCancellationCheck(() => cancelled);
    strategy.markDetached();

    const polled = strategy.checkAndDrainBacklog();
    await probeStarted.promise;

    cancelled = true;
    probeGate.resolve("editable");
    await polled;

    expect(drainDictationBacklogMock).not.toHaveBeenCalled();
  });

  it("drains the backlog for a poll that is not cancelled", async () => {
    // The control for the case above: the same poll, without a cancel, still
    // reaches the drain.
    hasDictationBacklogMock.mockReturnValue(true);
    drainDictationBacklogMock.mockClear();
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(
        command === "check_focused_paste_target" ? "editable" : undefined,
      ),
    );
    const strategy = new DictationStrategy();
    strategy.markDetached();

    await strategy.checkAndDrainBacklog();

    expect(drainDictationBacklogMock).toHaveBeenCalledTimes(1);
  });

  it("hands the router the take's cancellation and label rules", async () => {
    // The router waits (review, hands-free delay) after the checks this class
    // makes and writes the Inserting label itself, so both rules have to travel
    // with the request rather than being re-derived there.
    routeTranscriptOutputMock.mockClear();
    const strategy = new DictationStrategy();
    let cancelled = false;
    strategy.setCancellationCheck(() => cancelled);
    strategy.markDetached();

    await strategy.handleTranscript(
      createHandleTranscriptParams({
        processedTranscript: "some spoken words",
      }),
    );

    const args = routeTranscriptOutputMock.mock.calls[0]?.[0] as {
      isCancelled?: () => boolean;
      suppressProgressLabel?: boolean;
    };
    expect(args.suppressProgressLabel).toBe(true);
    expect(args.isCancelled?.()).toBe(false);
    cancelled = true;
    expect(args.isCancelled?.()).toBe(true);
  });

  it("does not paste an interim segment past an earlier utterance's delivery", async () => {
    // Two recordings can overlap: the stop releases the pill as soon as the
    // microphone is free, so this take may already be streaming while the
    // previous transcript is still being produced. Its words must not land in
    // the field before the earlier utterance's text does.
    seedState();
    setTargetState("editable");
    const strategy = new DictationStrategy();
    const previousDelivery = deferred<void>();
    strategy.adoptDeliveryBarrier(previousDelivery.promise);

    invokeMock.mockClear();
    strategy.handleInterimSegment("later words");
    await Promise.resolve();
    await Promise.resolve();
    // The focus probe is the step right after the barrier, so asserting only on
    // the routed text would pass while the segment was already on its way.
    expect(invokeMock).not.toHaveBeenCalledWith("check_focused_paste_target");
    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();

    previousDelivery.resolve();
    await vi.waitFor(() => {
      expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
        expect.objectContaining({ text: "later words " }),
        null,
        expect.any(Object),
      );
    });
  });

  it("does not paste a final bulk transcript past an earlier delivery", async () => {
    // The final insert is the one that ends an utterance, and it goes straight
    // to the router rather than through the paste queue. An earlier take can
    // still be typing when this one's slot opens, so the wait belongs here too:
    // without it the newer words land in front of the older ones.
    seedState();
    setTargetState("editable");
    const strategy = new DictationStrategy();
    const previousDelivery = deferred<void>();
    strategy.adoptDeliveryBarrier(previousDelivery.promise);

    const finished = strategy.handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "later utterance",
        processedTranscript: "later utterance",
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();

    previousDelivery.resolve();
    await finished;
    expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("later utterance"),
      }),
      null,
      expect.any(Object),
    );
  });

  it("keeps a cancelled final insert from landing after the barrier", async () => {
    // The wait is what a cancel can arrive during, so the cancellation check has
    // to be made after it, not before.
    seedState();
    setTargetState("editable");
    const strategy = new DictationStrategy();
    const previousDelivery = deferred<void>();
    strategy.adoptDeliveryBarrier(previousDelivery.promise);
    let cancelled = false;
    strategy.setCancellationCheck(() => cancelled);

    const finished = strategy.handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "cancelled utterance",
        processedTranscript: "cancelled utterance",
      }),
    );
    cancelled = true;
    previousDelivery.resolve();
    await finished;

    expect(routeTranscriptOutputMock).not.toHaveBeenCalled();
  });

  it("sanitizes the final transcript in the language the take recorded", async () => {
    // Spoken commands are English-only today, so the same words in the same
    // transcript sanitize differently depending on the language. The live
    // preference is English here and the take recorded Spanish: a detached take
    // can finish after the user picked the next recording's language, and the
    // words it holds were transcribed in the one it captured.
    seedState();
    setTargetState("editable");

    const english = await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "alpha new line beta",
        processedTranscript: "alpha new line beta",
      }),
    );
    expect(english.sanitizedTranscript).toContain("\n");

    const spanish = await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "alpha new line beta",
        processedTranscript: "alpha new line beta",
        languageCode: "es",
      }),
    );
    expect(spanish.sanitizedTranscript).not.toContain("\n");
    expect(spanish.sanitizedTranscript).toContain("new line");
  });

  it("hands post processing the language the take recorded", async () => {
    // The English-only local gate and the language-specific rules read the
    // language they are given. A take that finishes after the preference moved
    // must still be gated and styled as the language it was transcribed in.
    seedState();
    setTargetState("editable");
    const { postProcessTranscript } =
      await import("../actions/transcribe.actions");
    vi.mocked(postProcessTranscript).mockResolvedValueOnce({
      transcript: "hola mundo",
      metadata: {},
      warnings: [],
    });
    produceAppState((draft) => {
      draft.dictationLanguageOverride = "en-US";
    });

    await new DictationStrategy().handleTranscript(
      createHandleTranscriptParams({
        rawTranscript: "hola mundo",
        languageCode: "es",
      }),
    );

    expect(postProcessTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ dictationLanguage: "es" }),
    );
  });

  it("pastes immediately when no earlier utterance is still delivering", async () => {
    // The barrier is not a scheduling delay: a strategy without a predecessor
    // keeps the behaviour it had before the split.
    seedState();
    setTargetState("editable");
    const strategy = new DictationStrategy();
    strategy.adoptDeliveryBarrier(Promise.resolve());

    strategy.handleInterimSegment("first words");
    await vi.waitFor(() => {
      expect(routeTranscriptOutputMock).toHaveBeenCalledWith(
        expect.objectContaining({ text: "first words " }),
        null,
        expect.any(Object),
      );
    });
  });
});
