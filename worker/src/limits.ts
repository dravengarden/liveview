import { add, day, empty, usage, type Store, type Usage } from "./store.ts";
const limits = {
  requests: 50000,
  rows_read: 50000000,
  rows_written: 10000,
  r2_reads: 50000,
  r2_writes: 2000,
};
const totals = `SELECT mode,lifted_day,requests,rows_read,rows_written,r2_reads,r2_writes
FROM server_state LEFT JOIN usage_day ON day=?1 WHERE id=1`;
const increment = `INSERT INTO usage_day VALUES (?1,?2,?3,?4,?5,?6)
 ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests,
 rows_read=rows_read+excluded.rows_read, rows_written=rows_written+excluded.rows_written,
 r2_reads=r2_reads+excluded.r2_reads,r2_writes=r2_writes+excluded.r2_writes`;
type State = Usage & { mode: string; lifted_day: number };
let current: Budget | undefined;
class Budget {
  pending = usage();
  saver = false;
  checked = 0;
  timer = false;
  constructor(readonly date: number) {}
  async flush(s: Store) {
    const values = this.pending;
    this.pending = usage();
    try {
      const stmts = values.requests
        ? [
            s.env.DB.prepare(increment).bind(
              this.date,
              values.requests,
              values.rows_read,
              values.rows_written,
              values.r2_reads,
              values.r2_writes,
            ),
          ]
        : [];
      const result = await s.env.DB.batch<State>([...stmts, s.env.DB.prepare(totals).bind(this.date)]);
      const state = result.at(-1)!.results[0]!;
      this.saver =
        state.mode === "saver" ||
        (state.lifted_day !== this.date &&
          Object.entries(limits).some(([k, n]) => Reflect.get(state, k) >= n));
      this.checked = Date.now();
    } catch (error) {
      add(this.pending, values);
      this.saver = true;
      throw error;
    }
  }
  async charge(s: Store) {
    s.counts.requests = 1;
    add(this.pending, s.counts);
    if (this.pending.requests >= 200 || Date.now() - this.checked >= 10000) await this.flush(s);
    if (!this.timer && this.pending.requests) {
      this.timer = true;
      s.ctx.waitUntil(
        new Promise<void>((resolve) => setTimeout(resolve, 10000))
          .then(async () => {
            this.timer = false;
            if (this.pending.requests) await this.flush(s);
          })
          .catch(() => {
            this.saver = true;
          }),
      );
    }
  }
}
export async function admit(s: Store) {
  if (!current || current.date !== day()) current = new Budget(day());
  const b = current;
  if (Date.now() - b.checked >= (b.saver ? 60000 : 10000)) await b.flush(s);
  if (b.saver)
    throw empty(503, {
      "retry-after": String(Math.max(1, Math.ceil((b.date + 1) * 86400 - Date.now() / 1000))),
      "x-liveview-mode": "saver",
    });
  return b;
}
export function limited(queued: boolean) {
  return empty(queued ? 503 : 429, { "retry-after": "60", "cache-control": "no-store" });
}
