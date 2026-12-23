export interface ExcalidrawData {
  readonly elements?: readonly unknown[];
  readonly appState?: { readonly viewBackgroundColor?: string };
}

/** The drawing in an Excalidraw file, or null when it cannot be parsed. */
export function parseExcalidraw(content: string): ExcalidrawData | null {
  try {
    return JSON.parse(content) as ExcalidrawData;
  } catch {
    return null;
  }
}
