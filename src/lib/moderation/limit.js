// Run async work over a list with at most `limit` in flight at once.
//
// The AppView's batch reads (25 profiles, 30 relationships per call) were made
// one after another, so scoring a 2,000-account scan waited on 150 round
// trips in a row. A handful in flight cuts that by several times while staying
// far below the public AppView's per-IP ceiling.
//
// api/_lib/searchSources.js has its own mapLimit for the search index. This
// one also stops at a caller's signal, which a scan that runs out of time
// needs.

/** How many AppView batch reads may be in flight at once. */
export const APPVIEW_CONCURRENCY = 6;

/**
 * `fn` over every item, at most `limit` at a time, results in input order.
 * The first rejection rejects the whole call, as Promise.all does, and no
 * further items are started after it. Nor after `signal` fires: an item is
 * never started once the caller has given up, even in the same tick as the
 * first ones.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, fn, { signal } = {}) {
  const out = new Array(items.length);
  let next = 0;
  let failed = false;
  const lanes = Math.max(1, Math.min(limit, items.length));
  async function lane() {
    while (!failed && next < items.length) {
      signal?.throwIfAborted();
      const i = next;
      next += 1;
      try {
        out[i] = await fn(items[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }
  await Promise.all(Array.from({ length: lanes }, lane));
  return out;
}

/** `items` cut into consecutive slices of `size`. */
export function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
