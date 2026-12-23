// Public surface of LiveView's repository-owned React + MUI primitives.
export { DetentSheet, type DetentSheetProps } from "./detent-sheet.tsx";
export {
  haptic,
  type HapticNotification,
  type HapticStyle,
  notificationHaptic,
  prepareSelectionHaptic,
  selectionHaptic,
} from "./haptics.ts";
export { type HapticDelegationOptions, installHaptics } from "./haptic-delegation.ts";
export { subscribeAnyDetentSheetOpen, useAnyDetentSheetOpen } from "./detent-sheet-open.ts";
export {
  BottomSheet,
  type BottomSheetProps,
  FloatingActionIsland,
  type MobileSheetAction,
  MobileSheetActionGroup,
  MobileSheetDismiss,
} from "./bottom-sheet.tsx";
export { SettingsSheet, type SettingsSheetProps, ThemeModeControl } from "./settings-sheet.tsx";
export { NavShell, type NavShellApi, type NavShellProps } from "./nav-shell.tsx";
export { type GalleryImage, ImageLightbox, type ImageLightboxProps } from "./image-lightbox.tsx";
export { DEFAULT_SHELL_LABELS, type ShellLabels } from "./shell-labels.ts";
export { ShellLabelsProvider } from "./shell-labels.view.tsx";
export { useShellLabels } from "./use-shell-labels.ts";
export { createSharedTheme, type SharedThemeOptions } from "./theme.ts";
export { type ThemeModeState, useThemeMode } from "./theme-mode.ts";
export type { ThemeChoice, ThemeMode } from "./theme-types.domain.ts";
export { type SplashHtml, splashHtml, type SplashOptions } from "./splash.ts";
export {
  compareNativeVersions,
  type NativeReleaseChannel,
  type NativeReleaseChannelKind,
  type NativeReleaseManifest,
} from "./native-release.domain.ts";
export { getNativeAppVersion, openNativeReleaseUrl } from "./native-release.ts";
// NativeReleaseUpdatePrompt is a Connector: import it from its own file, or this
// barrel could not be used by other Connectors.
