// Vercel serverless function: GET /api/search?q=… returns what on dame.is best
// answers the query, for the search sheet. The results are Dame's own words,
// each with its kind (posting, blogging, …) and where it reads on the site;
// nothing is generated. See api/_lib/searchIndex.js.
//
// Optional parameters:
//   kinds    a comma list of kinds to keep (src/lib/searchKinds.js); all when absent
//   replies  0 leaves out Bluesky replies
//   sort     new for newest first; best match first otherwise
//
// An uncached query costs an embedding call (a few tokens) and, under the daily
// cap, a reranker call (about 0.2 cents), so answers are cached at the edge
// for an hour per exact URL.

import { normalizeQuery, searchSite } from './_lib/searchIndex.js';
import { parseKinds } from '../src/lib/searchKinds.js';

export const config = { maxDuration: 15 };

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Use GET.' });
  }
  const q = normalizeQuery(req.query?.q);
  if (!q) {
    return res.status(400).json({ error: 'Add a query: /api/search?q=…' });
  }
  const kinds = parseKinds(req.query?.kinds);
  const replies = String(req.query?.replies ?? '') !== '0';
  const sort = req.query?.sort === 'new' ? 'new' : 'best';
  try {
    const { results, reranked } = await searchSite(q, { kinds, replies, sort });
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ q, results, reranked });
  } catch (err) {
    console.error('[search] failed', err);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'Search is not available right now.' });
  }
}
