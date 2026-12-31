import { findChapter, type Chapter } from "./content.ts";
import {
  digest,
  empty,
  fail,
  object,
  record,
  str,
  time,
  utf8,
  type Store,
  type Row,
  type Statement,
} from "./store.ts";

const bitrates = [32, 48, 64, 96, 128, 160];
const kokoro = ["kokoro:af_heart", "kokoro:af_bella"];
interface Options {
  voices?: string[];
  default_voice?: string;
  speed_percent?: number;
  bitrate_kbps?: number;
  pronunciations?: Record<string, string>;
  omit_speakers?: string[];
  generation?: string;
}
interface Config extends Options {
  languages?: Record<string, Options | string>;
  chapters?: Record<string, Options | string>;
}
interface Key {
  book_slug: string;
  rendition: string;
  lang: string;
  rel_path: string;
}
interface Source extends Key {
  audio_voice: string | null;
  audio_hash: string | null;
  marks_hash: string | null;
  audio_size: number | null;
  silent: number;
  job_status: string | null;
  profile: string;
  recipe: string;
  status: string;
  speech_hash: string;
}
type Layers = { global: Config; book: Config; rendition: Config };
const valid = (v: string) =>
  kokoro.includes(v) ||
  (/^(edge:)?[a-z0-9-]+Neural$/i.test(v) && v.split("-").length >= 3 && v.replace(/^edge:/, "").length < 100);
function validate(v: unknown, nested = false): Config {
  if (!record(v)) return fail(422);
  const config: Config = {};
  for (const [key, value] of Object.entries(v)) {
    switch (key) {
      case "generation":
        if (!["all", "on_demand"].includes(str(value))) fail(422);
        break;
      case "voices": {
        if (!Array.isArray(value)) return fail(422);
        const voices = value.map(str);
        if (!voices.length || voices.length > 8) fail(400, "speech allows 1 to 8 voices");
        for (const voice of voices)
          if (!valid(voice) || voices.indexOf(voice) !== voices.lastIndexOf(voice))
            fail(400, "invalid or duplicate speech voice: " + voice);
        config.voices = voices;
        break;
      }
      case "default_voice":
        config.default_voice = str(value);
        if (!valid(config.default_voice)) fail(400, "invalid default voice");
        break;
      case "bitrate_kbps":
        if (typeof value !== "number" || !bitrates.includes(value))
          return fail(400, "bitrate_kbps must be 32, 48, 64, 96, 128 or 160");
        config.bitrate_kbps = value;
        break;
      case "speed_percent":
        if (typeof value !== "number" || !Number.isInteger(value) || value < 50 || value > 150)
          return fail(400, "speed_percent must be between 50 and 150");
        config.speed_percent = value;
        break;
      case "omit_speakers":
        if (!Array.isArray(value) || value.length > 32 || value.some((x) => !str(x) || utf8(x).length > 80))
          return fail(400, "speaker names must be nonempty and bounded");
        config.omit_speakers = value.map(str);
        break;
      case "pronunciations": {
        if (
          !record(value) ||
          Object.keys(value).length > 256 ||
          Object.entries(value).some(
            ([k, x]) => !k.trim() || utf8(k).length > 100 || !str(x).trim() || utf8(str(x)).length > 300,
          )
        )
          return fail(400, "pronunciations require at most 256 bounded nonempty replacements");
        config.pronunciations = Object.fromEntries(Object.entries(value).map(([k, x]) => [k, str(x)]));
        break;
      }
      case "languages":
      case "chapters": {
        if (nested || !record(value)) return fail(422);
        if (Object.keys(value).length > (key === "languages" ? 128 : 10000))
          fail(400, "too many speech overrides");
        const overrides: Record<string, Options | string> = Object.create(null);
        for (const [k, x] of Object.entries(value)) {
          if (typeof x === "string") {
            validate({ default_voice: x }, true);
            overrides[k] = x;
          } else {
            const opts = validate(x, true);
            if (Object.keys(opts).length) overrides[k] = opts;
          }
        }
        if (Object.keys(overrides).length) config[key] = overrides;
        break;
      }
      default:
        return fail(422);
    }
  }
  if (config.voices && config.default_voice && !config.voices.includes(config.default_voice))
    fail(400, "default_voice must be included in this scope's voices");
  return config;
}
type Home = { installed_voices: string[]; default_voice: string | null; engine: boolean };
export async function reportVoices(s: Store, v: Record<string, unknown>) {
  const ids = v.installed_voices;
  if (
    !Array.isArray(ids) ||
    ids.length > kokoro.length ||
    ids.some((id) => !kokoro.includes(id)) ||
    new Set(ids).size !== ids.length
  )
    fail(400);
  if (v.default_voice != null && (typeof v.default_voice !== "string" || !valid(v.default_voice))) fail(400);
  const res = await s.hub("voices", {
    method: "POST",
    body: JSON.stringify({ installed_voices: ids, default_voice: v.default_voice ?? null, engine: true }),
  });
  if (!res.ok) fail(503);
  if (res.status !== 204) {
    const counts = (await res.json()) as { rows_read: number; rows_written: number };
    s.counts.rows_written += counts.rows_written;
    s.counts.rows_read += counts.rows_read;
  }
  return empty();
}
export async function homeSpeech(s: Store): Promise<Home> {
  const res = await s.hub("voices");
  if (!res.ok) fail(503);
  return (
    ((await res.json()) as Home | null) ?? {
      installed_voices: s.env.KOKORO ? kokoro : [],
      default_voice: s.env.TTS_VOICE ?? null,
      engine: !!s.env.SPEECH_ENGINE,
    }
  );
}

