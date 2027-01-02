/** Demo key → component map. Keys match RegistryEntry.demo. */
import type { ComponentType } from "react";
import {
  AccordionDemo,
  CardPaperDemo,
  ListTileDemo,
  LogoDemo,
  ProviderLogoDemo,
  StepperDemo,
  TableDemo,
  TypographyHelpersDemo,
  WaveformDemo,
} from "./data";
import {
  ConfirmDialogDemo,
  ContextMenuDemo,
  DialogDemo,
  FeedbackDemo,
  PopoverMenuDemo,
  SnackbarDemo,
  TooltipDemo,
} from "./dialogs";
import {
  AnimateDemo,
  ColorDemo,
  ElevationDemo,
  MotionDemo,
  TypographyDemo,
} from "./foundations";
import {
  HotkeyBadgeDemo,
  HotkeyRecorderDemo,
  SegmentedDemo,
  SliderDemo,
  SwitchDemo,
  TextFieldDemo,
} from "./forms";
import { BackupFlowDemo } from "./backup";
import { ButtonDemo, FabDemo, IconButtonDemo } from "./buttons";
import { HomeHeatmapDemo, RollingNumberDemo } from "./guides";
import { Keycap3dDemo } from "./keycap";
import { LayoutDemo, TitlebarDemo } from "./layout";
import { ScrollAreaDemo } from "./scroll-area";
import { LocalStyleDemo, SettingsRowDemo } from "./settings";
import { LocalModelCatalogueDemo } from "./local-models";
import { DashboardMenuDemo, MorphIconDemo } from "./navigation";
import {
  AssistantPanelDemo,
  AudioPlayerPillDemo,
  MicCheckDemo,
  NativePillDemo,
  ToneSelectDemo,
  ToolPermissionDemo,
} from "./pill";

export const DEMOS: Record<string, ComponentType> = {
  "backup-flow": BackupFlowDemo,
  "local-models": LocalModelCatalogueDemo,
  "home-heatmap": HomeHeatmapDemo,
  "rolling-number": RollingNumberDemo,
  color: ColorDemo,
  typography: TypographyDemo,
  elevation: ElevationDemo,
  motion: MotionDemo,
  animate: AnimateDemo,
  button: ButtonDemo,
  "icon-button": IconButtonDemo,
  fab: FabDemo,
  switch: SwitchDemo,
  slider: SliderDemo,
  segmented: SegmentedDemo,
  "text-field": TextFieldDemo,
  "hotkey-badge": HotkeyBadgeDemo,
  "keycap-3d": Keycap3dDemo,
  "hotkey-recorder": HotkeyRecorderDemo,
  dialog: DialogDemo,
  "confirm-dialog": ConfirmDialogDemo,
  "popover-menu": PopoverMenuDemo,
  "context-menu": ContextMenuDemo,
  tooltip: TooltipDemo,
  snackbar: SnackbarDemo,
  feedback: FeedbackDemo,
  "card-paper": CardPaperDemo,
  "list-tile": ListTileDemo,
  table: TableDemo,
  accordion: AccordionDemo,
  stepper: StepperDemo,
  "typography-helpers": TypographyHelpersDemo,
  waveform: WaveformDemo,
  logo: LogoDemo,
  "provider-logo": ProviderLogoDemo,
  "dashboard-menu": DashboardMenuDemo,
  "morph-icon": MorphIconDemo,
  layout: LayoutDemo,
  "scroll-area": ScrollAreaDemo,
  "settings-row": SettingsRowDemo,
  "local-style": LocalStyleDemo,
  titlebar: TitlebarDemo,
  "native-pill": NativePillDemo,
  "assistant-panel": AssistantPanelDemo,
  "audio-player-pill": AudioPlayerPillDemo,
  "tool-permission": ToolPermissionDemo,
  "tone-select": ToneSelectDemo,
  "mic-check": MicCheckDemo,
};
