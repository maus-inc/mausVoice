import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The pill's text-only loading style draws nothing without a stage label, so
// the stop path must label the pill "Finalizing audio" before it enters the
// loading phase. The helper that sends the loading phase is defined earlier in
// the file than the callback that labels the pill, so the check follows the
// call chain inside each function body rather than comparing file offsets:
//
//   stopRecording  --labels "Finalizing audio", then calls-->  beginDictationTake()
//   beginDictationTake  --awaits-->  captureStopRecordingInfo()
//   captureStopRecordingInfo  --sends-->  sendPhaseToPill("loading")
const source = readFileSync(
  new URL("./DictationSideEffects.tsx", import.meta.url),
  "utf8",
);

const bodyBetween = (startMarker: string, endMarker: string): string => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    throw new Error(`Missing marker: ${startMarker} / ${endMarker}`);
  }
  return source.slice(start, end);
};

const stopRecordingBody = () =>
  bodyBetween(
    "const stopRecording = useCallback(",
    "const startUserRecordingTimers",
  );
const captureStopForTakeBody = () =>
  bodyBetween(
    "const captureStopForTake = useCallback(",
    "const beginDictationTake =",
  );
const beginDictationTakeBody = () =>
  bodyBetween(
    "const beginDictationTake =",
    "const stopRecording = useCallback(",
  );
const runDictationTakeBody = () =>
  bodyBetween(
    "const runDictationTake = useCallback(",
    "const reportStopOutcome = useCallback(",
  );
const finalizeCapturedTakeBody = () =>
  bodyBetween(
    "const finalizeCapturedTake = useCallback(",
    "const runDictationTake = useCallback(",
  );
const captureBody = () =>
  bodyBetween(
    "const captureStopRecordingInfo = useCallback(",
    "const processFinalizedRecording",
  );

const retireRecordingSurfaceBody = () =>
  bodyBetween(
    "const retireRecordingSurface = useCallback(",
    "const captureStopForTake = useCallback(",
  );

const abortRecordingBody = () =>
  bodyBetween(
    "const abortRecording = useCallback(",
    "const captureStopRecordingInfo = useCallback(",
  );

const discardAgentTurnBody = () =>
  bodyBetween(
    "const discardAgentTurn = useCallback(",
    "const retireRecordingSurface = useCallback(",
  );
const publishIdleBody = () =>
  bodyBetween(
    "const publishIdle = useCallback(",
    "const releaseStopGate = useCallback(",
  );
const releaseStopGateBody = () =>
  bodyBetween(
    "const releaseStopGate = useCallback(",
    "// Phase-reconciliation heartbeat",
  );
const startRecordingBody = () =>
  bodyBetween(
    "const startRecording = useCallback(",
    "const startDictationRecording = useCallback(",
  );
const startDictationRecordingBody = () =>
  bodyBetween(
    "const startDictationRecording = useCallback(",
    "const stopDictationRecording = useCallback(",
  );

/**
 * The idle phase is the one signal that tells the user the pill is ready, and
 * the stop gate is the only thing that may hold it back. These checks pin the
 * wiring rather than the behaviour: the behaviour is covered from the outside in
 * `DictationSideEffects.idle-handoff.test.ts`, and this is what stops a new
 * finalization path from going around it.
 */
