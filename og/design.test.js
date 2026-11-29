// The post card's geometry, read off the element tree rather than a rendered
// PNG: where the plates go, how many there are, and what the words column
// holds. The renders themselves are checked by eye (see api/og.js); these pin
// the arithmetic that has to stay true at every hour of the sky.

import { describe, it, expect } from 'vitest';
import { ogElement, THEMES, quoteLines, textWidth } from './design.js';

const SRC = 'data:image/jpeg;base64,AAAA';

/** Every node in the tree, depth first. */
function nodes(el, out = []) {
  if (!el || typeof el !== 'object') return out;
  out.push(el);
  const kids = el.props?.children;
  for (const k of Array.isArray(kids) ? kids : [kids]) nodes(k, out);
  return out;
}

/** The text of every leaf that holds a string. */
const texts = (el) =>
  nodes(el)
    .map((n) => n.props?.children)
    .flatMap((c) => (Array.isArray(c) ? c : [c]))
    .filter((c) => typeof c === 'string');

/** The boxes that hold a picture, as { left, top, width, height }. */
const plates = (el) =>
  nodes(el)
    .filter((n) => n.type === 'div' && (n.props.children || []).some((c) => c?.type === 'img' && c.props.src === SRC))
    .map((n) => ({ left: n.props.style.left, top: n.props.style.top, width: n.props.style.width, height: n.props.style.height }));

const card = (post, verb = 'posting') =>
  ogElement({ post, verb, nsid: 'app.bsky.feed.post', folio: '12,227', theme: THEMES.light });

describe('the post card', () => {
  it('rules a single photo onto the grid, right edge on the page guide', () => {
    const [plate] = plates(card({ text: 'gm from cooper', photos: [{ src: SRC, aspect: 4 / 3 }] }));
    // 2½P to 7P, and 4:3 at that height is 420 wide: the widest a plate goes.
    expect(plate).toEqual({ left: 1110 - 420, top: 175, width: 420, height: 315 });
  });

  it('keeps a tall screenshot from becoming a sliver', () => {
    const [plate] = plates(card({ text: 'x', photos: [{ src: SRC, aspect: 0.4 }] }));
    expect(plate.width).toBe(210);
    expect(plate.left + plate.width).toBe(1110);
  });

  it('lays out two, three and four photos the way the app does', () => {
    const photos = (n) => Array.from({ length: n }, () => ({ src: SRC, aspect: 1 }));
    const two = plates(card({ text: 'x', photos: photos(2) }));
    expect(two.map((p) => p.height)).toEqual([315, 315]);
    const three = plates(card({ text: 'x', photos: photos(3) }));
    // The first fills the left half; the other two stack on the right.
    expect(three[0].height).toBe(315);
    expect(three[1].top).toBe(175);
    expect(three[2].top + three[2].height).toBe(490);
    // Every cell's outer edges land on the guide and the rule, to the pixel.
    const four = plates(card({ text: 'x', photos: photos(4) }));
    expect(four).toHaveLength(4);
    for (const p of [...two, ...three, ...four]) {
      expect(p.top).toBeGreaterThanOrEqual(175);
      expect(p.top + p.height).toBeLessThanOrEqual(490);
      expect(p.left + p.width).toBeLessThanOrEqual(1110);
    }
    expect(Math.max(...four.map((p) => p.left + p.width))).toBe(1110);
    expect(Math.max(...four.map((p) => p.top + p.height))).toBe(490);
  });

  it('draws no plate at all for a post without photos', () => {
    expect(plates(card({ text: 'True.', photos: [], author: { name: 'Anisota', handle: 'anisota.net' } }, 'reposting'))).toEqual([]);
  });

  it('quotes somebody else’s words under their name and handle', () => {
    const t = texts(
      card({ text: 'new dispatch!', photos: [], author: { name: 'Poe', handle: 'poe.atpota.to', avatar: null } }, 'reposting'),
    );
    expect(t).toContain('Poe');
    expect(t).toContain('@poe.atpota.to');
    expect(t).toContain('“new dispatch!”');
    expect(t).toContain('reposting');
  });

  it('leaves Dame’s own words unquoted', () => {
    expect(texts(card({ text: 'gm from cooper', photos: [{ src: SRC, aspect: 1 }] }))).toContain('gm from cooper');
  });

  it('sets a name written in fancy letters in the card’s own face', () => {
    const t = texts(card({ text: 'hi', photos: [], author: { name: '𝕮𝖍𝖆𝖗𝖑𝖎𝖊 ✨', handle: 'charliewil.co' } }, 'reposting'));
    expect(t).toContain('Charlie ✨');
  });

  it('captions a photo-only post by its alt text, and a bare one plainly', () => {
    expect(texts(card({ text: '', caption: 'a sunset', photos: [{ src: SRC, aspect: 1 }] }))).toContain('a sunset');
    expect(texts(card({ text: '', standIn: 'A photo', photos: [{ src: SRC, aspect: 1 }] }))).toContain('A photo');
  });
});

