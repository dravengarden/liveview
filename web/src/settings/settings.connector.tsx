// The settings screen. One file, because a Connector may not import another
// one; each part still follows only its own atoms, so progress in the downloads
// page never re-renders the preferences.

import { useConstructResult } from "@construct/runtime/react";
import { useAtom, useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { type ReactNode, useState } from "react";
import { SLEEP_MINUTES } from "@/audio/sleep-timer.domain";
import { FONT_PRESETS, getFontPreset } from "@/fonts.ts";
import { UI_LOCALES } from "@/i18n/i18n.domain.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import { sleepDefaultMinutes } from "@/playback/playback.model.ts";
import { SettingsSheet, useSettingsSurfaceOpen } from "@/shell/settings-sheet.frame.tsx";
import {
  CAP_PRESETS_GB,
  capDeletesDownloads,
  formatBytes,
  formatSpeed,
  PRELOAD_STRATEGIES,
} from "@/sync/downloads.domain.ts";
import {
  browserDownloads,
  browserStorage,
  downloadCapabilities,
  downloadCapGb,
  downloadTrouble,
  downloadWifiOnly,
  gauge,
  inspectBrowserStorage,
  keepBrowserStorage,
  keptAudioBytes,
  preloadStrategy,
  removeKeptAudio,
  retryDownloads,
  storesAudio,
  watchDownloads,
} from "@/sync/downloads.model.ts";
import { networkClass, nothingToWatch, readerBuildId } from "@/sync/sync.model.ts";
import { VARIANT_OPTIONS } from "@/types/settings.domain";
import { AudioPreparationView } from "./audio-preparation.view.tsx";
import { BrowserDownloadsView } from "./browser-downloads.view.tsx";
import { DeleteAudioDialogView, DownloadCapView } from "./download-cap.view.tsx";
import { FontPickerView } from "./font-picker.view.tsx";
import { LanguagePickerView } from "./language-picker.view.tsx";
import { DownloadGaugeView, DownloadNoteView, OfflinePanelView } from "./offline-panel.view.tsx";
import { ReadingLayoutView } from "./reading-layout.view.tsx";
import { SelectSettingView } from "./select-setting.view.tsx";
import {
  FONT_SCALE_PRESETS,
  LINE_HEIGHT_PRESETS,
  MARGIN_PRESETS,
  nearestPreset,
  THEME_MODES,
  variantSwatches,
} from "./settings.domain.ts";
import {
  narrationQueue,
  pauseNarration,
  readingFont,
  readingLayout,
  themeMode,
  themeVariant,
  watchNarrationQueue,
} from "./settings.model.ts";
import {
  AboutView,
  type SettingsPage,
  SettingsScreenView,
  SettingsSectionView,
} from "./settings-screen.view.tsx";
import { ThemePickerView } from "./theme-picker.view.tsx";

/** The gear and the settings it opens. The shelf and the reader each keep one,
 *  so the visible page belongs to the instance. */
export function SettingsConnector(
  { account }: {
    /** The account's section, for a library that asks for a sign-in. */
    readonly account?: ReactNode;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { downloads } = useAtomValue(downloadCapabilities);
  const build = useAtomValue(readerBuildId);
  const [page, setPage] = useState<SettingsPage>("settings");
  return (
    <SettingsSheet
      title={t("settings.title")}
      wide
      cover
      surfaceContainer={document.getElementById("root")}
    >
      <SettingsScreenView
        page={page}
        onPageChange={setPage}
        pages={[
          { value: "settings", label: t("settings.preferences") },
          ...(downloads ? [{ value: "downloads" as const, label: t("offline.downloads") }] : []),
        ]}
        downloads={<OfflinePanelConnector visible={page === "downloads"} />}
      >
        <SettingsSectionView title={t("settings.theme")}>
          <ThemePickerConnector />
        </SettingsSectionView>
        <SettingsSectionView title={t("settings.reading")}>
          <FontPickerConnector />
          <ReadingLayoutConnector />
        </SettingsSectionView>
        <SettingsSectionView title={t("settings.playback")}>
          <AudioPreparationConnector />
          <SleepDefaultConnector />
        </SettingsSectionView>
        <SettingsSectionView title={t("settings.language")} spacing={1}>
          <LanguagePickerConnector />
        </SettingsSectionView>
        {account}
        <SettingsSectionView title={t("settings.about")} spacing={0.5}>
          <AboutView text={t("settings.aboutText")} build={`build ${build}`} />
        </SettingsSectionView>
      </SettingsScreenView>
    </SettingsSheet>
  );
}

function ThemePickerConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [variant, setVariant] = useAtom(themeVariant);
  const [mode, setMode] = useAtom(themeMode);
  return (
    <ThemePickerView
      paletteLabel={t("settings.palette")}
      palettes={VARIANT_OPTIONS.map(({ value }) => ({
        value,
        label: t(`theme.${value}`),
        swatches: variantSwatches(value),
      }))}
      variant={variant}
      onVariantChange={setVariant}
      modeLabel={t("settings.mode")}
      modes={THEME_MODES.map((value) => ({ value, label: t(`mode.${value}`) }))}
      mode={mode}
      onModeChange={setMode}
    />
  );
}

function FontPickerConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [font, setFont] = useAtom(readingFont);
  return (
    <FontPickerView
      label={t("settings.font")}
      fonts={FONT_PRESETS}
      value={font}
      current={getFontPreset(font)}
      onChange={setFont}
    />
  );
}

function ReadingLayoutConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [layout, setLayout] = useAtom(readingLayout);
  return (
    <ReadingLayoutView
      fontSize={{
        label: t("settings.fontSize"),
        hint: t("settings.fontSizeDesc"),
        value: nearestPreset(layout.fontScale, FONT_SCALE_PRESETS),
        options: FONT_SCALE_PRESETS.map((value) => ({
          value,
          label: `${Math.round(value * 100)}%`,
        })),
        onChange: (fontScale) => setLayout((prev) => ({ ...prev, fontScale })),
      }}
      margin={{
        label: t("settings.margin"),
        hint: t("settings.marginDesc"),
        value: nearestPreset(layout.contentMaxWidth, MARGIN_PRESETS),
        options: MARGIN_PRESETS.map((value) => ({ value, label: `${value}px` })),
        onChange: (contentMaxWidth) => setLayout((prev) => ({ ...prev, contentMaxWidth })),
      }}
      lineHeight={{
        label: t("settings.lineHeight"),
        hint: t("settings.lineHeightDesc"),
        value: nearestPreset(layout.lineHeight, LINE_HEIGHT_PRESETS),
        options: LINE_HEIGHT_PRESETS.map((value) => ({ value, label: value.toFixed(1) })),
        onChange: (lineHeight) => setLayout((prev) => ({ ...prev, lineHeight })),
      }}
    />
  );
}

function SleepDefaultConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [minutes, setMinutes] = useAtom(sleepDefaultMinutes);
  return (
    <SelectSettingView
      label={t("settings.sleepDefault")}
      hint={t("settings.sleepDefaultDesc")}
      value={minutes}
      options={[
        { value: 0, label: t("audiobook.sleepOff") },
        ...SLEEP_MINUTES.map((value) => ({
          value,
          label: t("settings.sleepMinutes", { minutes: value }),
        })),
      ]}
      onChange={setMinutes}
      testId="sleep-default"
    />
  );
}

function LanguagePickerConnector(): ReactNode {
  const { lang, setLang } = useAtomValue(i18n);
  return <LanguagePickerView languages={UI_LOCALES} value={lang} onChange={setLang} />;
}

/** The server's audio queue. It polls only while the retained settings surface
 *  is open, and shows nothing for a library without narration. */
