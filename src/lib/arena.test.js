// How a gallery orders its blocks. The site had exactly one order — are.na's
// own position order — until the channel record could ask for another, and the
// interesting cases are the ones where "newest" and "position" disagree.

import { describe, it, expect } from 'vitest';
import {
  orderBlocks,
  orderGalleries,
  galleryFacts,
  channelAge,
  resolveBlockOrder,
  resolveGalleryOrder,
  arenaText,
  pickCoverThumb,
  normalizeBlock,
  arenaChannelSlug,
  DEFAULT_BLOCK_ORDER,
  isBlockId,
  blockPath,
  findBlock,
  blockName,
  blockCredit,
  blockCopy,
} from './arena.js';
import { videoEmbedSrc } from './videoEmbed.js';

/** Blocks as they come off are.na: position order, each with a connection date. */
const block = (id, connectedAt, extra = {}) => ({ id, type: 'image', connectedAt, ...extra });

// Position order and connection order deliberately disagree here: block 2 was
// added last but sits second, the way a hand-reordered channel reads.
const CHANNEL = [
  block(1, '2025-01-30T15:10:52Z'),
  block(2, '2026-08-02T01:05:27Z'),
  block(3, '2025-06-01T00:00:00Z'),
  block(4, '2025-02-05T05:20:09Z'),
];

const ids = (list) => list.map((b) => b.id);

describe('orderBlocks', () => {
  it('opens on the newest blocks by default', () => {
    expect(DEFAULT_BLOCK_ORDER).toBe('newest');
    expect(ids(orderBlocks(CHANNEL))).toEqual([2, 3, 4, 1]);
    expect(ids(orderBlocks(CHANNEL, { order: DEFAULT_BLOCK_ORDER }))).toEqual([2, 3, 4, 1]);
  });

  it('leaves are.na’s own order alone when asked for curated, or for nothing it knows', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'curated' }))).toEqual([1, 2, 3, 4]);
    expect(ids(orderBlocks(CHANNEL, { order: 'nonsense' }))).toEqual([1, 2, 3, 4]);
  });

  it('sorts by when a block joined the channel, not by where it sits', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'newest' }))).toEqual([2, 3, 4, 1]);
    expect(ids(orderBlocks(CHANNEL, { order: 'oldest' }))).toEqual([1, 4, 3, 2]);
  });

  it('keeps undated blocks together at the end rather than dating them', () => {
    const withUndated = [...CHANNEL, block(5, null), block(6, 'not a date')];
    expect(ids(orderBlocks(withUndated, { order: 'newest' }))).toEqual([2, 3, 4, 1, 5, 6]);
    expect(ids(orderBlocks(withUndated, { order: 'oldest' }))).toEqual([1, 4, 3, 2, 5, 6]);
  });

  it('deals the same shuffle for one seed and a different one for another', () => {
    const a = ids(orderBlocks(CHANNEL, { order: 'random', seed: 7 }));
    expect(ids(orderBlocks(CHANNEL, { order: 'random', seed: 7 }))).toEqual(a);
    expect(a).toHaveLength(CHANNEL.length);
    expect([...a].sort()).toEqual([1, 2, 3, 4]);
    // Not a guarantee about any one pair of seeds — these two are checked to
    // differ so a shuffle that quietly stopped shuffling would fail here.
    expect(ids(orderBlocks(CHANNEL, { order: 'random', seed: 99 }))).not.toEqual(a);
  });

  it('floats pinned blocks in pin order, whatever the rest is doing', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'newest', pinned: [3, 1] }))).toEqual([3, 1, 2, 4]);
    expect(ids(orderBlocks(CHANNEL, { order: 'oldest', pinned: [3, 1] }))).toEqual([3, 1, 4, 2]);
    const random = ids(orderBlocks(CHANNEL, { order: 'random', seed: 7, pinned: [3, 1] }));
    expect(random.slice(0, 2)).toEqual([3, 1]);
    expect([...random].sort()).toEqual([1, 2, 3, 4]);
  });

  it('places nothing for a pin whose block has left the channel', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'curated', pinned: [999, 2] }))).toEqual([2, 1, 3, 4]);
  });

  it('pins each block once, however many times it is named', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'curated', pinned: [2, 2, 3] }))).toEqual([2, 3, 1, 4]);
  });

  it('matches pins across the string/number line', () => {
    expect(ids(orderBlocks(CHANNEL, { order: 'curated', pinned: ['3'] }))).toEqual([3, 1, 2, 4]);
  });

  it('never hands back the array it was given', () => {
    const input = [...CHANNEL];
    const out = orderBlocks(input, { order: 'newest' });
    expect(out).not.toBe(input);
    expect(ids(input)).toEqual([1, 2, 3, 4]);
  });

  it('survives the empty and the malformed', () => {
    expect(orderBlocks(null)).toEqual([]);
    expect(orderBlocks([])).toEqual([]);
    expect(orderBlocks(undefined, { order: 'random', seed: 1 })).toEqual([]);
    expect(ids(orderBlocks([null, block(1, null), undefined]))).toEqual([1]);
  });
});

