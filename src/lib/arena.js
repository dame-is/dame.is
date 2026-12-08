// Tiny isomorphic Are.na v3 client. No SDK — just fetch + JSON, so it runs
// in both `scripts/prefetch.mjs` (Node) and the browser.
//
// A read-only personal access token (ARENA_ACCESS_TOKEN) raises the rate
// ceiling from the 30 req/min guest tier to the account's tier. It is applied
// two ways so both the build and the live site are authenticated, while the
// secret never reaches the client bundle:
//   - Node (build-time prefetch): sent straight to api.are.na as a Bearer.
//   - Browser (live refresh): requests go through our same-origin `/api/arena`
//     serverless proxy, which injects the token server-side.
// The env var is deliberately not VITE_-prefixed so Vite can never inline it.

import { formatDateFull, relativeDay } from './time.js';

const ARENA_API = 'https://api.are.na/v3';

// Browser calls hit the serverless proxy instead of api.are.na directly.
const ARENA_PROXY = '/api/arena';

// Courtesy identification for build-time requests so are.na can see who
// is calling. Node only — browsers forbid setting User-Agent, but their
// requests already carry an Origin/Referer of dame.is.
const ARENA_USER_AGENT = 'dame.is prefetch (+https://dame.is)';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);

/**
 * Build-time only: undefined in the browser. Accepts a few common env-var
 * names so a token set under any of them is picked up.
 */
export function arenaAccessToken() {
  if (typeof process === 'undefined') return undefined;
  const env = process.env || {};
  return env.ARENA_ACCESS_TOKEN || env.ARENA_TOKEN || env.ARENA_API_KEY || undefined;
}

