// Every surface that carries the full transport: the docked bar, the read-along
// page around it, and the playback sheet. They share one file because they share
// the preparation panel and the chips, and a Connector cannot import another.

import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import { bookAudioState } from "@/audio/book-audio.domain.ts";
import { fmtTime, type NowPlaying, RATES } from "@/audio/playback.domain.ts";
import { fmtSleep, SLEEP_MINUTES } from "@/audio/sleep-timer.domain.ts";
import type { SpeechOptions } from "@/audio/voice-model.domain.ts";
import { useScrubber } from "@/audio/use-scrubber.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import type { Translate } from "@/i18n/i18n.domain.ts";
import { DockPortal } from "@/shell/bottom-dock.frame.tsx";
import { BottomSheet } from "@/shell/bottom-sheet.frame.tsx";
import { readingOffline } from "@/sync/sync.model.ts";
import { READING_COLUMN_MAX } from "@/types/settings.domain.ts";
import { CoverTileView } from "@/ui/CoverTile.view.tsx";
import { ProgressFilament } from "@/ui/ProgressFilament.view.tsx";
import {
  SelectChip,
  type SelectChipProps,
  SelectChipValue,
  SleepTimerValue,
} from "@/ui/SelectChip.view.tsx";
import { useAudioTime, useWaitingTime } from "./audio-time.ts";
import { AudiobookPlayerView } from "./audiobook-player.view.tsx";
import { bookAudioTexts } from "./book-audio-texts.domain.ts";
import { BookAudioView } from "./book-audio.view.tsx";
import { useBookCover } from "./book-cover.ts";
import { useFollowScroll } from "./follow-scroll.ts";
import { PlaybackBarView, type PlaybackFollow } from "./playback-bar.view.tsx";
import { CLOSED_SHEET } from "./playback-sheet.domain.ts";
import { PlaybackSheetView } from "./playback-sheet.view.tsx";
import type { PlaybackTransport } from "./playback.domain.ts";
import {
  bookAudio,
  openPlaybackSheet,
  playbackCommands,
  playbackPreparation,
  playbackReadAlong,
  playbackSheet,
  playbackTransport,
  requestBookAudio,
} from "./playback.model.ts";
import { preparationStatus } from "./preparation.domain.ts";
import { ElapsedLabel, PlaybackPreparationView } from "./playback-preparation.view.tsx";
import { PlaybackProgressMirror } from "./progress-mirror.ts";
import { ReadAlongWipe } from "./read-along-wipe.ts";
import { BarScrubber, type ScrubberProps, SheetScrubber } from "./scrubber.view.tsx";
import { speechEditor } from "./speech-editor.model.ts";
import {
  bitrateChoices,
  optionSourceKey,
  selectableVoices,
  SPEECH_SCOPES,
  speechChapter,
  type SpeechScope,
  speedChoices,
  voiceName,
  withOption,
} from "./speech-form.domain.ts";
import { SpeechSettingsView } from "./speech-settings.view.tsx";
import type { TransportControlsProps } from "./transport-controls.view.tsx";
import { useFitsOneRow, useSkipTurns } from "./transport-state.ts";
import { VoicePickerView } from "./voice-picker.view.tsx";

type ChipStyle = { readonly sx?: SelectChipProps["sx"] };

const RATE_OPTIONS = RATES.map((rate) => ({ value: rate, label: `${rate}×` }));

