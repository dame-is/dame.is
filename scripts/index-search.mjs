#!/usr/bin/env node
// Brings the site search index up to date in one go: the same sync the hourly
// cron runs (api/index-search.js), repeated without its time limits until
// every record is stored and each collection's slow pass has been all the way
// through. Useful for the first backfill (about 36,000 records take ten to
// fifteen minutes and a few cents of embeddings), and safe to rerun.
//
// Usage:
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… AI_GATEWAY_API_KEY=… \
//     node scripts/index-search.mjs
//
// Those three are sensitive variables on the Vercel project, so `vercel env
// pull` can't fetch them; take them from the Supabase dashboard (Settings ->
// API) and an AI Gateway key.

import { syncSearchIndex } from '../api/_lib/searchIndex.js';
import { SOURCES } from '../api/_lib/searchSources.js';

const allSwept = (sweeps) => SOURCES.every(({ collection }) => sweeps[collection]?.sweptAt && !sweeps[collection].cursor);

for (let run = 1; ; run++) {
  const report = await syncSearchIndex({
    listMs: 120_000,
    totalMs: 600_000,
    maxNew: 2000,
    log: (line) => console.log(`  ${line}`),
  });
  const { sweeps, ...rest } = report;
  console.log(`run ${run}:`, JSON.stringify(rest));
  if (report.finished && report.queued === 0 && allSwept(sweeps)) break;
}
console.log('index is up to date');
