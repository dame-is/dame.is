// Undo, "undo last" and history, against an in-memory decision log, a stubbed
// Constellation lookup and a fake repo.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const LIST = 'at://did:plc:bot/app.bsky.graph.list/3list';
const PLAN_A = '1c2d3e4f-0000-4000-8000-000000000001';
const PLAN_B = '9e8d7c6b-0000-4000-8000-000000000002';

const db = { plan: [], decision: [], writes: [], reads: [] };

/** Enough of PostgREST's filter grammar for what bulkPlan.js sends. */
function matches(row, { eq = {}, where = {} } = {}) {
  for (const [k, v] of Object.entries(eq)) if (row[k] !== v) return false;
  for (const [k, raw] of Object.entries(where)) {
    for (const v of [raw].flat()) {
      const val = row[k];
      if (v === 'not.is.null' && val == null) return false;
      if (v === 'is.null' && val != null) return false;
      if (v.startsWith('gte.') && !(String(val) >= v.slice(4))) return false;
      if (v.startsWith('lte.') && !(String(val) <= v.slice(4))) return false;
      if (v.startsWith('in.(')) {
        const set = v
          .slice(4, -1)
          .split(',')
          .map((x) => x.replace(/"/g, ''));
        if (!set.includes(val)) return false;
      }
    }
  }
  return true;
}

function query(table, opts = {}) {
  db.reads.push({ table, opts });
  let rows = (db[table] || []).filter((r) => matches(r, opts));
  const [col, dir] = String(opts.order || '')
    .split(',')[0]
    .split('.');
  if (col) {
    rows = [...rows].sort((a, b) =>
      dir === 'desc'
        ? String(b[col]).localeCompare(String(a[col]))
        : String(a[col]).localeCompare(String(b[col])),
    );
  }
  return opts.limit ? rows.slice(0, opts.limit) : rows;
}

vi.mock('./modDb.js', () => ({
  select: vi.fn(async (table, opts) => query(table, opts)),
  selectAll: vi.fn(async (table, opts) => query(table, opts)),
  count: vi.fn(
    async (table, { eq = {}, not_null } = {}) =>
      query(table, { eq, where: not_null ? { [not_null]: 'not.is.null' } : {} })
        .length,
  ),
  update: vi.fn(async () => {}),
  upsert: vi.fn(async (table, rows) => {
    db.writes.push({ table, rows });
    const keys = rows.map((r) => `${r.plan_id}|${r.did}`);
    // Postgres refuses an upsert that names the same row twice.
    if (new Set(keys).size !== keys.length) {
      throw new Error(
        'ON CONFLICT DO UPDATE command cannot affect row a second time',
      );
    }
    for (const row of rows) {
      const list = (db[table] ||= []);
      const at = list.findIndex(
        (r) => r.plan_id === row.plan_id && r.did === row.did,
      );
      if (at === -1) list.push({ ...row });
      else list[at] = { ...list[at], ...row };
    }
    return rows.length;
  }),
}));

const constellation = new Map(); // did -> rkeys; absent means "none"
const graph = {
  rkeysForWrite: vi.fn(async (list, did) => constellation.get(did) ?? []),
  noteUnlisted: vi.fn(),
  noteListed: vi.fn(),
  isListed: vi.fn(() => null),
  graphFacts: vi.fn(async () => null),
};
vi.mock('./graphFacts.js', () => graph);
vi.mock('./listWrite.js', () => ({ listUri: () => LIST }));

const {
  undoPlan,
  lastActedPlan,
  findPlan,
  historyFor,
  applyPlan,
  approveCommand,
  approvedWho,
} = await import('./bulkPlan.js');
const { update } = await import('./modDb.js');

/** The bot's repo: rkey -> subject. */
let repo;
function bot() {
  return {
    session: { did: 'did:plc:bot' },
    com: {
      atproto: {
        repo: {
          listRecords: vi.fn(async () => ({
            data: {
              records: [...repo].map(([rkey, subject]) => ({
                uri: `at://did:plc:bot/app.bsky.graph.listitem/${rkey}`,
                value: { list: LIST, subject },
              })),
            },
          })),
          applyWrites: vi.fn(async ({ writes }) => {
            for (const w of writes) {
              if (!repo.has(w.rkey)) throw new Error('Could not find record');
            }
            for (const w of writes) repo.delete(w.rkey);
          }),
          deleteRecord: vi.fn(async ({ rkey }) => {
            if (!repo.has(rkey)) throw new Error('Could not locate record');
            repo.delete(rkey);
          }),
        },
      },
    },
  };
}

const added = (plan_id, did, acted_at, extra = {}) => ({
  plan_id,
  did,
  band: 'UNKNOWN',
  action: 'list_add',
  acted_at,
  undone_at: null,
  ...extra,
});
const row = (plan_id, did) =>
  db.decision.find((r) => r.plan_id === plan_id && r.did === did);

beforeEach(() => {
  db.plan = [
    { id: PLAN_A, created_at: '2026-10-01T10:00:00Z', note: 'block @a.test' },
    { id: PLAN_B, created_at: '2026-10-01T11:00:00Z', note: 'block @b.test' },
  ];
  db.decision = [];
  db.writes = [];
  db.reads = [];
  constellation.clear();
  repo = new Map();
  for (const fn of Object.values(graph)) fn.mockClear();
});

describe('finding a plan', () => {
  it('asks for the uuid range a code names, not for every plan', async () => {
    expect((await findPlan('9E8D7C6B')).id).toBe(PLAN_B);
    const read = db.reads.at(-1);
    expect(read.opts.limit).toBe(1);
    expect(read.opts.where.id).toEqual([
      'gte.9e8d7c6b-0000-0000-0000-000000000000',
      'lte.9e8d7c6b-ffff-ffff-ffff-ffffffffffff',
    ]);
  });

  it('answers null for something that is not a code, without asking', async () => {
    expect(await findPlan('nope')).toBe(null);
    expect(await findPlan(undefined)).toBe(null);
    expect(db.reads).toEqual([]);
  });
});

describe('undo', () => {
  it('takes one block back off with one lookup, not a walk of the repo', async () => {
    db.decision = [added(PLAN_B, 'did:plc:b', '2026-10-01T11:00:00Z')];
    constellation.set('did:plc:b', ['rk-b']);
    repo.set('rk-b', 'did:plc:b');
    const agent = bot();

    const out = await undoPlan(agent, { id: PLAN_B }, { reason: 'undo that' });

    expect(out).toMatchObject({ ok: true, removed: 1, remaining: 0 });
    expect(agent.com.atproto.repo.listRecords).not.toHaveBeenCalled();
    expect(repo.has('rk-b')).toBe(false);
    expect(row(PLAN_B, 'did:plc:b')).toMatchObject({
      undo_reason: 'undo that',
    });
    expect(row(PLAN_B, 'did:plc:b').undone_at).toBeTruthy();
    expect(graph.noteUnlisted).toHaveBeenCalledWith(LIST, 'did:plc:b');
  });

  it('closes an account that already came off another way, instead of asking again forever', async () => {
    // Blocked, then unblocked by a path that left the decision open.
    db.decision = [added(PLAN_B, 'did:plc:b', '2026-10-01T11:00:00Z')];
    const agent = bot();

    const out = await undoPlan(agent, { id: PLAN_B });

    expect(agent.com.atproto.repo.listRecords).toHaveBeenCalled();
    expect(out).toMatchObject({ removed: 0, remaining: 0, alreadyOff: 1 });
    expect(out.message).toMatch(/already come off/);
    expect(out.message).not.toMatch(/again/);
    expect(row(PLAN_B, 'did:plc:b')).toMatchObject({
      undo_reason: 'already off the list',
    });

    // And "undo last" moves on to the add before it.
    db.decision.push(added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'));
    expect((await lastActedPlan()).id).toBe(PLAN_A);
  });

  it('does not close anyone on the strength of a lookup that found nothing', async () => {
    // Constellation has not indexed the add yet; the repo has it.
    db.decision = [added(PLAN_B, 'did:plc:b', '2026-10-01T11:00:00Z')];
    repo.set('rk-b', 'did:plc:b');
    const out = await undoPlan(bot(), { id: PLAN_B });
    expect(out).toMatchObject({ removed: 1, alreadyOff: 0 });
    expect(repo.size).toBe(0);
  });

  it('takes every copy of an account off and writes its row once', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_A, 'did:plc:c', '2026-10-01T10:00:00Z'),
    ];
    constellation.set('did:plc:a', ['rk-a1', 'rk-a2']);
    constellation.set('did:plc:c', ['rk-c']);
    repo.set('rk-a1', 'did:plc:a');
    repo.set('rk-a2', 'did:plc:a');
    repo.set('rk-c', 'did:plc:c');

    const out = await undoPlan(bot(), { id: PLAN_A });

    expect(out).toMatchObject({ removed: 2, remaining: 0 });
    expect(repo.size).toBe(0);
  });

  it('closes the add another plan made too, since every copy came off', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_B, 'did:plc:a', '2026-10-01T11:00:00Z'),
    ];
    constellation.set('did:plc:a', ['rk-a1', 'rk-a2']);
    repo.set('rk-a1', 'did:plc:a');
    repo.set('rk-a2', 'did:plc:a');

    await undoPlan(bot(), { id: PLAN_A }, { reason: 'undo 1c2d3e4f' });

    expect(repo.size).toBe(0);
    expect(row(PLAN_B, 'did:plc:a')).toMatchObject({
      undo_reason: 'undo 1c2d3e4f',
    });
    // Left open, "undo last" would pick plan B next for someone already gone.
    expect(await lastActedPlan()).toBe(null);
  });

  it('walks the repo once when Constellation cannot answer, not once per account', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_A, 'did:plc:c', '2026-10-01T10:00:00Z'),
    ];
    graph.rkeysForWrite.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    repo.set('rk-a', 'did:plc:a');
    repo.set('rk-c', 'did:plc:c');
    const agent = bot();

    const out = await undoPlan(agent, { id: PLAN_A });

    expect(graph.rkeysForWrite).toHaveBeenCalledWith(LIST, 'did:plc:a', {
      walk: false,
    });
    expect(agent.com.atproto.repo.listRecords).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ removed: 2, remaining: 0 });
  });

  it('gets past a record Constellation still shows after it was deleted', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_A, 'did:plc:c', '2026-10-01T10:00:00Z'),
    ];
    constellation.set('did:plc:a', ['rk-a', 'rk-gone']);
    constellation.set('did:plc:c', ['rk-c']);
    repo.set('rk-a', 'did:plc:a');
    repo.set('rk-c', 'did:plc:c');
    const agent = bot();

    const out = await undoPlan(agent, { id: PLAN_A });

    expect(agent.com.atproto.repo.deleteRecord).toHaveBeenCalled();
    expect(out).toMatchObject({ removed: 2, remaining: 0 });
    expect(repo.size).toBe(0);
  });
});

