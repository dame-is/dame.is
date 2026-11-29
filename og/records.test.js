// /curating/:slug resolution — the one record route whose human copy does not
// live on the record. The channel record carries `arenaSlug` plus OPTIONAL
// title/description overrides; the name a person reads is on are.na, baked into
// the build's `curating` snapshot. So a gallery published (or renamed) since the
// last deploy has to be resolved live, and the card used to fall through to a
// humanized rkey there — the slug with its apostrophes filed off.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  recordMeta,
  postCardCopy,
  postImages,
  bskyImageUrl,
  avatarThumbUrl,
  photosLabel,
  subjectPost,
  subjectCardCopy,
  quotedDocument,
  subscribeCard,
  guestbookCard,
  GUESTBOOK_CARD_ROWS,
  channelCard,
} from './records.js';
import {
  ME_DID,
  COLLECTIONS,
  BLOG_PUBLICATION,
  PORTFOLIO_PUBLICATION,
} from '../src/config.js';

const ORIGIN = 'https://dame.is';
const PDS = 'https://pds.example';
const RKEY = 'there-are-we-didn-t-start-the-fires';
const ARENA_SLUG = 'there-are-we-didn-t-start-the-fires-by-billy-joel-everywhere-for-those-with-eyes-to-see';
const ARENA_TITLE = 'there are ‘we didn’t start the fires’ by billy joel everywhere for those with eyes to see';

const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const notFound = () => ({ ok: false, status: 400, json: async () => ({}), text: async () => 'RecordNotFound' });

/**
 * A world made of the four things this path fetches: the build's snapshot, the
 * PLC directory, the PDS, and are.na through our own proxy. `galleries` seeds
 * the snapshot, `record` the PDS answer, `channel` what are.na says.
 */
