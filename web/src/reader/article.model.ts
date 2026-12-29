import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { serviceAtom, storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import { Playback } from "@/playback/playback.service.ts";
import { splitFences } from "./article.domain.ts";
import { narrates } from "./readAlong.domain.ts";
import { Article, ReadAlong, ReaderNavigation } from "./reader.service.ts";

export const article = serviceAtom("article", Article);
export const readAlong = serviceAtom("read-along", ReadAlong);

const chapter = storeAtom("article chapter", Effect.map(ReaderNavigation, (s) => s.chapter));
const transport = storeAtom("article transport", Effect.map(Playback, (s) => s.transport));

const owner = Atom.make((get) => get(chapter).owner);
const body = Atom.make((get) => get(chapter).content ?? "");
/** The open chapter's HTML, with its Interactive View fences taken out. */
export const articleHtml = Atom.make((get) => {
  const { published } = get(chapter);
  const page = get(owner);
  const documentKey = JSON.stringify([page?.path, page?.lang, page?.rendition, published?.hash]);
  return { documentKey, ...(published ? { html: get(body), fences: [], published } : splitFences(get(body))) };
});

/** Attaches enrichment, scroll restoration and read-along to the rendered
 *  chapter. A new function only when the chapter changes. */
export const articleMount = Atom.make((get) => {
  const { html, fences, published } = get(articleHtml);
  const shownIn = get(owner);
  const open = shownIn?.path ?? null;
  return get(article).mount({
    html,
    fences,
    published,
    path: open ?? "",
    edition: shownIn ?? { lang: "", rendition: "text" },
    section: shownIn?.section,
    // As of this chapter: starting or stopping playback must not mount it again.
    narrated: narrates(get.once(transport).nowPlaying, open),
  });
});

export const articleEmbeds = storeAtom("article embeds", Effect.map(Article, (s) => s.embeds));
export const articleFigures = storeAtom("article figures", Effect.map(Article, (s) => s.figures));
export const openFigure = writableStoreAtom("open figure", Effect.map(Article, (s) => s.openFigure));

export const readAlongFollowing = storeAtom(
  "read-along following",
  Effect.map(ReadAlong, (s) => s.following),
);
