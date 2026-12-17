// The precompute's firings: when a snapshot is started, finalised or left
// alone, and how the protected set is swapped without ever being empty.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = {
  circle: [],
  protected: [],
  writes: [],
  takenAt: null,
  counts: {},
  pending: [],
};
const fail = { protectedUpsert: false };

vi.mock('./_lib/modDb.js', () => ({
  select: vi.fn(async (table, { select } = {}) => {
    // The newest snapshot's timestamp.
    if (table === 'circle' && select === 'taken_at' && db.takenAt) {
      return [{ taken_at: db.takenAt }];
    }
    // Members still waiting for their follow list.
    if (table === 'circle' && select === 'did,attempts') return db.pending;
    return [];
  }),
  selectAll: vi.fn(async (table, { eq = {} } = {}) =>
    (db[table] || []).filter((r) =>
      Object.entries(eq).every(([k, v]) => r[k] === v),
    ),
  ),
  upsert: vi.fn(async (table, rows) => {
    if (table === 'protected' && fail.protectedUpsert) {
      throw new Error('mod db POST protected failed: 503');
    }
    db.writes.push(table);
    for (const row of rows) {
      const list = (db[table] ||= []);
      const at =
        table === 'protected' ? list.findIndex((r) => r.did === row.did) : -1;
      if (at === -1) list.push({ ...row });
      else list[at] = { ...list[at], ...row };
    }
    return rows.length;
  }),
  del: vi.fn(async (table, { eq = {}, where = {} }) => {
    db.writes.push(`del ${table}`);
    const ids = where.did
      ? where.did
          .slice(4, -1)
          .split(',')
          .map((d) => d.replace(/"/g, ''))
      : null;
    const before = where.added_at ? where.added_at.replace(/^lt\./, '') : null;
    db[table] = db[table].filter(
      (r) =>
        !(
          Object.entries(eq).every(([k, v]) => r[k] === v) &&
          (!ids || ids.includes(r.did)) &&
          (!before || r.added_at < before)
        ),
    );
  }),
  update: vi.fn(async () => {}),
  rpc: vi.fn(async () => 0),
  count: vi.fn(async (table) => db.counts[table] ?? 0),
}));

vi.mock('./_lib/serviceAuth.js', () => ({ authorize: async () => true }));
vi.mock('../src/lib/atproto.js', () => ({
  resolvePds: async () => 'https://pds.test',
}));
// The reads are stubbed; nextAction, which decides each firing, is the real one.
vi.mock('../src/lib/moderation/precompute.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readCircle: async () => ['did:plc:friend', 'did:plc:newfriend'],
  readCurationMembers: async () => new Map([['did:plc:curated', 'on a list']]),
  indexCircleFollows: vi.fn(async () => ({ unreadable: [] })),
}));

const { default: handler } = await import('./mod-precompute.js');
const { select } = await import('./_lib/modDb.js');