function stubFetch({ galleries = [], record = null, channel = null, contents = null, arenaOk = true } = {}) {
  const calls = [];
  const fetchMock = vi.fn(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith(`${ORIGIN}/data/curating.json`)) {
      return json({ builtAt: '2026-08-21T18:03:09.678Z', galleries });
    }
    if (url.startsWith('https://plc.directory/')) {
      return json({ service: [{ id: '#atproto_pds', serviceEndpoint: PDS }] });
    }
    if (url.startsWith(`${PDS}/xrpc/com.atproto.repo.getRecord`)) {
      return record ? json(record) : notFound();
    }
    if (url.startsWith(`${ORIGIN}/api/arena`)) {
      const body = url.includes(encodeURIComponent('/contents')) ? contents : channel;
      return arenaOk && body ? json(body) : { ok: false, status: 429, json: async () => ({}), text: async () => '' };
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

const channelRecord = (value) => ({
  uri: `at://${ME_DID}/${COLLECTIONS.arenaChannel}/${RKEY}`,
  cid: 'bafyreicfclctxnpxbomibkzyoa52h2z5uzs3dhgaoks7dgiethvr3y5jbe',
  value: { $type: COLLECTIONS.arenaChannel, arenaSlug: ARENA_SLUG, createdAt: '2025-03-11T21:51:00.000Z', ...value },
});

// are.na returns rich text as `{ markdown, html, plain }` on v3.
const ARENA_CHANNEL = {
  slug: ARENA_SLUG,
  title: ARENA_TITLE,
  description: { markdown: 'harry truman, doris day\nred china', html: '<p>…</p>', plain: 'harry truman, doris day\nred china' },
};

const arenaCalls = (calls) => calls.filter((u) => u.startsWith(`${ORIGIN}/api/arena`));

describe('recordMeta — /curating/:slug', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('names a channel too fresh for the snapshot by asking are.na, not the rkey', async () => {
    const { calls } = stubFetch({ record: channelRecord(), channel: ARENA_CHANNEL });
    const meta = await recordMeta(`/curating/${RKEY}`, ORIGIN);
    expect(meta.title).toBe(ARENA_TITLE);
    expect(meta.description).toBe('harry truman, doris day\nred china');
    expect(meta.nsid).toBe(COLLECTIONS.arenaChannel);
    expect(meta.date).toBe('2025-03-11T21:51:00.000Z');
    // Through our own same-origin proxy, so the account token stays server-side
    // and the edge never talks to api.are.na directly.
    expect(arenaCalls(calls)).toHaveLength(1);
    expect(arenaCalls(calls)[0]).toBe(`${ORIGIN}/api/arena?path=${encodeURIComponent(`/channels/${ARENA_SLUG}`)}`);
  });

  it('prefers the record’s own overrides and leaves are.na alone', async () => {
    const { calls } = stubFetch({
      record: channelRecord({ title: 'an override', description: 'mine, not are.na’s' }),
      channel: ARENA_CHANNEL,
    });
    const meta = await recordMeta(`/curating/${RKEY}`, ORIGIN);
    expect(meta.title).toBe('an override');
    expect(meta.description).toBe('mine, not are.na’s');
    expect(arenaCalls(calls)).toHaveLength(0);
  });

  it('falls back to the humanized rkey when are.na cannot be reached', async () => {
    stubFetch({ record: channelRecord(), channel: ARENA_CHANNEL, arenaOk: false });
    const meta = await recordMeta(`/curating/${RKEY}`, ORIGIN);
    expect(meta.title).toBe('There are we didn t start the fires');
    expect(meta.description).toBe('');
  });

  it('resolves nothing for a gallery the record hides, as the page does', async () => {
    const { calls } = stubFetch({ record: channelRecord({ enabled: false }), channel: ARENA_CHANNEL });
    expect(await recordMeta(`/curating/${RKEY}`, ORIGIN)).toBeNull();
    expect(arenaCalls(calls)).toHaveLength(0);
  });

  it('reads a snapshotted gallery from the snapshot alone', async () => {
    const { calls } = stubFetch({
      galleries: [{ slug: RKEY, arenaSlug: ARENA_SLUG, title: ARENA_TITLE, description: 'from the build' }],
      channel: ARENA_CHANNEL,
    });
    const meta = await recordMeta(`/curating/${RKEY}`, ORIGIN);
    expect(meta.title).toBe(ARENA_TITLE);
    expect(meta.description).toBe('from the build');
    expect(arenaCalls(calls)).toHaveLength(0);
    expect(calls.some((u) => u.includes('com.atproto.repo.getRecord'))).toBe(false);
  });

  it('resolves nothing when there is no such channel anywhere', async () => {
    stubFetch({ record: null });
    expect(await recordMeta('/curating/nope-not-a-channel', ORIGIN)).toBeNull();
  });

  it('asks for the board’s own card, by record key only', async () => {
    stubFetch({ galleries: [{ slug: RKEY, arenaSlug: ARENA_SLUG, title: ARENA_TITLE }] });
    const meta = await recordMeta(`/curating/${RKEY}`, ORIGIN);
    expect(meta.ogQuery).toBe(`channel=${RKEY}`);
  });
});

describe('channelCard — what a board’s card draws', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  const thumb = (n) => ({ src: `https://images.are.na/${n}`, width: 400, height: 300 });

  it('leads with the cover, then the strip without it, words for text blocks', async () => {
    const { calls } = stubFetch({
      galleries: [
        {
          slug: RKEY,
          arenaSlug: ARENA_SLUG,
          title: ARENA_TITLE,
          blockCount: 583,
          createdAt: '2025-03-12T00:00:00Z',
          cover: thumb(2),
          strip: [
            { id: 1, type: 'image', thumb: thumb(1) },
            { id: 2, type: 'image', thumb: thumb(2) },
            { id: 3, type: 'text', text: 'Ersatz' },
            { id: 4, type: 'link', thumb: thumb(4) },
          ],
        },
      ],
    });
    const card = await channelCard(RKEY, ORIGIN);
    expect(card.title).toBe(ARENA_TITLE);
    expect(card.blockCount).toBe(583);
    expect(card.blocks.map((b) => b.src || b.text)).toEqual([
      'https://images.are.na/2',
      'https://images.are.na/1',
      'Ersatz',
      'https://images.are.na/4',
    ]);
    expect(arenaCalls(calls)).toHaveLength(0);
  });

  it('reads a board too fresh for the snapshot from its record and are.na', async () => {
    const block = (id, extra) => ({ id, connection: { position: id }, ...extra });
    const image = (id) => block(id, { type: 'Image', image: { src: `https://images.are.na/full/${id}`, small: { src: `https://images.are.na/small/${id}` } } });
    const { calls } = stubFetch({
      record: channelRecord({ coverBlockId: 12 }),
      channel: { ...ARENA_CHANNEL, counts: { blocks: 53 }, created_at: '2026-03-01T00:00:00Z' },
      contents: { data: [image(11), image(12), block(13, { type: 'Text', content: { plain: 'neigh' } })] },
    });
    const card = await channelCard(RKEY, ORIGIN);
    expect(card.title).toBe(ARENA_TITLE);
    expect(card.blockCount).toBe(53);
    expect(card.createdAt).toBe('2026-03-01T00:00:00Z');
    // The record's chosen cover first.
    expect(card.blocks.map((b) => b.src || b.text)).toEqual([
      'https://images.are.na/small/12',
      'https://images.are.na/small/11',
      'neigh',
    ]);
    // Both reads go through our own proxy.
    expect(arenaCalls(calls)).toHaveLength(2);
  });

  it('draws nothing for a board the record hides', async () => {
    stubFetch({ record: channelRecord({ enabled: false }), channel: ARENA_CHANNEL });
    expect(await channelCard(RKEY, ORIGIN)).toBeNull();
  });
});

/**
 * A PDS holding `records` (keyed `collection/rkey`), an origin serving
 * `snapshots` (keyed by name), and an AppView that knows the post views in
 * `posts` (keyed by at:// URI). Anything else is a 404 — never a throw, since
 * these resolvers ask several places before they give up.
 */
function worldFetch({ records = {}, snapshots = {}, posts = {}, slingshot = {} } = {}) {
  const calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://plc.directory/')) {
        return json({
          service: [{ id: '#atproto_pds', serviceEndpoint: PDS }],
        });
      }
      if (url.startsWith('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts')) {
        const uris = new URL(url).searchParams.getAll('uris');
        return json({ posts: uris.map((u) => posts[u]).filter(Boolean) });
      }
      if (url.startsWith(`${PDS}/xrpc/com.atproto.repo.getRecord`)) {
        const q = new URL(url).searchParams;
        const key = `${q.get('collection')}/${q.get('rkey')}`;
        return records[key]
          ? json({
              uri: `at://${ME_DID}/${key}`,
              cid: 'bafyreiexamplecid',
              value: records[key],
            })
          : notFound();
      }
      if (url.startsWith(`${PDS}/xrpc/com.atproto.repo.listRecords`)) {
        const collection = new URL(url).searchParams.get('collection');
        return json({
          records: Object.entries(records)
            .filter(([key]) => key.startsWith(`${collection}/`))
            .map(([key, value]) => ({
              uri: `at://${ME_DID}/${key}`,
              cid: 'bafyreiexamplecid',
              value,
            })),
        });
      }
      if (url.startsWith('https://slingshot.microcosm.blue/xrpc/com.atproto.repo.getRecord')) {
        const q = new URL(url).searchParams;
        const key = `${q.get('collection')}/${q.get('rkey')}`;
        return slingshot[key] ? json(slingshot[key]) : notFound();
      }
      const snap = url.match(/\/data\/([^/?]+)\.json$/);
      if (snap && snap[1] in snapshots) return json(snapshots[snap[1]]);
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => '',
      };
    }),
  );
  return calls;
}

