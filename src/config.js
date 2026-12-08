// Site-wide constants. The verb/feed surface is configured in
// `src/lib/verbRegistry.js`; this file pins the few remaining identity
// values and re-exports the legacy `COLLECTIONS` / `VERBS` symbols that the
// rest of the codebase already imports.

import { VERBS as REGISTRY_VERBS, primaryNsid, NSIDS } from './lib/verbRegistry.js';

export const ME_DID = 'did:plc:gq4fo3u6tqzzdkjlwzpb23tj';
export const ME_HANDLE = 'dame.is';
// A calendar date, not an instant — read it through lib/dayOfLife.js. As a
// moment (`new Date(BIRTHDATE)`) it lands on May 6 anywhere west of UTC.
export const BIRTHDATE = '1993-05-07';
export const GITHUB_REPO = 'dame-is/dame.is';
export const APPVIEW = 'https://public.api.bsky.app';
export const PLC_DIRECTORY = 'https://plc.directory';
// Where the ATProto OAuth flow lands on the way back. Registered as the
// client's redirect URI, watched for by the session provider (it has to load
// the OAuth stack here even for a visitor with no session hint), and treated
// by the nav dock as "this load is a return trip, not a reload".
export const OAUTH_CALLBACK_PATH = '/oauth/callback';

// --- iNaturalist / mothing -------------------------------------------------
// The /mothing page + PDS mirror pull moth observations from iNaturalist.
// "Moths" = Lepidoptera (47157) minus butterflies (Papilionoidea, 47224),
// since iNat has no single "moths" taxon. Location data is intentionally
// never ingested — see src/lib/inaturalist.js.
export const INATURALIST_USER = 'anisota';
export const INATURALIST_API = 'https://api.inaturalist.org/v1';
// Where the /mothing pages credit the data. The project, not the account:
// the observations are the point, and the page is already the account's.
export const INATURALIST_URL = 'https://www.inaturalist.org';
export const LEPIDOPTERA_TAXON_ID = 47157; // moths + butterflies
export const BUTTERFLY_TAXON_ID = 47224; // Papilionoidea, excluded
export const MOTHING_NSID = 'is.dame.mothing';
export const MOTHING_OBSERVATION_NSID = 'is.dame.mothing.observation';
// Everything else on iNaturalist — every observation that isn't a moth
// (butterflies, birds, plants, fungi, other insects…) — mirrors here and
// rides the `observing` verb in the home feed. Same privacy guarantees as
// mothing: no location is ever stored. See src/lib/inaturalist.js.
export const OBSERVING_NSID = 'is.dame.observing';
export const OBSERVING_OBSERVATION_NSID = 'is.dame.observing.observation';

/**
 * Creative works and blog posts are both `site.standard.document` records;
 * the publication they belong to (their `site` field) decides which surface
 * they appear on. This is the `at://` URI of the publication that holds the
 * portfolio / creative works — every `site.standard.document` pointing at it
 * renders on `/creating`; all other standard docs render on `/blogging`.
 *
 * Create it once with `node scripts/portfolio/create-publication.mjs` and
 * paste the printed `at://` URI here. While it stays `null` the site keeps
 * its legacy behavior: `/creating` shows only `is.dame.creating.work`
 * records and every `site.standard.document` is treated as a blog post.
 */
export const PORTFOLIO_PUBLICATION = 'at://did:plc:gq4fo3u6tqzzdkjlwzpb23tj/site.standard.publication/3mpjrojpfzg2d';

/**
 * The blog publication ("dame's leaflets"). Standard docs pointing here render
 * on `/blogging`. Used as the `site` value when migrating the legacy Eleventy
 * markdown blog posts into `site.standard.document` records (see
 * `src/lib/legacyBlog.js` and the admin "Legacy blog migration" panel).
 */
export const BLOG_PUBLICATION = 'at://did:plc:gq4fo3u6tqzzdkjlwzpb23tj/site.standard.publication/3lpq72oeo3c2y';

