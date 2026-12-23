/** Pretty-printed JSON; invalid JSON is shown verbatim rather than failing. */
export function formatJson(content: string | null): string {
  if (!content) return "";
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}
