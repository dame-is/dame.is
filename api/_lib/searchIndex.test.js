import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ai', () => ({
  embedMany: vi.fn(async ({ values }) => ({ embeddings: values.map((_, i) => [0.1, -0.2, i / 1000]) })),
  embed: vi.fn(async () => ({ embedding: [0.123456789, 0, -1] })),
  rerank: vi.fn(),
  gateway: { reranking: (id) => id },
}));
vi.mock('../../src/lib/atproto.js', () => ({ resolvePds: vi.fn(async () => 'https://pds.test') }));

const { embed, embedMany, rerank } = await import('ai');
const { queryText, normalizeQuery, vectorLiteral, syncSearchIndex, searchSite } = await import('./searchIndex.js');

const DID = 'did:plc:gq4fo3u6tqzzdkjlwzpb23tj';
const uri = (collection, rkey) => `at://${DID}/${collection}/${rkey}`;

describe('queries', () => {
  it('takes Dame out of the question', () => {
    expect(queryText('What does Dame think about decentralization?')).toBe('decentralization?');
    expect(queryText("dame's favorite moths")).toBe('favorite moths');
    expect(queryText('dame.is')).toBe('dame.is');
    expect(queryText('  remote   work ')).toBe('remote work');
  });

  it('caps and tidies what reaches the API', () => {
    expect(normalizeQuery(['x'])).toBe('');
    expect(normalizeQuery('a'.repeat(500))).toHaveLength(200);
  });

  it('writes vectors in pgvector text form, rounded', () => {
    expect(vectorLiteral([0.123456789, -0.5, 1e-9])).toBe('[0.123457,-0.5,0]');
  });
});

// Two stand-in sources: the sync only needs a collection and a build().
const source = (collection) => ({
  collection,
  build: async (records) =>
    records.map((r) =>
      r.value.hidden ? null : { kind: 'posting', title: '', text: r.value.text, document: r.value.text, meta: { path: '/x' } },
    ),
});
const POSTS = 'test.posts';
const NOTES = 'test.notes';
const SOURCES = [source(NOTES), source(POSTS)];

// An in-memory PDS and database that behave like the real ones: listRecords
// pages newest first with the last rkey as the cursor, and the dameis_*
// functions do what docs/sql/search-index.sql does.
function world(repos) {
  const repo = new Map(
    Object.entries(repos).map(([collection, rkeys]) => [
      collection,
      new Map(rkeys.map((k) => [k, { cid: `c-${k}`, value: { text: `${collection} ${k}` } }])),
    ]),
  );
  const db = new Map();
  const state = { value: {} };
  const calls = [];
  const fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(url);
    const json = (body, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    });
    if (u.host === 'pds.test') {
      const collection = u.searchParams.get('collection');
      const cursor = u.searchParams.get('cursor');
      const records = repo.get(collection) || new Map();
      const keys = [...records.keys()].sort().reverse().filter((k) => !cursor || k < cursor);
      const page = keys.slice(0, Number(u.searchParams.get('limit')));
      return json({
        records: page.map((k) => ({ uri: uri(collection, k), cid: records.get(k).cid, value: records.get(k).value })),
        cursor: page.length ? page.at(-1) : undefined,
      });
    }
    const fn = u.pathname.split('/').pop();
    const args = JSON.parse(init.body || '{}');
    calls.push(fn);
    if (fn === 'dameis_sync_state_get') return json({ ...state.value, indexed: db.size });
    if (fn === 'dameis_sync_state_put') {
      state.value = args.new_state;
      return json(undefined, 204);
    }
    if (fn === 'dameis_search_reconcile') {
      let deleted = 0;
      for (const [id, row] of [...db]) {
        const k = row.rkey;
        if (row.collection === args.coll && k >= args.lo && (args.hi === null || k < args.hi) && !(k in args.seen)) {
          db.delete(id);
          deleted++;
        }
      }
      const stale = Object.entries(args.seen)
        .filter(([k, cid]) => db.get(`${args.coll} ${k}`)?.cid !== cid)
        .map(([k]) => k);
      return json({ stale, deleted });
    }
    if (fn === 'dameis_search_upsert') {
      for (const row of args.items) db.set(`${row.collection} ${row.rkey}`, row);
      return json(args.items.length);
    }
    throw new Error(`unexpected ${url}`);
  });
  return { repo, db, state, calls, fetch };
}

const keys = (n, prefix = 'k') => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);
const sync = (opts = {}) => syncSearchIndex({ sources: SOURCES, ...opts });

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://db.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  embedMany.mockClear();
  rerank.mockReset();
});

