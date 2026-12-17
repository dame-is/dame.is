// What the network already says about an account before the bot says anything
// about it: is it on the moderation list, and does it already block dame.
//
// BOTH WERE MISSING. The scorer has always had an `alreadyListed` field, but
// loadReference never passed it the list, so every lookup and every scan said
// "not on the list" about everyone, and the agent repeated it ("was not on the
// list before"). Nothing looked at blocks at all, though a block is a public
// record and 4,229 accounts blocked @dame.is on 2026-10-01.
//
// THE LIST COMES FROM THE OWNER'S REPO, walked once and held: ~10,000 listitems
// is 102 pages and about 2.7 seconds. It is for reading many accounts at once (a
// scan, a lookup). A WRITE does not trust it, because the hub can remove someone
// behind its back: a write asks Constellation about the one account, in one
// request, and adds what this process wrote in the last few minutes, which
// Constellation may not have indexed yet.
//
// BLOCKS COME FROM CONSTELLATION. A block lives in the blocker's repo with the
// blocked DID as its subject, so "who blocks dame" is a backlink query: repeated
// `did=` filters answer it for fifty accounts in one request, and paging at
// 1,000 answers it for everyone.
//
// UNKNOWN IS NOT "NO". Every reader returns null when it could not find out, and
// the callers say so rather than reporting a clean record.

import { ME_DID } from '../../src/config.js';
import { fetchWithTimeout, resolvePds } from '../../src/lib/atproto.js';
import { getBacklinks, getManyToMany } from '../../src/lib/constellation.js';

const BLOCK_SOURCE = 'app.bsky.graph.block:subject';
const LISTITEM_SOURCE = 'app.bsky.graph.listitem:subject';

/** How long a walked copy of the list, and the blockers, are trusted for reads. */
export const FACTS_TTL_MS = 30 * 60_000;
/**
 * A failed load is retried sooner than a good one is refreshed. One that only
 * ran into a page cap is kept for the full FACTS_TTL_MS: walking it again
 * gives the same answer, at hundreds of requests a time. The list and the
 * blockers each keep their own clock, so one failing does not send the other
 * to be read again.
 */
const RETRY_MS = 2 * 60_000;
/** How long this process remembers its own writes over Constellation's lag. */
const OWN_WRITES_MS = 10 * 60_000;
/** Accounts per filtered backlink request. */
const CHECK_BATCH = 50;
/** listRecords pages one walk of the list reads: 40,000 listitems. */
const LIST_MAX_PAGES = 400;

const ownerOf = (uri) =>
  /^at:\/\/(did:[^/]+)\//.exec(String(uri ?? ''))?.[1] ?? null;

/**
 * The listitem rkeys for `did` on `list`, from Constellation.
 *
 * Filtered by `otherSubject`: a popular account is on hundreds of lists, and the
 * first page of an unfiltered answer once marked five CONNECTED accounts "off
 * the list". Only records in the list owner's repo count. null means could not
 * tell, never "not listed".
 */
export async function listitemRkeys(list, did, { maxPages = 5 } = {}) {
  const owner = ownerOf(list);
  const rkeys = [];
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await getManyToMany(did, LISTITEM_SOURCE, 'list', {
      limit: 100,
      otherSubject: list,
      cursor,
    });
    if (!res) return null;
    for (const i of res.items || []) {
      if (
        i?.linkRecord?.did === owner &&
        i?.linkRecord?.collection === 'app.bsky.graph.listitem' &&
        i?.otherSubject === list
      ) {
        rkeys.push(i.linkRecord.rkey);
      }
    }
    cursor = res.cursor;
    if (!cursor) return rkeys;
  }
  // Still more pages: whatever is true, it is not "none".
  return rkeys.length ? rkeys : null;
}

/**
 * Walk the listitems of `list` in the repo that owns it, up to `maxPages`.
 * `complete` is false when the walk stopped at the cap with more to read.
 * Throws when a page cannot be read; null when the URI names no owner.
 */
async function walkListed(list, { fetchImpl, maxPages }) {
  const owner = ownerOf(list);
  if (!owner) return null;
  const pds = await resolvePds(owner);
  const listed = new Map();
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const q = new URLSearchParams({
      repo: owner,
      collection: 'app.bsky.graph.listitem',
      limit: '100',
    });
    if (cursor) q.set('cursor', cursor);
    const res = await fetchImpl(
      `${pds}/xrpc/com.atproto.repo.listRecords?${q}`,
    );
    if (!res.ok) throw new Error(`listRecords failed: ${res.status}`);
    const body = await res.json();
    for (const rec of body.records || []) {
      if (rec.value?.list !== list || !rec.value?.subject) continue;
      const rkey = String(rec.uri).split('/').pop();
      listed.set(rec.value.subject, [
        ...(listed.get(rec.value.subject) || []),
        rkey,
      ]);
    }
    cursor = body.cursor;
    if (!cursor || !(body.records || []).length) {
      return { listed, complete: true };
    }
  }
  return { listed, complete: false };
}

