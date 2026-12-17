import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The values of an `in.(...)` filter as PostgREST reads them: a quoted value
 * runs to its closing quote, and a backslash keeps the next character.
 */
function inValues(filter) {
  const body = filter.slice('in.('.length, -1);
  const out = [];
  let i = 0;
  while (i < body.length) {
    let value = '';
    if (body[i] === '"') {
      for (i += 1; body[i] !== '"'; i += 1) {
        if (body[i] === '\\') i += 1;
        value += body[i];
      }
      i += 1;
    } else {
      for (; i < body.length && body[i] !== ','; i += 1) value += body[i];
    }
    out.push(value);
    i += 1; // the comma
  }
  return out;
}

const decisions = [];
vi.mock('./modDb.js', () => ({
  selectAll: vi.fn(async (table, { eq = {}, where = {} }) =>
    decisions.filter(
      (r) =>
        r.action === eq.action &&
        (!eq.plan_id || r.plan_id === eq.plan_id) &&
        inValues(where.did).includes(r.did) &&
        r.acted_at &&
        !r.undone_at,
    ),
  ),
  upsert: vi.fn(async (table, rows) => {
    for (const row of rows) {
      const at = decisions.findIndex(
        (r) => r.plan_id === row.plan_id && r.did === row.did,
      );
      decisions[at] = { ...decisions[at], ...row };
    }
    return rows.length;
  }),
}));

const { closeAdds } = await import('./closeAdds.js');

const add = (did) => ({
  plan_id: 'plan-1',
  did,
  band: 'UNKNOWN',
  action: 'list_add',
  acted_at: '2026-10-01T10:00:00.000Z',
  undone_at: null,
});

beforeEach(() => {
  decisions.length = 0;
});

describe('closing adds', () => {
  it('closes exactly the accounts named, whatever their text holds', async () => {
    // A value holding quote, comma, quote would read as two values in an
    // in.(...) string, and close two accounts nobody named.
    const odd = 'did:plc:a","did:plc:b';
    decisions.push(add('did:plc:a'), add('did:plc:b'), add(odd));
    expect(await closeAdds([odd], 'undo')).toBe(1);
    expect(decisions.filter((r) => !r.undone_at).map((r) => r.did)).toEqual([
      'did:plc:a',
      'did:plc:b',
    ]);
  });

  it('keeps every column of the row it closes', async () => {
    decisions.push(add('did:plc:a'));
    await closeAdds('did:plc:a', 'unblocked');
    expect(decisions[0]).toMatchObject({
      band: 'UNKNOWN',
      action: 'list_add',
      acted_at: '2026-10-01T10:00:00.000Z',
      undo_reason: 'unblocked',
    });
    expect(decisions[0].undone_at).toBeTruthy();
  });

  it('closes only the plan it is given, when another add still holds them', async () => {
    decisions.push(add('did:plc:a'), {
      ...add('did:plc:a'),
      plan_id: 'plan-2',
    });
    expect(await closeAdds('did:plc:a', 'undo', { plan: 'plan-2' })).toBe(1);
    expect(decisions.map((r) => [r.plan_id, Boolean(r.undone_at)])).toEqual([
      ['plan-1', false],
      ['plan-2', true],
    ]);
  });
});
