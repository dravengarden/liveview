// What the shared playback sheet is showing. It belongs to one presentation:
// closing forgets a pending stop confirmation and the expanded settings.

export interface PlaybackSheetState {
  readonly open: boolean;
  /** Stop was tapped once and waits for its confirmation. */
  readonly confirmingStop: boolean;
  /** The audio settings are expanded inside the sheet. */
  readonly settingsOpen: boolean;
}

export const CLOSED_SHEET: PlaybackSheetState = {
  open: false,
  confirmingStop: false,
  settingsOpen: false,
};

/** Opening an open sheet changes nothing in it. */
export const openedSheet = (sheet: PlaybackSheetState): PlaybackSheetState =>
  sheet.open ? sheet : { ...CLOSED_SHEET, open: true };
