import { seededRandom, sleep } from '../../core/util.ts';
import type { AgentRuntime, JobResult } from '../runtime.ts';

/**
 * Rewrites one store's cart over and over through the whole pipeline. It exists to be killed:
 * the kill-switch tests and proof use it. Params: store, seed, writes, pauseMs, ignoreAbort.
 */
export async function cartchurn(rt: AgentRuntime): Promise<JobResult> {
  const store = String(rt.params.store ?? rt.stores[0].id);
  const random = seededRandom(Number(rt.params.seed ?? 1));
  const writes = Number(rt.params.writes ?? 100);
  const pauseMs = Number(rt.params.pauseMs ?? 30);
  // A stuck job ignores the cooperative stop, so only the process-tree kill ends it.
  const stuck = rt.params.ignoreAbort === true;
  for (const query of ['dal', 'rice', 'milk', 'oil']) await rt.call(`${store}.search`, { query }, 'find products to churn');
  const pool = [...rt.prices.of(store).values()].filter((quote) => quote.price < 300);
  if (!pool.length) return { state: 'failed_safe', reason: `no products found at ${store}` };
  rt.step('churning the cart', { store, writes, products: pool.length });
  for (let n = 1; n <= writes; n++) {
    const picked = new Set<number>();
    const size = Math.min(pool.length, 2 + Math.floor(random() * 2));
    while (picked.size < size) picked.add(Math.floor(random() * pool.length));
    const items = [...picked].map((i) => ({ ...pool[i].ref, quantity: 1 + Math.floor(random() * 3) }));
    const outcome = await rt.call(`${store}.update_cart`, { items }, `churn write ${n}`);
    if (!outcome.ok) {
      if (stuck) await new Promise(() => {});
      return { state: 'failed_safe', reason: `write ${n} stopped: ${outcome.error.message}` };
    }
    await sleep(pauseMs, stuck ? undefined : rt.signal);
  }
  return { state: 'completed', reason: `${writes} cart writes` };
}
