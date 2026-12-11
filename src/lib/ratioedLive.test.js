import { describe, it, expect } from 'vitest';
import { tidToTimestamp } from './atproto.js';
import {
  witnessRow,
  mergeWitness,
  mergeWitnessRow,
  withdrawWitness,
  witnessToRecord,
  witnessFromRecord,
  tallyWitness,
  breakingWitness,
  withdrawnOnly,
  withdrawnWitness,
  resolveBreaker,
  witnessChanged,
  witnessFromEvents,
  watchCheckpoint,
  readWatchCheckpoint,
  unindexedWitness,
  aliveFigures,
  withWitnessed,
  unrecordedWitness,
  logAsMeasurement,
  sourceWithWitness,
  WITNESS_MAX,
  WITNESS_TEXT_MAX,
} from './ratioedLive.js';

// Real TIDs, so they decode to real times the way a live event's would.
const POSTED = '3lrq5rggek222';
const LATER = '3lrq5ryysys22';
const LATEST = '3lrq5s2tf7s2s';
const postedAtMs = Date.parse(tidToTimestamp(POSTED));
const laterMs = Date.parse(tidToTimestamp(LATER));

const ev = (over = {}) => ({
  kind: 'like',
  op: 'create',
  did: 'did:plc:them',
  rkey: LATER,
  time: new Date(laterMs + 5000).toISOString(),
  text: '',
  ...over,
});

describe('witnessRow', () => {
  it('times the row by the record key, not the relay envelope', () => {
    // The envelope says five seconds later than the key does. The key wins:
    // it's the same clock postedAt and every measured event were read from.
    const row = witnessRow(ev(), postedAtMs);
    expect(row.offMs).toBe(laterMs - postedAtMs);
    expect(row.k).toBe('like');
    expect(row.did).toBe('did:plc:them');
  });

  it('falls back to the envelope time when the key is not a TID', () => {
    const at = postedAtMs + 4000;
    const row = witnessRow(ev({ rkey: 'self', time: new Date(at).toISOString() }), postedAtMs);
    expect(row.offMs).toBe(4000);
  });

  it('refuses anything it cannot place on the piece', () => {
    expect(witnessRow(ev({ kind: 'follow' }), postedAtMs)).toBeNull();
    expect(witnessRow(ev({ rkey: '' }), postedAtMs)).toBeNull();
    expect(witnessRow(ev({ rkey: 'self', time: 'nonsense' }), postedAtMs)).toBeNull();
    expect(witnessRow(ev(), NaN)).toBeNull();
  });

  it('keeps a post’s text, bounded', () => {
    const row = witnessRow(ev({ kind: 'reply', text: 'x'.repeat(900) }), postedAtMs);
    expect(row.t).toHaveLength(WITNESS_TEXT_MAX);
  });
});

describe('mergeWitness', () => {
  const like = witnessRow(ev(), postedAtMs);
  const reply = witnessRow(ev({ kind: 'reply', rkey: LATEST, did: 'did:plc:other' }), postedAtMs);

  it('keeps the log earliest first', () => {
    const rows = mergeWitness([], [reply, like]);
    expect(rows.map((r) => r.rkey)).toEqual([LATER, LATEST]);
  });

  it('folds a repeat of the same record rather than appending it', () => {
    // A reconnect replays its cursor, so the same create arrives twice.
    const rows = mergeWitness([], [like, { ...like }]);
    expect(rows).toHaveLength(1);
  });

  it('does not resurrect a row that was withdrawn', () => {
    const gone = withdrawWitness([like], LATER, laterMs + 2000, postedAtMs);
    const again = mergeWitnessRow(gone, { ...like });
    expect(again[0].goneMs).toBe(laterMs + 2000 - postedAtMs);
  });
});