// Match SpeechOptions::default_for. Only inherited rendition and server
// voices get a language fallback. Explicit policy overrides take precedence.
function matchesLanguage(v: string, lang: string) {
  const language = lang.split("-")[0];
  return v.startsWith("kokoro:") ? language === "en" : v.replace(/^edge:/, "").startsWith(language + "-");
}
function languageDefault(lang: string, legacy?: string) {
  if (legacy !== undefined && matchesLanguage(legacy, lang)) return legacy;
  switch (lang.split("-")[0]) {
    case "en":
      return "en-US-EmmaMultilingualNeural";
    case "zh":
      return "zh-CN-XiaoxiaoNeural";
    default:
      return legacy ?? "en-US-EmmaMultilingualNeural";
  }
}
function effective(policy: Layers, lang: string, path: string, legacy?: string) {
  const o: Options = {},
    sources: Record<string, string> = {};
  function overlay(name: string, v?: Config | string) {
    if (!v) return;
    for (const [k, x] of Object.entries(typeof v === "string" ? { default_voice: v } : v)) {
      if (k === "languages" || k === "chapters" || k === "generation") continue;
      Reflect.set(o, k, x);
      sources[k] = name;
    }
  }
  for (const [n, c] of Object.entries(policy)) {
    overlay(n, c);
    overlay(n + ":language", c.languages?.[lang]);
  }
  for (const [n, c] of Object.entries(policy))
    for (const k of [path, lang + "/" + path]) overlay(n + ":chapter", c.chapters?.[k]);
  const voice =
    o.default_voice ??
    o.voices?.find((v) => matchesLanguage(v, lang)) ??
    o.voices?.[0] ??
    languageDefault(lang, legacy);
  const recipe = (voice: string) =>
    "speech-v1:" +
    JSON.stringify({
      voice,
      revision: kokoro.includes(voice) ? "kokoro-f3ff3571-misaki-20250616-v2" : "edge-v1",
      pronunciations: Object.fromEntries(
        Object.entries(o.pronunciations ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
      omit_speakers: o.omit_speakers ?? [],
      bitrate_kbps: o.bitrate_kbps === 96 ? undefined : o.bitrate_kbps,
      speed_percent: o.speed_percent === 100 ? undefined : o.speed_percent,
    });
  const configured = Object.keys(o).length > 0;
  return {
    recipe,
    voice,
    encoded: configured ? recipe(voice) : voice,
    voices: [...new Set([...(o.voices ?? []), voice])],
    configured,
    bitrate_kbps: configured ? (o.bitrate_kbps ?? 96) : 24,
    speed_percent: o.speed_percent ?? 100,
    sources,
  };
}
export function policies(home: Home, rows: Row[], voices: Row[]) {
  const configs = new Map<string, Config>(
    rows.map((r) => [r.book_slug + "/" + r.rendition, JSON.parse(String(r.config))]),
  );
  const legacy = new Map(voices.map((r) => [r.book_slug + "/" + r.kind, r.voice]));
  function layers(b: string, r: string) {
    return {
      global: configs.get("/") ?? {},
      book: configs.get(b + "/") ?? {},
      rendition: configs.get(b + "/" + r) ?? {},
    };
  }
  function options(k: Key) {
    const v = legacy.get(k.book_slug + "/" + k.rendition) ?? legacy.get(k.book_slug + "/audio");
    return effective(
      layers(k.book_slug, k.rendition),
      k.lang,
      k.rel_path,
      typeof v === "string" ? v : (home.default_voice ?? undefined),
    );
  }
  return { layers, options, configs };
}
export function choices(
  home: Home,
  slug: string,
  on: boolean,
  p: ReturnType<typeof policies>,
  sources: Source[],
  variants: Source[],
) {
  const { installed_voices } = home;
  // Both projections are ordered by language and relative path within
  // rendition. Rust emits the text group first even when SQL sorts audio first.
  const ordered = ["text", "audio"].flatMap((kind) => sources.filter((c) => c.rendition === kind));
  const chapters = ordered.map((row) => {
    const k = { ...row, book_slug: slug };
    const { voice, configured, voices, recipe, bitrate_kbps, speed_percent, sources } = p.options(k);
    const list = (configured ? voices : []).map((id) => {
      const encoded = recipe(id);
      const label = kokoro.includes(id)
        ? (id.endsWith("heart") ? "Heart" : "Bella") + " · English (US)"
        : id
            .replace(/^edge:/, "")
            .replace(/Neural$/, "")
            .replaceAll("-", " · ");
      const baked = row.audio_voice === encoded && row.audio_hash && row.marks_hash;
      const a = baked
        ? row
        : variants.find(
            (v) =>
              v.rendition === row.rendition &&
              v.lang === row.lang &&
              v.rel_path === row.rel_path &&
              v.profile === digest(encoded),
          );
      return {
        id,
        label,
        status: baked ? "ready" : (a?.status ?? (id === voice ? row.job_status : null) ?? "available"),
        audio_hash: a?.audio_hash ?? null,
        marks_hash: a?.marks_hash ?? null,
        bytes: a?.audio_size ?? null,
      };
    });
    return {
      id: row.rendition + "/" + row.lang + "/" + row.rel_path,
      default_voice: voice,
      voices: list,
      effective: { default_voice: voice, bitrate_kbps, speed_percent, sources },
      encoding: {
        container: "caf",
        codec: "mp3",
        sample_rate_hz: 24000,
        channels: 1,
        bitrate_kbps,
        speed_percent,
      },
      ...(row.silent
        ? { silent: true }
        : !configured
          ? { status: row.audio_hash ? "ready" : (row.job_status ?? "available") }
          : {}),
    };
  });
  const layers = (r: string) => {
    const l = p.layers(slug, r);
    return { ...l, book: { ...l.book, generation: on ? "all" : "on_demand" } };
  };
  return {
    audio_on: on,
    chapters,
    policies: { text: layers("text"), audio: layers("audio") },
    installed_voices,
    bitrates_kbps: bitrates,
    ...(!home.engine ? { speech_engine: false } : {}),
  };
}
export type { Source };
export async function bookSpeech(s: Store, b: string) {
  const [on, configs, voices] = await s.batch([["audio_on", b], ["policies"], ["rendition_voices"]]);
  const home = await homeSpeech(s);
  return choices(
    home,
    b,
    !!on!.results[0]?.audio_on,
    policies(home, configs!.results, voices!.results),
    await s.query<Source>("speech_sources", b),
    await s.query<Source>("speech_assets", b),
  );
}
const key = (k: Key) => [k.book_slug, k.rendition, k.lang, k.rel_path];
async function readPolicies(s: Store) {
  const [state, configs, voices] = await s.batch([["state"], ["policies"], ["rendition_voices"]]);
  const home = await homeSpeech(s);
  return {
    home,
    revision: Number(state!.results[0]!.policy_revision),
    p: policies(home, configs!.results, voices!.results),
  };
}
export async function resolveJob(s: Store, book: string, rendition: string, lang: string, path: string) {
  const row = (
    await s.query<{
      library: string;
      book: string | null;
      rendition: string | null;
      voice: string | null;
      revision: number;
    }>("policy", book, rendition)
  )[0]!;
  const layers = {
    global: JSON.parse(row.library),
    book: JSON.parse(row.book ?? "{}"),
    rendition: JSON.parse(row.rendition ?? "{}"),
  };
  return {
    revision: row.revision,
    recipe: effective(layers, lang, path, row.voice ?? (await homeSpeech(s)).default_voice ?? undefined)
      .encoded,
  };
}
export async function enqueue(s: Store, c: Chapter, requested?: string) {
  const { revision, p, home } = await readPolicies(s);
  const options = p.options(c);
  if (requested && !options.voices.includes(requested))
    return fail(400, "This voice is not allowed for this book");
  if (
    requested &&
    (!home.engine || (!home.installed_voices.includes(requested) && requested.startsWith("kokoro:")))
  )
    return fail(400, "This speech engine is unavailable on the server");
  const recipe = requested && requested !== options.voice ? options.recipe(requested) : options.encoded;
  const profile = requested && recipe !== options.encoded ? digest(recipe) : "";
  if (
    !requested &&
    (
      await s.query(
        "SELECT 1 FROM speech_jobs WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND profile='' AND status='failed'",
        ...key(c),
      )
    ).length
  )
    return;
  if (!profile && (await s.query("audio_is_made", ...key(c), c.speech_hash, recipe)).length) return;
  const job = [...key(c), profile, recipe, c.speech_hash, 100, 0];
  const result = await s.batch([
    ["job_enqueue", JSON.stringify([job]), Date.now(), revision, 0],
    // A switch can already have put the first automatic job at priority
    // 100. The shared upsert only promotes jobs with lower priority.
    [
      `UPDATE speech_jobs SET automatic=0 WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND profile=?5
      AND priority>=100 AND automatic=1 AND status IN ('queued','running') AND speech_hash=?6 AND recipe=?7`,
      ...key(c),
      profile,
      c.speech_hash,
      recipe,
    ],
    ["job_promote_book", c.book_slug, 50],
  ]);
  if (result[0]!.meta.changes || result[1]!.meta.changes) await s.push({ type: "SpeechQueued" });
}
async function toggle(s: Store, slug: string, on: boolean, ts: number, first?: string) {
  const done = await s.batch([
    ["audio_switch_epoch", slug, +on, ts],
    ["audio_switch", slug, +on, ts],
    on ? ["audio_retry", slug, ts] : ["audio_drop_unfinished", slug],
  ]);
  if (done[0]!.meta.changes) await s.hub("invalidate", { method: "POST", body: "{}" });
  if (!on || !done[1]!.meta.changes) return;
  const { revision, p } = await readPolicies(s);
  const wanted = await s.query<Source>("audio_missing", slug);
  const jobs = wanted.map((c) => {
    const prefix = c.rendition + "/" + c.lang + "/";
    const priority = !first
      ? 0
      : first === prefix + c.rel_path
        ? 100
        : first.startsWith(prefix) && prefix + c.rel_path > first
          ? 60
          : 40;
    return [...key(c), "", p.options(c).encoded, c.speech_hash, priority, 1];
  });
  if (jobs.length) await s.query("job_enqueue", JSON.stringify(jobs), Date.now(), revision, 0);
  await s.push({ type: "SpeechQueued" });
}
async function change(s: Store, b: string, r: string, path: string | null, config: Config) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { revision, p } = await readPolicies(s);
    const old = p.configs.get(b + "/" + r) ?? {};
    const next = path ? structuredClone(old) : config;
    if (path) {
      if (config.languages || config.chapters) fail(400, "Article settings cannot contain nested overrides");
      const overrides = new Map(Object.entries(old.chapters ?? {}));
      if (Object.keys(config).length) overrides.set(path, config);
      else overrides.delete(path);
      if (overrides.size) next.chapters = Object.fromEntries(overrides);
      else delete next.chapters;
    }
    if (JSON.stringify(old) === JSON.stringify(next)) return;
    const made = await s.query<Source>("audio_made", b || null, r || null);
    const before = made.map((k) => p.options(k).encoded);
    p.configs.set(b + "/" + r, next);
    const variants = await s.query<Source>("speech_variants", b || null, r || null);
    const drop = variants
      .filter((k) => {
        const o = p.options(k);
        return !o.voices.some((v) => o.recipe(v) === k.recipe);
      })
      .map((k) => [...key(k), k.profile]);
    const jobs = made.flatMap((k, i) => {
      const voice = p.options(k).encoded;
      return voice === before[i] ? [] : [[...key(k), "", voice, k.speech_hash, 0, 1]];
    });
    const batch: Statement[] = [
      ["policy_write", b, r, JSON.stringify(next), revision],
      ["policy_prune", JSON.stringify(drop), revision],
      ["job_enqueue", JSON.stringify(jobs), Date.now(), revision, 0],
      ["policy_move", revision],
    ];
    if ((await s.batch(batch)).at(-1)!.meta.changes) {
      if (jobs.length) await s.push({ type: "SpeechQueued" });
      return;
    }
  }
  fail(409);
}
export async function speech(s: Store, req: Request, url: URL, slug: string) {
  const path = url.pathname;
  if (path === "/api/tasks") return Response.json(await s.query("audio_rollup"));
  if (path === "/api/speech-preparation") {
    if (req.method === "PUT") {
      const v = await object(req);
      if (typeof v.paused !== "boolean" || Object.keys(v).length !== 1) return fail(422);
      await s.query("speech_pause", +v.paused);
    }
    const paused = !!(await s.query("speech_paused"))[0]!.speech_paused;
    const { total, ready, running, failed } = (
      await s.query<{ total: number; ready: number; running: number; failed: number }>("preparation_counts")
    )[0]!;
    return Response.json({
      paused,
      total,
      ready,
      running,
      failed,
      waiting: Math.max(0, total - ready - running - failed),
    });
  }
  if (path === "/api/speech") {
    const c = await findChapter(s, url.searchParams);
    if (!c) return empty(404);
    await enqueue(s, c, str((await object(req)).voice));
    return Response.json({ status: "queued" }, { status: 202 });
  }
  if (path === "/api/speech-defaults") {
    if (req.method !== "PUT") return Response.json((await readPolicies(s)).p.configs.get("/") ?? {});
    await change(s, "", "", null, validate(await object(req)));
    return empty();
  }
  if (req.method !== "PUT") return Response.json(await bookSpeech(s, slug));
  const input = await object(req);
  if (!(await s.query("audio_on", slug)).length) return empty(404);
  const rendition = input.rendition == null ? null : str(input.rendition);
  if (path.startsWith("/api/audio/")) {
    if (typeof input.on !== "boolean") return fail(422);
    await toggle(
      s,
      slug,
      input.on,
      time(input.ts),
      typeof input.first === "string" ? input.first : undefined,
    );
  } else {
    const config = validate(input.speech);
    if (
      rendition
        ? !(await s.query("renditions", slug)).some((r) => r.kind === rendition)
        : input.chapter != null
    )
      return empty(404);
    if (!rendition && record(input.speech) && input.speech.generation)
      await toggle(s, slug, input.speech.generation === "all", Date.now());
    await change(s, slug, rendition ?? "", input.chapter == null ? null : str(input.chapter), config);
  }
  await s.push({ type: "chapter-ready", book: slug, rendition });
  return empty();
}
