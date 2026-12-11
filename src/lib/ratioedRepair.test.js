import { describe, it, expect } from 'vitest';
import {
  pieceGaps,
  worthRepairing,
  gapSummary,
  healPiece,
  onlyOnPds,
  takeRuns,
  replayUnwatched,
} from './ratioedRepair.js';

const POSTED = '2026-08-17T00:00:00.000Z';
const postedMs = Date.parse(POSTED);
const SEALED = new Date(postedMs + 900_000).toISOString(); // +15m

/**
 * A record key whose decoded time is `ms`. Every event in this project is timed
 * by its key rather than by any envelope, so a fixture that wants a record to
 * land after the seal has to say so in the key.
 */
const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
function tidAt(ms) {
  let n = (BigInt(ms) * 1000n << 10n) | 42n;
  let out = '';
  for (let i = 0; i < 13; i += 1) {
    out = TID_ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

/** Take 16's shape: sealed, breaker lost, log names nobody, no afterlife. */
const piece = (over = {}) => ({
  $type: 'is.dame.creating.ratioed.piece',
  take: 16,
  subject: 'at://did:plc:me/app.bsky.feed.post/take16',
  postedAt: POSTED,
  sealedAt: SEALED,
  lifespanMs: 900_000,
  measuredAt: SEALED,
  breaker: { handle: 'unknown', likeSurvives: false },
  preSeal: { likes: 0, quotes: 2, reposts: 1, threadPosts: 16, participants: 13 },
  postSeal: { likes: 0, quotes: 0, reposts: 0, threadPosts: 0, participants: 0 },
  events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: '(unresolvable)', pre: 1 }],
  witnessed: [
    { k: 'like', offMs: 895_404, rkey: 'L1', did: 'did:plc:breaker', h: 'ponder.ooo', goneMs: 895_733 },
  ],
  ...over,
});

describe('pieceGaps', () => {
  it('reads what take 16 is missing off the record alone', () => {
    const g = pieceGaps(piece());
    expect(g).toMatchObject({
      breakerUnnamed: true,
      reactionLost: true,
      unnamedRows: 1,
      audienceMissing: true,
      afterlife: true,
      needsAName: false, // the log can name them, so no human is needed
    });
  });

  it('asks for a person only when nothing else can answer', () => {
    const g = pieceGaps(piece({ witnessed: undefined }));
    expect(g.needsAName).toBe(true);
    expect(g.reactionLost).toBe(false);
  });

  it('wants a DID for a breaker recorded by name alone', () => {
    const g = pieceGaps(piece({ breaker: { handle: 'ponder.ooo', likeSurvives: false } }));
    expect(g.breakerNoDid).toBe(true);
    expect(g.breakerUnnamed).toBe(false);
  });

  it('leaves a live piece alone', () => {
    const g = pieceGaps(piece({ sealedAt: undefined }));
    expect(g.sealed).toBe(false);
    expect(worthRepairing(piece({ sealedAt: undefined }))).toBe(false);
  });

  it('finds nothing to do on a record that is already whole', () => {
    const whole = piece({
      breaker: { handle: 'ponder.ooo', did: 'did:plc:breaker', likeSurvives: false, reactionMs: 4596 },
      events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: 'a1.test', pre: 1, fr: 100 }],
    });
    expect(worthRepairing(whole)).toBe(false);
  });
});

