import { coordinate, type Selection } from "./snapshot.ts";
import { DurableObject } from "cloudflare:workers";
import { empty, now, type Env } from "./store.ts";
type Watch = { id: string; until: number };
export class LiveHub extends DurableObject<Env> {
  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (["/select", "/commit", "/invalidate"].includes(path))
      return coordinate(
        this.ctx.storage.kv,
        path,
        await req.json<Selection>(),
        req.headers.has("build"),
        TEST && req.headers.has("test-clock") ? Number(req.headers.get("test-clock")) : now(),
      );
    if (path === "/voices") {
      const kv = this.ctx.storage.kv;
      if (req.method === "GET") return Response.json(kv.get("voices") ?? null);
      const next = await req.json();
      // Serialize the capability change with selection of cached lists. A
      // reconnect with identical capabilities must not advance the root.
      return this.ctx.blockConcurrencyWhile(async () => {
        if (JSON.stringify(kv.get("voices")) === JSON.stringify(next)) return empty();
        const { meta } = await this.env.DB.prepare(QUERIES.epoch_move!).run();
        kv.put("voices", next);
        kv.delete("complete");
        kv.delete("lease");
        return Response.json({ rows_read: meta.rows_read, rows_written: meta.rows_written });
      });
    }
    if (path === "/socket") {
      const pair = new WebSocketPair();
      const watch: Watch = { id: req.headers.get("session")!, until: Number(req.headers.get("until")) };
      this.ctx.acceptWebSocket(pair[1], [watch.id]);
      pair[1].serializeAttachment(watch);
      pair[1].send(JSON.stringify({ type: "AppVersion", version: APP_VERSION }));
      if (watch.until) await this.schedule(watch.until);
      return new Response(null, {
        status: 101,
        webSocket: pair[0],
        headers: req.headers.has("protocol") ? { "sec-websocket-protocol": "liveview.v1" } : {},
      });
    }
    if (path === "/online") return Response.json(this.ctx.getWebSockets("machine").length > 0);
    const value = await req.text();
    for (const socket of this.ctx.getWebSockets()) {
      const watch: Watch = socket.deserializeAttachment();
      if (path === "/close" && watch.id !== "machine" && (!value || watch.id === value))
        socket.close(4401, "session ended");
      if (path === "/push" && socket.readyState === 1) socket.send(value);
    }
    return empty();
  }
  async schedule(until: number) {
    const prior = await this.ctx.storage.getAlarm();
    if (!prior || prior > until * 1000) await this.ctx.storage.setAlarm(until * 1000);
  }
  async alarm() {
    let next = Infinity;
    for (const socket of this.ctx.getWebSockets()) {
      const watch: Watch = socket.deserializeAttachment();
      if (!watch.until) continue;
      if (watch.until <= now()) {
        const row = await this.env.AUTH.prepare(
          "SELECT min(idle_until,expires_at) AS until FROM sessions WHERE id=?1 AND revoked_at IS NULL",
        )
          .bind(watch.id)
          .first<{ until: number }>();
        if (!row || row.until <= now()) {
          socket.close(4401, "session ended");
          continue;
        }
        watch.until = row.until;
        socket.serializeAttachment(watch);
      }
      next = Math.min(next, watch.until);
    }
    if (Number.isFinite(next)) await this.schedule(next);
  }
  webSocketMessage() {}
  webSocketClose(ws: WebSocket, code: number) {
    ws.close(code === 1006 ? 1000 : code);
  }
}
