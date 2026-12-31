// Test-only workerd entry point. Supply completed operation counts directly
// so threshold tests need no million-row fixture or thousands of R2 puts.
import { admit } from "../src/limits.ts";
import { Store, type Env, type Usage } from "../src/store.ts";
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const { n, cost } = (await req.json()) as { n: number; cost: Partial<Usage> };
    try {
      for (let i = 0; i < n; i++) {
        const store = new Store(env, ctx);
        const budget = await admit(store);
        Object.assign(store.counts, cost);
        await budget.charge(store);
      }
      return new Response(null, { status: 204 });
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }
  },
};
