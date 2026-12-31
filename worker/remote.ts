import type { Row } from "./src/store.ts";

export type Config = { account: string; content: string; auth: string; bucket: string; token: string };
export function environment(): Config {
  const get = (key: string) => {
    const value = process.env[key];
    if (!value) throw Error("missing import setting");
    return value;
  };
  return {
    account: get("CLOUDFLARE_ACCOUNT_ID"),
    content: get("LIVEVIEW_D1_ID"),
    auth: get("LIVEVIEW_AUTH_D1_ID"),
    bucket: get("LIVEVIEW_R2_BUCKET"),
    token: get("CLOUDFLARE_API_TOKEN"),
  };
}
type Envelope<T> = { success: boolean; result: T; result_info?: { cursor?: string; is_truncated?: boolean } };
export class Cloud {
  private pause = 0;
  private base: string;
  private objects: string;
  constructor(
    readonly config: Config,
    endpoint = "https://api.cloudflare.com/client/v4",
  ) {
    if (
      config.content === config.auth ||
      ![config.account, config.auth, config.content, config.bucket].every((v) => /^[a-z0-9-]+$/i.test(v))
    )
      throw Error("invalid destination");
    this.base = endpoint + "/accounts/" + config.account;
    this.objects = "/r2/buckets/" + config.bucket + "/objects";
  }
  private async request(path: string, method = "GET", body?: string | Uint8Array, mime = "application/json") {
    for (let i = 0; i < 6; i++) {
      while (this.pause > Date.now()) await Bun.sleep(Math.min(this.pause - Date.now(), 60000));
      const res = await fetch(this.base + path, {
        method,
        redirect: "error",
        decompress: false,
        headers: {
          authorization: "Bearer " + this.config.token,
          "accept-encoding": "identity",
          ...(body === undefined ? {} : { "content-type": mime }),
        },
        ...(body === undefined ? {} : { body }),
      });
      if (res.ok) return res;
      await res.body?.cancel();
      if (res.status !== 429 && res.status < 500) throw Error("import request refused");
      const retry = res.headers.get("retry-after") ?? "";
      const when = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
      this.pause = Math.max(this.pause, Number.isFinite(when) ? when : Date.now() + 500 * 2 ** i);
    }
    throw Error("retry limit reached");
  }
  async sql(auth: boolean, sql: string, params: string[] = []) {
    const res = await this.request(
      "/d1/database/" + (auth ? this.config.auth : this.config.content) + "/query",
      "POST",
      JSON.stringify({ sql, params }),
    );
    const data = (await res.json()) as Envelope<{ success: boolean; results: Row[] }[]>;
    if (!data.success || !data.result.length || data.result.some((s) => !s.success))
      throw Error("D1 refused statement");
    return data.result[0]!.results;
  }
  async list() {
    const keys = new Set<string>();
    let cursor = "";
    do {
      const res = await this.request(this.objects + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
      const data = (await res.json()) as Envelope<{ key: string }[]>;
      if (!data.success) throw Error("cannot enumerate bucket");
      for (const item of data.result) keys.add(item.key);
      const next = data.result_info?.cursor ?? "";
      if (data.result_info?.is_truncated && (!next || next === cursor))
        throw Error("incomplete bucket listing");
      cursor = next;
    } while (cursor);
    return keys;
  }
  async read(key: string) {
    const res = await this.request(this.objects + "/" + key);
    return res.bytes();
  }
  async write(key: string, data: Uint8Array, mime: string) {
    const res = await this.request(this.objects + "/" + key, "PUT", data, mime);
    if (!((await res.json()) as Envelope<unknown>).success) throw Error("upload failed");
  }
}
