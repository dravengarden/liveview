import assert from "node:assert/strict";
import { rules } from "../rules.ts";
import { routes } from "../src/routes.ts";

export async function edge(base: string, reader: string, token: string) {
  const key = token.slice(0, 16),
    name = "x-lv-" + key.toLowerCase();
  const expressions = (await Bun.file(".local/edge.txt").text())
    .trim()
    .split("\n")
    .filter((line) => !line.startsWith("#"));
  assert.equal(expressions.length, 3);
  const open = routes
    .filter(([, access]) => access === "Public")
    .map(([path]) => path)
    .sort();
  const shell = [
    "/",
    "/404.html",
    ...Array.from(new Bun.Glob("**/*").scanSync("../web/dist"))
      .filter((path) => !path.startsWith("app-bundle/"))
      .map((path) => "/" + path),
  ].sort();
  const roots = shell.filter((p) => !p.startsWith("/assets/") && !p.startsWith("/katex/"));
  const all = [...open, ...roots].sort();
  const rotated = await rules(shell, "h".repeat(40), [key, "Z".repeat(16)]);
  for (const line of rotated.split("\n").filter((l) => l.startsWith("("))) {
    assert.ok(line.length <= 3000);
    for (const prefix of [key, "Z".repeat(16)]) {
      assert.ok(line.includes("Bearer " + prefix));
      assert.ok(line.includes("x-lv-" + prefix.toLowerCase()));
    }
  }
  await assert.rejects(rules([...shell, "/" + "a".repeat(3001)], "host", [key]), /budget/);
  await assert.rejects(rules(shell, "host", []));
  await assert.rejects(rules(shell, "host", [key, key, key]));
  const probe = Bun.spawn([process.execPath, "test/misses.ts"], { stdout: "pipe", stderr: "pipe" });
  const log = (await Promise.all([probe.stdout.text(), probe.stderr.text()])).join("").trim();
  assert.equal(await probe.exited, 0);
  assert.equal(log, JSON.stringify({ route: "/api/manifest/{slug}", status: 503, errorClass: "Error" }));

  for (const [i, line] of expressions.entries()) {
    const rule = line
      .replaceAll("LOWER_KEY", key.toLowerCase())
      .replaceAll("KEY", key)
      .replaceAll("HOST", "reader.example.org");
    assert.ok(rule.length <= 3000);
    const found: string[] = [];
    for (const [, set] of rule.matchAll(/http.request.uri.path in \{([^}]+)\}/g))
      for (const part of set!.split(" ")) found.push(JSON.parse(part));
    assert.deepEqual(
      Array.from(rule.matchAll(/starts_with\(http.request.uri.path,"([^"]+)"\)/g), (m) => m[1]),
      i === 0 ? ["/assets/", "/katex/"] : [],
    );
    assert.deepEqual(found.sort(), i === 0 ? all : open);
    if (i !== 2) {
      assert.ok(
        rule.includes(
          'http.request.method eq "OPTIONS" and any(http.request.headers["access-control-request-headers"][*] contains "' +
            name +
            '")',
        ),
      );
      for (const header of ["__Host-liveview_session=", "Bearer ", "lv-session."])
        assert.ok(rule.includes(header + key));
    }
  }
  // Simulate only the edge predicate. The browsers and Worker handle actual CORS.
  let accepted = 0,
    denied = 0,
    preflights = 0;
  let clock = 0,
    used = 0,
    blockedUntil = 0;
  const edge = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (open.includes(url.pathname)) {
        if (clock < blockedUntil) return new Response(null, { status: 429 });
        if (++used > 20) {
          blockedUntil = clock + 10;
          used = 0;
          return new Response(null, { status: 429 });
        }
      }
      const pre = req.method === "OPTIONS";
      if (pre) preflights++;
      const headers = req.headers;
      const pass =
        all.includes(url.pathname) ||
        url.pathname.startsWith("/assets/") ||
        url.pathname.startsWith("/katex/") ||
        (pre
          ? headers.get("access-control-request-headers")?.includes(name)
          : headers.get("authorization")?.startsWith("Bearer " + key) ||
            headers.get("cookie")?.includes("__Host-liveview_session=" + key) ||
            headers.get("sec-websocket-protocol")?.includes("lv-session." + key));
      if (!pass) {
        denied++;
        return new Response(null, { status: 403 });
      }
      accepted++;
      const h = new Headers(headers);
      h.delete("host");
      return fetch(base + url.pathname + url.search, { method: req.method, headers: h, decompress: false });
    },
  });
  try {
    const { webkit, chromium } = await import(process.env.PLAYWRIGHT_CORE + "/index.mjs");
    for (const [engine, executablePath] of [
      [webkit, process.env.WEBKIT],
      [chromium, process.env.CHROMIUM],
    ]) {
      const browser = await engine.launch({ executablePath });
      try {
        for (const path of ["/api/books", "/app-dist/manifest.json"]) {
          for (const header of [null, "x-lv-0000000000000000", name]) {
            const page = await browser.newPage();
            await page.goto(reader);
            const prior = accepted,
              blocked = denied,
              pre = preflights;
            const result = await page.evaluate(
              async ({ url, header, token }: { url: string; header: string | null; token: string }) => {
                const headers = new Headers({
                  authorization: "Bearer " + token,
                  "if-none-match": '"fixture"',
                });
                if (header) headers.set(header, "1");
                try {
                  const response = await fetch(url, { headers });
                  await response.json();
                  return response.status;
                } catch {
                  return 0;
                }
              },
              { url: edge.url.origin + path, header, token },
            );
            assert.equal(preflights - pre, 1);
            assert.equal(result, header === name ? 200 : 0);
            assert.equal(accepted - prior, header === name ? 2 : 0);
            assert.equal(denied - blocked, header === name ? 0 : 1);
            await page.close();
          }
        }
      } finally {
        await browser.close();
      }
    }
    for (const signed of [false, true]) {
      for (let i = 0; i <= 20; i++) {
        const probe = await fetch(edge.url.origin + "/api/version", {
          headers: signed ? { authorization: "Bearer " + token } : {},
          method: i % 2 ? "OPTIONS" : "GET",
        });
        assert.equal(probe.status, i < 20 ? 200 : 429);
        await probe.arrayBuffer();
      }
      clock += 9;
      assert.equal((await fetch(edge.url.origin + "/auth/session")).status, 429);
      clock++;
    }
    assert.equal((await fetch(edge.url.origin + "/invented")).status, 403);
    const pre = await fetch(base + "/api/books", {
      method: "OPTIONS",
      headers: {
        origin: "lvsync://localhost",
        "access-control-request-headers": name + ",x-lv-wrong,x-lv-abcdefghijklmnopq,authorization",
      },
    });
    assert.equal(pre.headers.get("access-control-allow-origin"), "lvsync://localhost");
    assert.equal(pre.headers.get("access-control-max-age"), "7200");
    assert.deepEqual(
      pre.headers
        .get("access-control-allow-headers")
        ?.split(", ")
        .filter((x) => x.startsWith("x-lv-")),
      [name],
    );
    assert.equal(JSON.parse(pre.headers.get("x-measured")!).requests, 0);
    console.log("WebKit and Chromium edge checks passed", preflights, "preflights");
  } finally {
    edge.stop(true);
  }
}