describe('healPiece', () => {
  const profiles = {
    'did:plc:a1': { handle: 'musicologyduck.test', followers: 35_049, follows: 1728 },
    'did:plc:breaker': { handle: 'ponder.ooo', followers: 500 },
    'did:plc:after1': { handle: 'latecomer.test', followers: 40 },
  };

  it('names the breaker, times them, and keys them by DID', () => {
    const { value, changes } = healPiece(piece(), { profiles });
    expect(value.breaker).toMatchObject({
      handle: 'ponder.ooo',
      did: 'did:plc:breaker',
      likeSurvives: false,
      reactionMs: 4596,
      reactionRecovered: true,
    });
    expect(changes.join(' ')).toMatch(/named @ponder.ooo/);
  });

  it('fills a row that could not be named, and its audience', () => {
    const { value } = healPiece(piece(), { profiles });
    expect(value.events[0]).toMatchObject({ h: 'musicologyduck.test', fr: 35_049, fo: 1728 });
  });

  it('never replaces a handle or an audience the record already carries', () => {
    const measured = piece({
      events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: 'as.measured', pre: 1, fr: 11 }],
    });
    const { value } = healPiece(measured, { profiles });
    // The handle was read while the piece ran and the count with it. Today's
    // reading of both is a different measurement, not a better one.
    expect(value.events[0].h).toBe('as.measured');
    expect(value.events[0].fr).toBe(11);
  });

  it('replaces the afterlife and keeps the alive window exactly', () => {
    const records = [
      // One reply, ten minutes after the gate. The recorded row from while the
      // piece was alive is not in this read at all — deleted since, or an index
      // that has forgotten it — and it stays on the record regardless.
      { kind: 'reply', did: 'did:plc:after1', rkey: tidAt(postedMs + 900_000 + 600_000) },
    ];
    const { value, changes } = healPiece(piece(), { profiles, records, selfDid: 'did:plc:me' });
    const alive = value.events.filter((e) => e.pre);
    expect(alive).toHaveLength(1);
    expect(alive[0].offMs).toBe(65_202);
    expect(value.preSeal).toEqual(piece().preSeal);
    expect(changes.some((c) => /since the seal/.test(c))).toBe(true);
  });

  it('does nothing to a record with nothing missing', () => {
    const whole = piece({
      breaker: { handle: 'ponder.ooo', did: 'did:plc:breaker', likeSurvives: false, reactionMs: 4596 },
      events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: 'a1.test', pre: 1, fr: 100 }],
    });
    const { changes } = healPiece(whole, { profiles });
    expect(changes).toEqual([]);
  });

  it('takes the reaction time from a replay when nothing was watching', () => {
    const unwatched = piece({
      witnessed: undefined,
      breaker: { handle: 'ponder.ooo', likeSurvives: false },
    });
    const { value, changes } = healPiece(unwatched, {
      profiles,
      breakerDid: 'did:plc:breaker',
      replayLike: { at: postedMs + 880_000, rkey: 'L9' },
    });
    expect(value.breaker).toMatchObject({
      did: 'did:plc:breaker',
      reactionMs: 20_000,
      likeSurvives: false,
      reactionRecovered: true,
    });
    expect(changes.some((c) => /replay/.test(c))).toBe(true);
  });

  it('ignores a replayed like that landed after the gate', () => {
    const unwatched = piece({ witnessed: undefined, breaker: { handle: 'ponder.ooo', likeSurvives: false } });
    const { value } = healPiece(unwatched, {
      profiles,
      replayLike: { at: postedMs + 950_000, rkey: 'L9' },
    });
    expect(value.breaker.reactionMs).toBeUndefined();
  });
});

describe('healPiece — what they said', () => {
  it('writes the text of a post that landed after the seal', () => {
    // The index says a reply exists; only the AppView says what it says. This
    // is the whole of the essay's "reactions no one can see", and a repair that
    // dropped it turned four harvested replies into "(image, no text)".
    const rkey = tidAt(postedMs + 900_000 + 300_000);
    const { value } = healPiece(piece(), {
      profiles: { 'did:plc:late': { handle: 'late.test', followers: 5 } },
      records: [{ kind: 'reply', did: 'did:plc:late', rkey }],
      texts: { [`did:plc:late/${rkey}`]: 'nobody will ever read this' },
      selfDid: 'did:plc:me',
    });
    const after = value.events.find((e) => !e.pre);
    expect(after).toMatchObject({ k: 'reply', h: 'late.test', t: 'nobody will ever read this' });
  });

  it('leaves a row alone when no text came back for it', () => {
    const rkey = tidAt(postedMs + 900_000 + 300_000);
    const { value } = healPiece(piece(), {
      profiles: {},
      records: [{ kind: 'reply', did: 'did:plc:late', rkey }],
      texts: {},
      selfDid: 'did:plc:me',
    });
    expect(value.events.find((e) => !e.pre).t).toBeUndefined();
  });
});