describe("idle phase publication", () => {
  it("sends idle from exactly one place", () => {
    // Every extra call site is a path that can publish an idle the stop gate has
    // not approved, which is the defect this guards against. Patching one of
    // them was never the fix.
    const occurrences = source.match(/sendPhaseToPill\("idle"\)/g) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(publishIdleBody()).toContain('sendPhaseToPill("idle")');
  });

  it("asks the stop gate before it publishes", () => {
    expect(publishIdleBody()).toContain("requestIdle()");
    expect(publishIdleBody()).toContain('=== "defer"');
  });

  it("opens the gate before it publishes the owed idle", () => {
    const body = releaseStopGateBody();
    // The order is the fix: a phase that reaches the pill first would invite a
    // click the app still refuses.
    expect(body.indexOf(".release()")).toBeGreaterThanOrEqual(0);
    expect(body.indexOf(".release()")).toBeLessThan(
      body.indexOf("publishIdle()"),
    );
  });

  it("publishes the abort's idle only after the native stop has settled", () => {
    // The abort used to publish idle first, so a click on the idle pill could
    // begin a recording while `stop_recording` was still in flight. The idle is
    // last, and it is still published: leaving it out of the abort path strands
    // a deferred idle the gate release will never pay.
    const body = abortRecordingBody();
    const idle = body.indexOf("await publishIdle()");
    const stopNative = body.indexOf("await stopNative");
    const strategyCleanup = body.indexOf("await strategyCleanup");
    expect(idle).toBeGreaterThanOrEqual(0);
    // Both waits have to exist before they can be compared: an `indexOf` of -1
    // would satisfy every ordering assertion below while the teardown it names
    // was gone.
    expect(stopNative).toBeGreaterThanOrEqual(0);
    expect(strategyCleanup).toBeGreaterThanOrEqual(0);
    expect(idle).toBeGreaterThan(stopNative);
    expect(idle).toBeGreaterThan(strategyCleanup);
  });

  it("publishes the abort's idle only while the abort still owns the operation", () => {
    // The abort gives up its operation before it waits for `stop_recording`, so a
    // start can be admitted during that wait -- the gate is not held and no take
    // is active. Publishing idle afterwards would paint a ready pill over a live
    // microphone, and the press it invites is refused by the start guard.
    const body = abortRecordingBody();
    const capture = body.indexOf(
      "const operationAtAbort = recordingOperationRef.current;",
    );
    const idle = body.indexOf("await publishIdle()");
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(idle).toBeGreaterThan(capture);
    // The decision itself is `shouldAbortPublishIdle`, whose "stands down when a
    // newer recording took the pill" case drives it with a newer operation.
    expect(body).toContain("shouldAbortPublishIdle({");
    expect(body).toContain("operationAtAbort,");
  });

  it("gives back an agent turn that produced nothing", () => {
    // The stop used to end with `abortRecording` for any result that said
    // shouldContinue: false. Agent mode keeps its session on purpose, so that
    // teardown has to be asked for explicitly or the mode stays selected and
    // ordinary dictation is refused until the panel is closed.
    const body = stopRecordingBody();
    expect(body).toContain("if (!shouldContinue) discardAgentTurn();");
    const discard = discardAgentTurnBody();
    expect(discard).toContain("clearRecordingState()");
    expect(discard).toContain("session?.cleanup()");
    expect(discard).toContain("strategy?.cleanup()");
  });

  it("rechecks the recording after the provider startup wait", () => {
    // The startup promise settles normally after an abort, so the check before
    // it cannot see one: without the second check the stop builds a take with
    // `cancelled: false`, reserves a delivery slot, and runs it on a session the
    // abort already tore down.
    // The wait and the recheck live in `startupCancelledTake`; the stop has to
    // still route through it before it builds anything.
    const allow = bodyBetween(
      "const startupCancelledTake = async (",
      "const readOpeningTakeState = (",
    );
    const wait = allow.indexOf("await pending?.promise");
    const recheck = allow.indexOf("if (isStillLive()) return false;");
    expect(wait).toBeGreaterThanOrEqual(0);
    expect(recheck).toBeGreaterThan(wait);
    // The await is unconditional. Returning early when no start is pending left
    // the microtask boundary between the capture's liveness check and
    // `reserve()` unguarded, and an abort queued behind it cleared the refs the
    // take was about to be built from.
    expect(allow).not.toContain("if (!pending) return false;");

    const body = beginDictationTakeBody();
    const refusal = body.indexOf("if (await startupCancelledTake(");
    const take = body.indexOf("const take: DictationTake = {");
    expect(refusal).toBeGreaterThanOrEqual(0);
    expect(take).toBeGreaterThan(refusal);
  });

  it("routes unavailable live startup through captured-audio retry preservation", () => {
    const begin = beginDictationTakeBody();
    const startupWait = begin.indexOf("await startupCancelledTake(");
    const unavailableRead = begin.indexOf(
      "const liveProviderUnavailable = liveProviderUnavailableRef.current;",
    );
    const take = begin.indexOf("const take: DictationTake = {");
    expect(unavailableRead).toBeGreaterThan(startupWait);
    expect(take).toBeGreaterThan(unavailableRead);
    expect(begin.slice(take)).toContain("liveProviderUnavailable,");

    const finalize = finalizeCapturedTakeBody();
    const unavailableBranch = finalize.indexOf(
      'if (\n        recordingSessionKind === "live-streaming" &&\n        take.liveProviderUnavailable\n      ) {',
    );
    const preserve = finalize.indexOf(
      "await preserveFailedRecording(undefined)",
      unavailableBranch,
    );
    const providerFinalize = finalize.indexOf(
      "finalizeTakeTranscription(take)",
      unavailableBranch,
    );
    expect(unavailableBranch).toBeGreaterThanOrEqual(0);
    expect(finalize).toContain("audio,");
    expect(finalize).toContain(
      "liveProviderUnavailable: take.liveProviderUnavailable",
    );
    expect(preserve).toBeGreaterThan(unavailableBranch);
    expect(providerFinalize).toBeGreaterThan(preserve);
    expect(source).toContain("liveProviderUnavailableRef.current = true;");
  });

  it("keeps the stop gate as the only stopping flag", () => {
    // Two flags is how the pill's phase and the start guard drifted apart.
    expect(source).not.toContain("isStoppingRef");
  });
});