/**
 * Everyone on `list`, with each one's listitem rkeys, from the owner's repo.
 *
 * A public read against the owner's PDS, so it needs no session. Duplicates are
 * kept: an account added by two plans has two listitems, and taking them off
 * the list means deleting both. null when the walk stops at `maxPages` with
 * more to read: a partial list would call everyone past the cut "not listed",
 * and a removal would answer "was not on the list".
 */
export async function readListed(
  list,
  { fetchImpl = fetchWithTimeout, maxPages = LIST_MAX_PAGES } = {},
) {
  const walk = await walkListed(list, { fetchImpl, maxPages });
  return walk?.complete ? walk.listed : null;
}

/**
 * Everyone who blocks `target`. null when there are more than `maxPages`
 * pages of them, since a partial set would call everyone past the cut "does
 * not block"; a throw when Constellation does not answer.
 */
export async function readBlockers(target = ME_DID, { maxPages = 50 } = {}) {
  const out = new Set();
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await getBacklinks(target, BLOCK_SOURCE, {
      limit: 1000,
      cursor,
    });
    if (!res) throw new Error('Constellation did not answer about blocks');
    for (const r of res.records || []) if (r?.did) out.add(r.did);
    cursor = res.cursor;
    if (!cursor) return out;
  }
  return null;
}

/**
 * Which of these accounts block `target`, asked now rather than read from the
 * held copy. One request per fifty. null means could not tell.
 */
export async function whoBlocks(dids, target = ME_DID) {
  const unique = [...new Set((dids || []).filter(Boolean))];
  const out = new Set();
  for (let i = 0; i < unique.length; i += CHECK_BATCH) {
    const batch = unique.slice(i, i + CHECK_BATCH);
    const res = await getBacklinks(target, BLOCK_SOURCE, {
      limit: 100,
      dids: batch,
    });
    if (!res) return null;
    for (const r of res.records || []) if (r?.did) out.add(r.did);
  }
  return out;
}

// --- the held copy -----------------------------------------------------------
//
// One copy per list, and one of the blockers, which are dame's whatever the
// list. This process's own writes are kept per list and account too, so the
// rkey of a listitem on one list is never offered for a delete on another.

/** list -> { listed, complete, listFailed, listAt } */
const heldLists = new Map();
/** { blockers, blockersFailed, blockersAt } */
let heldBlockers = null;
/** list -> the load in flight for it, shared by concurrent callers. */
const loading = new Map();
/**
 * `${list} ${did}` -> { at, rkey } for adds this process made; the same key ->
 * at for removals. Each is kept in the order written, oldest first, so the
 * ones too old to be read are dropped from the front on every write: the
 * droplet runs for weeks, and a bulk approval notes hundreds at a time.
 */
const ownAdds = new Map();
const ownRemovals = new Map();

/** The key own writes are kept under. A space is in neither a URI nor a DID. */
const ownKey = (list, did) => `${list} ${did}`;

const writtenAt = (entry) => entry?.at ?? entry;

function recent(map, key, now) {
  const at = writtenAt(map.get(key));
  return typeof at === 'number' && now - at < OWN_WRITES_MS;
}

function dropOld(map, now) {
  for (const [key, entry] of map) {
    if (now - writtenAt(entry) < OWN_WRITES_MS) return;
    map.delete(key);
  }
}

/** Is a half of the held copy, loaded at `at`, due to be read again? */
const due = (at, failed, now) =>
  at == null || now - at >= (failed ? RETRY_MS : FACTS_TTL_MS);

/** `{ value }`, or `{ failed: true }` when the read threw. */
const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    () => ({ failed: true }),
  );

/** One list's held copy with the blockers beside it, as callers read it. */
const view = (list) => ({ list, ...heldLists.get(list), ...heldBlockers });

/**
 * The held list and blockers, each reloaded when it is stale.
 *
 * A list longer than the walk reads is held as far as it got, with
 * `complete: false`: an account it saw is listed, and one it did not reach is
 * unknown rather than unlisted. `listed` is a Map of did -> rkeys either way.
 *
 * `wait: false` hands back whatever is held, stale or not, and refreshes in the
 * background: a DM turn should not pay 2.7 seconds because half an hour passed.
 * The first load is always waited for.
 */
