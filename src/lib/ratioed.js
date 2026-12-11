// Ratioed — the art project where a Bluesky post is sealed with a threadgate
// the moment somebody likes it.
//
// The numbers here are a DATED MEASUREMENT, not a live view, and that is the
// whole reason this data lives in records at all. Constellation indexes live
// state: six of the eleven breaking likes were deleted by the people who cast
// them, so recomputing on render would silently drop the evidence the
// reaction-time finding rests on, and the pre/post-seal split would drift every
// time somebody likes a piece that has been dead for a year. The seed below is
// the authoritative snapshot; `fetchLiveDeltas` only ever ADDS a "since
// measured" figure on top of it.

import SEED from '../data/ratioedPieces.json';
import PEOPLE from '../data/ratioedPeople.json';
import { getBacklinkSources, getBacklinks, backlinkRows, flattenSources } from './constellation.js';
import { ME_DID, COLLECTIONS, RATIOED_PATH } from '../config.js';
import { listRecords, resolvePds, rkeyFromAtUri } from './atproto.js';
import { witnessFromRecord, logAsMeasurement } from './ratioedLive.js';
import { identify, UNRESOLVED } from './ratioedIdentity.js';
import { brokenTakes, takesPresent } from './ratioedParticipant.js';
import { composeEventLog, livingKindsIndex } from './ratioedLog.js';
import { fetchSnapshot } from './snapshot.js';

/** Link sources that count as engagement, mapped to our bucket names. */
const SOURCE_BUCKETS = {
  'app.bsky.feed.like:subject.uri': 'likes',
  'app.bsky.feed.repost:subject.uri': 'reposts',
  'app.bsky.feed.post:embed.record.uri': 'quotes',
  'app.bsky.feed.post:embed.record.record.uri': 'quotes',
  'app.bsky.feed.post:reply.root.uri': 'threadPosts',
};

const EMPTY = { likes: 0, reposts: 0, quotes: 0, threadPosts: 0, participants: 0 };

/** The seed measurement, shaped exactly like the records it seeds. */
export const SEED_PIECES = SEED.map((entry) => ({
  rkey: entry.rkey,
  ...entry.record,
}));

/**
 * Everyone who touched a piece, by DID, most events first.
 *
 * Counted by DID rather than handle on purpose: two deactivated accounts both
 * resolve to the same placeholder handle, and collapsing them would undercount.
 *
 * Four of the eleven breakers are absent from this list entirely — their only
 * act was a like they later deleted, so they left no record to count.
 */
export const SEED_PEOPLE = PEOPLE;

/**
 * The roster, preferring the one the build regenerated.
 *
 * `scripts/prefetch.mjs` folds the people from newly measured pieces into the
 * bundled roster and writes the result as a snapshot, so a piece added since
 * this bundle was harvested still has its participants listed. Falls back to
 * the bundle, which is what the snapshot is built from anyway.
 */
let peopleRead = null;
export function loadPeople() {
  // Read once a session, and shared: the essay mounts a chart block per figure
  // and every one of them asked for this 113 kB file in its own right. The
  // snapshot is static per deploy, so there is nothing a second read could
  // learn. A miss is forgotten rather than kept, so a later mount tries again
  // instead of settling for the bundle.
  if (!peopleRead) {
    const read = fetchSnapshot('ratioedPeople').then((snap) =>
      Array.isArray(snap) && snap.length ? snap : null,
    );
    peopleRead = read;
    read.then((found) => {
      if (!found && peopleRead === read) peopleRead = null;
    });
  }
  return peopleRead.then((found) => found || SEED_PEOPLE);
}

/**
 * How the roster divides between people who showed up while a piece was alive
 * and people who only ever touched a finished one. Counts, not lists — every
 * caller so far wants the numbers.
 *
 * `breakersListed` counts the breakers among the living, which is fewer than
 * the number of pieces: a breaker whose like was deleted, and who did nothing
 * else while anything was alive, leaves no surviving record to count.
 */
export function splitParticipants(people = SEED_PEOPLE) {
  const wasLive = (p) => p.pre.length > 0;
  const living = people.filter(wasLive);
  return {
    living: living.length,
    afterOnly: people.length - living.length,
    total: people.length,
    breakersListed: living.filter((p) => brokenTakes(p).length).length,
  };
}

// Both live in ratioedParticipant.js, which is import-graph-clean for the Open
// Graph renderer; brokenTakes is re-exported here because this is where every
// caller has always found it.
export { brokenTakes };
export { composeEventLog };

/**
 * How someone showed up, in one word — the most consequential thing they did
 * while a piece was alive.
 *
 * Ordered by effect on the piece rather than by count. Ending it outranks
 * everything. Then a quote, which carries the piece to another timeline with
 * the quoter's own words attached; then a repost, which carries it without
 * them; then a reply, which stays in the thread. Someone who replied nine times
 * and reposted once reads as "reposted", because that repost is the act that
 * took the piece somewhere new — the Mix column beside it still shows all ten.
 */