describe('the quote card', () => {
  // The column runs from the divider to the page guide.
  const COL = 1110 - 320;
  const quoteCard = (text, title = 'On Attie, atproto, and AI') =>
    ogElement({ quote: { text, title, section: 'blogging' }, nsid: 'site.standard.document', folio: '12,230', theme: THEMES.light });
  /** Every text leaf as { text, top, size }, top being the box's top edge. */
  const lines = (el) =>
    nodes(el)
      .filter((n) => typeof n.props?.children?.[0] === 'string' && n.props.style?.fontSize)
      .map((n) => ({ text: n.props.children[0], top: n.props.style.top, size: n.props.style.fontSize }));

  it('sets a line or two at nearly headline size, on the coarse rules', () => {
    const { size, pitch, lines: set } = quoteLines('Don’t miss the Atmosphere for the blue sky.', COL);
    expect(size).toBe(54);
    expect(pitch).toBe(70);
    expect(set.join(' ')).toBe('“Don’t miss the Atmosphere for the blue sky.”');
  });

  it('steps a paragraph down to body copy, seven lines at most, every one inside the column', () => {
    const para =
      'The contentious discussions from that week were in one way or another a continuation of the recurring “Bluesky is dying” discourse that has been popping up at least once a quarter. I think it’s worth slowing down and asking what people actually mean by that, because the protocol and the app are not the same thing, and conflating them leads us wrong.';
    const { size, pitch, lines: set } = quoteLines(para, COL);
    expect(pitch).toBe(35);
    expect(set.length).toBeLessThanOrEqual(7);
    for (const l of set) expect(textWidth(l, size)).toBeLessThanOrEqual(COL);
    // Nothing was cut: the whole passage is on the card.
    expect(set.join(' ')).toBe(`“${para}”`);
  });

  it('keeps the closing mark when a passage is too wide for any size', () => {
    const wide = Array.from({ length: 80 }, () => 'MMMM wwww').join(' ');
    const { lines: set, size } = quoteLines(wide, COL);
    expect(set).toHaveLength(7);
    expect(set[6].endsWith('…”')).toBe(true);
    for (const l of set) expect(textWidth(l, size)).toBeLessThanOrEqual(COL);
  });

  it('credits the essay one coarse row under the passage', () => {
    const el = quoteCard('Don’t miss the Atmosphere for the blue sky.');
    const set = lines(el);
    // The credit is a row (a rule, then the title), sized and placed as one.
    const row = nodes(el).find((n) =>
      (n.props?.children || []).some?.((c) => c?.props?.children?.[0] === 'On Attie, atproto, and AI'),
    );
    expect(row).toBeTruthy();
    const title = { top: row.props.style.top, size: row.props.style.fontSize };
    const last = set.filter((l) => l.text.startsWith('“') || l.text.endsWith('”')).pop();
    // Baselines, from the boxes' tops: two lines at 54 on rules 202 and 272,
    // the credit at 28 on 342.
    const baseline = (l) => Math.round(l.top + 0.752 * l.size);
    expect(baseline(last)).toBe(272);
    expect(baseline(title)).toBe(342);
    expect(texts(el)).toContain('blogging');
    expect(texts(el)).toContain('site.standard.document');
  });
});

