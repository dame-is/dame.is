// The site search index: every searchable record in Dame's repo (the sources
// in api/_lib/searchSources.js), embedded, in the `dameis.search_index` table
// on the atpota.to Supabase project (docs/sql/search-index.sql).
//
// Server-side only: it holds the Supabase service role key. The table is
// reached through the `dameis_*` database functions, never directly.
//
// Keeping it in sync (syncSearchIndex) without a firehose, inside one cron
// run: the PDS lists a collection newest first, 100 to a page, and a page plus
// its cursor says exactly which rkeys exist in that slice of the collection.
// So each page is reconciled against the index for the same slice: indexed
// records the PDS no longer lists were deleted, listed records the index lacks
// (or has under another cid) need embedding. A run reads each collection from
// the top until it meets records it already has (new ones), then carries on a
// slow pass through the rest of each collection from where the last run left
// off (deletions of old records, and the backfill). Once a collection's pass
// reaches the end it rests for `sweepEveryMs` before starting again, so most
// hourly runs only read the top page of each collection.
//
// Searching (searchSite): the database returns candidates close in meaning
// plus exact-word matches; a reranker reads them against the query, scores
// them, and drops the ones that don't answer it. The reranker costs about
// 0.2 cents a search, so there's a daily cap; past it, or if the reranker
// fails, the database's own ordering stands, with a looser cutoff.

import { embed, embedMany, rerank, gateway } from 'ai';
import { ME_DID } from '../../src/config.js';
import { resolvePds } from '../../src/lib/atproto.js';
import { SOURCES, chunk, getJson, mapLimit, oneLine } from './searchSources.js';

export const EMBED_MODEL = 'openai/text-embedding-3-small';
const EMBED_OPTIONS = { openai: { dimensions: 1024 } };
// Cohere's reranker as Amazon Bedrock serves it: the one reranker on the AI
// Gateway that meets the team's zero-data-retention setting (checked
// 2026-12-08; the others are refused).
export const RERANK_MODEL = 'cohere/rerank-v3.5';
const PAGE = 100;
export const MAX_QUERY = 200;

// Reranker scores run 0 to 1. Nonsense and unrelated queries topped out near
// 0.13 in testing; real answers scored from about 0.2 up.
export const RERANK_FLOOR = 0.15;
// Without the reranker: cosine similarity, where unrelated queries reached
// about 0.44 and good answers usually start around 0.45.
export const SIMILARITY_FLOOR = 0.4;
// What the reranker judges well: prose. A moth, a song or a gallery reaches it
// as little more than a name, which it scores as a weak answer even when it's
// the right one (a moth sighting under 0.1 for "moths at the porch light",
// checked 2026-12-09).
const PROSE = new Set(['posting', 'blogging', 'page']);
const DEFAULT_RERANK_CAP = 500;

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
// Queries

