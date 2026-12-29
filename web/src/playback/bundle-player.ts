// Loaded only after playback starts. The package owns cue lookup, ranges,
// sparse-clock interpolation and scrolling inside the reader.
import { bind, checkBundle, seekTo, type Bundle } from "@narrakit/web";
import "@narrakit/web/narrakit.css";
import { announce, CONTRACT, locate } from "liveview-renderer/contract";
import type { NarrationFollower, NarrationHost } from "./narration.domain.ts";

const protectedTarget = "a,button,input,summary,img,select,textarea,[data-chrome],[data-guide],[contenteditable]";

export function bindPlayer(
  raw: object,
  article: HTMLElement,
  container: HTMLElement,
  host: NarrationHost,
): NarrationFollower {
  const bundle = raw as Bundle;
  if (bundle.contract !== CONTRACT || checkBundle(bundle).length) throw new Error("Unsupported narration");
  let playing = false;
  let blocked = false;
  let press: number | undefined;
  const touches = new Set<number>();
  const events = new AbortController();
  const options = { signal: events.signal, capture: true };
  const player = bind(article, bundle, {
    container, margin: 72, locate,
    announce(root, place) {
      if (place) host.reveal(root, place.block);
      announce(root, place);
    },
    canScroll: () => !touches.size,
    onFollowing: host.following,
    onSeek(ms) {
      if (!playing || blocked) return;
      host.seek(ms / 1000, false);
      player.resumeFollowing();
    },
  });

  const cancel = (): void => {
    clearTimeout(press);
    press = undefined;
  };
  let x = 0;
  let y = 0;
  container.addEventListener("click", (event) => {
    blocked = !(event.target instanceof Element) || !!event.target.closest(protectedTarget);
  }, options);
  container.addEventListener("pointerdown", (event) => {
    touches.add(event.pointerId);
    cancel();
    const target = event.target;
    if (playing || !event.isPrimary || event.button !== 0 || !(target instanceof Element) ||
      target.closest(protectedTarget) || !article.contains(target)) return;
    const block = target.closest("[data-block]")?.getAttribute("data-block");
    if (!block) return;
    x = event.clientX;
    y = event.clientY;
    press = window.setTimeout(() => {
      if (playing || !article.contains(target) || window.getSelection()?.toString()) return;
      const key = target.closest("[data-target]")?.getAttribute("data-target");
      const ms = seekTo(bundle, block, key ?? undefined);
      if (ms === undefined) return;
      host.seek(ms / 1000, true);
      player.resumeFollowing();
    }, 450);
  }, options);
  container.addEventListener("pointermove", (event) => {
    if (Math.abs(event.clientX - x) > 10 || Math.abs(event.clientY - y) > 10) cancel();
  }, options);
  const release = (event: PointerEvent): void => {
    touches.delete(event.pointerId);
    cancel();
  };
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", release, options);

  let current = 0;
  let speed = 0;
  const sample = (): void => {
    if (!document.hidden) player.update(current, speed);
  };
  document.addEventListener("visibilitychange", sample, options);
  return {
    update(seconds, active, rate) {
      playing = active;
      current = seconds * 1000;
      speed = active ? rate : 0;
      sample();
    },
    follow(active) {
      if (active !== player.following) {
        if (active) player.resumeFollowing();
        else player.stopFollowing();
      }
    },
    rebind(next) {
      cancel();
      article = next;
      player.rebind(article, container);
    },
    destroy() {
      cancel();
      events.abort();
      player.destroy();
    },
  };
}