describe('the newsletter card', () => {
  const letterCard = (letter) =>
    ogElement({
      letter,
      pathname: '/blogging/subscribe',
      nsid: 'site.standard.publication',
      folio: '12,230',
      theme: THEMES.light,
    });

  it('draws the email: its title, the From, an empty To and the latest post as Subject', () => {
    const words = texts(letterCard({ title: 'Letters from dame.is', subject: 'On Attie, atproto, and AI' }));
    for (const w of ['Letters from dame.is', 'from', 'to', 'subject', 'dame.is blogging', 'you@example.com', 'Subscribe', 'On Attie, atproto, and AI', 'site.standard.publication']) {
      expect(words).toContain(w);
    }
  });

  it('keeps a long subject to its one row', () => {
    const subject = 'Building an ATProto-based membership and feature gating system for Anisota, and everything that came after it';
    const words = texts(letterCard({ title: 'Letters', subject }));
    const line = words.find((w) => w.startsWith('Building an ATProto'));
    expect(line).not.toBe(subject);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('the guestbook card', () => {
  const bookCard = (guestbook) =>
    ogElement({
      guestbook,
      pathname: '/welcoming',
      nsid: 'is.dame.guestbook.entry',
      folio: '12,234',
      theme: THEMES.light,
    });
  /** Every positioned line of text, as { text, style }. */
  const lines = (el) =>
    nodes(el)
      .filter((n) => n.type === 'div' && typeof n.props.children?.[0] === 'string' && n.props.style.position === 'absolute')
      .map((n) => ({ text: n.props.children[0], style: n.props.style }));

  it('heads the list Guestbook, counts the book in the gutter, and leads each row with the name', () => {
    const el = bookCard({
      count: 36,
      signers: [
        { name: '@byjp.me', place: 'London, UK' },
        { name: '@ticketmasterceo.com', place: 'LAX terminal 3' },
      ],
    });
    const all = lines(el);
    const find = (text) => all.find((l) => l.text === text);
    expect(find('Guestbook')).toBeTruthy();
    expect(find('36').style.left).toBe(90);
    // The name sits on the column's left edge; its place on the page guide.
    expect(find('@byjp.me').style.left).toBe(320);
    expect(find('London, UK').style.right).toBe(90);
    expect(find('London, UK').style.fontStyle).toBe('italic');
    // Each place shares its name's baseline.
    expect(find('LAX terminal 3').style.top).toBeCloseTo(find('@ticketmasterceo.com').style.top + (30 - 24) * 0.752, 6);
    expect(texts(el)).toContain('is.dame.guestbook.entry');
  });

  it('cuts a long place to the room its name leaves, and lets a placeless row stand alone', () => {
    const place = 'the space in between the monitor glow and the darkness, and then some more of it besides';
    const words = texts(
      bookCard({
        count: 2,
        signers: [
          { name: '@fancy11111.eurosky.social', place },
          { name: 'Kuba', place: '' },
        ],
      }),
    );
    const cut = words.find((w) => w.startsWith('the space'));
    expect(cut).not.toBe(place);
    expect(cut.endsWith('…')).toBe(true);
    expect(textWidth('@fancy11111.eurosky.social', 30) + 32 + textWidth(cut, 24)).toBeLessThanOrEqual(790);
    expect(words).toContain('Kuba');
  });

  it('cuts a place with no spaces in it by the letter', () => {
    const url = 'https://example.com/an/extraordinarily/long/address/with/no/spaces/at/all/anywhere/in/it';
    const cut = texts(bookCard({ count: 1, signers: [{ name: '@x.com', place: url }] })).find((w) => w.startsWith('https://'));
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.length).toBeLessThan(url.length);
  });

  it('sets a name written in fancy letters in the card’s own face', () => {
    expect(texts(bookCard({ count: 1, signers: [{ name: '𝕮𝖍𝖆𝖗𝖑𝖎𝖊', place: '' }] }))).toContain('Charlie');
  });

  it('offers an empty book’s first line', () => {
    const words = texts(bookCard({ count: 0, signers: [] }));
    expect(words).toContain('The first line is yours.');
    expect(words).toContain('0');
  });
});

describe('the curating board card', () => {
  const boardCard = (channel) =>
    ogElement({ channel, pathname: '/curating', nsid: 'is.dame.arena.channel', folio: '12,246', theme: THEMES.light });
  const image = { type: 'image', src: SRC };

  it('lays fourteen blocks in two rows of seven, from the third rule to the seventh, guide to guide', () => {
    const blocks = Array.from({ length: 20 }, () => image);
    const tiles = plates(boardCard({ title: 'weird dog photos only', blockCount: 223, age: '2 years old', blocks }));
    expect(tiles).toHaveLength(14);
    expect(Math.min(...tiles.map((t) => t.left))).toBe(90);
    expect(Math.max(...tiles.map((t) => t.left + t.width))).toBeCloseTo(1110, 0);
    expect(Math.min(...tiles.map((t) => t.top))).toBe(210);
    expect(Math.max(...tiles.map((t) => t.top + t.height))).toBe(490);
  });

  it('sets a text block’s words in its box, and names the board with its count and age', () => {
    const words = texts(
      boardCard({ title: 'words i’d never heard of until now', blockCount: 1, age: '2 years old', blocks: [{ type: 'text', text: 'Ersatz' }] }),
    );
    expect(words).toContain('Ersatz');
    expect(words).toContain('words i’d never heard of until now');
    expect(words).toContain('1 block · 2 years old');
    expect(words).toContain('day 12,246');
  });

  it('cuts a long name to the one line the facts leave it', () => {
    const title = 'there are ‘we didn’t start the fires’ by billy joel everywhere for those with eyes to see';
    const head = texts(boardCard({ title, blockCount: 583, age: '1 year old', blocks: [image] })).find((w) => w.startsWith('there are'));
    expect(head).not.toBe(title);
    expect(head.endsWith('…')).toBe(true);
  });
});

describe('the curating block card', () => {
  const blockCard = (block) =>
    ogElement({ block, pathname: '/curating', nsid: 'is.dame.arena.channel', folio: '12,259', theme: THEMES.light });
  const base = { type: 'image', name: '', gallery: 'weird dog photos only', connected: 'November 2, 2024' };

  it('draws the picture whole, centred, between the top band and the foot, guide to guide at most', () => {
    const shapes = [1937 / 2560, 1235 / 927, 4, 1 / 4];
    for (const aspect of shapes) {
      const [plate] = plates(blockCard({ ...base, image: { src: SRC, aspect } }));
      expect(plate.width / plate.height, String(aspect)).toBeCloseTo(aspect, 1);
      expect(plate.left).toBeGreaterThanOrEqual(90);
      expect(plate.left + plate.width).toBeLessThanOrEqual(1110);
      // Centred to the pixel; an odd width can't split evenly.
      expect(Math.abs(plate.left + plate.width / 2 - 600)).toBeLessThanOrEqual(1);
      expect(plate.top).toBe(105);
      expect(plate.top + plate.height).toBeLessThanOrEqual(525);
    }
  });

  it('names the board in the breadcrumb, and the block at the foot when it has a name', () => {
    const unnamed = texts(blockCard({ ...base, image: { src: SRC, aspect: 1 } }));
    expect(unnamed).toContain('weird dog photos only');
    expect(unnamed).toContain('day 12,259');
    const named = texts(blockCard({ ...base, name: 'Dougie Wallace', image: { src: SRC, aspect: 1 } }));
    expect(named).toContain('Dougie Wallace');
    expect(named).toContain('weird dog photos only');
  });

  it('cuts a long board name in the breadcrumb', () => {
    const gallery = 'there are ‘we didn’t start the fires’ by billy joel everywhere for those with eyes to see';
    const words = texts(blockCard({ ...base, gallery, image: { src: SRC, aspect: 1 } }));
    const leaf = words.find((w) => w.startsWith('there are'));
    expect(leaf).not.toBe(gallery);
    expect(leaf.endsWith('…')).toBe(true);
  });

  it('sets the name in place of a picture that didn’t load, rather than an empty frame', () => {
    const named = blockCard({ ...base, name: 'Dougie Wallace', image: null });
    expect(plates(named)).toHaveLength(0);
    expect(texts(named)).toContain('Dougie Wallace');
    expect(texts(named)).toContain('weird dog photos only');
    // Unnamed, the board is the words, and isn't credited a second time.
    const unnamed = texts(blockCard({ ...base, image: null }));
    expect(unnamed.filter((w) => w === 'weird dog photos only')).toHaveLength(1);
  });

  it('sets a text block’s words bare, credited with its board', () => {
    const words = texts(blockCard({ ...base, type: 'text', text: 'misanthrope', image: null }));
    expect(words).toContain('misanthrope');
    expect(words.some((w) => w.includes('“'))).toBe(false);
    expect(words).toContain('weird dog photos only');
  });
});

describe('quoteLines without marks', () => {
  it('sets the words bare and cuts without a closing mark', () => {
    expect(quoteLines('misanthrope', 790, { marks: false }).lines).toEqual(['misanthrope']);
    const wide = Array.from({ length: 80 }, () => 'MMMM wwww').join(' ');
    const { lines: set } = quoteLines(wide, 790, { marks: false });
    expect(set[set.length - 1].endsWith('…')).toBe(true);
  });
});
