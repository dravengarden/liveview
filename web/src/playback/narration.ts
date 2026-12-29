import type { NarrationFollower, NarrationHost } from "./narration.domain.ts";

export function narrationFollower(
  raw: object,
  article: HTMLElement,
  container: HTMLElement,
  host: NarrationHost,
): NarrationFollower {
  let player: NarrationFollower | undefined;
  let started = false;
  let dead = false;
  let follows = true;
  let latest: [number, boolean, number] = [0, false, 0];
  return {
    update(seconds, playing, rate) {
      latest = [seconds, playing, rate];
      if (player) player.update(...latest);
      if (started || !playing || dead) return;
      started = true;
      void import("./bundle-player.ts").then(({ bindPlayer }) => {
        if (dead) return;
        player = bindPlayer(raw, article, container, host);
        if (!follows) player.follow(false);
        player.update(...latest);
      }).catch(() => {
        player?.destroy();
        player = undefined;
        if (!dead) host.unmatched();
      });
    },
    follow(active) {
      follows = active;
      player?.follow(active);
    },
    rebind(next) {
      article = next;
      player?.rebind(next);
    },
    destroy() {
      dead = true;
      player?.destroy();
      player = undefined;
    },
  };
}