describe('withdrawWitness', () => {
  const like = witnessRow(ev(), postedAtMs);

  it('records when the deletion came through', () => {
    const rows = withdrawWitness([like], LATER, laterMs + 3000, postedAtMs);
    expect(rows[0].goneMs).toBe(laterMs + 3000 - postedAtMs);
  });

  it('keeps the first deletion it heard about', () => {
    const once = withdrawWitness([like], LATER, laterMs + 3000, postedAtMs);
    const twice = withdrawWitness(once, LATER, laterMs + 9000, postedAtMs);
    expect(twice[0].goneMs).toBe(once[0].goneMs);
  });

  it('ignores a key it is not holding', () => {
    expect(withdrawWitness([like], 'nobody', laterMs, postedAtMs)[0].goneMs).toBeUndefined();
  });
});

describe('witnessToRecord / witnessFromRecord', () => {
  const like = witnessRow(ev(), postedAtMs);

  it('stamps in the handle that was resolved at the time', () => {
    const [row] = witnessToRecord([like], { profiles: { 'did:plc:them': { handle: 'them.test' } } });
    expect(row.h).toBe('them.test');
    expect(row.offMs).toBe(laterMs - postedAtMs);
  });

  it('writes nothing undefined', () => {
    const [row] = witnessToRecord([{ k: 'like', rkey: 'x', offMs: 10 }]);
    expect(Object.values(row).every((v) => v !== undefined)).toBe(true);
    expect('did' in row).toBe(false);
    expect('goneMs' in row).toBe(false);
  });

  it('keeps the earliest rows when there are more than a record can hold', () => {
    const many = Array.from({ length: WITNESS_MAX + 50 }, (_, i) => ({
      k: 'reply',
      rkey: `r${i}`,
      offMs: i,
    }));
    const out = witnessToRecord(many);
    expect(out).toHaveLength(WITNESS_MAX);
    expect(out[0].offMs).toBe(0);
    expect(out[out.length - 1].offMs).toBe(WITNESS_MAX - 1);
  });

  it('round-trips', () => {
    const rows = withdrawWitness([like], LATER, laterMs + 1000, postedAtMs);
    const back = witnessFromRecord(witnessToRecord(rows));
    expect(back[0].k).toBe('like');
    expect(back[0].goneMs).toBe(rows[0].goneMs);
    expect(back[0].rkey).toBe(LATER);
  });

  it('answers null for a piece that carries no log at all', () => {
    // Absent is not the same as empty, and the pages that read this say so.
    expect(witnessFromRecord(undefined)).toBeNull();
    expect(witnessFromRecord([])).toBeNull();
    expect(witnessFromRecord([{ k: 'nonsense', offMs: 1 }])).toBeNull();
  });
});

describe('tallyWitness', () => {
  const rows = [
    { k: 'reply', rkey: 'a', did: 'did:plc:1', offMs: 1000 },
    { k: 'repost', rkey: 'b', did: 'did:plc:1', offMs: 2000 },
    { k: 'like', rkey: 'c', did: 'did:plc:2', offMs: 3000, goneMs: 4000 },
    { k: 'quote', rkey: 'd', did: 'did:plc:3', offMs: 5000 },
  ];

  it('counts a withdrawal out of the totals and in on its own', () => {
    const t = tallyWitness(rows);
    expect(t).toMatchObject({ replies: 1, reposts: 1, quotes: 1, likes: 0, withdrawn: 1, total: 3 });
  });

  it('counts people by DID', () => {
    expect(tallyWitness(rows).people).toBe(2);
  });
});

describe('breakingWitness', () => {
  it('takes the earliest surviving like — the one that ended it', () => {
    const rows = [
      { k: 'like', rkey: 'late', did: 'did:plc:2', offMs: 9000 },
      { k: 'like', rkey: 'early', did: 'did:plc:1', offMs: 4000 },
    ];
    expect(breakingWitness(rows).rkey).toBe('early');
  });

  it('does not count one that was taken back', () => {
    const rows = [{ k: 'like', rkey: 'gone', offMs: 4000, goneMs: 5000 }];
    expect(breakingWitness(rows)).toBeNull();
    expect(withdrawnOnly(rows)).toBe(true);
  });

  it('is not "withdrawn only" while another like still stands', () => {
    const rows = [
      { k: 'like', rkey: 'gone', offMs: 4000, goneMs: 5000 },
      { k: 'like', rkey: 'here', offMs: 6000 },
    ];
    expect(withdrawnOnly(rows)).toBe(false);
  });
});