const doc = (rkey, value) => ({
  uri: `at://${ME_DID}/site.standard.document/${rkey}`,
  cid: 'bafyreiexamplecid',
  value: { $type: 'site.standard.document', ...value },
});

describe('recordMeta — /blogging/:id read live', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resolves nothing for a draft, as the snapshot does', async () => {
    worldFetch({
      records: {
        'site.standard.document/3draft': {
          title: 'Not yet',
          draft: true,
          site: BLOG_PUBLICATION,
        },
      },
    });
    expect(await recordMeta('/blogging/3draft', ORIGIN)).toBeNull();
  });

  it('resolves nothing for a portfolio work that is not on the blog', async () => {
    worldFetch({
      records: {
        'site.standard.document/3work': {
          title: 'A work',
          site: PORTFOLIO_PUBLICATION,
          tags: [],
        },
      },
    });
    expect(await recordMeta('/blogging/3work', ORIGIN)).toBeNull();
  });

  it('still resolves a blog post too fresh for the snapshot', async () => {
    worldFetch({
      records: {
        'site.standard.document/3fresh': {
          title: 'Fresh',
          site: BLOG_PUBLICATION,
        },
      },
    });
    const meta = await recordMeta('/blogging/3fresh', ORIGIN);
    expect(meta.title).toBe('Fresh');
    expect(meta.canonicalPath).toBe('/blogging/3fresh');
  });

  it('never asks for a leaflet snapshot, which no build writes', async () => {
    const calls = worldFetch();
    await recordMeta('/blogging/3nothing', ORIGIN);
    expect(calls.some((u) => u.includes('/data/leaflets.json'))).toBe(false);
  });
});

describe('recordMeta — /experimenting/:rkey', () => {
  afterEach(() => vi.unstubAllGlobals());

  const NSID = 'is.dame.experiment';
  const held = (rkey, value) => ({
    uri: `at://${ME_DID}/${NSID}/${rkey}`,
    cid: 'bafyreisnapshotcid',
    value: { $type: NSID, createdAt: '2026-11-07T15:12:00.000Z', ...value },
  });

  it('reads an experiment out of the build’s snapshot, without asking the PDS', async () => {
    const calls = worldFetch({
      snapshots: {
        experimenting: {
          experiments: [held('3exp', { title: 'A status line', pitch: 'One short line.' })],
        },
      },
    });
    const meta = await recordMeta('/experimenting/3exp', ORIGIN);
    expect(meta).toMatchObject({
      title: 'A status line',
      description: 'One short line.',
      textOnly: false,
      section: 'experimenting',
      nsid: NSID,
      atUri: `at://${ME_DID}/${NSID}/3exp`,
      date: '2026-11-07T15:12:00.000Z',
      canonicalPath: '/experimenting/3exp',
    });
    expect(calls.some((u) => u.startsWith(PDS))).toBe(false);
  });

  it('finds one posted since the build on the PDS', async () => {
    worldFetch({ records: { [`${NSID}/3fresh`]: { title: 'Fresh idea', pitch: 'Just now.' } } });
    const meta = await recordMeta('/experimenting/3fresh', ORIGIN);
    expect(meta.title).toBe('Fresh idea');
    expect(meta.description).toBe('Just now.');
  });

  it('finds one by its slug, and calls the slug its address', async () => {
    worldFetch({
      snapshots: {
        experimenting: { experiments: [held('3exp', { title: 'Nesting', slug: 'nesting' })] },
      },
    });
    for (const path of ['/experimenting/nesting', '/experimenting/3exp']) {
      const meta = await recordMeta(path, ORIGIN);
      expect(meta.title).toBe('Nesting');
      expect(meta.canonicalPath).toBe('/experimenting/nesting');
    }
  });

  it('finds one by a slug given since the build', async () => {
    worldFetch({
      snapshots: { experimenting: { experiments: [] } },
      records: { [`${NSID}/3fresh`]: { title: 'Fresh idea', slug: 'fresh' } },
    });
    expect((await recordMeta('/experimenting/fresh', ORIGIN))?.title).toBe('Fresh idea');
  });

  it('resolves nothing for a draft, wherever it is held', async () => {
    worldFetch({
      snapshots: { experimenting: { experiments: [held('3draft', { title: 'Not yet', draft: true })] } },
      records: { [`${NSID}/3draft`]: { title: 'Not yet', draft: true } },
    });
    expect(await recordMeta('/experimenting/3draft', ORIGIN)).toBeNull();
  });

  it('resolves nothing for a key no experiment has', async () => {
    worldFetch({ snapshots: { experimenting: { experiments: [] } } });
    expect(await recordMeta('/experimenting/3nope', ORIGIN)).toBeNull();
  });
});

