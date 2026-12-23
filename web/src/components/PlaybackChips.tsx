// The speed + sleep controls, ONE implementation reused by every surface that
// configures playback (the read-along transport AND the playback sheet). Each
// chip reads and writes the engine itself, so a caller just drops it in.

import type { SxProps, Theme } from "@mui/material/styles";
import { RATES } from "@/audio/playback.domain";
import { fmtSleep, SLEEP_MINUTES } from "@/audio/sleep-timer.domain";
import { useAudioPlayer } from "@/audio/player";
import { useI18n } from "@/i18n";
import {
  SelectChip,
  SelectChipValue,
  SleepTimerValue,
} from "@/ui/SelectChip.view.tsx";

const RATE_OPTIONS = RATES.map((rate) => ({ value: rate, label: `${rate}×` }));

/** Playback-speed chip (0.75×–3.75×). */
export function SpeedChip(
  { sx }: { sx?: SxProps<Theme> },
): React.JSX.Element {
  const { t } = useI18n();
  const { rate, setRate } = useAudioPlayer();
  return (
    <SelectChip
      ariaLabel={t("audiobook.speed")}
      value={rate}
      options={RATE_OPTIONS}
      onChange={setRate}
      display={<SelectChipValue text={`${rate}×`} />}
      sx={sx}
    />
  );
}

/** Sleep-timer chip: moon when off, the live remaining time when armed. */
export function SleepChip(
  { sx }: { sx?: SxProps<Theme> },
): React.JSX.Element {
  const { t } = useI18n();
  const { sleepMinutes, sleepRemainingMin, setSleepTimer } = useAudioPlayer();
  return (
    <SelectChip
      ariaLabel={t("audiobook.sleepTimer")}
      value={sleepMinutes}
      options={[
        { value: 0, label: t("audiobook.sleepOff") },
        ...SLEEP_MINUTES.map((m) => ({ value: m, label: fmtSleep(m) })),
      ]}
      onChange={setSleepTimer}
      display={
        <SleepTimerValue
          remaining={sleepRemainingMin > 0 ? fmtSleep(sleepRemainingMin) : null}
        />
      }
      sx={sx}
    />
  );
}
