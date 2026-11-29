// /curating/:slug/:block — one block of a gallery, at the edge. The address
// carries an are.na block id, and are.na will hand over any public block, so
// the thing these tests hold the resolver to is that only a block the gallery
// actually holds resolves.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { blockMeta, galleryBlock } from './records.js';
import { ME_DID, COLLECTIONS, ARENA_MIRROR_BLOCK_NSID } from '../src/config.js';

const ORIGIN = 'https://dame.is';
const PDS = 'https://pds.example';
const SLUG = 'weird-dog-photos-only';

const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const missing = (status = 404) => ({ ok: false, status, json: async () => ({}), text: async () => '' });

const GALLERY = { slug: SLUG, arenaSlug: SLUG, title: 'weird dog photos only', blockCount: 223 };

const held = (id, extra = {}) => ({
  id,
  type: 'image',
  title: '35614-scaled.jpg',
  alt: '35614-scaled.jpg',
  thumb: { src: `https://images.are.na/small/${id}`, width: 303, height: 400 },
  large: `https://images.are.na/large/${id}`,
  width: 1937,
  height: 2560,
  connectedAt: '2024-11-02T12:54:51Z',
  ...extra,
});

// A v3 contents entry, as /api/arena passes it through.
const arenaImage = (id, title = 'Dougie Wallace') => ({
  id,
  type: 'Image',
  title,
  image: { src: `https://images.are.na/full/${id}`, large: { src: `https://images.are.na/large/${id}` }, width: 1235, height: 927 },
  connection: { position: 1, connected_at: '2026-11-28T10:00:00Z' },
});

/** The build's gallery snapshot, the PDS (the gallery's record, and the
 *  mirror's copies of the blocks in `mirrored`), and are.na through our proxy. */
function stubFetch({ snapshot = null, record = null, channel = null, newest = null, mirrored = [] } = {}) {
  const calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith(`${ORIGIN}/data/curating-`)) return snapshot ? json(snapshot) : missing();
      if (url.startsWith('https://plc.directory/')) {
        return json({ service: [{ id: '#atproto_pds', serviceEndpoint: PDS }] });
      }
      if (url.startsWith(`${PDS}/xrpc/com.atproto.repo.getRecord`)) {
        const q = new URL(url).searchParams;
        if (q.get('collection') === COLLECTIONS.arenaChannel) return record ? json(record) : missing(400);
        if (q.get('collection') === ARENA_MIRROR_BLOCK_NSID && mirrored.includes(q.get('rkey'))) {
          return json({
            uri: `at://${ME_DID}/${ARENA_MIRROR_BLOCK_NSID}/${q.get('rkey')}`,
            cid: 'bafyreimirrored',
            value: { $type: ARENA_MIRROR_BLOCK_NSID, kind: 'image' },
          });
        }
        return missing(400);
      }
      if (url.startsWith(`${ORIGIN}/api/arena`)) {
        const body = url.includes(encodeURIComponent('/contents')) ? newest : channel;
        return body ? json(body) : missing(429);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
  return calls;
}

const arenaCalls = (calls) => calls.filter((u) => u.startsWith(`${ORIGIN}/api/arena`));

