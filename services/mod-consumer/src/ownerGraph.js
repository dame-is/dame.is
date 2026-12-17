// dame's own follows and curation lists, kept current between snapshots.
//
// The snapshot (api/mod-precompute.js) is what PROTECTED is built from, so
// without this someone dame added to a curation list on Monday could be blocked
// until the next snapshot. The write-time veto asks the AppView about follows,
// but nothing asks about list membership. So the consumer reads dame's own repo
// on Jetstream for new follows and list items, and protects their subjects at
// once.
//
// ONLY ADDS. A Jetstream delete carries no record, so an unfollow or a removal
// from a list says nothing about who it was. Protection stays until the next
// snapshot rebuilds the set, which is the safe direction to be wrong in.
//
// Rows written here are marked `live`, apart from the snapshot's `derived`
// ones and any added by hand, and never replace either.

import { ME_DID } from '../../../src/config.js';
import { GRAPH_LIST_NSID } from '../../../src/lib/graphLists.js';
import { fetchWithTimeout, resolvePds } from '../../../src/lib/atproto.js';
import { isDid } from '../../../src/lib/moderation/target.js';
import { select, upsert } from '../../../api/_lib/modDb.js';

const FOLLOW = 'app.bsky.graph.follow';
const LISTITEM = 'app.bsky.graph.listitem';
const LIST = 'app.bsky.graph.list';
const CURATELIST = 'app.bsky.graph.defs#curatelist';

/**
 * What to ask Jetstream for. The last two only say that which lists protect
 * may have changed, so the next list item reads them again first.
 */
export const OWNER_GRAPH_COLLECTIONS = [
  FOLLOW,
  LISTITEM,
  LIST,
  GRAPH_LIST_NSID,
];

/** How long a reading of which lists protect is used before it is read again. */
const RULE_TTL_MS = 60 * 60_000;
/** How long after a failed reading before trying again. */
const RULE_RETRY_MS = 60_000;

/**
 * The curation lists whose members are protected, by URI, with their names.
 *
 * The same rule as readCurationMembers in src/lib/moderation/precompute.js,
 * which builds the snapshot's protected set: every curation list, except those
 * the graph-lists cron rebuilds from engagement (an is.dame.graph.list
 * definition points at them) unless their definition says `protects: true`.
 * Nobody chose those lists' members, and one of "who engaged with me most"
 * fills with whoever replied most, pile-ons included.
 */
export function protectingLists(lists = [], definitions = []) {
  const generated = new Set(
    definitions
      .filter((r) => r.value?.listUri && r.value?.protects !== true)
      .map((r) => r.value.listUri),
  );
  return new Map(
    lists
      .filter((r) => r.value?.purpose === CURATELIST)
      .filter((r) => !generated.has(r.uri))
      .map((r) => [r.uri, r.value?.name || 'untitled']),
  );
}

/**
 * Read dame's lists and list definitions from dame's PDS and apply the rule.
 * Throws when either cannot be read in full: a partial reading would say a
 * generated list protects, or a curation list does not.
 */
export async function readProtectingLists({
  did = ME_DID,
  fetchImpl = (url) => fetchWithTimeout(url, undefined, 15_000),
} = {}) {
  const pds = await resolvePds(did);
  const pages = async (collection) => {
    const out = [];
    let cursor;
    for (let i = 0; i < 50; i += 1) {
      const url =
        `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}` +
        `&collection=${encodeURIComponent(collection)}&limit=100` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
      const res = await fetchImpl(url);
      if (!res.ok) throw new Error(`listRecords ${collection}: ${res.status}`);
      const body = await res.json();
      out.push(...(body.records || []));
      cursor = body.cursor;
      if (!cursor || !body.records?.length) return out;
    }
    throw new Error(`listRecords ${collection}: more than 50 pages`);
  };
  const [lists, definitions] = await Promise.all([
    pages(LIST),
    pages(GRAPH_LIST_NSID),
  ]);
  return protectingLists(lists, definitions);
}

/**
 * The Jetstream handler. `onProtect` is told when a row is added, so a held
 * copy of the scoring reference can be dropped.
 *
 * A list item is protected only when the list is known to protect. When which
 * lists protect cannot be read, it is left for the snapshot, as before this
 * existed: most list items in dame's repo are the graph-lists cron filling
 * lists that must not protect, so guessing "yes" would protect a pile-on.
 */
export function ownerGraphHandler({
  ownerDid = ME_DID,
  readLists = () => readProtectingLists({ did: ownerDid }),
  onProtect = () => {},
  log = () => {},
  now = () => Date.now(),
} = {}) {
  /** Bumped whenever a list or a definition changes. */
  let version = 0;
  let rule = null;
  let reading = null;
  let failedAt = -Infinity;

  async function currentRule() {
    const fresh =
      rule && rule.version === version && now() - rule.readAt < RULE_TTL_MS;
    if (fresh || now() - failedAt < RULE_RETRY_MS) return rule;
    if (!reading) {
      const asOf = version;
      reading = (async () => {
        try {
          rule = { lists: await readLists(), readAt: now(), version: asOf };
        } catch (err) {
          failedAt = now();
          log("Could not read which of dame's lists protect", {
            err: String(err?.message || err),
          });
        } finally {
          reading = null;
        }
      })();
    }
    await reading;
    return rule;
  }

  return async function onEvent(event) {
    if (event?.kind !== 'commit' || event.did !== ownerDid) return;
    const c = event.commit;
    if (c?.collection === LIST || c?.collection === GRAPH_LIST_NSID) {
      version += 1;
      return;
    }
    if (c?.operation !== 'create') return;
    const subject = c.record?.subject;
    if (!isDid(subject) || subject === ownerDid) return;

    let reason;
    if (c.collection === FOLLOW) {
      reason = 'you follow them';
    } else if (c.collection === LISTITEM) {
      const list = String(c.record?.list || '');
      if (!list.startsWith(`at://${ownerDid}/`)) return;
      const known = await currentRule();
      if (!known) {
        log('Left a new list member for the snapshot', { did: subject, list });
        return;
      }
      if (!known.lists.has(list)) return;
      // The snapshot's wording, so the reason reads the same either way.
      reason = `list:${known.lists.get(list)}`;
    } else {
      return;
    }

    // A row already there, by hand or from the snapshot, keeps its source and
    // its reason. Marked live, the snapshot would treat it as its own to clear.
    const existing = await select('protected', {
      select: 'did',
      eq: { did: subject },
      limit: 1,
    });
    if (existing?.length) return;
    await upsert('protected', [{ did: subject, reason, source: 'live' }]);
    onProtect(subject);
    log('Protected an account dame just added', { did: subject, reason });
  };
}
