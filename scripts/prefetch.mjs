#!/usr/bin/env node
// Build-time data fetcher.
//
// Reads from the AppView (Bluesky) + the user's PDS (resolved via plc.directory)
// and writes JSON snapshots into public/data/. Triggered on every deploy
// (`npm run build`) and on a 6-hour Vercel cron via `api/rebuild.js`.
//
// Run with: `node scripts/prefetch.mjs`
//
// What the snapshots are for: a fast-first-paint cache and a network-
// failure fallback — NOT the runtime source of truth. Every PDS-backed
// page in `src/pages/` refreshes live in the browser via `useLiveFeed`
// (or `useAtUri`) and overlays / replaces the snapshot data once the
// live fetch resolves. The cron keeps the snapshot baseline within
// ~6 hours of the PDS so first paint is never wildly stale.
//
// Two strategies live on top of these snapshots:
//   - Feeds (Home, Posting, Logging) use 'live-first': skeleton during
//     fetch, snapshot only as a fallback when the live fetch errors.
//   - Static-ish surfaces (About, Sharing, Blogging, Creating, etc.)
//     use 'snapshot-first': instant paint from the snapshot, live
//     overlay swaps in within a beat.
//
// The actual feed shaping + orchestration logic lives in
// `src/lib/feedBuilder.js`, which is shared with the browser so the home
// page can re-run the same fetch on mount and surface records authored
// after the most recent build.
//
// Designed to never throw fatally — `buildUnifiedFeed` swallows
// per-collection errors so a missing or renamed lexicon (e.g. teal.fm)
// degrades to an empty array.

import { writeFile, readFile, mkdir, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ME_DID,
  COLLECTIONS,
  APPVIEW,
  INATURALIST_USER,
  OBSERVING_OBSERVATION_NSID,
  RATIOED_PATH,
} from '../src/config.js';
// The agent-facing site guide, built from the same snapshots as sitemap.xml.
import { buildLlmsTxt, surfaceHasContent } from '../og/llms.js';
import {
  resolvePds,
  getProfile,
  listRecords,
  getRecord,
  rkeyFromAtUri,
} from '../src/lib/atproto.js';
import { albumPath, buildAlbums, SNAPSHOT_TRACK_CAP } from '../src/lib/albums.js';
import { listTealPlays } from '../src/lib/teal.js';
import { fetchMothData, buildSessions } from '../src/lib/inaturalist.js';
import { firstSightingIds, observedTaxonIds } from '../src/lib/firstSightings.js';
import { fetchGuestbookEntries } from '../src/lib/guestbook.js';
import { experimentPath, experimentDate, listExperiments } from '../src/lib/experiments.js';
import { fetchExperimentRecords, fetchReactions } from '../src/lib/experimentReactions.js';
import { VERB_REGISTRY } from '../src/lib/verbRegistry.js';
import {
  fetchChannelMeta,
  fetchAllBlocks,
  arenaAccessToken,
  pickCoverThumb,
  channelStrip,
  arenaText,
} from '../src/lib/arena.js';
import {
  buildUnifiedFeed,
  backfillTimestamps,
  shouldWriteCombinedVerbFile,
  snapshotNameFor,
  annotateBlobUrl,
  annotateLeafletBlobs,
} from '../src/lib/feedBuilder.js';
import { compareIsoDesc } from '../src/lib/time.js';
import { selfThreadMembers } from '../src/lib/threadGrouping.js';
import {
  isDraft,
  isPortfolioDoc,
  showOnBlog,
  showOnCreating,
  workSlug,
} from '../src/lib/publications.js';
import { rosterFromEvents, mergeRoster } from '../src/lib/ratioedRoster.js';
import { documentLinks, linkPreviewsName } from '../src/lib/linkPreviews.js';
import { buildMedia, liveMedia, resolveLinks } from '../api/_lib/linkPreviews.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT = resolve(ROOT, 'public/data');
const PUBLIC = resolve(ROOT, 'public');

// Canonical origin — the base for sitemap / feed URLs, and the fallback source
// for the empty-snapshot guard on CI (where public/data is gitignored).
const SITE_ORIGIN = 'https://dame.is';

// §6.1: the Home page paints ≤100 items and refreshes live, so the static seed
// only needs the most-recent slice — not the full per-collection caps (which
// ballooned unifiedFeed.json to ~6 MB).
const HOME_SNAPSHOT_MAX = 150;

// How deep the albums pull goes, per play lexicon. Albums are the one listening
// surface that reads as an archive rather than a feed — a record played twice
// two years apart is still one album with two plays — so this is deliberately
// far past the registry's 100-per-lexicon feed cap. Ten listRecords pages every
// six hours, against a snapshot the edge needs to resolve album pages at all.
const ALBUM_PLAY_MAX = 1000;

const log = (...args) => console.log('[prefetch]', ...args);
const warn = (...args) => console.warn('[prefetch]', ...args);

// §8.3: snapshots we refused to overwrite with a suspiciously-empty fetch
// (prior data was carried forward instead). Non-empty ⇒ this build is degraded,
// which is surfaced as `ok:false` in snapshot-meta.
const preservedSnapshots = [];

function snapshotCount(data) {
  if (Array.isArray(data)) return data.length;
  if (Array.isArray(data?.records)) return data.records.length;
  if (Array.isArray(data?.entries)) return data.entries.length;
  // The first-sighting index. Counted so the empty-guard below covers it too:
  // a build that can't vouch for the archive writes no ids, and shipping that
  // over a good index would un-mark every lifer on the site for six hours.
  if (Array.isArray(data?.ids)) return data.ids.length;
  // The albums index, for the same reason: it is derived from a deep play pull,
  // and a pull that comes back empty must not blank a good index — every album
  // page would 404 at the edge until the next build put it back.
  if (Array.isArray(data?.albums)) return data.albums.length;
  // The mothing archive and the curating index. Both are read at the edge, and
  // an empty one there is not a thin page but a broken one: with no moths every
  // night past the latest live pull 404s, and with no galleries every channel
  // drops out of the sitemap and llms.txt.
  if (Array.isArray(data?.observations)) return data.observations.length;
  if (Array.isArray(data?.galleries)) return data.galleries.length;
  // The bench. The edge resolves /experimenting/:rkey from it, so an empty one
  // written over a good one would 404 every experiment until the next build.
  if (Array.isArray(data?.experiments)) return data.experiments.length;
  return null;
}

/** For the snapshots that are a { [rkey]: record } map rather than a list. */
const keyCount = (data) =>
  data && typeof data === 'object' && !Array.isArray(data)
    ? Object.keys(data).length
    : null;

// The last-known-good snapshot for `name`: the local file if present (an
// incremental local run), otherwise the currently-deployed copy (on CI the
// public/data dir is gitignored, so the local file won't exist and we fall back
// to production so the new build can carry good data forward). Returns null when
// neither is available.
async function previousSnapshotData(name, path) {
  try {
    return JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    /* no local file — try the deployed copy below */
  }
  try {
    const init =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? { signal: AbortSignal.timeout(10_000) }
        : undefined;
    const res = await fetch(`${SITE_ORIGIN}/data/${name}.json`, init);
    if (res.ok) return await res.json();
  } catch {
    /* deployed fetch failed — treat as no prior data */
  }
  return null;
}

/**
 * Write a snapshot, and RETURN WHAT WAS WRITTEN.
 *
 * The return value matters: the guard below can decide to keep the previous
 * snapshot instead of the new one, and callers that go on to build something
 * else out of the same array — sitemap.xml, feed.xml — were using their own
 * copy, the one the guard had just rejected. So a failed read preserved
 * blogs.json and still shipped an Atom feed with no entries in it.
 *
 * `minRatio` is the second half of the guard. Zero is not the only bad answer:
 * the ratioed roster is written from a bundle when a live read fails, which is
 * 135 entries against 275 — a number that passes any is-it-empty test while
 * silently dropping every participant of the last six pieces.
 */
