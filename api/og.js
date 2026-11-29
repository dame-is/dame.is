// Vercel serverless function: dynamic Open Graph card generator, powered by
// @vercel/og (satori + resvg). Renders the 1200×630 "notebook / design-layout"
// card defined in og/design.js, with the current Eastern-hour sky-avatar baked
// in beside the breadcrumb so cards drift through the day like the favicon and
// the live avatar.
//
// Usage (from the per-page meta injected by middleware.js):
//   /api/og?page=/blogging          → looks up copy + NSID from og/pages.js
//   /api/og?night=2026-08-18        → one mothing night, with its own moths on it
//   /api/og?play=3msrio…            → one teal.fm play, with its album cover on it
//   /api/og?album=raven-by-kelela   → one album, likewise
//   /api/og?albums=1                → the albums index, as a shelf of covers
//   /api/og?post=3myudozd7n22u      → one of Dame's posts, with its photos on it
//   /api/og?repost=3myuh64psn623    → the post a repost points at, under its
//   /api/og?like=3m…                  author's name (likewise a like)
//   /api/og?doc=3mz4…&quote=a+passage → a passage of an essay, set as a
//                                       quotation (found in the record first)
//   /api/og?subscribe=1             → the newsletter's page, drawn as its email
//   /api/og?guestbook=1             → the guestbook, as its newest signers and
//                                     where they signed from
//   /api/og?channel=weird-dog-photos-only → one curating board, with its blocks on it
//   /api/og?gallery=weird-dog-photos-only&block=22934342 → one block of a board,
//                                     drawn as itself
//   /api/og?title=Foo&subtitle=Bar  → ad-hoc copy
//   /api/og?theme=dark              → dark (green-black) variant
//   /api/og                         → the home "index" card
//
// Node runtime (matches the rest of /api). @vercel/og runs fine here; we pull
// the PNG bytes off the ImageResponse and stream them through `res`.

import { ImageResponse } from '@vercel/og';
import { FONTS } from '../og/assets/fonts.js';
import { ICONS } from '../og/assets/icons.js';
import { easternHour, easternDate, avatarKeys, secondsUntilNextHour, folio } from '../og/time.js';
import { ogElement, themeFromSky, pieceMarks } from '../og/design.js';
import { paletteForHour } from '../src/lib/skyTheme.js';
import { ratioedScale } from '../src/lib/ratioedPalette.js';
import { resolveSkyTuning } from '../og/skyTuning.js';
import { pageMeta, segsFor, cleanPath, HOME_INDEX, DEFAULT } from '../og/pages.js';
import {
  pieceRecord,
  nightSession,
  participantCard,
  participantsCard,
  playRecord,
  albumBySlug,
  albumsIndex,
  postRecord,
  postCardCopy,
  subjectPost,
  subjectCardCopy,
  SUBJECT_CARD_KEYS,
  quotedDocument,
  subscribeCard,
  guestbookCard,
  channelCard,
  galleryBlock,
} from '../og/records.js';
import { lookupArtwork } from './_lib/itunes.js';
import { photoUrl } from '../src/lib/inaturalist.js';
import { nightSpan, photographed } from '../src/lib/mothing.js';
import { formatListenTime } from '../src/lib/albums.js';
import { arenaText, blockName, channelAge } from '../src/lib/arena.js';
import { formatDateFull } from '../src/lib/time.js';
import { artLookupFor, upscaleArtwork } from '../src/lib/musicIds.js';
import { playArtistLine, playTrackName, playedAtOf } from '../src/lib/teal.js';
import { ARENA_MIRROR_BLOCK_NSID, MOTHING_OBSERVATION_NSID } from '../src/config.js';
import { createRequire } from 'node:module';

// The first eleven pieces were measured before records carried their own event
// log and are drawn from this harvest — 27kB, and the only way those cards get
// their marks at all. Required rather than imported so the file traces into the
// serverless bundle without an import attribute; if it doesn't make it, those
// cards lose their marks and keep everything else.
let RATIOED_EVENTS = {};
try {
  RATIOED_EVENTS = createRequire(import.meta.url)('../src/data/ratioedEvents.json');
} catch {
  /* the eleven bundled logs are unavailable; newer pieces carry their own */
}

