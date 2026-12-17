// Everyone who touched a post, and how.
//
// Constellation is the source rather than the AppView's getLikes/getRepostedBy,
// for one reason that decides the whole design: the AppView answers as a VIEWER.
// It filters what it returns by the blocks and mutes already in place, so the
// moment you use it to decide who to block it is hiding the people you already
// acted on and quietly changing its answer as you work. Constellation indexes
// the firehose and answers the same way for everyone, which is the only useful
// behaviour for an audit.
//
// Sources are DISCOVERED, not declared. A counts call returns every
// (collection, path) pair pointing at the record, so a like is found the same
// way a bookmark from an app nobody here has heard of is found. Hardcoding
// `app.bsky.feed.like:subject.uri` would have meant a tool that goes subtly
// blind every time the network grows a new verb — and the whole point of
// harvesting from the Atmosphere rather than from Bluesky is that the network
// does that constantly.
//
// What this module does NOT do is judge anyone. It returns who did what. The
// trust and distance scoring, the bands, and the protected-set veto live in
// `score.js` and run over this output. Keeping them apart is what lets the
// harvest be cached and re-scored later as the circle moves.

import {
  getBacklinkSources,
  getBacklinks,
  backlinkRows,
  flattenSources,
} from '../constellation.js';
import { isDid } from './target.js';
import { mapLimit } from './limit.js';

/** Constellation pages at 100; anything larger is silently clamped. */
const PAGE = 100;

/**
 * How many pages to pull from a single source before giving up on it.
 *
 * A viral post can carry tens of thousands of likes, and pulling all of them to
 * decide who to act on is both slow and pointless — the tail of a big post is
 * strangers, and the scoring will land every one of them in UNKNOWN. The cap is
 * per-source so a post with 20k likes still yields every reply and quote, which
 * are the engagements that actually carry intent. `truncated` on the result says
 * when this bit, and the caller is expected to surface it rather than swallow it.
 */
const MAX_PAGES = 60;

/**
 * How many sources outside Bluesky's own kinds one harvest pages.
 *
 * Each source costs at least one request, and anyone can add sources to a
 * post: one record holding the post's URI at a thousand paths is a thousand
 * sources. Bluesky's own kinds are a handful of exact paths and are always
 * paged; the rest are paged largest first up to this cap. A source past it is
 * not read, and the harvest says it is not everyone.
 */
const MAX_OTHER_SOURCES = 10;

/**
 * Sources paged at once. Each source's pages follow a cursor and must be read
 * in turn, so a post's likes are the long pole; reading the replies, quotes
 * and reposts beside them rather than after takes their time off the total.
 * Kept small, because the public instance is shared.
 */
const SOURCE_CONCURRENCY = 3;

/**
 * Map a Constellation source onto an engagement kind.
 *
 * Bluesky's own verbs get real names, matched on exact paths. Anything else is
 * `other`: its collection name is chosen by whoever wrote the record, and the
 * breakdown reaches DM replies, report templates and the agent's model
 * unfenced. `reply.root` and `reply.parent` are deliberately distinct: a
 * direct reply is a person talking TO you and a root-only match is someone
 * further down a thread who may never have addressed you at all. A quote is a
 * record embed, alone or beside media; any other path under `embed.record` is
 * not one, so a watch reading quotes does not page it.
 */
export function engagementKind({ collection, path }) {
  const p = path.startsWith('.') ? path.slice(1) : path;
  if (collection === 'app.bsky.feed.like' && p === 'subject.uri') return 'like';
  if (collection === 'app.bsky.feed.repost' && p === 'subject.uri') {
    return 'repost';
  }
  if (collection === 'app.bsky.feed.post') {
    if (p === 'reply.parent.uri') return 'reply';
    if (p === 'reply.root.uri') return 'threadReply';
    if (p === 'embed.record.uri' || p === 'embed.record.record.uri') {
      return 'quote';
    }
  }
  if (collection === 'app.bsky.feed.threadgate' && p === 'post') return 'gate';
  return 'other';
}

