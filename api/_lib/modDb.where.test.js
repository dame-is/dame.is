import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { select, selectAll, del } = await import('./modDb.js');

const urls = [];
beforeEach(() => {
  urls.length = 0;
  vi.stubEnv('SUPABASE_URL', 'https://db.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'key');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      urls.push(new URL(url));
      return { ok: true, status: 200, text: async () => '[]' };
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('an in-list filter', () => {
  it('quotes every value, so a comma or quote in one stays in it', async () => {
    const odd = 'did:plc:a","did:plc:b';
    await select('decision', {
      where: { did: { in: ['did:plc:x', odd, 'back\\slash'] } },
    });
    expect(urls[0].searchParams.get('did')).toBe(
      'in.("did:plc:x","did:plc:a\\",\\"did:plc:b","back\\\\slash")',
    );
  });

  it('works beside other filters on the same read, paged and deleted alike', async () => {
    await selectAll('decision', {
      where: { did: { in: ['did:plc:a'] }, acted_at: 'not.is.null' },
      order: 'did.asc',
    });
    await del('protected', { where: { did: { in: ['did:plc:a'] } } });
    for (const url of urls) {
      expect(url.searchParams.get('did')).toBe('in.("did:plc:a")');
    }
    expect(urls[0].searchParams.get('acted_at')).toBe('not.is.null');
  });

  it('leaves the string forms as they were', async () => {
    await select('decision', {
      where: { did: 'in.(did:plc:a)', band: ['neq.UNKNOWN', 'not.is.null'] },
    });
    expect(urls[0].searchParams.get('did')).toBe('in.(did:plc:a)');
    expect(urls[0].searchParams.getAll('band')).toEqual([
      'neq.UNKNOWN',
      'not.is.null',
    ]);
  });
});
