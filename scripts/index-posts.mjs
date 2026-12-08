#!/usr/bin/env node
// Brings the post search index up to date in one go: the same sync the hourly
// cron runs (api/index-posts.js), repeated without its time limits until every
// post is stored and the slow pass has been all the way through the repo.
// Useful for the first backfill (about 29,000 posts take ten to fifteen
// minutes and a few cents of embeddings), and safe to rerun.
//
// Usage:
//   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… AI_GATEWAY_API_KEY=… \
//     node scripts/index-posts.mjs
//
// Those three are sensitive variables on the Vercel project, so `vercel env
// pull` can't fetch them; take them from the Supabase dashboard (Settings ->
// API) and an AI Gateway key.

import { syncPostIndex } from '../api/_lib/postIndex.js';

for (let run = 1; ; run++) {
  const report = await syncPostIndex({
    listMs: 120_000,
    totalMs: 600_000,
    maxNew: 2000,
    log: (line) => console.log(`  ${line}`),
  });
  console.log(`run ${run}:`, JSON.stringify(report));
  if (report.finished && report.queued === 0 && !report.sweepCursor) break;
}
console.log('index is up to date');
