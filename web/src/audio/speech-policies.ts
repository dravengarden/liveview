// Reading and writing the speech policies behind the audio settings form.

import { BUNDLED, REMOTE } from "@/apiBase";
import {
  type SpeechScope,
  speechPolicyRequest,
  type SpeechTarget,
} from "@/playback/speech-form.domain.ts";
import { speechCatalog } from "./speech";
import type { SpeechCatalog, SpeechConfig } from "./voice-model.domain";

/** The current catalog, or null when the server has no policies to edit. */
export async function loadSpeechPolicies(target: SpeechTarget): Promise<SpeechCatalog | null> {
  const catalog = await speechCatalog(target, true);
  return catalog?.policies?.[target.rendition]?.global ? catalog : null;
}

/** Store one scope's overrides, then read back what the server made of them. */
export async function saveSpeechPolicy(
  target: SpeechTarget,
  scope: SpeechScope,
  config: SpeechConfig,
): Promise<SpeechCatalog | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const { path, body } = speechPolicyRequest(target, scope, config);
    const response = await fetch(`${BUNDLED ? REMOTE : ""}${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(await response.text());
    return await speechCatalog(target, true);
  } finally {
    clearTimeout(timer);
  }
}