export function roleOf(person) {
  const broke = brokenTakes(person);
  if (broke.length) {
    return {
      key: 'broke',
      label: `broke ${broke.map((t) => `#${String(t).padStart(2, '0')}`).join(' & ')}`,
    };
  }
  const kinds = person.liveKinds || person.kinds || {};
  if (kinds.quote) return { key: 'quote', label: 'quoted' };
  if (kinds.repost) return { key: 'repost', label: 'reposted' };
  if (kinds.reply) return { key: 'reply', label: 'replied' };
  return { key: 'live', label: 'was there' };
}

/** Same order as `roleOf`, with the like ahead of everything: on one piece's
 *  own page the like is the act the whole thing turns on. */
const FACE_RANK = ['like', 'quote', 'repost', 'reply'];

/**
 * One entry per account for a single piece: who they are, the one act they are
 * shown for, and when that act happened.
 *
 * The last of those is the whole point. A face carries a label and a time, and
 * for a long while they described different acts — the label was the most
 * consequential thing somebody did, the time was the first thing they did.
 * Usually that only made a repost look earlier than it was. On take 17 it made
 * the piece look broken: the breaker had been replying for two minutes before
 * she liked it, so the face marked BROKE IT was stamped +39m58s, four other
 * people appeared to act after it, and the seal landed 1m47s after a like the
 * record says was answered in 1.6s.
 *
 * So the time is the labelled act's own time, and the order follows it. What a
 * face says and when it says it happened are now the same event.
 *
 * Each side of the seal is resolved separately. Somebody who replied while it
 * was alive and quoted it afterwards belongs in the living roster — being there
 * is what that group records — and is shown for the reply, because the quote is
 * not something they did while it was alive.
 */
export function foldFaces(events) {
  const byKey = new Map();
  // One key space, not two. A recorded row always carries a DID and a harvested
  // one never does, so keying on `did || handle:` drew a person who acted on
  // both sides of the seal of a bundled take as two faces — and, because the
  // breaker is matched by DID and by handle alike, rang both of them.
  const who = identify(events);
  for (const e of events || []) {
    if (e.self) continue;
    const key = who(e);
    if (!key) continue;
    let p = byKey.get(key);
    if (!p) {
      p = { key, did: e.did || null, handle: e.h, count: 0, pre: false, kinds: {}, alive: {}, after: {} };
      byKey.set(key, p);
    }
    // Whichever row names them best wins, regardless of which came first: the
    // harvested row is usually the earlier one and carries no DID, and the face
    // needs the DID to find a portrait.
    if (!p.did && e.did) p.did = e.did;
    if ((!p.handle || p.handle === UNRESOLVED) && e.h) p.handle = e.h;
    p.count += 1;
    p.kinds[e.k] = (p.kinds[e.k] || 0) + 1;
    if (e.pre) p.pre = true;
    const side = e.pre ? p.alive : p.after;
    // Earliest of each kind: two reposts are one face, shown at the first.
    if (side[e.k] == null || e.off < side[e.k]) side[e.k] = e.off;
  }
  return Array.from(byKey.values())
    .map(({ alive, after, ...p }) => {
      const side = p.pre ? alive : after;
      const kind = FACE_RANK.find((k) => side[k] != null) || null;
      return { ...p, kind, off: kind ? side[kind] : 0 };
    })
    .sort((a, b) => a.off - b.off);
}

/**
 * Everyone who was there while a piece was still alive.
 *
 * Two sources, because there are two ways to know. Most of the roster is
 * measured: an account with a surviving record from before the seal. The
 * breakers are the exception — the like that ended a piece is the one act the
 * project turns on, and most of them were deleted, leaving nothing in any index
 * to find. But the artist names the breaker in the reply that concludes each
 * piece, so that reply is the record, and it's the only reason those people can
 * be counted at all.
 *
 * A named breaker carries `named: true` and no measurable events. One who did
 * leave records is already in the measured set and isn't added twice.
 */