describe('syncSearchIndex', () => {
  it('indexes every collection from the top and marks each pass done', async () => {
    const w = world({ [POSTS]: keys(250), [NOTES]: keys(3, 'n') });
    vi.stubGlobal('fetch', w.fetch);
    const report = await sync();
    // Each collection ends on an empty page: 4 for the posts, 2 for the notes.
    expect(report).toMatchObject({ pages: 6, queued: 253, stored: 253, embedded: 253, finished: true });
    expect(w.db.size).toBe(253);
    expect(w.db.get(`${POSTS} k0007`)).toMatchObject({ cid: 'c-k0007', kind: 'posting', text: `${POSTS} k0007` });
    expect(w.state.value.sweeps[POSTS]).toMatchObject({ cursor: null, sweptAt: expect.any(String) });
    expect(w.state.value.sweeps[NOTES]).toMatchObject({ cursor: null, sweptAt: expect.any(String) });
  });

  it('keeps a row with no words or vector for a record that should not be found', async () => {
    const w = world({ [NOTES]: ['n1'] });
    w.repo.get(NOTES).get('n1').value.hidden = true;
    vi.stubGlobal('fetch', w.fetch);
    const report = await sync();
    expect(report).toMatchObject({ queued: 1, embedded: 0 });
    expect(w.db.get(`${NOTES} n1`)).toMatchObject({ kind: 'hidden', text: '', embedding: null });
  });

  it('picks up new records at once, and finds a deleted old one when the slow pass is due', async () => {
    const w = world({ [POSTS]: keys(250) });
    vi.stubGlobal('fetch', w.fetch);
    let t = Date.parse('2026-01-01T00:00:00Z');
    const now = () => t;
    await sync({ now });

    w.repo.get(POSTS).set('k9999', { cid: 'c-new', value: { text: 'brand new' } });
    w.repo.get(POSTS).delete('k0003');
    t += 60 * 60 * 1000;
    const soon = await sync({ now });
    expect(w.db.has(`${POSTS} k9999`)).toBe(true);
    expect(w.db.has(`${POSTS} k0003`)).toBe(true);
    // The top page of each collection, and nothing more.
    expect(soon).toMatchObject({ pages: 2, queued: 1, deleted: 0 });

    t += 6 * 60 * 60 * 1000;
    const later = await sync({ now });
    expect(w.db.has(`${POSTS} k0003`)).toBe(false);
    expect(later).toMatchObject({ queued: 0, deleted: 1, finished: true });
  });

  it('backfills across runs, resuming each slow pass where it stopped', async () => {
    const w = world({ [POSTS]: keys(450) });
    vi.stubGlobal('fetch', w.fetch);
    const first = await sync({ maxNew: 150 });
    expect(first).toMatchObject({ queued: 200, finished: true });
    expect(first.sweeps[POSTS].cursor).toBe('k0250');

    const second = await sync({ maxNew: 150 });
    expect(second.queued).toBe(200);
    expect(second.sweeps[POSTS].cursor).toBe('k0050');

    const third = await sync({ maxNew: 150 });
    expect(third).toMatchObject({ queued: 50 });
    expect(third.sweeps[POSTS]).toMatchObject({ cursor: null, sweptAt: expect.any(String) });
    expect(w.db.size).toBe(450);
  });

  it('does not move a slow pass on when it runs out of time before storing everything', async () => {
    const w = world({ [POSTS]: keys(600) });
    vi.stubGlobal('fetch', w.fetch);
    w.state.value = { sweeps: { [POSTS]: { cursor: 'k0200' } } };
    // Three groups to store, two at a time; the first embedding call takes
    // longer than the whole run may, so the third group never starts.
    let t = 0;
    const slow = embedMany.getMockImplementation();
    embedMany.mockImplementationOnce(async (args) => {
      t += 300_000;
      return slow(args);
    });
    const report = await sync({ sources: [source(POSTS)], now: () => t });
    expect(report.finished).toBe(false);
    expect(report.stored).toBeLessThan(report.queued);
    expect(w.state.value.sweeps[POSTS].cursor).toBe('k0200');
  });

  it('stops rather than reconcile against a cursor it does not understand', async () => {
    const w = world({ [POSTS]: keys(150) });
    const real = w.fetch.getMockImplementation();
    w.fetch.mockImplementation(async (url, init) => {
      const res = await real(url, init);
      if (!String(url).startsWith('https://pds.test')) return res;
      const body = await res.json();
      return { ...res, json: async () => ({ ...body, cursor: body.cursor && 'opaque-token' }) };
    });
    vi.stubGlobal('fetch', w.fetch);
    await expect(sync({ sources: [source(POSTS)] })).rejects.toThrow(/unexpected listRecords cursor/);
    expect(w.calls).not.toContain('dameis_search_reconcile');
  });
});