describe('recordMeta — one address for a cross-posted document', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('points a blog post shown on /creating back at the blog', async () => {
    worldFetch({
      snapshots: {
        blogs: [
          doc('how-i-made-it', {
            title: 'How I made it',
            path: '/how-i-made-it',
            site: BLOG_PUBLICATION,
            tags: ['creating'],
          }),
        ],
      },
    });
    const meta = await recordMeta('/creating/how-i-made-it', ORIGIN);
    expect(meta.canonicalPath).toBe('/blogging/how-i-made-it');
  });

  it('points a portfolio work shown on /blogging back at /creating', async () => {
    worldFetch({
      snapshots: {
        blogs: [
          doc('3mwork', {
            title: 'Aturi',
            path: '/aturi',
            site: PORTFOLIO_PUBLICATION,
            tags: ['software', 'blog'],
          }),
        ],
      },
    });
    const meta = await recordMeta('/blogging/3mwork', ORIGIN);
    expect(meta.canonicalPath).toBe('/creating/aturi');
  });

  it('leaves a legacy work, which has no publication, under /creating', async () => {
    worldFetch({
      snapshots: {
        creations: [
          {
            uri: `at://${ME_DID}/${COLLECTIONS.creating}/3legacy`,
            cid: 'bafyreiexamplecid',
            value: { title: 'Old thing', slug: 'old-thing' },
          },
        ],
      },
    });
    const meta = await recordMeta('/creating/old-thing', ORIGIN);
    expect(meta.canonicalPath).toBe('/creating/old-thing');
  });
});

