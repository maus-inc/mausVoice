import { openAssistantModeDialog } from "../actions/assistant-mode.actions";
import { produceAppState } from "../store";

const openers: Record<string, () => void> = {
  shortcuts: () => {
    produceAppState((draft) => {
      draft.settings.shortcutsDialogOpen = true;
    });
  },
  "style-hotkeys": () => {
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
    });
  },
  "agent-mode": () => {
    openAssistantModeDialog();
  },
  "dictation-language": () => {
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = true;
    });
  },
  "change-password": () => {
    produceAppState((draft) => {
      draft.settings.changePasswordDialogOpen = true;
    });
  },
  "app-keybindings": () => {
    produceAppState((draft) => {
      draft.settings.appKeybindingsDialogOpen = true;
    });
  },
  "restore-backup": () => {
    produceAppState((draft) => {
      draft.settings.restoreBackupDialogOpen = true;
    });
  },
  "tone-create": () => {
    produceAppState((draft) => {
      draft.toneEditor = {
        open: true,
        mode: "create",
        toneId: null,
        targetId: null,
      };
    });
  },
  "elevation-declined": () => {
    produceAppState((draft) => {
      draft.settings.elevationDeclinedDialogOpen = true;
    });
  },
  retranscribe: () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribeDialogOpen = true;
      draft.transcriptions.retranscribeDialogTranscriptionId =
        draft.transcriptions.transcriptionIds[0] ?? null;
    });
  },
  "tone-editor": () => {
    produceAppState((draft) => {
      const toneId = Object.keys(draft.toneById)[0] ?? null;
      draft.toneEditor = {
        open: true,
        mode: toneId ? "edit" : "create",
        toneId,
        targetId: null,
      };
    });
  },
  "feature-release": () => {
    produceAppState((draft) => {
      draft.local.featureSeenAt = null;
      for (const user of Object.values(draft.userById)) {
        if (user) user.createdAt = "2020-01-01T00:00:00.000Z";
      }
    });
  },
  update: () => {
    produceAppState((draft) => {
      draft.updater.dialogOpen = true;
    });
  },
};

export const applyPreviewDialog = (search: string): void => {
  const id = new URLSearchParams(search).get("previewDialog");
  if (!id) return;
  const open = openers[id];
  if (!open) return;
  open();
  // The routed scenario can reset the store after first paint, so re-apply once
  // the route has settled.
  window.setTimeout(open, 800);
};