describe('resolveBlockOrder / resolveGalleryOrder', () => {
  it('passes a known order through and turns anything else into the default', () => {
    expect(resolveBlockOrder('random')).toBe('random');
    expect(resolveBlockOrder('curated')).toBe('curated');
    expect(resolveBlockOrder(undefined)).toBe('newest');
    expect(resolveBlockOrder('sideways')).toBe('newest');
    expect(resolveGalleryOrder('title')).toBe('title');
    expect(resolveGalleryOrder(null)).toBe('recent');
    expect(resolveGalleryOrder('newest')).toBe('recent');
  });
});

describe('orderGalleries', () => {
  // In the records' `order`, the way loadGalleries hands them over.
  const INDEX = [
    { slug: 'b', title: 'Burned-in captions', order: 0, updatedAt: '2026-03-01T00:00:00Z' },
    { slug: 'w', title: 'weird dog photos only', order: 0, updatedAt: '2026-10-20T00:00:00Z' },
    { slug: 'n', title: 'No date', order: 0, updatedAt: null },
    { slug: 'a', title: 'Annihilation', order: 0, updatedAt: '2026-07-11T00:00:00Z' },
    { slug: 'f', title: 'Fires', order: 10, updatedAt: '2026-10-28T00:00:00Z' },
  ];
  const slugs = (list) => list.map((g) => g.slug);

  it('puts the most recently changed channel first by default, undated last', () => {
    expect(slugs(orderGalleries(INDEX))).toEqual(['f', 'w', 'a', 'b', 'n']);
  });

  it('keeps the records’ own order for curated, ties as they came', () => {
    expect(slugs(orderGalleries(INDEX, 'curated'))).toEqual(['b', 'w', 'n', 'a', 'f']);
  });

  it('sorts a–z by title without caring about case', () => {
    expect(slugs(orderGalleries(INDEX, 'title'))).toEqual(['a', 'b', 'f', 'n', 'w']);
  });

  it('never hands back the array it was given, and survives nothing', () => {
    expect(orderGalleries(INDEX)).not.toBe(INDEX);
    expect(slugs(INDEX)).toEqual(['b', 'w', 'n', 'a', 'f']);
    expect(orderGalleries(null)).toEqual([]);
  });
});

describe('galleryFacts / channelAge', () => {
  const now = new Date('2026-10-29T17:00:00Z');

  it('reads updated, count and age in that order', () => {
    expect(
      galleryFacts(
        { updatedAt: '2026-10-29T15:00:00Z', blockCount: 250, createdAt: '2024-03-11T21:51:00Z' },
        now,
      ),
    ).toEqual(['Updated October 29, 2026', '250 blocks', '2 years old']);
  });

  it('says block for one, and leaves out what it doesn’t know', () => {
    expect(galleryFacts({ blockCount: 1 }, now)).toEqual(['1 block']);
    expect(galleryFacts({ updatedAt: 'not a date', blockCount: null }, now)).toEqual([]);
    expect(galleryFacts(undefined, now)).toEqual([]);
  });

  it('turns relative days into an age', () => {
    expect(channelAge('2026-10-29T13:00:00Z', now)).toBe('new today');
    expect(channelAge('2026-10-28T13:00:00Z', now)).toBe('1 day old');
    expect(channelAge('2026-10-08T13:00:00Z', now)).toBe('3 weeks old');
    expect(channelAge(null, now)).toBe('');
  });
});

describe('arenaText', () => {
  it('reads are.na’s rich text without handing React an object', () => {
    expect(arenaText({ plain: 'plain', markdown: 'md', html: '<p>x</p>' })).toBe('plain');
    expect(arenaText({ markdown: 'md' })).toBe('md');
    expect(arenaText('already a string')).toBe('already a string');
    expect(arenaText(null)).toBe('');
  });
});

