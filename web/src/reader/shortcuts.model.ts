import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { serviceAtom } from "@/app/store-atom.ts";
import { Playback } from "@/playback/playback.service.ts";
import { onPlayingBook } from "./readAlong.domain.ts";
import { ReaderNavigation, ReaderPage } from "./reader.service.ts";
import { SEEK_STEP_S, shortcutAction, shortcuts, steppedRate } from "./shortcuts.domain.ts";

const page = serviceAtom("keyboard page", ReaderPage);
const player = serviceAtom("keyboard player", Playback);
const location = serviceAtom(
  "keyboard location",
  Effect.map(ReaderNavigation, (s) => s.location),
);

/** Whether the cheat-sheet is open. */
export const shortcutsOpen = Atom.make(false);

export const shortcutGroups = Atom.make((get) => shortcuts(get(page).appleKeyboard));

/** Listens to the desktop keyboard; mount once. */
export const keyboard = Atom.make((get) => {
  const { appleKeyboard, listenKeys } = get.once(page);
  const { commands, transport: playback } = get.once(player);
  const view = get.once(location);
  const { registry } = get;

  get.addFinalizer(listenKeys((press) => {
    const transport = playback.get();
    const action = shortcutAction(press, {
      apple: appleKeyboard,
      playback: transport.nowPlaying !== null &&
        (transport.playing || transport.buffering || onPlayingBook(transport.nowPlaying, view.get())),
    });
    switch (action) {
      case null:
        return false;
      case "closeHelp":
        registry.set(shortcutsOpen, false);
        return false;
      case "help":
        registry.set(shortcutsOpen, !registry.get(shortcutsOpen));
        break;
      case "prevChapter":
        commands.prevChapter();
        break;
      case "nextChapter":
        commands.nextChapter();
        break;
      case "slower":
      case "faster":
        commands.setRate(steppedRate(transport.rate, action === "faster" ? 1 : -1));
        break;
      case "playPause":
        commands.togglePlay();
        break;
      case "back":
        commands.skip(-SEEK_STEP_S);
        break;
      case "forward":
        commands.skip(SEEK_STEP_S);
        break;
    }
    return true;
  }));
});
