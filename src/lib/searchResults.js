// What the search sheet needs to draw a result from /api/search (see
// api/_lib/searchIndex.js for the shape): its label, pictures, link card and
// Bluesky address, and the request for a query with filters.

import { ME_DID } from '../config.js';
import { photoUrl } from './inaturalist.js';

const POST = 'app.bsky.feed.post';
const APPVIEW = 'https://public.api.bsky.app';

const thumb = (cid) => `https://cdn.bsky.app/img/feed_thumbnail/plain/${ME_DID}/${cid}@jpeg`;

/**
 * The word a result is filed under: its feed verb, or `replying` for a reply
 * to someone else (the index only marks those as replies).
 */
export function resultLabel(result) {
  return result.kind === 'posting' && result.reply ? 'replying' : result.kind;
}

/**
 * How often the same thing came up, for a result standing for several (the
 * search shows a song played many times once), or '' for one.
 */
export function resultCount(result) {
  const n = result.count || 1;
  if (n < 2) return '';
  if (result.kind === 'listening') return `played ${n} times`;
  if (result.kind === 'mothing' || result.kind === 'observing') return `seen ${n} times`;
  return `${n} times`;
}

/** Small pictures for a result, in order: [{ src, alt, ratio }]. */
export function resultPictures(result) {
  const m = result.meta || {};
  if (Array.isArray(m.images) && m.images.length) {
    return m.images.map((i) => ({ src: thumb(i.cid), alt: i.alt || '', ratio: i.ratio || null }));
  }
  if (m.video?.cid) {
    return [{ src: `https://video.bsky.app/watch/${ME_DID}/${m.video.cid}/thumbnail.jpg`, alt: m.video.alt || '', ratio: null }];
  }
  if (m.cover) return [{ src: thumb(m.cover), alt: '', ratio: null }];
  if (m.photo) return [{ src: photoUrl({ url: m.photo }, 'small'), alt: result.title || '', ratio: 1 }];
  return [];
}

/** A post's link card as a result shows it, or null. */
export function resultLink(result) {
  const link = result.meta?.link;
  if (!link?.uri) return null;
  let host = '';
  try {
    host = new URL(link.uri).host.replace(/^www\./, '');
  } catch {
    return null;
  }
  return { uri: link.uri, host, title: link.title || host, thumb: link.thumb ? thumb(link.thumb) : null };
}

/** Where a Bluesky post reads on bsky.app, or null for anything else. */
export function blueskyUrl(result) {
  const m = String(result.uri || '').match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m || m[2] !== POST) return null;
  return `https://bsky.app/profile/${m[1]}/post/${m[3]}`;
}

/** The /api/search URL for a query and the sheet's filters. */
export function searchRequestUrl(q, { kinds = [], replies = true, sort = 'best' } = {}) {
  const params = new URLSearchParams({ q });
  if (kinds.length) params.set('kinds', [...kinds].sort().join(','));
  if (!replies) params.set('replies', '0');
  if (sort === 'new') params.set('sort', 'new');
  return `/api/search?${params}`;
}

// The posts results reply to or quote, by URI, fetched once a visit. They're
// other people's words, so the index keeps only the URI and the sheet asks
// Bluesky for the rest: a deleted post stays gone.
const context = new Map();

/**
 * { handle, text } for each URI, or { missing: true } for a post Bluesky no
 * longer has. Fetches the ones not seen this visit.
 */
export async function fetchPostContext(uris, { signal } = {}) {
  const want = [...new Set(uris.filter((u) => u && u.includes(`/${POST}/`) && !context.has(u)))];
  for (let i = 0; i < want.length; i += 25) {
    const batch = want.slice(i, i + 25);
    const params = new URLSearchParams();
    for (const u of batch) params.append('uris', u);
    const res = await fetch(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${params}`, { signal });
    if (!res.ok) throw new Error(`getPosts ${res.status}`);
    const body = await res.json();
    const found = new Map((body.posts || []).map((p) => [p.uri, p]));
    for (const u of batch) {
      const p = found.get(u);
      context.set(
        u,
        p
          ? { handle: p.author?.handle || '', name: p.author?.displayName || '', text: String(p.record?.text || '') }
          : { missing: true },
      );
    }
  }
  return new Map(uris.filter((u) => context.has(u)).map((u) => [u, context.get(u)]));
}
