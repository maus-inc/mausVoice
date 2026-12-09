import { AIAgentModeDialog } from "../settings/AIAgentModeDialog";
import { AIPostProcessingDialog } from "../settings/AIPostProcessingDialog";
import { AITranscriptionDialog } from "../settings/AITranscriptionDialog";
import { AppKeybindingsDialog } from "../settings/AppKeybindingsDialog";
import { AudioDialog } from "../settings/AudioDialog";
import { ChangePasswordDialog } from "../settings/ChangePasswordDialog";
import { ClearLocalDataDialog } from "../settings/ClearLocalDataDialog";
import { CreateBackupDialog } from "../settings/CreateBackupDialog";
import { RestoreBackupDialog } from "../settings/RestoreBackupDialog";
import { DeleteAccountDialog } from "../settings/DeleteAccountDialog";
import { DictationLanguageDialog } from "../settings/DictationLanguageDialog";
import { StyleHotkeysDialog } from "../settings/StyleHotkeysDialog";
import { DiagnosticsDialog } from "../settings/DiagnosticsDialog";
import { MicrophoneDialog } from "../settings/MicrophoneDialog";
import { MultiDeviceDialog } from "../settings/MultiDeviceDialog";
import { ProfileDialog } from "../settings/ProfileDialog";
import { ShortcutsDialog } from "../settings/ShortcutsDialog";
import { ToneEditorDialog } from "../tones/ToneEditorDialog";
import { RetranscribeDialog } from "../transcriptions/RetranscribeDialog";

export const RootDialogs = () => {
  return (
    <>
      <RetranscribeDialog />
      <ToneEditorDialog />
      <AITranscriptionDialog />
      <AIPostProcessingDialog />
      <AIAgentModeDialog />
      <ProfileDialog />
      <MicrophoneDialog />
      <AudioDialog />
      <ShortcutsDialog />
      <ClearLocalDataDialog />
      <CreateBackupDialog />
      <RestoreBackupDialog />
      <DeleteAccountDialog />
      <ChangePasswordDialog />
      <MultiDeviceDialog />
      <DictationLanguageDialog />
      <StyleHotkeysDialog />
      <AppKeybindingsDialog />
      <DiagnosticsDialog />
    </>
  );
};