// --- guestbook ---------------------------------------------------------------
// The guestbook is read from backlinks: visitors write an
// `is.dame.guestbook.entry` record on their OWN PDS whose `subject` points at
// the singleton book record below; Constellation indexes the links and
// Slingshot hydrates the records. See lexicons/GUESTBOOK.md.
export const GUESTBOOK_NSID = 'is.dame.guestbook';
export const GUESTBOOK_ENTRY_NSID = 'is.dame.guestbook.entry';
export const GUESTBOOK_SUBJECT = `at://${ME_DID}/${GUESTBOOK_NSID}/self`;

// The retired "lofi" guestbook that predated is.dame.guestbook. Visitors signed
// it by writing an `a.guestbook.i.signed` record whose `guestbook` field pointed
// at the book record below (rkey `guestbook`, not `self`). That book is closed —
// new signatures use is.dame.guestbook.entry — but its signatures are real
// history, so the guestbook read path folds them in as older entries. Same
// backlink-assembly mechanism, just a different collection + field name.
// See lexicons/GUESTBOOK.md → "The original lofi guestbook".
export const LEGACY_GUESTBOOK_NSID = 'a.guestbook.for.my.pds';
export const LEGACY_GUESTBOOK_ENTRY_NSID = 'a.guestbook.i.signed';
export const LEGACY_GUESTBOOK_SUBJECT = `at://${ME_DID}/${LEGACY_GUESTBOOK_NSID}/guestbook`;

// --- experimenting -----------------------------------------------------------
// /experimenting: quick prototypes and concepts, posted to find out what
// people make of them. An experiment is an `is.dame.experiment` record on my
// repo; a visitor's reaction is an `is.dame.experiment.reaction` record on
// THEIR repo whose `subject` points back at it, gathered from backlinks the
// way the guestbook's signatures are. See lexicons/EXPERIMENTING.md.
export const EXPERIMENT_NSID = 'is.dame.experiment';
export const EXPERIMENT_REACTION_NSID = 'is.dame.experiment.reaction';

// Sunfarming (experiments/sunfarming): a player who finishes an island can
// post the result as an `is.dame.sunfarming.result` record on THEIR repo. Its
// `subject` is an at-uri naming the island's board,
// `at://<me>/is.dame.sunfarming.island/<key>`, which is how everyone's results
// for one island are found again from backlinks. Nothing is ever written at
// that address: it is a name, not a record. See lexicons/SUNFARMING.md.
export const SUNFARMING_RESULT_NSID = 'is.dame.sunfarming.result';
export const SUNFARMING_ISLAND_NSID = 'is.dame.sunfarming.island';

// --- state / vitals ----------------------------------------------------------
// Live iPhone-sourced physical + ambient state (heart rate, activity, battery,
// ambient sound, calories) — an append-only log keyed by TID. The LATEST record
// is the current "right now" the atmosphere-bar vitals panel reads; the full
// series is the history. Each record is immutable, so an is.dame.now status can
// strong-ref the one captured alongside it (is.dame.now.stateRef). Posted from
// an iPhone Apple Shortcut; see lexicons/STATE.md.
export const STATE_NSID = 'is.dame.state';

// --- nav menu ----------------------------------------------------------------
// Optional PDS override for the nav-menu (dock sheet) route list. The singleton
// at is.dame.nav/self can select / reorder / relabel / hide entries; when its
// `enabled` flag is off (or no record exists) the site uses the hardcoded
// routes in src/lib/navRoutes.js. Edited in the admin "Nav menu" panel.
export const NAV_NSID = 'is.dame.nav';

// --- sky theme ---------------------------------------------------------------
// Optional PDS override for the hour-tracking "sky" theme. The singleton at
// is.dame.sky/self carries per-hour parametric tuning (horizon pop, warmth,
// contrast, background color, glow) that layers on top of the built-in
// derivation in src/lib/skyTheme.js. When its `enabled` flag is off (or no
// record exists) the site uses the hardcoded hourly palette unchanged. Edited
// live in the admin "Sky theme studio" panel; snapshotted to public/data/sky.json.
export const SKY_NSID = 'is.dame.sky';

// Stream overlays for OBS: one record per overlay, its key the overlay's id in
// /overlay/:id. See src/lib/overlay.js and lexicons/is.dame.overlay.json.
export const OVERLAY_NSID = 'is.dame.overlay';