async function arenaJson(path) {
  const headers = {};
  let url;
  if (IS_NODE) {
    // Build time: talk to are.na directly, authenticating with the token.
    const token = arenaAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    headers['User-Agent'] = ARENA_USER_AGENT;
    url = `${ARENA_API}${path}`;
  } else {
    // Browser: go through the same-origin proxy, which adds the token.
    url = `${ARENA_PROXY}?path=${encodeURIComponent(path)}`;
  }
  const res = await fetch(url, {
    headers: Object.keys(headers).length ? headers : undefined,
  });
  if (!res.ok) {
    const err = new Error(`are.na HTTP ${res.status} for ${path}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// A channel slug, in the same character set /api/arena forwards.
const CHANNEL_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * The channel slug in whatever was pasted: a channel link
 * (are.na/<user>/<slug> or are.na/channel/<slug>, with or without the scheme,
 * www, a trailing slash or a query) or a bare slug. Null when it names
 * something else: a block, a profile, another site.
 */
export function arenaChannelSlug(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (CHANNEL_SLUG.test(s)) return s.toLowerCase();
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (!/(^|\.)are\.na$/i.test(url.hostname)) return null;
  const [first, slug] = url.pathname.split('/').filter(Boolean);
  if (!slug || first === 'block') return null;
  return CHANNEL_SLUG.test(slug) ? slug.toLowerCase() : null;
}

/** `GET /v3/channels/{slug}` — channel metadata (title, description, counts). */
export function fetchChannelMeta(arenaSlug) {
  return arenaJson(`/channels/${encodeURIComponent(arenaSlug)}`);
}

/** One contents page, in the channel's curated (position) order. */
export function fetchChannelPage(arenaSlug, page = 1, per = 100) {
  return arenaJson(
    `/channels/${encodeURIComponent(arenaSlug)}/contents?page=${page}&per=${per}&sort=position_asc`,
  );
}

/**
 * Normalize an are.na block to the compact shape the gallery pages (and
 * snapshots) use. Handles Image, Link and Embed blocks (with a preview image)
 * and Text blocks (rendered as a text tile). Returns null for everything else —
 * Attachment, nested Channels, and blocks without a preview.
 *
 * Embed is what are.na makes of a link it can play (a YouTube video, a
 * SoundCloud track). It carries the same preview image as a Link, plus the
 * player's own size; the page decides whether it can play it.
 */
export function normalizeBlock(block) {
  if (!block) return null;

  // Text block → a text tile (are.na channels often mix single words / notes
  // in with the images). content is `{ markdown, html, plain }` on v3.
  if (block.type === 'Text') {
    const text = arenaText(block.content).trim();
    if (!text) return null;
    return {
      id: block.id,
      type: 'text',
      text,
      position: block.connection?.position ?? null,
      connectedAt: block.connection?.connected_at || null,
    };
  }

  const img = block?.image;
  if (!img?.src) return null;
  if (block.type !== 'Image' && block.type !== 'Link' && block.type !== 'Embed') return null;
  const embed =
    block.type === 'Embed'
      ? { width: block.embed?.width || null, height: block.embed?.height || null }
      : undefined;
  return {
    id: block.id,
    type: block.type.toLowerCase(), // 'image' | 'link' | 'embed'
    title: block.title || '',
    alt: img.alt_text || block.title || '',
    thumb: {
      src: img.small?.src || img.src,
      src2x: img.small?.src_2x || null,
      width: img.small?.width || img.width || null,
      height: img.small?.height || img.height || null,
    },
    large: img.large?.src || img.src,
    width: img.width || null,
    height: img.height || null,
    aspectRatio: img.aspect_ratio || null,
    sourceUrl: block.source?.url || block.embed?.url || null,
    // The page title behind a Link block ("Polysemy - Wikipedia").
    sourceTitle: block.source?.title || block.title || '',
    ...(embed && { embed }),
    position: block.connection?.position ?? null,
    connectedAt: block.connection?.connected_at || null,
  };
}

/**
 * are.na v3 returns rich-text fields (e.g. a channel description) as a
 * `{ markdown, html, plain }` object — or a plain string on older/simple
 * shapes. Coerce either into a display string (preferring the plain text) so
 * it's never handed to React as an object child.
 */
export function arenaText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return value.plain || value.markdown || '';
  return String(value);
}

/**
 * Pick a gallery's cover thumbnail from its normalized blocks. Honours an
 * author-chosen `coverBlockId` (the are.na block id) when that block is present;
 * otherwise falls back to the first block — the historical default.
 */
/**
 * What a channel holds, for its row on /curating: the first `n` blocks in
 * are.na's own position order, trimmed to what a small square needs (a
 * thumbnail, or a text block's words). Sixteen, the most columns the page grid
 * ever has; the row shows as many as the window has columns (Curating.css).
 */
export function channelStrip(blocks, n = 16) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && (b.thumb || b.type === 'text'))
    .slice(0, n)
    .map((b) =>
      b.type === 'text'
        ? { id: b.id, type: 'text', text: String(b.text || '').slice(0, 140) }
        : { id: b.id, type: b.type, alt: b.alt || '', thumb: b.thumb },
    );
}

export function pickCoverThumb(blocks, coverBlockId) {
  const list = Array.isArray(blocks) ? blocks : [];
  if (coverBlockId != null && coverBlockId !== '') {
    const chosen = list.find((b) => String(b?.id) === String(coverBlockId));
    if (chosen?.thumb) return chosen.thumb;
  }
  // First block that actually has a thumbnail — text tiles have none.
  return list.find((b) => b?.thumb)?.thumb || null;
}

/**
 * How a gallery lays its blocks out, offered in the channel record's editor and
 * in the sort switch at the top of the gallery page. `newest` is the default:
 * a gallery opens on what was added last, with any pins ahead of it. `curated`
 * is are.na's own position order, the one the author arranged by hand over
 * there, and was the site's only order before the record could ask for another.
 *
 * `newest`/`oldest` sort by when a block was CONNECTED to this channel, which is
 * not the same question as position: reordering blocks on are.na moves their
 * position and leaves their connection date alone.
 *
 * `short` is the word the page's sort switch shows.
 */
export const BLOCK_ORDERS = [
  { value: 'newest', short: 'newest', label: 'Newest first — most recently added to the channel' },
  { value: 'oldest', short: 'oldest', label: 'Oldest first — as they were added' },
  { value: 'curated', short: 'curated', label: 'Curated — the order they sit in on are.na' },
  { value: 'random', short: 'random', label: 'Random — reshuffled on every visit' },
];

export const DEFAULT_BLOCK_ORDER = 'newest';

/** `value` when it names one of BLOCK_ORDERS, otherwise the default. */
export function resolveBlockOrder(value) {
  return BLOCK_ORDERS.some((o) => o.value === value) ? value : DEFAULT_BLOCK_ORDER;
}

/** When a block joined this channel, in ms, or null if it doesn't say. */
const connectedMs = (b) => {
  const t = Date.parse(b?.connectedAt || '');
  return Number.isNaN(t) ? null : t;
};

/**
 * Fisher–Yates driven by a seeded PRNG (mulberry32), so one seed shuffles one
 * way. The seed matters: a gallery paints from the build snapshot and then
 * again from are.na, and an unseeded shuffle would deal the page twice.
 */
function shuffle(list, seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The unpinned remainder, in the order the channel asked for. */
function sortRest(rest, order, seed) {
  if (order === 'random') return shuffle(rest, seed);
  if (order !== 'newest' && order !== 'oldest') return rest; // curated, and anything unrecognised
  // A block with no connection date sorts after the dated ones rather than to
  // one end of them, where a missing date would read as "added first" (or last).
  // Sort is stable, so within each group the channel's own order survives.
  const dated = [];
  const undated = [];
  for (const b of rest) (connectedMs(b) === null ? undated : dated).push(b);
  const dir = order === 'newest' ? -1 : 1;
  dated.sort((x, y) => dir * (connectedMs(x) - connectedMs(y)));
  return [...dated, ...undated];
}

/**
 * A gallery's blocks in the order its record asks for them.
 *
 * Pinned blocks lead, in the order they were pinned — a pin is "this one first",
 * and it holds whichever way the rest is sorted, including random. A pin naming
 * a block that has since left the channel simply places nothing; the record is
 * not rewritten for it, so unpinning on are.na and re-adding still works.
 *
 * @param {Array} blocks           normalized blocks, in are.na position order
 * @param {object} [opts]
 * @param {string} [opts.order]    one of BLOCK_ORDERS
 * @param {Array}  [opts.pinned]   are.na block ids, in pin order
 * @param {number} [opts.seed]     shuffle seed; hold it steady across a visit
 * @returns {Array} a new array; the input is never mutated
 */
export function orderBlocks(blocks, { order = DEFAULT_BLOCK_ORDER, pinned = [], seed = 0 } = {}) {
  const list = (Array.isArray(blocks) ? blocks : []).filter(Boolean);
  if (list.length < 2) return [...list];
  const byId = new Map(list.map((b) => [String(b.id), b]));
  const head = [];
  const taken = new Set();
  for (const id of Array.isArray(pinned) ? pinned : []) {
    const key = String(id);
    const block = byId.get(key);
    if (block && !taken.has(key)) {
      head.push(block);
      taken.add(key);
    }
  }
  const rest = taken.size ? list.filter((b) => !taken.has(String(b.id))) : list;
  return [...head, ...sortRest(rest, order, seed)];
}

/**
 * How /curating lists its galleries, offered in the sort switch at the top of
 * the page. `recent` is the default: the channel most recently changed on
 * are.na comes first. `curated` is the records' own `order` field, the only
 * order the index had before. Galleries have no pins; pins are per block.
 */
export const GALLERY_ORDERS = [
  { value: 'recent', short: 'recent' },
  { value: 'curated', short: 'curated' },
  { value: 'title', short: 'a–z' },
];

export const DEFAULT_GALLERY_ORDER = 'recent';

/** `value` when it names one of GALLERY_ORDERS, otherwise the default. */
export function resolveGalleryOrder(value) {
  return GALLERY_ORDERS.some((o) => o.value === value) ? value : DEFAULT_GALLERY_ORDER;
}

const updatedMs = (g) => {
  const t = Date.parse(g?.updatedAt || '');
  return Number.isNaN(t) ? null : t;
};

/**
 * The /curating index in the order asked for. As with blocks, a gallery with no
 * date sorts after the dated ones, and the sort is stable, so ties keep the
 * records' own order.
 *
 * @param {Array} galleries  in the records' `order`, as loadGalleries leaves them
 * @param {string} [order]   one of GALLERY_ORDERS
 * @returns {Array} a new array; the input is never mutated
 */
export function orderGalleries(galleries, order = DEFAULT_GALLERY_ORDER) {
  const list = (Array.isArray(galleries) ? galleries : []).filter(Boolean);
  if (order === 'curated') return [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (order === 'title') {
    return [...list].sort((a, b) =>
      String(a.title || a.slug || '').localeCompare(String(b.title || b.slug || ''), undefined, {
        sensitivity: 'base',
      }),
    );
  }
  const dated = [];
  const undated = [];
  for (const g of list) (updatedMs(g) === null ? undated : dated).push(g);
  dated.sort((a, b) => updatedMs(b) - updatedMs(a));
  return [...dated, ...undated];
}

/**
 * How old a channel is, from when it was made on are.na: "2 years old",
 * "3 weeks old", "new today". The same buckets as relativeDay, so it never
 * disagrees with an "x ago" elsewhere on the site. Empty without a date.
 */
export function channelAge(createdAt, now = new Date()) {
  const rel = relativeDay(createdAt, now);
  if (!rel) return '';
  if (rel === 'today') return 'new today';
  if (rel === 'yesterday') return '1 day old';
  return rel.replace(/ ago$/, ' old');
}

/**
 * The line under a gallery's title: "Updated October 29, 2026 · 250 blocks ·
 * 2 years old". Each part is left out when its fact is missing (a snapshot
 * from before createdAt was kept has no age), so the line never prints a
 * blank between dots.
 */
export function galleryFacts({ updatedAt, blockCount, createdAt } = {}, now = new Date()) {
  const parts = [];
  const updated = updatedAt ? formatDateFull(updatedAt) : '';
  if (updated) parts.push(`Updated ${updated}`);
  if (blockCount != null) parts.push(`${blockCount} ${blockCount === 1 ? 'block' : 'blocks'}`);
  const age = channelAge(createdAt, now);
  if (age) parts.push(age);
  return parts;
}

/* ── One block on a page of its own ───────────────────────────────────────── */

/**
 * An are.na block id, as it appears in `/curating/{gallery}/{block}`: digits,
 * no leading zero. Anything else names no block, so the edge can say 404
 * without asking anybody.
 */
export function isBlockId(value) {
  return /^[1-9]\d{0,11}$/.test(String(value ?? ''));
}

/** Where one block of a gallery lives on this site. */
export function blockPath(slug, id) {
  return `/curating/${encodeURIComponent(String(slug))}/${encodeURIComponent(String(id))}`;
}

/** The block with this are.na id among a gallery's blocks, or null. */
export function findBlock(blocks, id) {
  const want = String(id ?? '');
  if (!want) return null;
  return (Array.isArray(blocks) ? blocks : []).find((b) => b && String(b.id) === want) || null;
}

// are.na titles an uploaded image after its file ("0_0-1-.jpeg"), or after
// the address it was saved from, query and all ("…_n.jpg?stp=dst-jpg…"),
// neither of which says anything about the picture.
const FILENAME = /\.(jpe?g|png|gif|webp|avif|heic|bmp|tiff?)(\?.*|…)?$/i;

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * What a block calls itself, or '' when it has nothing worth saying. A link or
 * an embed is named after the page it points at (its title, else its site); an
 * image by its title, unless that is only a filename. A text block is its
 * words and has no other name.
 */
export function blockName(b) {
  if (!b || b.type === 'text') return '';
  if (b.type === 'link' || b.type === 'embed') {
    return String(b.sourceTitle || b.title || hostOf(b.sourceUrl) || '').trim();
  }
  const title = String(b.title || '').trim();
  return title && !FILENAME.test(title) ? title : '';
}

/**
 * The credit under a block: "are.na · connected November 3, 2024 · 640×480".
 * `size` is whichever box the block is shown in (a player's, for a video that
 * plays), the block's own image by default.
 */
export function blockCredit(b, size = b) {
  return [
    'are.na',
    b?.connectedAt ? `connected ${formatDateFull(b.connectedAt)}` : '',
    size?.width && size?.height ? `${size.width}×${size.height}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Google Lens, asked where else an image appears. */
export function reverseImageSearchUrl(imageUrl) {
  return `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(imageUrl)}`;
}

/** Cut at a word, with an ellipsis, when longer than `max` characters. */
function clipWords(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1).replace(/\s+\S*$/, '');
  return `${cut || s.slice(0, max)}…`;
}

/**
 * The words a block's page and its share card go by: `{ title, description,
 * alt }`. The title is the block's name, a text block's words, or failing both
 * the gallery's title; the description says which gallery it is one of; `alt`
 * says what the card shows to somebody who can't see it.
 */
export function blockCopy(block, gallery = {}) {
  const galleryTitle = arenaText(gallery.title) || gallery.slug || 'a gallery';
  const name = blockName(block);
  const isText = block?.type === 'text';
  const title = name || (isText ? clipWords(block.text, 90) : '') || galleryTitle;
  const n = Number.isFinite(gallery.blockCount) ? gallery.blockCount : null;
  const description =
    n && n > 1
      ? `One of ${n.toLocaleString('en-US')} blocks in ${galleryTitle}.`
      : `A block in ${galleryTitle}.`;
  // are.na falls back to the title for alt text, so the same filename check.
  const said = String(block?.alt || '').trim();
  const picture = said && !FILENAME.test(said) ? said : name;
  const alt = isText
    ? clipWords(block.text, 300)
    : picture
      ? `${picture}, from ${galleryTitle}`
      : `A picture from ${galleryTitle}`;
  return { title, description, alt };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch a channel's contents (position order), normalized. `maxPages` caps
 * depth (default 10 pages × 100 = 1000 blocks); `truncated` tells callers to
 * point at are.na for the rest. `delayMs` spaces requests to respect the
 * rate tier — only needed at build time when many channels queue up.
 */
export async function fetchAllBlocks(arenaSlug, { per = 100, maxPages = 10, delayMs = 0 } = {}) {
  const blocks = [];
  let page = 1;
  let truncated = false;
  for (;;) {
    const res = await fetchChannelPage(arenaSlug, page, per);
    for (const b of res?.data || []) {
      const n = normalizeBlock(b);
      if (n) blocks.push(n);
    }
    if (!res?.meta?.has_more_pages) break;
    if (page >= maxPages) {
      truncated = true;
      break;
    }
    page += 1;
    if (delayMs) await sleep(delayMs);
  }
  return { blocks, truncated };
}
