import { add, day, empty, usage, type Store, type Usage } from "./store.ts";
const limits = {
  requests: 50000,
  rows_read: 50000000,
  rows_written: 10000,
  r2_reads: 50000,
  r2_writes: 2000,
};
const totals = `SELECT mode,lifted_day,coalesce(requests,0) requests,coalesce(rows_read,0) rows_read,coalesce(rows_written,0) rows_written,coalesce(r2_reads,0) r2_reads,coalesce(r2_writes,0) r2_writes
FROM server_state LEFT JOIN usage_day ON day=?1 WHERE id=1`;
const increment = `INSERT INTO usage_day VALUES (?1,?2,?3,?4,?5,?6)
 ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests,
 rows_read=rows_read+excluded.rows_read, rows_written=rows_written+excluded.rows_written,
 r2_reads=r2_reads+excluded.r2_reads,r2_writes=r2_writes+excluded.r2_writes`;
type State = Usage & { mode: string; lifted_day: number };
const thresholds: Usage = {
  requests: 200,
  rows_read: 1000000,
  rows_written: 500,
  r2_reads: 2000,
  r2_writes: 100,
};
const fields = Object.keys(thresholds) as (keyof Usage)[];
let current: Budget | undefined;
class Budget {
  pending = usage();
  last: State = { ...usage(), mode: "normal", lifted_day: 0 };
  checked = 0;
  timer = false;
  writing: Promise<void> | undefined;
  failed = false;
  constructor(readonly date: number) {}
  get saver() {
    return (
      this.failed ||
      this.last.mode === "saver" ||
      (this.last.lifted_day !== this.date && fields.some((k) => this.last[k] + this.pending[k] >= limits[k]))
    );
  }
  get due() {
    return fields.some(
      (k) =>
        this.pending[k] >= thresholds[k] ||
        (this.last.lifted_day !== this.date &&
          this.last[k] < limits[k] &&
          this.last[k] + this.pending[k] >= limits[k]),
    );
  }
  private async write(s: Store) {
    const values = this.pending;
    this.pending = usage();
    try {
      const stmts = fields.some((k) => values[k] > 0)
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
      this.last = result.at(-1)!.results[0]!;
      this.failed = false;
      this.checked = Date.now();
    } catch (error) {
      add(this.pending, values);
      this.failed = true;
      this.checked = Date.now();
      throw error;
    }
  }
  // No admission can observe the gap between draining pending and receiving
  // the persisted totals. Completions during a write accrue to the next batch.
  private flush(s: Store) {
    return (this.writing ??= this.write(s).finally(() => {
      this.writing = undefined;
    }));
  }
  private async settle(s: Store) {
    while (this.writing || this.due) await this.flush(s);
    if (!this.timer && fields.some((k) => this.pending[k] > 0)) {
      this.timer = true;
      s.ctx.waitUntil(
        new Promise<void>((resolve) => setTimeout(resolve, 10000))
          .then(async () => {
            this.timer = false;
            if (fields.some((k) => this.pending[k] > 0)) await this.flush(s);
          })
          .catch(() => {
            this.failed = true;
          }),
      );
    }
  }
  async reserve(s: Store) {
    while (this.writing || this.due || Date.now() - this.checked >= (this.saver ? 60000 : 10000))
      await this.flush(s);
    if (this.saver)
      throw empty(503, {
        "retry-after": String(Math.max(1, Math.ceil((this.date + 1) * 86400 - Date.now() / 1000))),
        "x-liveview-mode": "saver",
      });
    // The check and reservation must be synchronous across concurrent fetches.
    this.pending.requests++;
    s.counts.requests = 1;
    await this.settle(s);
  }
  async charge(s: Store) {
    add(this.pending, { ...s.counts, requests: 0 });
    await this.settle(s);
  }
}
export async function admit(s: Store) {
  const date = day();
  if (!current || current.date !== date) current = new Budget(date);
  const b = current;
  await b.reserve(s);
  return b;
}
export function refreshBudget() {
  if (current) current.checked = 0;
}
export function limited(queued: boolean) {
  return empty(queued ? 503 : 429, { "retry-after": "60", "cache-control": "no-store" });
}