function call(query = {}) {
  const res = {
    code: null,
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  return handler({ query, headers: {} }, res).then(() => res);
}
const restart = () => call({ restart: '1' });

beforeEach(() => {
  fail.protectedUpsert = false;
  db.circle = [];
  db.writes = [];
  db.takenAt = null;
  db.counts = {};
  db.pending = [];
  select.mockClear();
  db.protected = [
    { did: 'did:plc:friend', reason: 'you follow them', source: 'derived' },
    { did: 'did:plc:unfollowed', reason: 'you follow them', source: 'derived' },
    { did: 'did:plc:byhand', reason: 'dame said so', source: 'manual' },
  ];
});

describe('starting a snapshot', () => {
  it('writes the new protected set before taking the old one out, then the circle', async () => {
    const res = await restart();
    expect(res.code).toBe(200);
    expect(db.protected.map((r) => r.did).sort()).toEqual([
      'did:plc:byhand',
      'did:plc:curated',
      'did:plc:friend',
      'did:plc:newfriend',
    ]);
    expect(db.writes).toEqual([
      'protected',
      'del protected',
      'del protected',
      'circle',
    ]);
  });

  it('leaves the old set and no new snapshot when the write fails', async () => {
    fail.protectedUpsert = true;
    const res = await restart();
    expect(res.code).toBe(500);
    // Still protected: nobody lost the veto because a write failed.
    expect(db.protected.map((r) => r.did)).toContain('did:plc:friend');
    // And no circle rows, so the next firing starts the snapshot again.
    expect(db.circle).toEqual([]);
  });

  it('keeps an entry added by hand as one, even for someone dame follows', async () => {
    db.protected.push(
      { did: 'did:plc:newfriend', reason: 'dame said so', source: 'manual' },
      // Added in SQL with no source at all: still by hand.
      { did: 'did:plc:curated', reason: 'an old note' },
    );
    await restart();
    expect(
      db.protected.find((r) => r.did === 'did:plc:newfriend'),
    ).toMatchObject({ source: 'manual', reason: 'dame said so' });
    expect(db.protected.find((r) => r.did === 'did:plc:curated')).toEqual({
      did: 'did:plc:curated',
      reason: 'an old note',
    });
  });

  it('drops rows the live watch added before the read, and keeps later ones', async () => {
    db.protected.push(
      {
        did: 'did:plc:listedmonday',
        reason: 'list:Friends',
        source: 'live',
        added_at: '2026-01-01T00:00:00.000Z',
      },
      {
        did: 'did:plc:listedduring',
        reason: 'list:Friends',
        source: 'live',
        added_at: '2999-01-01T00:00:00.000Z',
      },
      // Followed since the last snapshot, and in this one: it becomes derived
      // rather than going with the other live rows.
      {
        did: 'did:plc:newfriend',
        reason: 'you follow them',
        source: 'live',
        added_at: '2026-01-01T00:00:00.000Z',
      },
    );
    await restart();
    const dids = db.protected.map((r) => r.did);
    expect(dids).not.toContain('did:plc:listedmonday');
    expect(dids).toContain('did:plc:listedduring');
    expect(
      db.protected.find((r) => r.did === 'did:plc:newfriend'),
    ).toMatchObject({ source: 'derived' });
  });
});

describe('a snapshot already there', () => {
  const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

  it('is left alone while it is complete and fresh', async () => {
    db.takenAt = daysAgo(2);
    db.counts.vouch = 10;
    expect((await call()).body.state).toBe('idle');
    expect(db.writes).toEqual([]);
  });

  it('is rebuilt once it is older than the maximum age', async () => {
    db.takenAt = daysAgo(8);
    db.counts.vouch = 10;
    await call();
    expect(db.writes).toContain('circle');
  });

  it('is finalised, not rebuilt, while edges wait to be aggregated', async () => {
    db.takenAt = daysAgo(2);
    db.counts.circle_follow = 40;
    expect((await call()).body.state).toBe('finalised');
    expect(db.writes).toEqual([]);
  });

  it('is finalised again while it is fresh, even with no vouches', async () => {
    db.takenAt = daysAgo(0.1);
    expect((await call()).body.state).toBe('finalised');
    expect(db.writes).toEqual([]);
  });

  it('is rebuilt after a day when it came to no vouches', async () => {
    db.takenAt = daysAgo(2);
    await call();
    expect(db.writes).toContain('circle');
  });
});

describe('members still to read', () => {
  it('are taken fewest attempts first, so untried ones are not stuck behind failures', async () => {
    db.takenAt = new Date(Date.now() - 3_600_000).toISOString();
    db.counts.circle = 1;
    db.pending = [{ did: 'did:plc:m', attempts: 0 }];
    expect((await call()).body.state).toBe('collecting');
    const read = select.mock.calls.find(
      ([table, opts]) => table === 'circle' && opts.select === 'did,attempts',
    );
    expect(read[1].order).toMatch(/^attempts\.asc/);
  });
});