// The dated follower table, for the same reason and by the same route. Without
// it a participant card loses its audience figure and keeps everything else —
// the breakers whose like was deleted are in no event log at all, so the table
// is the only place their audience is written down.
let RATIOED_AUDIENCE = null;
try {
  RATIOED_AUDIENCE = createRequire(import.meta.url)('../src/data/ratioedAudience.json');
} catch {
  /* the dated table is unavailable; recorded figures still come off the logs */
}

// One family throughout: Crimson Pro (serif) — breadcrumb, title, description,
// and the folio + NSID marginalia (which used to be IBM Plex Mono).
const crimson = (id, weight, style = 'normal') => ({ name: 'Crimson Pro', data: Buffer.from(FONTS[id], 'base64'), weight, style });

const FONT_SET = [
  crimson('300', 300),
  crimson('400', 400),
  crimson('600', 600),
  crimson('700', 700),
  crimson('400i', 400, 'italic'),
  crimson('600i', 600, 'italic'),
];

// Attacker-controlled free-text query params are rendered into the card, so
// clamp their length before they reach Satori — an unbounded `?title=…` is a
// denial-of-wallet / layout-abuse vector. 200 chars is well past any real
// title/subtitle/label the site emits.
const MAX_TEXT = 200;
const clampText = (v) => String(v ?? '').slice(0, MAX_TEXT);
// A quote is longer than any title, but it is only ever searched for in the
// record, never drawn, so this bounds the search rather than the card. Past
// it, no passage the site would link to is that long anyway (QUOTE_MAX_CHARS
// in src/lib/quote.js is 360).
const MAX_QUOTE = 1000;

// How many of a night's moths reach its card, and how long any one image gets
// to answer before the card goes without it.
const NIGHT_PHOTOS = 5;
const PHOTO_TIMEOUT_MS = 4000;

// Album art, at the resolutions the cards actually set it in. The renderer
// rasterises at exactly 1200×630, so anything much past the drawn size is bytes
// nobody sees: a play/album card gives a cover 280px and the shelf gives each
// of five 140px. Apple serves whatever size the URL asks for.
const COVER_SIZE = 400;
const SHELF_COVER_SIZE = 200;
// How many covers reach the albums index card. Five spans the column; past that
// they stop being recognisable at the size a card gets looked at.
const SHELF_COVERS = 5;

// The image types a card will draw. Satori decodes these three and nothing
// else: a WebP or an AVIF it is handed throws, and the whole card fails to
// render rather than going without one picture. SVG is left out on purpose,
// the same rule api/image-proxy.js enforces: a card should never be drawing a
// document somebody else wrote. Every source a card reads asks for a raster
// (iNaturalist and Apple serve JPEG; the Bluesky CDN is asked for `@jpeg`), so
// in practice this only ever turns away something unexpected.
const CARD_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);
// A feed thumbnail is 50–300 KB and an album cover less. Anything this big is
// not the file that was asked for, and would only slow the render down.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * What an image's first bytes say it is, or null for anything a card won't
 * draw. are.na's image server labels a resized PNG `image/png` and sends it
 * as a JPEG, and a data: URI with the wrong type draws as an empty box.
 */
function sniffImageType(bytes) {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  return null;
}

/**
 * One remote image as a data: URI, or null.
 *
 * Satori will happily fetch a remote <img> itself, but then a single dead
 * image throws and takes the whole card down with it, and nothing bounds how
 * long it waits. Pulling the bytes here means one that 404s or hangs is simply
 * dropped and the card draws whatever answered.
 */