describe('galleryBlock', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('finds a block in the build’s snapshot without asking are.na', async () => {
    const calls = stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(1), held(22934342)] } });
    const found = await galleryBlock(SLUG, '22934342', ORIGIN);
    expect(found.block.id).toBe(22934342);
    expect(found.gallery.title).toBe('weird dog photos only');
    expect(arenaCalls(calls)).toHaveLength(0);
  });

  it('looks for a block newer than the build among the channel’s newest connections', async () => {
    const calls = stubFetch({
      snapshot: { gallery: GALLERY, blocks: [held(1)] },
      newest: { data: [arenaImage(99), arenaImage(21877625)] },
    });
    const found = await galleryBlock(SLUG, '21877625', ORIGIN);
    expect(found.block.id).toBe(21877625);
    expect(found.block.large).toBe('https://images.are.na/large/21877625');
    const [contents] = arenaCalls(calls);
    expect(decodeURIComponent(contents)).toContain('sort=created_at_desc');
  });

  it('resolves nothing for a block the gallery doesn’t hold', async () => {
    stubFetch({
      snapshot: { gallery: GALLERY, blocks: [held(1)] },
      newest: { data: [arenaImage(99)] },
    });
    expect(await galleryBlock(SLUG, '5', ORIGIN)).toBeNull();
  });

  it('asks nobody about an address that isn’t a block id', async () => {
    const calls = stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(1)] } });
    expect(await galleryBlock(SLUG, 'not-a-block', ORIGIN)).toBeNull();
    expect(await galleryBlock(SLUG, '007', ORIGIN)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('reads a gallery published since the build from its record', async () => {
    stubFetch({
      record: {
        uri: `at://${ME_DID}/${COLLECTIONS.arenaChannel}/${SLUG}`,
        cid: 'bafy',
        value: { $type: COLLECTIONS.arenaChannel, arenaSlug: SLUG },
      },
      channel: { slug: SLUG, title: 'weird dog photos only', counts: { blocks: 224 } },
      newest: { data: [arenaImage(21877625)] },
    });
    const found = await galleryBlock(SLUG, '21877625', ORIGIN);
    expect(found.gallery.title).toBe('weird dog photos only');
    expect(found.gallery.blockCount).toBe(224);
  });

  it('resolves nothing in a gallery the record hides', async () => {
    stubFetch({
      record: {
        uri: `at://${ME_DID}/${COLLECTIONS.arenaChannel}/${SLUG}`,
        value: { $type: COLLECTIONS.arenaChannel, arenaSlug: SLUG, enabled: false },
      },
      newest: { data: [arenaImage(21877625)] },
    });
    expect(await galleryBlock(SLUG, '21877625', ORIGIN)).toBeNull();
  });
});

describe('blockMeta', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('titles an unnamed picture after its gallery and asks for the block’s own card', async () => {
    stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(22934342)] } });
    const meta = await blockMeta(`/curating/${SLUG}/22934342`, ORIGIN);
    expect(meta.title).toBe('weird dog photos only');
    expect(meta.description).toBe('One of 223 blocks in weird dog photos only.');
    expect(meta.imageAlt).toBe('A picture from weird dog photos only');
    expect(meta.atUri).toBeNull();
    expect(meta.date).toBe('2024-11-02T12:54:51Z');
    expect(meta.canonicalPath).toBe(`/curating/${SLUG}/22934342`);
    expect(meta.ogQuery).toBe(`gallery=${SLUG}&block=22934342`);
  });

  it('names the block’s copy in the are.na mirror as the page’s record', async () => {
    stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(22934342)] }, mirrored: ['22934342'] });
    const meta = await blockMeta(`/curating/${SLUG}/22934342`, ORIGIN);
    expect(meta.atUri).toBe(`at://${ME_DID}/${ARENA_MIRROR_BLOCK_NSID}/22934342`);
    expect(meta.cid).toBe('bafyreimirrored');
    expect(meta.nsid).toBe(ARENA_MIRROR_BLOCK_NSID);
  });

  it('names no record for a block the mirror hasn’t reached, and still resolves it', async () => {
    stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(22934342)] } });
    const meta = await blockMeta(`/curating/${SLUG}/22934342`, ORIGIN);
    expect(meta.title).toBe('weird dog photos only');
    expect(meta.atUri).toBeNull();
  });

  it('titles a named block after itself, and a text block after its words', async () => {
    stubFetch({
      snapshot: {
        gallery: GALLERY,
        blocks: [
          held(1, { type: 'link', title: 'Polysemy - Wikipedia', sourceTitle: 'Polysemy - Wikipedia', sourceUrl: 'https://en.wikipedia.org/wiki/Polysemy' }),
          { id: 2, type: 'text', text: 'misanthrope', connectedAt: null },
        ],
      },
    });
    expect((await blockMeta(`/curating/${SLUG}/1`, ORIGIN)).title).toBe('Polysemy - Wikipedia');
    const words = await blockMeta(`/curating/${SLUG}/2`, ORIGIN);
    expect(words.title).toBe('misanthrope');
    expect(words.imageAlt).toBe('misanthrope');
  });

  it('is null for anything but a block path', async () => {
    stubFetch({ snapshot: { gallery: GALLERY, blocks: [held(1)] } });
    expect(await blockMeta(`/curating/${SLUG}`, ORIGIN)).toBeNull();
    expect(await blockMeta(`/listening/albums/x`, ORIGIN)).toBeNull();
    expect(await blockMeta(`/curating/${SLUG}/1/2`, ORIGIN)).toBeNull();
  });
});