describe('recordMeta — records with no text of their own', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resolves a quote post, keeping its record ref', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3quote': {
          text: '',
          embed: { $type: 'app.bsky.embed.record', record: {} },
        },
      },
    });
    const meta = await recordMeta('/posting/3quote', ORIGIN);
    expect(meta.title).toBe('A quote post');
    expect(meta.textOnly).toBe(true);
    expect(meta.atUri).toBe(`at://${ME_DID}/app.bsky.feed.post/3quote`);
    expect(meta.cid).toBe('bafyreiexamplecid');
  });

  it('names a link post by what it links to', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3link': {
          text: '',
          embed: {
            $type: 'app.bsky.embed.external',
            external: { uri: 'https://x.example', title: 'A page' },
          },
        },
      },
    });
    expect((await recordMeta('/posting/3link', ORIGIN)).title).toBe(
      'A link to “A page”',
    );
  });

  it('falls back to the verb for a record that is only a pointer', async () => {
    worldFetch({
      records: {
        'app.bsky.graph.follow/3follow': {
          subject: 'did:plc:someone',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    const meta = await recordMeta('/following/3follow', ORIGIN);
    expect(meta.title).toBe('A follow');
    expect(meta.date).toBe('2026-01-01T00:00:00.000Z');
  });

  it('still resolves nothing when there is no record at all', async () => {
    worldFetch();
    expect(await recordMeta('/posting/3nothing', ORIGIN)).toBeNull();
    expect(await recordMeta('/photographing/3nothing', ORIGIN)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Photos, and the posts Dame passes on                                */
/* ------------------------------------------------------------------ */

// Real shapes, trimmed: CIDs are long base32 strings and the CDN is addressed
// by them, so the fixtures use ones that look like the real thing.
const CID_A = 'bafkreifkgmd2iisfr7fv3ucbcoqsgaexbp2itcnrwjxl2iqvbrjyehrn7m';
const CID_B = 'bafkreihzx5t5rrb2ryykt2itp3uaa7tvc2jc3teev67ywi7l22gmbpr3da';
const blob = (cid) => ({ $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: 1000 });
const image = (cid, alt = '', aspectRatio = { width: 4, height: 3 }) => ({ alt, image: blob(cid), aspectRatio });
const imagesEmbed = (...images) => ({ $type: 'app.bsky.embed.images', images });

describe('postImages / postCardCopy', () => {
  it('reads a plain image embed and the media half of a quote-with-media', () => {
    expect(postImages({ embed: imagesEmbed(image(CID_A, 'a dog')) })).toEqual([
      { cid: CID_A, alt: 'a dog', aspect: 4 / 3 },
    ]);
    const withQuote = {
      embed: {
        $type: 'app.bsky.embed.recordWithMedia',
        media: imagesEmbed(image(CID_B, 'dril tweet')),
        record: { $type: 'app.bsky.embed.record', record: { uri: 'at://x/app.bsky.feed.post/1', cid: 'c' } },
      },
    };
    expect(postImages(withQuote).map((p) => p.alt)).toEqual(['dril tweet']);
  });

  it('builds CDN thumbnails as JPEG, and drops an image whose address looks wrong', () => {
    const copy = postCardCopy({
      text: 'two',
      embed: imagesEmbed(image(CID_A), { alt: 'broken', image: { ref: { $link: '../../etc' } } }),
    });
    expect(copy.photos).toEqual([
      {
        url: `https://cdn.bsky.app/img/feed_thumbnail/plain/${ME_DID}/${CID_A}@jpeg`,
        alt: '',
        aspect: 4 / 3,
      },
    ]);
  });

  it('leaves out a U+FFFC left where an inline object was', () => {
    expect(postCardCopy({ text: 'the big tech companies￼' }).text).toBe('the big tech companies');
    // A post that is nothing but the placeholder has no words to show.
    const marked = postCardCopy({ text: '￼', embed: imagesEmbed(image(CID_A, 'a sunset')) });
    expect(marked).toMatchObject({ text: '', caption: 'a sunset' });
  });

  it('captions a post with no words by its alt text, and counts photos with none', () => {
    const alt = postCardCopy({ text: '', embed: imagesEmbed(image(CID_A, 'a sunset')) });
    expect(alt).toMatchObject({ text: '', caption: 'a sunset', standIn: '' });
    const bare = postCardCopy({ text: '', embed: imagesEmbed(image(CID_A), image(CID_B)) });
    expect(bare).toMatchObject({ caption: '', standIn: 'Two photos', total: 2 });
  });

  it('keeps photos off a card when a label asks for it, and keeps the words', () => {
    const value = {
      text: 'not for everyone',
      labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'nudity' }] },
      embed: imagesEmbed(image(CID_A)),
    };
    expect(postCardCopy(value)).toMatchObject({ text: 'not for everyone', photos: [], total: 1 });
    // And an AppView label on somebody else's post does the same.
    const labelled = postCardCopy(
      { text: 'x', embed: imagesEmbed(image(CID_A)) },
      { labels: [{ val: 'graphic-media' }] },
    );
    expect(labelled.photos).toEqual([]);
  });

  it('counts in words, as far as Bluesky allows', () => {
    expect(photosLabel(1)).toBe('A photo');
    expect(photosLabel(4)).toBe('Four photos');
  });
});

describe('bskyImageUrl / avatarThumbUrl', () => {
  it('refuses an address it would not want to fetch', () => {
    expect(bskyImageUrl('did:plc:abc', CID_A)).toContain('/feed_thumbnail/plain/did:plc:abc/');
    expect(bskyImageUrl('https://evil.example', CID_A)).toBeNull();
    expect(bskyImageUrl('did:plc:abc', 'x/../y')).toBeNull();
  });

  it('takes only a CDN avatar, rebuilt as the thumbnail', () => {
    expect(avatarThumbUrl(`https://cdn.bsky.app/img/avatar/plain/did:plc:abc/${CID_A}`)).toBe(
      `https://cdn.bsky.app/img/avatar_thumbnail/plain/did:plc:abc/${CID_A}@jpeg`,
    );
    expect(avatarThumbUrl('https://example.com/avatar.svg')).toBeNull();
    expect(avatarThumbUrl(undefined)).toBeNull();
  });
});

describe('recordMeta — a post with photos', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives a post with a photo the photo card, read back by its record key', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3cooper': {
          text: 'gm from cooper',
          embed: imagesEmbed(image(CID_A, 'A small tan chihuahua')),
          createdAt: '2026-10-27T12:00:00.000Z',
        },
      },
    });
    const meta = await recordMeta('/posting/3cooper', ORIGIN);
    expect(meta.title).toBe('gm from cooper');
    expect(meta.textOnly).toBe(true);
    // Only the record key rides on the query: no text, no image URL.
    expect(meta.ogQuery).toBe('post=3cooper');
    expect(meta.imageAlt).toBe('gm from cooper (a photo: A small tan chihuahua)');
  });

  it('names a photo-only post by its alt text rather than its embed kind', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3dril': {
          text: '',
          embed: {
            $type: 'app.bsky.embed.recordWithMedia',
            media: imagesEmbed(image(CID_A, 'dril tweet about spending 3,600 on candles')),
            record: { $type: 'app.bsky.embed.record', record: { uri: 'at://x/app.bsky.feed.post/1', cid: 'c' } },
          },
        },
      },
    });
    const meta = await recordMeta('/posting/3dril', ORIGIN);
    expect(meta.title).toBe('dril tweet about spending 3,600 on candles');
    expect(meta.ogQuery).toBe('post=3dril');
    expect(meta.imageAlt).toBe('A photo by Dame: dril tweet about spending 3,600 on candles');
  });

  it('says which photo an alt text belongs to when there are several', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3web': {
          text: 'good morning',
          embed: imagesEmbed(image(CID_A, 'a spider web'), image(CID_B, 'another'), image(CID_A)),
        },
      },
    });
    expect((await recordMeta('/posting/3web', ORIGIN)).imageAlt).toBe(
      'good morning (three photos, the first: a spider web)',
    );
  });

  it('calls a photo-only post with no alt text what it is', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3bare': { text: '', embed: imagesEmbed(image(CID_A), image(CID_B)) },
      },
    });
    const meta = await recordMeta('/posting/3bare', ORIGIN);
    expect(meta.title).toBe('Two photos by Dame');
    expect(meta.imageAlt).toBe('Two photos by Dame');
  });

  it('cuts a transcript-length alt text short in the head', async () => {
    const long = `Screenshot. ${'word '.repeat(200)}`;
    worldFetch({
      records: { 'app.bsky.feed.post/3long': { text: '', embed: imagesEmbed(image(CID_A, long)) } },
    });
    const meta = await recordMeta('/posting/3long', ORIGIN);
    expect(meta.title.length).toBeLessThanOrEqual(280);
    expect(meta.title.endsWith('…')).toBe(true);
  });

  it('keeps the words-only card for a post whose photos a label keeps off', async () => {
    worldFetch({
      records: {
        'app.bsky.feed.post/3label': {
          text: 'careful',
          labels: { values: [{ val: 'porn' }] },
          embed: imagesEmbed(image(CID_A)),
        },
      },
    });
    const meta = await recordMeta('/posting/3label', ORIGIN);
    expect(meta.title).toBe('careful');
    expect(meta.ogQuery).toBeUndefined();
  });

  it('leaves a text post exactly as it was', async () => {
    worldFetch({ records: { 'app.bsky.feed.post/3text': { text: 'moats' } } });
    const meta = await recordMeta('/posting/3text', ORIGIN);
    expect(meta.title).toBe('moats');
    expect(meta.ogQuery).toBeUndefined();
    expect(meta.imageAlt).toBeUndefined();
  });
});

