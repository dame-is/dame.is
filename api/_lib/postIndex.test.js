import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ai', () => ({
  embedMany: vi.fn(async ({ values }) => ({ embeddings: values.map((_, i) => [0.1, -0.2, i / 1000]) })),
  embed: vi.fn(async () => ({ embedding: [0.123456789, 0, -1] })),
}));
vi.mock('../../src/lib/atproto.js', () => ({ resolvePds: vi.fn(async () => 'https://pds.test') }));

const { embed, embedMany } = await import('ai');
const { postDocument, queryText, normalizeQuery, vectorLiteral, displayText, syncPostIndex, searchPosts } =
  await import('./postIndex.js');

const DID = 'did:plc:gq4fo3u6tqzzdkjlwzpb23tj';
const uri = (rkey, did = DID) => `at://${did}/app.bsky.feed.post/${rkey}`;

describe('postDocument', () => {
  it('joins the post, its link and alt text, and what it replies to and quotes', () => {
    const record = {
      text: 'agreed, and the moths came too',
      reply: { parent: { uri: uri('p1', 'did:plc:them') }, root: { uri: uri('p1', 'did:plc:them') } },
      embed: {
        $type: 'app.bsky.embed.recordWithMedia',
        record: { record: { uri: uri('q1', 'did:plc:other') } },
        media: { $type: 'app.bsky.embed.images', images: [{ alt: 'a rosy maple moth' }, { alt: '' }] },
      },
    };
    const context = new Map([
      [uri('p1', 'did:plc:them'), { handle: 'them.test', text: 'porch light   season\nis back' }],
      [uri('q1', 'did:plc:other'), { handle: 'other.test', text: 'look at this' }],
    ]);
    expect(postDocument(record, context)).toBe(
      [
        'agreed, and the moths came too',
        '[image: a rosy maple moth]',
        'In reply to @them.test: porch light season is back',
        'Quoting @other.test: look at this',
      ].join('\n'),
    );
  });

  it('includes a link card and clips long context at a word', () => {
    const record = {
      text: '',
      reply: { parent: { uri: uri('p2', 'did:plc:them') } },
      embed: { $type: 'app.bsky.embed.external', external: { title: 'A page', description: 'about things' } },
    };
    const long = 'word '.repeat(200);
    const doc = postDocument(record, new Map([[uri('p2', 'did:plc:them'), { handle: 'them.test', text: long }]]));
    const [link, reply] = doc.split('\n');
    expect(link).toBe('[link: A page. about things]');
    expect(reply.endsWith('word…')).toBe(true);
    expect(reply.length).toBeLessThanOrEqual('In reply to @them.test: '.length + 401);
  });

  it('is empty for a post with nothing to embed', () => {
    expect(postDocument({ text: '  ', embed: { $type: 'app.bsky.embed.images', images: [{ alt: '' }] } })).toBe('');
  });

  it('shows alt text when a post has no text of its own', () => {
    expect(displayText({ text: '', embed: { $type: 'app.bsky.embed.images', images: [{ alt: 'a moth' }] } })).toBe(
      'a moth',
    );
    expect(displayText({ text: 'hi\u0000 there' })).toBe('hi there');
  });
});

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

// An in-memory PDS and database that behave like the real ones: listRecords
// pages newest first with the last rkey as the cursor, and the dameis_*
// functions do what docs/sql/post-search.sql does.
function world(rkeys) {
  const repo = new Map(rkeys.map((k) => [k, { cid: `c-${k}`, value: { text: `post ${k}`, createdAt: '2025-01-01T00:00:00Z' } }]));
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
      const cursor = u.searchParams.get('cursor');
      const keys = [...repo.keys()].sort().reverse().filter((k) => !cursor || k < cursor);
      const page = keys.slice(0, Number(u.searchParams.get('limit')));
      return json({
        records: page.map((k) => ({ uri: uri(k), cid: repo.get(k).cid, value: repo.get(k).value })),
        cursor: page.length ? page.at(-1) : undefined,
      });
    }
    if (u.host === 'public.api.bsky.app') return json({ posts: [] });
    const fn = u.pathname.split('/').pop();
    const args = JSON.parse(init.body || '{}');
    calls.push(fn);
    if (fn === 'dameis_sync_state_get') return json({ ...state.value, indexed: db.size });
    if (fn === 'dameis_sync_state_put') {
      state.value = args.new_state;
      return json(undefined, 204);
    }
    if (fn === 'dameis_post_index_reconcile') {
      let deleted = 0;
      for (const k of [...db.keys()]) {
        if (k >= args.lo && (args.hi === null || k < args.hi) && !(k in args.seen)) {
          db.delete(k);
          deleted++;
        }
      }
      const stale = Object.entries(args.seen)
        .filter(([k, cid]) => db.get(k)?.cid !== cid)
        .map(([k]) => k);
      return json({ stale, deleted });
    }
    if (fn === 'dameis_post_index_upsert') {
      for (const row of args.posts) db.set(row.rkey, row);
      return json(args.posts.length);
    }
    if (fn === 'dameis_search') return json([{ rkey: 'a', created_at: 'x', text: 't', reply: false, similarity: 0.51234 }]);
    throw new Error(`unexpected ${url}`);
  });
  return { repo, db, state, calls, fetch };
}