/**
 * Engagement kinds in the order a person reads them: loudest first.
 *
 * Used for display ordering and for `primaryKind` below. A quote carries more
 * intent than a reply, a reply more than a repost, a repost more than a like —
 * this is a claim about how much deliberate effort each takes, not about how
 * hostile any of them is.
 */
export const KIND_ORDER = [
  'quote',
  'reply',
  'threadReply',
  'repost',
  'like',
  'gate',
];

/** The loudest thing this account did, for one-line summaries. */
export function primaryKind(engagements) {
  for (const kind of KIND_ORDER) {
    if (engagements[kind]) return kind;
  }
  const rest = Object.keys(engagements);
  return rest.length ? rest[0] : null;
}

/**
 * Page one source completely (up to MAX_PAGES) and hand back its rows.
 *
 * Returns `{ rows, truncated }`. A source that fails outright comes back empty
 * with `failed: true` rather than throwing, because one dead lexicon should not
 * cost you the likes; the harvest lists it in `unread` and calls itself
 * truncated.
 *
 * A source that fails PART WAY is truncated, not complete. It used to come
 * back as complete: one transient error on page 3 of 12 handed over a third
 * of the likers with nothing to say so, and every "not everyone" warning
 * downstream stayed quiet. A partial read that looks like a whole one is the
 * worst way this can go wrong, so a failed page is asked for once more first.
 */
async function drainSource(uri, source, { signal, maxPages = MAX_PAGES } = {}) {
  const rows = [];
  let cursor;
  let pages = 0;
  const read = () => getBacklinks(uri, source, { limit: PAGE, cursor, signal });
  while (pages < maxPages) {
    const page = (await read()) ?? (signal?.aborted ? null : await read());
    if (!page) return { rows, truncated: pages > 0, failed: pages === 0 };
    rows.push(...backlinkRows(page));
    pages += 1;
    cursor = page.cursor;
    if (!cursor) return { rows, truncated: false, failed: false };
  }
  return { rows, truncated: true, failed: false };
}

/**
 * Harvest every account that interacted with `uri`.
 *
 * @param {string} uri at:// URI of the post (from `resolveTarget`)
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.maxPages] per-source page cap
 * @param {string[]} [opts.only] engagement kinds to page (e.g. quote, reply,
 *   threadReply); the rest are still counted in `sources` but not drained. A
 *   watch reads the words, and the likes on a busy post are most of its pages.
 * @param {(s: {done: number, total: number, source: string}) => void} [opts.onProgress]
 * @returns {Promise<{
 *   uri: string,
 *   harvestedAt: string,
 *   sources: Array<{collection: string, path: string, source: string, count: number,
 *                   distinctDids: number|null, kind: string, truncated: boolean,
 *                   failed: boolean}>,
 *   participants: Array<{did: string, engagements: Record<string, number>,
 *                        primary: string|null, records: Array<{kind: string, rkey: string,
 *                        collection: string}>, total: number}>,
 *   totals: { participants: number, engagements: Record<string, number>, records: number },
 *   truncated: boolean,
 *   unread: Array<{kind: string, count: number}>,
 * }>}
 *
 * `truncated` is true when anything was left out: a source cut at the page
 * cap, a source that never answered, or a source past MAX_OTHER_SOURCES.
 * `unread` names the kinds of the sources that never answered, with
 * Constellation's count of their records: what asking again may read. A
 * source past the cap is skipped every time, so it is not in `unread`.
 */
