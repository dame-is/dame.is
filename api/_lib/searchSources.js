// What site search indexes, collection by collection, and how each record
// becomes a search item (api/_lib/searchIndex.js does the listing, embedding
// and storing).
//
// An item is { kind, title, text, document, reply, createdAt, meta }:
//   kind       the feed verb the site uses for it (src/lib/searchKinds.js)
//   title      its name, when it has one
//   text       Dame's words as a result shows them
//   document   what gets embedded: the item's words plus whatever helps a
//              search land on it (a link card, alt text, the post a reply
//              answers). Other people's words go in here and nowhere else.
//   reply      a Bluesky reply
//   createdAt  when it was posted, played, observed...
//   meta       what a result needs to draw itself: `path` (where it reads on
//              the site) always, then per kind images, a link card, the URIs
//              of the posts it answers or quotes, a photo, an album.
//
// `build(records)` takes a batch of listed records ({ uri, cid, value }) and
// returns an item for each, or null for one that shouldn't be found: a draft,
// a gallery switched off, a page with nowhere to go. A null still gets a row
// in the index, with no words and no vector, so the sync knows it has seen it.

import { ME_DID, EXPERIMENT_NSID } from '../../src/config.js';
import { publicRecordPath } from '../../src/lib/publicRecordPath.js';
import { quotableText } from '../../src/lib/quote.js';
import { playArtistLine, playTrackName, playedAtOf } from '../../src/lib/teal.js';
import { experimentPath } from '../../src/lib/experiments.js';
import { isDraft } from '../../src/lib/publications.js';

const APPVIEW = 'https://public.api.bsky.app';
const ARENA_API = 'https://api.are.na/v3';
const POST = 'app.bsky.feed.post';

// ---------------------------------------------------------------------------
// Text