export async function graphFacts({ list, wait = true, now = Date.now } = {}) {
  const t = now();
  const mine = heldLists.get(list);
  const listDue = !mine || due(mine.listAt, mine.listFailed, t);
  const blockersDue =
    !heldBlockers ||
    due(heldBlockers.blockersAt, heldBlockers.blockersFailed, t);
  if (!listDue && !blockersDue) return view(list);
  if (!loading.has(list)) {
    loading.set(
      list,
      (async () => {
        const [walk, blockers] = await Promise.all([
          listDue
            ? settle(
                walkListed(list, {
                  fetchImpl: fetchWithTimeout,
                  maxPages: LIST_MAX_PAGES,
                }),
              )
            : null,
          blockersDue ? settle(readBlockers(ME_DID)) : null,
        ]);
        const at = now();
        if (walk) {
          heldLists.set(list, {
            listed: walk.value?.listed ?? null,
            complete: Boolean(walk.value?.complete),
            listFailed: Boolean(walk.failed),
            listAt: at,
          });
        }
        if (blockers) {
          heldBlockers = {
            blockers: blockers.value ?? null,
            blockersFailed: Boolean(blockers.failed),
            blockersAt: at,
          };
        }
        return view(list);
      })().finally(() => {
        loading.delete(list);
      }),
    );
  }
  if (!wait && mine) return view(list);
  return loading.get(list);
}

/**
 * Is `did` on the list, as far as the held copy and this process's own writes
 * know? true, false, or null for could not tell. For reading, not for writing.
 */
export function isListed(list, did, { now = Date.now() } = {}) {
  const key = ownKey(list, did);
  if (recent(ownAdds, key, now)) return true;
  if (recent(ownRemovals, key, now)) return false;
  const held = heldLists.get(list);
  if (!held?.listed) return null;
  if (held.listed.has(did)) return true;
  return held.complete ? false : null;
}

/** Does `did` block dame, as far as the held copy knows? null if unknown. */
export function blocksMe(did) {
  if (!heldBlockers?.blockers) return null;
  return heldBlockers.blockers.has(did);
}

/** Set-like views for the scorer, which only ever calls `.has`. */
export function listedView(list) {
  return { has: (did) => isListed(list, did) === true };
}
export function blockersView() {
  return { has: (did) => blocksMe(did) === true };
}

/** Record a write this process made, so reads and the next write see it. */
export function noteListed(list, did, rkey = null) {
  const now = Date.now();
  const key = ownKey(list, did);
  ownRemovals.delete(key);
  // Deleted first, so a write again goes to the back of the line.
  ownAdds.delete(key);
  ownAdds.set(key, { at: now, rkey });
  dropOld(ownAdds, now);
  dropOld(ownRemovals, now);
  const held = heldLists.get(list);
  if (held?.listed) {
    held.listed.set(
      did,
      [...(held.listed.get(did) || []), rkey].filter(Boolean),
    );
  }
}
export function noteUnlisted(list, did) {
  const now = Date.now();
  const key = ownKey(list, did);
  ownAdds.delete(key);
  ownRemovals.delete(key);
  ownRemovals.set(key, now);
  dropOld(ownAdds, now);
  dropOld(ownRemovals, now);
  heldLists.get(list)?.listed?.delete(did);
}

/**
 * The listitem rkeys to act on for one write: Constellation's answer, plus an
 * add this process made too recently to be indexed, minus a removal likewise.
 * Falls back to walking the repo when Constellation cannot say. null means
 * nobody could tell.
 *
 * `walk: false` skips that fallback, for a caller asking about many accounts at
 * once: fifty lookups each walking the repo is fifty walks where it wanted one.
 */
export async function rkeysForWrite(
  list,
  did,
  { now = Date.now(), walk = true } = {},
) {
  let rkeys = await listitemRkeys(list, did).catch(() => null);
  if (rkeys === null && walk) {
    const listed = await readListed(list).catch(() => null);
    rkeys = listed ? listed.get(did) || [] : null;
  }
  if (rkeys === null) return null;
  // Anything Constellation still shows after a recent removal was deleted
  // after it was indexed.
  if (recent(ownRemovals, ownKey(list, did), now)) rkeys = [];
  const own = ownAdds.get(ownKey(list, did));
  if (
    own &&
    now - own.at < OWN_WRITES_MS &&
    own.rkey &&
    !rkeys.includes(own.rkey)
  ) {
    rkeys = [...rkeys, own.rkey];
  }
  return rkeys;
}

/** For tests. */
export function resetGraphFacts() {
  heldLists.clear();
  heldBlockers = null;
  loading.clear();
  ownAdds.clear();
  ownRemovals.clear();
}

/** For tests: how many of this process's own writes are held. */
export function ownWritesHeld() {
  return ownAdds.size + ownRemovals.size;
}