export function AudioPreparationConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const queue = useAtomValue(narrationQueue);
  const attempt = useConstructResult(pauseNarration);
  const setPaused = useAtomSet(pauseNarration);
  useAtomMount(useSettingsSurfaceOpen() ? watchNarrationQueue : nothingToWatch);
  if (!queue || queue.total === 0) return null;

  const { paused, ready, total, running, waiting, failed } = queue;
  const activity = paused
    ? ` · ${t("speech.preparationPaused")}`
    : running > 0
    ? ` · ${t("speech.preparationRunning", { n: running })}`
    : "";
  return (
    <AudioPreparationView
      summary={t("speech.preparationSummary", { ready, total }) + activity}
      detail={t("speech.preparationDetail", { waiting, failed })}
      hint={t("speech.preparationHint")}
      actionLabel={t(paused ? "speech.resumePreparation" : "speech.pausePreparation")}
      busy={attempt.waiting}
      error={attempt.waiting ? undefined : Option.getOrUndefined(AsyncResult.error(attempt))?.message}
      onAction={() => setPaused(!paused)}
    />
  );
}

/** Downloads: what is stored, and the policy that decides what will be. */
export function OfflinePanelConnector({ visible = true }: { readonly visible?: boolean }): ReactNode {
  const { t } = useAtomValue(i18n);
  const { inBrowser } = useAtomValue(downloadCapabilities);
  const [strategy, setStrategy] = useAtom(preloadStrategy);
  const [wifiOnly, setWifiOnly] = useAtom(downloadWifiOnly);
  const hasAudio = useAtomValue(storesAudio);
  const network = useAtomValue(networkClass);
  const surfaceOpen = useSettingsSurfaceOpen();
  useAtomMount(surfaceOpen && visible ? watchDownloads : nothingToWatch);
  return (
    <OfflinePanelView
      browser={inBrowser && <BrowserDownloadsConnector />}
      description={t(inBrowser ? "pwa.description" : "offline.description")}
      strategy={{
        label: t("audioCache.strategy"),
        hint: t("audioCache.strategyHint"),
        value: strategy,
        options: PRELOAD_STRATEGIES.map((value) => ({ value, label: t(STRATEGY_LABELS[value]) })),
        onChange: setStrategy,
      }}
      wifiOnly={{
        label: t("offline.wifiOnly"),
        hint: t(inBrowser && network === "unknown" ? "pwa.networkHint" : "offline.wifiOnlyHint"),
        checked: wifiOnly,
        disabled: !hasAudio,
        onChange: setWifiOnly,
      }}
      cap={<DownloadCapConnector />}
      gauge={<DownloadGaugeConnector />}
      notes={<DownloadNotesConnector />}
    />
  );
}

const STRATEGY_LABELS = {
  book: "audioCache.strategyBook",
  ahead: "audioCache.strategyAhead",
  off: "audioCache.strategyOff",
} as const;

function DownloadGaugeConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const capGb = useAtomValue(downloadCapGb);
  const { usedBytes, textBytes, audioBytes, usedPct, targetPct, complete, waitingForWifi, speed, chapters } =
    useAtomValue(gauge);
  const label = waitingForWifi
    ? "offline.waitingWifi"
    : complete
    ? "offline.available"
    : speed !== undefined
    ? "offline.downloading"
    : "offline.content";
  // The chapter count needs the library's real size; without it a percentage
  // would be a guess, so the bytes stand alone.
  const count = chapters
    ? ` · ${chapters.done}/${chapters.total} ${t("offline.chapterAbbr")} · ${chapters.pct}%`
    : "";
  return (
    <DownloadGaugeView
      label={t(label)}
      usage={`${formatBytes(usedBytes)} / ${capGb} GB`}
      breakdown={`${t("offline.text")} ${formatBytes(textBytes)} · ${t("offline.audio")} ${formatBytes(audioBytes)}${count}`}
      speed={speed === undefined ? undefined : `↓ ${formatSpeed(speed)}`}
      usedPct={usedPct}
      targetPct={targetPct}
      tone={complete ? "complete" : waitingForWifi ? "waiting" : "normal"}
    />
  );
}

