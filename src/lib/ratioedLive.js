// A Ratioed piece as it happens, and what survives of it afterwards.
//
// The studio has always watched a live piece over Jetstream, and always thrown
// what it saw away — the log was a witness, and the measurement taken from
// Constellation afterwards was the record. That works for everything except the
// one thing the project turns on. Constellation indexes LIVE state: a like cast
// and deleted while the piece was up leaves nothing behind to measure, and six
// of the first thirteen breaking likes went exactly that way. The stream saw
// every one of them.
//
// So the witnessed log is now kept: written onto the piece's own record as the
// piece runs, which does three things at once. It survives the studio tab being
// closed. It lets the piece's public page show what is happening to somebody who
// arrived thirty seconds late, without them having to open a firehose of their
// own. And once the piece is sealed it is the only account of the withdrawals —
// the measurement can say a like is missing, but only this can say it was there.
//
// Witnessed is not measured, and the log keeps saying which is which: a witness
// row exists because something was watching at that second, a measured event
// because an index still held the record. The alive window's FIGURES are the
// one place the two are added together, record by record (see `withWitnessed`).
// They used to be the index's alone, and the index went stale twice: on take 46
// it hadn't caught up at the seal, and on take 47 it had stopped indexing four
// hours before the post went up. Both times the log had watched every record
// arrive, and both times the record said nobody came. A record that was there
// while the piece stood counts whichever source saw it.

import { tidToTimestamp } from './atproto.js';
import { identify } from './ratioedIdentity.js';

/**
 * How many rows a record carries. A piece draws tens; this is a ceiling for the
 * case where the studio is pointed at something that goes viral, and it keeps
 * the EARLIEST rows rather than the latest — the beginning of a piece is the
 * part the reaction time lives in.
 */
export const WITNESS_MAX = 1000;

/** Post text is a courtesy on these rows, not the point of them. */
export const WITNESS_TEXT_MAX = 300;

const KINDS = new Set(['like', 'repost', 'quote', 'reply']);