describe('undo last', () => {
  it('reads one row, newest live add first, and ignores removals and undone adds', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_B, 'did:plc:b', '2026-10-01T11:00:00Z', {
        undone_at: '2026-10-01T12:00:00Z',
      }),
      added(PLAN_B, 'did:plc:x', '2026-10-01T13:00:00Z', {
        action: 'list_remove',
      }),
    ];
    expect((await lastActedPlan()).id).toBe(PLAN_A);
    const read = db.reads.find((r) => r.table === 'decision');
    expect(read.opts).toMatchObject({ limit: 1, order: 'acted_at.desc' });
  });

  it('answers null when nothing is live', async () => {
    expect(await lastActedPlan()).toBe(null);
  });
});

describe('history', () => {
  it('reads the newest few, counts the rest, and fetches their plans in one go', async () => {
    db.decision = [
      added(PLAN_A, 'did:plc:a', '2026-10-01T10:00:00Z'),
      added(PLAN_B, 'did:plc:b', '2026-10-01T11:00:00Z'),
      added(PLAN_B, 'did:plc:c', null),
    ];
    const h = await historyFor(null, { limit: 1 });
    expect(h.total).toBe(2);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({
      did: 'did:plc:b',
      code: '9e8d7c6b',
      plan: { note: 'block @b.test' },
    });
    expect(db.reads.filter((r) => r.table === 'plan')).toHaveLength(1);
  });
});