/** Playback-speed chip (0.75×–3.75×). */
export function SpeedChipConnector({ sx }: ChipStyle): ReactNode {
  const { t } = useAtomValue(i18n);
  const { rate } = useAtomValue(playbackTransport);
  const { setRate } = useAtomValue(playbackCommands);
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
export function SleepChipConnector({ sx }: ChipStyle): ReactNode {
  const { t } = useAtomValue(i18n);
  const { sleepMinutes, sleepRemainingMin } = useAtomValue(playbackTransport);
  const { setSleepTimer } = useAtomValue(playbackCommands);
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

/** The waiting clock belongs to this small label, never the transport or the
 *  reader around it. */
function Elapsed(
  { startedAt, active }: { readonly startedAt: number; readonly active: boolean },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const now = useWaitingTime(active);
  return (
    <ElapsedLabel
      text={t("audiobook.waited", { time: fmtTime(Math.max(0, (now - startedAt) / 1000)) })}
    />
  );
}

/** The timeline in `children`, or the preparation stage while there is nothing to
 *  scrub yet. `timeline` says that the chapter's length is known. */
export function PlaybackPreparation(
  { children, active = true, timeline = false }: {
    readonly children: ReactNode;
    readonly active?: boolean;
    readonly timeline?: boolean;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const preparation = useAtomValue(playbackPreparation);
  const transport = useAtomValue(playbackTransport);
  const { togglePlay, chooseVoice } = useAtomValue(playbackCommands);
  const offline = useAtomValue(readingOffline);
  const status = preparationStatus(transport, preparation, { timeline, offline });
  const retry = (): void => {
    if (transport.error) togglePlay();
    else {
      const voice = preparation?.voice;
      chooseVoice(voice ?? "", !voice || voice === transport.nowPlaying?.voice);
    }
  };
  return (
    <PlaybackPreparationView
      status={status && {
        phase: status.phase,
        title: t(`audiobook.preparation.${status.phase}`),
        voice: preparation?.label.split(" · ")[0],
        hint: status.hint.kind === "key" ? t(status.hint.key) : status.hint.text,
        retryLabel: status.failed ? t("content.retry") : undefined,
      }}
      elapsed={preparation && <Elapsed startedAt={preparation.startedAt} active={active} />}
      live={active}
      onRetry={retry}
    >
      {children}
    </PlaybackPreparationView>
  );
}

const transportProps = (
  { playing, buffering, loading, canPrev, canNext }: PlaybackTransport,
  t: Translate,
): Pick<
  TransportControlsProps,
  "playing" | "buffering" | "loading" | "canPrev" | "canNext" | "labels"
> => ({
  playing,
  buffering,
  loading,
  canPrev,
  canNext,
  labels: {
    previous: t("audiobook.prevChapter"),
    back: t("audiobook.skipBack"),
    toggle: playing || buffering ? t("audiobook.pause") : t("audiobook.play"),
    forward: t("audiobook.skipForward"),
    next: t("audiobook.nextChapter"),
  },
});

const scrubberTexts = (
  scrub: ScrubberProps["scrub"],
  duration: number,
  t: Translate,
): Pick<ScrubberProps, "label" | "elapsedText" | "durationText"> => ({
  label: t("audiobook.seek"),
  elapsedText: fmtTime(scrub.value),
  durationText: fmtTime(duration),
});

export interface PlaybackBarProps {
  /** True when the dock's bar sits below us and already owns the
   *  home-indicator safe area, so the transport drops its own bottom inset. */
  readonly navbarAtBottom?: boolean | undefined;
  /** Follow toggle for the host reader; omit to hide the follow affordance. */
  readonly follow?: PlaybackFollow | undefined;
  /** Narrow layout as one control row over a progress filament; speed, sleep
   *  and the scrubber stay in the playback sheet. For in-page read-aloud,
   *  where the transport covers reading text. */
  readonly compact?: boolean;
}

/** The shared playback transport, rendered as the accessory row of the
 *  surface's bottom dock. ONE transport for BOTH the audiobook read-along and
 *  the in-place text read-aloud. All playback state comes from the root audio
 *  engine; the only host-specific bit is the follow toggle (the host owns its
 *  own scroller). The dock's `--lv-dock-h` already includes this row. */
export function PlaybackBarConnector(
  { navbarAtBottom = false, follow, compact = false }: PlaybackBarProps,
): ReactNode {
  const { t } = useAtomValue(i18n);
  const transport = useAtomValue(playbackTransport);
  const { togglePlay, seek, skip, nextChapter, prevChapter } = useAtomValue(playbackCommands);
  const openControls = useAtomSet(openPlaybackSheet);
  const { currentTime, duration } = useAudioTime();
  const scrub = useScrubber(currentTime, seek);
  const rootRef = useRef<HTMLDivElement>(null);
  const oneRow = useFitsOneRow(rootRef);
  const turns = useSkipTurns();

  const layout = oneRow ? "row" : compact ? "compact" : "stacked";
  const texts = scrubberTexts(scrub, duration, t);
  return (
    <DockPortal slot="accessory">
      <PlaybackBarView
        data-lv-playback-bar="true"
        rootRef={rootRef}
        layout={layout}
        navbarAtBottom={navbarAtBottom}
        transport={{
          ...transportProps(transport, t),
          turns,
          onPrevious: prevChapter,
          onBack: () => {
            skip(-15);
            turns.turnBack();
          },
          onToggle: togglePlay,
          onForward: () => {
            skip(15);
            turns.turnForward();
          },
          onNext: nextChapter,
        }}
        timeline={
          <PlaybackPreparation timeline={duration > 0}>
            {layout === "compact"
              ? (
                <ProgressFilament
                  position={scrub.value}
                  duration={duration}
                  valueText={`${texts.elapsedText} / ${texts.durationText}`}
                />
              )
              : <BarScrubber duration={duration} scrub={scrub} {...texts} />}
          </PlaybackPreparation>
        }
        speed={<SpeedChipConnector />}
        sleep={<SleepChipConnector />}
        follow={follow}
        followLabel={follow?.following ? t("audiobook.following") : t("audiobook.follow")}
        controlsLabel={t("audiobook.playback")}
        onOpenControls={() => openControls()}
      />
    </DockPortal>
  );
}

/** Speech generation policies of the playing chapter and its parents. */
function SpeechSettings({ np }: { readonly np: NowPlaying }): ReactNode {
  const { t } = useAtomValue(i18n);
  const { chooseVoice } = useAtomValue(playbackCommands);
  const [editor] = useState(() => speechEditor(np));
  const { catalog, scope, form, saving, saved, problem } = useAtomValue(editor.state);
  const edit = useAtomSet(editor.edit);
  const chooseScope = useAtomSet(editor.chooseScope);
  const save = useAtomSet(editor.save, { mode: "promiseExit" });

  const { options } = form;
  const chapter = speechChapter(catalog, np);
  const voices = selectableVoices(catalog, chapter, options)
    .map((id) => ({ value: id, label: voiceName(id) }));
  const inherit = { value: "", label: t("speech.inherit") };
  const set = <K extends keyof SpeechOptions>(key: K, value: SpeechOptions[K] | undefined) =>
    edit(withOption(form, key, value));
  const problems = {
    unavailable: () => t("speech.unavailable"),
    "invalid-pronunciation": () => t("speech.ruleError"),
  };
  return (
    <SpeechSettingsView
      title={t("speech.title")}
      scope={{
        label: t("speech.scope"),
        value: scope,
        choices: SPEECH_SCOPES.map((value) => ({
          value,
          label: t(
            value === "rendition" && np.rendition === "audio"
              ? "speech.audiobook"
              : `speech.${value}`,
          ),
        })),
        onChange: (value) => chooseScope(value as SpeechScope),
      }}
      inheritHint={t("speech.inheritanceHint")}
      generation={catalog?.audio_on === undefined ? {
        label: t("speech.automatic"),
        value: options.generation ?? "",
        choices: [
          inherit,
          { value: "all", label: t("speech.all") },
          { value: "on_demand", label: t("speech.onDemand") },
        ],
        onChange: (value) =>
          set("generation", (value || undefined) as SpeechOptions["generation"]),
      } : undefined}
      voice={{
        label: t("speech.defaultVoice"),
        value: options.default_voice ?? "",
        choices: [inherit, ...voices],
        onChange: (value) => set("default_voice", value || undefined),
      }}
      bitrate={{
        label: t("speech.bitrate"),
        value: options.bitrate_kbps ?? "",
        choices: [
          inherit,
          ...bitrateChoices(catalog).map((value) => ({
            value,
            label: `${value} kbps${value === 96 ? ` · ${t("speech.recommended")}` : ""}`,
          })),
        ],
        onChange: (value) => set("bitrate_kbps", value === "" ? undefined : Number(value)),
      }}
      currentBitrate={t("speech.currentBitrate", {
        value: chapter?.encoding?.bitrate_kbps ?? 96,
        source: t(optionSourceKey(chapter, "bitrate_kbps")),
      })}
      speed={{
        label: t("speech.generationSpeed"),
        value: options.speed_percent ?? "",
        choices: [
          inherit,
          ...speedChoices(options).map((value) => ({ value, label: `${value / 100}×` })),
        ],
        onChange: (value) => set("speed_percent", value === "" ? undefined : Number(value)),
      }}
      speedHint={t("speech.speedHint")}
      voices={{
        toggleLabel: t("speech.customVoices"),
        overridden: options.voices !== undefined,
        // Start from what this chapter offers now.
        onToggle: (on) =>
          set(
            "voices",
            !on
              ? undefined
              : chapter?.voices.length
              ? chapter.voices.map((voice) => voice.id)
              : voices.slice(0, 1).map((voice) => voice.value),
          ),
        label: t("speech.allowedVoices"),
        selected: options.voices ?? [],
        selectedText: (options.voices ?? []).map(voiceName).join(", "),
        choices: voices,
        onChange: (value) => set("voices", value),
      }}
      pronunciation={{
        toggleLabel: t("speech.customPronunciation"),
        overridden: options.pronunciations !== undefined,
        onToggle: (on) => set("pronunciations", on ? {} : undefined),
        label: t("speech.pronunciation"),
        hint: t("speech.ruleHint"),
        text: form.words,
        onChange: (words) => edit({ ...form, words }),
      }}
      speakers={{
        toggleLabel: t("speech.customSpeakers"),
        overridden: options.omit_speakers !== undefined,
        onToggle: (on) => set("omit_speakers", on ? [] : undefined),
        label: t("speech.speakers"),
        hint: t("speech.speakerHint"),
        text: form.speakers,
        onChange: (speakers) => edit({ ...form, speakers }),
      }}
      ready={catalog !== null}
      saving={saving}
      error={problem
        ? problem.kind === "request" ? problem.message : problems[problem.kind]()
        : undefined}
      savedText={saved ? t("speech.saved") : undefined}
      saveLabel={t(saving ? "speech.saving" : "speech.save")}
      onSave={() => {
        if (!catalog) return;
        // The save finishes even if the sheet closes meanwhile, and the player
        // then picks up the voices the new policy allows.
        void save({ catalog, scope, form }).then((exit) => {
          if (Exit.isSuccess(exit)) chooseVoice("", true);
        });
      }}
    />
  );
}

/** The audio switch of the playing book. */
function BookAudio({ np }: { readonly np: NowPlaying }): ReactNode {
  const { t } = useAtomValue(i18n);
  const audio = useAtomValue(bookAudio(np.bookSlug));
  const request = useAtomSet(requestBookAudio);
  const state = bookAudioState(audio, np.rendition, np.lang);
  if (!state) return null;
  const { text, failed, actions } = bookAudioTexts(state, t);
  const first = `${np.rendition}/${np.lang}/${np.chapterPath.replace(`${np.bookSlug}/`, "")}`;
  return (
    <BookAudioView
      text={text}
      failed={failed}
      actions={actions.map(({ label, on }) => ({
        label,
        onClick: () => request({ slug: np.bookSlug, request: { on, first } }),
      }))}
    />
  );
}

function SheetCover({ slug }: { readonly slug: string }): ReactNode {
  return <CoverTileView {...useBookCover(slug)} size={56} />;
}

const CHIP_IN_SHEET = {
  bgcolor: "action.hover",
  borderRadius: 999,
  px: 1.5,
  minWidth: 72,
} as const;

// The ONE portable playback panel. Whatever is playing — read-aloud of a text
// chapter or a pre-generated audiobook — this is the single surface that holds
// the full transport (scrubber, play/pause, skip ±15, prev/next chapter) plus
// the playback CONFIG (speed, sleep). It is opened identically from the docked
// transport and the now-playing row, so there is exactly one place — and one
// look — for these controls regardless of mode. The dedicated audio read-along
// page keeps its own inline transport (it IS the expanded view); this sheet is
// for everywhere else.
export function PlaybackSheetConnector(
  { onGoToNowPlaying }: {
    /** Navigate to the currently-playing chapter (audio page or the text chapter),
     *  decided by the host. Omit to hide the "go to" action (already there). */
    readonly onGoToNowPlaying?: (() => void) | undefined;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { open, confirmingStop, settingsOpen } = useAtomValue(playbackSheet);
  const setSheet = useAtomSet(playbackSheet);
  const transport = useAtomValue(playbackTransport);
  const {
    togglePlay, skip, seek, prevChapter, nextChapter, stop, chooseVoice, replaySentence,
  } = useAtomValue(playbackCommands);
  // The closed sheet renders nothing that moves, so it stays off the ~4 Hz clock.
  const { currentTime, duration } = useAudioTime(open);
  const scrub = useScrubber(currentTime, seek);
  const onClose = useCallback(() => setSheet(CLOSED_SHEET), [setSheet]);

  const { nowPlaying, loading, error, voices, voiceBusy, voiceError } = transport;
  // Keep the sheet mounted but inert when nothing plays (it can't open then).
  if (!nowPlaying) return null;
  return (
    <BottomSheet open={open} onClose={onClose} title={t("audiobook.playback")} keepMounted>
      <PlaybackSheetView
        cover={<SheetCover slug={nowPlaying.bookSlug} />}
        chapterLabel={nowPlaying.chapterLabel}
        bookLabel={nowPlaying.bookLabel}
        timeline={
          <PlaybackPreparation active={open} timeline={duration > 0}>
            <SheetScrubber
              duration={duration}
              scrub={scrub}
              {...scrubberTexts(scrub, duration, t)}
            />
          </PlaybackPreparation>
        }
        transport={{
          ...transportProps(transport, t),
          failed: Boolean(error),
          onPrevious: prevChapter,
          onBack: () => skip(-15),
          onToggle: togglePlay,
          onForward: () => skip(15),
          onNext: nextChapter,
        }}
        speed={<SpeedChipConnector sx={CHIP_IN_SHEET} />}
        sleep={<SleepChipConnector sx={CHIP_IN_SHEET} />}
        voicePicker={voices.length > 0 && (
          <VoicePickerView
            voices={voices}
            voice={nowPlaying.voice ?? ""}
            disabled={loading || voiceBusy}
            replayDisabled={loading}
            status={voiceError ??
              (voiceBusy ? t("audiobook.voicePreparing") : t("audiobook.voiceHint"))}
            failed={Boolean(voiceError)}
            labels={{ voice: t("audiobook.voice"), replay: t("audiobook.replaySentence") }}
            onChoose={(voice) => chooseVoice(voice)}
            onReplay={replaySentence}
          />
        )}
        bookAudio={open && <BookAudio np={nowPlaying} />}
        settings={settingsOpen && (
          <SpeechSettings
            key={`${nowPlaying.chapterPath}:${nowPlaying.rendition}:${nowPlaying.lang}`}
            np={nowPlaying}
          />
        )}
        confirmingStop={confirmingStop}
        labels={{
          speed: t("audiobook.speed"),
          sleep: t("audiobook.sleepTimer"),
          settings: t("speech.title"),
          goTo: t("audiobook.goToCurrent"),
          stop: t("audiobook.stop"),
          cancel: t("audiobook.cancel"),
        }}
        onToggleSettings={() => setSheet((s) => ({ ...s, settingsOpen: !s.settingsOpen }))}
        onGoTo={onGoToNowPlaying && (() => {
          onClose();
          onGoToNowPlaying();
        })}
        onRequestStop={() => setSheet((s) => ({ ...s, confirmingStop: true }))}
        onCancelStop={() => setSheet((s) => ({ ...s, confirmingStop: false }))}
        onStop={() => {
          stop();
          onClose();
        }}
      />
    </BottomSheet>
  );
}

export interface AudiobookPlayerProps {
  readonly contentMaxWidth: number;
  readonly lineHeight: number;
  /** True when a bottom nav bar sits below the player and already owns the
   *  home-indicator safe area, so the transport drops its own bottom inset
   *  (otherwise the inset is reserved twice — a dead gap above the bar). */
  readonly navbarAtBottom?: boolean;
  /** Persist playback progress (chapter path + 0..1 fraction) — same store as
   *  text reading, so the shelf card can show an audio %. */
  readonly onSaveScroll?: (path: string, ratio: number) => void;
  /** Footer under the read-along text — the prev/next chapter pager. */
  readonly footer?: ReactNode;
  /** The control that returns the given scroller to its top. */
  readonly scrollToTop?: ((scroller: RefObject<HTMLElement | null>) => ReactNode) | undefined;
}

/** The full read-along reader for the currently-playing chapter: the spoken text
 *  with the narrated sentence highlighted, an explicit (cancelable) follow mode,
 *  and the shared transport. All playback state comes from the root audio engine,
 *  so this view is purely a window onto it — leaving it never stops the audio.
 *
 *  It never reads the clock itself: a tick must not re-render the sentences. */
export function AudiobookPlayerConnector(
  { contentMaxWidth, lineHeight, navbarAtBottom = false, onSaveScroll, footer, scrollToTop }:
    AudiobookPlayerProps,
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { nowPlaying, playing, error } = useAtomValue(playbackTransport);
  const { sentences, transcriptUnavailable, currentIdx } = useAtomValue(playbackReadAlong);
  const { seekToSentence } = useAtomValue(playbackCommands);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { following, start, cancel, jumpToCurrent } = useFollowScroll(scrollRef, currentIdx);
  const onSelect = useCallback((index: number) => {
    start();
    seekToSentence(index);
  }, [start, seekToSentence]);
  return (
    <>
      <AudiobookPlayerView
        scrollRef={scrollRef}
        margin={contentMaxWidth}
        columnMax={READING_COLUMN_MAX}
        lineHeight={lineHeight}
        error={error ? t("audiobook.error", { error }) : undefined}
        transcriptNotice={transcriptUnavailable ? t("audiobook.transcriptUnavailable") : undefined}
        loadingLabel={t("audiobook.loading")}
        sentences={sentences}
        currentIdx={currentIdx}
        onSelect={onSelect}
        onUserScroll={cancel}
        footer={footer}
        scrollToTop={scrollToTop?.(scrollRef)}
        transport={
          <PlaybackBarConnector
            navbarAtBottom={navbarAtBottom}
            follow={{ following, onToggle: following ? cancel : jumpToCurrent }}
          />
        }
      />
      <ReadAlongWipe containerRef={scrollRef} currentIdx={currentIdx} sentences={sentences} />
      {nowPlaying && onSaveScroll && (
        <PlaybackProgressMirror
          path={nowPlaying.chapterPath}
          playing={playing}
          onSaveScroll={onSaveScroll}
        />
      )}
    </>
  );
}