describe('resolveBreaker', () => {
  const postedMs = 1_000_000;
  const sealedMs = postedMs + 20_000;

  it('takes the index over the log, and calls the like alive', () => {
    const out = resolveBreaker({
      indexLike: { at: postedMs + 12_000, did: 'did:plc:index' },
      rows: [{ k: 'like', rkey: 'a', did: 'did:plc:log', h: 'log.test', offMs: 9000 }],
      postedMs,
      sealedMs,
    });
    expect(out).toMatchObject({ did: 'did:plc:index', likeSurvives: true, recovered: false });
    expect(out.at).toBe(postedMs + 12_000);
  });

  it('stands the witnessed like in while the index is still catching up', () => {
    const out = resolveBreaker({
      indexLike: null,
      rows: [{ k: 'like', rkey: 'a', did: 'did:plc:them', h: 'them.test', offMs: 9000 }],
      postedMs,
      sealedMs,
    });
    // The like exists — the index simply hasn't seen it yet — so nothing here
    // is a recovery, and the reaction time is measured from the log's own TID.
    expect(out).toMatchObject({
      at: postedMs + 9000,
      did: 'did:plc:them',
      handle: 'them.test',
      likeSurvives: true,
      recovered: false,
    });
  });

  it('names the person who liked it and took it back, and keeps the timing', () => {
    // The case the whole witnessed log exists for. Take 16: liked at +902.874s,
    // deleted 329ms later, sealed 4.6s after that. The index has nothing to
    // report and never will, and the studio recorded "unknown" with no reaction
    // time — for a like it had watched land, from an account it had named.
    const out = resolveBreaker({
      indexLike: null,
      rows: [
        { k: 'reply', rkey: 'r', offMs: 4000 },
        { k: 'like', rkey: 'a', did: 'did:plc:them', h: 'ponder.test', offMs: 9000, goneMs: 9329 },
      ],
      postedMs,
      sealedMs,
    });
    expect(out).toMatchObject({
      at: postedMs + 9000,
      did: 'did:plc:them',
      handle: 'ponder.test',
      // The like is gone. Only its timing came back — which is exactly what the
      // record's `reactionRecovered` says.
      likeSurvives: false,
      recovered: true,
    });
  });

  it('prefers a like that still stands to one that was taken back', () => {
    const out = resolveBreaker({
      indexLike: null,
      rows: [
        { k: 'like', rkey: 'gone', did: 'did:plc:gone', offMs: 4000, goneMs: 4500 },
        { k: 'like', rkey: 'here', did: 'did:plc:here', offMs: 6000 },
      ],
      postedMs,
      sealedMs,
    });
    expect(out).toMatchObject({ did: 'did:plc:here', likeSurvives: true });
  });

  it('ignores a like that landed after the gate closed', () => {
    // A sealed piece goes on collecting likes forever; none of them ended it.
    const rows = [{ k: 'like', rkey: 'after', offMs: 25_000, goneMs: 26_000 }];
    expect(resolveBreaker({ indexLike: null, rows, postedMs, sealedMs })).toBeNull();
  });

  it('is null when nothing saw a like at all', () => {
    expect(
      resolveBreaker({ indexLike: null, rows: [{ k: 'reply', rkey: 'r', offMs: 10 }], postedMs, sealedMs }),
    ).toBeNull();
  });
});

describe('withdrawnWitness', () => {
  it('takes the earliest like that was taken back', () => {
    const rows = [
      { k: 'like', rkey: 'late', offMs: 9000, goneMs: 9100 },
      { k: 'like', rkey: 'early', offMs: 4000, goneMs: 4100 },
      { k: 'like', rkey: 'standing', offMs: 1000 },
    ];
    expect(withdrawnWitness(rows).rkey).toBe('early');
  });

  it('is null when every like in the log still stands', () => {
    expect(withdrawnWitness([{ k: 'like', rkey: 'a', offMs: 10 }])).toBeNull();
  });
});