// "What does Dame think about X" is a question about X: the name matches every
// post that mentions Dame rather than the posts Dame wrote about X.
const NAME = /\b(what (does|did|do) dame (think|say|feel) (about|of|on)|dame\.is|dame[’']s|dame)\b/gi;

/** A search box's text, tidied and capped. Empty when there's nothing to search for. */
export function normalizeQuery(q) {
  return oneLine(typeof q === 'string' ? q : '').slice(0, MAX_QUERY);
}

/** The text actually searched for: Dame's name taken out. */
export function queryText(q) {
  const query = normalizeQuery(q);
  return oneLine(query.replace(NAME, ' ')) || query;
}

/** A vector as pgvector's text form, rounded to keep request bodies small. */
export function vectorLiteral(v) {
  return `[${Array.from(v, (x) => Number(x.toFixed(6))).join(',')}]`;
}

// ---------------------------------------------------------------------------
// Sync

const rkeyOf = (uri) => String(uri || '').split('/').pop();

/** One page of a collection from the PDS, newest first. */
async function listPage(pds, collection, cursor) {
  const q = new URLSearchParams({ repo: ME_DID, collection, limit: String(PAGE) });
  if (cursor) q.set('cursor', cursor);
  const body = await getJson(`${pds}/xrpc/com.atproto.repo.listRecords?${q}`);
  return { records: Array.isArray(body.records) ? body.records : [], cursor: body.cursor || null };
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

/** Builds, embeds and stores a batch of listed records from one source. */
async function indexRecords({ collection, build }, records) {
  const items = await build(records);
  const vectors = await embedDocuments(items.map((it) => it?.document || ''));
  const rows = records.map((r, i) => {
    const it = items[i];
    return {
      collection,
      rkey: rkeyOf(r.uri),
      cid: r.cid,
      // A record that shouldn't be found keeps a row with no words and no
      // vector, which no search can match.
      kind: it?.kind || 'hidden',
      created_at: it?.createdAt || null,
      title: it?.title || '',
      text: it?.text || '',
      reply: Boolean(it?.reply),
      meta: it?.meta || {},
      embedding: it && vectors[i] ? vectorLiteral(vectors[i]) : null,
    };
  });
  for (const part of chunk(rows, 100)) {
    await rpc('dameis_search_upsert', { items: part });
  }
  return vectors.filter(Boolean).length;
}

/**
 * One run of the sync. Lists until `listMs` has passed or `maxNew` records
 * need embedding, then embeds them in groups, stopping when `totalMs` has
 * passed. The slow passes only move on once everything queued is stored, so a
 * run cut short repeats those pages next time instead of skipping records.
 * The defaults fit the cron's five minutes, with room to spare: an empty
 * index fills in three or four runs.
 */
export async function syncSearchIndex({
  sources = SOURCES,
  listMs = 30_000,
  totalMs = 240_000,
  maxNew = 12_000,
  sweepEveryMs = 6 * 60 * 60 * 1000,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const started = now();
  const pds = await resolvePds(ME_DID);
  const state = (await rpc('dameis_sync_state_get')) || {};
  const sweeps = { ...(state.sweeps || {}) };
  const queue = new Map();
  let pages = 0;
  let deleted = 0;

  // Lists the page of `collection` below `cursor` (the top when null) and
  // reconciles it. Returns the cursor for the page after it, or null at the
  // end of the collection, and whether the page held a record already indexed.
  async function visit(collection, cursor) {
    const page = await listPage(pds, collection, cursor);
    pages++;
    const records = page.records.filter((r) => r?.uri && r.cid);
    const last = records.length ? rkeyOf(records.at(-1).uri) : null;
    const end = !records.length || !page.cursor;
    // The slice this page covers is [last, cursor). That only holds while the
    // PDS's cursor is the last rkey it returned, which is how the reference
    // PDS pages; if that ever changes, stop rather than delete the wrong rows.
    if (!end && page.cursor !== last) {
      throw new Error(`unexpected listRecords cursor ${page.cursor} after ${last}`);
    }
    const seen = Object.fromEntries(records.map((r) => [rkeyOf(r.uri), r.cid]));
    const result = await rpc('dameis_search_reconcile', { coll: collection, lo: end ? '' : last, hi: cursor, seen });
    deleted += result?.deleted || 0;
    const staleSet = new Set(result?.stale || []);
    for (const r of records) {
      if (staleSet.has(rkeyOf(r.uri))) queue.set(`${collection} ${rkeyOf(r.uri)}`, { collection, record: r });
    }
    return { next: end ? null : last, known: records.length - staleSet.size > 0 };
  }

  const listing = () => now() - started < listMs && queue.size < maxNew;

  // New records: each collection from the top until a page holds ones
  // already indexed. Where the head stopped is where its slow pass picks up
  // when it has none in progress.
  const heads = new Map();
  for (const { collection } of sources) {
    if (!listing()) break;
    let head = null;
    let ended = false;
    do {
      const { next, known } = await visit(collection, head);
      if (!next) ended = true;
      head = next;
      if (known) break;
    } while (head && listing());
    heads.set(collection, { head, ended });
  }

  // The slow passes, each from where the last run stopped, for collections
  // with one under way or due.
  const due = (collection) => {
    const s = sweeps[collection];
    if (s?.cursor) return true;
    const at = Date.parse(s?.sweptAt || '');
    return !Number.isFinite(at) || now() - at >= sweepEveryMs;
  };
  const swept = new Map();
  for (const { collection } of sources) {
    const h = heads.get(collection);
    if (!h) break;
    if (h.ended) {
      swept.set(collection, { cursor: null, done: true });
      continue;
    }
    if (!due(collection)) continue;
    let cursor = sweeps[collection]?.cursor || h.head;
    let done = false;
    while (!done && listing()) {
      cursor = (await visit(collection, cursor)).next;
      if (!cursor) done = true;
    }
    swept.set(collection, { cursor, done });
  }

  // Embed and store, while there's time, two groups at a time so one group's
  // embedding calls overlap the other's database writes.
  const pending = [...queue.values()];
  const groups = [];
  for (const source of sources) {
    const records = pending.filter((p) => p.collection === source.collection).map((p) => p.record);
    for (const part of chunk(records, 250)) groups.push({ source, records: part });
  }
  let stored = 0;
  let embedded = 0;
  await mapLimit(groups, 2, async ({ source, records }) => {
    if (now() - started > totalMs) return;
    // Not `embedded += await …`: that reads the total before the await, and
    // the other group's count would be lost.
    const n = await indexRecords(source, records);
    embedded += n;
    stored += records.length;
    log(`stored ${stored}/${pending.length}`);
  });

  const finished = stored === pending.length;
  if (finished) {
    for (const [collection, s] of swept) {
      sweeps[collection] = s.done
        ? { cursor: null, sweptAt: new Date(now()).toISOString() }
        : { ...sweeps[collection], cursor: s.cursor };
    }
  }
  const next = { sweeps, ranAt: new Date(now()).toISOString() };
  await rpc('dameis_sync_state_put', { new_state: next });

  return {
    pages,
    deleted,
    queued: pending.length,
    stored,
    embedded,
    finished,
    sweeps,
    ms: now() - started,
  };
}

// ---------------------------------------------------------------------------
// Search

function rerankCap() {
  const n = Number(process.env.SEARCH_RERANK_DAILY_CAP);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_RERANK_CAP;
}

/** What the reranker reads for a candidate. */
function rerankText(row) {
  const m = row.meta || {};
  return [
    row.title,
    row.text,
    m.link?.title,
    m.album ? `From ${m.album}` : '',
    ...(m.images || []).map((i) => i.alt),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 2000) || ' ';
}

/**
 * Scores for each row from the reranker, or null when it's capped, failing or
 * slow. Rows it leaves out of its answer score 0.
 */
async function rerankScores(query, rows) {
  if (!rows.length) return [];
  const allowed = await rpc('dameis_rerank_take', { cap: rerankCap() }).catch(() => false);
  if (!allowed) return null;
  try {
    const { ranking } = await rerank({
      model: gateway.reranking(RERANK_MODEL),
      query,
      documents: rows.map(rerankText),
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(4000),
    });
    const scores = new Array(rows.length).fill(0);
    for (const r of ranking) scores[r.originalIndex] = r.score;
    return scores;
  } catch {
    return null;
  }
}

/** The same thing twice (a song played many times, mostly) shows once: the newest. */
function dedupe(results) {
  const byKey = new Map();
  const out = [];
  for (const r of results) {
    const key = [r.kind, r.title.toLowerCase(), r.text.toLowerCase()].join('\u0001');
    const seen = byKey.get(key);
    if (!seen) {
      const copy = { ...r, count: 1 };
      byKey.set(key, copy);
      out.push(copy);
    } else {
      seen.count++;
      if ((r.createdAt || '') > (seen.createdAt || '')) Object.assign(seen, { ...r, count: seen.count, score: seen.score });
    }
  }
  return out;
}

/**
 * The best matches for `q` across the site, best first (or newest first with
 * sort 'new'). `kinds` limits them to some kinds of thing (null for all);
 * `replies: false` leaves out Bluesky replies.
 */
export async function searchSite(q, { kinds = null, replies = true, sort = 'best', limit = 20 } = {}) {
  const value = queryText(q);
  if (!value) return { results: [], reranked: false };
  const { embedding } = await embed({ model: EMBED_MODEL, value, providerOptions: EMBED_OPTIONS, maxRetries: 2 });
  const rows =
    (await rpc('dameis_search', {
      query_embedding: vectorLiteral(embedding),
      query_text: value,
      kinds,
      include_replies: replies,
      match_count: 60,
    })) || [];

  const scores = await rerankScores(value, rows);
  let ranked;
  if (scores) {
    const scored = rows.map((r, i) => ({ r, score: scores[i] }));
    const strong = scored.filter((x) => x.score >= RERANK_FLOOR).sort((a, b) => b.score - a.score);
    // Once someone has chosen the kinds, the named things of those kinds
    // that the embedding finds close follow the reranker's picks, rather
    // than a filter to moths finding none.
    const close = kinds
      ? scored
          .filter(({ r, score }) => score < RERANK_FLOOR && !PROSE.has(r.kind) && (r.keyword || r.similarity >= SIMILARITY_FLOOR))
          .sort((a, b) => b.r.similarity - a.r.similarity)
      : [];
    ranked = [...strong, ...close];
  } else {
    ranked = rows
      .filter((r) => r.keyword || r.similarity >= SIMILARITY_FLOOR)
      .map((r) => ({ r, score: r.similarity + (r.keyword ? 0.1 : 0) }))
      .sort((a, b) => b.score - a.score);
  }

  let results = dedupe(
    ranked.map(({ r, score }) => ({
      kind: r.kind,
      uri: `at://${ME_DID}/${r.collection}/${r.rkey}`,
      path: r.meta?.path || null,
      title: r.title || '',
      text: r.text || '',
      createdAt: r.created_at,
      reply: Boolean(r.reply),
      meta: r.meta || {},
      score: Math.round(score * 1000) / 1000,
    })),
  ).filter((r) => r.path);
  if (sort === 'new') results.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  results = results.slice(0, limit);
  for (const r of results) {
    delete r.meta.path;
    if (r.count === 1) delete r.count;
  }
  return { results, reranked: Boolean(scores) };
}