// Infrastructure-only collections (not surfaced as feed verbs).
const PAGE_NSID = 'is.dame.page';
const PROFILE_NSID = 'is.dame.profile';
const HERO_PHRASE_NSID = 'is.dame.hero.phrase';
const RESUME_NSID = 'is.dame.resume';
const RESUME_JOB_NSID = 'is.dame.resume.job';
const RESUME_EDUCATION_NSID = 'is.dame.resume.education';
const ARENA_CHANNEL_NSID = 'is.dame.arena.channel';
const RATIOED_PIECE_NSID = 'is.dame.creating.ratioed.piece';
const RATIOED_TEMPLATE_NSID = 'is.dame.creating.ratioed.template';
const RATIOED_COPY_NSID = 'is.dame.creating.ratioed.copy';
// The newsletter's standing words (lib/newsletterCopy.js), a singleton at self.
const NEWSLETTER_NSID = 'is.dame.newsletter';

// --- Ratioed -----------------------------------------------------------------
// Per-piece measurements for the Ratioed art project. Each record carries a
// `subject` pointing at the Bluesky post that IS the piece, so Constellation
// indexes them and the catalogue entries show up as backlinks on the artwork
// itself — same pattern as the guestbook (see lib/guestbook.js).
export const RATIOED_SOURCE = `${RATIOED_PIECE_NSID}:subject`;

// The document these charts belong to. Used by the admin panel to link straight
// to the essay the blocks are embedded in.
export const RATIOED_DOC_RKEY = '3mrlnl6oyuj2d';

/**
 * The URL segment the Ratioed essay lives under, i.e. `/creating/<this>`, and
 * the parent of every per-piece page (`/creating/ratioed/13`).
 *
 * Must agree with the essay document's own `path` field on the PDS. A standard
 * document is reachable at BOTH its `path` and its record key (see
 * `CreatingWork`), so `/creating/3mrlnl6oyuj2d/13` keeps working whatever this
 * says — this is only which form the site links to and calls canonical.
 */
export const RATIOED_PATH = 'ratioed';

// --- are.na ------------------------------------------------------------------
// The /curating galleries render live from are.na (ARENA_CHANNEL_NSID records
// point at channels), and the whole account is mirrored onto the PDS by
// `arena-mirror/` (see scripts/mirror-arena.mjs + api/mirror-arena.js).
export const ARENA_USER = 'dame';

// Where the mirror keeps each block, keyed by its are.na id (arena-mirror's
// default nsidBase, which api/mirror-arena.js doesn't override). A block's page
// on /curating names its record here as the page's own, once the mirror has
// caught up with it: the mirror runs once a day.
export const ARENA_MIRROR_BLOCK_NSID = 'is.dame.arena.mirror.block';

/**
 * Legacy verb-or-shorthand → NSID lookup. Existing call sites
 * (`COLLECTIONS.now`, `COLLECTIONS.listen`, `COLLECTIONS.leaflet`, …) keep
 * working; new code should reach into `verbRegistry` directly instead.
 */
export const COLLECTIONS = {
  now: primaryNsid('logging'),
  blogging: primaryNsid('blogging'),
  // pub.leaflet.document is a separate source for the `blogging` verb; keep
  // a direct alias for the few call sites that still address it by hand.
  leaflet: 'pub.leaflet.document',
  creating: primaryNsid('creating'),
  listen: primaryNsid('listening'),
  page: PAGE_NSID,
  profile: PROFILE_NSID,
  heroPhrase: HERO_PHRASE_NSID,
  resume: RESUME_NSID,
  resumeJob: RESUME_JOB_NSID,
  resumeEducation: RESUME_EDUCATION_NSID,
  arenaChannel: ARENA_CHANNEL_NSID,
  ratioedPiece: RATIOED_PIECE_NSID,
  ratioedTemplate: RATIOED_TEMPLATE_NSID,
  ratioedCopy: RATIOED_COPY_NSID,
  newsletter: NEWSLETTER_NSID,
  state: STATE_NSID,
  nav: NAV_NSID,
  sky: SKY_NSID,
  overlay: OVERLAY_NSID,
  experiment: EXPERIMENT_NSID,
};

/** Gerund verbs surfaced on the home feed. Sourced from the registry. */
export const VERBS = REGISTRY_VERBS;

/** Every NSID the site knows how to ingest. Useful for routing fall-through. */
export const KNOWN_NSIDS = NSIDS;