async function writeJson(
  name,
  data,
  { guardEmpty = false, minRatio = 0, countOf = snapshotCount } = {},
) {
  await mkdir(OUT, { recursive: true });
  const path = resolve(OUT, `${name}.json`);
  const newCount = countOf(data);

  // §8.3: never overwrite a healthy snapshot with a suspiciously-empty one. A
  // transient upstream failure can yield 0 items; if the previous snapshot had
  // many, carry the prior data forward and flag the build as degraded rather
  // than shipping thin content for up to 6h.
  //
  // The previous snapshot is only fetched when it could change the outcome:
  // always for a ratio (the floor is a fraction of it), but for the empty
  // guard only when the new data IS empty. Fetched unconditionally, a healthy
  // build downloaded every deployed snapshot one after another — ~12 MB of
  // production's own JSON, to compare against numbers that were fine.
  const needsPrevious = minRatio > 0 || (guardEmpty && newCount === 0);
  if (needsPrevious) {
    const prev = await previousSnapshotData(name, path);
    const prevCount = countOf(prev);
    const floor = minRatio > 0 ? Math.floor((prevCount || 0) * minRatio) : 0;
    const tooSmall = newCount === 0 || (minRatio > 0 && newCount < floor);
    if (prevCount > 0 && tooSmall) {
      warn(
        `refusing to overwrite ${name}.json with ${newCount} items — previous snapshot had ` +
          `${prevCount}. Carrying prior data forward and marking meta ok:false.`,
      );
      await writeFile(path, serializeSnapshot(prev), 'utf-8');
      preservedSnapshots.push({ name, prevCount, rejected: newCount });
      return prev;
    }
  }

  await writeFile(path, serializeSnapshot(data), 'utf-8');
  log(`wrote ${name}.json (${newCount == null ? '—' : newCount})`);
  return data;
}

// Minified. public/data is gitignored and only machines read it, so no diff
// or reviewer depends on the indentation — and the indentation was a third of
// every snapshot's bytes (posts.json: 3.1 MB pretty, 2.0 MB without), which
// every first paint downloaded and parsed.
function serializeSnapshot(data) {
  return JSON.stringify(data) + '\n';
}