export function livingRoster(pieces, people = SEED_PEOPLE, events = null) {
  const liveKinds = livingKindsIndex(events, people);
  // Pieces whose breaking like was deleted. Their breaker's most important act
  // is in none of the counts, so the row says so rather than reading as
  // somebody who turned up and did nothing.
  const likeDeleted = new Set(
    (pieces || []).filter((p) => p.breaker?.likeSurvives === false).map((p) => p.take),
  );
  // Breaking a piece IS being there, whatever survives of it — see
  // takesPresent, which is the rule and is shared with the OG renderer.
  const measured = people
    .filter((p) => p.pre.length > 0 || brokenTakes(p).length > 0)
    .map((p) => {
      const pre = takesPresent(p);
      return {
        ...p,
        pre,
        live: pre.length,
        after: p.post.length,
        liveKinds: liveKinds(p) || null,
        likeGone: brokenTakes(p).some((t) => likeDeleted.has(t)),
      };
    });

  // Match on either identifier: the roster is keyed by DID, but a breaker is
  // recorded by the handle the announcement used, and handles get renamed.
  const seen = new Set();
  for (const p of measured) {
    if (p.did) seen.add(p.did);
    if (p.h) seen.add(p.h);
  }

  const named = [];
  // Every identifier a named breaker answers to, pointing at their one row. A
  // person can break two pieces — ponder.ooo broke 15 and 16 — and the second
  // announcement may name them differently from the first, so this is what
  // keeps the two takes on one row instead of dropping the later one on the
  // ground. It used to be `seen`, which only ever said "already listed".
  const namedBy = new Map();
  for (const piece of pieces || []) {
    const b = piece.breaker;
    if (!b?.handle || b.handle === 'unknown') continue;
    if (seen.has(b.did) || seen.has(b.handle) || seen.has(b.currentHandle)) continue;
    const ids = [b.did, b.handle, b.currentHandle].filter(Boolean);
    // A surviving like is a real, countable act — this breaker is missing from
    // the roster for some other reason (a piece measured after the roster was
    // built, say), so credit them with the like we know is there. A deleted one
    // gets no counts at all: that's the point of it being deleted.
    const likeGone = b.likeSurvives === false;
    const already = ids.map((id) => namedBy.get(id)).find(Boolean);
    if (already) {
      if (!already.pre.includes(piece.take)) already.pre.push(piece.take);
      if (!already.broke.includes(piece.take)) already.broke.push(piece.take);
      already.pre.sort((x, y) => x - y);
      already.broke.sort((x, y) => x - y);
      already.live = already.pre.length;
      if (!likeGone) {
        already.ev += 1;
        already.kinds.like = (already.kinds.like || 0) + 1;
      }
      already.likeGone = already.likeGone || likeGone;
      for (const id of ids) namedBy.set(id, already);
      continue;
    }
    const row = {
      // No DID when the announcement only gave a handle; the row still needs a
      // stable key, and prefixing keeps it from colliding with a real one.
      did: b.did || `handle:${b.handle}`,
      h: b.currentHandle || b.handle,
      dn: '',
      ev: likeGone ? 0 : 1,
      // One piece either way. `ev` counts records and a deleted like leaves
      // none; `live` counts pieces somebody was there for, and they ended this
      // one. The two used to agree at zero, which put the person a piece is
      // most about at the bottom of a list ranked by pieces.
      live: 1,
      after: 0,
      pre: [piece.take],
      post: [],
      kinds: likeGone ? {} : { like: 1 },
      broke: [piece.take],
      named: true,
      likeGone,
    };
    named.push(row);
    for (const id of ids) namedBy.set(id, row);
  }
  const rows = [...measured, ...named];
  return {
    rows,
    measured: measured.length,
    named: named.length,
    breakers: rows.filter((p) => brokenTakes(p).length).length,
    deleted: rows.filter((p) => p.likeGone).length,
  };
}

/**
 * Replies that landed after the seal — written to the network, indexed by
 * Constellation, and invisible in the app, because a threadgate hides replies
 * at the appview without stopping the records being made. Earliest first.
 *
 * Needs the event log, so callers hand in whatever they've loaded; returns []
 * until it arrives.
 */
export function hiddenReplies(events, pieces) {
  if (!events) return [];
  const out = [];
  for (const piece of pieces || []) {
    const life = piece.lifespanMs / 1000;
    for (const e of events[piece.rkey] || []) {
      if (e.k !== 'reply' || e.pre || e.self) continue;
      out.push({ ...e, take: piece.take, rkey: piece.rkey, afterSec: e.off - life });
    }
  }
  return out.sort((a, b) => a.afterSec - b.afterSec);
}

/* ------------------------------------------------------------------ */
/* Addressing a single piece                                            */
/* ------------------------------------------------------------------ */

// A piece has two names and both are worth honouring. The take number is how
// the project talks about itself — every chart, every announcement reply and
// the artist all say "take #13" — so it's the canonical URL. The record key is
// how the ATmosphere names the same thing: it keys the post, the threadgate and
// the measurement record alike, so anyone arriving from a Bluesky link or an
// at:// URI has it in hand and nothing else. Both resolve; the take is what the
// site links to.

/** The canonical URL segment for a piece: its take, zero-padded like the UI. */
export function pieceSlug(piece) {
  return String(piece?.take ?? '').padStart(2, '0');
}

/** A piece's on-site path, under whichever segment the essay lives at. */
export function piecePath(piece, parent = RATIOED_PATH) {
  const slug = pieceSlug(piece);
  return slug ? `/creating/${parent}/${slug}` : null;
}

/**
 * The piece a URL segment names, or null.
 *
 * Accepts the take number in any form the site or a human might write it —
 * `13`, `013`, `#13` — and the record key. Take numbers are matched
 * numerically so a padded segment and a bare one land on the same piece rather
 * than on two different URLs for it.
 */