/** What needs the reader: downloads that stopped, and audio only they can delete. */
function DownloadNotesConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const trouble = useAtomValue(downloadTrouble);
  const kept = useAtomValue(keptAudioBytes);
  const retry = useAtomSet(retryDownloads);
  const removeKept = useAtomSet(removeKeptAudio);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      {trouble && (
        <DownloadNoteView
          text={t(trouble === "full" ? "offline.storageFull" : "offline.failing")}
          actionLabel={t("offline.tryAgain")}
          onAction={() => retry()}
        />
      )}
      {kept > 0 && (
        <DownloadNoteView
          text={t("offline.keptAudio", { size: formatBytes(kept) })}
          actionLabel={t("offline.removeKept")}
          onAction={() => setConfirming(true)}
        />
      )}
      <DeleteAudioDialogView
        open={confirming}
        title={t("offline.removeKeptTitle")}
        body={t("offline.removeKeptBody", { size: formatBytes(kept) })}
        cancelLabel={t("audiobook.cancel")}
        confirmLabel={t("offline.removeKept")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          removeKept();
          setConfirming(false);
        }}
      />
    </>
  );
}

function DownloadCapConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [capGb, setCapGb] = useAtom(downloadCapGb);
  const usedBytes = useAtomValue(gauge, (value) => value.usedBytes);
  const [unconfirmedGb, setUnconfirmedGb] = useState<number | null>(null);
  return (
    <>
      <DownloadCapView
        label={t("offline.maxStorage")}
        hint={t("offline.maxStorageHint")}
        capGb={capGb}
        presets={CAP_PRESETS_GB}
        onChange={(next) =>
          capDeletesDownloads(next, usedBytes) ? setUnconfirmedGb(next) : setCapGb(next)}
      />
      <DeleteAudioDialogView
        open={unconfirmedGb !== null}
        title={t("offline.lowerLimit")}
        body={t("offline.lowerLimitBody", {
          used: formatBytes(usedBytes),
          limit: unconfirmedGb ?? 0,
        })}
        cancelLabel={t("audiobook.cancel")}
        confirmLabel={t("offline.confirmDelete")}
        onCancel={() => setUnconfirmedGb(null)}
        onConfirm={() => {
          if (unconfirmedGb !== null) setCapGb(unconfirmedGb);
          setUnconfirmedGb(null);
        }}
      />
    </>
  );
}

function BrowserDownloadsConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { browserAudio, installed, canKeepStorage } = useAtomValue(downloadCapabilities);
  const [enabled, setEnabled] = useAtom(browserDownloads);
  const { persistent, quotaBytes } = useAtomValue(browserStorage);
  const attempt = useConstructResult(keepBrowserStorage);
  const keep = useAtomSet(keepBrowserStorage);
  useAtomMount(inspectBrowserStorage);
  const quota = quotaBytes === null
    ? ""
    : ` · ${t("pwa.quota", { gb: (quotaBytes / 1_073_741_824).toFixed(1) })}`;
  return (
    <BrowserDownloadsView
      notices={[
        ...(browserAudio ? [] : [t("pwa.audioUnsupported")]),
        ...(installed ? [] : [t("pwa.installHint")]),
      ]}
      label={t("pwa.downloads")}
      enabled={enabled}
      onEnabledChange={setEnabled}
      lifecycle={t("pwa.lifecycle")}
      storage={t(persistent ? "pwa.persistent" : "pwa.storageHint") + quota}
      keep={!persistent && canKeepStorage
        ? { label: t("pwa.keepDownloads"), busy: attempt.waiting, onKeep: () => keep() }
        : undefined}
      declined={AsyncResult.isFailure(attempt) ? t("pwa.storageDeclined") : undefined}
    />
  );
}