describe("voice take ownership", () => {
  it("drops the ownership flag when the take stops", () => {
    const body = beginDictationTakeBody();
    expect(body).toContain("claimVoiceTakeForStop(takeVoiceActivatedRef)");
    // Reading the flag without clearing it leaves a halt from a retiring worker
    // able to cut the next manual take.
    expect(body).not.toContain("takeVoiceActivatedRef.current");
  });
});

describe("stop path pill ordering", () => {
  it("labels 'Finalizing audio' before the stop hands the take off", () => {
    const body = stopRecordingBody();
    const label = body.indexOf('defaultMessage: "Finalizing audio"');
    const chain = body.indexOf("runDictationStop<");
    expect(label).toBeGreaterThanOrEqual(0);
    expect(chain).toBeGreaterThan(label);
  });

  it("routes the stop through beginDictationTake", () => {
    // Removing this call would leave the loading phase unreachable from the
    // stop path, which the test below would not catch on its own.
    expect(beginDictationTakeBody()).toContain("await captureStopForTake()");
    expect(captureStopForTakeBody()).toContain(
      "await captureStopRecordingInfo()",
    );
    expect(stopRecordingBody()).toContain("beginTake: beginDictationTake");
  });

  it("sends the loading phase from captureStopRecordingInfo", () => {
    expect(captureBody()).toContain('sendPhaseToPill("loading")');
  });

  it("keeps the loading acknowledgement off the handoff path", () => {
    // The handoff is the microphone becoming free. Waiting for `set_phase` to
    // acknowledge here put an IPC round trip in front of the gate release, so
    // the label is dispatched and not awaited; the ordering is safe because the
    // only phase that can follow it is the idle, and the idle is issued by the
    // gate release below.
    const body = captureBody();
    // The phase write is not one of the promises the handoff waits on.
    expect(body).not.toMatch(/Promise\.all\(\[[^\]]*sendPhaseToPill/s);
    // Dispatched as a plain call: `sendPhaseToPill` guards its whole body and
    // cannot reject, so a `.catch` here would be unreachable and a `void` would
    // be a `typescript:S3735`.
    expect(body).toContain('sendPhaseToPill("loading");');
    expect(body).not.toContain('sendPhaseToPill("loading").catch(');
    expect(body).not.toContain('await sendPhaseToPill("loading")');
    // The native stop is recorded when it resolves, not after the label. Both
    // markers must be present first: removing the trace call would otherwise
    // leave an `indexOf` of -1 that still passes the comparison.
    const recorded = body.indexOf('record("native-stopped")');
    const awaited = body.indexOf("const outAudio = await stopped");
    expect(recorded).toBeGreaterThanOrEqual(0);
    expect(awaited).toBeGreaterThanOrEqual(0);
    expect(recorded).toBeLessThan(awaited);
  });
});

/**
 * The start's own ordering. The pill is idle until something tells it
 * otherwise, and under the default while-active visibility that means it is not
 * on screen at all, so a press that is being prepared looks identical to one
 * that was ignored.
 */
describe("start path pill ordering", () => {
  it("announces the start before the microphone is asked to open", () => {
    const body = startRecordingBody();
    const label = body.indexOf('defaultMessage: "Starting"');
    const announce = body.indexOf('sendPhaseToPill("loading")');
    const preCapture = body.indexOf("await runPreCaptureSetup(session)");
    const opened = body.indexOf("commitNativeStart(nativeStartOwnerRef");
    const recording = body.indexOf('"recording"');
    expect(label).toBeGreaterThanOrEqual(0);
    expect(announce).toBeGreaterThanOrEqual(0);
    // Both waits have to exist before they can be compared: an `indexOf` of -1
    // would satisfy every ordering assertion below while the step it names was
    // gone.
    expect(preCapture).toBeGreaterThanOrEqual(0);
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(recording).toBeGreaterThanOrEqual(0);
    // The label is stored before the phase draws it, as it is at stop.
    expect(label).toBeLessThan(announce);
    expect(announce).toBeLessThan(preCapture);
    // The recording phase replaces the start phase, never the other way round,
    // and it waits for capture to open: the device-open window is the press
    // being prepared, not a recording.
    expect(recording).toBeGreaterThan(preCapture);
    expect(recording).toBeGreaterThan(opened);
  });

  it("leaves a captured take's session to its own finalize", () => {
    // The stale branch runs after `onRecordingStart`, which is where a local
    // model download happens. A stop during it hands the session to a take, and
    // cleaning the session up there aborts that take's request scope, so the
    // transcript the user is waiting for comes back discarded.
    const body = startRecordingBody();
    const staleStart = body.indexOf("await startedSession.onRecordingStart(");
    const timers = body.indexOf("replayStartupAudio()", staleStart);
    expect(staleStart).toBeGreaterThanOrEqual(0);
    expect(timers).toBeGreaterThan(staleStart);
    const staleBranch = body.slice(staleStart, timers);
    expect(staleBranch).toContain("!isCurrentStart()");
    expect(staleBranch).not.toContain("cleanupStartedSession()");
  });

  it("cancels a stop that lands before the start reserves its capture", () => {
    // A press during preparation has no audio behind it and no stop command to
    // address. Taking it as a take would finalize empty audio and publish idle
    // from the detached path. A stop after the reservation is a real take on
    // purpose: the device may already be open, and its audio is kept.
    const body = captureStopForTakeBody();
    const liveness = body.indexOf("hasLiveNativeRecording()");
    const stop = body.indexOf("await captureStopRecordingInfo()");
    expect(liveness).toBeGreaterThanOrEqual(0);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(liveness).toBeLessThan(stop);
  });

  it("reconciles the newest issued phase, not only idle", () => {
    // The heartbeat used to re-send idle alone, so a recording whose phase
    // write failed twice left the pill idle for the whole take.
    const heartbeat = bodyBetween(
      "// Phase-reconciliation heartbeat",
      "useDictationBacklogDrain(strategyRef",
    );
    expect(heartbeat).toContain("resolveHeartbeatPhase({");
    expect(heartbeat).toContain("getLastIssued()");
    expect(heartbeat).toContain("isSettled()");
    expect(heartbeat).toContain("isInFlight()");
    expect(heartbeat).toContain("sendPhaseToPill(phase)");
  });
});

/**
 * The stop is split at the point the microphone becomes free. These checks pin
 * the split itself, because the ordering it produces cannot be observed from a
 * unit test that models the surface: a take that retired the surface before the
 * gate opened would look identical from the outside until a click was lost.
 */
describe("detached finalize", () => {
  it("leaves the stop's ordering to one implementation", () => {
    // The branch that used to live here -- retire, idle, release, hand off --
    // runs in `runDictationStop`, which `dictation-stop-runner.test.ts` executes
    // with controlled capture and finalize promises. What is pinned here is that
    // the component does not keep a second copy of it: a component that branched
    // on `take.detached` again would be free to get the order wrong.
    const body = stopRecordingBody();
    expect(body).toContain("runDictationStop<");
    expect(body).not.toContain("take.detached");
    expect(body).not.toContain("releaseStopGate()");
    // The gate pair the ordering needs is handed over, not called early.
    expect(body).toContain("releaseGate: releaseStopGate");
    expect(body).toContain("publishIdle,");
  });

  it("seals the live intake only after the provider startup wait", () => {
    // The seal compares the audio native stop retained against what the
    // provider received, and fills a short missing tail from that waveform. A
    // start that is still opening has not replayed the chunks this recording
    // buffered, so the offset it would read is stale: sealing first forwards
    // audio into a sink that is not installed and then replays it again.
    const begin = beginDictationTakeBody();
    const wait = begin.indexOf("await startupCancelledTake(");
    const seal = begin.indexOf("captured.sealLiveAudio()");
    expect(wait).toBeGreaterThanOrEqual(0);
    expect(seal).toBeGreaterThanOrEqual(0);
    expect(seal).toBeGreaterThan(wait);

    // The capture hands the seal back instead of running it.
    const capture = captureStopForTakeBody();
    expect(capture).toContain("const sealLiveAudio = (): boolean =>");
    expect(capture).toContain("sealLiveAudio,");
  });

  it("keeps a take registered until its typing has settled", () => {
    // A cancel that arrives while a timed-out take is still typing has to find
    // that take: it is the only thing that can send `cancel_typing` at the
    // session doing the typing. Removing it before the settle leaves the cancel
    // path with nothing to reach.
    const body = runDictationTakeBody();
    const settle = body.indexOf("await settleBeforeRelease(res.settles)");
    const release = body.indexOf("take.slot.release()");
    const removal = body.indexOf("takeRegistryRef.current.remove(take)");
    expect(settle).toBeGreaterThanOrEqual(0);
    expect(removal).toBeGreaterThan(release);
  });

  it("gives the delivery back even when the take fails", () => {
    const body = runDictationTakeBody();
    const barrier = body.indexOf("await take.slot.barrier");
    const release = body.indexOf("take.slot.release()");
    expect(barrier).toBeGreaterThanOrEqual(0);
    expect(release).toBeGreaterThan(barrier);
    // The release lives in `finally`, so one failed utterance cannot wedge the
    // queue behind a promise nobody resolves.
    expect(body.slice(body.indexOf("} finally {"))).toContain(
      "take.slot.release()",
    );
  });

  it("bounds the focus context a take waits for before it delivers", () => {
    // The lookups behind the stop's context walk another app's accessibility
    // tree. Nothing about the transcript needs the answer, and a take that waits
    // on a stalled one holds the slot every later take's insert is queued
    // behind, so the wait is bounded and the take goes on without it.
    const body = finalizeCapturedTakeBody();
    expect(body).toContain("await withTimeout(");
    expect(body).toContain("STOP_CONTEXT_TIMEOUT_MS");
    expect(body).toContain('"stop context"');
    expect(body).toContain("continuing without focus context");
  });

  it("reads nothing from the recording surface after the handoff", () => {
    // Every value the finalize path needs is captured by the take. Re-reading a
    // ref here is how the previous transcript would be attributed to the take
    // that started while it was being produced.
    for (const body of [finalizeCapturedTakeBody(), runDictationTakeBody()]) {
      expect(body).not.toContain("sessionRef.current");
      expect(body).not.toContain("strategyRef.current");
      expect(body).not.toContain("utteranceTonesRef.current");
      expect(body).not.toContain("pipelineTraceRef.current");
    }
  });

  it("reserves this take's place in the delivery order before the gate opens", () => {
    const body = beginDictationTakeBody();
    expect(body).toContain("deliveryQueueRef.current.reserve()");
  });

  it("lets every cancel control reach a take that is still finalizing", () => {
    // The pill is idle while the transcript is produced, so the shortcut has no
    // recording left to abort. Without this, the words the user cancelled would
    // still be inserted.
    const handler = bodyBetween(
      "const cancelDictationNow = useCallback(",
      "    [abortRecording, cancelInFlightTakes, cancelTakesOfUtterance],",
    );
    expect(handler).toContain("cancelInFlightTakes()");
    expect(handler).toContain("activeRecordingMode !== null");

    // Cancelling the take is not enough for text that is already being typed:
    // that is a native session of its own.
    expect(
      bodyBetween(
        "const stopNativeTyping = useCallback(",
        "const cancelInFlightTakes = useCallback(",
      ),
    ).toContain('invoke("cancel_typing")');
    expect(
      bodyBetween(
        "const cancelInFlightTakes = useCallback(",
        "const cancelTakesOfUtterance = useCallback(",
      ),
    ).toContain("stopNativeTyping()");

    // The second press, the toast confirmation and the native cancel all share
    // that handler; a path that only called `abortRecording` would miss the
    // take entirely.
    const prompt = bodyBetween(
      "const promptCancelTranscription = useCallback(",
      "}, [cancelPromptedWork, openCancelPrompt]);",
    );
    expect(prompt).toContain("cancelPromptedWork()");
    // The prompt outlives the recording it was opened for, so confirming it
    // goes through the ownership check rather than straight to the cancel.
    expect(
      bodyBetween(
        "useToastAction(async (payload) => {",
        'useTauriListen<void>("on-click-dictate"',
      ),
    ).toContain("cancelPromptedWork()");
    expect(
      bodyBetween(
        'useTauriListen<void>("cancel-dictation"',
        'useTauriListen<void>("pause-dictation"',
      ),
    ).toContain("cancelDictationNow()");
    // And the shortcut has to be enabled for exactly the window in which a take
    // outlives its recording, or none of the above can be reached.
    expect(
      bodyBetween("useHotkeyFire({", "onFire: promptCancelTranscription,"),
    ).toContain("unfinishedTakeCount === 0");
  });

  it("confirms a cancel prompt only for the work that opened it", () => {
    // The prompt lives for five seconds, which is long enough for the pill to
    // go idle and the user to start the next recording. A confirmation that
    // asked what was live now would cancel that new recording instead.
    const body = bodyBetween(
      "const cancelPromptedWork = useCallback(",
      "const openCancelPrompt = useCallback(",
    );
    const ownership = body.indexOf("openedAt !== utteranceRef.current");
    const cancel = body.indexOf(
      "void cancelDictationNow({ utterance: openedAt })",
    );
    expect(ownership).toBeGreaterThanOrEqual(0);
    expect(cancel).toBeGreaterThan(ownership);

    // The prompt records the utterance it belongs to when it opens, and forgets
    // it when the prompt is gone.
    expect(
      bodyBetween(
        "const openCancelPrompt = useCallback(",
        "const promptCancelTranscription = useCallback(",
      ),
    ).toContain("cancelPromptUtteranceRef.current = utteranceRef.current");
    expect(
      bodyBetween("const clearCancelPromptTimer = useCallback(", "}, []);"),
    ).toContain("cancelPromptUtteranceRef.current = null");

    // A press about newer work closes the stale prompt and opens its own,
    // rather than being spent on the work the old prompt belonged to.
    const prompt = bodyBetween(
      "const promptCancelTranscription = useCallback(",
      "}, [cancelPromptedWork, openCancelPrompt]);",
    );
    expect(prompt).toContain("if (!stillTheSameWork) openCancelPrompt();");
  });

  it("does not record a suppressed click as accepted", () => {
    // The debounce window drops a repeat press. The trace is what a missing
    // click is read from afterwards, so a dropped press has to say so.
    const body = bodyBetween(
      'useTauriListen<void>("on-click-dictate", () => {',
      'useTauriListen<void>("on-click-agent-talk"',
    );
    expect(body).toContain(
      'toggled ? "pill-click-accepted" : "pill-click-suppressed"',
    );
    expect(body).toContain('startsRecording ? "start" : "stop"');
  });

  it("closes delivery before giving a timed-out take's slot back", () => {
    // The settle wait is bounded, so a hung handler can still be typing when the
    // slot is released. Closing delivery first is what keeps the next take's
    // words from interleaving with these.
    const body = runDictationTakeBody();
    const wait = body.indexOf("await settleBeforeRelease(res.settles)");
    const flag = body.indexOf("take.deliveryClosed = true");
    const release = body.indexOf("take.slot.release()");
    expect(flag).toBeGreaterThan(wait);
    expect(release).toBeGreaterThan(flag);
  });

  it("keeps a late take's transcript out of the field but not out of History", () => {
    // Closing delivery is not a cancel: the user never asked for these words to
    // be dropped, and a transcript that arrived too late to be typed is still
    // one they spoke. Delivery reads both flags; the History gate reads only the
    // user's cancel, so the row is still written.
    const begin = beginDictationTakeBody();
    expect(begin).toContain("take.cancelled ||");
    expect(begin).toContain("take.deliveryClosed ||");
    expect(finalizeCapturedTakeBody()).toContain(
      "isCancelled: () => take.cancelled,",
    );
  });

  it("stops delivery when local data is cleared after the take was captured", () => {
    // A detached take is not aborted by the clear, and the local insert path
    // types into the focused field without consulting the write gate the remote
    // branch uses. Without this the words the user just erased still land.
    const begin = beginDictationTakeBody();
    expect(begin).toContain(
      "take.clearGeneration !== getLocalDataClearGeneration()",
    );
    // Persistence still reads the user's cancel alone: a clear that lands after
    // the row was written cannot make the app un-write it.
    expect(finalizeCapturedTakeBody()).toContain(
      "isCancelled: () => take.cancelled,",
    );
  });

  it("bounds the idle a finished take awaits before it gives its slot back", () => {
    // The take releases its slot only after this returns, and the next take
    // waits on that slot. `sendIdle` dispatches `set_phase` and then awaits it
    // with no timeout of its own, so an unbounded await here let a stalled IPC
    // hold the queue -- and this take's History write -- indefinitely.
    const body = bodyBetween(
      "const createPostProcessStopResponse = async (",
      "const persist = async (): Promise<void> => {",
    );
    expect(body).toContain(
      'await withTimeout(input.sendIdle(), 1_000, "Return pill to idle");',
    );
    expect(body).toContain("catch (error)");
    expect(body).not.toContain("await input.sendIdle();");
  });

  it("stops a start whose surface was taken while its language was resolved", () => {
    // Reading the keyboard layout is an await. An abort, a clear or a new start
    // can land inside it, and the older start must not go on to write the mode,
    // the override, its tracking event, or its place in the delivery queue.
    const start = bodyBetween(
      "const prepareStartStrategy = async (language: string) => {",
      "const language = resolveDictationLanguage(requestedLanguage, state);",
    );
    expect(start).toContain(
      "await resolveConcreteDictationLanguage(language);",
    );
    const claim = start.indexOf("!claimResolvedLanguage(");
    const stop = start.indexOf("return null;", claim);
    const mode = start.indexOf("draft.activeRecordingMode = mode;");
    const override = start.indexOf(
      "draft.dictationLanguageOverride = language;",
    );
    expect(claim).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(claim);
    expect(mode).toBeGreaterThan(stop);
    expect(override).toBeGreaterThan(stop);
    // The ref is written through the claim's accept callback, not before it.
    expect(
      start.indexOf("recordingLanguageRef.current = claimed"),
    ).toBeGreaterThan(claim);
    expect(
      start.indexOf("recordingLanguageRef.current = claimed"),
    ).toBeLessThan(stop);
  });

  it("files a take under the utterance that produced it", () => {
    // A cancel prompt names an utterance, so the take has to carry one.
    const begin = beginDictationTakeBody();
    expect(begin).toContain("utterance,");
    expect(bodyBetween("clearGeneration,", "deliveryClosed: false,")).toContain(
      "utterance,",
    );
  });

  it("scopes a confirmed cancel prompt to the utterance it named", () => {
    // The prompt is opened for one recording, and cancelling every unfinished
    // take would discard an older transcript the user never asked about.
    const body = bodyBetween(
      "const cancelPromptedWork = useCallback(",
      "const openCancelPrompt = useCallback(",
    );
    expect(body).toContain("void cancelDictationNow({ utterance: openedAt })");
    const cancel = bodyBetween(
      "const cancelDictationNow = useCallback(",
      "/**",
    );
    expect(cancel).toContain("cancelTakesOfUtterance(utterance)");
    expect(cancel).toContain("utterance === utteranceRef.current");
  });

  it("keeps a replacement cancel prompt when an older toast fails", () => {
    // Two prompts can be in the air at once: the user starts the next recording
    // and presses Cancel again before the first toast's IPC answers. A stale
    // failure that cleared the identity left the visible prompt doing nothing.
    const body = bodyBetween(
      "const openCancelPrompt = useCallback(",
      "const promptCancelTranscription = useCallback(",
    );
    expect(body).toContain("const ticket = cancelPromptTicketRef.current + 1;");
    expect(
      body.match(/cancelPromptTicketRef.current !== ticket/g)?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      bodyBetween("const clearCancelPromptTimer = useCallback(", "}, []);"),
    ).toContain("cancelPromptTicketRef.current += 1;");
  });

  it("keeps the cancel prompt's identity across the stop and not across a start", () => {
    // The prompt is opened before the recording ends and confirmed after it, so
    // its identity has to survive the stop. Retiring a detached take bumps the
    // operation token, which is exactly why the prompt does not use it.
    const retire = retireRecordingSurfaceBody();
    expect(retire).not.toContain("utteranceRef");
    expect(
      bodyBetween(
        "const startRecording = useCallback(",
        "const startDictationRecording = useCallback(",
      ),
    ).toContain("utteranceRef.current += 1;");
  });

  it("files a click with the recording it starts, not the one that just ended", () => {
    // The pill is idle while the previous transcript is still being produced, so
    // its trace is the live one when the next click arrives. Recording the click
    // before opening the attempt filed it with the utterance the user had just
    // stopped, which is the opposite of what a dropped-click report needs.
    const body = bodyBetween(
      'useTauriListen<void>("on-click-dictate", () => {',
      'useTauriListen<void>("on-click-agent-talk"',
    );
    const start = body.slice(
      body.indexOf("logResumeFailure(resumeDictation())"),
    );
    expect(start.indexOf("log.beginAttempt()")).toBeGreaterThanOrEqual(0);
    expect(start.indexOf("log.beginAttempt()")).toBeLessThan(
      start.indexOf('log.record("pill-click-received")'),
    );
  });

  it("parks nothing and writes nothing for a take that was cancelled", () => {
    // Every answer a take needs after the stop is read live: a copy freezes
    // `cancelled` and the clear generation at the moment it was made, and both
    // can change while the copy is still being processed.
    const body = bodyBetween(
      "const processFinalizedRecording = useCallback(",
      "Finalize one take against the values it captured at stop.",
    );
    expect(body).toContain("if (isCancelled())");
    expect(body).toContain("storeUnlessStale");
    expect(body).not.toContain("storeTranscriptionFn: storeTranscription,");

    const finalize = bodyBetween(
      "const finalizeCapturedTake = useCallback(",
      "const runDictationTake = useCallback(",
    );
    expect(finalize).toContain(
      "take.clearGeneration !== getLocalDataClearGeneration()",
    );
    expect(finalize).toContain("isCancelled: () => take.cancelled");
    // An abort during capture leaves the locals pointing at a torn-down
    // session, so the take is refused rather than finalized. Both waits answer
    // the question by comparing the locals with the live refs at the moment
    // they ask, not with a copy taken before the wait.
    expect(source).toContain(
      "liveSession === session && liveStrategy === strategy",
    );
    expect(captureStopForTakeBody()).toContain("recordingStillLive(");
    const begin = beginDictationTakeBody();
    expect(begin).toContain("recordingStillLive(");
    expect(begin).toContain("sessionRef.current");
    expect(begin).toContain("strategyRef.current");
  });

  it("uses the session's captured kind throughout stop handling", () => {
    const begin = beginDictationTakeBody();
    const capture = begin.indexOf(
      "const captured = await captureStopForTake();",
    );
    const session = begin.indexOf("const { session, strategy } = captured;");
    const sessionKind = begin.indexOf(
      "recordingSessionKindBySessionRef.current.get(session)",
    );
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(session).toBeGreaterThan(capture);
    expect(sessionKind).toBeGreaterThan(session);

    const startupContext = bodyBetween(
      "const recordingStartupContextFor = (",
      "type RawStopResp =",
    );
    expect(startupContext).toContain("sessionKind: resolveSessionKind(prefs)");
    expect(startupContext).toContain(
      "getLiveProviderStartupTimeoutMs(recordingOptions)",
    );

    const start = bodyBetween(
      "let transcriptPrefs = getTranscriptionPrefs(state);",
      "recordingAudioDisclosureRef.current =",
    );
    expect(start).toContain("recordingStartupContextFor(");
    expect(start).toContain("sessionKind: takeSessionKind");
    expect(source).toContain(
      "shouldForwardInterimSegment(\n                    takeSessionKind,",
    );
    expect(source).toContain("const sessionKind = takeSessionKind;");
  });

  it("gives a new take the delivery barrier it must not insert past", () => {
    expect(source).toContain(
      "strategy.adoptDeliveryBarrier(deliveryQueueRef.current.tail())",
    );
  });

  it("captures the app target tone when the target lookup resolves", () => {
    // A profile deleted or reused while the accessibility walk is still
    // pending must not turn this take's local app style into a cloud one, so
    // the snapshot is built in the target callback, not in the final join.
    const body = captureBody();
    const target = body.indexOf("tryRegisterCurrentAppTarget()");
    const snapshot = body.indexOf("const appTargetTone = toneSnapshot(");
    const join = body.indexOf("]).then(([a11yInfo");
    expect(target).toBeGreaterThanOrEqual(0);
    expect(snapshot).toBeGreaterThan(target);
    expect(join).toBeGreaterThan(snapshot);
  });

  it("keeps the captured tone when the focus context times out", () => {
    // The accessibility walk can stall after the target lookup resolved, so
    // the fallback reads the holder at finalization rather than recording a
    // missing tone. Dropping it would route a local app style through the cloud.
    const body = finalizeCapturedTakeBody();
    const fallback = body.indexOf("continuing without focus context");
    expect(fallback).toBeGreaterThanOrEqual(0);
    expect(body.indexOf("appTargetToneRef.value ??", fallback)).toBeGreaterThan(
      fallback,
    );
  });

  it("captures the manual selection's locality at stop", () => {
    // Automatic mode seeds the stop snapshot with no id, so this is the only
    // place the stop-time locality of the selection survives.
    expect(source).toContain(
      "liveSelectionTone: toneSnapshot(state, liveSelectedToneId)",
    );
  });
});

/**
 * A rejected voice start must not leave its cue set. The cue is what suppresses
 * a duplicate chime for a voice start with cues off, so a stale one would mute
 * the next manual start's chime. The cue is consumed at entry, before the
 * pending-review guard returns, and the successful start plays the captured
 * value rather than the shared ref.
 */
describe("voice activation start cue", () => {
  it("consumes the cue before the review guard can reject the start", () => {
    // The consume and its clearing live in `consumeVoiceTake`, whose own test
    // proves it clears the cue ref. This check pins the ordering only: the take
    // is consumed before either rejection guard can return.
    const body = startDictationRecordingBody();
    const consume = body.indexOf("consumeVoiceTake(");
    const reviewGuard = body.indexOf("pendingPillReview");
    expect(consume).toBeGreaterThanOrEqual(0);
    expect(reviewGuard).toBeGreaterThanOrEqual(0);
    expect(consume).toBeLessThan(reviewGuard);
  });

  it("plays the start cue from the captured attempt, not the shared ref", () => {
    const body = startRecordingBody();
    expect(body).toContain(
      'playActivationCue("start", activationCue, currentAudibleFeedback())',
    );
    expect(body).not.toContain(
      'consumeActivationCue("start", voiceActivationCueRef)',
    );
  });
});

/**
 * The stop cue is played once, by the same helper that decides whether to play
 * it at all. `consumeActivationCue` already routes through `playActivationCue`,
 * which maps the stop cue to `stop_recording_clip` and skips it when a voice
 * stop has audible feedback off. A direct `tryPlayAudioChime` beside it plays
 * the clip a second time on every manual stop and plays it on the voice stop
 * the setting exists to silence.
 */
describe("stop cue", () => {
  it("plays the stop chime only through the cue consumer", () => {
    const body = captureBody();
    expect(body).toContain(
      'consumeActivationCue("stop", voiceActivationCueRef)',
    );
    expect(body).not.toContain("tryPlayAudioChime(");
    expect(body).not.toContain("stop_recording_clip");
  });
});

/**
 * The take's own limits start only while this start still owns the recording.
 *
 * An abort or a replacement can land while the recording phase write is in
 * flight. Starting the timers and the volume dim before an ownership recheck
 * left them running over a teardown that had already cleared the timers and
 * restored the volume, and the later `return` does not undo them. Both legs
 * need the guard: the live-streaming leg starts the effects in its own helper,
 * and the local leg starts them after the session hook. This is an order
 * assertion because the start has no render-level harness that can cancel it
 * mid-write; the call order is the observable.
 */
describe("recording effects ownership", () => {
  it("starts the live-streaming effects only after the phase-write recheck", () => {
    const body = startRecordingBody();
    const recheck = body.indexOf(
      "if (!isCurrentStart()) {",
      body.indexOf("await orderExternalPhaseWrite("),
    );
    const effects = body.indexOf("startActiveRecordingEffects();");

    expect(recheck).toBeGreaterThan(-1);
    expect(effects).toBeGreaterThan(recheck);
  });

  it("starts the local take's effects only after the session-hook recheck", () => {
    const body = startRecordingBody();
    const recheck = body.indexOf(
      "if (!isCurrentStart()) {",
      body.indexOf("await startedSession.onRecordingStart("),
    );
    const effects = body.lastIndexOf("startActiveRecordingEffects();");
    const replay = body.lastIndexOf("replayStartupAudio();");

    expect(recheck).toBeGreaterThan(-1);
    expect(effects).toBeGreaterThan(recheck);
    expect(replay).toBeGreaterThan(effects);
  });
});
