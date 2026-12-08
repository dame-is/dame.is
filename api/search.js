// Vercel serverless function: GET /api/search?q=… returns Dame's Bluesky posts
// closest in meaning to the query, best first, for the search sheet. The
// results are Dame's own words with each post's rkey; nothing is generated.
//
// Each uncached query costs one embedding call (a few tokens), so answers are
// cached at the edge for an hour per exact query.

import { normalizeQuery, searchPosts } from './_lib/postIndex.js';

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
  try {
    const results = await searchPosts(q);
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ q, results });
  } catch (err) {
    console.error('[search] failed', err);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'Search is not available right now.' });
  }
}
