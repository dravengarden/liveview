// A made-up library of the size a reader keeps offline: about 31,000 stored
// bodies, 150 MB and 32,000 paths. Its words are drawn from a short list.

import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export interface PublishedBody {
  readonly path: string;
  readonly kind: string;
  readonly hash: string;
  readonly bytes: number;
  readonly url: string;
  /** Audio is a file of the native app, so it has no body here. */
  readonly body: string | undefined;
}

export interface Library {
  readonly root: string;
  readonly files: readonly PublishedBody[];
}

export const BOOKS = 320;
export const CHAPTERS = 20;
const IMAGES = 24;
const NARRATED = 100;
/** Books that the second publication changes: enough that a device adopts for
 *  a while and that most lists change. */
const CHANGED_BOOKS = 160;
/** Of these, the ones with new words in every chapter: a device fetches such a
 *  book in one answer. */
export const REWRITTEN_BOOKS = 40;

const WORDS = (
  "amber basin cedar delta ember fjord grove harbor inlet jetty knoll ledge meadow " +
  "north orchard pebble quarry ridge summit thicket upland valley willow yonder"
).split(" ");

const encoder = new TextEncoder();
export const digest = (body: string): string => bytesToHex(blake3(encoder.encode(body)));

/** Deterministic and quick; the words only have to differ. */
function words(seed: number, size: number): string {
  let state = (seed * 2_654_435_761 + 1) >>> 0;
  const out: string[] = [];
  for (let length = 0; length < size;) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const word = WORDS[(state >>> 16) % WORDS.length] ?? "";
    out.push(out.length % 60 === 59 ? `${word}.\n\n` : word);
    length += word.length + 1;
  }
  return out.join(" ");
}

export const slugOf = (book: number): string => `book-${String(book).padStart(3, "0")}`;
/** Every book opens at its README; the rest are numbered. */
export const chapterName = (chapter: number): string =>
  chapter === 0 ? "README.md" : `${String(chapter).padStart(2, "0")}-chapter.md`;
export const titleOf = (book: number, chapter: number): string => `Place ${book}.${chapter}`;

const blob = (path: string, kind: string, body: string, url?: string): PublishedBody => {
  const hash = digest(body);
  return { path, kind, hash, bytes: body.length, url: url ?? `/api/blob/${hash}`, body };
};

const derived = (path: string, kind: string, hash: string, url: string, body: unknown): PublishedBody => ({
  path, kind, hash, bytes: 0, url, body: JSON.stringify(body),
});

function chapterFiles(book: number, chapter: number, edition: number): PublishedBody[] {
  const slug = slugOf(book);
  const seed = book * 100 + chapter;
  const doc = `${slug}/text/en/${chapterName(chapter)}`;
  const path = `${slug}/${chapterName(chapter)}`;
  const query = `path=${path}&lang=en&rendition=text`;
  const image = `<img src="img/${String(chapter % IMAGES).padStart(2, "0")}.svg" alt="" />`;
  // The server renders markdown, so what is stored is HTML.
  const content = `<h1>${titleOf(book, chapter)}</h1><p>Edition ${edition}.</p><p>${image}</p><p>${
    words(seed, 10_500).replaceAll("\n\n", "</p><p>")
  }</p>`;
  const source = digest(content);
  const files: PublishedBody[] = [
    {
      path: doc, kind: "text", hash: source, bytes: content.length, url: `/api/file?${query}`,
      body: JSON.stringify({ path, lang: "en", file_type: "markdown", content }),
    },
    derived(`${doc}#spoken`, "spoken", `${source}:spoken`, `/api/spoken?${query}`, {
      lang: "en", sentences: [`Edition ${edition}.`, words(seed + 1, 5_000)],
    }),
    derived(`${doc}#units`, "units", `${source}:units`, `/api/units?${query}`, {
      lang: "en", units: [`Edition ${edition}.`, words(seed + 2, 4_000)],
    }),
  ];
  if (book <= NARRATED) {
    const hash = digest(`voice ${seed} ${edition}`);
    files.push({ path: `${doc}#audio`, kind: "audio", hash, bytes: 900_000, url: `/api/audio?${query}`, body: undefined });
    files.push(blob(`${doc}#marks`, "marks", JSON.stringify([{ t: edition, text: words(seed + 3, 2_000) }])));
  }
  return files;
}