describe('searchSite', () => {
  const row = (rkey, extra = {}) => ({
    collection: POSTS,
    rkey,
    kind: 'posting',
    created_at: `2025-01-0${rkey.length}T00:00:00Z`,
    title: '',
    text: `text ${rkey}`,
    reply: false,
    meta: { path: `/posting/${rkey}` },
    similarity: 0.5,
    keyword: false,
    ...extra,
  });

  function db(rows, { capped = false } = {}) {
    const calls = [];
    const fetch = vi.fn(async (url, init) => {
      const fn = new URL(url).pathname.split('/').pop();
      const args = JSON.parse(init.body);
      calls.push([fn, args]);
      const body = fn === 'dameis_search' ? rows : fn === 'dameis_rerank_take' ? !capped : null;
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    });
    vi.stubGlobal('fetch', fetch);
    return calls;
  }

  it('embeds the query without Dame in it and passes the filters on', async () => {
    const calls = db([]);
    await searchSite('what does dame think about moths', { kinds: ['mothing'], replies: false });
    expect(embed).toHaveBeenCalledWith(expect.objectContaining({ value: 'moths' }));
    expect(calls[0]).toEqual([
      'dameis_search',
      expect.objectContaining({ query_text: 'moths', kinds: ['mothing'], include_replies: false }),
    ]);
  });

  it('orders by the reranker and drops what it scores below the floor', async () => {
    db([row('a'), row('bb'), row('ccc')]);
    rerank.mockResolvedValue({
      ranking: [
        { originalIndex: 2, score: 0.8 },
        { originalIndex: 0, score: 0.3 },
        { originalIndex: 1, score: 0.05 },
      ],
    });
    const { results, reranked } = await searchSite('moths');
    expect(reranked).toBe(true);
    expect(results.map((r) => r.uri)).toEqual([uri(POSTS, 'ccc'), uri(POSTS, 'a')]);
    expect(results[0]).toEqual({
      kind: 'posting',
      uri: uri(POSTS, 'ccc'),
      path: '/posting/ccc',
      title: '',
      text: 'text ccc',
      createdAt: '2025-01-03T00:00:00Z',
      reply: false,
      meta: {},
      score: 0.8,
    });
  });

  it('keeps close named things the reranker underrates once the kinds are chosen', async () => {
    const moth = (rkey, similarity) => row(rkey, { kind: 'mothing', title: rkey, text: 'Latin', similarity });
    const rows = [moth('a', 0.5), moth('bb', 0.55), moth('ccc', 0.3), row('dddd', { similarity: 0.6 })];
    const ranking = { ranking: [0.06, 0.05, 0.04, 0.05].map((score, originalIndex) => ({ originalIndex, score })) };
    db(rows);
    rerank.mockResolvedValue(ranking);
    expect((await searchSite('moths')).results).toEqual([]);

    db(rows);
    rerank.mockResolvedValue(ranking);
    const { results } = await searchSite('moths', { kinds: ['mothing', 'posting'] });
    expect(results.map((r) => r.title)).toEqual(['bb', 'a']);
  });

  it('falls back to its own ordering when the reranker fails or the day’s cap is spent', async () => {
    const rows = [row('a', { similarity: 0.42 }), row('bb', { similarity: 0.3, keyword: true }), row('ccc', { similarity: 0.2 })];
    db(rows);
    rerank.mockRejectedValue(new Error('down'));
    const failed = await searchSite('moths');
    expect(failed.reranked).toBe(false);
    expect(failed.results.map((r) => r.text)).toEqual(['text a', 'text bb']);

    db(rows, { capped: true });
    const capped = await searchSite('moths');
    expect(rerank).toHaveBeenCalledTimes(1);
    expect(capped.results).toHaveLength(2);
  });

  it('shows the same thing once with a count, sorts newest first on request, and skips results with nowhere to go', async () => {
    db([
      row('a', { kind: 'listening', title: 'Song', text: 'Artist', created_at: '2025-01-01T00:00:00Z' }),
      row('b', { kind: 'listening', title: 'song', text: 'artist', created_at: '2025-05-01T00:00:00Z' }),
      row('c', { created_at: '2025-03-01T00:00:00Z' }),
      row('d', { meta: {} }),
    ]);
    rerank.mockResolvedValue({
      ranking: [0.9, 0.5, 0.7, 0.9].map((score, originalIndex) => ({ originalIndex, score })),
    });
    const { results } = await searchSite('song', { sort: 'new' });
    expect(results.map((r) => [r.path, r.count])).toEqual([
      ['/posting/b', 2],
      ['/posting/c', undefined],
    ]);
  });
});