describe('healPiece — what a rebuild must not lose', () => {
  // The afterlife is rebuilt from the index on every repair, which is right:
  // it is the one window that stays readable. But a rebuilt row is only as good
  // as what the network answers today, and two things on the old row are better
  // than that.
  const late = tidAt(postedMs + 900_000 + 300_000);
  const recorded = piece({
    events: [
      { k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: 'a.test', pre: 1, fr: 100 },
      {
        k: 'reply',
        offMs: 1_200_000,
        did: 'did:plc:late',
        h: 'late.test',
        t: 'what they said at the seal',
        fr: 4988,
        fo: 685,
      },
    ],
    postSeal: { likes: 0, quotes: 0, reposts: 0, threadPosts: 1, participants: 1 },
    audienceAt: SEALED,
  });

  it('keeps text the AppView will no longer serve', () => {
    const { value } = healPiece(recorded, {
      profiles: { 'did:plc:late': { handle: 'late.test', followers: 9 } },
      records: [{ kind: 'reply', did: 'did:plc:late', rkey: late }],
      texts: {}, // the author deactivated; nothing comes back
      selfDid: 'did:plc:me',
    });
    expect(value.events.find((e) => !e.pre).t).toBe('what they said at the seal');
  });

  it('keeps the follower count read at the seal, not the one read today', () => {
    const { value } = healPiece(recorded, {
      profiles: { 'did:plc:late': { handle: 'late.test', followers: 9, follows: 3 } },
      records: [{ kind: 'reply', did: 'did:plc:late', rkey: late }],
      texts: {},
      selfDid: 'did:plc:me',
    });
    const after = value.events.find((e) => !e.pre);
    expect(after.fr).toBe(4988);
    expect(after.fo).toBe(685);
  });

  it('takes a fresher text when there is one', () => {
    const { value } = healPiece(recorded, {
      profiles: {},
      records: [{ kind: 'reply', did: 'did:plc:late', rkey: late }],
      texts: { [`did:plc:late/${late}`]: 'read again today' },
      selfDid: 'did:plc:me',
    });
    expect(value.events.find((e) => !e.pre).t).toBe('read again today');
  });
});

describe('healPiece — the like the index still holds', () => {
  // A piece sealed while Constellation lagged is measured with no reaction time
  // and `likeSurvives: false`. The repair fetches the backlinks anyway; it used
  // to use only the afterlife half of that read and hand the breaker question
  // to the replay, which hard-codes "deleted".
  const lagged = piece({
    breaker: { handle: 'ponder.ooo', likeSurvives: false },
    witnessed: [],
    events: [],
  });

  it('recovers the reaction from the index and says the like still stands', () => {
    const likeRkey = tidAt(postedMs + 895_000);
    const { value, changes } = healPiece(lagged, {
      profiles: {},
      records: [{ kind: 'like', did: 'did:plc:breaker', rkey: likeRkey }],
      selfDid: 'did:plc:me',
    });
    expect(value.breaker.likeSurvives).toBe(true);
    expect(value.breaker.reactionRecovered).toBeUndefined();
    expect(value.breaker.reactionMs).toBe(900_000 - 895_000);
    expect(changes.join(' ')).toMatch(/reaction/);
  });

  it('still falls back to the replay when no like survives', () => {
    const { value } = healPiece(lagged, {
      profiles: {},
      records: [{ kind: 'reply', did: 'did:plc:x', rkey: tidAt(postedMs + 100_000) }],
      replayLike: { at: postedMs + 880_000, rkey: 'R1' },
      selfDid: 'did:plc:me',
    });
    expect(value.breaker.likeSurvives).toBe(false);
    expect(value.breaker.reactionRecovered).toBe(true);
  });
});

