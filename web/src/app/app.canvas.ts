import { canvas, frame, section } from "@construct/core/canvas";
import {
  Book as AppBook,
  Busy as AppBusy,
  Empty as AppEmpty,
  Huge as AppHuge,
  HugeContents as AppHugeContents,
  Listening as AppListening,
  LongLabels as AppLongLabels,
  Offline as AppOffline,
  OfflineBook as AppOfflineBook,
  Shelf as AppShelf,
  SignedOutShelf as AppSignedOutShelf,
  Speaking as AppSpeaking,
} from "./app.stories.tsx";
import {
  Banner as FrameBanner,
  Book as FrameBook,
  Empty as FrameEmpty,
  Huge as FrameHuge,
  Shelf as FrameShelf,
} from "./frame.stories.tsx";
import {
  AlreadyThere as GoToPlayingAlreadyThere,
  Elsewhere as GoToPlayingElsewhere,
  Empty as GoToPlayingEmpty,
} from "./go-to-playing.stories.tsx";
import {
  Audiobook as StageAudiobook,
  Empty as StageEmpty,
  Huge as StageHuge,
  LongLabels as StageLongLabels,
  Offline as StageOffline,
  Speaking as StageSpeaking,
  Text as StageText,
} from "./reader-stage.stories.tsx";

export default canvas({
  title: "App",
  sections: [
    section("Whole app", [
      frame("Shelf", AppShelf, { device: "iphone18Pro" }),
      frame("Shelf, 中文", AppShelf, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Shelf, iPad", AppShelf, { device: "ipadPro11" }),
      frame("Shelf, desktop", AppShelf, { device: "desktop-1280" }),
      frame("Book", AppBook, { device: "iphone18Pro" }),
      frame("Book, iPad", AppBook, { device: "ipadPro11" }),
      frame("Book, desktop", AppBook, { device: "desktop-1280" }),
      frame("Reading aloud", AppSpeaking, { device: "iphone18Pro" }),
      frame("Audiobook", AppListening, { device: "iphone18Pro" }),
      frame("Audiobook, desktop", AppListening, { device: "desktop-1280" }),
      frame("Playing, generating, update waiting", AppBusy, { device: "iphone18Pro" }),
      frame("Playing, generating, update waiting, desktop", AppBusy, { device: "desktop-1280" }),
      frame("Empty library", AppEmpty, { device: "iphone18Pro" }),
      frame("Offline shelf", AppOffline, { device: "iphone18Pro" }),
      frame("Signed out shelf", AppSignedOutShelf, { device: "iphone18Pro" }),
      frame("Offline book", AppOfflineBook, { device: "iphone18Pro" }),
      frame("Huge library", AppHuge, { device: "iphone18Pro" }),
      frame("Huge contents, iPad", AppHugeContents, { device: "ipadPro11" }),
      frame("Huge contents, iPad, desktop", AppHugeContents, { device: "desktop-1280" }),
      frame("Long text", AppLongLabels, { device: "iphone18Pro" }),
      frame("Long text, desktop", AppLongLabels, { device: "desktop-1280" }),
    ]),
    section("Frame", [
      frame("Shelf in front", FrameShelf, { device: "iphone18Pro" }),
      frame("Book in front", FrameBook, { device: "iphone18Pro" }),
      frame("Banner", FrameBanner, { device: "iphone18Pro" }),
      frame("Empty", FrameEmpty, { device: "iphone18Pro" }),
      frame("Huge", FrameHuge, { device: "iphone18Pro" }),
    ]),
    section("Reader stage", [
      frame("Text", StageText, { device: "iphone18Pro" }),
      frame("Text, iPad", StageText, { device: "ipadPro11" }),
      frame("Text, desktop", StageText, { device: "desktop-1280" }),
      frame("Reading aloud", StageSpeaking, { device: "iphone18Pro" }),
      frame("Audiobook", StageAudiobook, { device: "iphone18Pro" }),
      frame("Offline", StageOffline, { device: "iphone18Pro" }),
      frame("Huge", StageHuge, { device: "iphone18Pro" }),
      frame("No book", StageEmpty, { device: "iphone18Pro" }),
      frame("Long text", StageLongLabels, { device: "iphone18Pro" }),
    ]),
    section("Go to what is playing", [
      frame("Elsewhere", GoToPlayingElsewhere, { device: "iphone18Pro" }),
      frame("Already there", GoToPlayingAlreadyThere, { device: "iphone18Pro" }),
      frame("Nothing playing", GoToPlayingEmpty, { device: "iphone18Pro" }),
    ]),
  ],
});
