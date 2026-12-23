import { canvas, frame, section } from "@construct/core/canvas";
import * as App from "./app.stories.tsx";
import * as Frame from "./frame.stories.tsx";
import * as GoToPlaying from "./go-to-playing.stories.tsx";
import * as NativeRelease from "./native-release.stories.tsx";
import * as Stage from "./reader-stage.stories.tsx";

const phone = { device: "iphone18Pro" } as const;
const tablet = { device: "ipadPro11" } as const;

export default canvas({
  title: "App",
  sections: [
    section("Whole app", [
      frame("Shelf", App.Shelf, phone),
      frame("Shelf, 中文", App.Shelf, { ...phone, fixture: "chinese" }),
      frame("Shelf, iPad", App.Shelf, tablet),
      frame("Book", App.Book, phone),
      frame("Book, iPad", App.Book, tablet),
      frame("Reading aloud", App.Speaking, phone),
      frame("Audiobook", App.Listening, phone),
      frame("Playing, generating, update waiting", App.Busy, phone),
      frame("Empty library", App.Empty, phone),
      frame("Offline shelf", App.Offline, phone),
      frame("Offline book", App.OfflineBook, phone),
      frame("Huge library", App.Huge, phone),
      frame("Huge contents, iPad", App.HugeContents, tablet),
      frame("Long text", App.LongLabels, phone),
    ]),
    section("Frame", [
      frame("Shelf in front", Frame.Shelf, phone),
      frame("Book in front", Frame.Book, phone),
      frame("Banner", Frame.Banner, phone),
      frame("Empty", Frame.Empty, phone),
      frame("Huge", Frame.Huge, phone),
    ]),
    section("Reader stage", [
      frame("Text", Stage.Text, phone),
      frame("Text, iPad", Stage.Text, tablet),
      frame("Reading aloud", Stage.Speaking, phone),
      frame("Audiobook", Stage.Audiobook, phone),
      frame("Offline", Stage.Offline, phone),
      frame("Huge", Stage.Huge, phone),
      frame("No book", Stage.Empty, phone),
      frame("Long text", Stage.LongLabels, phone),
    ]),
    section("Go to what is playing", [
      frame("Elsewhere", GoToPlaying.Elsewhere, phone),
      frame("Already there", GoToPlaying.AlreadyThere, phone),
      frame("Nothing playing", GoToPlaying.Empty, phone),
    ]),
    section("Native release", [
      frame("Update available", NativeRelease.Waiting, phone),
      frame("Update required", NativeRelease.Required, phone),
      frame("Long notes", NativeRelease.LongNotes, phone),
      frame("No release channel", NativeRelease.Empty, phone),
      frame("Unreadable manifest", NativeRelease.Unreadable, phone),
    ]),
  ],
});