describe('witnessChanged', () => {
  const rows = [{ k: 'like', rkey: 'a', offMs: 1 }];
  it('is false for a log nothing has happened to', () => {
    expect(witnessChanged(rows, [{ k: 'like', rkey: 'a', offMs: 1 }])).toBe(false);
  });
  it('is true when a row arrives, is withdrawn, or gets a name', () => {
    expect(witnessChanged(rows, [...rows, { k: 'reply', rkey: 'b', offMs: 2 }])).toBe(true);
    expect(witnessChanged(rows, [{ ...rows[0], goneMs: 9 }])).toBe(true);
    expect(witnessChanged(rows, [{ ...rows[0], h: 'them.test' }])).toBe(true);
  });
});

describe('witnessFromEvents', () => {
  it('reads a replayed stretch the way the live socket would have', () => {
    const goneAt = laterMs + 40_000;
    const rows = witnessFromEvents(
      [
        ev(),
        ev({ kind: 'reply', rkey: LATEST, did: 'did:plc:other', text: 'hi' }),
        ev({ op: 'delete', time: new Date(goneAt).toISOString() }),
      ],
      postedAtMs,
    );
    expect(rows.map((r) => r.rkey)).toEqual([LATER, LATEST]);
    // The like was cast and taken back inside the stretch: both halves land.
    expect(rows[0]).toMatchObject({ k: 'like', offMs: laterMs - postedAtMs, goneMs: goneAt - postedAtMs });
    expect(rows[1]).toMatchObject({ k: 'reply', t: 'hi' });
    expect(rows[1].goneMs).toBeUndefined();
  });

  it('ignores a delete for something it never saw created', () => {
    const rows = witnessFromEvents([ev({ op: 'delete', rkey: 'nobody' })], postedAtMs);
    expect(rows).toEqual([]);
  });
});

describe('watchCheckpoint / readWatchCheckpoint', () => {
  const now = Date.parse('2026-10-30T02:00:00Z');
  const status = { seq: 900, atMs: now - 2000, coveredFrom: now - 40 * 60_000, gapMs: 0 };
  const rows = [
    { k: 'reply', rkey: LATER, did: 'did:plc:them', offMs: 1500, t: 'first' },
    { k: 'like', rkey: LATEST, did: 'did:plc:fan', offMs: 9000, goneMs: 12_000 },
  ];

  it('keeps the place and the rows, and reads them back for the same piece', () => {
    const kept = JSON.stringify(
      watchCheckpoint('3piece', status, rows, { profiles: { 'did:plc:them': { handle: 'them.test' } } }),
    );
    const back = readWatchCheckpoint(kept, '3piece', { nowMs: now, maxAgeMs: 36 * 3600_000 });
    expect(back).toMatchObject({ seq: 900, atMs: now - 2000, coveredFrom: now - 40 * 60_000, gapMs: 0 });
    // Withdrawals survive the trip, and the names resolved by then come along.
    expect(back.rows).toEqual([
      { k: 'reply', rkey: LATER, did: 'did:plc:them', h: 'them.test', offMs: 1500, t: 'first' },
      { k: 'like', rkey: LATEST, did: 'did:plc:fan', offMs: 9000, goneMs: 12_000 },
    ]);
  });

  it('has nothing to keep before the stream has delivered anything', () => {
    expect(watchCheckpoint('3piece', { seq: 0, atMs: 0 }, rows)).toBeNull();
    expect(watchCheckpoint('3piece', null, rows)).toBeNull();
    expect(watchCheckpoint('', status, rows)).toBeNull();
  });

  it('reads nothing for another piece, a place too old to resume, or junk', () => {
    const kept = watchCheckpoint('3piece', status, rows);
    expect(readWatchCheckpoint(kept, '3other', { nowMs: now })).toBeNull();
    expect(readWatchCheckpoint(kept, '3piece', { nowMs: now + 36 * 3600_000, maxAgeMs: 36 * 3600_000 })).toBeNull();
    expect(readWatchCheckpoint('{not json', '3piece', { nowMs: now })).toBeNull();
    expect(readWatchCheckpoint(null, '3piece', { nowMs: now })).toBeNull();
    expect(readWatchCheckpoint({ ...kept, seq: 'x' }, '3piece', { nowMs: now })).toBeNull();
  });
});

