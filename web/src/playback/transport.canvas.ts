import { canvas, frame, section } from "@construct/core/canvas";
import {
  Bar,
  BarFailed,
  BarQueued,
  BarSleepArmed,
  CompactBar,
  ReadAlong,
  ReadAlongBuffering,
  ReadAlongEmpty,
  ReadAlongFailed,
  ReadAlongHuge,
  ReadAlongWithoutTranscript,
  Settings,
  SettingsSaveRefused,
  SettingsUnavailable,
  Sheet,
  SheetConfirmingStop,
  SheetGenerating,
  SheetHuge,
  SheetPaused,
  SheetSynthesisFailed,
  SheetVerbose,
} from "./transport.stories.tsx";

const phone = { device: "iphone18Pro" } as const;
const tablet = { device: "ipadPro11" } as const;

export default canvas({
  title: "Playback transport",
  sections: [
    section("Read-along page", [
      frame("Playing", ReadAlong, phone),
      frame("Playing, dark", ReadAlong, { ...phone, theme: "dark" }),
      frame("Playing, iPad", ReadAlong, tablet),
      frame("Nothing loaded", ReadAlongEmpty, phone),
      frame("Huge chapter", ReadAlongHuge, phone),
      frame("Buffering keeps the timeline", ReadAlongBuffering, phone),
      frame("Transcript unavailable", ReadAlongWithoutTranscript, phone),
      frame("Audio failed", ReadAlongFailed, phone),
    ]),
    section("Transport bar", [
      frame("Playing", Bar, phone),
      frame("Playing, iPad", Bar, tablet),
      frame("Sleep timer armed", BarSleepArmed, phone),
      frame("Voice queued", BarQueued, phone),
      frame("Synthesis failed", BarFailed, phone),
      frame("Compact", CompactBar, phone),
    ]),
    section("Playback sheet", [
      frame("Playing", Sheet, phone),
      frame("Playing, dark", Sheet, { ...phone, theme: "dark" }),
      frame("Playing, 中文", Sheet, { ...phone, fixture: "chinese" }),
      frame("Playing, iPad", Sheet, tablet),
      frame("Paused", SheetPaused, phone),
      frame("Huge", SheetHuge, phone),
      frame("Generating a voice", SheetGenerating, phone),
      frame("Synthesis failed", SheetSynthesisFailed, phone),
      frame("Stop asks first", SheetConfirmingStop, phone),
      frame("Long text", SheetVerbose, phone),
    ]),
    section("Audio settings", [
      frame("Chapter overrides", Settings, phone),
      frame("Server without policies", SettingsUnavailable, phone),
      frame("Save refused", SettingsSaveRefused, phone),
    ]),
  ],
});