describe('gapSummary counts what a repair would actually write', () => {
  it('counts a piece whose only gap is an unnamed row', () => {
    // These four rows read as permanently stuck while one of them resolves
    // today: unnamed means nothing could name it AT MEASURE TIME.
    const stuck = piece({
      breaker: { handle: 'ponder.ooo', did: 'did:plc:breaker', likeSurvives: true, reactionMs: 4596 },
      events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: '(unresolvable)', pre: 1, fr: 10 }],
    });
    expect(worthRepairing(stuck)).toBe(true);
    expect(gapSummary([stuck]).fixable).toBe(1);
  });
});

describe('healPiece — audienceAt', () => {
  it('stamps when the afterlife rebuild is what put follower counts on the record', () => {
    const rkey = tidAt(postedMs + 900_000 + 300_000);
    const { value } = healPiece(piece({ events: [] }), {
      profiles: { 'did:plc:late': { handle: 'late.test', followers: 5, follows: 2 } },
      records: [{ kind: 'reply', did: 'did:plc:late', rkey }],
      texts: {},
      selfDid: 'did:plc:me',
      at: '2026-08-18T00:00:00.000Z',
    });
    expect(value.events.some((e) => typeof e.fr === 'number')).toBe(true);
    expect(value.audienceAt).toBe('2026-08-18T00:00:00.000Z');
  });

  it('does not restamp a record that already carries one', () => {
    const { value } = healPiece(piece({ audienceAt: SEALED, events: [] }), {
      profiles: { 'did:plc:late': { handle: 'late.test', followers: 5 } },
      records: [{ kind: 'reply', did: 'did:plc:late', rkey: tidAt(postedMs + 1_200_000) }],
      selfDid: 'did:plc:me',
      at: '2026-08-18T00:00:00.000Z',
    });
    expect(value.audienceAt).toBe(SEALED);
  });
});

describe('onlyOnPds', () => {
  // The bundle's two halves as they stand: the seed has the figures of takes
  // 1–35 and no logs at all, the harvest has the event logs of 1–11.
  const figures = new Set(Array.from({ length: 35 }, (_, i) => `rk${i + 1}`));
  const logs = new Set(Array.from({ length: 11 }, (_, i) => `rk${i + 1}`));
  const row = (take, extra = {}) => [`rk${take}`, { take, ...extra }];
  const live = Object.fromEntries([
    row(3, { events: [{ k: 'like' }] }),
    row(14, { events: [{ k: 'reply' }] }),
    row(20, { events: [{ k: 'reply' }], witnessed: [{ k: 'like' }] }),
    row(30),
    row(38, { events: [{ k: 'like' }] }),
  ]);

  it('names a piece in the seed whose log is on the PDS alone', () => {
    // The case the delete dialog called recoverable: take 14 is in the seed,
    // and its event log has never been anywhere but its record.
    const out = onlyOnPds(live, { figures, logs });
    expect(out.find((u) => u.take === 14)).toMatchObject({
      figures: false,
      events: true,
      witnessed: false,
    });
  });

  it('counts every witnessed log, since no bundle ever holds one', () => {
    const out = onlyOnPds({ rk3: { take: 3, witnessed: [{ k: 'like' }] } }, { figures, logs });
    expect(out).toEqual([{ rkey: 'rk3', take: 3, figures: false, events: false, witnessed: true }]);
  });

  it('leaves out what the bundle can put back', () => {
    const out = onlyOnPds(live, { figures, logs });
    // Take 3's log is in the harvest; take 30 has figures only, and the seed
    // has them.
    expect(out.map((u) => u.take)).toEqual([14, 20, 38]);
  });

  it('marks a piece sealed since the seed as missing its figures too', () => {
    const out = onlyOnPds(live, { figures, logs });
    expect(out.find((u) => u.take === 38)).toMatchObject({ figures: true, events: true });
  });
});