// Take 46, cut down: sealed at 8m44s, the index answering with nothing, and the
// witnessed log holding everything that happened.
describe('unindexedWitness / aliveFigures', () => {
  const SELF = 'did:plc:artist';
  const lifespanMs = 524_139;
  const rows = [
    { k: 'reply', rkey: 'a', did: 'did:plc:one', offMs: 33_594 },
    { k: 'reply', rkey: 'b', did: 'did:plc:one', offMs: 53_760 },
    { k: 'repost', rkey: 'c', did: 'did:plc:two', offMs: 204_025 },
    { k: 'reply', rkey: 'd', did: SELF, offMs: 389_611 },
    { k: 'like', rkey: 'e', did: 'did:plc:three', offMs: 400_000, goneMs: 401_000 },
    { k: 'like', rkey: 'f', did: 'did:plc:four', offMs: 522_120 },
    { k: 'reply', rkey: 'g', did: 'did:plc:five', offMs: 523_587 },
  ];
  // As buildEventLog writes them, and as a record reads back (seconds).
  const asEvents = (list) => list.map((r) => ({ k: r.k, did: r.did, offMs: r.offMs, pre: 1 }));
  const asRecordEvents = (list) => list.map((r) => ({ k: r.k, did: r.did, off: r.offMs / 1000, pre: 1 }));

  it('lists what the stream saw over a minute before the seal and the index lacks', () => {
    const missing = unindexedWitness(rows, [], { lifespanMs, selfDid: SELF });
    // Not the artist's reply, not the withdrawn like, not the last minute.
    expect(missing.map((r) => r.rkey)).toEqual(['a', 'b', 'c']);
  });

  it('finds nothing when the index holds those records', () => {
    const indexed = asEvents(rows.filter((r) => ['a', 'b', 'c'].includes(r.rkey)));
    expect(unindexedWitness(rows, indexed, { lifespanMs, selfDid: SELF })).toEqual([]);
    // A record's events are in seconds; the match has to survive the round trip.
    const read = asRecordEvents(rows.filter((r) => ['a', 'b', 'c'].includes(r.rkey)));
    expect(unindexedWitness(rows, read, { lifespanMs, selfDid: SELF })).toEqual([]);
  });

  it('allows the index the last minute before the seal', () => {
    // Only the reply at +8m43s and the like are recent, and neither is checked.
    const recent = rows.filter((r) => r.offMs > lifespanMs - 60_000);
    expect(unindexedWitness(recent, [], { lifespanMs, selfDid: SELF })).toEqual([]);
  });

  it('finds nothing with no log or no lifespan', () => {
    expect(unindexedWitness(null, [], { lifespanMs })).toEqual([]);
    expect(unindexedWitness(rows, [], {})).toEqual([]);
  });

  it('counts the alive window from the log when the index has nothing', () => {
    expect(aliveFigures([], rows, { lifespanMs, selfDid: SELF })).toEqual({
      likes: 1,
      reposts: 1,
      quotes: 0,
      threadPosts: 3,
      participants: 4,
    });
  });

  it('counts a record both sources hold once, and keeps what only the index has', () => {
    const events = [
      ...asEvents(rows.filter((r) => r.rkey === 'a')),
      // Before the panel opened: only the index has it.
      { k: 'quote', did: 'did:plc:six', offMs: 10_000, pre: 1 },
      // After the seal, and the artist's own: neither is the alive window.
      { k: 'reply', did: 'did:plc:seven', offMs: 600_000, pre: 0 },
      { k: 'reply', did: SELF, offMs: 20_000, pre: 1, self: 1 },
    ];
    const fig = aliveFigures(events, rows, { lifespanMs, selfDid: SELF });
    expect(fig).toMatchObject({ quotes: 1, threadPosts: 3, reposts: 1, likes: 1 });
  });
});