async function inlineImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
    if (!res.ok) return null;
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!CARD_IMAGE_TYPES.has(type)) {
      res.body?.cancel?.().catch(() => {});
      return null;
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
      res.body?.cancel?.().catch(() => {});
      return null;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) return null;
    const actual = sniffImageType(bytes);
    if (!actual) return null;
    return `data:${actual};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * The cover for a play, inlined, or null.
 *
 * An album has no artwork of its own anywhere in the play record — the ladder
 * needs a recording (an ISRC, an Apple song id, or a track and an artist to
 * search on), which is why an album's cover is resolved from one of its plays.
 * Every step is allowed to come up empty: a card with no cover is a card, and a
 * card that failed to render is nothing.
 */
async function inlineCover(payload, size = COVER_SIZE) {
  const lookup = artLookupFor(payload);
  if (!Object.keys(lookup).length) return null;
  try {
    const hit = await lookupArtwork(lookup);
    return inlineImage(upscaleArtwork(hit?.artworkUrl100, size));
  } catch {
    return null;
  }
}

/**
 * Everything the night card draws, read back off the session itself so no
 * free text ever reaches the renderer — the URL only ever carries a date.
 */
async function nightCardData(session) {
  const shown = photographed(session).slice(0, NIGHT_PHOTOS);
  const photos = await Promise.all(
    shown.map(async (o) => {
      // `small` is a ~240px variant — a comfortable 2× for the 140px squares
      // the card sets them in, and a fraction of the full-size file's bytes.
      const src = await inlineImage(photoUrl(o.photos[0], 'small'));
      return src ? { src } : null;
    }),
  );
  return {
    // Not drawn. It's here so the handler can stamp the folio with the night's
    // own day, and tell a night still in progress from a finished one when it
    // sets the cache headers.
    date: session.date,
    // The work and which one of it, the way the piece card names a take. The
    // date is the <title>'s job (see og/records.js) and the folio's.
    title: `Mothing, session ${session.number}`,
    moths: session.observationCount,
    species: session.speciesCount,
    span: nightSpan(session),
    photos: photos.filter(Boolean),
  };
}

/**
 * Everything one play's card draws, read back off the record so no free text
 * ever reaches the renderer — the URL only ever carries a record key.
 */
async function playCardData(record) {
  const v = record?.value;
  if (!v) return null;
  const track = playTrackName(v);
  if (!track) return null;
  return {
    track,
    artist: playArtistLine(v),
    album: String(v.releaseName || '').trim(),
    cover: await inlineCover(v),
    // Neither of these is drawn by the card itself. `date` stamps the folio
    // with the day the song was played; `nsid` is the lexicon chip in the
    // margin, read off the record rather than assumed, so a play still held in
    // teal.fm's alpha namespace is labelled as one.
    date: playedAtOf(v) || v.createdAt || null,
    nsid: String(record.uri || '').match(/^at:\/\/[^/]+\/([^/]+)\//)?.[1] || null,
  };
}

/**
 * Everything one album's card draws, off the album index. No "since": the
 * index is built from a window of the newest plays, so an album's first play
 * in it is not its first play here (see albumCardCopy in src/lib/albums.js).
 */
async function albumCardData(album) {
  if (!album?.title) return null;
  return {
    title: album.title,
    artist: album.artist || '',
    plays: album.plays || 0,
    tracks: album.tracks || 0,
    listened: formatListenTime(album.seconds),
    cover: await inlineCover(album.sample),
  };
}

/**
 * Everything a post's card draws, with its pictures inlined. `copy` is
 * og/records.js's reading of the record (postCardCopy / subjectCardCopy), so
 * the words on the card are the words in the head; this only fetches the
 * photos and the author's avatar, every one of them a Bluesky CDN URL built
 * there from a DID and a CID rather than taken off the query string.
 */
async function postCardData(copy, { date = null, nsid = null } = {}) {
  if (!copy) return null;
  const [photos, avatar] = await Promise.all([
    Promise.all(
      copy.photos.map(async (p) => {
        const src = await inlineImage(p.url);
        return src ? { src, aspect: p.aspect } : null;
      }),
    ),
    copy.author?.avatar ? inlineImage(copy.author.avatar) : null,
  ]);
  const drawn = photos.filter(Boolean);
  return {
    text: copy.text,
    caption: copy.caption,
    standIn: copy.standIn,
    alt: copy.alt,
    photos: drawn,
    author: copy.author ? { name: copy.author.name, handle: copy.author.handle, avatar } : null,
    // Not drawn. `short` marks a card that was meant to carry photos and got
    // none of them: it still renders, as the words alone, but is cached like
    // a miss so the next fetch can try the CDN again. `date` stamps the folio
    // and `nsid` the margin, both off the record rather than the query.
    short: copy.photos.length > 0 && drawn.length === 0,
    date,
    nsid,
  };
}

/** The collection an at:// URI names, for a card's margin. */
const nsidOf = (uri) => String(uri || '').match(/^at:\/\/[^/]+\/([^/]+)\//)?.[1] || null;

// How many of a board's blocks reach its card. Images past the first few are
// bytes nobody sees; text blocks cost nothing to fetch.
const CHANNEL_BLOCKS = 14;

/**
 * Everything a curating board's card draws, with its images inlined. A block
 * whose image won't load is left out, and the card draws whatever answered.
 */
async function channelCardData(card) {
  if (!card?.title) return null;
  const blocks = await Promise.all(
    (card.blocks || []).slice(0, CHANNEL_BLOCKS).map(async (b) => {
      if (b.type === 'text') return { type: 'text', text: b.text };
      const src = await inlineImage(b.src);
      return src ? { type: 'image', src, aspect: b.width && b.height ? b.width / b.height : null } : null;
    }),
  );
  const drawn = blocks.filter(Boolean);
  return {
    title: card.title,
    description: card.description || '',
    blockCount: card.blockCount,
    // "2 years old", the same words the gallery page uses.
    age: channelAge(card.createdAt),
    blocks: drawn,
    // Not drawn: a board that had images and lost all of them on the way is
    // cached like a miss, as a post card is.
    short: (card.blocks || []).some((b) => b.type === 'image') && !drawn.some((b) => b.type === 'image'),
  };
}

/**
 * Everything one block's card draws, with its picture inlined: the largest
 * size are.na keeps that isn't the original, then the gallery's own thumbnail
 * if that won't come. A text block is its words.
 */
async function blockCardData(found) {
  const block = found?.block;
  if (!block) return null;
  const gallery = arenaText(found.gallery?.title) || found.gallery?.slug || '';
  const base = {
    type: block.type,
    name: blockName(block),
    gallery,
    connected: block.connectedAt ? formatDateFull(block.connectedAt) : '',
  };
  if (block.type === 'text') return { ...base, text: block.text || '', image: null, short: false };
  const src = (await inlineImage(block.large)) || (await inlineImage(block.thumb?.src2x || block.thumb?.src));
  const w = block.width || block.thumb?.width;
  const hgt = block.height || block.thumb?.height;
  return {
    ...base,
    image: src ? { src, aspect: w && hgt ? w / hgt : null } : null,
    // Not drawn: a picture that didn't come is cached like a miss.
    short: !src,
  };
}

/** Everything the albums index card draws: the totals, and the first few
 *  covers off the shelf. A cover that won't resolve is simply left out. */
async function shelfCardData(index) {
  if (!index?.total) return null;
  const covers = await Promise.all(
    index.albums
      .slice(0, SHELF_COVERS)
      .map((album) => inlineCover(album.sample, SHELF_COVER_SIZE)),
  );
  return {
    total: index.total,
    artists: index.artists,
    plays: index.plays,
    listened: formatListenTime(index.albums.reduce((n, a) => n + (a.seconds || 0), 0)),
    covers: covers.filter(Boolean),
  };
}

export default async function handler(req, res) {
  try {
    const q = req.query || {};
    const now = new Date();

    // Which hour drives the card. Normally the current Eastern hour (in
    // lockstep with the live avatar + favicon); an explicit `hour=0..23`
    // param lets us preview any point in the day (used by the sample renderer).
    const hourParam = q.hour != null && q.hour !== '' ? Number(q.hour) : NaN;
    const hour = Number.isFinite(hourParam) ? ((hourParam % 24) + 24) % 24 : easternHour(now);

    // The day-of-life "folio" is normally today's, but a record card stamps the
    // record's OWN day (its `date`), so a blog post shows the day it was made
    // rather than the day the card was rendered. The avatar + palette still
    // track the current hour — only the day number is pinned to the record.
    let folioAt = now;
    if (q.date) {
      const d = new Date(String(q.date));
      if (!Number.isNaN(d.getTime())) folioAt = d;
    }

    // Palette: the dynamic SKY theme for this hour by default, so cards match
    // the site's own hour-tracking palette — INCLUDING any per-hour tuning saved
    // from the admin "Sky theme studio" (is.dame.sky/self). That override is
    // only installed client-side (useTheme.jsx), so resolve it here from the
    // same snapshot + live PDS the SPA reads and pass it to paletteForHour;
    // otherwise cards render the untuned palette and drift from the live site —
    // most visibly at dawn/dusk, whose raw page derivation is a muddy warm color
    // that reads as an accent wash rather than the tuned background.
    // `theme=light|dark` forces the fixed warm-paper fallbacks (in ogElement).
    const fixed = q.theme === 'light' || q.theme === 'dark';
    const origin = `https://${req.headers['x-forwarded-host'] || req.headers.host || 'dame.is'}`;
    const tuning = fixed ? null : await resolveSkyTuning(origin);
    const theme = fixed ? q.theme : themeFromSky(paletteForHour(hour, tuning));

    // Copy + routing: an explicit `page` wins (canonical per-page card), then a
    // `section`+`label` record card, then ad-hoc title/subtitle, else the home
    // index card.
    let pathname = '/';
    let label = '';
    let subtitle = '';
    let nsid = DEFAULT.nsid;
    let record = false;
    let body = false;
    // A Ratioed piece gets its own card. Only the take (or record key) comes in
    // on the query — everything drawn is read from the record itself, so no
    // free text reaches the renderer and the URL stays short.
    let piece = null;
    let marks = [];
    if (q.piece) {
      const found = await pieceRecord(clampText(q.piece), origin);
      if (found?.value?.take) {
        piece = found.value;
        const rkey = String(found.uri || '').split('/').pop();
        marks = pieceMarks(piece, RATIOED_EVENTS[rkey]);
      }
    }
    // The roster cards. Neither takes free text: `participant` carries a
    // handle, which has to match somebody in the roster before anything is
    // drawn, and `board` carries nothing at all.
    const bundles = { bundled: RATIOED_EVENTS, audience: RATIOED_AUDIENCE };
    let participant = null;
    let board = null;
    if (!piece && q.participant) {
      participant = await participantCard(clampText(q.participant), origin, bundles);
    }
    if (!piece && !participant && (q.board === '1' || q.board === 'true')) {
      board = await participantsCard(origin, bundles);
    }
    // A mothing night gets its own card too — the moths that came to the
    // light, which a title and a blurb can't carry either.
    let night = null;
    if (!piece && !participant && !board && q.night) {
      const found = await nightSession(clampText(q.night), origin);
      if (found?.session) night = await nightCardData(found.session);
      // Stamp the folio with the night's own day, exactly as a record card is
      // stamped with the record's — the notebook page number is what dates
      // this card now that its headline names the session instead.
      // The night's date is a calendar day, so it goes in as one: as UTC
      // midnight it would read as the evening before in Eastern time.
      if (night && !q.date) folioAt = night.date;
    }
    // The listening cards. None of the three takes free text either: `play`
    // carries a record key, `album` a slug that has to match something in the
    // index before anything is drawn, and `albums` carries nothing at all.
    let play = null;
    let album = null;
    let shelf = null;
    const takenAlready = piece || participant || board || night;
    if (!takenAlready && q.play) {
      play = await playCardData(await playRecord(clampText(q.play), origin));
      if (play?.date && !q.date) {
        const d = new Date(play.date);
        if (!Number.isNaN(d.getTime())) folioAt = d;
      }
    }
    if (!takenAlready && !play && q.album) {
      album = await albumCardData(await albumBySlug(clampText(q.album), origin));
    }
    if (!takenAlready && !play && !album && (q.albums === '1' || q.albums === 'true')) {
      shelf = await shelfCardData(await albumsIndex(origin));
    }
    // The post cards. None takes free text: `post` carries a record key in
    // Dame's repo, and `repost` / `like` a record key whose subject the AppView
    // has to name before anything is drawn. The words and the photos are read
    // back off the records, exactly as the head was written from them.
    let post = null;
    let postVerb = '';
    const subjectKey = Object.keys(SUBJECT_CARD_KEYS).find((k) => q[k]);
    const listenTaken = play || album || shelf;
    if (!takenAlready && !listenTaken && q.post) {
      const found = await postRecord(clampText(q.post));
      if (found?.value) {
        post = await postCardData(postCardCopy(found.value), {
          date: found.value.createdAt || null,
          nsid: nsidOf(found.uri),
        });
        postVerb = 'posting';
      }
    } else if (!takenAlready && !listenTaken && subjectKey) {
      const section = SUBJECT_CARD_KEYS[subjectKey];
      const found = await subjectPost(section, clampText(q[subjectKey]));
      post = await postCardData(subjectCardCopy(found), {
        // The day Dame passed it on, which is what the page is about, rather
        // than the day it was written.
        date: found?.record?.value?.createdAt || null,
        nsid: nsidOf(found?.record?.uri),
      });
      if (post) postVerb = section;
    }
    if (post?.date && !q.date) {
      const d = new Date(post.date);
      if (!Number.isNaN(d.getTime())) folioAt = d;
    }
    // A passage of an essay. `doc` carries a record key and `quote` the words
    // to look for: quotedDocument reads the essay and draws ITS words where it
    // finds them, so a quote the essay doesn't contain draws the essay's own
    // card, and a key no public essay answers to draws the blog's.
    let quoted = null;
    const postTaken = takenAlready || listenTaken || post || q.post || subjectKey;
    if (!postTaken && q.doc && q.quote) {
      quoted = await quotedDocument(clampText(q.doc), String(q.quote).slice(0, MAX_QUOTE), origin);
      if (quoted?.date && !q.date) {
        const d = new Date(quoted.date);
        if (!Number.isNaN(d.getTime())) folioAt = d;
      }
    }
    // No passage to draw: the essay's own title card when the essay resolved,
    // the blog's when it didn't, so a forged or stale quote unfurls as an
    // ordinary link rather than as nothing.
    if (!postTaken && q.doc && q.quote && !quoted?.quote) {
      if (quoted) {
        pathname = `/${quoted.section}`;
        label = quoted.title;
        subtitle = quoted.description;
        nsid = quoted.nsid;
        record = true;
      } else {
        const meta = pageMeta('/blogging');
        pathname = '/blogging';
        label = meta.label;
        subtitle = meta.desc;
        nsid = meta.nsid;
      }
    }
    // The newsletter's page, drawn as the email it sends. Nothing comes in on
    // the query but the flag: the title and the latest post are read from the
    // build's snapshots. The middleware sends `page=/blogging/subscribe` with
    // it, so a snapshot that can't be read draws that page's ordinary card.
    let letter = null;
    const quoteTaken = postTaken || (q.doc && q.quote);
    if (!quoteTaken && (q.subscribe === '1' || q.subscribe === 'true')) {
      letter = await subscribeCard(origin);
    }
    // The guestbook, drawn as its signers. Nothing comes in on the query but
    // the flag: the names and places are read from the build's snapshot,
    // curated against the book's hidden list. The middleware sends
    // `page=/welcoming` with it, so a snapshot that can't be read draws that
    // page's ordinary card.
    let book = null;
    if (!quoteTaken && !letter && (q.guestbook === '1' || q.guestbook === 'true')) {
      book = await guestbookCard(origin);
    }
    // One block of a board, drawn as itself. `gallery` carries the board's
    // record key and `block` an are.na id, and the board has to hold the block
    // before anything is drawn.
    let block = null;
    if (!quoteTaken && !letter && !book && q.gallery && q.block) {
      block = await blockCardData(await galleryBlock(clampText(q.gallery), clampText(q.block), origin));
    }
    // A curating board, drawn as its blocks. `channel` carries a record key,
    // which has to name an enabled gallery before anything is drawn. A block
    // its board no longer holds gets the board's card.
    let channel = null;
    const boardKey = q.channel || (q.gallery && q.block && !block ? q.gallery : '');
    if (!quoteTaken && !letter && !book && !block && boardKey) {
      channel = await channelCardData(await channelCard(clampText(boardKey), origin));
    }
    // A board nobody answers to: the curating page's own card.
    if (!quoteTaken && !letter && !book && !block && boardKey && !channel) {
      const meta = pageMeta('/curating');
      pathname = '/curating';
      label = meta.label;
      subtitle = meta.desc;
      nsid = meta.nsid;
    }
    // A post the PDS didn't answer for, or a repost whose post the AppView
    // couldn't name: that section's own card, as a missed play gets
    // /listening's.
    if (!takenAlready && !listenTaken && !post && (q.post || subjectKey)) {
      const sectionPath = q.post ? '/posting' : `/${SUBJECT_CARD_KEYS[subjectKey]}`;
      const meta = pageMeta(sectionPath);
      pathname = sectionPath;
      label = meta.label;
      subtitle = meta.desc;
      nsid = meta.nsid;
    }
    // A handle nobody in the roster answers to, a piece the snapshot and the
    // PDS both missed, or a roster that could not be read: draw the work's own
    // card rather than the site's home index, which is what a bare fall-through
    // would give. The middleware marks a path it can't resolve noindex anyway,
    // but a piece it DID resolve can still miss here on a blip, and the crawler
    // that fetched this image keeps whatever it got.
    if (
      !piece &&
      !participant &&
      !board &&
      (q.piece || q.participant || q.board)
    ) {
      const meta = pageMeta('/creating');
      pathname = '/creating';
      label = meta.label;
      subtitle = meta.desc;
      nsid = meta.nsid;
    }
    // A record key no play answers to, or an album the index doesn't hold:
    // the listening surface's own card, for the same reason. (`albums=1` needs
    // no clause — the middleware sends `page=/listening/albums` alongside it,
    // so an unreadable index falls through to that page's ordinary card.)
    if (!takenAlready && !play && !album && (q.play || q.album)) {
      const meta = pageMeta('/listening');
      pathname = '/listening';
      label = meta.label;
      subtitle = meta.desc;
      nsid = meta.nsid;
    }
    // A night no session answers to: the mothing page's own card, likewise.
    if (!piece && !participant && !board && !night && q.night) {
      const meta = pageMeta('/mothing');
      pathname = '/mothing';
      label = meta.label;
      subtitle = meta.desc;
      nsid = meta.nsid;
    }
    // Whether a subject was asked for and didn't resolve. That card is a
    // stand-in, and caching it for the rest of the hour plus a day of
    // stale-while-revalidate meant one slow snapshot read on the first fetch
    // pinned every share of the piece to the stand-in.
    const flag = (v) => v === '1' || v === 'true';
    const asked =
      q.piece ||
      q.participant ||
      flag(q.board) ||
      q.night ||
      q.play ||
      q.album ||
      flag(q.albums) ||
      q.post ||
      subjectKey ||
      (q.doc && q.quote) ||
      flag(q.subscribe) ||
      flag(q.guestbook) ||
      q.channel ||
      (q.gallery && q.block);
    const drawn =
      piece ||
      participant ||
      board ||
      night ||
      play ||
      album ||
      shelf ||
      post ||
      quoted?.quote ||
      letter ||
      book ||
      block ||
      channel;
    // A post card that lost every one of its photos on the way counts as a
    // miss too: it's a fair card, but not the one to keep for an hour.
    // A block that fell back to its board's card is a miss too.
    const missed =
      (Boolean(asked) && !drawn) ||
      Boolean(post?.short) ||
      Boolean(channel?.short) ||
      Boolean(block?.short) ||
      Boolean(q.block && !block);
    if (piece || participant || board) {
      // Fall through to the render with one of them set; nothing else applies.
    } else if (night) {
      // Same: the night card reads everything off the session.
      pathname = '/mothing';
      nsid = MOTHING_OBSERVATION_NSID;
    } else if (play || album || shelf) {
      // Same again: the listening cards read everything off the record, or off
      // the album index. A play names the lexicon it was actually written to,
      // which is not always the production one — teal.fm's alpha archive is
      // still addressable and the margin should say so when it's what's drawn.
      pathname = play ? '/listening' : '/listening/albums';
      nsid = play?.nsid || pageMeta(pathname).nsid;
    } else if (post) {
      // And the post cards, which name the lexicon of the record the page is
      // about: a repost's margin says app.bsky.feed.repost, not post.
      pathname = `/${postVerb}`;
      nsid = post.nsid || pageMeta(pathname).nsid;
    } else if (quoted?.quote) {
      // A passage reads everything off the essay too.
      pathname = `/${quoted.section}`;
      nsid = quoted.nsid;
    } else if (q.doc && q.quote) {
      // The essay's own card, or the blog's, set up above.
    } else if (letter) {
      pathname = '/blogging/subscribe';
      nsid = pageMeta(pathname).nsid;
    } else if (book) {
      pathname = '/welcoming';
      nsid = pageMeta(pathname).nsid;
    } else if (block) {
      // The lexicon the block's record is kept in, as its page's head names it.
      pathname = '/curating';
      nsid = ARENA_MIRROR_BLOCK_NSID;
    } else if (channel) {
      pathname = '/curating';
      nsid = pageMeta(pathname).nsid;
    } else if (boardKey) {
      // The curating page's own card, set up above.
    } else if (q.page) {
      pathname = cleanPath(clampText(q.page));
      const meta = pageMeta(pathname);
      label = meta.label;
      // Middleware injects a `subtitle` resolved from the live / snapshotted
      // is.dame.page record; a direct hit with no subtitle uses the static copy.
      const passed = q.subtitle != null ? clampText(q.subtitle).trim() : '';
      subtitle = passed || meta.desc;
      nsid = meta.nsid;
    } else if (q.section) {
      // Per-record card: breadcrumb = /{section}, headline = the record title.
      const sectionSeg = clampText(q.section).replace(/^\/+|\/+$/g, '');
      pathname = `/${sectionSeg}`;
      label = clampText(q.label);
      subtitle = clampText(q.subtitle);
      nsid = clampText(q.nsid || DEFAULT.nsid);
      record = true;
      // `body=1` renders the label as wrapped body copy (a post/status quote)
      // instead of a big headline.
      body = q.body === '1' || q.body === 'true';
    } else if (q.title || q.subtitle) {
      label = clampText(q.title);
      subtitle = clampText(q.subtitle);
      pathname = label ? `/${label.toLowerCase().replace(/\s+/g, '-')}` : '/';
    }

    const key = avatarKeys()[hour];
    const avatarUri = ICONS[key] ? `data:image/png;base64,${ICONS[key]}` : null;

    const element = ogElement({
      pathname,
      label,
      subtitle,
      nsid,
      record,
      body,
      piece,
      participant,
      board,
      night,
      play,
      album,
      shelf,
      post,
      verb: postVerb,
      quote: quoted?.quote ? { text: quoted.quote, title: quoted.title, section: quoted.section } : null,
      letter,
      guestbook: book,
      block,
      channel,
      marks,
      // The same categorical scale the charts derive for this hour, so a card
      // and the page it links to agree about which colour a like is.
      scale: piece || participant || board ? ratioedScale(hour) : null,
      segs: segsFor(pathname),
      avatarUri,
      folio: folio(folioAt),
      theme,
      homeIndex: HOME_INDEX,
    });

    const image = new ImageResponse(element, {
      width: 1200,
      height: 630,
      fonts: FONT_SET,
    });
    const png = Buffer.from(await image.arrayBuffer());

    // Cards are drawn in the hour's own palette, so they are good until the sky
    // changes. A card for a piece that is STILL RUNNING is good for about as
    // long as the piece is: it draws a clock, a lifeline and a breaker, all of
    // which are wrong the moment somebody likes it. The URL carries a version
    // stamp now (see records.js: cardVersion) so the sealed card is a separate
    // resource anyway — this is the belt to that braces, for every crawler that
    // fetched the live URL before there was anything else to fetch.
    // A night still at the light can gain moths, exactly as a running piece can
    // gain likes, so its card is only good briefly. Today's date OR yesterday's
    // counts as in progress: a session opens at 8pm and runs past midnight, so
    // for three hours of every night the live one is dated the day before.
    const liveNight = Boolean(night) && night.date >= easternDate(new Date(now.getTime() - 86_400_000));
    const live = (piece && !piece.sealedAt) || liveNight;
    const maxAge = live ? Math.min(60, secondsUntilNextHour()) : secondsUntilNextHour();
    res.setHeader('Content-Type', 'image/png');
    res.setHeader(
      'Cache-Control',
      missed
        ? 'public, max-age=60, s-maxage=60'
        : live
          ? `public, max-age=${maxAge}, s-maxage=${maxAge}`
          : `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=86400`,
    );
    res.setHeader('Content-Length', String(png.length));
    return res.status(200).end(png);
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'og render failed' });
  }
}
