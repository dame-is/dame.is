// Build the reference data every scoring decision reads.
//
// One number does the work: for any account, how many of the people dame
// follows also follow them. Computing it per-candidate at decision time would
// mean an API call per account and a different answer every time the graph
// moved. Computing it ONCE per snapshot turns it into a dictionary lookup, and
// — the part that matters more — freezes it, so a decision made on Tuesday can
// be replayed against the graph as it stood on Tuesday.
//
// The work is ~234 follow lists, roughly 2,000 API calls, which does not fit in
// one serverless invocation. So it follows the arena-mirror pattern already in
// this repo: spend a time budget, stop cleanly, resume on the next firing. Edges
// are staged raw and aggregated in a single SQL statement at the end, so an
// interrupted run leaves a partial edge set (harmless) rather than a half-counted
// vouch table that looks finished and is wrong.

import { APPVIEW, ME_DID } from '../../config.js';
import { fetchWithTimeout } from '../atproto.js';
import { GRAPH_LIST_NSID } from '../graphLists.js';

/** `getFollows` pages at 100. */
const PAGE = 100;

/**
 * Follow-list pages to read per circle member.
 *
 * At 100 per page this reads the first 1,500 accounts someone follows. A member
 * who follows more than that contributes a truncated set, which understates the
 * vouch count for accounts deep in their list. That is the right way to be
 * wrong: understating a vouch sends someone to review, overstating one waves
 * them through, and only one of those mistakes is recoverable.
 */
const MAX_PAGES = 15;

/**
 * `listRecords` pages to read from dame's own repo before giving up.
 *
 * These reads decide who is PROTECTED, and the snapshot replaces the protected
 * set with what they return. So a read that cannot finish throws instead of
 * returning part of the answer, and the old set stays in place.
 */
const MAX_RECORD_PAGES = 1000;

/** How many follow lists to fetch at once. */
const CONCURRENCY = 8;

/**
 * Fetch JSON, distinguishing a failure that will never succeed from one that
 * might.
 *
 * The distinction is load-bearing. An account you follow that has been
 * deactivated or taken down answers 400 from getFollows and always will;
 * retrying it forever is how a snapshot livelocks with everything else done.
 * Every other failure (a 429, any 5xx, a 401 or 403 from something in between,
 * a 404 or a 408) is worth coming back for. Treating those as permanent wrote
 * a member off as "inactive or removed" for one bad answer from the AppView.
 *
 * @returns {{ body: object|null, permanent: boolean }}
 */
async function getJson(url, fetchImpl, signal, tries = 3) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal,
      });
      if (res.ok) return { body: await res.json(), permanent: false };
      if (res.status === 400) return { body: null, permanent: true };
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }
    // No wait after the last try: nothing follows it but giving up.
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
  }
  return { body: null, permanent: false };
}

/**
 * Every account `did` follows, up to MAX_PAGES.
 *
 * Reads the AppView rather than the PDS: `getFollows` needs no auth, needs no
 * PLC lookup to find the host, and is cached. The AppView's viewer-filtering
 * problem that rules it out for harvesting does not apply here, because these
 * calls are unauthenticated and so have no viewer to filter for.
 *
 * `failed` is set when a page could not be read, the first or a later one.
 * `complete: false` without it means the page cap or the deadline cut it.
 */
export async function followsOf(
  did,
  {
    fetchImpl = fetchWithTimeout,
    signal,
    appview = APPVIEW,
    deadline = Infinity,
  } = {},
) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Checked per PAGE, not per member. A member following 1,500 accounts is
    // fifteen sequential requests with retries behind each one, so a budget
    // enforced only between members can overrun by tens of seconds — which is
    // how a 45s budget produced a 60s function timeout.
    if (Date.now() >= deadline)
      return { dids: out, complete: false, aborted: true, permanent: false };
    const url =
      `${appview}/xrpc/app.bsky.graph.getFollows?actor=${encodeURIComponent(did)}&limit=${PAGE}` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const { body, permanent } = await getJson(url, fetchImpl, signal);
    if (!body) {
      return {
        dids: out,
        complete: false,
        aborted: false,
        permanent,
        failed: true,
      };
    }
    for (const f of body.follows || []) if (f?.did) out.push(f.did);
    cursor = body.cursor;
    if (!cursor)
      return { dids: out, complete: true, aborted: false, permanent: false };
  }
  return { dids: out, complete: false, aborted: false, permanent: false };
}

/**
 * Every record in one collection of a repo, or a throw.
 *
 * Never part of them. A failed page used to end the read early and hand back
 * what had arrived, and the snapshot then deleted the protected rows of
 * everyone on the pages it never got, so people dame follows lost the veto
 * until the next rebuild.
 */