export function oneLine(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export function clip(s, n) {
  const t = oneLine(s);
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const space = cut.lastIndexOf(' ');
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

// Postgres text can't hold NUL, and one in a batch fails the whole upsert.
// quotableText also marks non-prose blocks with one.
export function clean(s) {
  return String(s || '').replaceAll('\u0000', ' ');
}

const lines = (...parts) => parts.map((p) => clean(p).trim()).filter(Boolean).join('\n');
const rkeyOf = (uri) => String(uri || '').split('/').pop();
const blobCid = (blob) => blob?.ref?.$link || blob?.cid || null;

function isoOrNull(s) {
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** A Leaflet document's prose as plain text, capped. */
function bodyText(content, max = 5000) {
  return clean(quotableText(content)).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, max);
}

// ---------------------------------------------------------------------------
// Bluesky posts

/** The parts of a post record the index uses. */
export function postParts(record) {
  const r = record || {};
  const embed = r.embed || null;
  const type = embed?.$type || '';
  const withMedia = type === 'app.bsky.embed.recordWithMedia';
  const media = withMedia ? embed.media : embed;
  const mediaType = media?.$type || '';
  const quoted =
    type === 'app.bsky.embed.record' ? embed.record?.uri : withMedia ? embed.record?.record?.uri : null;
  const external = mediaType === 'app.bsky.embed.external' ? media.external : null;
  const images = mediaType === 'app.bsky.embed.images' && Array.isArray(media.images) ? media.images : [];
  const video = mediaType === 'app.bsky.embed.video' ? media : null;
  return {
    text: clean(r.text).trim(),
    link: external
      ? {
          uri: String(external.uri || ''),
          title: clean(external.title).trim(),
          description: clean(external.description).trim(),
          thumb: blobCid(external.thumb),
        }
      : null,
    images: images.map((i) => ({
      cid: blobCid(i?.image),
      alt: clean(i?.alt).trim(),
      ratio: i?.aspectRatio?.width && i?.aspectRatio?.height ? i.aspectRatio.width / i.aspectRatio.height : null,
    })),
    video: video ? { cid: blobCid(video.video), alt: clean(video.alt).trim() } : null,
    parent: r.reply?.parent?.uri || null,
    quoted: quoted || null,
  };
}

/** What a result shows for a post: its text, or the alt text of a post with none. */
export function displayText(record) {
  const p = postParts(record);
  return p.text || [...p.images.map((i) => i.alt), p.video?.alt].filter(Boolean).join(' ');
}

/**
 * The text embedded for a post. `context` maps a post URI to { handle, text }
 * for the posts it replies to or quotes. Empty when there's nothing to embed.
 */
export function postDocument(record, context = new Map()) {
  const p = postParts(record);
  const out = [p.text];
  if (p.link) out.push(`[link: ${p.link.title}. ${clip(p.link.description, 200)}]`);
  for (const img of p.images) if (img.alt) out.push(`[image: ${clip(img.alt, 300)}]`);
  if (p.video?.alt) out.push(`[video: ${clip(p.video.alt, 300)}]`);
  const parent = p.parent && context.get(p.parent);
  if (parent?.text?.trim()) out.push(`In reply to @${parent.handle}: ${clip(parent.text, 400)}`);
  const quoted = p.quoted && context.get(p.quoted);
  if (quoted?.text?.trim()) out.push(`Quoting @${quoted.handle}: ${clip(quoted.text, 400)}`);
  return out.filter(Boolean).join('\n').slice(0, 6000);
}

/** What a post result needs to draw itself, beyond its text. */
export function postMeta(rkey, record) {
  const p = postParts(record);
  const meta = { path: `/posting/${encodeURIComponent(rkey)}` };
  const images = p.images.filter((i) => i.cid).slice(0, 4);
  if (images.length) meta.images = images;
  if (p.video?.cid) meta.video = p.video;
  if (p.link?.uri) meta.link = p.link;
  if (p.parent) meta.parent = p.parent;
  if (p.quoted) meta.quote = p.quoted;
  return meta;
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export function chunk(items, n) {
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

export async function getJson(url, { tries = 3, headers } = {}) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
      if (res.ok) return await res.json();
      last = new Error(`${res.status} from ${new URL(url).host}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw last;
}

/** { handle, text } for each post URI that still exists, from the public AppView. */
async function fetchContext(uris) {
  const want = [...new Set(uris.filter((u) => u && u.includes(`/${POST}/`)))];
  const context = new Map();
  await mapLimit(chunk(want, 25), 4, async (batch) => {
    const q = new URLSearchParams();
    for (const u of batch) q.append('uris', u);
    const body = await getJson(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${q}`);
    for (const post of body.posts || []) {
      context.set(post.uri, { handle: post.author?.handle || '', text: clean(post.record?.text) });
    }
  });
  return context;
}

/** A reply to someone else's post, rather than the next post of Dame's own thread. */
export function isReplyToOthers(record) {
  const parent = record?.reply?.parent?.uri;
  return Boolean(parent) && !parent.startsWith(`at://${ME_DID}/`);
}

const posts = {
  collection: POST,
  async build(records) {
    const context = await fetchContext(
      records.flatMap((r) => {
        const p = postParts(r.value);
        return [p.parent, p.quoted];
      }),
    );
    return records.map((r) => ({
      kind: 'posting',
      title: '',
      text: displayText(r.value),
      document: postDocument(r.value, context),
      // A reply to someone else. One to Dame's own post continues a thread
      // and counts as a post: "no replies" keeps it.
      reply: isReplyToOthers(r.value),
      createdAt: isoOrNull(r.value?.createdAt),
      meta: postMeta(rkeyOf(r.uri), r.value),
    }));
  },
};

// ---------------------------------------------------------------------------
// Everything else: one record at a time

/** A source whose records each become an item (or null) on their own. */
function simple(collection, toItem) {
  return {
    collection,
    async build(records) {
      return Promise.all(records.map(async (r) => (await toItem(r.value || {}, rkeyOf(r.uri))) || null));
    },
  };
}

const pathOf = (collection, rkey, value) => publicRecordPath({ repo: ME_DID, collection, rkey, value });

/** Blog posts and portfolio works: the publication decides which. */
const documents = simple('site.standard.document', (v, rkey) => {
  const path = pathOf('site.standard.document', rkey, v);
  if (!path) return null;
  const body = bodyText(v.content);
  const description = clean(v.description).trim();
  const tags = Array.isArray(v.tags) ? v.tags.filter((t) => typeof t === 'string') : [];
  return {
    kind: path.startsWith('/creating') ? 'creating' : 'blogging',
    title: clean(v.title).trim(),
    text: description || clip(body, 300),
    document: lines(v.title, description, tags.length ? `Tags: ${tags.join(', ')}` : '', body),
    createdAt: isoOrNull(v.publishedAt || v.createdAt),
    meta: { path, ...(blobCid(v.coverImage) ? { cover: blobCid(v.coverImage) } : {}) },
  };
});

/** Status updates. */
const statuses = simple('is.dame.now', (v, rkey) => {
  const status = clean(v.status).trim();
  const path = pathOf('is.dame.now', rkey, v);
  if (!status || !path) return null;
  return { kind: 'logging', title: '', text: status, document: status, createdAt: isoOrNull(v.createdAt), meta: { path } };
});

/** Songs played. Every play is a row; a search shows each song once. */
function plays(collection) {
  return simple(collection, (v, rkey) => {
    const track = clean(playTrackName(v)).trim();
    const path = pathOf(collection, rkey, v);
    if (!track || !path) return null;
    const artists = clean(playArtistLine(v)).trim();
    const album = clean(v.releaseName).trim();
    return {
      kind: 'listening',
      title: track,
      text: artists,
      document: lines(`${track}${artists ? ` by ${artists}` : ''}`, album ? `From ${album}` : ''),
      createdAt: isoOrNull(playedAtOf(v)),
      meta: { path, ...(album ? { album } : {}) },
    };
  });
}

/** iNaturalist observations, mirrored to the PDS. */
function observations(collection, kind) {
  return simple(collection, (v, rkey) => {
    const path = pathOf(collection, rkey, v);
    const common = clean(v.taxon?.commonName).trim();
    const latin = clean(v.taxon?.name).trim();
    if (!path || !(common || latin)) return null;
    const description = clean(v.description).trim();
    const photo = Array.isArray(v.photos) ? v.photos.find((p) => p?.url)?.url : null;
    return {
      kind,
      title: common || latin,
      text: lines(common ? latin : '', description),
      document: lines(common, latin, description),
      createdAt: isoOrNull(v.createdAt),
      meta: { path, ...(photo ? { photo } : {}) },
    };
  });
}

/** Are.na galleries. The record only names the channel; Are.na has its words. */
const galleries = simple('is.dame.arena.channel', async (v, rkey) => {
  if (v.enabled === false) return null;
  const slug = String(v.arenaSlug || rkey);
  let channel = null;
  try {
    channel = await getJson(`${ARENA_API}/channels/${encodeURIComponent(slug)}`, { tries: 2 });
  } catch {
    // Named from the slug below.
  }
  const title = clean(v.title || channel?.title).trim() || slug.replace(/-/g, ' ');
  const description = clean(
    v.description || (typeof channel?.description === 'string' ? channel.description : channel?.description?.plain),
  ).trim();
  return {
    kind: 'curating',
    title,
    text: description,
    document: lines(title, description),
    createdAt: isoOrNull(v.createdAt),
    meta: { path: `/curating/${encodeURIComponent(rkey)}` },
  };
});

const experiments = simple(EXPERIMENT_NSID, (v) => {
  if (isDraft(v)) return null;
  const title = clean(v.title).trim();
  const pitch = clean(v.pitch).trim();
  const body = bodyText(v.content);
  return {
    kind: 'experimenting',
    title,
    text: pitch || clip(body, 300),
    document: lines(title, pitch, clean(v.ask), clean(v.imageAlt), body),
    createdAt: isoOrNull(v.createdAt),
    meta: { path: experimentPath(v) },
  };
});

/** Photo galleries on Grain. */
const photoGalleries = simple('social.grain.gallery', (v, rkey) => {
  const path = pathOf('social.grain.gallery', rkey, v);
  const title = clean(v.title || v.name).trim();
  const description = clean(v.description || v.caption).trim();
  if (!path || !(title || description)) return null;
  return {
    kind: 'photographing',
    title,
    text: description,
    document: lines(title, description),
    createdAt: isoOrNull(v.createdAt),
    meta: { path },
  };
});

// Section pages whose address isn't their record key. `about` has no page of
// its own (it opens as the info sheet), so it isn't found.
const PAGE_PATHS = { resume: '/available', guestbook: '/welcoming', subscribe: '/blogging/subscribe', about: null };

const pages = simple('is.dame.page', (v, rkey) => {
  const path = rkey in PAGE_PATHS ? PAGE_PATHS[rkey] : `/${encodeURIComponent(rkey)}`;
  const title = clean(v.title).trim();
  if (!path || !title || v.hidden === true || v.draft === true) return null;
  const intro = clean(v.intro || v.description).trim();
  return {
    kind: 'page',
    title,
    text: intro,
    document: lines(title, intro, clip(v.body, 3000)),
    createdAt: isoOrNull(v.updatedAt || v.createdAt),
    meta: { path },
  };
});

/**
 * Every source, the small ones first: on an empty index they fill in the
 * first run, ahead of the long backfill of posts.
 */
export const SOURCES = [
  pages,
  documents,
  experiments,
  galleries,
  photoGalleries,
  statuses,
  observations('is.dame.mothing.observation', 'mothing'),
  observations('is.dame.observing.observation', 'observing'),
  plays('fm.teal.feed.play'),
  plays('fm.teal.alpha.feed.play'),
  posts,
];
