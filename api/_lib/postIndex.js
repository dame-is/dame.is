// The post search index: every app.bsky.feed.post record in Dame's repo,
// embedded for /api/search, in the `dameis.post_index` table on the atpota.to
// Supabase project (docs/sql/post-search.sql).
//
// Server-side only: it holds the Supabase service role key. The table is
// reached through the `dameis_*` database functions, never directly.
//
// What gets embedded for a post is its text, its link card and image alt text,
// and the text of the post it replies to or quotes (the same document format
// the retrieval tests scored best with). Only Dame's own words are stored; the
// other posts' words go into the vector and nowhere else.
//
// Keeping it in sync (syncPostIndex) without a firehose, inside one 60s
// function: the PDS lists posts newest first, 100 to a page, and a page plus
// its cursor says exactly which rkeys exist in that slice of the repo. So each
// page is reconciled against the index for the same slice: indexed posts the
// PDS no longer lists were deleted, listed posts the index lacks (or has under
// another cid) need embedding. A run reads from the top until it meets posts it
// already has (new posts), then carries on a slow pass through the rest of the
// repo from where the last run left off (deletions of old posts, and the
// backfill). The whole repo takes about 290 pages, so the pass comes round
// every few runs.

import { embed, embedMany } from 'ai';
import { ME_DID } from '../../src/config.js';
import { resolvePds } from '../../src/lib/atproto.js';

export const EMBED_MODEL = 'openai/text-embedding-3-small';
const EMBED_OPTIONS = { openai: { dimensions: 1024 } };
const POST = 'app.bsky.feed.post';
const APPVIEW = 'https://public.api.bsky.app';
const PAGE = 100;
export const MAX_QUERY = 200;

// ---------------------------------------------------------------------------
// Database

function dbConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
  return { url: url.replace(/\/$/, ''), key };
}