describe('approving the likers of a scan', () => {
  const PLAN_C = '75aa8c97-0000-4000-8000-000000000003';
  const FOUR = ['UNKNOWN', 'PERIPHERAL', 'NOTABLE', 'CONNECTED'];
  const POST = 'at://did:plc:author/app.bsky.feed.post/3abc';
  const writer = () => ({
    session: { did: 'did:plc:bot' },
    com: {
      atproto: {
        repo: {
          applyWrites: vi.fn(async ({ writes }) => ({
            data: {
              results: writes.map((_, i) => ({
                uri: `at://did:plc:bot/app.bsky.graph.listitem/rk${i}`,
              })),
            },
          })),
        },
      },
    },
  });
  const scanned = (n, kind) =>
    Array.from({ length: n }, (_, i) => ({
      plan_id: PLAN_C,
      did: `did:plc:${kind}${String(i).padStart(4, '0')}`,
      band: 'UNKNOWN',
      acted_at: null,
      engaged: [kind],
      already_listed: false,
    }));

  it('adds only likers, offers the rest in the short form, and records likers only', async () => {
    db.decision = [...scanned(501, 'like'), ...scanned(3, 'repost')];
    const plan = {
      id: PLAN_C,
      approved_at: null,
      approved_bands: null,
      totals: { kind: 'everyone', uri: POST },
    };

    const out = await applyPlan(writer(), plan, FOUR, { kinds: ['likers'] });

    expect(out).toMatchObject({
      added: 500,
      remaining: 1,
      next: 'approve 75aa8c97 likers',
      summary: 'Added 500 to the list. 1 left.',
    });
    expect(out.message).toBe(
      'Added 500 to the list. 1 left. Send "approve 75aa8c97 likers" again to continue.',
    );
    expect(
      db.decision.filter((r) => r.engaged.includes('repost') && r.acted_at),
    ).toEqual([]);
    expect(update).toHaveBeenLastCalledWith(
      'plan',
      { eq: { id: PLAN_C } },
      expect.objectContaining({
        approved_bands: FOUR,
        totals: { kind: 'everyone', uri: POST, approved_who: ['likers'] },
      }),
    );
  });

  it('offers nothing to continue when nothing is left', async () => {
    db.decision = scanned(3, 'like');
    const out = await applyPlan(
      writer(),
      { id: PLAN_C, totals: { kind: 'everyone' } },
      FOUR,
      { kinds: ['likers'] },
    );
    expect(out).toMatchObject({ added: 3, remaining: 0, next: null });
    expect(out.message).toBe('Added 3 to the list.');
  });

  it('leaves the totals alone when the plan was read without them', async () => {
    db.decision = scanned(2, 'like');
    await applyPlan(writer(), { id: PLAN_C }, FOUR, { kinds: ['likers'] });
    expect(update.mock.lastCall[2]).not.toHaveProperty('totals');
  });
});