async function writePublicFile(name, content) {
  await mkdir(PUBLIC, { recursive: true });
  await writeFile(resolve(PUBLIC, name), content, 'utf-8');
  log(`wrote ${name}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retry only transient failures — a network error/timeout (no HTTP status) or a
// 5xx/429. A definitive 4xx (e.g. the 404 getRecord returns until a singleton
// record exists) is a real answer, so we don't waste attempts on it.
function isRetryable(err) {
  const status = err?.status;
  if (typeof status === 'number') return status >= 500 || status === 429;
  return true;
}

// §8.3: wrap each network read in a short retry-with-backoff so a single
// transient blip doesn't degrade the snapshot. Still swallows the final failure
// (returns `fallback`) so one bad endpoint never fails the whole build.
async function safe(label, fn, fallback, { attempts = 3, baseDelayMs = 400 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < attempts && isRetryable(err)) {
        const delay = baseDelayMs * 2 ** (attempt - 1);
        warn(`${label} failed (attempt ${attempt}/${attempts}): ${err?.message || err} — retrying in ${delay}ms`);
        await sleep(delay);
        continue;
      }
      break;
    }
  }
  warn(`${label} failed:`, lastErr?.message || lastErr);
  return fallback;
}

// --- Per-filter chip counts (mirrors FeedFilters.feedFilterCounts) ----------
// Kept in sync with src/components/FeedFilters.jsx; replicated here (rather than
// imported) because that module is JSX and can't load in this plain-Node build.
//
// This exists for snapshot-meta's `feedCounts`, which is a record of the build
// rather than something a client reads: Home computes its chip counts over the
// trimmed feed instead. That is a real undercount, and the comment below used
// to claim this had solved it — worth knowing if anyone goes looking for where
// the exact numbers live.
function feedFilterCounts(items, myDid = null) {
  const continuing = myDid ? selfThreadMembers(items, myDid) : null;
  const out = {};
  for (const item of items || []) {
    if (item?.verb === 'posting') {
      const isStandaloneReply =
        Boolean(item.payload?.reply?.parent?.uri) && !continuing?.has(item.atUri);
      const k = isStandaloneReply ? 'replying' : 'posting';
      out[k] = (out[k] || 0) + 1;
    } else if (item?.verb) {
      out[item.verb] = (out[item.verb] || 0) + 1;
    }
  }
  return out;
}

/**
 * Regenerate the Ratioed participant roster from the pieces on the PDS.
 *
 * The bundled roster covers the pieces that were harvested offline and stays
 * authoritative for them. A piece measured in the admin panel carries its own
 * event log, so the people in it can be folded in here — otherwise a new piece
 * shows its own chart correctly while nobody who took part appears in the list
 * of participants until someone re-runs the harvest by hand.
 *
 * Display names aren't in an event log, so new people are looked up once. A
 * failed lookup just leaves the name blank; the handle is what the table leads
 * with anyway.
 */
async function writeRatioedRoster(records) {
  // Read rather than import: an import attribute (`with { type: 'json' }`) is
  // fine for Node but the lint parser can't see past it.
  const bundled = JSON.parse(
    await readFile(resolve(ROOT, 'src/data/ratioedPeople.json'), 'utf8'),
  );
  // The raw record values: rosterFromEvents reads only the fields an event log
  // carries verbatim, so there's nothing to normalize first.
  const derived = rosterFromEvents((records || []).map((r) => r?.value).filter(Boolean));
  if (derived.length === 0) {
    // Guarded, because "the bundle" is a real answer of 135 entries and the
    // deployed roster is 275. A failed piece read landed here, wrote the
    // bundle over the snapshot, and dropped every participant of takes 12–17 —
    // and `guardEmpty` alone could never catch it, since 135 is not zero.
    log('ratioed roster: no recorded event logs; keeping the bundled roster');
    await writeJson('ratioedPeople', bundled, { minRatio: 0.9 });
    return;
  }
  const merged = mergeRoster(bundled, derived);

  // Names the last build already resolved, carried forward before anything is
  // fetched. Two things follow from this. A getProfiles failure now costs a
  // name nobody had yet rather than every name on the roster — nothing here
  // carried a name forward, so a single 429 blanked up to 25 of them. And the
  // fetch below asks only about people with no name at all, where it used to
  // re-ask about every DID outside the bundle on every single build.
  const prior = await previousSnapshotData('ratioedPeople', resolve(OUT, 'ratioedPeople.json'));
  const priorNames = new Map(
    (Array.isArray(prior) ? prior : []).filter((p) => p?.did && p.dn).map((p) => [p.did, p.dn]),
  );
  for (const p of merged) if (!p.dn && priorNames.has(p.did)) p.dn = priorNames.get(p.did);

  const unnamed = merged.filter((p) => !p.dn && p.did?.startsWith('did:'));
  if (unnamed.length) {
    const names = await safe(
      'getProfiles:ratioedRoster',
      () => fetchDisplayNames(unnamed.map((p) => p.did)),
      {},
    );
    for (const p of unnamed) if (names[p.did]) p.dn = names[p.did];
  }
  log(
    `ratioed roster: ${bundled.length} bundled + ${merged.length - bundled.length} new = ${merged.length}` +
      ` · ${unnamed.length} name${unnamed.length === 1 ? '' : 's'} to look up`,
  );
  // Same guard on the happy path: a partial read that yields a few pieces
  // still produces a merged roster, just a much smaller one.
  await writeJson('ratioedPeople', merged, { minRatio: 0.9 });
}

/**
 * Refresh the bundled seed — the offline fallback compiled into the app.
 *
 * It is the last resort: no snapshot, no PDS, nothing on the network. It stopped
 * at take 11 because nothing regenerated it, so that fallback reported a
 * different project from the real one — eleven pieces, 74 minutes alive, a mean
 * reaction of 13.0s against 17, 190 and 8.6s — and `loadPieces`' promise that
 * the charts "degrade to slightly stale" had quietly stopped being true.
 *
 * The event LOG is deliberately not seeded with it. That is a separate 27kB
 * chunk by design, and the seed exists to keep a page renderable rather than
 * complete.
 */
async function writeRatioedSeed(records) {
  const path = resolve(ROOT, 'src/data/ratioedPieces.json');
  const rows = (records || [])
    .map((r) => ({ rkey: String(r?.uri || '').split('/').pop(), record: r?.value }))
    // Measured pieces only. The pages paint from this before anything else
    // answers and read its figures as they stand, so a piece sealed without a
    // measurement (take 47, sealed while the index had stopped) would render
    // with no figures at all and crash the page. The snapshot and the PDS
    // normalise it a moment later; until then it is simply not in the seed.
    .filter((r) => r.rkey && r.record?.take && r.record?.sealedAt && r.record?.preSeal)
    // Everything except the log, which is what makes this a seed rather than a
    // second copy of the snapshot.
    .map(({ rkey, record }) => {
      const rest = { ...record };
      for (const key of ['events', 'witnessed', 'witnessFromMs']) delete rest[key];
      return { rkey, record: rest };
    })
    .sort((a, b) => a.record.take - b.record.take);

  let prior = [];
  try {
    prior = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    /* no seed yet */
  }
  // Same rule as every snapshot: a shrink is a failure, not an update.
  if (rows.length < prior.length) {
    warn(`ratioed seed: read ${rows.length} sealed pieces against ${prior.length} bundled — keeping the bundle`);
    return;
  }
  if (rows.length === prior.length && JSON.stringify(rows) === JSON.stringify(prior)) return;
  await writeFile(path, JSON.stringify(rows, null, 2) + '\n', 'utf-8');
  log(`ratioed seed: ${rows.length} pieces (was ${prior.length})`);
}

/** The registry cap on a collection — how many records a full pull can hold. */
function collectionCap(nsid) {
  for (const verb of VERB_REGISTRY) {
    for (const c of verb.collections || []) {
      if (c.nsid === nsid) return c.max || 200;
    }
  }
  return 0;
}

/**
 * The first-sighting index: which observations were the first record of their
 * species, derived once here from the COMPLETE archive.
 *
 * It exists because none of the surfaces that draw a sighting can answer the
 * question on their own — the home feed holds 100 records per collection, a
 * record page exactly one, and "has this ever been seen before?" is a question
 * about all of them. (/mothing is the exception: it pulls every moth anyway,
 * so it re-derives rather than reading this. See src/pages/Mothing.jsx.)
 *
 * Two lists, ~6 kB together:
 *   ids   — the sightings that were a first, as iNaturalist ids.
 *   taxa  — every taxon known at build time, coarse IDs included. This is what
 *           lets the browser mark a lifer logged SINCE the build, which is
 *           when one most wants marking: a sighting filed under a taxon that
 *           is absent from this list has demonstrably never been seen before,
 *           however short the browser's own window is.
 *
 * A slice we cannot vouch for contributes NOTHING rather than a guess. The
 * first of a species is by definition its oldest sighting and a truncated pull
 * loses the oldest end first, so a partial archive doesn't under-report — it
 * hands the mark to the wrong sighting, which is worse than no mark at all.
 */
async function writeFirstSightings(mothing, written) {
  // Moths come from the iNaturalist pull rather than the mirrored records: it
  // is the same archive one step earlier, and it isn't subject to the PDS
  // collection cap. Its companion `sync.count` is iNaturalist's own total for
  // the scope, read BEFORE the pull started — the one number here that isn't
  // derived from the pull it's checking.
  const moths = Array.isArray(mothing?.observations) ? mothing.observations : [];
  const mothTotal = mothing?.sync?.count ?? null;

  // Everything alive that isn't a moth has no iNaturalist pull of its own at
  // build time, so it comes from the mirrored records — complete as long as
  // the collection hasn't outgrown its registry cap.
  const observingName = snapshotNameFor('observing', 'inaturalist', OBSERVING_OBSERVATION_NSID);
  const observing = Array.isArray(written[observingName]) ? written[observingName] : [];
  const observingCap = collectionCap(OBSERVING_OBSERVATION_NSID);

  const sources = [
    {
      verb: 'mothing',
      observations: moths,
      complete: moths.length > 0 && (mothTotal == null || moths.length >= mothTotal),
      why: mothTotal == null ? 'no signature to check against' : `${moths.length} of ${mothTotal} pulled`,
    },
    {
      verb: 'observing',
      observations: observing,
      complete: observing.length > 0 && observing.length < observingCap,
      why: `${observing.length} records against a cap of ${observingCap}`,
    },
  ];

  const ids = [];
  const taxa = [];
  const meta = {};
  for (const source of sources) {
    meta[source.verb] = { count: source.observations.length, complete: source.complete };
    if (!source.complete) {
      warn(`firstSightings: ${source.verb} archive incomplete (${source.why}) — leaving its firsts unmarked`);
      continue;
    }
    ids.push(...firstSightingIds(source.observations));
    taxa.push(...observedTaxonIds(source.observations));
  }

  await writeJson(
    'firstSightings',
    {
      builtAt: new Date().toISOString(),
      sources: meta,
      ids: ids.sort((a, b) => a - b),
      taxa: taxa.sort((a, b) => a - b),
    },
    { guardEmpty: true },
  );
}

/** DID → display name, 25 at a time (the appview's limit). */
async function fetchDisplayNames(dids) {
  const out = {};
  const real = dids.filter((d) => d && d.startsWith('did:'));
  for (let i = 0; i < real.length; i += 25) {
    const params = new URLSearchParams();
    for (const did of real.slice(i, i + 25)) params.append('actors', did);
    const res = await fetch(`${APPVIEW}/xrpc/app.bsky.actor.getProfiles?${params}`);
    // Thrown rather than skipped: `continue` meant the `safe()` wrapper around
    // this never saw a failure and its backoff never fired, so one 429 blanked
    // up to 25 display names and the build log read clean.
    if (!res.ok) throw new Error(`getProfiles HTTP ${res.status}`);
    const body = await res.json();
    for (const p of body?.profiles || []) if (p?.did && p?.displayName) out[p.did] = p.displayName;
  }
  return out;
}

/**
 * The résumé snapshot, with the documents its work links point at.
 *
 * A job's `work` link is an at:// URI and nothing else — no label, no url —
 * so without the document behind it there is nothing to draw. The snapshot
 * used to leave the documents out, which meant "Selected work" was missing
 * from first paint, appeared only once the live read had listed every
 * standard document on the PDS, and never appeared at all if that read
 * failed. Only the referenced documents go in, from the blogs snapshot just
 * written (blob URLs already baked on), and without their body text when a
 * cover makes it unnecessary: the page shows a title and a thumbnail.
 */
async function writeResume({ resumes, jobs, education, written }) {
  const referenced = new Set(
    (jobs || []).flatMap((j) =>
      (j?.value?.links || []).map((l) => l?.work).filter(Boolean),
    ),
  );
  const documents = (Array.isArray(written.blogs) ? written.blogs : [])
    .filter(
      (r) =>
        referenced.has(r?.uri) && !isDraft(r.value) && showOnCreating(r.value),
    )
    .map((r) => {
      const value = { ...r.value };
      delete value.textContent;
      // coverThumb falls back to the first image in the body, so the body
      // stays when there's no cover to use instead.
      if (value.coverImage?._url) delete value.content;
      return { ...r, value };
    });
  await writeJson('resume', {
    builtAt: new Date().toISOString(),
    resumes,
    jobs,
    education,
    documents,
  });
}

// --- Discoverability: sitemap.xml + Atom feed -------------------------------
const SITEMAP_SURFACES = [
  '/',
  '/themself',
  '/available',
  '/blogging',
  '/creating',
  '/experimenting',
  '/experimenting/culturing/demo',
  '/experimenting/sunfarming/demo',
  '/experimenting/atmospheric-workbench/demo',
  '/experimenting/reality-map/demo',
  '/experimenting/flatland/demo',
  '/curating',
  '/posting',
  '/logging',
  '/listening',
  '/listening/albums',
  '/mothing',
  '/sharing',
  '/welcoming',
];

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isoOrNull(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** The collection NSID out of an at:// URI. */
function collectionOfUri(uri) {
  return String(uri || '').match(/^at:\/\/[^/]+\/([^/]+)\//)?.[1] || null;
}

function sitemapUrl(path, lastmod) {
  const loc = xmlEscape(`${SITE_ORIGIN}${path}`);
  const mod = isoOrNull(lastmod);
  return `  <url>\n    <loc>${loc}</loc>${mod ? `\n    <lastmod>${mod}</lastmod>` : ''}\n  </url>`;
}

// Robust by design: any missing snapshot just contributes fewer <url>s.
function buildSitemap({
  blogRecords,
  creatingRecords,
  curatingChannels,
  ratioedPieces,
  mothNights,
  albums,
  pages,
  experiments,
  builtAt,
}) {
  const entries = [];
  const seen = new Set();
  const push = (path, lastmod) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    entries.push(sitemapUrl(path, lastmod));
  };

  // A surface with nothing on it yet (see surfaceHasContent) isn't listed.
  for (const path of SITEMAP_SURFACES) {
    if (!surfaceHasContent(path, pages, { experiments })) continue;
    push(path, path === '/' ? builtAt : null);
  }

  // Each experiment's own page. Drafts are the owner's alone and stay out.
  for (const r of listExperiments(experiments)) {
    push(experimentPath(r), r.value.updatedAt || experimentDate(r));
  }

  // A document cross-posted onto the other section by a tag is listed once,
  // under its home publication — the address the middleware calls canonical
  // (og/records.js canonicalPathFor). Listing both put two self-canonical
  // copies of the same essay in front of every search engine.
  for (const r of blogRecords || []) {
    const v = r?.value;
    if (!v || isDraft(v) || !showOnBlog(v) || isPortfolioDoc(v)) continue;
    const rkey = rkeyFromAtUri(r.uri);
    if (!rkey) continue;
    push(`/blogging/${encodeURIComponent(rkey)}`, v.publishedAt || v.updatedAt || v.createdAt);
  }

  for (const r of creatingRecords || []) {
    const v = r?.value;
    if (!v || isDraft(v)) continue;
    // A blog-homed post shown on /creating. Keyed on the collection because a
    // legacy is.dame.creating.work has no `site` and is not a portfolio doc
    // either, yet /creating is its only home.
    if (collectionOfUri(r.uri) === COLLECTIONS.blogging && !isPortfolioDoc(v))
      continue;
    const slug = workSlug(v) || rkeyFromAtUri(r.uri);
    if (!slug) continue;
    push(`/creating/${encodeURIComponent(slug)}`, v.updatedAt || v.createdAt);
  }

  // Each Ratioed piece has a page of its own, addressed by take number — the
  // form the site links to and the one the middleware calls canonical, so the
  // sitemap must agree or the two send crawlers to different addresses for the
  // same piece.
  for (const r of ratioedPieces || []) {
    const take = r?.value?.take;
    if (!take) continue;
    push(
      `/creating/${RATIOED_PATH}/${String(take).padStart(2, '0')}`,
      r.value.measuredAt || r.value.sealedAt || null,
    );
  }

  // The roster, ranked. One page rather than the two hundred it lists: a
  // participant's own page is about somebody who did not ask to be indexed,
  // and the ranking is the address the site links them from.
  if (ratioedPieces?.length) {
    const last = ratioedPieces
      .map((r) => r?.value?.measuredAt || r?.value?.sealedAt || null)
      .filter(Boolean)
      .sort()
      .pop();
    push(`/creating/${RATIOED_PATH}/participants`, last || null);
  }

  // Every mothing session has a page of its own, addressed by the night it
  // was — the same address the index links each session header to. No lastmod:
  // a night's date is when it happened, not when it last changed, and moths do
  // get re-identified weeks after the light went out.
  for (const date of mothNights || []) push(`/mothing/${date}`, null);

  // Every album played has a page, addressed by the slug it derives for itself.
  // `lastmod` is the last time it was played, which is genuinely when the page
  // last changed: nothing else on it moves.
  for (const album of albums || []) {
    const path = albumPath(album);
    if (path) push(path, album.lastPlayed || null);
  }

  for (const g of curatingChannels || []) {
    if (!g?.slug) continue;
    push(`/curating/${encodeURIComponent(g.slug)}`, g.updatedAt || null);
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    entries.join('\n') +
    `\n</urlset>\n`
  );
}

// Atom 1.0 blog feed. Drafts / non-blog docs are filtered exactly as the blog
// index does (isDraft + showOnBlog); newest first.
function buildAtomFeed({ blogRecords, builtAt }) {
  const posts = (blogRecords || [])
    .filter((r) => r?.value && !isDraft(r.value) && showOnBlog(r.value))
    .map((r) => {
      const v = r.value;
      const rkey = rkeyFromAtUri(r.uri);
      return {
        rkey,
        title: v.title || rkey || 'Untitled',
        summary: v.description || v.summary || '',
        published: v.publishedAt || v.createdAt || null,
        updated: v.updatedAt || v.publishedAt || v.createdAt || null,
      };
    })
    .filter((p) => p.rkey)
    .sort((a, b) => compareIsoDesc(a.published || a.updated, b.published || b.updated));

  const feedUpdated =
    isoOrNull(posts[0]?.updated) || isoOrNull(builtAt) || new Date().toISOString();

  const entries = posts.map((p) => {
    const url = `${SITE_ORIGIN}/blogging/${encodeURIComponent(p.rkey)}`;
    const updated = isoOrNull(p.updated) || isoOrNull(p.published) || feedUpdated;
    const published = isoOrNull(p.published);
    return (
      `  <entry>\n` +
      `    <title>${xmlEscape(p.title)}</title>\n` +
      `    <link rel="alternate" type="text/html" href="${xmlEscape(url)}"/>\n` +
      `    <id>${xmlEscape(url)}</id>\n` +
      `    <updated>${updated}</updated>\n` +
      (published ? `    <published>${published}</published>\n` : '') +
      (p.summary ? `    <summary>${xmlEscape(p.summary)}</summary>\n` : '') +
      `  </entry>`
    );
  });

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom">\n` +
    `  <title>dame.is — blogging</title>\n` +
    `  <subtitle>Blog posts from dame.is</subtitle>\n` +
    `  <link rel="alternate" type="text/html" href="${SITE_ORIGIN}/blogging"/>\n` +
    `  <link rel="self" type="application/atom+xml" href="${SITE_ORIGIN}/feed.xml"/>\n` +
    `  <id>${SITE_ORIGIN}/</id>\n` +
    `  <updated>${feedUpdated}</updated>\n` +
    `  <author><name>dame</name></author>\n` +
    (entries.length ? entries.join('\n') + '\n' : '') +
    `</feed>\n`
  );
}