describe('counting the log beside the index', () => {
  // Take 47's shape: Constellation had stopped indexing, the log watched it all.
  const SELF = 'did:plc:artist';
  const P = Date.parse('2026-12-11T00:21:25.937Z');
  const lifespanMs = 655_709;
  const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
  const tidAt = (ms) => {
    let n = (BigInt(ms) * 1000n << 10n) | 7n;
    let out = '';
    for (let i = 0; i < 13; i += 1) {
      out = ALPHABET[Number(n & 31n)] + out;
      n >>= 5n;
    }
    return out;
  };
  const row = (k, did, offMs, over = {}) => ({ k, did, offMs, rkey: tidAt(P + offMs), ...over });
  const rows = [
    row('reply', 'did:plc:a', 21_915, { t: 'whoa', h: 'a.test' }),
    row('quote', 'did:plc:a', 57_227),
    row('reply', 'did:plc:b', 151_344),
    row('reply', SELF, 200_000),
    row('like', 'did:plc:c', 300_000, { goneMs: 301_000 }),
    row('like', 'did:plc:d', 653_384),
    row('reply', 'did:plc:e', 700_000), // after the seal
    { k: 'reply', did: 'did:plc:f', offMs: 400_000 }, // no key
  ];
  const asRecord = (r) => ({ kind: r.k, rkey: r.rkey, did: r.did });

  it('adds what the log saw while it was alive and the index lacks, each record once', () => {
    const indexed = [asRecord(rows[0])];
    const { records, added } = withWitnessed(indexed, rows, { lifespanMs });
    // Not the reply already indexed, the withdrawn like, the afterlife or the
    // row with no key. The artist's own is kept, for the index flags it too.
    expect(added.map((r) => r.did)).toEqual(['did:plc:a', 'did:plc:b', SELF, 'did:plc:d']);
    expect(records).toHaveLength(5);
  });

  it('adds nothing to an index that already has the piece', () => {
    const indexed = rows.slice(0, 4).concat(rows[5]).map(asRecord);
    expect(withWitnessed(indexed, rows, { lifespanMs }).added).toEqual([]);
  });

  it('lists the alive rows a record has no event for, the artist’s included', () => {
    const events = [{ k: 'reply', did: 'did:plc:a', offMs: 21_915, pre: 1 }];
    const missing = unrecordedWitness(rows, events, { lifespanMs });
    expect(missing.map((r) => r.offMs)).toEqual([57_227, 151_344, 200_000, 653_384]);
  });

  it('leaves out a row whose key cannot be timed', () => {
    const odd = [{ k: 'like', did: 'did:plc:z', offMs: 10, rkey: 'L1' }];
    expect(unrecordedWitness(odd, [], { lifespanMs })).toEqual([]);
  });

  it('reads an unmeasured piece off its log, the way the reply counted it', () => {
    const { preSeal, events } = logAsMeasurement(rows, { lifespanMs, selfDid: SELF });
    expect(preSeal).toEqual({ likes: 1, reposts: 0, quotes: 1, threadPosts: 3, participants: 4 });
    // Withdrawn rows stay in the log, struck through, not in the events.
    expect(events.some((e) => e.did === 'did:plc:c')).toBe(false);
    expect(events.find((e) => e.did === SELF).self).toBe(1);
    expect(events.find((e) => e.offMs === 700_000).pre).toBe(0);
    expect(events[0]).toMatchObject({ k: 'reply', h: 'a.test', t: 'whoa', pre: 1 });
  });

  it('names the log in the source once', () => {
    expect(sourceWithWitness('constellation.microcosm.blue')).toBe('constellation.microcosm.blue + jetstream');
    expect(sourceWithWitness('constellation.microcosm.blue + jetstream')).toBe(
      'constellation.microcosm.blue + jetstream',
    );
    expect(sourceWithWitness('')).toBe('constellation.microcosm.blue + jetstream');
  });
});
