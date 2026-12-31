const prefixes = ["/assets/", "/katex/"];
export async function rules(shell: string[], host = "HOST", keys = ["KEY"]) {
  if (keys.length < 1 || keys.length > 2 || keys.some((k) => k !== "KEY" && !/^[A-Za-z0-9_-]{16}$/.test(k)))
    throw Error("expected one or two edge prefixes");
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) throw Error("invalid host");
  const roots = shell.filter((p) => !prefixes.some((prefix) => p.startsWith(prefix)));
  if (roots.some((p) => p.slice(1).includes("/"))) throw Error("unclassified static directory");
  const path = "http.request.uri.path";
  const terms = [
    path + " in {" + roots.map((v) => JSON.stringify(v)).join(" ") + "}",
    ...prefixes.map((p) => "starts_with(" + path + ',"' + p + '")'),
  ];
  const condition =
    '((http.request.method eq "OPTIONS" and any(http.request.headers["access-control-request-headers"][*] contains "x-lv-LOWER_KEY")) or (http.request.method ne "OPTIONS" and (http.cookie contains "__Host-liveview_session=KEY" or any(starts_with(http.request.headers["authorization"][*],"Bearer KEY")) or any(http.request.headers["sec-websocket-protocol"][*] contains "lv-session.KEY"))))';
  const checks = keys.map((key) =>
    condition.replaceAll(/LOWER_KEY|KEY/g, (part) =>
      part === "KEY" ? key : key === "KEY" ? "LOWER_KEY" : key.toLowerCase(),
    ),
  );
  const result = (await Bun.file("edge.txt").text())
    .replaceAll("STATIC", terms.join(" or "))
    .replaceAll("KEYS", "(" + checks.join(" or ") + ")")
    .replaceAll('"HOST"', JSON.stringify(host));
  if (result.split("\n").some((line) => Buffer.byteLength(line) > 3000))
    throw Error("edge expression exceeds build budget");
  return result;
}

if (import.meta.main) {
  const shell = [
    "/",
    ...Array.from(new Bun.Glob("**/*").scanSync(".local/assets"))
      .filter((p) => !p.startsWith("_") && !p.startsWith("app-bundle/"))
      .map((p) => "/" + p),
  ].sort();
  const host = process.env.EDGE_HOST,
    keys = process.env.EDGE_KEYS?.split(",");
  if (!host || !keys || keys.includes("KEY")) throw Error("supply EDGE_HOST and EDGE_KEYS");
  await Bun.write(".local/private-edge.txt", await rules(shell, host, keys));
}