export function findPieceByRef(pieces, ref) {
  const raw = String(ref ?? '').trim();
  if (!raw) return null;
  const list = Array.isArray(pieces) ? pieces : [];
  const byKey = list.find((p) => p.rkey === raw);
  if (byKey) return byKey;
  const digits = raw.replace(/^#/, '');
  if (!/^\d+$/.test(digits)) return null;
  const take = Number(digits);
  return list.find((p) => p.take === take) || null;
}

/**
 * Does this `/creating/:slug` segment address the Ratioed essay?
 *
 * Both forms a standard document answers to: the human path it's configured
 * under, and its record key — the same pair `CreatingWork` resolves, so a
 * piece page is reachable wherever its parent is.
 */
export function isRatioedParent(slug, { path = RATIOED_PATH, rkey } = {}) {
  const seg = String(slug ?? '');
  return Boolean(seg) && (seg === path || seg === rkey);
}

/* ------------------------------------------------------------------ */
/* When the pieces happened                                             */
/* ------------------------------------------------------------------ */

// Records store UTC, but "time of day" is only meaningful in the artist's own
// clock — in UTC the pieces scatter across all 24 hours and the pattern
// vanishes. America/New_York is what the rest of the site already treats as
// local: the sky theme, the hourly avatars and the OG cards all resolve through
// og/time.js's easternHour(). Named zone rather than a fixed offset, so it
// follows EST/EDT. Four of the eleven land on the previous day once converted.
export const RATIOED_ZONE = 'America/New_York';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_INDEX = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/**
 * Where an instant falls on a week grid, in the given zone.
 * Returns `{ day, hour, minute, atHour }` — day 0 = Monday, `atHour` a
 * fractional hour for positioning. Null if the timestamp won't parse.
 */
export function localSlot(iso, zone = RATIOED_ZONE) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const day = DAY_INDEX[get('weekday')];
  // Intl can emit "24" for midnight under hour12:false.
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  if (day == null || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { day, hour, minute, atHour: hour + minute / 60 };
}

/**
 * One mark per piece for the week grid, carrying both magnitudes the marks
 * encode: how long it lived, and how much it drew while living.
 */
export function whenMarks(pieces, zone = RATIOED_ZONE) {
  return (pieces || [])
    .map((p) => {
      const slot = localSlot(p.postedAt, zone);
      if (!slot) return null;
      const e = p.preSeal || {};
      return {
        ...slot,
        take: p.take,
        rkey: p.rkey,
        lifespanMs: p.lifespanMs || 0,
        engagement:
          (e.threadPosts || 0) + (e.reposts || 0) + (e.quotes || 0) + (e.likes || 0),
        participants: e.participants || 0,
      };
    })
    .filter(Boolean);
}

/**
 * Radius for a value whose AREA should be proportional to it — the only honest
 * way to size a disc, since sizing the radius directly exaggerates by squaring.
 * Zero maps to `min` so a piece that drew nothing still shows a mark.
 */
export function areaRadius(value, max, min, maxRadius) {
  if (!max || value <= 0) return min;
  return min + (maxRadius - min) * Math.sqrt(value / max);
}

/**
 * Is this piece still up?
 *
 * A record is written the moment the post goes up, so a piece exists before
 * anyone has liked it and before there is anything to measure. `sealedAt` is
 * the field that decides: no gate, no seal, no measurement. Everything that
 * reasons about the project as a finished series has to leave these out, or a
 * piece that has been alive for ninety seconds plots as a zero-length lifeline
 * and drags every mean down with it.
 */
export function isLive(piece) {
  return Boolean(piece) && !piece.sealedAt;
}

/** Only the pieces that have ended. What every chart and total wants. */
export function finished(pieces) {
  return (pieces || []).filter((p) => !isLive(p));
}

/**
 * The piece that stood the longest — the record a live one is running at.
 *
 * Finished pieces only, which is not a technicality: a piece that is up right
 * now has no lifespan, and the record it is chasing has to be a number that
 * already happened. A tie keeps the first one in the list, which every caller
 * hands in take order — so the piece that got there first keeps the record,
 * which is what a record means. Null before anything has ended, which was true
 * exactly once.
 */
export function longestPiece(pieces) {
  let best = null;
  for (const p of finished(pieces)) {
    if (!(p.lifespanMs > 0)) continue;
    if (!best || p.lifespanMs > best.lifespanMs) best = p;
  }
  return best;
}

/**
 * Normalize a PDS record into the shape the charts consume. Tolerates missing
 * sub-objects so a hand-edited record can't crash the renderer.
 */
export function normalizePiece(rkey, value) {
  if (!value) return null;
  // Sealed, with nothing measured on the record: the measurement failed, or the
  // studio was closed between the gate and the write. Its log is then the best
  // account of the piece there is, and the zeros it used to be drawn with were
  // a claim nobody had made. `measuredAt` stays empty, which is how the page
  // knows to say so.
  const witnessed = witnessFromRecord(value.witnessed);
  const fromLog =
    value.sealedAt && !value.preSeal && witnessed?.length
      ? logAsMeasurement(witnessed, { lifespanMs: value.lifespanMs ?? 0, selfDid: ME_DID })
      : null;
  return {
    rkey,
    take: value.take ?? 0,
    subject: value.subject || '',
    postedAt: value.postedAt || '',
    sealedAt: value.sealedAt || '',
    lifespanMs: value.lifespanMs ?? 0,
    announceLagMs: value.announceLagMs ?? null,
    breaker: value.breaker || { handle: 'unknown', likeSurvives: false },
    preSeal: { ...EMPTY, ...(value.preSeal || fromLog?.preSeal || {}) },
    postSeal: { ...EMPTY, ...(value.postSeal || {}) },
    // Authored opening paragraph, when dame has written one. Empty means the
    // page generates its own from the figures, which is always true but never
    // says anything the numbers don't.
    lede: value.lede || '',
    statedTally: value.statedTally || '',
    measuredAt: value.measuredAt || '',
    // Absent on any piece measured before audiences were recorded, and later
    // than measuredAt on the ones that were backfilled. Either way the reach
    // section reads it before claiming a figure is current.
    audienceAt: value.audienceAt || '',
    source: value.source || '',
    events: eventsFromRecord(value.events) || eventsFromRecord(fromLog?.events),
    // What was watched happening, as opposed to what was measured afterwards.
    // Kept in milliseconds, unlike `events`, because the live panels it feeds
    // are working in the same units the stream reports.
    witnessed,
    witnessFromMs: typeof value.witnessFromMs === 'number' ? value.witnessFromMs : null,
  };
}

/**
 * Where every other take sits on a live piece's run at the record.
 *
 * The bar under a running piece measures it against the longest one that has
 * ever happened, which is the only unit this project has — but it is also the
 * least representative piece in the series. Take 14 stood for 42 minutes; nine
 * of the sixteen were over inside two. So the bar was one long empty run with a
 * single mark at the end, and the thing actually happening while a piece is up
 * — that it has now outlived take 3, and take 7, and take 12 — had no shape at
 * all.
 *
 * These are that shape: one tick per finished piece at its own lifespan, and
 * whether the live one has passed it yet. They cluster at the left, which is
 * not a defect: the cluster IS the finding, and a piece crossing the last of
 * them has visibly left the whole series behind.
 *
 * @param {Array} pieces      finished pieces
 * @param {object} record     the longest of them, which the bar runs to
 * @param {number} elapsedMs  how long the live piece has stood
 */
export function chaseTicks(pieces, record, elapsedMs = 0) {
  const target = record?.lifespanMs || 0;
  if (!target) return [];
  return (pieces || [])
    .filter((p) => p.lifespanMs > 0 && p.rkey !== record.rkey && p.lifespanMs < target)
    .sort((a, b) => a.lifespanMs - b.lifespanMs)
    .map((p) => ({
      rkey: p.rkey,
      take: p.take,
      lifespanMs: p.lifespanMs,
      at: p.lifespanMs / target,
      passed: elapsedMs >= p.lifespanMs,
    }));
}


/**
 * A recorded event log, in the shape the charts read.
 *
 * The record stores milliseconds (lexicon v1 has no float type); the charts
 * plot seconds, as the harvested log does. Null when the piece carries no log —
 * the first eleven predate the field and are drawn from the bundled one.
 */
function eventsFromRecord(events) {
  if (!Array.isArray(events) || events.length === 0) return null;
  return events
    .filter((e) => e && typeof e.offMs === 'number')
    .map((e) => ({
      k: e.k,
      h: e.h || '(unresolvable)',
      ...(e.did ? { did: e.did } : {}),
      off: e.offMs / 1000,
      pre: e.pre ? 1 : 0,
      ...(e.self ? { self: 1 } : {}),
      ...(e.t ? { t: e.t } : {}),
      // Nested under another reply rather than written to the piece. Carried
      // through where a record happens to hold it; only the bundled harvest
      // does today, since neither the lexicon nor any index has the field.
      ...(e.n != null ? { n: e.n } : {}),
      // The audience this account carried the piece to, as of audienceAt.
      // Passed through untouched — `ratioedReach` distinguishes an absent
      // figure from a zero one, so neither can be defaulted here.
      ...(typeof e.fr === 'number' ? { fr: e.fr } : {}),
      ...(typeof e.fo === 'number' ? { fo: e.fo } : {}),
    }))
    .sort((a, b) => a.off - b.off);
}

function fromRecords(records) {
  const pieces = (records || [])
    .map((r) => normalizePiece(rkeyFromAtUri(r?.uri), r?.value))
    .filter((p) => p && p.take);
  return pieces.length ? pieces.sort((a, b) => a.take - b.take) : null;
}

/**
 * Merge two sets of pieces by rkey, `live` winning. Take 1 first.
 *
 * The snapshot is a build artefact, so it can only ever be as current as the
 * last deploy; the PDS is the record. Publishing a new piece has to show up on
 * a page that was built before it existed.
 */
function mergePieces(snap, live) {
  const byKey = new Map();
  for (const p of snap || []) byKey.set(p.rkey, p);
  for (const p of live || []) byKey.set(p.rkey, p);
  return Array.from(byKey.values()).sort((a, b) => a.take - b.take);
}

/**
 * Every piece, take 1 first. The build-time snapshot paints first, the PDS
 * corrects it, and the bundled seed catches the case where neither answers —
 * the charts render identically from any of the three, so a cold snapshot or a
 * PDS blip degrades to "slightly stale", never to an empty chart.
 *
 * The snapshot used to short-circuit the PDS entirely, which meant a piece
 * published after the last build stayed invisible until the site was rebuilt.
 */
export async function loadPieces(pds) {
  const { pieces } = await readPieces(pds);
  return pieces;
}

/**
 * The same read, saying which source answered.
 *
 * `loadPieces` deliberately hides that, and for a reader it is right to: the
 * charts render identically from any of the three. For the STUDIO it is not.
 * The studio decides whether a piece is live from this list, and it flagged a
 * degraded read only when the result came back empty — which it never does,
 * because a swallowed failure falls through to the snapshot or the seed. So a
 * PDS 500, an expired session or a fast 5xx installed the build snapshot in
 * silence: with take 18 live and published since the last deploy, the studio
 * would find no live piece, draw the composer, and offer to post take 18 again.
 *
 * `source` is 'pds' only when the PDS itself answered.
 */
export async function readPieces(pds) {
  const fromSnap = await snapshotPieces();
  const fallback = { pieces: fromSnap || SEED_PIECES, source: fromSnap ? 'snapshot' : 'seed' };
  if (!pds) return fallback;
  try {
    const records = await listRecords(pds, {
      repo: ME_DID,
      collection: COLLECTIONS.ratioedPiece,
      max: 200,
    });
    const live = fromRecords(records);
    if (!live) return fallback;
    const pieces = fromSnap ? mergePieces(fromSnap, live) : live;
    // Every read the PDS answered becomes the one the public pages share, so
    // the studio's own refresh after it posts or seals a take is what a piece
    // page opened a moment later sees — not a minute-old list without it.
    liveRead = { at: Date.now(), promise: Promise.resolve(pieces) };
    return { pieces, source: 'pds' };
  } catch (err) {
    return { ...fallback, error: err?.message || String(err) };
  }
}

/* ------------------------------------------------------------------ */
/* Shared reads                                                         */
/* ------------------------------------------------------------------ */

// The essay holds seven chart blocks and every one of them used to run the
// whole load on its own: the 406 kB snapshot fetched and parsed twice each, a
// PLC lookup and a full listRecords per block, and the live deltas below asked
// of Constellation once per piece per block per state the pieces passed
// through — about 234 calls to a rate-limited public index for 41 pieces, on
// every visit. Nothing about any of it differs between blocks. So the reads
// are made once and handed to whoever asks, and the pages a reader moves to
// from the essay find them already in hand.
//
// The studio is the exception, and stays one. It decides whether a piece is
// live from what the PDS says this second, so it calls `readPieces` itself,
// every time, and only ever writes into what is shared here.

// How long a PDS read stays the answer. Long enough to cover a visit's worth
// of moving between the essay, a piece and the roster; short enough that a
// take published while somebody reads still turns up on their next page.
const LIVE_READ_TTL_MS = 60_000;

let snapshotRead = null;
let pdsRead = null;
let liveRead = null; // { at, promise }

/**
 * The build's snapshot as pieces, or null when there isn't one. Static per
 * deploy, so read once a session. Shared, so never mutated by a caller —
 * `fromRecords` built these objects fresh and nothing downstream edits them.
 */
function snapshotPieces() {
  if (!snapshotRead) {
    const read = fetchSnapshot('ratioed').then(fromRecords);
    snapshotRead = read;
    // A miss is not remembered: the next caller should get to try again.
    read.then((found) => {
      if (!found && snapshotRead === read) snapshotRead = null;
    });
  }
  return snapshotRead;
}

/** The artist's PDS, resolved once and shared. Null when PLC won't say. */
export function ratioedPds() {
  if (!pdsRead) {
    const read = resolvePds(ME_DID).catch(() => null);
    pdsRead = read;
    read.then((pds) => {
      if (!pds && pdsRead === read) pdsRead = null;
    });
  }
  return pdsRead;
}

/**
 * Every piece as the PDS has it, merged over the snapshot — or null when the
 * PDS could not be reached or did not answer, in which case the snapshot a
 * caller already has is the best there is.
 *
 * Shared across every caller for a minute. The one place a minute-old list
 * could matter is a take the artist has just posted, and the studio's own
 * read after posting it replaces this one (see `readPieces`).
 */
export function loadLivePieces() {
  if (liveRead && Date.now() - liveRead.at < LIVE_READ_TTL_MS) return liveRead.promise;
  const promise = ratioedPds().then(async (pds) => {
    if (!pds) return null;
    const read = await readPieces(pds);
    return read.source === 'pds' ? read.pieces : null;
  });
  const entry = { at: Date.now(), promise };
  liveRead = entry;
  promise.then((pieces) => {
    if (!pieces && liveRead === entry) liveRead = null;
  });
  return promise;
}

// One `/links/all` answer per post, shared for as long as a live read is. The
// figure is a count of what exists now, so a minute-old one is still now; and
// the essay asks the same 41 questions from two blocks, three times each, as
// its pieces go from the bundle to the snapshot to the PDS.
const sourceReads = new Map(); // subject → { at, promise }

function backlinkSourcesOnce(subject) {
  const hit = sourceReads.get(subject);
  if (hit && Date.now() - hit.at < LIVE_READ_TTL_MS) return hit.promise;
  const promise = getBacklinkSources(subject);
  const entry = { at: Date.now(), promise };
  sourceReads.set(subject, entry);
  // A failed call answers null, and "we don't know" must not be kept as the
  // answer — the next caller asks again.
  promise.then((raw) => {
    if (!raw && sourceReads.get(subject) === entry) sourceReads.delete(subject);
  });
  return promise;
}

/** Project-wide totals. Pure — derived from whatever pieces you hand it. */
export function aggregate(pieces) {
  const list = Array.isArray(pieces) ? pieces : [];
  let aliveMs = 0;
  let nonLike = 0;
  let likes = 0;
  let deleted = 0;
  const reactions = [];
  for (const p of list) {
    aliveMs += p.lifespanMs || 0;
    nonLike += (p.preSeal.reposts || 0) + (p.preSeal.quotes || 0) + (p.preSeal.threadPosts || 0);
    likes += p.preSeal.likes || 0;
    if (p.breaker?.likeSurvives === false) deleted += 1;
    if (typeof p.breaker?.reactionMs === 'number') reactions.push(p.breaker.reactionMs);
  }
  const meanReactionMs = reactions.length
    ? reactions.reduce((a, b) => a + b, 0) / reactions.length
    : null;
  return {
    count: list.length,
    aliveMs,
    nonLike,
    likes,
    deleted,
    measured: reactions.length,
    meanReactionMs,
    minReactionMs: reactions.length ? Math.min(...reactions) : null,
    maxReactionMs: reactions.length ? Math.max(...reactions) : null,
    // The longest-lived piece sets the shared axis on the lifelines chart.
    maxLifespanMs: list.reduce((m, p) => Math.max(m, p.lifespanMs || 0), 0),
  };
}

/**
 * How much engagement each piece has picked up since it was measured.
 *
 * One `/links/all` call per piece (counts only, no pagination), and each answer
 * is shared with every other caller for a minute — see `backlinkSourcesOnce`.
 * Returns a map keyed by rkey; pieces whose call failed are
 * simply absent rather than reported as zero — "we don't know" and "nothing
 * new" must not look the same.
 */
export async function fetchLiveDeltas(pieces) {
  const list = Array.isArray(pieces) ? pieces : [];
  const results = await Promise.all(
    list.map(async (p) => {
      if (!p.subject) return null;
      const raw = await backlinkSourcesOnce(p.subject);
      const flat = flattenSources(raw);
      if (!flat) return null;
      const now = { ...EMPTY };
      for (const row of flat) {
        const bucket = SOURCE_BUCKETS[row.source];
        if (bucket) now[bucket] += row.count || 0;
      }
      // The artist's own records, netted out.
      //
      // Constellation indexes them — the concluding reply, the metrics reply,
      // the self-quote — and `measureWindows` excludes them from both recorded
      // windows by construction. So the subtraction was always short by however
      // many the artist had made, and `Math.max(0, …)` could not help because
      // the error only ever runs one way: take 1 reported "+3 since measured"
      // and "thread +2" for records written in June 2025. The log is where they
      // are named, and every piece's log carries them flagged.
      const mine = { ...EMPTY };
      for (const e of p.events || []) {
        if (!e.self) continue;
        const bucket = SELF_BUCKETS[e.k];
        if (bucket) mine[bucket] += 1;
      }
      const recorded = p.preSeal;
      const post = p.postSeal;
      const delta = {};
      let total = 0;
      for (const key of ['likes', 'reposts', 'quotes', 'threadPosts']) {
        const since = now[key] - mine[key] - (recorded[key] || 0) - (post[key] || 0);
        // Still floored: the log names the artist's records up to the last
        // measurement, so one made since is not in it and would read as a
        // stranger's. A floor of zero is the honest answer to that, where a
        // negative is not an answer at all.
        delta[key] = Math.max(0, since);
        total += delta[key];
      }
      return [p.rkey, { ...delta, total, checkedAt: new Date().toISOString() }];
    }),
  );
  return Object.fromEntries(results.filter(Boolean));
}

/** An event log's `k` against the buckets a backlink count arrives in. */
const SELF_BUCKETS = { like: 'likes', repost: 'reposts', quote: 'quotes', reply: 'threadPosts' };

/** Every link source that counts as engagement, as `collection:path` pairs. */
const BACKLINK_SOURCES = [
  ['app.bsky.feed.like:subject.uri', 'like'],
  ['app.bsky.feed.repost:subject.uri', 'repost'],
  ['app.bsky.feed.post:embed.record.uri', 'quote'],
  ['app.bsky.feed.post:embed.record.record.uri', 'quote'],
  ['app.bsky.feed.post:reply.root.uri', 'reply'],
];

/**
 * Every record pointing at a piece, flattened to `{ kind, rkey, did }` — the
 * shape measureWindows() consumes. Pages through each source to the end, so a
 * busy piece is counted in full rather than to the first 100.
 *
 * THROWS when a page cannot be read, and that is the whole point. `getBacklinks`
 * answers null on any failure; this used to `break` on that and return whatever
 * it had, which for a first-page failure is `[]` — indistinguishable from a
 * piece nobody touched. The seal path never checked, so a Constellation outage
 * in the seconds between the threadgate write and the measurement wrote a
 * record with every pre-seal figure at zero and stamped it measured. Nothing
 * re-derives a pre-seal window afterwards, by design, so those zeros were
 * permanent. A caller that would rather have a partial answer can catch.
 */
export async function fetchPieceRecords(subject) {
  const out = [];
  for (const [source, kind] of BACKLINK_SOURCES) {
    let cursor;
    do {
      const page = await getBacklinks(subject, source, { limit: 100, cursor });
      if (!page) {
        throw new Error(`could not read ${source} for ${subject}`);
      }
      for (const r of backlinkRows(page)) {
        out.push({ kind, rkey: r.rkey, did: r.did });
      }
      cursor = page.cursor || null;
    } while (cursor);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Formatting                                                           */
/* ------------------------------------------------------------------ */

/** `1763900` → `29m24s`, `48800` → `49s`. */
export function fmtDuration(ms) {
  const s = Math.round((ms || 0) / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** Seconds with one decimal — reaction times live in the 10–17s band. */
export function fmtSeconds(ms) {
  if (typeof ms !== 'number') return '—';
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * A running stopwatch: `4.28s`, `1m07.42s`.
 *
 * Two decimals rather than one, unlike every other duration here, because this
 * is the only one being read while it moves. The project's whole finding lives
 * between 10 and 17 seconds; a number that ticks in whole seconds while you
 * decide whether to press a button is not showing you the thing you are
 * deciding about. Minutes appear only when they exist — a reaction time that
 * needs them is a story about something else.
 */
export function fmtStopwatch(ms, decimals = 2) {
  // Rounded first, then branched. Branching on the raw value and rounding after
  // put 59.999s in the under-a-minute arm and printed it as "60.00s" — and, one
  // minute up, "1m60.00s".
  const raw = Math.max(0, (ms || 0) / 1000);
  const sec = Number(raw.toFixed(decimals));
  if (sec < 60) return `${sec.toFixed(decimals)}s`;
  const m = Math.floor(sec / 60);
  const rest = (sec - m * 60).toFixed(decimals).padStart(decimals + 3, '0');
  return `${m}m${rest}s`;
}

/** Afterlife offsets span seconds to years, so the unit has to float. */
export function fmtElapsed(sec) {
  if (sec < 90) return `${Math.round(sec)}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  if (sec < 172800) return `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)}h`;
  return `${Math.round(sec / 86400)}d`;
}

// The steps an axis of seconds may take. Seconds for a short series, then the
// divisions a clock face already has. It used to be the 1-2-5 family, which is
// round in the unit it was counted in — seconds — and so labelled the longest
// take's axis 16m40s, 33m20s and 50m00s under a comment saying the labels
// stayed round minutes.
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600];

/**
 * Where to put the marks on an axis running from 0 to `maxSec` seconds, and
 * what each one says: a handful of them, at a step a reader can add up, and
 * never one at or past the end — that is where the axis header already prints
 * the real maximum.
 *
 * Derived from what the axis holds rather than written down. It was the
 * literal [0, 300, … 1500] once, which stranded the right two-fifths of the
 * axis unlabelled the day take 14 stood 42 minutes.
 */
export function aliveTicks(maxSec) {
  const span = Math.max(maxSec || 0, 1);
  // A sixth of the span, rounded up to a step: four to six marks, whatever the
  // series runs to.
  const raw = span / 6;
  const step = TICK_STEPS.find((s) => s >= raw) || Math.ceil(raw / 3600) * 3600;
  const out = [];
  for (let t = 0; t < span; t += step) out.push({ t, label: tickLabel(t, step) });
  return out;
}

function tickLabel(t, step) {
  if (!t) return '0';
  if (step >= 3600) return `${t / 3600}h`;
  if (step >= 60) return `${t / 60}m`;
  return fmtDuration(t * 1000);
}
