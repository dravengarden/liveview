// Content vocabulary: the catalog, chapter trees, documents, read-along units
// and reading progress, as the server serves them.

import type { ChapterVoices } from "@/audio/voice-model.domain";

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: TreeNode[];
  /** Per-language sidebar titles (lang code → title) for `book.toml` spine
   *  chapters whose H1 differs by edition. The sidebar shows
   *  `titles[currentLang] ?? name`. Absent for plain file-tree nodes. */
  titles?: Record<string, string> | null;
  /** Voice summaries loaded atomically with titles, keyed by edition language. */
  audio?: Record<string, ChapterVoices>;
}

export type FileType =
  | "markdown"
  | "image"
  | "pdf"
  | "html"
  | "csv"
  | "json"
  | "excalidraw"
  | "latex"
  | "typst"
  | "interactive-view"
  | "unknown";

export interface FileContent {
  path: string;
  /** Language edition actually served (may differ from the requested lang when
   *  the page is missing there and the server fell back to the base edition). */
  lang: string;
  file_type: FileType;
  content: string;
}

/** A document's saved reading position (scroll as a 0..1 ratio of scrollable
 *  height). `updated_at` is Unix epoch ms; rows arrive newest-first per book. */
export interface ProgressEntry {
  path: string;
  scroll: number;
  updated_at: number;
}

/** A book's "continue reading" state for the landing page: which chapter the
 *  reader last opened, a human label for it, and how far into it (0..1). */
export interface ReadingProgress {
  /** Virtual doc path (`<slug>/<chapter>`) to resume. */
  path: string;
  /** Display title of that chapter (current UI edition, falling back to name). */
  chapterLabel: string;
  /** Scroll position within the chapter, 0..1. */
  scroll: number;
  /** Book-level progress, 0..1: (resume chapter's index in the spine + its
   *  in-chapter scroll) / total chapters. This is what the shelf meter shows —
   *  "how far through the whole book" — so being at the top of chapter 11 of 14
   *  reads ~71%, not the 0% the in-chapter `scroll` alone would give. Falls back
   *  to `scroll` when the chapter isn't found in the loaded spine. */
  fraction: number;
  /** When this position was last written (Unix epoch ms) — drives the shelf's
   *  "last opened" stamp and its default most-recent-first ordering. */
  updatedAt: number;
}

/** A book's continue state split by rendition, for the shelf card. A text+audio
 *  book carries BOTH (read 35% / listen 13%) so the card shows them side by
 *  side; a text-only or audio-only book carries just the one. Either side is
 *  absent when that rendition was never opened. */
export interface BookProgress {
  text?: ReadingProgress;
  audio?: ReadingProgress;
}

/** A language edition of a book, for the in-book language switcher. */
export interface LangInfo {
  lang: string;
  label: string;
}

/** A reading mode of a book (text vs audio), for the rendition switcher. Each
 *  rendition carries its own default language + language list — the lang
 *  switcher shows the *active* rendition's `langs`. */
export interface RenditionInfo {
  kind: "text" | "audio";
  /** Mode-toggle label (e.g. "阅读" / "听书"). */
  label: string;
  default_lang: string;
  langs: LangInfo[];
}

/** A book as shown on the landing "bookshelf". */
export interface Book {
  label: string;
  slug: string;
  description?: string | null;
  /** Author-owned keywords. `facet.value` opts into a derived filter facet. */
  tags?: string[];
  /** The series/collection this book belongs to (e.g. "Reference Guides"), used by
   *  the shelf's optional group-by-series view. Null/empty ⇒ ungrouped. */
  collection?: string | null;
  /** Optional credit line shown on the shelf card (book.toml `author`).
   *  Null/empty ⇒ no byline. */
  author?: string | null;
  /** Whether a cover image is available at `/api/cover?book=<slug>`. */
  cover: boolean;
  /** Whether wide artwork is available at `/api/backdrop?book=<slug>`. */
  backdrop: boolean;
  /** Which rendition kind the book opens in. */
  default_rendition: string;
  /** Every reading mode the book offers (always ≥1). */
  renditions: RenditionInfo[];
  /** Mirrors the default rendition's languages, for back-compat. Prefer the
   *  active rendition's `langs` from {@link renditions}. */
  default_lang: string;
  langs: LangInfo[];
  /** `true` for a `book.toml`-driven book → "book" mode: the sidebar is a
   *  clean, titled spine (no root folder, no file icons). `false` for a plain
   *  `[[book]]`/`[[mount]]` → "docs" mode: the raw filesystem tree. */
  manifest: boolean;
  /** Deploy-time stamps (unix ms): when the book first appeared on the shelf,
   *  and the last sync that changed its content. 0 ⇒ never stamped (hide). */
  created_at: number;
  updated_at: number;
}

/** Read-along narration text: the chapter stripped to speakable sentences.
 *  Sentence index = the `data-sent` anchor and the {@link Mark} index. */
export interface SpokenContent {
  lang: string;
  sentences: string[];
}

/** One sentence's time range into the concatenated chapter audio (ms). */
export interface Mark {
  idx: number;
  start_ms: number;
  end_ms: number;
}

/** Kind of a read-along unit (`/api/units`). Non-prose kinds carry no spoken
 *  text yet (narrated later, or skipped); they let the highlight step over /
 *  outline the block in place. */
export type UnitKind = "prose" | "image" | "math" | "code" | "table" | "html";

/** One read-along unit: a prose sentence or a classified non-prose block.
 *  `idx` matches the {@link Mark} index; `blk` is the ordinal of the top-level
 *  rendered block it lives in (the in-place-highlight anchor). */
export interface Unit {
  idx: number;
  kind: UnitKind;
  blk: number;
  /** 1-based source line of the unit's top-level block — the stable highlight
   *  anchor, matching the `data-sourcepos="<line>:…"` the server emits on that
   *  block. Preferred over `blk` (which relies on counting `body.children`). */
  line: number;
  text: string;
}

/** Response of `/api/units` — the richer sibling of {@link SpokenContent}. */
export interface SpokenUnits {
  lang: string;
  units: Unit[];
}