describe('pickCoverThumb', () => {
  const withThumb = (id) => ({ id, thumb: { src: `https://example/${id}.jpg` } });

  it('honours the chosen block, then the first one that has a picture', () => {
    const blocks = [{ id: 1, type: 'text' }, withThumb(2), withThumb(3)];
    expect(pickCoverThumb(blocks, 3).src).toBe('https://example/3.jpg');
    expect(pickCoverThumb(blocks).src).toBe('https://example/2.jpg');
    expect(pickCoverThumb(blocks, 999).src).toBe('https://example/2.jpg');
    expect(pickCoverThumb([{ id: 1, type: 'text' }])).toBeNull();
  });
});

describe('normalizeBlock', () => {
  // Trimmed from a real v3 contents page: are.na turns a YouTube link into an
  // Embed block, with the video's poster as its image.
  const EMBED = {
    id: 48229768,
    type: 'Embed',
    title: 'some video',
    source: { url: 'https://youtube.com/watch?v=o_TlE_U_X3c&si=d717hF8V47tZyVsR', title: 'some video' },
    embed: { url: null, type: 'video', width: 640, height: 360, html: '<iframe></iframe>' },
    image: {
      src: 'https://d2w9rnfcy7mm78.cloudfront.net/48229768/original.jpeg',
      width: 480,
      height: 360,
      small: { src: 'https://images.are.na/small', src_2x: 'https://images.are.na/small2x' },
      large: { src: 'https://images.are.na/large' },
    },
    connection: { position: 2, connected_at: '2026-07-26T02:26:00Z' },
  };

  it('keeps an Embed block as a captioned tile that knows its player size', () => {
    const n = normalizeBlock(EMBED);
    expect(n).toMatchObject({
      id: 48229768,
      type: 'embed',
      thumb: { src: 'https://images.are.na/small', src2x: 'https://images.are.na/small2x' },
      large: 'https://images.are.na/large',
      sourceUrl: 'https://youtube.com/watch?v=o_TlE_U_X3c&si=d717hF8V47tZyVsR',
      sourceTitle: 'some video',
      embed: { width: 640, height: 360 },
      position: 2,
    });
  });

  it('gives only embeds an embed field', () => {
    expect(normalizeBlock({ ...EMBED, type: 'Link' })).not.toHaveProperty('embed');
  });

  it('still drops what it has no tile for', () => {
    expect(normalizeBlock({ ...EMBED, image: null })).toBeNull();
    expect(normalizeBlock({ ...EMBED, type: 'Attachment' })).toBeNull();
    expect(normalizeBlock({ ...EMBED, type: 'Channel' })).toBeNull();
  });
});

describe('arenaChannelSlug', () => {
  it('reads the slug out of the ways a channel link gets copied', () => {
    const slug = 'weird-dog-photos-only';
    expect(arenaChannelSlug('https://www.are.na/dame/weird-dog-photos-only')).toBe(slug);
    expect(arenaChannelSlug('https://are.na/dame/weird-dog-photos-only/')).toBe(slug);
    expect(arenaChannelSlug('are.na/dame/weird-dog-photos-only?sort=newest#top')).toBe(slug);
    expect(arenaChannelSlug('  www.are.na/channel/weird-dog-photos-only\n')).toBe(slug);
    expect(arenaChannelSlug('https://www.are.na/dame/spiritual-computing-pje0ngy1pke')).toBe(
      'spiritual-computing-pje0ngy1pke',
    );
  });

  it('takes a bare slug as it is', () => {
    expect(arenaChannelSlug('weird-dog-photos-only')).toBe('weird-dog-photos-only');
    expect(arenaChannelSlug('Weird-Dog-Photos-Only')).toBe('weird-dog-photos-only');
  });

  it('has nothing for a link that isn’t a channel', () => {
    expect(arenaChannelSlug('https://www.are.na/block/35172379')).toBeNull();
    expect(arenaChannelSlug('https://www.are.na/dame')).toBeNull();
    expect(arenaChannelSlug('https://www.are.na/')).toBeNull();
    expect(arenaChannelSlug('https://example.com/dame/weird-dog-photos-only')).toBeNull();
    expect(arenaChannelSlug('https://notare.na/dame/weird-dog-photos-only')).toBeNull();
    expect(arenaChannelSlug('weird dog photos only')).toBeNull();
    expect(arenaChannelSlug('')).toBeNull();
    expect(arenaChannelSlug(null)).toBeNull();
  });
});