export async function harvestPost(uri, opts = {}) {
  const { signal, maxPages, onProgress, only = null } = opts;
  const raw = await getBacklinkSources(uri, { signal });
  const flat = flattenSources(raw);
  if (!flat) {
    // A caller's abort is a timeout, not a dead index.
    signal?.throwIfAborted();
    throw new Error(
      'Constellation did not answer. The backlink index is the only complete source for this, so there is no degraded mode worth running',
    );
  }

  // Only sources with something in them are paged: Bluesky's own kinds, then
  // the largest of the rest, which `flat` already lists first.
  const wanted = flat.filter(
    (s) => s.count > 0 && (!only || only.includes(engagementKind(s))),
  );
  const known = wanted.filter((s) => engagementKind(s) !== 'other');
  const others = wanted.filter((s) => engagementKind(s) === 'other');
  const live = [...known, ...others.slice(0, MAX_OTHER_SOURCES)];
  const unreadByKind = new Map();
  const sources = [];
  const byDid = new Map();
  let records = 0;

  let done = 0;
  onProgress?.({ done, total: live.length, source: live[0]?.source ?? null });
  // Not handed the signal: an aborted harvest returns what it had, each
  // source cut short and marked, as reading one source after another did.
  const drained = await mapLimit(live, SOURCE_CONCURRENCY, async (src) => {
    const out = await drainSource(uri, src.source, { signal, maxPages });
    done += 1;
    onProgress?.({ done, total: live.length, source: src.source });
    return out;
  });
  // Folded in the order the sources were listed, so participants come out
  // the same however the reads finished.
  live.forEach((src, i) => {
    const kind = engagementKind(src);
    const { rows, truncated, failed } = drained[i];
    for (const row of rows) {
      // A DID comes from whoever wrote the backlinked record, by way of the
      // index. One that is not DID syntax is nobody to block, and kept, it
      // would reach decision rows and filters as text someone chose.
      if (!isDid(row?.did)) continue;
      records += 1;
      let entry = byDid.get(row.did);
      if (!entry) {
        entry = { did: row.did, engagements: {}, records: [], total: 0 };
        byDid.set(row.did, entry);
      }
      entry.engagements[kind] = (entry.engagements[kind] || 0) + 1;
      entry.total += 1;
      entry.records.push({
        kind,
        rkey: row.rkey,
        collection: row.collection ?? src.collection,
      });
    }
    sources.push({ ...src, kind, truncated, failed });
    if (failed) {
      unreadByKind.set(kind, (unreadByKind.get(kind) || 0) + src.count);
    }
  });
  onProgress?.({ done, total: live.length, source: null });

  const participants = [...byDid.values()].map((p) => ({
    ...p,
    primary: primaryKind(p.engagements),
  }));
  // Loudest engagement first, then most engagements — so a quote-poster is at
  // the top of the list and a single silent liker is at the bottom.
  participants.sort((a, b) => {
    const ai = KIND_ORDER.indexOf(a.primary);
    const bi = KIND_ORDER.indexOf(b.primary);
    const an = ai === -1 ? KIND_ORDER.length : ai;
    const bn = bi === -1 ? KIND_ORDER.length : bi;
    return an - bn || b.total - a.total;
  });

  const engagements = {};
  for (const p of participants) {
    for (const [kind, n] of Object.entries(p.engagements)) {
      engagements[kind] = (engagements[kind] || 0) + n;
    }
  }

  return {
    uri,
    harvestedAt: new Date().toISOString(),
    sources,
    participants,
    totals: { participants: participants.length, engagements, records },
    truncated:
      sources.some((s) => s.truncated) ||
      unreadByKind.size > 0 ||
      others.length > MAX_OTHER_SOURCES,
    unread: [...unreadByKind].map(([kind, count]) => ({ kind, count })),
  };
}

/**
 * Collapse a harvest to the DIDs alone, for feeding the scorer.
 *
 * `excludeSelf` drops the post's own author, who otherwise shows up on every
 * harvest of their own thread as a pile of self-replies.
 */
export function participantDids(harvest, { excludeSelf = null } = {}) {
  return harvest.participants
    .map((p) => p.did)
    .filter((did) => did !== excludeSelf);
}