const keys = (n, prefix = 'k') => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);

describe('syncPostIndex', () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = 'https://db.test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    embedMany.mockClear();
  });

  it('indexes an empty repo copy from the top and marks the pass done', async () => {
    const w = world(keys(250));
    vi.stubGlobal('fetch', w.fetch);
    const report = await syncPostIndex();
    expect(report).toMatchObject({ pages: 4, queued: 250, stored: 250, embedded: 250, finished: true, sweepCursor: null });
    expect(w.db.size).toBe(250);
    expect(w.db.get('k0007')).toMatchObject({ cid: 'c-k0007', text: 'post k0007', reply: false });
    expect(w.state.value.sweptAt).toBeTruthy();
  });

  it('picks up new posts, then finds a deleted old one on the slow pass', async () => {
    const w = world(keys(250));
    vi.stubGlobal('fetch', w.fetch);
    await syncPostIndex();

    w.repo.set('k9999', { cid: 'c-new', value: { text: 'brand new' } });
    w.repo.delete('k0003');
    const report = await syncPostIndex();
    expect(w.db.has('k9999')).toBe(true);
    expect(w.db.has('k0003')).toBe(false);
    expect(report).toMatchObject({ queued: 1, deleted: 1, finished: true });
  });

  it('backfills across runs, resuming the slow pass where it stopped', async () => {
    const w = world(keys(450));
    vi.stubGlobal('fetch', w.fetch);
    const first = await syncPostIndex({ maxNew: 150 });
    expect(first).toMatchObject({ queued: 200, finished: true });
    expect(first.sweepCursor).toBe('k0250');

    const second = await syncPostIndex({ maxNew: 150 });
    expect(second.queued).toBe(200);
    expect(second.sweepCursor).toBe('k0050');

    const third = await syncPostIndex({ maxNew: 150 });
    expect(third).toMatchObject({ queued: 50, sweepCursor: null });
    expect(w.db.size).toBe(450);
  });

  it('does not move the slow pass on when it runs out of time before storing everything', async () => {
    const w = world(keys(300));
    vi.stubGlobal('fetch', w.fetch);
    w.state.value = { sweepCursor: 'k0200' };
    let t = 0;
    const report = await syncPostIndex({ now: () => (t += 25_000), listMs: 15_000, totalMs: 45_000 });
    expect(report.finished).toBe(false);
    expect(report.stored).toBeLessThan(report.queued);
    expect(w.state.value.sweepCursor).toBe('k0200');
  });

  it('stops rather than reconcile against a cursor it does not understand', async () => {
    const w = world(keys(150));
    const real = w.fetch.getMockImplementation();
    w.fetch.mockImplementation(async (url, init) => {
      const res = await real(url, init);
      if (!String(url).startsWith('https://pds.test')) return res;
      const body = await res.json();
      return { ...res, json: async () => ({ ...body, cursor: body.cursor && 'opaque-token' }) };
    });
    vi.stubGlobal('fetch', w.fetch);
    await expect(syncPostIndex()).rejects.toThrow(/unexpected listRecords cursor/);
    expect(w.calls).not.toContain('dameis_post_index_reconcile');
  });
});

describe('searchPosts', () => {
  it('embeds the query without Dame in it and returns the rows', async () => {
    const w = world([]);
    vi.stubGlobal('fetch', w.fetch);
    const results = await searchPosts('what does dame think about moths');
    expect(embed).toHaveBeenCalledWith(expect.objectContaining({ value: 'moths' }));
    expect(results).toEqual([{ rkey: 'a', createdAt: 'x', text: 't', reply: false, score: 0.512 }]);
  });
});
