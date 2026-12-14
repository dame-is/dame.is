// Vercel serverless function: keeps the site search index in step with the
// repo (see api/_lib/searchIndex.js). Wired into vercel.json as an hourly cron.
// Each run picks up new records, drops deleted ones and moves the slow passes
// on; on an empty index the runs backfill it, about 10,000 records a run.
// `node scripts/index-search.mjs` does the same work locally without the limits.
//
// Auth: the request must carry `Authorization: Bearer <CRON_SECRET>` (Vercel
// sends this automatically for cron invocations), and an unset CRON_SECRET
// refuses every request. Needs SUPABASE_URL, SUPABASE_SECRET_KEY (or the
// legacy SUPABASE_SERVICE_ROLE_KEY) and AI_GATEWAY_API_KEY.

import { syncSearchIndex } from './_lib/searchIndex.js';

// Five minutes: a backfill run uses about four of them, an ordinary hourly run
// a few seconds.
export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  // Fail closed: a run spends embedding money and writes to the database.
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return res.status(401).json({ error: 'CRON_SECRET must be configured to authorize index runs.' });
  }
  if ((req.headers?.authorization || '') !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const report = await syncSearchIndex({ log: (...a) => console.log('[index-search]', ...a) });
    console.log('[index-search]', JSON.stringify(report));
    return res.status(200).json({ ok: true, ...report });
  } catch (err) {
    console.error('[index-search] failed', err);
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
