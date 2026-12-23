import { useCallback, useEffect, useRef, useState } from "react";
import { produceAppState, useAppStore } from "../../store";
import { isLocalDataClearRequested } from "../../utils/local-data-write-gate";
import {
  stopAdmittedRecording,
  type NativeRecordingHandle,
} from "../../utils/native-recording-session";
import {
  runGuardedRecordingStart,
  subscribeRecordingAbortForClear,
} from "../root/recording-start-gate";

type MicCheckRecordingState = "idle" | "starting" | "recording" | "stopping";

type MicSession = {
  mounted: boolean;
  recordingState: MicCheckRecordingState;
  startPromise: Promise<void> | null;
  stopPromise: Promise<void> | null;
  startToken: number;
  pendingStartToken: number | null;
};

const executeMicStop = async (
  handle: NativeRecordingHandle | null,
  inFlightStart: Promise<void> | null,
  onDone: () => void,
): Promise<void> => {
  try {
    await stopAdmittedRecording(handle);
    // Wait for any pre-admission start promise to unwind so its
    // `openingOwner` lock is cleared before a queued restart begins.
    if (inFlightStart) {
      await inFlightStart.catch(() => undefined);
    }
  } catch (error) {
    console.error("Failed to stop recording", error);
  } finally {
    onDone();
    if (!isLocalDataClearRequested()) {
      produceAppState((draft) => {
        draft.audioLevels = [];
      });
    }
  }
};

export const useMicCheckRecording = (preferredMicrophone: string | null) => {
  const [recordingState, setRecordingState] =
    useState<MicCheckRecordingState>("idle");
  const [startError, setStartError] = useState<string | null>(null);
  const overlayPhase = useAppStore((state) => state.overlayPhase);
  const isGlobalRecording =
    overlayPhase === "recording" || overlayPhase === "loading";
  const isRecording = recordingState === "recording";
  const isStarting = recordingState === "starting";
  const sessionRef = useRef<MicSession>({
    mounted: true,
    recordingState: "idle",
    startPromise: null,
    stopPromise: null,
    startToken: 0,
    pendingStartToken: null,
  });
  // `runGuardedRecordingStart` expects `{ current }` ref boxes for opId/handle.
  const opIdBoxRef = useRef(0);
  const handleBoxRef = useRef<NativeRecordingHandle | null>(null);
  sessionRef.current.recordingState = recordingState;

  const setSyncedRecordingState = useCallback(
    (next: MicCheckRecordingState) => {
      sessionRef.current.recordingState = next;
      if (sessionRef.current.mounted) {
        setRecordingState(next);
      }
    },
    [],
  );

  const runStart = useCallback(() => {
    const startPromise = runGuardedRecordingStart({
      isBlocked: () =>
        isGlobalRecording || sessionRef.current.recordingState !== "idle",
      ownership: {
        isMounted: () => sessionRef.current.mounted,
        currentOpId: () => opIdBoxRef.current,
      },
      opIdRef: opIdBoxRef,
      handleRef: handleBoxRef,
      preferredMicrophone,
      setState: setSyncedRecordingState,
      onError: (error, stillOwns) => {
        if (!stillOwns) {
          return;
        }
        console.error("Failed to start recording", error);
        setStartError(error instanceof Error ? error.message : String(error));
      },
    }).finally(() => {
      if (sessionRef.current.startPromise === startPromise) {
        sessionRef.current.startPromise = null;
      }
    });
    sessionRef.current.startPromise = startPromise;
    return startPromise;
  }, [isGlobalRecording, preferredMicrophone, setSyncedRecordingState]);

  const startRecording = useCallback(async () => {
    const session = sessionRef.current;
    if (session.mounted) {
      setStartError(null);
    }
    const token = ++session.startToken;
    // In React StrictMode remounts or rapid microphone switches, cleanup leaves
    // recordingState in "stopping" until native confirms release. Queue this
    // start behind the in-flight stop instead of silently dropping it.
    const inFlightStop = session.stopPromise;
    if (session.recordingState === "stopping" && inFlightStop) {
      session.pendingStartToken = token;
      await inFlightStop;
      if (
        !session.mounted ||
        session.pendingStartToken !== token ||
        isGlobalRecording
      ) {
        return;
      }
      session.pendingStartToken = null;
    }
    return runStart();
  }, [isGlobalRecording, runStart]);

  const stopRecording = useCallback(async () => {
    const session = sessionRef.current;
    // Any explicit stop (including unmount cleanup) cancels a queued restart.
    session.pendingStartToken = null;
    session.startToken += 1;

    const currentState = session.recordingState;
    if (currentState !== "recording" && currentState !== "starting") {
      return session.stopPromise ?? undefined;
    }

    opIdBoxRef.current += 1;
    setSyncedRecordingState("stopping");

    const handle = handleBoxRef.current;
    const inFlightStart = session.startPromise;
    handleBoxRef.current = null;
    let stopPromise!: Promise<void>;
    stopPromise = executeMicStop(handle, inFlightStart, () => {
      setSyncedRecordingState("idle");
      if (session.stopPromise === stopPromise) {
        session.stopPromise = null;
      }
    });
    session.stopPromise = stopPromise;
    return stopPromise;
  }, [setSyncedRecordingState]);

  const stopRecordingRef = useRef(stopRecording);
  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  }, [stopRecording]);

  useEffect(() => {
    const session = sessionRef.current;
    session.mounted = true;
    const unsubscribeClear = subscribeRecordingAbortForClear(
      () =>
        session.recordingState === "starting" ||
        session.recordingState === "recording",
      () => stopRecordingRef.current(),
    );
    return () => {
      session.mounted = false;
      unsubscribeClear();
    };
  }, []);

  useEffect(() => {
    if (isGlobalRecording && (isRecording || isStarting)) {
      void stopRecording();
    }
  }, [isGlobalRecording, isRecording, isStarting, stopRecording]);

  return { recordingState, startError, startRecording, stopRecording };
};