const POE_DID = 'did:plc:poepoepoepoepoepoepoepoe';
const POE_POST = `at://${POE_DID}/app.bsky.feed.post/3dispatch`;
const poeView = (record, extra = {}) => ({
  uri: POE_POST,
  cid: 'bafyreipoe',
  author: {
    did: POE_DID,
    handle: 'poe.atpota.to',
    displayName: 'Poe',
    avatar: `https://cdn.bsky.app/img/avatar/plain/${POE_DID}/${CID_B}`,
    labels: [],
    ...(extra.author || {}),
  },
  record: { $type: 'app.bsky.feed.post', createdAt: '2026-10-26T10:00:00.000Z', ...record },
  labels: extra.labels || [],
});
const repostOf = (uri) => ({
  $type: 'app.bsky.feed.repost',
  subject: { uri, cid: 'bafyreipoe' },
  createdAt: '2026-10-27T15:00:00.000Z',
});

describe('recordMeta — reposts and likes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('credits a repost to whoever wrote the post, and quotes it', async () => {
    worldFetch({
      records: { 'app.bsky.feed.repost/3rp': repostOf(POE_POST) },
      posts: { [POE_POST]: poeView({ text: 'new dispatch! bluesky put profile links in your own repo' }) },
    });
    const meta = await recordMeta('/reposting/3rp', ORIGIN);
    expect(meta.title).toBe('Dame reposted a post by Poe (@poe.atpota.to)');
    expect(meta.description).toBe('“new dispatch! bluesky put profile links in your own repo”');
    expect(meta.textOnly).toBe(false);
    expect(meta.ogQuery).toBe('repost=3rp');
    expect(meta.imageAlt).toBe(
      'A post by Poe (@poe.atpota.to): “new dispatch! bluesky put profile links in your own repo”',
    );
    // The page is still the repost record's own.
    expect(meta.atUri).toBe(`at://${ME_DID}/app.bsky.feed.repost/3rp`);
    expect(meta.nsid).toBe('app.bsky.feed.repost');
    expect(meta.date).toBe('2026-10-27T15:00:00.000Z');
  });

  it('describes a reposted photo by its alt text', async () => {
    worldFetch({
      records: { 'app.bsky.feed.repost/3rp': repostOf(POE_POST) },
      posts: { [POE_POST]: poeView({ text: '', embed: imagesEmbed(image(CID_A, 'a weevil')) }) },
    });
    const meta = await recordMeta('/reposting/3rp', ORIGIN);
    expect(meta.description).toBe('a weevil');
    expect(meta.imageAlt).toBe('A photo by Poe (@poe.atpota.to): a weevil');
  });

  it('says liked for a like, and the handle alone when there is no display name', async () => {
    worldFetch({
      records: { 'app.bsky.feed.like/3lk': { ...repostOf(POE_POST), $type: 'app.bsky.feed.like' } },
      posts: { [POE_POST]: poeView({ text: 'hi' }, { author: { displayName: '' } }) },
    });
    const meta = await recordMeta('/liking/3lk', ORIGIN);
    expect(meta.title).toBe('Dame liked a post by @poe.atpota.to');
    expect(meta.ogQuery).toBe('like=3lk');
  });

  it('says so when Dame reposts their own post', async () => {
    const own = `at://${ME_DID}/app.bsky.feed.post/3own`;
    worldFetch({
      records: { 'app.bsky.feed.repost/3rp': repostOf(own) },
      posts: {
        [own]: {
          ...poeView({ text: 'mine' }),
          uri: own,
          author: { did: ME_DID, handle: 'dame.is', displayName: 'dame' },
        },
      },
    });
    expect((await recordMeta('/reposting/3rp', ORIGIN)).title).toBe('Dame reposted their own post');
  });

  it('keeps the plain verb card when the AppView cannot name the post', async () => {
    worldFetch({ records: { 'app.bsky.feed.repost/3rp': repostOf(POE_POST) } });
    const meta = await recordMeta('/reposting/3rp', ORIGIN);
    expect(meta.title).toBe('A repost');
    expect(meta.textOnly).toBe(true);
    expect(meta.ogQuery).toBeUndefined();
  });

  it('leaves out an author who asked not to be shown to signed-out readers', async () => {
    worldFetch({
      records: { 'app.bsky.feed.repost/3rp': repostOf(POE_POST) },
      posts: { [POE_POST]: poeView({ text: 'hi' }, { author: { labels: [{ val: '!no-unauthenticated' }] } }) },
    });
    const meta = await recordMeta('/reposting/3rp', ORIGIN);
    expect(meta.title).toBe('A repost');
    expect(meta.ogQuery).toBeUndefined();
  });

  it('never asks the AppView about a subject that is not a Bluesky post', async () => {
    const calls = worldFetch({
      records: {
        'social.grain.favorite/3fav': {
          subject: 'at://did:plc:x/social.grain.gallery/3g',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    const meta = await recordMeta('/liking/3fav', ORIGIN);
    expect(meta.title).toBe('A like');
    expect(calls.some((u) => u.includes('getPosts'))).toBe(false);
  });

  it('hands the card renderer the same post, author and photos', async () => {
    worldFetch({
      records: { 'app.bsky.feed.repost/3rp': repostOf(POE_POST) },
      posts: { [POE_POST]: poeView({ text: 'look', embed: imagesEmbed(image(CID_A, 'a weevil')) }) },
    });
    const copy = subjectCardCopy(await subjectPost('reposting', '3rp'));
    expect(copy.text).toBe('look');
    expect(copy.author).toEqual({
      name: 'Poe',
      handle: 'poe.atpota.to',
      avatar: `https://cdn.bsky.app/img/avatar_thumbnail/plain/${POE_DID}/${CID_B}@jpeg`,
    });
    // The photo lives in the AUTHOR's repo, so the CDN is asked under their DID.
    expect(copy.photos[0].url).toBe(
      `https://cdn.bsky.app/img/feed_thumbnail/plain/${POE_DID}/${CID_A}@jpeg`,
    );
  });
});

describe('quoting an essay', () => {
  afterEach(() => vi.unstubAllGlobals());

  const content = (...texts) => ({
    $type: 'pub.leaflet.content',
    pages: [{ blocks: texts.map((plaintext) => ({ block: { $type: 'pub.leaflet.blocks.text', plaintext } })) }],
  });
  const essay = (extra = {}) =>
    doc('3mz4essay', {
      title: 'On Attie, atproto, and AI',
      description: 'Don’t miss the Atmosphere for the blue sky',
      site: BLOG_PUBLICATION,
      publishedAt: '2026-10-30T17:05:54.210Z',
      content: content("Many people either lost the plot or didn't even know what the plot was."),
      ...extra,
    });

  it('carries a passage the essay holds onto its card, as the record writes it', async () => {
    worldFetch({ snapshots: { blogs: [essay()] } });
    const meta = await recordMeta('/blogging/3mz4essay', ORIGIN, { quote: 'lost the plot or didn’t even know' });
    expect(meta.quote).toEqual({
      words: "lost the plot or didn't even know",
      display: 'lost the plot or didn’t even know',
    });
    // The record's words ride on the card's query, not the requested ones.
    expect(meta.ogQuery).toBe("doc=3mz4essay&quote=lost+the+plot+or+didn't+even+know");
    expect(meta.imageAlt).toBe('A passage from “On Attie, atproto, and AI”: “lost the plot or didn’t even know”');
    expect(meta.canonicalPath).toBe('/blogging/3mz4essay');
  });

  it('ignores a quote the essay doesn’t hold, and keeps the ordinary card', async () => {
    worldFetch({ snapshots: { blogs: [essay()] } });
    const meta = await recordMeta('/blogging/3mz4essay', ORIGIN, { quote: 'atproto has failed completely' });
    expect(meta.title).toBe('On Attie, atproto, and AI');
    expect(meta.quote).toBeUndefined();
    expect(meta.ogQuery).toBeUndefined();
  });

  it('only quotes standard documents', async () => {
    worldFetch({
      records: { 'app.bsky.feed.post/3post': { text: 'a post with some words in it', createdAt: '2026-10-01T00:00:00Z' } },
    });
    const meta = await recordMeta('/posting/3post', ORIGIN, { quote: 'some words' });
    expect(meta.quote).toBeUndefined();
  });

  it('reads a card’s passage back off the record for the renderer', async () => {
    worldFetch({ snapshots: { blogs: [essay()] } });
    const found = await quotedDocument('3mz4essay', "lost the plot or didn't even know", ORIGIN);
    expect(found).toEqual({
      title: 'On Attie, atproto, and AI',
      description: 'Don’t miss the Atmosphere for the blue sky',
      section: 'blogging',
      date: '2026-10-30T17:05:54.210Z',
      nsid: 'site.standard.document',
      quote: 'lost the plot or didn’t even know',
    });
  });

  it('hands the renderer the essay without a passage when the words aren’t in it', async () => {
    worldFetch({ snapshots: { blogs: [essay()] } });
    const found = await quotedDocument('3mz4essay', 'words nobody wrote here', ORIGIN);
    expect(found.title).toBe('On Attie, atproto, and AI');
    expect(found.quote).toBeNull();
  });

  it('names a work’s section for a work', async () => {
    worldFetch({ snapshots: { blogs: [essay({ site: PORTFOLIO_PUBLICATION, tags: ['software'] })] } });
    const found = await quotedDocument('3mz4essay', 'lost the plot', ORIGIN);
    expect(found.section).toBe('creating');
  });

  it('won’t quote a draft, from the snapshot or the PDS', async () => {
    worldFetch({ snapshots: { blogs: [essay({ draft: true })] } });
    expect(await quotedDocument('3mz4essay', 'lost the plot', ORIGIN)).toBeNull();
    vi.unstubAllGlobals();
    worldFetch({
      records: { 'site.standard.document/3draft': { title: 'Not yet', draft: true, site: BLOG_PUBLICATION, content: content('lost the plot') } },
    });
    expect(await quotedDocument('3draft', 'lost the plot', ORIGIN)).toBeNull();
  });

  it('finds an essay too fresh for the snapshot', async () => {
    worldFetch({
      records: {
        'site.standard.document/3fresh': { title: 'Fresh', site: BLOG_PUBLICATION, content: content('A brand new passage, just written.') },
      },
    });
    expect((await quotedDocument('3fresh', 'brand new passage', ORIGIN)).quote).toBe('brand new passage');
  });
});

describe('subscribeCard — the newsletter page as its email', () => {
  afterEach(() => vi.unstubAllGlobals());

  const blog = (rkey, title, publishedAt, extra = {}) =>
    doc(rkey, { title, publishedAt, site: BLOG_PUBLICATION, ...extra });

  it('takes the newest post that the blog shows as the subject', async () => {
    worldFetch({
      snapshots: {
        blogs: [
          blog('3old', 'An older post', '2025-01-29T00:00:00Z'),
          blog('3draft', 'Not yet', '2026-12-01T00:00:00Z', { draft: true }),
          blog('3new', "On Attie, atproto, and AI", '2026-10-30T00:00:00Z'),
        ],
      },
    });
    const card = await subscribeCard(ORIGIN);
    expect(card.subject).toBe('On Attie, atproto, and AI');
    // No page record yet: the page's built-in title.
    expect(card.title).toBe('Letters from dame.is');
  });

  it('heads it with the page record’s title once there is one', async () => {
    worldFetch({
      snapshots: {
        blogs: [blog('3new', 'A post', '2026-10-30T00:00:00Z')],
        pages: { subscribe: { uri: 'at://x/is.dame.page/subscribe', value: { title: 'Dispatches' } } },
      },
    });
    expect((await subscribeCard(ORIGIN)).title).toBe('Dispatches');
  });

  it('draws nothing without a post, so the page’s plain card stands in', async () => {
    worldFetch({ snapshots: { blogs: [] } });
    expect(await subscribeCard(ORIGIN)).toBeNull();
    worldFetch();
    expect(await subscribeCard(ORIGIN)).toBeNull();
  });
});

describe('guestbookCard — the guestbook as its signers', () => {
  afterEach(() => vi.unstubAllGlobals());

  let n = 0;
  const signature = (handle, location, extra = {}) => {
    n += 1;
    const did = extra.did || `did:plc:signer${n}`;
    return {
      uri: `at://${did}/is.dame.guestbook.entry/3m${n}`,
      did,
      value: { text: 'hello', createdAt: '2026-09-01T00:00:00Z', ...(location ? { location } : {}) },
      profile: handle ? { did, handle } : null,
      hidden: false,
      flagged: false,
      ...extra,
    };
  };
  const book = (entries, extra = {}) => ({
    total: entries.length,
    hiddenCount: entries.filter((e) => e.hidden).length,
    flaggedCount: entries.filter((e) => e.flagged && !e.hidden).length,
    entries,
    ...extra,
  });

  it('lists the newest signers, each with the place they signed from', async () => {
    worldFetch({
      snapshots: {
        guestbook: book([
          signature('byjp.me', 'London, UK'),
          signature('itisamystery.com', '  the space in between\nthe monitor glow  '),
        ]),
      },
    });
    expect(await guestbookCard(ORIGIN)).toEqual({
      count: 2,
      signers: [
        { name: '@byjp.me', place: 'London, UK' },
        { name: '@itisamystery.com', place: 'the space in between the monitor glow' },
      ],
    });
  });

  it('curates the book as the page does: hidden and flagged signatures are neither listed nor counted', async () => {
    worldFetch({
      snapshots: {
        guestbook: book([
          signature('kept.example', 'Here'),
          signature('hidden.example', 'There', { hidden: true }),
          signature('rude.example', 'Somewhere', { flagged: true }),
        ]),
      },
    });
    const card = await guestbookCard(ORIGIN);
    expect(card.signers.map((s) => s.name)).toEqual(['@kept.example']);
    expect(card.count).toBe(1);
  });

  it('reads the book’s hidden list again, so a signature hidden since the build stays off', async () => {
    const late = signature('late.example', 'Elsewhere');
    const released = signature('released.example', 'Back again', { hidden: true });
    worldFetch({
      snapshots: { guestbook: book([late, released, signature('kept.example', 'Here')]) },
      slingshot: {
        'is.dame.guestbook/self': {
          uri: `at://${ME_DID}/is.dame.guestbook/self`,
          value: { hidden: [late.uri] },
        },
      },
    });
    const card = await guestbookCard(ORIGIN);
    expect(card.signers.map((s) => s.name)).toEqual(['@released.example', '@kept.example']);
    expect(card.count).toBe(2);
  });

  it('gives each signer one row, and puts the signers who named a place first', async () => {
    worldFetch({
      snapshots: {
        guestbook: book([
          signature('quiet.example', ''),
          signature('twice.example', 'Second time', { did: 'did:plc:twice' }),
          signature('twice.example', 'First time', { did: 'did:plc:twice' }),
          signature('placed.example', 'Somewhere'),
        ]),
      },
    });
    const card = await guestbookCard(ORIGIN);
    expect(card.signers).toEqual([
      { name: '@twice.example', place: 'Second time' },
      { name: '@placed.example', place: 'Somewhere' },
      { name: '@quiet.example', place: '' },
    ]);
  });

  it('signs a row with the name given when there is no handle, and never with a bare DID', async () => {
    worldFetch({
      snapshots: {
        guestbook: book([
          signature(null, 'A', { value: { signature: 'Kuba', location: 'A', createdAt: '2026-01-01T00:00:00Z' } }),
          signature('handle.invalid', 'B', { profile: { handle: 'handle.invalid', displayName: 'Named' } }),
          signature(null, 'C'),
        ]),
      },
    });
    const card = await guestbookCard(ORIGIN);
    expect(card.signers.map((s) => s.name)).toEqual(['Kuba', 'Named']);
  });

  it(`stops at ${GUESTBOOK_CARD_ROWS} rows but counts the whole book`, async () => {
    const many = Array.from({ length: 12 }, (_, i) => signature(`s${i}.example`, `Place ${i}`));
    worldFetch({ snapshots: { guestbook: book(many, { total: 40 }) } });
    const card = await guestbookCard(ORIGIN);
    expect(card.signers).toHaveLength(GUESTBOOK_CARD_ROWS);
    expect(card.count).toBe(40);
  });

  it('draws nothing without a snapshot, so the page’s plain card stands in', async () => {
    worldFetch();
    expect(await guestbookCard(ORIGIN)).toBeNull();
    expect(await guestbookCard(null)).toBeNull();
  });
});
