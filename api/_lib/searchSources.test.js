import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOURCES, displayText, postDocument, postMeta } from './searchSources.js';

const DID = 'did:plc:gq4fo3u6tqzzdkjlwzpb23tj';
const uri = (rkey, did = DID, collection = 'app.bsky.feed.post') => `at://${did}/${collection}/${rkey}`;
const source = (collection) => SOURCES.find((s) => s.collection === collection);
const build = (collection, value, rkey = 'r1') =>
  source(collection)
    .build([{ uri: uri(rkey, DID, collection), cid: 'c', value }])
    .then(([item]) => item);

afterEach(() => vi.unstubAllGlobals());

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
    expect(displayText({ text: 'hi\u0000 there' })).toBe('hi  there');
  });
});

describe('postMeta', () => {
  it('keeps what a result draws, and only the URIs of other people’s posts', () => {
    const record = {
      text: 'look',
      reply: { parent: { uri: uri('p1', 'did:plc:them') } },
      embed: {
        $type: 'app.bsky.embed.recordWithMedia',
        record: { record: { uri: uri('q1', 'did:plc:other') } },
        media: {
          $type: 'app.bsky.embed.images',
          images: [
            { alt: 'one', image: { ref: { $link: 'cid1' } }, aspectRatio: { width: 4, height: 3 } },
            { alt: 'no blob' },
          ],
        },
      },
    };
    expect(postMeta('3abc', record)).toEqual({
      path: '/posting/3abc',
      images: [{ cid: 'cid1', alt: 'one', ratio: 4 / 3 }],
      parent: uri('p1', 'did:plc:them'),
      quote: uri('q1', 'did:plc:other'),
    });
  });

  it('keeps a link card with its thumbnail', () => {
    const record = {
      text: '',
      embed: {
        $type: 'app.bsky.embed.external',
        external: { uri: 'https://example.com', title: 'Ex', description: 'd', thumb: { ref: { $link: 'th' } } },
      },
    };
    expect(postMeta('k', record).link).toEqual({ uri: 'https://example.com', title: 'Ex', description: 'd', thumb: 'th' });
  });
});

describe('posts', () => {
  it('reads context from the AppView into the document but not the result', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          posts: [{ uri: uri('p1', 'did:plc:them'), author: { handle: 'them.test' }, record: { text: 'what moths?' } }],
        }),
      })),
    );
    const item = await build('app.bsky.feed.post', {
      text: 'these ones',
      createdAt: '2025-06-01T12:00:00Z',
      reply: { parent: { uri: uri('p1', 'did:plc:them') }, root: { uri: uri('p1', 'did:plc:them') } },
    });
    expect(item).toMatchObject({
      kind: 'posting',
      text: 'these ones',
      reply: true,
      createdAt: '2025-06-01T12:00:00.000Z',
      document: 'these ones\nIn reply to @them.test: what moths?',
    });
    expect(JSON.stringify(item.meta)).not.toContain('what moths');
  });

  it('counts the next post of Dame’s own thread as a post, not a reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ posts: [] }) })));
    const item = await build('app.bsky.feed.post', { text: '2/', reply: { parent: { uri: uri('p0') }, root: { uri: uri('p0') } } });
    expect(item).toMatchObject({ reply: false, meta: { parent: uri('p0') } });
  });
});

describe('the other sources', () => {
  it('files a document under the blog or the portfolio by where it shows', async () => {
    const blog = await build('site.standard.document', {
      title: 'On moths',
      description: 'A short one',
      publishedAt: '2025-01-02T00:00:00Z',
      tags: ['nature'],
    });
    expect(blog).toMatchObject({
      kind: 'blogging',
      title: 'On moths',
      text: 'A short one',
      meta: { path: '/blogging/r1' },
    });
    expect(blog.document).toContain('Tags: nature');
    expect(await build('site.standard.document', { title: 'Draft', draft: true })).toBeNull();
  });

  it('builds statuses, plays and observations', async () => {
    expect(await build('is.dame.now', { status: 'reading', createdAt: '2025-01-01T00:00:00Z' })).toMatchObject({
      kind: 'logging',
      text: 'reading',
    });
    expect(await build('is.dame.now', { status: '  ' })).toBeNull();

    const play = await build('fm.teal.feed.play', {
      trackName: 'Song',
      artists: [{ artistName: 'A' }, { artistName: 'B' }],
      releaseName: 'Album',
      playedTime: '2025-03-01T00:00:00Z',
    });
    expect(play).toMatchObject({
      kind: 'listening',
      title: 'Song',
      text: 'A, B',
      document: 'Song by A, B\nFrom Album',
      createdAt: '2025-03-01T00:00:00.000Z',
      meta: { album: 'Album' },
    });

    const moth = await build('is.dame.mothing.observation', {
      taxon: { commonName: 'Rosy Maple Moth', name: 'Dryocampa rubicunda' },
      photos: [{ url: 'https://img.test/1.jpg' }],
      createdAt: '2025-07-01T00:00:00Z',
    });
    expect(moth).toMatchObject({
      kind: 'mothing',
      title: 'Rosy Maple Moth',
      text: 'Dryocampa rubicunda',
      meta: { photo: 'https://img.test/1.jpg' },
    });
  });

  it('finds section pages at their addresses, and not the ones without a page', async () => {
    expect(await build('is.dame.page', { title: 'Résumé', intro: 'Work' }, 'resume')).toMatchObject({
      kind: 'page',
      meta: { path: '/available' },
    });
    expect(await build('is.dame.page', { title: 'Uses' }, 'uses')).toMatchObject({ meta: { path: '/uses' } });
    expect(await build('is.dame.page', { title: 'About' }, 'about')).toBeNull();
    expect(await build('is.dame.page', { title: 'Hidden', hidden: true }, 'x')).toBeNull();
  });

  it('names an Are.na gallery from its slug when Are.na is out of reach', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    expect(await build('is.dame.arena.channel', { arenaSlug: 'moth-notes' }, 'moth-notes')).toMatchObject({
      kind: 'curating',
      title: 'moth notes',
      meta: { path: '/curating/moth-notes' },
    });
    expect(await build('is.dame.arena.channel', { enabled: false })).toBeNull();
  });
});