async function listAllRecords({ pds, did, collection, fetchImpl, signal }) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_RECORD_PAGES; page += 1) {
    const url =
      `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}` +
      `&collection=${collection}&limit=100` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const { body } = await getJson(url, fetchImpl, signal);
    if (!body) throw new Error(`could not read ${collection} from ${pds}`);
    out.push(...(body.records || []));
    cursor = body.cursor;
    if (!cursor) return out;
  }
  throw new Error(
    `more than ${MAX_RECORD_PAGES * 100} ${collection} records; refusing a partial read`,
  );
}

/**
 * Read the accounts dame follows, straight from the PDS.
 *
 * The PDS rather than the AppView here because this is the authoritative list
 * and it is small: a follow record that exists but has not been indexed yet
 * should still count, since dame made it.
 */
export async function readCircle({
  pds,
  did = ME_DID,
  fetchImpl = fetchWithTimeout,
  signal,
} = {}) {
  const records = await listAllRecords({
    pds,
    did,
    collection: 'app.bsky.graph.follow',
    fetchImpl,
    signal,
  });
  return [...new Set(records.map((r) => r?.value?.subject).filter(Boolean))];
}

/**
 * Index the follow lists of circle members that have not been done yet.
 *
 * Pure orchestration: the caller supplies `pending` (members still to do) and
 * two sinks, so this runs identically against Supabase in a cron and against a
 * Map in a test. Stops when the time budget is spent and reports what is left.
 *
 * `partial` lists members whose follow list was cut short by the page cap.
 * Their edges are kept and they are marked done. A member with a page that
 * kept failing is reported in `unreadable` instead, with nothing written.
 *
 * @param {object} opts
 * @param {string[]} opts.pending           circle members with no follow list yet
 * @param {(edges: Array<{member: string, target: string}>) => Promise<void>} opts.writeEdges
 * @param {(member: string) => Promise<void>} opts.markDone
 * @param {number} [opts.budgetMs]          wall-clock budget for this run
 * @returns {Promise<{indexed: number, remaining: number, edges: number, partial: string[], unreadable: Array<{member: string, permanent: boolean}>}>}
 */
export async function indexCircleFollows({
  pending,
  writeEdges,
  markDone,
  budgetMs = 45_000,
  fetchImpl = fetchWithTimeout,
  signal,
  onProgress,
}) {
  const started = Date.now();
  const queue = [...pending];
  const partial = [];
  const unreadable = [];
  let indexed = 0;
  let edges = 0;
  let stopped = false;

  const deadline = started + budgetMs;

  async function worker() {
    while (!stopped) {
      if (Date.now() >= deadline) {
        stopped = true;
        return;
      }
      const member = queue.shift();
      if (!member) return;
      const { dids, complete, aborted, permanent, failed } = await followsOf(
        member,
        { fetchImpl, signal, deadline },
      );
      if (aborted) {
        // Ran out of budget mid-member. Write nothing and mark nothing: a
        // partial follow list recorded as complete would understate this
        // member's vouches for the life of the snapshot, and understating a
        // vouch is the mistake that sends someone to review who did not need
        // it. Leaving the row pending costs one retry.
        stopped = true;
        return;
      }
      if (failed) {
        // A page could not be read, the first or a later one. Write and mark
        // nothing, for the same reason as the clock: a follow list cut short
        // by a failed page would understate this member's vouches for the
        // life of the snapshot. A permanent failure is reported so the caller
        // can stop asking: an account that is deactivated or taken down
        // answers 400 forever, and leaving it pending blocks the snapshot for
        // good. A transient one is simply left for the next firing.
        unreadable.push({ member, permanent });
        continue;
      }
      if (!complete) partial.push(member);
      const rows = [...new Set(dids)].map((target) => ({ member, target }));
      await writeEdges(rows);
      await markDone(member);
      indexed += 1;
      edges += rows.length;
      onProgress?.({ indexed, remaining: queue.length, member });
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length || 1) }, worker),
  );

  return { indexed, remaining: queue.length, edges, partial, unreadable };
}

/**
 * Everyone on a curation list dame maintains.
 *
 * These are the protected set alongside the follows, and they belong there for
 * a reason worth stating: putting someone on "Noticing" or "Contemporary Art"
 * is a deliberate act of curation. An account dame went out of their way to
 * collect should never be swept up by a tool reacting to one post, and the fact
 * that dame follows only 234 accounts while curating hundreds more means the
 * follow graph alone would miss most of them.
 *
 * Moderation lists are deliberately excluded — a modlist is the opposite claim.
 */