/** A record key's PDS write time in epoch ms, or null when it isn't a TID. */
function tidMs(rkey) {
  const iso = tidToTimestamp(rkey);
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * A Jetstream event, timed against the moment the piece went up.
 *
 * The offset comes from the record key rather than from the message's own
 * `time`: the key is the PDS write clock, which is the same clock `postedAt`,
 * `reactionMs` and every measured event were read from. The envelope time is
 * the relay's, and mixing the two would put fractions of a second of somebody
 * else's clock skew into the one number this project exists to measure.
 *
 * Returns null for anything that isn't one of the four kinds, or that carries
 * no key to time itself by.
 */
export function witnessRow(ev, postedAtMs) {
  if (!ev || !KINDS.has(ev.kind) || !ev.rkey) return null;
  const at = tidMs(ev.rkey) ?? (ev.time ? Date.parse(ev.time) : NaN);
  if (!Number.isFinite(at) || !Number.isFinite(postedAtMs)) return null;
  const text = typeof ev.text === 'string' ? ev.text.slice(0, WITNESS_TEXT_MAX) : '';
  return {
    k: ev.kind,
    rkey: ev.rkey,
    ...(ev.did ? { did: ev.did } : {}),
    offMs: at - postedAtMs,
    ...(text ? { t: text } : {}),
  };
}

/**
 * Fold one row into a log, keyed by record key. Earliest first.
 *
 * A merge rather than an append because the same row arrives from three places
 * — the socket, the record the studio wrote a moment ago, and a reconnect
 * replaying its cursor — and the withdrawal already recorded against a row must
 * survive all three.
 */
export function mergeWitnessRow(rows, row) {
  if (!row?.rkey) return rows || [];
  const list = rows || [];
  const i = list.findIndex((r) => r.rkey === row.rkey);
  if (i < 0) return sortWitness([...list, row]);
  const merged = { ...list[i], ...row };
  // A row known to be gone stays gone: the socket that reports the create can
  // reconnect and report it again, and the delete is not repeated.
  if (list[i].goneMs != null && row.goneMs == null) merged.goneMs = list[i].goneMs;
  const next = [...list];
  next[i] = merged;
  return sortWitness(next);
}

/** Fold a whole log in, one row at a time. */
export function mergeWitness(rows, incoming) {
  let out = rows || [];
  for (const row of incoming || []) out = mergeWitnessRow(out, row);
  return out;
}

/**
 * Mark a row withdrawn.
 *
 * The delete's own time is all there is to go on here — a deletion writes no
 * record and so has no TID of its own — which is why `goneMs` is the one field
 * on these rows read off the relay's clock rather than the PDS's. It is used to
 * place a strike-through on a timeline, not to measure anything.
 */
export function withdrawWitness(rows, rkey, atMs, postedAtMs) {
  if (!rkey) return rows || [];
  return (rows || []).map((r) =>
    r.rkey === rkey && r.goneMs == null
      ? { ...r, goneMs: Math.max(0, (atMs ?? postedAtMs) - postedAtMs) }
      : r,
  );
}

/**
 * A replayed stretch of stream as witness rows: creates folded in, deletes
 * marked against them, in the order the stream delivered them.
 *
 * The same two steps the studio takes on each live event, so a stretch read
 * back from Jetstream's lookback lands on the record exactly as it would have
 * had the socket been open for it.
 */
export function witnessFromEvents(events, postedAtMs) {
  let rows = [];
  for (const ev of events || []) {
    if (ev?.op === 'delete') {
      rows = withdrawWitness(rows, ev.rkey, Date.parse(ev.time || ''), postedAtMs);
      continue;
    }
    const row = witnessRow(ev, postedAtMs);
    if (row) rows = mergeWitnessRow(rows, row);
  }
  return rows;
}

function sortWitness(rows) {
  return [...rows].sort((a, b) => a.offMs - b.offMs || String(a.rkey).localeCompare(String(b.rkey)));
}

/**
 * The log as the record carries it: earliest first, capped, handles filled in
 * from whatever the panel has resolved, and nothing undefined.
 *
 * Handles are stamped in at write time on purpose, the same way the measured
 * log stamps them. A DID is forever and a handle is a lease; a reader a year
 * from now wants to know who this was called at the time.
 */
export function witnessToRecord(rows, { profiles = {} } = {}) {
  return sortWitness(rows || [])
    .slice(0, WITNESS_MAX)
    .map((r) => {
      const handle = r.h || profiles[r.did]?.handle || '';
      return {
        k: r.k,
        offMs: Math.round(r.offMs),
        ...(r.rkey ? { rkey: r.rkey } : {}),
        ...(r.did ? { did: r.did } : {}),
        ...(handle ? { h: handle } : {}),
        ...(r.goneMs != null ? { goneMs: Math.round(r.goneMs) } : {}),
        ...(r.t ? { t: String(r.t).slice(0, WITNESS_TEXT_MAX) } : {}),
      };
    });
}

/** The log off a record, in the shape the panels hold it in. */
export function witnessFromRecord(witnessed) {
  if (!Array.isArray(witnessed)) return null;
  const rows = witnessed
    .filter((w) => w && KINDS.has(w.k) && typeof w.offMs === 'number')
    .map((w) => ({
      k: w.k,
      offMs: w.offMs,
      rkey: w.rkey || `${w.k}:${w.offMs}`,
      ...(w.did ? { did: w.did } : {}),
      ...(w.h ? { h: w.h } : {}),
      ...(typeof w.goneMs === 'number' ? { goneMs: w.goneMs } : {}),
      ...(w.t ? { t: w.t } : {}),
    }));
  return rows.length ? sortWitness(rows) : null;
}

/**
 * What the log adds up to, for the counters over the ticker.
 *
 * Withdrawals are counted out of the totals and counted separately, because a
 * like that was taken back is both — it isn't there any more, and it happened.
 *
 * `selfDid` drops the artist's own records, which is what every measured figure
 * on this project already does. It is not bookkeeping: the studio can reply to
 * the thread from the dashboard, and a piece that looks like it drew four
 * people when three of them were the artist is a false reading of the artwork.
 */
export function tallyWitness(rows, { selfDid = null } = {}) {
  const out = { likes: 0, reposts: 0, quotes: 0, replies: 0, people: 0, total: 0, withdrawn: 0 };
  const bucket = { like: 'likes', repost: 'reposts', quote: 'quotes', reply: 'replies' };
  // Counted through the identity join rather than off `did` alone. The alive
  // window of the first eleven pieces comes entirely from the harvest, whose
  // 255 rows carry a handle and no DID — so `if (r.did)` counted none of them,
  // and the replay's counters read "people 0" underneath a header saying 32.
  const who = identify(rows);
  const people = new Set();
  for (const r of rows || []) {
    if (selfDid && r.did === selfDid) continue;
    if (r.goneMs != null) {
      out.withdrawn += 1;
      continue;
    }
    const key = bucket[r.k];
    if (!key) continue;
    out[key] += 1;
    out.total += 1;
    const id = who(r);
    if (id) people.add(id);
  }
  out.people = people.size;
  return out;
}

/**
 * The like that ends the piece: the earliest one still standing.
 *
 * Earliest rather than latest, unlike the measurement, and for a reason worth
 * stating. The measurement runs after the seal over an index that holds only
 * survivors, so the last like before the gate is the one the artist reacted to.
 * Here the piece is still up and nothing has been closed yet — the first like
 * to land is the one that ended it, and any later one arrived during the
 * seconds it took to notice.
 */
export function breakingWitness(rows) {
  let best = null;
  for (const r of rows || []) {
    if (r.k !== 'like' || r.goneMs != null) continue;
    if (!best || r.offMs < best.offMs) best = r;
  }
  return best;
}

/** Somebody liked it and took it back, and nothing is standing against it now. */
export function withdrawnOnly(rows) {
  const list = rows || [];
  return !breakingWitness(list) && list.some((r) => r.k === 'like' && r.goneMs != null);
}

/**
 * The earliest like in the log that was cast and taken back.
 *
 * `breakingWitness` skips these, correctly: while a piece is running, a like
 * that has been deleted is not standing against it and the panel says so. Once
 * the piece is over the same row means the opposite — it is the account of a
 * like that ended a piece and then erased itself, which is the one event in this
 * project no index can be asked about afterwards.
 */
export function withdrawnWitness(rows) {
  let best = null;
  for (const r of rows || []) {
    if (r.k !== 'like' || r.goneMs == null) continue;
    if (!best || r.offMs < best.offMs) best = r;
  }
  return best;
}

/**
 * Who ended the piece, reconciling the index against the log.
 *
 * Three sources, in descending order of authority, and the third is the whole
 * reason the log is written:
 *
 *  1. **The backlink index.** A like that still exists, timed by its own record
 *     key. This is the measurement, and it wins whenever it is there.
 *  2. **A standing witnessed like.** The index lags by up to a minute and the
 *     seal happens in seconds, so a piece measured the instant it is sealed
 *     routinely has a like the index has not caught up with. Same record key,
 *     same TID clock: what is missing is the index, not the like.
 *  3. **A withdrawn witnessed like.** Somebody liked it, the artist sealed, and
 *     the like was deleted — often within the same second. Nothing survives for
 *     any index to report, and until now the studio watched that happen, wrote
 *     it to the log, and then recorded the piece as ended by "unknown" with no
 *     reaction time. Six of the first thirteen pieces lost their reaction time
 *     exactly this way, before anything was watching. This one was watched.
 *
 * `likeSurvives` says whether the like still exists, which is what the record's
 * field means and what the page's "since deleted" line is drawn from — it is
 * false in case 3 even though the timing is known. `recovered` marks a timing
 * that came from the log rather than from a like an index can still be shown,
 * and maps onto the record's `reactionRecovered`.
 *
 * @param {object} opts
 * @param {{at:number,did?:string}|null} opts.indexLike `measureWindows().breakingLike`.
 * @param {Array} opts.rows      The witnessed log.
 * @param {number} opts.postedMs When the piece went up.
 * @param {number} opts.sealedMs When it was sealed.
 * @returns {{at:number,did:string|null,handle:string,likeSurvives:boolean,recovered:boolean}|null}
 */
export function resolveBreaker({ indexLike, rows, postedMs, sealedMs }) {
  if (indexLike) {
    return {
      at: indexLike.at,
      did: indexLike.did || null,
      handle: '',
      likeSurvives: true,
      recovered: false,
    };
  }
  // A like that landed after the gate closed did not end the piece — somebody
  // liked a sealed post, which every piece keeps collecting afterwards.
  const before = (row) => {
    if (!row || !Number.isFinite(postedMs) || !Number.isFinite(sealedMs)) return false;
    return postedMs + row.offMs < sealedMs;
  };
  const standing = breakingWitness(rows);
  if (before(standing)) {
    return {
      at: postedMs + standing.offMs,
      did: standing.did || null,
      handle: standing.h || '',
      likeSurvives: true,
      recovered: false,
    };
  }
  const gone = withdrawnWitness(rows);
  if (before(gone)) {
    return {
      at: postedMs + gone.offMs,
      did: gone.did || null,
      handle: gone.h || '',
      likeSurvives: false,
      recovered: true,
    };
  }
  return null;
}

/**
 * How far the backlink index may trail the stream before a record it is
 * missing means it has stopped rather than lagged. The same minute
 * `resolveBreaker` allows a breaking like that the index has not caught up with.
 */
export const INDEX_GRACE_MS = 60_000;

// One record, however it reached us: a witness row, a measured event off a
// fresh read, or one read back off a record (which keeps seconds, not ms).
const offOf = (e) => (typeof e.offMs === 'number' ? e.offMs : Math.round((e.off ?? NaN) * 1000));
const keyOf = (e) => `${e.did || ''}|${e.k}|${offOf(e)}`;

/**
 * Records the stream watched land while the piece was alive that the index does
 * not hold, counting only those older than `graceMs` before the seal.
 *
 * Take 46 is why. Constellation stopped indexing and kept answering 200 with an
 * empty list, so the seal measured twenty replies and a repost as nothing, wrote
 * zeros the repair will never re-read, and drafted a reply saying the piece had
 * zero engagement. The panel had watched every one of those records arrive. On
 * the thirty-one pieces watched before it, the index never lacked a single row
 * the stream saw more than a minute before the seal, so one missing row is
 * enough to say the index cannot be trusted yet.
 *
 * `events` is the measured log, as `buildEventLog` writes it or as a record
 * carries it. Withdrawn rows and the artist's own are left out: the index has
 * no reason to hold either.
 */
export function unindexedWitness(rows, events, { lifespanMs, selfDid = null, graceMs = INDEX_GRACE_MS } = {}) {
  if (!Number.isFinite(lifespanMs)) return [];
  const held = new Set((events || []).map(keyOf));
  return (rows || []).filter(
    (r) =>
      r.did &&
      r.did !== selfDid &&
      r.goneMs == null &&
      KINDS.has(r.k) &&
      offOf(r) < lifespanMs - graceMs &&
      !held.has(keyOf(r)),
  );
}

/**
 * The alive window counted from everything either source saw: the measured log
 * and the witnessed one, each record once.
 *
 * For the concluding reply, which is written seconds after the seal and has to
 * be true when it is posted, and for a sealed piece whose record has no
 * measurement yet. The index trails the stream, so on its own it misses
 * whatever landed in the last seconds, and all of it when it has stopped. The
 * stream misses whatever came before the panel opened. Between them they have
 * the piece, which is why the record's own figures are counted the same way
 * (see `withWitnessed`).
 */
export function aliveFigures(events, rows, { lifespanMs, selfDid = null } = {}) {
  const bucket = { like: 'likes', repost: 'reposts', quote: 'quotes', reply: 'threadPosts' };
  const seen = new Map();
  for (const e of events || []) {
    if (e.pre && !e.self && e.did !== selfDid) seen.set(keyOf(e), e);
  }
  for (const r of rows || []) {
    if (r.goneMs == null && r.did !== selfDid && offOf(r) < lifespanMs) seen.set(keyOf(r), r);
  }
  const out = { likes: 0, reposts: 0, quotes: 0, threadPosts: 0 };
  const people = new Set();
  for (const x of seen.values()) {
    if (!bucket[x.k]) continue;
    out[bucket[x.k]] += 1;
    people.add(x.did || x.h);
  }
  return { ...out, participants: people.size };
}

/** What `source` says when the log supplied records the index didn't have. */
export const WITNESS_SOURCE = 'jetstream';

/** A record's `source` with the log named beside the index, once. */
export function sourceWithWitness(source) {
  const s = source || 'constellation.microcosm.blue';
  return s.includes(WITNESS_SOURCE) ? s : `${s} + ${WITNESS_SOURCE}`;
}

/**
 * The backlink records and the log's standing records from while the piece was
 * alive, each record once, in the shape the index answers with
 * (`{ kind, rkey, did }`), so `measureWindows` and `buildEventLog` count them
 * as they count the index's.
 *
 * Matched on the record's own key, which both sources carry. Left out of the
 * log's side: withdrawals (no index holds them, and the log already shows them
 * struck through), rows with no key or no author, and anything at or after the
 * seal, which is the afterlife and is re-read from the index on every repair.
 * The artist's own rows are kept and flagged `self` downstream, as the index's
 * are.
 *
 * `added` is the log's records the index lacked, so a caller can say so.
 */
export function withWitnessed(records, rows, { lifespanMs } = {}) {
  const key = (r) => `${r.kind}|${r.did}|${r.rkey}`;
  const held = new Set((records || []).map(key));
  const added = [];
  for (const r of rows || []) {
    if (!r?.did || !r.rkey || !KINDS.has(r.k) || r.goneMs != null) continue;
    if (!(offOf(r) < lifespanMs)) continue;
    const rec = { kind: r.k, rkey: r.rkey, did: r.did };
    if (held.has(key(rec))) continue;
    held.add(key(rec));
    added.push(rec);
  }
  return { records: [...(records || []), ...added], added };
}

/**
 * Alive-window log rows the record's measured log has no row for: what a repair
 * adds. The artist's own are included (flagged `self` when written, and counted
 * in no figure), so the log the page draws is whole.
 */
export function unrecordedWitness(rows, events, { lifespanMs } = {}) {
  // Only rows a log entry can be written for, which is timed off its key.
  return unindexedWitness(rows, events, { lifespanMs, graceMs: 0 }).filter(
    (r) => r.rkey && tidMs(r.rkey) != null,
  );
}

/**
 * A sealed piece whose record carries no measurement, as its log saw it: the
 * alive figures and an event log in the record's own shape.
 *
 * For reading only. A seal whose measurement failed, or a studio closed between
 * the gate and the write, leaves `sealedAt` and the log and nothing else, and
 * the page used to draw that as zeros: "drew nobody", every window empty, a
 * roster of one. Until a repair writes the real thing, this is the best account
 * of the piece there is, and it is the same count the concluding reply used.
 */
export function logAsMeasurement(rows, { lifespanMs, selfDid = null } = {}) {
  const events = (rows || [])
    .filter((r) => r && KINDS.has(r.k) && r.goneMs == null && typeof r.offMs === 'number')
    .map((r) => ({
      k: r.k,
      h: r.h || '',
      ...(r.did ? { did: r.did } : {}),
      offMs: r.offMs,
      pre: r.offMs < lifespanMs ? 1 : 0,
      ...(selfDid && r.did === selfDid ? { self: 1 } : {}),
      ...(r.t ? { t: r.t } : {}),
    }));
  return { preSeal: aliveFigures(null, rows, { lifespanMs, selfDid }), events };
}

/**
 * Is this log worth writing again?
 *
 * The studio writes it to the PDS while the piece is running, so this is what
 * keeps a ticking clock from turning into a write every second. Compared on
 * what a reader would actually see change, not on object identity.
 */
export function witnessChanged(a, b) {
  const x = a || [];
  const y = b || [];
  if (x.length !== y.length) return true;
  for (let i = 0; i < x.length; i += 1) {
    if (x[i].rkey !== y[i].rkey || x[i].goneMs !== y[i].goneMs || x[i].h !== y[i].h) return true;
  }
  return false;
}

/**
 * Where a studio's watch of a live piece had got to, in the form this browser
 * keeps it.
 *
 * The stream used to start from the piece's first second on every open, so a
 * reload forty minutes into a take replayed the whole forty minutes again (23
 * minutes of take 42 came to 380 MB), with the panel reading "catching up" and
 * the stream-side alarm held the whole way. What a reload needs is where the page it
 * replaced had stopped, and the rows it had seen by then. The record has the
 * rows but not the place, and it is written a few seconds behind the stream on
 * purpose, so a seq kept next to the record's rows could point past a reply
 * that only this tab had seen. Keeping both here, from the same render, means
 * the rows always include everything the stream delivered before that seq.
 *
 * `status` is the watch's own (see watchSubject): its `seq` has already been
 * delivered in full. Returns null until the stream has delivered something.
 */
export function watchCheckpoint(rkey, status, rows, { profiles = {} } = {}) {
  if (!rkey || !(status?.seq > 0) || !(status?.atMs > 0)) return null;
  return {
    rkey,
    seq: status.seq,
    atMs: status.atMs,
    ...(Number.isFinite(status.coveredFrom) ? { coveredFrom: status.coveredFrom } : {}),
    ...(status.gapMs > 0 ? { gapMs: status.gapMs } : {}),
    rows: witnessToRecord(rows, { profiles }),
  };
}

/**
 * A kept checkpoint read back, for this piece only, or null.
 *
 * Null for another piece's, for anything malformed, and for a place older than
 * `maxAgeMs`: Jetstream holds 36 hours, and a cursor past that is refused.
 */
export function readWatchCheckpoint(raw, rkey, { nowMs = Date.now(), maxAgeMs } = {}) {
  let v = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!v || !rkey || v.rkey !== rkey) return null;
  if (!(v.seq > 0) || !(v.atMs > 0) || v.atMs > nowMs + 60_000) return null;
  if (Number.isFinite(maxAgeMs) && nowMs - v.atMs >= maxAgeMs) return null;
  return {
    seq: v.seq,
    atMs: v.atMs,
    coveredFrom: Number.isFinite(v.coveredFrom) ? v.coveredFrom : null,
    gapMs: v.gapMs > 0 ? v.gapMs : 0,
    rows: witnessFromRecord(v.rows) || [],
  };
}
