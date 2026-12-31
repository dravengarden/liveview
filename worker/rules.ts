// Factor repeated prefixes and suffixes without allowing a wildcard path.
export async function rules(shell: string[]) {
  const groups = new Map<string, string[]>();
  for (const file of shell) {
    const prefix = ["/katex/fonts/KaTeX_", "/assets/"].find((p) => file.startsWith(p)) ?? "";
    const suffix = prefix && file.endsWith(".woff2") ? ".woff2" : "";
    const key = prefix + "|" + suffix;
    const entries = groups.get(key) ?? [];
    entries.push(JSON.stringify(file.slice(prefix.length, file.length - suffix.length)));
    groups.set(key, entries);
  }
  const p = "http.request.uri.path";
  const terms = Array.from(groups, ([key, entries]) => {
    const [prefix = "", suffix = ""] = key.split("|");
    const pre = prefix ? "starts_with(" + p + ',"' + prefix + '") and ' : "";
    const post = suffix ? "ends_with(" + p + ',"' + suffix + '") and ' : "";
    const field = prefix
      ? "substring(" + p + "," + prefix.length + (suffix ? ",-" + suffix.length : "") + ")"
      : p;
    return "(" + pre + post + field + " in {" + entries.join(" ") + "})";
  });
  return (await Bun.file("edge.txt").text()).replace("STATIC", terms.join(" or "));
}