export async function readCurationMembers({
  pds,
  did = ME_DID,
  fetchImpl = fetchWithTimeout,
  signal,
} = {}) {
  const pages = (collection) =>
    listAllRecords({ pds, did, collection, fetchImpl, signal });

  const lists = await pages('app.bsky.graph.list');
  // Lists the graph-lists cron rebuilds from engagement and proximity are
  // curation lists in form only. Nobody chose their members; a list of "who
  // engaged with me most" fills with whoever replied most, pile-ons included.
  // They protect only when their definition says `protects: true`.
  const generated = new Set(
    (await pages(GRAPH_LIST_NSID))
      .filter((r) => r.value?.listUri && r.value?.protects !== true)
      .map((r) => r.value.listUri),
  );
  const curation = new Set(
    lists
      .filter((r) => r.value?.purpose === 'app.bsky.graph.defs#curatelist')
      .map((r) => r.uri)
      .filter((uri) => !generated.has(uri)),
  );
  const nameByUri = new Map(
    lists.map((r) => [r.uri, r.value?.name || 'untitled']),
  );

  const items = await pages('app.bsky.graph.listitem');
  const out = new Map();
  for (const r of items) {
    const listUri = r.value?.list;
    const subject = r.value?.subject;
    if (!subject || !curation.has(listUri)) continue;
    // First list wins the reason, so the label stays stable rather than
    // flipping with listRecords ordering between runs.
    if (!out.has(subject)) {
      out.set(subject, `list:${nameByUri.get(listUri)}`);
    }
  }
  return out;
}

/**
 * Turn a finalised snapshot into the lookup structures the scorer takes.
 *
 * @param {Array<{did: string, vouches: number}>} vouchRows
 * @param {string[]} circleDids
 * @param {Array<{did: string, reason: string}>} protectedRows
 */
export function referenceFrom({
  vouchRows = [],
  circleDids = [],
  protectedRows = [],
  listedDids = [],
  // Set-likes the caller keeps current (graphFacts.js), used as they are
  // rather than copied, so the bot's own writes show up without a reload.
  listed = null,
  blockers = null,
} = {}) {
  return {
    vouches: new Map(vouchRows.map((r) => [r.did, r.vouches])),
    circle: new Set(circleDids),
    protectedSet: new Map(protectedRows.map((r) => [r.did, r.reason])),
    // Everyone any circle member follows is, by definition, one hop out. The
    // vouch table already enumerates exactly that set, so distance 2 comes free
    // rather than needing its own crawl.
    neighbourhood: new Set(vouchRows.map((r) => r.did)),
    alreadyListed: listed ?? new Set(listedDids),
    // Accounts that already block dame. Read from Constellation; a block is a
    // public record in the blocker's own repo.
    blockers: blockers ?? new Set(),
  };
}

/**
 * What a precompute run should do next.
 *
 * Extracted and made pure because the inline version of this decision produced
 * three separate bugs: a budget that let workers overrun the function timeout,
 * a progress count that reported the in-memory queue instead of the database,
 * and an `idle` branch that fired on a snapshot which had been collected but
 * never aggregated — answering "ready · 0 scored", which is a finished-looking
 * reply for a snapshot nothing can be scored against.
 *
 * The rule that ties it together: COLLECTED IS NOT FINALISED. A snapshot with
 * every member read and no vouch rows is halfway, and halfway must never look
 * done.
 *
 * @param {object} state
 * @param {number} state.pending   circle members with no follow list yet
 * @param {number} state.vouches   vouch rows for this snapshot (0 = not aggregated)
 * @param {number} [state.edges]   staged edges for this snapshot, when counted
 * @param {number} state.ageDays   age of the snapshot
 * @param {number} [state.maxAgeDays]
 * @param {boolean} [state.exists] is there a snapshot at all
 * @param {boolean} [state.restart] forced rebuild
 * @returns {'start'|'collect'|'finalise'|'idle'}
 */
export function nextAction({
  pending,
  vouches,
  edges,
  ageDays,
  maxAgeDays = 7,
  exists = true,
  restart = false,
}) {
  if (restart || !exists) return 'start';
  if (pending > 0) return 'collect';
  if (vouches > 0) return ageDays >= maxAgeDays ? 'start' : 'idle';
  // A snapshot that came to nothing (every member written off, no edges to
  // aggregate) finalises to nothing every time and is never scored against,
  // since reference.js reads the newest snapshot that has vouches. Left to
  // finalise, it would hold off the next rebuild for good while scoring went
  // on reading an older one. So after a day it is rebuilt instead.
  if (edges === 0 && ageDays >= Math.min(1, maxAgeDays)) return 'start';
  return 'finalise';
}