describe('takeRuns', () => {
  it('folds consecutive takes into runs', () => {
    expect(takeRuns([12, 13, 14, 15, 36, 37, 41])).toBe('12–15, 36–37, 41');
  });

  it('sorts, de-duplicates and keeps a lone take as itself', () => {
    expect(takeRuns([9, 1, 2, 2, 3])).toBe('1–3, 9');
    expect(takeRuns([7])).toBe('7');
    expect(takeRuns([])).toBe('');
  });
});

describe('the unwatched start', () => {
  // Take 42's shape: the studio's log began 3m13s in, and two replies had
  // landed before it.
  const WATCHED_FROM = 192_640;
  const late = (over = {}) =>
    piece({
      breaker: { handle: 'ponder.ooo', did: 'did:plc:breaker', likeSurvives: true, reactionMs: 4000 },
      events: [{ k: 'reply', offMs: 65_202, did: 'did:plc:a1', h: 'a1.test', pre: 1, fr: 100 }],
      witnessed: [{ k: 'reply', offMs: 220_670, rkey: 'R3', did: 'did:plc:me', h: 'me.test' }],
      witnessFromMs: WATCHED_FROM,
      ...over,
    });
  const soon = postedMs + 60 * 60_000;

  it('is a gap while Jetstream still holds it, and not after', () => {
    expect(pieceGaps(late(), soon).unwatched).toBe(true);
    expect(worthRepairing(late(), soon)).toBe(true);
    expect(pieceGaps(late(), postedMs + 37 * 3600_000).unwatched).toBe(false);
  });

  it('is not a gap when the log started with the piece', () => {
    expect(pieceGaps(late({ witnessFromMs: 600 }), soon).unwatched).toBe(false);
    // Never watched at all is the whole piece unwatched.
    expect(pieceGaps(late({ witnessFromMs: undefined }), soon).unwatched).toBe(true);
  });

  it('fills the stretch, lowers the start, and leaves the rows already there alone', () => {
    const { value, changes } = healPiece(late(), {
      profiles: { 'did:plc:early1': { handle: 'early.test' } },
      witnessReplay: {
        fromMs: 0,
        rows: [
          { k: 'reply', offMs: 158_300, rkey: 'R1', did: 'did:plc:early1', t: 'first' },
          { k: 'reply', offMs: 159_300, rkey: 'R2', did: 'did:plc:early2' },
          // Seen again by the follow-up replay: no new information.
          { k: 'reply', offMs: 220_670, rkey: 'R3', did: 'did:plc:me' },
        ],
      },
    });
    expect(value.witnessFromMs).toBe(0);
    expect(value.witnessed.map((r) => r.rkey)).toEqual(['R1', 'R2', 'R3']);
    expect(value.witnessed[0]).toMatchObject({ h: 'early.test', t: 'first' });
    expect(value.witnessed[2].h).toBe('me.test');
    expect(changes).toContain('read the first 3m13s back from Jetstream (2 records)');
  });

  it('marks a like the live watch let go by, and lets it end the piece', () => {
    // Cast in the unwatched stretch, deleted after the studio opened: the live
    // watch saw the delete and could not tell whose it was.
    const unnamed = late({
      breaker: { handle: 'unknown', likeSurvives: false },
      witnessed: [],
    });
    const { value, changes } = healPiece(unnamed, {
      witnessReplay: {
        fromMs: 0,
        rows: [{ k: 'like', offMs: 120_000, rkey: 'L1', did: 'did:plc:gone', h: 'gone.test', goneMs: 400_000 }],
      },
    });
    expect(value.witnessed[0]).toMatchObject({ rkey: 'L1', goneMs: 400_000 });
    expect(value.breaker).toMatchObject({
      handle: 'gone.test',
      did: 'did:plc:gone',
      likeSurvives: false,
      reactionRecovered: true,
      reactionMs: 900_000 - 120_000,
    });
    expect(changes.join(' ')).toMatch(/1 taken back/);
  });

  it('keeps nothing from after the seal', () => {
    const { value } = healPiece(late(), {
      witnessReplay: { fromMs: 0, rows: [{ k: 'like', offMs: 900_500, rkey: 'L9', did: 'did:plc:x' }] },
    });
    expect(value.witnessed.map((r) => r.rkey)).toEqual(['R3']);
  });

  describe('replayUnwatched', () => {
    const SUBJECT = 'at://did:plc:me/app.bsky.feed.post/take16';
    const create = (did, rkeyMs, kind = 'reply') => ({
      kind,
      op: 'create',
      did,
      rkey: tidAt(rkeyMs),
      time: new Date(rkeyMs + 300).toISOString(),
    });

    it('scans the stretch, then follows whoever it found to the seal', async () => {
      const calls = [];
      const likeAt = postedMs + 100_000;
      const replay = async (subject, opts) => {
        calls.push({ subject, ...opts });
        if (!opts.dids) {
          return { reachedEnd: true, firstMs: postedMs - 4900, events: [create('did:plc:fan', likeAt, 'like')] };
        }
        return {
          reachedEnd: true,
          events: [
            create('did:plc:fan', likeAt, 'like'),
            { kind: 'like', op: 'delete', did: 'did:plc:fan', rkey: tidAt(likeAt), time: new Date(postedMs + 400_000).toISOString() },
          ],
        };
      };
      const out = await replayUnwatched(late(), undefined, replay);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({ subject: SUBJECT, toMs: postedMs + WATCHED_FROM });
      expect(calls[0].dids).toBeUndefined();
      expect(calls[1]).toMatchObject({ dids: ['did:plc:fan'], toMs: Date.parse(SEALED) });
      expect(out.fromMs).toBe(0);
      expect(out.rows).toHaveLength(1);
      expect(out.rows[0]).toMatchObject({ k: 'like', offMs: 100_000, goneMs: 400_000 });
    });

    it('vouches only for where the stream actually began', async () => {
      const replay = async () => ({ reachedEnd: true, firstMs: postedMs + 30_000, events: [] });
      const out = await replayUnwatched(late(), undefined, replay);
      expect(out).toEqual({ rows: [], fromMs: 30_000 });
    });

    it('writes nothing from a replay that stopped short', async () => {
      const short = async () => ({ reachedEnd: false, firstMs: postedMs, events: [] });
      expect(await replayUnwatched(late(), undefined, short)).toBeNull();

      // Or whose follow-up did: a like cast in the stretch could have been
      // taken back afterwards, and only the follow-up would know.
      const halfway = async (s, opts) =>
        opts.dids
          ? { reachedEnd: false, events: [] }
          : { reachedEnd: true, firstMs: postedMs, events: [create('did:plc:fan', postedMs + 10_000, 'like')] };
      expect(await replayUnwatched(late(), undefined, halfway)).toBeNull();
    });

    it('reads the whole piece in one pass when nothing was ever watching', async () => {
      const calls = [];
      const replay = async (s, opts) => {
        calls.push(opts);
        return { reachedEnd: true, firstMs: postedMs - 5000, events: [create('did:plc:fan', postedMs + 10_000)] };
      };
      const out = await replayUnwatched(late({ witnessFromMs: undefined }), undefined, replay);
      expect(calls).toHaveLength(1);
      expect(calls[0].toMs).toBe(Date.parse(SEALED));
      expect(out.rows).toHaveLength(1);
    });
  });
});

