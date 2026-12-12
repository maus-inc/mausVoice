import { listen } from "@tauri-apps/api/event";
import { type MutableRefObject, useEffect } from "react";
import {
  BACKUP_PROGRESS_EVENT,
  type BackupProgressPayload,
} from "../../repos/backup.repo";
import { getLogger } from "../../utils/log.utils";

/** Subscribe a backup dialog to progress events only while it owns an operation. */
export const useBackupProgress = (
  open: boolean,
  busyRef: MutableRefObject<boolean>,
  onProgress: (progress: BackupProgressPayload) => void,
): void => {
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let stop: (() => void) | null = null;
    listen<BackupProgressPayload>(BACKUP_PROGRESS_EVENT, (event) => {
      if (!disposed && busyRef.current) onProgress(event.payload);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => {
        getLogger().error("Failed to subscribe to backup progress", error);
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [busyRef, onProgress, open]);
};
