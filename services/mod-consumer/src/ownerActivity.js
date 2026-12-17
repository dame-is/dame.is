// What people have been doing AT dame lately, from the Spacedust stream
// (spacedust.js): replies and quotes, per post, in a rolling window held in
// memory.
//
// It answers "how many quotes and replies has this post drawn in the last
// hour" in a lookup rather than a harvest. Two things read it: the alert that
// offers a watch when one of dame's posts takes off, and watches, which skip
// their Constellation read when nothing new arrived (api/_lib/watch.js).
//
// It is a signal, not a record. The stream has no replay, so a restart or a
// dropped connection forgets what came before; coversMs() and coveredSince()
// say how far back the window actually reaches, and both readers fall back to
// a poll before then.
//
// Nothing here judges anyone, and nothing here is written anywhere.
//
// This file is also where the link sources live, rather than in spacedust.js,
// so the tests of api/_lib/watch.js can build a tracker without loading the
// droplet's configuration.

import { isDid } from '../../../src/lib/moderation/target.js';

/** Link sources, by what they mean when the subject is dame's. */
export const LINK_SOURCES = {
  // Someone answering the post itself.
  reply: 'app.bsky.feed.post:reply.parent.uri',
  // Anyone anywhere in a thread the post started.
  threadReply: 'app.bsky.feed.post:reply.root.uri',
  quote: 'app.bsky.feed.post:embed.record.uri',
  // A quote with media beside it.
  quoteWithMedia: 'app.bsky.feed.post:embed.record.record.uri',
};

/**
 * What the droplet subscribes to: the links that carry words and point at a
 * post. Not mentions: nothing here reads them, and in a pile-on they would
 * take room from the replies and quotes that are read.
 */
export const WORD_SOURCES = Object.values(LINK_SOURCES);

/** The kind a source means, or null for one this code did not ask for. */
export function kindOf(source) {
  switch (source) {
    case LINK_SOURCES.reply:
      return 'reply';
    case LINK_SOURCES.threadReply:
      return 'threadReply';
    case LINK_SOURCES.quote:
    case LINK_SOURCES.quoteWithMedia:
      return 'quote';
    default:
      return null;
  }
}

/** How long an interaction is kept. */
export const KEEP_MS = 6 * 3_600_000;
/**
 * The most interactions held, so a vast pile-on cannot grow the heap without
 * end. At a few hundred bytes each this is tens of megabytes at the very most,
 * against the droplet's ~420 MB limit.
 */
export const MAX_EVENTS = 50_000;

/**
 * How long the stream may be down and still count as unbroken. The socket is
 * recycled every quarter hour for liveness (socket.js) and comes back within
 * a second or two; Spacedust also holds each link 21 seconds before sending
 * it, so a short reconnect loses almost nothing. A longer outage starts the
 * window again.
 */
export const GAP_TOLERANCE_MS = 30_000;

/** When one record links several ways, the kind it counts as. */
const PRIORITY = ['quote', 'reply', 'threadReply'];

const repoOf = (uri) =>
  /^at:\/\/(did:[^/]+)\//.exec(String(uri ?? ''))?.[1] ?? null;
const collectionOf = (uri) => String(uri ?? '').split('/')[3] ?? null;

/**
 * One Spacedust frame as an interaction, or null for anything else.
 *
 * `actor` is whoever wrote the linking record, read from its URI. `post` is
 * the subject: one of dame's posts, or a watched post of someone else's.
 */
export function parseLink(msg) {
  if (msg?.kind !== 'link') return null;
  const l = msg.link || {};
  const kind = kindOf(l.source);
  if (!kind) return null;
  const actor = repoOf(l.source_record);
  if (!isDid(actor)) return null;
  if (collectionOf(l.source_record) !== 'app.bsky.feed.post') return null;
  const subject = String(l.subject ?? '');
  if (!subject.startsWith('at://')) return null;
  return {
    kind,
    actor,
    record: l.source_record,
    post: subject,
    deleted: l.operation === 'delete',
  };
}

/**
 * @param {object} [opts]
 * @param {() => number} [opts.now]
 * @param {number} [opts.keepMs]
 * @param {number} [opts.max]
 * @param {boolean} [opts.coveredFromStart] count the window as whole from
 *   creation. The droplet's starts uncovered, and is covered from the first
 *   time the stream opens (`opened`).
 * @param {string|null} [opts.ownerDid] whose posts the stream always covers;
 *   anyone else's are covered from the connection that asked for them
 */