/**
 * The hover previews for every link in every document (src/lib/linkPreviews.js):
 * one file per document at data/link-previews/<collection>/<rkey>.json, so an
 * essay downloads only its own, holding each link's preview, the icons of the
 * sites it links to (inlined, since they show beside the links at once) and the
 * links that couldn't be read. Share images are shrunk and written beside them
 * under data/link-previews/img, so no reader's browser asks another site for one.
 *
 * Every link is looked up once however many documents hold it, and the whole
 * pass is bounded, so a slow site costs its own preview and never the build. A
 * link that can't be read this time keeps the last build's preview, the
 * picture included, the way the snapshots above keep their last good copy.
 */
async function writeLinkPreviews(records) {
  const docs = (records || [])
    .filter((r) => r?.uri && r?.value && !isDraft(r.value) && linkPreviewsName(r.uri))
    .map((r) => ({ uri: r.uri, cid: r.cid || null, links: documentLinks(r.value.content ?? r.value) }))
    .filter((d) => d.links.length > 0);
  if (!docs.length) return { documents: 0, links: 0, failed: 0, carried: 0 };

  const imgDir = resolve(OUT, 'link-previews/img');
  await mkdir(imgDir, { recursive: true });
  let media;
  try {
    const { default: sharp } = await import('sharp');
    media = buildMedia({ sharp, dir: imgDir, writeFile });
  } catch (err) {
    // Without sharp the pictures can't be shrunk; send them through the image
    // proxy as the live endpoint does, and keep only the icons already small.
    warn(`link previews: sharp unavailable (${err?.message || err}), using the live endpoint's media`);
    media = liveMedia();
  }

  const urls = [...new Set(docs.flatMap((d) => d.links))];
  const started = Date.now();
  const { previews, icons, failed } = await resolveLinks(urls, {
    media,
    concurrency: 10,
    deadlineMs: 120_000,
    log: warn,
  });
  log(`link previews: ${urls.length - failed.length}/${urls.length} links read in ${Math.round((Date.now() - started) / 1000)}s`);

  // A picture the last build shrank, fetched back from the deployed copy, since
  // public/data starts empty on CI. '' when it can't be had.
  const carryImage = async (src) => {
    if (typeof src !== 'string' || !src.startsWith('/data/link-previews/img/')) return src || '';
    const local = resolve(PUBLIC, `.${src}`);
    try {
      await access(local);
      return src;
    } catch {
      /* not on disk yet — fetch it below */
    }
    try {
      const res = await fetch(`${SITE_ORIGIN}${src}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return '';
      await writeFile(local, Buffer.from(await res.arrayBuffer()));
      return src;
    } catch {
      return '';
    }
  };

  const builtAt = new Date().toISOString();
  let carried = 0;
  let stillFailed = 0;
  for (const doc of docs) {
    const name = linkPreviewsName(doc.uri);
    const path = resolve(OUT, `${name}.json`);
    const file = { uri: doc.uri, cid: doc.cid, builtAt, previews: {}, icons: {}, failed: [] };
    let previous;
    for (const url of doc.links) {
      let preview = previews[url];
      let iconValue = preview?.icon ? icons[preview.icon] : '';
      if (!preview) {
        previous ??= (await previousSnapshotData(name, path)) || {};
        const prev = previous.previews?.[url];
        if (prev) {
          preview = { ...prev };
          for (const key of ['image', 'thumb']) {
            if (preview[key]) preview[key] = await carryImage(preview[key]);
            if (!preview[key]) delete preview[key];
          }
          iconValue = prev.icon ? previous.icons?.[prev.icon] || '' : '';
          carried += 1;
        }
      }
      if (!preview) {
        file.failed.push(url);
        stillFailed += 1;
        continue;
      }
      if (preview.icon && iconValue) file.icons[preview.icon] = iconValue;
      else delete preview.icon;
      file.previews[url] = preview;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, serializeSnapshot(file), 'utf-8');
  }
  if (carried) warn(`link previews: ${carried} kept from the previous build`);
  log(`wrote link previews for ${docs.length} document(s), ${stillFailed} link(s) unread`);
  return { documents: docs.length, links: urls.length, failed: stillFailed, carried };
}

async function main() {
  log(`me=${ME_DID}`);
  let pds = await safe('resolvePds', () => resolvePds(ME_DID), null);
  if (!pds) {
    // A plc.directory outage is not a PDS move — accounts migrate rarely and
    // on purpose — so the host the last build read from is almost certainly
    // still the host, and the build can go on reading fresh data from it.
    const last = await previousSnapshotData(
      'snapshot-meta',
      resolve(OUT, 'snapshot-meta.json'),
    );
    pds =
      typeof last?.pds === 'string' && /^https:\/\//.test(last.pds)
        ? last.pds
        : null;
    if (pds)
      warn(`resolvePds failed — reading from the last build's PDS, ${pds}`);
  }
  if (!pds) {
    // Fail the build rather than ship it. This used to write an ok:false meta
    // file and exit 0, and since public/data, the sitemap, the feed and
    // llms.txt are all generated, `vite build` then deployed a site with none
    // of them: every page painting empty, every album, older night and
    // participant page 404ing at the edge, /sitemap.xml answering with the app
    // shell. A failed build leaves the current deployment serving instead. A
    // git-push deploy during the same outage fails too, which is the point.
    throw new Error(
      'No PDS resolved and no previous build to take one from — not shipping empty snapshots.',
    );
  }
  log(`pds=${pds}`);

  // --- Profile (AppView) ----------------------------------------------------
  const profile = await safe('getProfile', () => getProfile(ME_DID), null);
  // Guarded like the lists: a failed AppView read was written as {} over a
  // good profile, and the chrome lost its name and avatar for six hours.
  await writeJson('profile', profile || {}, {
    guardEmpty: true,
    countOf: (p) => (p?.did ? 1 : 0),
  });

  // --- Extended profile (is.dame.profile/self on PDS) -----------------------
  const extendedProfile = await safe(
    'extendedProfile',
    async () =>
      getRecord(pds, {
        repo: ME_DID,
        collection: COLLECTIONS.profile,
        rkey: 'self',
      }),
    null,
  );
  if (extendedProfile?.value) {
    const v = extendedProfile.value;
    if (!v.updatedAt && v.createdAt) v.updatedAt = v.createdAt;
    // Bake display URLs onto the profile's blobs — the portrait gallery and any
    // images inside the block body — so /themself paints them on first frame
    // rather than waiting for the live fetch to re-resolve the PDS.
    for (const photo of v.photos || []) annotateBlobUrl(photo?.image, pds, ME_DID);
    annotateLeafletBlobs(v.content, pds, ME_DID);
  }
  await writeJson('extendedProfile', extendedProfile || {});

  // --- Live state (is.dame.state append log) --------------------------------
  // Newest-first snapshot of the vitals log. The atmosphere-bar vitals panel
  // paints from the latest record (index 0) then refreshes live; the rest is
  // recent history, on hand for a future charts view without a rebuild. Capped
  // so the snapshot stays small (the PDS keeps the full series). Empty until
  // the first push exists — `safe` keeps the build going.
  const stateLog = backfillTimestamps(
    await safe(
      'listRecords:state',
      () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.state, max: 200 }),
      [],
    ),
  );
  const stateWritten = await writeJson('state', stateLog);

  // --- Nav menu override (is.dame.nav/self) ---------------------------------
  // Optional PDS override for the dock-sheet route list; snapshotted so the
  // menu paints the right routes on first load. getRecord 404s until one
  // exists — `safe` degrades it to {} and the site uses its hardcoded routes.
  const navRecord = await safe(
    'getRecord:nav',
    () => getRecord(pds, { repo: ME_DID, collection: COLLECTIONS.nav, rkey: 'self' }),
    null,
  );
  await writeJson('nav', navRecord || {});

  // --- Sky theme override (is.dame.sky/self) --------------------------------
  // Optional PDS override for the hour-tracking sky palette; snapshotted so the
  // first paint picks up the tuning without waiting on the live record. getRecord
  // 404s until one exists — `safe` degrades it to {} and the built-in palette stands.
  const skyRecord = await safe(
    'getRecord:sky',
    () => getRecord(pds, { repo: ME_DID, collection: COLLECTIONS.sky, rkey: 'self' }),
    null,
  );
  await writeJson('sky', skyRecord || {});

  // --- is.dame.page (pages keyed by rkey) -----------------------------------
  const pageRecords = backfillTimestamps(
    await safe(
      'listRecords:page',
      () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.page, max: 100 }),
      [],
    ),
  );
  const pages = {};
  for (const r of pageRecords) {
    const m = String(r.uri || '').match(/\/([^/]+)$/);
    if (m) pages[m[1]] = r;
  }
  // A map, so counted by key: a failed read is {} and must not blank every
  // page's intro and every card's description.
  const pagesWritten = await writeJson('pages', pages, {
    guardEmpty: true,
    countOf: keyCount,
  });

  // --- Hero phrases (is.dame.hero.phrase) -----------------------------------
  const heroPhrases = await safe(
    'listRecords:heroPhrase',
    () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.heroPhrase, max: 200 }),
    [],
  );
  await writeJson('hero', heroPhrases);

  // --- Ratioed (is.dame.creating.ratioed.piece) -----------------------------
  // Per-piece measurements embedded in the Ratioed essay. The charts ship with
  // a bundled seed and fall back to it, so an empty snapshot is harmless — this
  // only saves the round-trip on first paint.
  const ratioedPieces = await safe(
    'listRecords:ratioedPiece',
    () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.ratioedPiece, max: 100 }),
    [],
  );
  // Guarded like every other snapshot, and the guarded value is what the
  // sitemap is built from below: without this, a failed read dropped all
  // seventeen /creating/ratioed/NN URLs while snapshot-meta still said ok.
  const ratioedWritten = await writeJson('ratioed', ratioedPieces, { guardEmpty: true });
  await writeRatioedRoster(ratioedPieces);
  await writeRatioedSeed(ratioedPieces);

  // The prose on a piece's page, edited in the studio and read here so the page
  // paints the artist's wording rather than the build's built-ins and then
  // swapping. Absent is the ordinary state until something is rewritten, and it
  // costs nothing: every field falls back to the sentence the site ships with.
  const ratioedCopy = await safe(
    'getRecord:ratioedCopy',
    () => getRecord(pds, { repo: ME_DID, collection: COLLECTIONS.ratioedCopy, rkey: 'self' }),
    null,
  );
  await writeJson('ratioedCopy', ratioedCopy || { value: {} });

  // The newsletter's words around its form (src/lib/newsletterCopy.js), read
  // here for the same reason: the form paints the written wording on its first
  // frame. Absent until something is rewritten, and every field falls back.
  const newsletterCopy = await safe(
    'getRecord:newsletter',
    () => getRecord(pds, { repo: ME_DID, collection: COLLECTIONS.newsletter, rkey: 'self' }),
    null,
  );
  await writeJson('newsletter', newsletterCopy || { value: {} });

  // --- Resume (is.dame.resume + backlinked jobs + education) ----------------
  // One combined snapshot so /resume paints instantly; the page re-fetches
  // all three collections live and resolves the backlinks in the browser.
  // Written further down, once the documents its work links point at are in
  // hand (see writeResume).
  const [resumes, resumeJobs, resumeEducation] = await Promise.all([
    safe('listRecords:resume', () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.resume, max: 50 }), []),
    safe('listRecords:resumeJob', () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.resumeJob, max: 200 }), []),
    safe('listRecords:resumeEducation', () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.resumeEducation, max: 100 }), []),
  ]);

  // --- Curating (is.dame.arena.channel → are.na gallery snapshots) ----------
  // Guest tier is 30 req/min; an ARENA_ACCESS_TOKEN (read-only personal
  // token, set in the Vercel env) unlocks the account tier, so the
  // inter-request spacing adapts to whichever budget we have.
  const arenaAuthed = Boolean(arenaAccessToken());
  const arenaDelayMs = arenaAuthed ? 250 : 2100;
  // Null, not [], on a failed read: an empty list is an answer (every gallery
  // switched off) and a failed read is not.
  const arenaChannelRecords = await safe(
    'listRecords:arenaChannel',
    () => listRecords(pds, { repo: ME_DID, collection: COLLECTIONS.arenaChannel, max: 100 }),
    null,
  );
  const enabledGalleries = (arenaChannelRecords || [])
    .map((r) => ({ rkey: String(r.uri || '').split('/').pop(), value: r.value || {} }))
    .filter((g) => g.rkey && g.value.arenaSlug && g.value.enabled !== false)
    .sort((a, b) => (a.value.order ?? 0) - (b.value.order ?? 0));
  log(`arena: ${enabledGalleries.length} enabled channel(s), auth=${arenaAuthed}`);

  // A channel whose are.na read failed used to be skipped, which dropped it
  // from curating.json, the sitemap and llms.txt — and, on CI, left no
  // curating-<rkey>.json at all. are.na rate-limits by the minute, which the
  // retry backoff can't wait out, so this is an ordinary failure. Carry the
  // last build's copy of that one gallery forward instead, and say so.
  // Read once, a miss included: with the site down too, asking again for every
  // failed channel would sit through the same timeout each time.
  let previousCurating;
  const previousGalleries = async () => {
    previousCurating ??= previousSnapshotData(
      'curating',
      resolve(OUT, 'curating.json'),
    );
    return (await previousCurating)?.galleries || [];
  };
  const carryGalleryForward = async (rkey) => {
    const prev = (await previousGalleries()).find((p) => p?.slug === rkey);
    if (!prev) return null;
    const name = `curating-${rkey}`;
    const file = await previousSnapshotData(name, resolve(OUT, `${name}.json`));
    if (file) await writeJson(name, file);
    warn(
      `arena: ${rkey} unreadable — carrying the previous build's gallery forward`,
    );
    preservedSnapshots.push({
      name,
      prevCount: file?.blocks?.length ?? 0,
      rejected: null,
    });
    return prev;
  };

  const galleries = [];
  if (!arenaChannelRecords) {
    // The list itself failed, so every gallery the last build had is one whose
    // read failed.
    for (const prev of await previousGalleries()) {
      const kept = prev?.slug ? await carryGalleryForward(prev.slug) : null;
      if (kept) galleries.push(kept);
    }
  }
  for (const g of enabledGalleries) {
    const snap = await safe(
      `arena:${g.value.arenaSlug}`,
      async () => {
        const meta = await fetchChannelMeta(g.value.arenaSlug);
        const { blocks, truncated } = await fetchAllBlocks(g.value.arenaSlug, {
          delayMs: arenaDelayMs,
        });
        return { meta, blocks, truncated };
      },
      null,
    );
    if (!snap) {
      const kept = await carryGalleryForward(g.rkey);
      if (kept) galleries.push(kept);
      continue;
    }

    const gallery = {
      slug: g.rkey,
      arenaSlug: g.value.arenaSlug,
      title: g.value.title || arenaText(snap.meta?.title) || g.rkey,
      description: g.value.description || arenaText(snap.meta?.description) || '',
      blockCount: snap.blocks.length,
      cover: pickCoverThumb(snap.blocks, g.value.coverBlockId),
      // The first six blocks, so /curating can show what each channel holds
      // before its name is read.
      strip: channelStrip(snap.blocks),
      order: g.value.order ?? 0,
      // Carried, not applied: the blocks stay in are.na's position order in the
      // snapshot and the page orders them at render (see CuratingChannel.jsx),
      // so a random gallery isn't frozen into one shuffle per deploy.
      blockOrder: g.value.blockOrder || undefined,
      pinnedBlockIds: Array.isArray(g.value.pinnedBlockIds) ? g.value.pinnedBlockIds : undefined,
      // Channel-level change marker: lets the client skip re-paginating
      // contents when the channel hasn't changed since this snapshot.
      updatedAt: snap.meta?.updated_at || null,
      // When the channel was made on are.na: the age in the line under its title.
      createdAt: snap.meta?.created_at || null,
    };
    galleries.push(gallery);
    await writeJson(`curating-${g.rkey}`, {
      builtAt: new Date().toISOString(),
      gallery,
      truncated: snap.truncated,
      blocks: snap.blocks,
    });
  }
  // Written even when empty so the index page's snapshot never 404s.
  await writeJson('curating', { builtAt: new Date().toISOString(), galleries });

  // --- Mothing (iNaturalist) ------------------------------------------------
  // External API, not the PDS — but snapshotted the same way so /mothing
  // paints instantly and has a fallback if iNaturalist is unreachable at
  // runtime. Location data is stripped by `fetchMothData`.
  //
  // Guarded, and everything below reads what was WRITTEN: a failed pull is
  // `observations: []`, and shipping that put every night outside iNaturalist's
  // latest 200 observations past the edge's reach (a 404) and dropped every
  // night from the sitemap and llms.txt until the next build.
  const mothingFetched = await safe(
    'fetchMothData',
    () => fetchMothData({ user: INATURALIST_USER }),
    { user: INATURALIST_USER, stats: null, observations: [] },
  );
  const mothing = await writeJson(
    'mothing',
    { builtAt: new Date().toISOString(), ...mothingFetched },
    { guardEmpty: true },
  );

  // --- Guestbook (Constellation backlinks → signatures) ---------------------
  // Not from my PDS: every signature lives on the SIGNER's own repo, and the
  // book is reassembled at read time (backlink index → record hydration →
  // profiles — see src/lib/guestbook.js). That's several round-trips deep, so
  // /welcoming opened on a skeleton every time. Snapshotting the first page
  // here lets the page paint at once; the browser re-runs the same walk on
  // visit and slides in anything signed since this build.
  //
  // The page written here is exactly what `fetchGuestbookEntries()` returns —
  // including the entries the host has hidden and the ones the language filter
  // flags, both marked as such. That's the same payload the browser already
  // downloads on every visit (the curating happens at render), so the snapshot
  // discloses nothing the live page doesn't.
  const guestbookPage = await safe(
    'fetchGuestbookEntries',
    async () => {
      const page = await fetchGuestbookEntries();
      // `null` means the backlink index is unreachable — a transient failure,
      // not an empty book, so throw and let `safe` retry it.
      if (!page) throw new Error('backlink index unreachable');
      return page;
    },
    null,
  );
  if (guestbookPage) {
    // Signer profiles come from the AppView, which can rate-limit a build box.
    // Losing them isn't fatal — those rows paint by DID until the live read
    // fills the names in — but it's worth seeing in the build log.
    const named = guestbookPage.entries.filter((e) => e.profile).length;
    log(`guestbook: ${guestbookPage.entries.length} signature(s), ${named} with profiles`);
    // A profileViewDetailed is mostly fields a signature row never shows
    // (banner, counts, viewer state, description) — three quarters of the
    // snapshot's weight. Keep the three a row reads; the live read carries the
    // full thing for anything that ever wants it. Same spirit as `leanMedia`.
    guestbookPage.entries = guestbookPage.entries.map((entry) => ({
      ...entry,
      profile: entry.profile
        ? {
            did: entry.profile.did,
            handle: entry.profile.handle,
            displayName: entry.profile.displayName,
            avatar: entry.profile.avatar,
          }
        : null,
    }));
  }
  await writeJson(
    'guestbook',
    { builtAt: new Date().toISOString(), ...(guestbookPage || { entries: [] }) },
    { guardEmpty: true },
  );

  // --- Experimenting (my experiments + visitors' reactions to them) ---------
  // The experiments are records on my repo; the reactions are records on the
  // REACTORS' repos, gathered the way the guestbook's signatures are (backlink
  // index → record hydration → profiles; see src/lib/experimentReactions.js).
  // Snapshotting both lets /experimenting paint its tallies at once. The
  // browser then asks the index what has changed, and fetches only the
  // reactions left since this build.
  //
  // What is written is what the public page shows: no drafts, and none of the
  // reactions the host has hidden.
  const experimentRecords = await safe(
    'fetchExperimentRecords',
    () => fetchExperimentRecords({ pds }),
    [],
  );
  const bench = listExperiments(experimentRecords);
  const benchReactions = {};
  for (const record of bench) {
    const gathered = await safe(
      `fetchReactions ${rkeyFromAtUri(record.uri)}`,
      async () => {
        const page = await fetchReactions(record.uri);
        // `null` is the backlink index being unreachable, not an experiment
        // nobody reacted to, so throw and let `safe` retry it.
        if (!page) throw new Error('backlink index unreachable');
        return page;
      },
      null,
    );
    // Left out when the index couldn't be reached: the browser gathers them
    // itself rather than being told there are none.
    if (!gathered) continue;
    const hidden = new Set(Array.isArray(record.value?.hidden) ? record.value.hidden : []);
    const reactions = gathered.reactions.filter((r) => !hidden.has(r.uri));
    benchReactions[record.uri] = {
      reactions,
      total: reactions.length,
      truncated: gathered.truncated,
    };
  }
  if (bench.length) {
    const count = Object.values(benchReactions).reduce((n, g) => n + g.total, 0);
    log(`experimenting: ${bench.length} experiment(s), ${count} reaction(s)`);
  }
  const experimentingWritten = await writeJson(
    'experimenting',
    { builtAt: new Date().toISOString(), experiments: bench, reactions: benchReactions },
    { guardEmpty: true },
  );

  // --- Registry-driven ingest (delegated to the shared builder) -------------
  const { unified, perCollection, perVerb, authorFeed, counts } = await buildUnifiedFeed({
    pds,
    me: ME_DID,
    appview: APPVIEW,
    // leanMedia: keep the big inline PNG/SVG data-URLs out of the static
    // snapshot JSON (the live in-memory feed and the record page still show
    // the real media).
    options: { log, warn, leanMedia: true },
  });

  await writeJson('posts', authorFeed, { guardEmpty: true });

  // What landed on disk, which is not always what was fetched: the guard can
  // decide to keep the previous snapshot. The XML below is built from these
  // rather than from the fetched arrays — it has no bundled seed and nothing
  // corrects it at runtime, so a failed read used to preserve blogs.json and
  // still ship an Atom feed with zero entries to every subscriber.
  const written = {};
  for (const [name, records] of Object.entries(perCollection)) {
    written[name] = await writeJson(name, records, { guardEmpty: true });
  }

  // --- The atmosphere bar's seed (chrome.json) -----------------------------
  // The top bar paints its status, its now-playing and its vitals from the
  // newest record of now.json, listening.json and state.json, and so every
  // cold load downloaded and parsed all three, several hundred KB of JSON,
  // for one record apiece. This is those three records on their own (see
  // fetchChromeSeed in src/lib/snapshot.js). Taken from what landed on disk,
  // so it agrees with the full files when a guard kept a previous snapshot;
  // the full files stay for /logging, /listening and the vitals history.
  await writeJson('chrome', {
    now: written.now?.[0] || null,
    listening: written.listening?.[0] || null,
    state: (Array.isArray(stateWritten) && stateWritten[0]) || null,
  });

  // Multi-collection verbs also write a combined `<verb>.json` for
  // page-level consumers that want everything at once.
  for (const verbConfig of VERB_REGISTRY) {
    if (!shouldWriteCombinedVerbFile(verbConfig)) continue;
    const items = perVerb[verbConfig.verb] || [];
    await writeJson(verbConfig.verb, items, { guardEmpty: true });
  }

  // §6.1: Home paints ≤100 items and refreshes live, so the static seed only
  // needs the most-recent slice. `unified` is already sorted newest-first, so a
  // head slice is the most-recent N by timestamp. The item SHAPE is unchanged —
  // only the count shrinks (from full per-collection caps to ~150).
  const homeFeed = unified.slice(0, HOME_SNAPSHOT_MAX);
  await writeJson('unifiedFeed', homeFeed, { guardEmpty: true });

  await writeFirstSightings(mothing, written);

  // --- Link previews (every document's links, looked up once) ---------------
  // From what landed on disk, so the previews describe the documents the site
  // will actually serve. One attempt: the pass is long, bounded, and carries
  // the last build's previews forward for any link it can't read.
  const linkPreviewStats = await safe(
    'linkPreviews',
    () =>
      writeLinkPreviews([
        ...(Array.isArray(written.blogs) ? written.blogs : []),
        ...(Array.isArray(written.creations) ? written.creations : []),
        ...(extendedProfile?.value ? [extendedProfile] : []),
      ]),
    null,
    { attempts: 1 },
  );

  await writeResume({
    resumes,
    jobs: resumeJobs,
    education: resumeEducation,
    written,
  });

  // --- Albums ---------------------------------------------------------------
  // An album is derived, not stored (see src/lib/albums.js), so it has to be
  // derived from ENOUGH plays. The registry caps a listening snapshot at 100
  // records per lexicon — right for a feed, far short of an archive, and an
  // album whose plays all fall outside that window would have a page the site
  // renders and the edge 404s. So the albums index gets its own deeper pull.
  //
  // A pull is whole or it throws (listTealPlays rejects when either namespace
  // fails), so a failure comes back as the empty fallback and the empty-guard
  // carries the previous index forward. Skipping the write instead shipped a
  // build with no albums.json at all, and every album page 404ed at the edge.
  // No `minRatio`: the index is a window of the newest plays, and a week of one
  // record on repeat legitimately narrows it, which a ratio guard would refuse
  // build after build against an index it had itself carried forward.
  const albumPull = await safe(
    'albums',
    async () => {
      const plays = await listTealPlays(pds, { repo: ME_DID, max: ALBUM_PLAY_MAX });
      return { plays: plays.length, albums: buildAlbums(plays, { maxTracks: SNAPSHOT_TRACK_CAP }) };
    },
    { plays: 0, albums: [] },
  );
  // What landed on disk, not what was fetched: the empty-guard can decide to
  // keep the previous index, and the sitemap below has to list the albums the
  // site will actually answer to.
  const albumsWritten = await writeJson(
    'albums',
    { builtAt: new Date().toISOString(), plays: albumPull.plays, albums: albumPull.albums },
    { guardEmpty: true },
  );

  // --- Discoverability: sitemap.xml + Atom feed -----------------------------
  // Generated from the snapshots already in hand. Blog posts live in the
  // `blogs` snapshot (site.standard.document); creative works are the legacy
  // `creations` plus any portfolio-/cross-posted standard doc; curating
  // channels are the enabled are.na galleries.
  const blogRecords = Array.isArray(written.blogs) ? written.blogs : [];
  const creationRecords = Array.isArray(written.creations) ? written.creations : [];
  const creatingRecords = [
    ...blogRecords.filter((r) => showOnCreating(r?.value)),
    ...creationRecords,
  ];
  const builtAt = new Date().toISOString();
  await safe(
    'sitemap',
    () =>
      writePublicFile(
        'sitemap.xml',
        buildSitemap({
          blogRecords,
          creatingRecords,
          curatingChannels: galleries,
          ratioedPieces: Array.isArray(ratioedWritten) ? ratioedWritten : ratioedPieces,
          mothNights: buildSessions(mothing?.observations).sessions.map((n) => n.date),
          albums: albumsWritten?.albums || [],
          pages: pagesWritten,
          experiments: experimentingWritten?.experiments || [],
          builtAt,
        }),
      ),
    null,
  );
  await safe(
    'feed',
    () => writePublicFile('feed.xml', buildAtomFeed({ blogRecords, builtAt })),
    null,
  );
  await safe(
    'llms',
    () =>
      writePublicFile(
        'llms.txt',
        buildLlmsTxt({
          pds,
          blogRecords,
          creatingRecords,
          curatingChannels: galleries,
          ratioedPieces: Array.isArray(ratioedWritten) ? ratioedWritten : ratioedPieces,
          mothNights: buildSessions(mothing?.observations).sessions.map((n) => n.date),
          albums: albumsWritten?.albums || [],
          pages: pagesWritten,
          experiments: experimentingWritten?.experiments || [],
        }),
      ),
    null,
  );

  // --- Snapshot meta --------------------------------------------------------
  await writeJson('snapshot-meta', {
    builtAt: new Date().toISOString(),
    pds,
    appview: APPVIEW,
    did: ME_DID,
    counts,
    // The FULL per-filter counts, over the untrimmed feed — unifiedFeed.json is
    // cut to HOME_SNAPSHOT_MAX (§6.1), so anything counted from it undercounts.
    // Recorded rather than consumed: Home counts the trimmed feed today. Keys
    // match FeedFilters.feedFilterCounts (verb names + `replying`).
    feedCounts: feedFilterCounts(unified, ME_DID),
    // The hover previews: documents and links looked up, and how many links
    // neither this build nor the last could read.
    linkPreviews: linkPreviewStats,
    homeFeedCount: homeFeed.length,
    // §8.3: snapshots kept from a prior good build instead of an empty fetch.
    preserved: preservedSnapshots,
    ok: preservedSnapshots.length === 0,
  });

  // What the build actually shipped, said out loud.
  //
  // snapshot-meta records `ok` and `preserved` on every run and NOTHING reads
  // the file — not src, not api/rebuild.js, not CI — so a degraded build was
  // indistinguishable from a healthy one to every consumer of it, including
  // whoever is watching the log. It stays (it is a useful record of a run), and
  // now the run says so too. Not a failure: a preserved snapshot is the guard
  // working, and a deploy that ships last build's blog is exactly what it is
  // for. It just must not pass in silence.
  if (preservedSnapshots.length) {
    warn(
      `DEGRADED BUILD — ${preservedSnapshots.length} snapshot(s) kept from the previous run: ` +
        preservedSnapshots
          .map((p) => `${p.name} (${p.prevCount} kept${p.rejected != null ? `, ${p.rejected} rejected` : ''})`)
          .join(', '),
    );
  }

  log('done');
}

main().catch((err) => {
  console.error('[prefetch] fatal', err);
  process.exitCode = 1;
});
