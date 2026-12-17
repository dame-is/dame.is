// The store behind approvals that carry on by themselves, against an
// in-memory mod.continuation.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const rows = [];
const byPlan =
  (eq = {}) =>
  (r) =>
    !eq.plan_id || r.plan_id === eq.plan_id;
vi.mock('./modDb.js', () => ({
  select: vi.fn(async (table, { eq, where = {}, order, limit } = {}) => {
    let out = rows.filter(byPlan(eq));
    if (where.next_at) {
      const until = where.next_at.replace(/^lte\./, '');
      out = out.filter((r) => r.next_at <= until);
    }
    if (order === 'next_at.asc') {
      out = [...out].sort((a, b) => a.next_at.localeCompare(b.next_at));
    }
    return limit ? out.slice(0, limit) : out;
  }),
  upsert: vi.fn(async (table, list) => {
    for (const row of list) {
      const i = rows.findIndex((r) => r.plan_id === row.plan_id);
      if (i === -1) rows.push({ ...row });
      else rows[i] = { ...rows[i], ...row };
    }
    return list.length;
  }),
  update: vi.fn(async (table, { eq }, patch) => {
    for (const r of rows.filter(byPlan(eq))) Object.assign(r, patch);
  }),
  del: vi.fn(async (table, { eq }) => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (byPlan(eq)(rows[i])) rows.splice(i, 1);
    }
  }),
}));

const {
  continueLater,
  continuationFor,
  dueContinuation,
  retryLater,
  stopContinuation,
  RATE_LIMIT_WAIT_MS,
  RETRY_WAIT_MS,
  MAX_FAILURES,
} = await import('./continuation.js');

const PLAN = '1c2d3e4f-0000-4000-8000-000000000000';
const T0 = Date.parse('2026-11-17T20:00:00.000Z');

beforeEach(() => {
  rows.length = 0;
});

describe('a carried-on approval', () => {
  it('is due at once, and an hour later after the write limit', async () => {
    await continueLater(
      {
        planId: PLAN,
        convoId: 'c1',
        command: 'approve 1c2d3e4f likers',
        added: 500,
      },
      { now: T0 },
    );
    expect(await dueContinuation({ now: T0 })).toMatchObject({
      plan_id: PLAN,
      convo_id: 'c1',
      command: 'approve 1c2d3e4f likers',
      added: 500,
    });

    await continueLater(
      {
        planId: PLAN,
        convoId: 'c1',
        command: 'approve 1c2d3e4f likers',
        added: 442,
        rateLimited: true,
      },
      { now: T0 },
    );
    expect(await dueContinuation({ now: T0 })).toBe(null);
    expect(
      await dueContinuation({ now: T0 + RATE_LIMIT_WAIT_MS }),
    ).toMatchObject({ added: 942 });
    expect(await continuationFor(PLAN)).toMatchObject({ added: 942 });
  });

  it('waits after a failed batch and gives up after a few in a row', async () => {
    await continueLater(
      { planId: PLAN, convoId: 'c1', command: 'approve 1c2d3e4f UNKNOWN' },
      { now: T0 },
    );
    for (let i = 1; i < MAX_FAILURES; i += 1) {
      expect(await retryLater(PLAN, { now: T0 })).toEqual({ gaveUp: false });
      expect(await dueContinuation({ now: T0 })).toBe(null);
      expect(await dueContinuation({ now: T0 + RETRY_WAIT_MS })).not.toBe(null);
    }
    expect(await retryLater(PLAN, { now: T0 })).toEqual({ gaveUp: true });
    expect(await dueContinuation({ now: T0 + 10 * RETRY_WAIT_MS })).toBe(null);
  });

  it('is not written back after a stop when only a stored one may move on', async () => {
    await continueLater(
      { planId: PLAN, convoId: 'c1', command: 'approve 1c2d3e4f UNKNOWN' },
      { now: T0 },
    );
    expect(
      await continueLater(
        { planId: PLAN, convoId: 'c1', command: 'x', added: 500 },
        { now: T0, onlyIfStored: true },
      ),
    ).toBe(true);
    expect((await continuationFor(PLAN)).added).toBe(500);
    await stopContinuation(PLAN);
    expect(
      await continueLater(
        { planId: PLAN, convoId: 'c1', command: 'x', added: 500 },
        { now: T0, onlyIfStored: true },
      ),
    ).toBe(false);
    expect(await continuationFor(PLAN)).toBe(null);
  });

  it('is gone once stopped', async () => {
    await continueLater(
      { planId: PLAN, convoId: 'c1', command: 'approve 1c2d3e4f UNKNOWN' },
      { now: T0 },
    );
    await stopContinuation(PLAN);
    expect(await dueContinuation({ now: T0 })).toBe(null);
    expect(await continuationFor(PLAN)).toBe(null);
  });
});