function bookFiles(book: number, edition: number): PublishedBody[] {
  const slug = slugOf(book);
  const svg = (name: string, size: number): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><!-- ${slug} ${name} ${words(book, size)} --></svg>`;
  return [
    ...Array.from({ length: CHAPTERS }, (_, chapter) =>
      // In the other books one chapter in four has new words.
      chapterFiles(book, chapter, book <= REWRITTEN_BOOKS || chapter % 4 === 0 ? edition : 1)).flat(),
    ...Array.from({ length: IMAGES }, (_, image) => {
      const name = `${String(image).padStart(2, "0")}.svg`;
      return blob(`${slug}/text/en/img/${name}#asset`, "asset", svg(name, 2_500));
    }),
    blob(`${slug}/@cover`, "cover", svg("cover", 6_000), `/api/cover?book=${slug}`),
    blob(`${slug}/@card-backdrop`, "card-backdrop", svg("card", 6_000), `/api/card-backdrop?book=${slug}`),
  ];
}

const langs = [{ lang: "en", label: "English" }];

function listFiles(editions: readonly number[]): PublishedBody[] {
  const list = (url: string, body: unknown): PublishedBody => {
    const text = JSON.stringify(body);
    return { path: url, url, kind: "list", bytes: 0, hash: `${digest(text)}:${url}`, body: text };
  };
  const tree = editions.map((edition, at) => {
    const slug = slugOf(at + 1);
    return {
      name: `Book ${at + 1}`, path: slug, is_dir: true,
      children: Array.from({ length: CHAPTERS }, (_, chapter) => ({
        name: `${titleOf(at + 1, chapter)}${edition > 1 ? `, edition ${edition}` : ""}`,
        path: `${slug}/${chapterName(chapter)}`, is_dir: false, children: [],
      })),
    };
  });
  const books = editions.map((edition, at) => ({
    label: `Book ${at + 1}`, slug: slugOf(at + 1), description: `Edition ${edition}`,
    tags: [], collection: null, author: null, cover: true, backdrop: true,
    default_rendition: "text", default_lang: "en", langs,
    renditions: [{ kind: "text", label: "Read", default_lang: "en", langs }],
    spine: true, created_at: at, updated_at: at,
  }));
  return [
    list("/api/books", books),
    list("/api/tree", tree),
    list("/api/tree?rendition=text", tree),
    list("/api/tree?rendition=audio", []),
    ...tree.map((book) => list(`/api/contents/${book.path}?rendition=text`, [book])),
  ];
}

/** The library as it was downloaded (1), or after half of its books changed (2). */
export function library(edition: 1 | 2, count = BOOKS): Library {
  const editions = Array.from({ length: count }, (_, at) => at < CHANGED_BOOKS ? edition : 1);
  return {
    root: `root-${edition}`,
    files: [...editions.flatMap((of, at) => bookFiles(at + 1, of)), ...listFiles(editions)],
  };
}

/** What `/api/pack` (every list) or `/api/pack/<slug>` sends, unpacked. */
export function packLines({ files }: Library, address: string): string | undefined {
  const slug = address.slice("/api/pack/".length);
  const held = files.filter(({ kind, path }) =>
    slug === ""
      ? kind === "list"
      : /^(text|spoken|units|marks)$/.test(kind) && path.startsWith(`${slug}/`));
  if (held.length === 0) return undefined;
  return held.map(({ hash, kind, body = "" }) => `${JSON.stringify({ hash, kind, digest: digest(body), body })}\n`).join("");
}
