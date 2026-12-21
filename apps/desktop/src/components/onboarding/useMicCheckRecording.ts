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

export const useMicCheckRecording = (preferredMicrophone: string | null) => {
  const [recordingState, setRecordingState] =
    useState<MicCheckRecordingState>("idle");
  const [startError, setStartError] = useState<string | null>(null);
  const overlayPhase = useAppStore((state) => state.overlayPhase);
  const isGlobalRecording =
    overlayPhase === "recording" || overlayPhase === "loading";
  const isRecording = recordingState === "recording";
  const isStarting = recordingState === "starting";
  const mountedRef = useRef(true);
  const opIdRef = useRef(0);
  const recordingStateRef = useRef(recordingState);
  const handleRef = useRef<NativeRecordingHandle | null>(null);
  recordingStateRef.current = recordingState;

  const setSyncedRecordingState = useCallback(
    (next: MicCheckRecordingState) => {
      recordingStateRef.current = next;
      if (mountedRef.current) {
        setRecordingState(next);
      }
    },
    [],
  );

  const startRecording = useCallback(() => {
    if (mountedRef.current) {
      setStartError(null);
    }
    return runGuardedRecordingStart({
      isBlocked: () =>
        isGlobalRecording || recordingStateRef.current !== "idle",
      ownership: {
        isMounted: () => mountedRef.current,
        currentOpId: () => opIdRef.current,
      },
      opIdRef,
      handleRef,
      preferredMicrophone,
      setState: setSyncedRecordingState,
      onError: (error, stillOwns) => {
        if (!stillOwns) {
          return;
        }
        console.error("Failed to start recording", error);
        setStartError(error instanceof Error ? error.message : String(error));
      },
    });
  }, [isGlobalRecording, preferredMicrophone, setSyncedRecordingState]);

  const stopRecording = useCallback(async () => {
    const currentState = recordingStateRef.current;
    if (currentState !== "recording" && currentState !== "starting") {
      return;
    }

    opIdRef.current += 1;
    setSyncedRecordingState("stopping");

    const handle = handleRef.current;
    handleRef.current = null;
    try {
      await stopAdmittedRecording(handle);
    } catch (error) {
      console.error("Failed to stop recording", error);
    } finally {
      setSyncedRecordingState("idle");
      if (!isLocalDataClearRequested()) {
        produceAppState((draft) => {
          draft.audioLevels = [];
        });
      }
    }
  }, [setSyncedRecordingState]);

  const stopRecordingRef = useRef(stopRecording);
  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  }, [stopRecording]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribeClear = subscribeRecordingAbortForClear(
      () =>
        recordingStateRef.current === "starting" ||
        recordingStateRef.current === "recording",
      () => stopRecordingRef.current(),
    );
    return () => {
      mountedRef.current = false;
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