describe('healPiece: what the log saw while it was alive', () => {
  const SELF = 'did:plc:me';
  const at = (off) => tidAt(postedMs + off);
  // Take 46's shape: the index had stopped at the seal, so the record holds
  // zeros and an afterlife, and the log watched every reply arrive.
  const short = (over = {}) =>
    piece({
      breaker: { handle: 'lathrys.at', did: 'did:plc:l', reactionMs: 2019, likeSurvives: true },
      preSeal: { likes: 0, reposts: 0, quotes: 0, threadPosts: 0, participants: 0 },
      events: [{ k: 'like', did: 'did:plc:late', h: 'late.test', offMs: 1_000_000, pre: 0 }],
      witnessFromMs: 0,
      witnessed: [
        { k: 'reply', offMs: 33_594, rkey: at(33_594), did: 'did:plc:k', h: 'k.test', t: 'hi' },
        { k: 'reply', offMs: 53_760, rkey: at(53_760), did: 'did:plc:k', h: 'k.test' },
        { k: 'repost', offMs: 204_025, rkey: at(204_025), did: 'did:plc:s', h: 's.test' },
        { k: 'reply', offMs: 389_611, rkey: at(389_611), did: SELF, h: 'me.test' },
        { k: 'like', offMs: 400_000, rkey: at(400_000), did: 'did:plc:x', goneMs: 401_000 },
        { k: 'like', offMs: 897_981, rkey: at(897_981), did: 'did:plc:l', h: 'lathrys.at' },
      ],
      ...over,
    });

  it('counts the records the alive figures were missing, and puts them in the log', () => {
    const { value, changes } = healPiece(short(), { selfDid: SELF, at: '2026-12-11T01:00:00.000Z' });
    expect(value.preSeal).toEqual({ likes: 1, reposts: 1, quotes: 0, threadPosts: 2, participants: 3 });
    const alive = value.events.filter((e) => e.pre);
    // The artist's reply is in the log, flagged, and in no figure; the
    // withdrawn like is in neither, since the log still shows it struck through.
    expect(alive).toHaveLength(5);
    expect(alive.find((e) => e.did === SELF).self).toBe(1);
    expect(alive.some((e) => e.did === 'did:plc:x')).toBe(false);
    expect(alive.find((e) => e.offMs === 33_594)).toMatchObject({ h: 'k.test', t: 'hi' });
    expect(value.source).toBe('constellation.microcosm.blue + jetstream');
    // Measured already: the date is the measurement's, not this repair's.
    expect(value.measuredAt).toBe(SEALED);
    expect(changes).toContain('counted 4 records from the log that the alive figures were missing');
  });

  it('only ever adds: a figure the log can’t account for stays', () => {
    const { value } = healPiece(
      short({ preSeal: { likes: 0, reposts: 0, quotes: 3, threadPosts: 9, participants: 7 } }),
      { selfDid: SELF },
    );
    expect(value.preSeal).toEqual({ likes: 1, reposts: 1, quotes: 3, threadPosts: 11, participants: 10 });
  });

  it('counts a person once, whatever they did and however the record already had them', () => {
    const had = short({
      preSeal: { likes: 0, reposts: 0, quotes: 0, threadPosts: 1, participants: 1 },
      events: [{ k: 'reply', did: 'did:plc:k', offMs: 33_594, pre: 1 }],
    });
    const { value } = healPiece(had, { selfDid: SELF });
    // k was already a participant; s and l are new.
    expect(value.preSeal).toEqual({ likes: 1, reposts: 1, quotes: 0, threadPosts: 2, participants: 3 });
  });

  it('measures a piece sealed with no measurement at all', () => {
    const bare = short({ preSeal: undefined, postSeal: undefined, events: undefined, measuredAt: undefined, source: undefined });
    const { value } = healPiece(bare, { selfDid: SELF, at: '2026-12-11T01:00:00.000Z', records: [] });
    expect(value.preSeal.participants).toBe(3);
    expect(value.measuredAt).toBe('2026-12-11T01:00:00.000Z');
    expect(value.postSeal).toEqual({ likes: 0, reposts: 0, quotes: 0, threadPosts: 0, participants: 0 });
  });

  it('is a gap the record can be asked about, and one repair closes it', () => {
    expect(pieceGaps(short()).aliveShort).toBe(5);
    expect(worthRepairing(short())).toBe(true);
    const { value } = healPiece(short(), { selfDid: SELF });
    expect(pieceGaps(value).aliveShort).toBe(0);
    expect(healPiece(value, { selfDid: SELF }).changes).toEqual([]);
  });
});