export function createActivity({
  now = () => Date.now(),
  keepMs = KEEP_MS,
  max = MAX_EVENTS,
  coveredFromStart = true,
  ownerDid = null,
} = {}) {
  /** record uri -> { kind, actor, record, posts:Set, at } in arrival order. */
  const byRecord = new Map();
  /** Since when the window is whole, or null for not at all. */
  let startedAt = coveredFromStart ? now() : null;
  /** When the stream stopped, while it is stopped. */
  let downAt = null;
  /** Records asked for by URI (a watched post), and since when each is covered. */
  const subjectSince = new Map();

  /**
   * What the connection asked for: anything in the owner's repo, or a record
   * asked for by URI. Should the service ever send more than its filter asked
   * for, the extra must not crowd the asked-for links out of the window.
   */
  const ownerPrefix = ownerDid ? `at://${ownerDid}/` : null;
  const asked = (uri) =>
    !ownerPrefix || uri.startsWith(ownerPrefix) || subjectSince.has(uri);

  /** Down past the tolerance: nothing before now can be vouched for. */
  const broken = () => downAt !== null && now() - downAt > GAP_TOLERANCE_MS;

  function prune() {
    const cutoff = now() - keepMs;
    for (const [key, e] of byRecord) {
      if (e.at >= cutoff && byRecord.size <= max) break;
      byRecord.delete(key);
      // What was dropped for room is no longer covered.
      if (e.at >= cutoff && startedAt !== null) {
        startedAt = Math.max(startedAt, e.at);
      }
    }
  }

  return {
    /**
     * Take one frame. A record seen again (a direct reply links as parent and
     * as root) is one interaction, counted as its loudest kind and under
     * every post it touched. A delete takes it out.
     *
     * @returns {object|null} the interaction as now held, or null
     */
    record(msg) {
      const link = parseLink(msg);
      if (!link || !asked(link.post)) return null;
      if (link.deleted) {
        byRecord.delete(link.record);
        return null;
      }
      let e = byRecord.get(link.record);
      if (!e) {
        e = {
          kind: link.kind,
          actor: link.actor,
          record: link.record,
          posts: new Set(),
          at: now(),
        };
        byRecord.set(link.record, e);
      } else if (PRIORITY.indexOf(link.kind) < PRIORITY.indexOf(e.kind)) {
        e.kind = link.kind;
      }
      e.posts.add(link.post);
      prune();
      return e;
    },

    /**
     * Interactions since `sinceMs` ago, optionally only these kinds and only
     * those touching `post`.
     */
    events({ sinceMs = keepMs, kinds = null, post = null } = {}) {
      const cutoff = now() - sinceMs;
      const out = [];
      for (const e of byRecord.values()) {
        if (e.at < cutoff) continue;
        if (kinds && !kinds.includes(e.kind)) continue;
        if (post && !e.posts.has(post)) continue;
        out.push(e);
      }
      return out;
    },

    /**
     * Per post: who interacted and how, since `sinceMs` ago.
     *
     * @returns {Map<string, { actors: Set<string>, records: object[], kinds: Record<string, number> }>}
     */
    byPost({ sinceMs = keepMs, kinds = null } = {}) {
      const out = new Map();
      for (const e of this.events({ sinceMs, kinds })) {
        for (const post of e.posts) {
          let p = out.get(post);
          if (!p) {
            p = { actors: new Set(), records: [], kinds: {} };
            out.set(post, p);
          }
          p.actors.add(e.actor);
          p.records.push(e);
          p.kinds[e.kind] = (p.kinds[e.kind] || 0) + 1;
        }
      }
      return out;
    },

    /**
     * How far back the window is whole: since the stream connected after its
     * last real outage, or the oldest interaction dropped for room, whichever
     * is later. 0 while the stream has never opened or has been down past
     * the tolerance. A reader asking about more than this falls back to a
     * poll.
     */
    coversMs() {
      if (startedAt === null || broken()) return 0;
      return now() - startedAt;
    },

    /**
     * Since when interactions with this post have all been seen, or null.
     * dame's posts are covered as long as the stream is; a watched post of
     * someone else's from the first connection that asked for it.
     */
    coveredSince(uri) {
      if (startedAt === null || broken()) return null;
      if (ownerDid && repoOf(uri) === ownerDid) return startedAt;
      const since = subjectSince.get(uri);
      return since === undefined ? null : Math.max(since, startedAt);
    },

    /**
     * A connection opened, asking for these records by URI. After an outage
     * past the tolerance, or the first time, the window starts again.
     */
    opened(subjects = []) {
      const t = now();
      if (startedAt === null || broken()) {
        startedAt = t;
        subjectSince.clear();
      }
      downAt = null;
      const asked = new Set(subjects);
      for (const uri of subjectSince.keys()) {
        if (!asked.has(uri)) subjectSince.delete(uri);
      }
      for (const uri of asked) {
        if (!subjectSince.has(uri)) subjectSince.set(uri, t);
      }
    },

    /** The connection stopped. Coverage holds through a short reconnect. */
    closed() {
      if (downAt === null) downAt = now();
    },

    size: () => byRecord.size,
  };
}
