// Public surface of LiveView's repository-owned React + MUI primitives.
export { DetentSheet, type DetentSheetProps } from "./detent-sheet.frame.tsx";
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
export { BottomSheet, type BottomSheetProps, MobileSheetDismiss } from "./bottom-sheet.frame.tsx";
export {
  FloatingActionIsland,
  type MobileSheetAction,
  MobileSheetActionGroup,
} from "./bottom-sheet.view.tsx";
export { SettingsSheet, type SettingsSheetProps } from "./settings-sheet.frame.tsx";
export { ThemeModeControl } from "./settings-sheet.view.tsx";
export { NavShell, type NavShellApi, type NavShellProps } from "./nav-shell.frame.tsx";
export { type GalleryImage, ImageLightbox, type ImageLightboxProps } from "./image-lightbox.frame.tsx";
export { DEFAULT_SHELL_LABELS, type ShellLabels } from "./shell-labels.ts";
export { ShellLabelsProvider } from "./shell-labels.frame.tsx";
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
