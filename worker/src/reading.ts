import { digest, empty, fail, object, record, str, time, utf8, type Store } from "./store.ts";
interface Directory {
  id: string;
  name: string;
  parent: string | null;
}
interface Library {
  revision: number;
  directories: Directory[];
  placements: Record<string, string>;
}
const conflict = () => fail(409, "Revision conflict: refresh before retrying");
async function library(s: Store, req: Request) {
  let row = (await s.query<{ snapshot: string }>("library"))[0];
  if (!row) {
    const initial: Library = { revision: 0, directories: [], placements: Object.create(null) };
    for (const { slug, collection } of await s.query<{ slug: string; collection: string | null }>(
      "library_books",
    )) {
      const name = collection?.trim();
      if (!name) continue;
      const id = "import-" + digest(name);
      if (!initial.directories.some((d) => d.id === id)) initial.directories.push({ id, name, parent: null });
      initial.placements[slug] = id;
    }
    await s.query("library_create", JSON.stringify(initial));
    row = (await s.query<{ snapshot: string }>("library"))[0]!;
  }
  let next: Library = JSON.parse(row.snapshot);
  if (req.method !== "POST") return Response.json(next);
  const change = await object(req),
    revision = next.revision;
  if (change.revision !== revision) conflict();
  const ops = change.operations;
  if (!Array.isArray(ops)) return fail(422);
  if (change.undo_revision != null) {
    if (ops.length) fail(400, "Undo cannot include other operations");
    const previous = (
      await s.query<{ snapshot: string }>("library_archived", Number(change.undo_revision))
    )[0];
    if (!previous) return fail(400, "Change not found");
    next = JSON.parse(previous.snapshot);
  } else {
    if (!ops.length || ops.length > 1000) fail(400, "Expected 1–1000 operations");
    const books = new Set((await s.query("publish_book_keys")).map((b) => b.slug));
    const dirs = new Map(next.directories.map((d) => [d.id, d]));
    const places = new Map(Object.entries(next.placements));
    for (const op of ops) {
      if (!record(op)) return fail(422);
      if (op.op === "place") {
        const slug = str(op.slug);
        if (!books.has(slug)) fail(400, "Unknown content: " + slug);
        if (op.directory == null) places.delete(slug);
        else places.set(slug, str(op.directory));
        continue;
      }
      const id = str(op.id),
        parent = op.parent == null ? null : str(op.parent);
      if (op.op === "create") {
        if (!id || utf8(id).length > 128 || dirs.has(id)) fail(400, "Invalid or duplicate directory ID");
        dirs.set(id, { id, parent, name: str(op.name).trim() });
        continue;
      }
      const dir = dirs.get(id) ?? fail(400, "Directory not found");
      if (op.op === "rename") dir.name = str(op.name).trim();
      else if (op.op === "move_directory") dir.parent = parent;
      else if (op.op === "delete") {
        dirs.delete(id);
        for (const d of dirs.values()) if (d.parent === id) d.parent = dir.parent;
        for (const [k, v] of places) if (v === id) places.delete(k);
      } else fail(422);
    }
    if (dirs.size > 10000) fail(400, "Too many directories");
    const siblings = new Set<string>();
    for (const dir of dirs.values()) {
      if (!dir.name || utf8(dir.name).length > 256 || /\p{Cc}/u.test(dir.name))
        fail(400, "Directory names must be nonempty and contain no control characters");
      const key = JSON.stringify([dir.parent, dir.name]);
      if (siblings.has(key)) fail(400, "A sibling directory already has this name");
      siblings.add(key);
      const seen = new Set([dir.id]);
      let p = dir.parent;
      while (p !== null) {
        if (seen.has(p)) fail(400, "Directory cycle");
        seen.add(p);
        p = (dirs.get(p) ?? fail(400, "Parent directory not found")).parent;
      }
    }
    for (const id of places.values()) if (!dirs.has(id)) fail(400, "Placement directory not found");
    next.directories = [...dirs.values()];
    next.placements = Object.fromEntries(places);
  }
  next.revision = revision + 1;
  if (!change.dry_run) {
    const result = await s.batch([
      ["library_archive", revision, Date.now()],
      ["library_swap", revision, next.revision, JSON.stringify(next)],
    ]);
    if (!result[1]!.meta.changes) conflict();
    await s.push({ type: "LibraryUpdate", revision: next.revision });
  }
  return Response.json(next);
}
export async function reading(s: Store, req: Request, url: URL) {
  if (url.pathname === "/api/library") return library(s, req);
  if (url.pathname === "/api/settings") {
    if (req.method !== "PUT")
      return Response.json(Object.fromEntries((await s.query("settings")).map((r) => [r.key, r.value])));
    const input = await object(req),
      key = str(input.key),
      value = str(input.value);
    if ((await s.batch([["settings_put", key, value, time(input.ts)]]))[0]!.meta.changes)
      await s.push({ type: "SettingUpdate", key, value });
    return empty();
  }
  if (req.method === "PUT") {
    const p = await object(req);
    if (typeof p.scroll !== "number" || !Number.isFinite(p.scroll)) return fail(422);
    await s.query(
      "progress_put",
      str(p.path),
      Math.min(1, Math.max(0, p.scroll)),
      time(p.ts),
      str(p.device ?? ""),
      p.block == null ? null : str(p.block),
      p.block != null && typeof p.block_share === "number" ? p.block_share : null,
    );
    return empty();
  }
  const book = url.searchParams.get("book");
  return Response.json(
    url.pathname.endsWith("/recent")
      ? await s.query("progress_recent")
      : book === null
        ? []
        : await s.query("progress_book", book),
  );
}