export async function rpc(fn, args = {}) {
  const { url, key } = dbConfig();
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${fn} failed: ${res.status} ${detail.slice(0, 300)}`);
  }
  const text = res.status === 204 ? '' : await res.text();
  return text ? JSON.parse(text) : null;
}

// ---------------------------------------------------------------------------
// Text

function oneLine(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function clip(s, n) {
  const t = oneLine(s);
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const space = cut.lastIndexOf(' ');
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

// Postgres text can't hold NUL, and one in a batch fails the whole upsert.
function clean(s) {
  return String(s || '').replaceAll('\u0000', '');
}

/** The parts of a post record the index uses. */
export function postParts(record) {
  const r = record || {};
  const embed = r.embed || null;
  const type = embed?.$type || '';
  const quoted =
    type === 'app.bsky.embed.record'
      ? embed.record?.uri
      : type === 'app.bsky.embed.recordWithMedia'
        ? embed.record?.record?.uri
        : null;
  const external = type === 'app.bsky.embed.external' ? embed.external : null;
  const images =
    type === 'app.bsky.embed.images'
      ? embed.images
      : type === 'app.bsky.embed.recordWithMedia'
        ? embed.media?.images
        : null;
  return {
    text: clean(r.text).trim(),
    link: external ? { title: clean(external.title), description: clean(external.description) } : null,
    alts: (Array.isArray(images) ? images : []).map((i) => clean(i?.alt).trim()).filter(Boolean),
    parent: r.reply?.parent?.uri || null,
    quoted: quoted || null,
  };
}

/** What a search result shows: the post's text, or the alt text of a post with none. */
export function displayText(record) {
  const p = postParts(record);
  return p.text || p.alts.join(' ');
}

/**
 * The text embedded for a post. `context` maps a post URI to { handle, text }
 * for the posts it replies to or quotes. Empty when there's nothing to embed.
 */
export function postDocument(record, context = new Map()) {
  const p = postParts(record);
  const lines = [p.text];
  if (p.link) lines.push(`[link: ${p.link.title}. ${clip(p.link.description, 200)}]`);
  for (const alt of p.alts) lines.push(`[image: ${clip(alt, 300)}]`);
  const parent = p.parent && context.get(p.parent);
  if (parent?.text?.trim()) lines.push(`In reply to @${parent.handle}: ${clip(parent.text, 400)}`);
  const quoted = p.quoted && context.get(p.quoted);
  if (quoted?.text?.trim()) lines.push(`Quoting @${quoted.handle}: ${clip(quoted.text, 400)}`);
  return lines.filter(Boolean).join('\n').slice(0, 6000);
}

// "What does Dame think about X" is a question about X: the name matches every
// post that mentions Dame rather than the posts Dame wrote about X.
const NAME = /\b(what (does|did|do) dame (think|say|feel) (about|of|on)|dame\.is|dame[’']s|dame)\b/gi;

/** A search box's text, tidied and capped. Empty when there's nothing to search for. */
export function normalizeQuery(q) {
  return oneLine(typeof q === 'string' ? q : '').slice(0, MAX_QUERY);
}

/** The text actually embedded for a query: Dame's name taken out. */
export function queryText(q) {
  const query = normalizeQuery(q);
  return oneLine(query.replace(NAME, ' ')) || query;
}

/** A vector as pgvector's text form, rounded to keep request bodies small. */
export function vectorLiteral(v) {
  return `[${Array.from(v, (x) => Number(x.toFixed(6))).join(',')}]`;
}

// ---------------------------------------------------------------------------
// Network

async function getJson(url, { tries = 3 } = {}) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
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

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
async function mapLimit(items, limit, fn) {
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

function chunk(items, n) {
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

const rkeyOf = (uri) => String(uri || '').split('/').pop();

/** One page of posts from the PDS, newest first. */
async function listPage(pds, cursor) {
  const q = new URLSearchParams({ repo: ME_DID, collection: POST, limit: String(PAGE) });
  if (cursor) q.set('cursor', cursor);
  const body = await getJson(`${pds}/xrpc/com.atproto.repo.listRecords?${q}`);
  return { records: Array.isArray(body.records) ? body.records : [], cursor: body.cursor || null };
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

async function embedDocuments(docs) {
  const out = new Array(docs.length).fill(null);
  const todo = docs.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  await mapLimit(chunk(todo, 96), 3, async (batch) => {
    const { embeddings } = await embedMany({
      model: EMBED_MODEL,
      values: batch.map((i) => docs[i]),
      providerOptions: EMBED_OPTIONS,
      maxRetries: 3,
    });
    embeddings.forEach((e, k) => {
      out[batch[k]] = e;
    });
  });
  return out;
}

function isoOrNull(s) {
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Embeds and stores a batch of listed records ({ uri, cid, value }). */
async function indexRecords(records) {
  const context = await fetchContext(
    records.flatMap((r) => {
      const p = postParts(r.value);
      return [p.parent, p.quoted];
    }),
  );
  const docs = records.map((r) => postDocument(r.value, context));
  const vectors = await embedDocuments(docs);
  const rows = records.map((r, i) => ({
    rkey: rkeyOf(r.uri),
    cid: r.cid,
    created_at: isoOrNull(r.value?.createdAt),
    text: displayText(r.value),
    reply: Boolean(r.value?.reply),
    embedding: vectors[i] ? vectorLiteral(vectors[i]) : null,
  }));
  for (const part of chunk(rows, 100)) {
    await rpc('dameis_post_index_upsert', { posts: part });
  }
  return vectors.filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// Sync

/**
 * One run of the sync. Lists until `listMs` has passed or `maxNew` posts need
 * embedding, then embeds them in groups, stopping when `totalMs` has passed.
 * The slow pass only moves on once everything it queued is stored, so a run
 * cut short repeats those pages next time instead of skipping their posts.
 * The defaults fit the cron's five minutes, with room to spare: at about 40
 * posts a second per group, two groups at a time, an empty index fills in two
 * or three runs.
 */
export async function syncPostIndex({
  listMs = 30_000,
  totalMs = 240_000,
  maxNew = 12_000,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const started = now();
  const pds = await resolvePds(ME_DID);
  const state = (await rpc('dameis_sync_state_get')) || {};
  const queue = new Map();
  let pages = 0;
  let deleted = 0;

  // Lists the page below `cursor` (the top when null) and reconciles it.
  // Returns the cursor for the page after it, or null at the end of the repo,
  // and whether the page held any post already indexed.
  async function visit(cursor) {
    const page = await listPage(pds, cursor);
    pages++;
    const records = page.records.filter((r) => r?.uri && r.cid);
    const last = records.length ? rkeyOf(records.at(-1).uri) : null;
    const end = !records.length || !page.cursor;
    // The slice this page covers is [last, cursor). That only holds while the
    // PDS's cursor is the last rkey it returned, which is how the reference
    // PDS pages; if that ever changes, stop rather than delete the wrong posts.
    if (!end && page.cursor !== last) {
      throw new Error(`unexpected listRecords cursor ${page.cursor} after ${last}`);
    }
    const seen = Object.fromEntries(records.map((r) => [rkeyOf(r.uri), r.cid]));
    const result = await rpc('dameis_post_index_reconcile', { lo: end ? '' : last, hi: cursor, seen });
    deleted += result?.deleted || 0;
    const staleSet = new Set(result?.stale || []);
    for (const r of records) {
      if (staleSet.has(rkeyOf(r.uri))) queue.set(rkeyOf(r.uri), r);
    }
    return { next: end ? null : last, known: records.length - staleSet.size > 0 };
  }

  const listing = () => now() - started < listMs && queue.size < maxNew;

  // New posts: from the top until a page holds posts already indexed.
  let head = null;
  let headEnded = false;
  do {
    const { next, known } = await visit(head);
    if (!next) headEnded = true;
    head = next;
    if (known) break;
  } while (head && listing());

  // The slow pass, from where the last run stopped (or just below the head).
  let sweep = headEnded ? null : state.sweepCursor || head;
  let sweepDone = headEnded;
  while (!sweepDone && listing()) {
    sweep = (await visit(sweep)).next;
    if (!sweep) sweepDone = true;
  }

  // Embed and store, while there's time, two groups at a time so one group's
  // embedding calls overlap the other's database writes.
  const pending = [...queue.values()];
  let stored = 0;
  let embedded = 0;
  await mapLimit(chunk(pending, 250), 2, async (part) => {
    if (now() - started > totalMs) return;
    embedded += await indexRecords(part);
    stored += part.length;
    log(`stored ${stored}/${pending.length}`);
  });

  const finished = stored === pending.length;
  const next = { ...state };
  if (finished) {
    next.sweepCursor = sweepDone ? null : sweep;
    if (sweepDone) next.sweptAt = new Date(now()).toISOString();
  }
  next.ranAt = new Date(now()).toISOString();
  await rpc('dameis_sync_state_put', { new_state: next });

  return {
    pages,
    deleted,
    queued: pending.length,
    stored,
    embedded,
    finished,
    sweepCursor: next.sweepCursor || null,
    sweptAt: next.sweptAt || null,
    ms: now() - started,
  };
}

// ---------------------------------------------------------------------------
// Search

/** Dame's posts closest in meaning to `q`, best first. */
export async function searchPosts(q, { limit = 20 } = {}) {
  const value = queryText(q);
  if (!value) return [];
  const { embedding } = await embed({ model: EMBED_MODEL, value, providerOptions: EMBED_OPTIONS, maxRetries: 2 });
  const rows = await rpc('dameis_search', { query_embedding: vectorLiteral(embedding), match_count: limit });
  return (rows || []).map((r) => ({
    rkey: r.rkey,
    createdAt: r.created_at,
    text: r.text,
    reply: r.reply,
    score: Math.round(r.similarity * 1000) / 1000,
  }));
}
