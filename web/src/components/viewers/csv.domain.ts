export interface CsvTable {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function parseCsv(content: string): string[][] {
  const lines = content.split("\n").filter((line) => line.trim() !== "");
  return lines.map((line) => {
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if ((char === "," || char === "\t") && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    cells.push(current.trim());
    return cells;
  });
}

/** A comma- or tab-separated file as a table, or null when it holds no rows. */
export function csvTable(content: string | null): CsvTable | null {
  if (!content) return null;
  const [header, ...rows] = parseCsv(content);
  return header ? { header, rows } : null;
}
