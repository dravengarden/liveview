import { Layer } from "effect";
import { enginePort } from "./engine-port.ts";
import { Playback } from "./playback.service.ts";

export const PlaybackLive = Layer.succeed(Playback, enginePort);