describe('videoEmbedSrc', () => {
  it('finds the player behind the ways a YouTube link gets shared', () => {
    const player = 'https://www.youtube.com/embed/o_TlE_U_X3c';
    expect(videoEmbedSrc('https://youtube.com/watch?v=o_TlE_U_X3c&si=abc')).toBe(player);
    expect(videoEmbedSrc('https://youtu.be/o_TlE_U_X3c?si=abc')).toBe(player);
    expect(videoEmbedSrc('https://m.youtube.com/shorts/o_TlE_U_X3c')).toBe(player);
    expect(videoEmbedSrc('https://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871');
  });

  it('has nothing for a host it can’t frame', () => {
    expect(videoEmbedSrc('https://soundcloud.com/someone/track')).toBeNull();
    expect(videoEmbedSrc('not a url')).toBeNull();
    expect(videoEmbedSrc(null)).toBeNull();
  });
});

describe('one block on a page of its own', () => {
  it('takes only an are.na id as a block address', () => {
    expect(isBlockId('22934342')).toBe(true);
    expect(isBlockId(22934342)).toBe(true);
    for (const v of ['', '0', '007', 'abc', '12a', '1'.repeat(13), null, undefined]) {
      expect(isBlockId(v), String(v)).toBe(false);
    }
  });

  it('addresses a block under its gallery, and finds it by id', () => {
    expect(blockPath('weird-dog-photos-only', 22934342)).toBe('/curating/weird-dog-photos-only/22934342');
    const blocks = [{ id: 1 }, { id: 22934342 }];
    expect(findBlock(blocks, '22934342')).toBe(blocks[1]);
    expect(findBlock(blocks, '5')).toBeNull();
    expect(findBlock(null, '1')).toBeNull();
  });

  it('names a block after itself, never after its file', () => {
    expect(blockName({ type: 'image', title: 'Dougie Wallace' })).toBe('Dougie Wallace');
    expect(blockName({ type: 'image', title: '35614-scaled.jpg' })).toBe('');
    // Saved off an address, query and all.
    expect(blockName({ type: 'image', title: '450840422_1491_n.jpg?stp=dst-jpg_e35' })).toBe('');
    expect(blockName({ type: 'link', title: 'x', sourceTitle: 'Polysemy - Wikipedia' })).toBe('Polysemy - Wikipedia');
    expect(blockName({ type: 'embed', sourceUrl: 'https://www.youtube.com/watch?v=abc' })).toBe('youtube.com');
    expect(blockName({ type: 'text', text: 'misanthrope' })).toBe('');
  });

  it('credits are.na, the day it was added and its size, leaving out what it doesn’t know', () => {
    expect(blockCredit({ connectedAt: '2024-11-02T12:54:51Z', width: 1937, height: 2560 })).toBe(
      'are.na · connected November 2, 2024 · 1937×2560',
    );
    expect(blockCredit({ connectedAt: null })).toBe('are.na');
    // A video's player, not its poster.
    expect(blockCredit({ width: 480, height: 360 }, { width: 640, height: 360 })).toBe('are.na · 640×360');
  });

  it('words a block’s page and card', () => {
    const gallery = { title: 'weird dog photos only', blockCount: 223 };
    expect(blockCopy({ type: 'image', title: 'a.jpg', alt: 'a.jpg' }, gallery)).toEqual({
      title: 'weird dog photos only',
      description: 'One of 223 blocks in weird dog photos only.',
      alt: 'A picture from weird dog photos only',
    });
    expect(blockCopy({ type: 'image', title: 'Dougie Wallace', alt: 'two dogs fighting in the surf' }, gallery)).toEqual({
      title: 'Dougie Wallace',
      description: 'One of 223 blocks in weird dog photos only.',
      alt: 'two dogs fighting in the surf, from weird dog photos only',
    });
    const long = 'a '.repeat(80) + 'end';
    const text = blockCopy({ type: 'text', text: long }, { title: 'words', blockCount: 1 });
    expect(text.title.length).toBeLessThanOrEqual(91);
    expect(text.title.endsWith('…')).toBe(true);
    expect(text.description).toBe('A block in words.');
  });
});