describe('the command that continues an approval', () => {
  it('names the kind alone when every band is in it', () => {
    expect(
      approveCommand(
        '75aa8c97',
        ['UNKNOWN', 'PERIPHERAL', 'NOTABLE', 'CONNECTED'],
        ['likers'],
      ),
    ).toBe('approve 75aa8c97 likers');
  });

  it('keeps the bands when they narrow it, and when there is no kind', () => {
    expect(approveCommand('75aa8c97', ['UNKNOWN'], ['likers'])).toBe(
      'approve 75aa8c97 UNKNOWN,likers',
    );
    expect(approveCommand('75aa8c97', ['UNKNOWN', 'PERIPHERAL'])).toBe(
      'approve 75aa8c97 UNKNOWN,PERIPHERAL',
    );
  });
});

describe('what the approvals of a plan covered', () => {
  const approved = (who) => ({
    approved_bands: ['UNKNOWN'],
    totals: { approved_who: who },
  });

  it('starts from the first approval, and a cancelled plan counts as unapproved', () => {
    expect(approvedWho({ totals: {} }, ['likers'])).toEqual(['likers']);
    expect(approvedWho({ approved_bands: [], totals: {} }, null)).toEqual([
      'everyone',
    ]);
  });

  it('grows, and a narrow approval never hides a wide one', () => {
    expect(approvedWho(approved(['likers']), ['reposters'])).toEqual([
      'likers',
      'reposters',
    ]);
    expect(approvedWho(approved(['likers']), null)).toEqual(['everyone']);
    expect(approvedWho(approved(['everyone']), ['likers'])).toEqual([
      'everyone',
    ]);
  });

  it('claims nothing about a plan approved before this was recorded', () => {
    expect(
      approvedWho(
        { approved_bands: ['UNKNOWN'], totals: { kind: 'everyone' } },
        ['likers'],
      ),
    ).toBe(null);
  });
});
