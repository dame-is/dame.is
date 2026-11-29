// /experimenting: what an experiment is, and what a pile of reactions to one
// adds up to. Pure helpers, with nothing here that touches the network, so the
// pages, the build's snapshot, the edge and the tests all read an experiment
// the same way. Reading and writing reactions lives in experimentReactions.js.
//
// An experiment is an `is.dame.experiment` record on my repo: a title, the idea
// in a sentence or two, and whatever there is to show for it so far (a picture,
// a link to try, a longer write-up). It is posted to find out what people make
// of it before any more gets built, so the page's other half is the reactions:
// `is.dame.experiment.reaction` records on the REACTORS' repos, each pointing
// back at the experiment. See lexicons/EXPERIMENTING.md.

import { rkeyFromAtUri, tidToTimestamp } from './atproto.js';
import { compareIsoDesc } from './time.js';
import { ME_DID, EXPERIMENT_NSID, EXPERIMENT_REACTION_NSID } from '../config.js';
import { SITE_HOST } from './linkPreviews.js';

/** Where the experiments are listed. */
export const EXPERIMENTING_PATH = '/experimenting';

/**
 * The address an experiment's own page answers to: its `slug` when it has
 * one, else the name of the built-in demo its link leads to, else its record
 * key. The record key never changes (every reaction points at it), so the
 * slug is a field of the record rather than the key, and the old
 * `/experimenting/{rkey}` address keeps working beside it (findExperiment).
 */
export function experimentSlug(record) {
  const own = cleanSlug(record?.value?.slug);
  if (own) return own;
  const demo = builtInFor(record?.value);
  if (demo) return demo.name;
  return rkeyFromAtUri(record?.uri) || '';
}

/**
 * A slug as an address can carry it: lowercase letters, digits and single
 * hyphens. Anything else typed is folded into that ("Nesting, take 2" →
 * "nesting-take-2"), so a slug can be written by hand without a rule to learn.
 */
export function cleanSlug(raw) {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
}

/**
 * The page for one experiment: `/experimenting/{slug}`. Takes the record, or
 * a slug or record key as a string.
 */
export function experimentPath(recordOrKey) {
  const key = typeof recordOrKey === 'string' ? recordOrKey : experimentSlug(recordOrKey);
  return key ? `${EXPERIMENTING_PATH}/${encodeURIComponent(key)}` : EXPERIMENTING_PATH;
}

/**
 * The experiments built into this site, each a package of its own under
 * experiments/ that the site only imports (see experiments/README.md).
 *
 * An experiment has two pages. `/experimenting/{slug}` is about it: the
 * picture, the write-up, the reactions. `/experimenting/{name}/demo` is the
 * thing itself, which for all but the atmospheric workbench takes the whole
 * window (`immersive`; see experiments/CLAUDE.md). The demo's address is
 * fixed by its package name, so it stays put when the record's slug changes.
 *
 * Each also ships a share image (`og.jpg` at its package root), which the
 * build serves at demoImagePath(name). It is the demo page's og:image, and
 * the picture its record shows when the record says to use the demo's.
 *
 * Until 2026-11-29 the demos themselves sat at `/experimenting/{name}`.
 * That address is now the experiment's own page, one tap from the demo, and
 * a record whose link still names it is read as naming the demo
 * (builtInFor).
 */
export const BUILT_IN_EXPERIMENTS = Object.freeze(
  [
    { name: 'culturing', immersive: true },
    { name: 'sunfarming', immersive: true },
    { name: 'atmospheric-workbench', immersive: false },
    { name: 'reality-map', immersive: true },
  ].map((e) => Object.freeze(e)),
);

/** Where a built-in experiment's demo runs. */
export function demoPath(name) {
  return `${EXPERIMENTING_PATH}/${name}/demo`;
}

/** Where the build serves a built-in demo's share image. */
export function demoImagePath(name) {
  return `/data/experiments/${name}.jpg`;
}

export const CULTURING_PATH = demoPath('culturing');
export const SUNFARMING_PATH = demoPath('sunfarming');
export const ATMOSPHERIC_WORKBENCH_PATH = demoPath('atmospheric-workbench');
export const REALITY_MAP_PATH = demoPath('reality-map');

/** Every built-in demo's address. */
export const EXPERIMENT_PAGE_PATHS = Object.freeze(BUILT_IN_EXPERIMENTS.map((e) => demoPath(e.name)));

const withoutTrailingSlash = (pathname) => String(pathname || '').replace(/\/+$/, '');

export function isExperimentPagePath(pathname) {
  return EXPERIMENT_PAGE_PATHS.includes(withoutTrailingSlash(pathname));
}

/**
 * The built-in demos that take the whole window. On one of these none of the
 * site's own interface is drawn (no bars, no dock, no inspect layer; App.jsx
 * asks this to decide), and the experiment carries the way back out itself.
 */
export const IMMERSIVE_EXPERIMENT_PATHS = Object.freeze(
  BUILT_IN_EXPERIMENTS.filter((e) => e.immersive).map((e) => demoPath(e.name)),
);

export function isImmersiveExperimentPath(pathname) {
  return IMMERSIVE_EXPERIMENT_PATHS.includes(withoutTrailingSlash(pathname));
}

/**
 * The built-in experiments that no record points at yet, so are on no bench:
 * a record (a draft included) whose link leads to the demo takes it. The
 * admin offers each of these as a record to add.
 */
export function builtInsWithoutRecords(records) {
  const taken = new Set(
    (Array.isArray(records) ? records : []).map((r) => builtInFor(r?.value)).filter(Boolean),
  );
  return BUILT_IN_EXPERIMENTS.filter((e) => !taken.has(e));
}

/**
 * A new record for a built-in experiment, filled in from what its package
 * says about itself (`title` and `pitch` from its meta): its demo as the link,
 * its name as the slug, the demo's share image as its picture. A prototype,
 * since there is a demo to try, and open for reactions. Null for a name that
 * isn't a built-in.
 */
export function builtInRecordDraft(name, { title = '', pitch = '' } = {}) {
  const demo = BUILT_IN_EXPERIMENTS.find((e) => e.name === name);
  if (!demo) return null;
  return {
    title: String(title || demo.name),
    slug: demo.name,
    ...(pitch ? { pitch: String(pitch) } : {}),
    kind: 'prototype',
    url: `https://${SITE_HOST}${demoPath(demo.name)}`,
    imageFrom: 'demo',
    status: 'open',
  };
}

/**
 * The built-in experiment at a path on this site: its demo's address, or the
 * address the demo had before it moved. Null for any other path.
 */
export function builtInAtPath(pathname) {
  const path = withoutTrailingSlash(pathname);
  return (
    BUILT_IN_EXPERIMENTS.find(
      (e) => path === demoPath(e.name) || path === `${EXPERIMENTING_PATH}/${e.name}`,
    ) || null
  );
}

/**
 * The built-in experiment a record's link leads to, or null. Read off the
 * path alone, whatever host the link was written with (a preview deployment,
 * a dev server), since that host is this site's too.
 */
export function builtInFor(value) {
  const link = experimentLink(value);
  return link ? builtInAtPath(new URL(link.href).pathname) : null;
}

/** The at-uri reactions point at: the experiment record on my repo. */
export function experimentUri(rkey) {
  return `at://${ME_DID}/${EXPERIMENT_NSID}/${rkey}`;
}

/** Constellation source tuple: which records and field point at an experiment. */
export const REACTION_SOURCE = `${EXPERIMENT_REACTION_NSID}:subject`;

/* ── the vocabulary ───────────────────────────────────────────────────────── */

/**
 * The two verdicts, an upvote and a downvote, in the order they are offered.
 * `key` is what the record stores; `label` is the button, `tally` the same
 * thing counted ("4 more of this"), and `said` how one person's reaction reads
 * beside their note.
 *
 * The lexicon leaves `reaction` an open string, so a record carrying anything
 * else is still a reaction; it just isn't one of these (see tallyReactions).
 */
export const REACTIONS = Object.freeze([
  Object.freeze({
    key: 'up',
    label: 'More of this',
    tally: 'more of this',
    said: 'wants more of this',
    hint: 'Build it. I’d want this.',
  }),
  Object.freeze({
    key: 'down',
    label: 'Not for me',
    tally: 'not for me',
    said: 'says it’s not for them',
    hint: 'Doesn’t land for me.',
  }),
]);

/**
 * The words reactions were stored in before 2026-11-29, read as the vote each
 * one was. The third, `curious`, has no vote to be: it reads as a word this
 * page doesn't offer, as any other would.
 */
const LEGACY_REACTIONS = Object.freeze({ more: 'up', pass: 'down' });

const REACTION_BY_KEY = Object.fromEntries(REACTIONS.map((r) => [r.key, r]));

/**
 * The vocabulary entry for a stored reaction, old words included, or null for
 * one it doesn't know.
 */
export function reactionFor(key) {
  const word = String(key || '');
  return REACTION_BY_KEY[LEGACY_REACTIONS[word] || word] || null;
}

/** Grapheme limits mirrored from lexicons/is.dame.experiment.reaction.json. */
export const REACTION_TEXT_MAX_GRAPHEMES = 300;

/**
 * Where an experiment stands. `open` is the default and the only one that
 * invites reactions; the other two say how it came out.
 */
export const STATUSES = Object.freeze({
  open: Object.freeze({ key: 'open', label: 'Taking reactions' }),
  pursuing: Object.freeze({ key: 'pursuing', label: 'Being built' }),
  shelved: Object.freeze({ key: 'shelved', label: 'Shelved' }),
});

/** An experiment's status: a known one, or `open` for anything else. */
export function experimentStatus(value) {
  return STATUSES[String(value?.status || '')] || STATUSES.open;
}

/** Whether the page should ask for reactions to this experiment. */
export function takesReactions(value) {
  return experimentStatus(value).key === 'open';
}

/** How far along it is, in the record's own word; '' when it doesn't say. */
export function experimentKind(value) {
  return String(value?.kind || '').trim().toLowerCase();
}

/* ── reading an experiment ────────────────────────────────────────────────── */

/** Hidden from the public page until its author says otherwise. */
export function isDraftExperiment(value) {
  return value?.draft === true;
}

/** When it was posted: the record's own date, or its record key's. */
export function experimentDate(record) {
  const own = record?.value?.createdAt;
  if (own && !Number.isNaN(Date.parse(own))) return own;
  return tidToTimestamp(rkeyFromAtUri(record?.uri)) || null;
}


/** The host this page is being read at, when there is a page. */
function hostHere() {
  return typeof window === 'undefined' ? '' : window.location.host;
}

/**
 * The link to try it at, when it is one a page should offer: http(s) only, so
 * a record can't put a `javascript:` address behind "Try it".
 *
 * `local` says the link is to this site: the site's own host, or the host the
 * page is being read at (`here`; a preview deployment, a dev server). Such a
 * link is a page here, at `path`. It opens in place, and it isn't said to be
 * "at" anywhere: that would name the site the reader is already on.
 */
export function experimentLink(value, { here = hostHere() } = {}) {
  const raw = String(value?.url || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.host.replace(/^www\./, '');
    const local = host === SITE_HOST || (Boolean(here) && url.host === here);
    // A built-in demo named by the address it had before it moved under
    // /demo is read as the demo, not as the experiment's own page.
    const demo = local ? builtInAtPath(url.pathname) : null;
    const pathname = demo ? demoPath(demo.name) : url.pathname;
    return {
      href: url.href,
      host,
      local,
      path: local ? `${pathname}${url.search}${url.hash}` : null,
    };
  } catch {
    return null;
  }
}

/**
 * Where an experiment's picture comes from, as the record's `imageFrom` says:
 * `upload` (its own `image`), `demo` (the share image of the page its link
 * leads to) or `none`. Left unset, it is the uploaded picture when there is
 * one and the demo's otherwise.
 */
export const PICTURE_SOURCES = Object.freeze(['demo', 'upload', 'none']);

export function pictureSource(value) {
  const set = String(value?.imageFrom || '');
  if (PICTURE_SOURCES.includes(set)) return set;
  return value?.image?._url ? 'upload' : 'demo';
}

/**
 * The picture to show for an experiment, or null for none: `{ url, alt }`.
 *
 * A built-in demo's share image is a file of this site, so its address is
 * known here. Any other page's is its og:image, which has to be read off the
 * page first: then `url` is null and `lookup` is the page to read it from
 * (useExperimentPicture does that). `imageAlt` describes whichever is shown.
 */
export function experimentPicture(value, opts) {
  const alt = String(value?.imageAlt || '').trim();
  const source = pictureSource(value);
  if (source === 'none') return null;
  if (source === 'upload') {
    const url = value?.image?._url;
    return url ? { url, alt } : null;
  }
  const link = experimentLink(value, opts);
  if (!link) return null;
  const demo = builtInAtPath(new URL(link.href).pathname);
  if (demo) return { url: demoImagePath(demo.name), alt };
  return link.local ? null : { url: null, alt, lookup: link.href };
}

/**
 * Whether there is a longer write-up beyond the pitch. The block editor seeds
 * a body with one empty text block, and that shell survives a save, so "the
 * field is present" isn't the question; "does a block say anything" is. (The
 * same test as lexicons.js's hasLeafletContent, kept here so this module stays
 * light enough for the edge to import.)
 */
export function hasWriteUp(value) {
  for (const page of value?.content?.pages || []) {
    for (const wrap of page?.blocks || []) {
      const block = wrap?.block;
      if (!block) continue;
      if (block.$type !== 'pub.leaflet.blocks.text') return true;
      if (String(block.plaintext || '').trim()) return true;
    }
  }
  return false;
}

/**
 * The experiments a page lists, newest first. Records without a title are
 * dropped (nothing to show), and drafts unless `includeDrafts` (the owner's
 * view). Never mutates `records`.
 */
export function listExperiments(records, { includeDrafts = false } = {}) {
  return (Array.isArray(records) ? records : [])
    .filter((r) => r?.uri && String(r?.value?.title || '').trim())
    .filter((r) => includeDrafts || !isDraftExperiment(r.value))
    .slice()
    .sort((a, b) => compareIsoDesc(experimentDate(a), experimentDate(b)));
}

/**
 * The published experiment whose "Try it" leads to `path` on this site, or
 * null. It is how a built-in experiment's page finds its own record, and so
 * the reactions to it: by the address the record gives, whatever host it was
 * written with. The newest wins if two point at one page.
 */
export function experimentForPage(records, path) {
  const want = builtInAtPath(path);
  if (!want) return null;
  return listExperiments(records).find((r) => builtInFor(r.value) === want) || null;
}

/**
 * The experiment a `/experimenting/{key}` address names among `records`, or
 * null. The key is its slug (experimentSlug) or, for a link from before it
 * had one, its record key. The newest wins if two share a slug.
 */
export function findExperiment(records, key, opts) {
  if (!key) return null;
  const list = listExperiments(records, opts);
  return (
    list.find((r) => experimentSlug(r) === key) ||
    list.find((r) => rkeyFromAtUri(r.uri) === key) ||
    null
  );
}

/**
 * Each public experiment's number, by at-uri: the oldest is 1, the newest the
 * count. Drafts have none and don't use one up, so the numbers a visitor sees
 * never skip. They describe the list as it stands, the way the guestbook's
 * line numbers do: delete an experiment and the later ones each move down one.
 */
export function experimentNumbers(records) {
  const numbers = new Map();
  const listed = listExperiments(records);
  listed.forEach((r, i) => numbers.set(r.uri, listed.length - i));
  return numbers;
}

/**
 * The facts line under an experiment's title, as parts to be joined:
 * "Experiment 7", "prototype". The status is left to the caller, which sets
 * it as a tag.
 */
export function experimentFacts(record, number = null) {
  const parts = [];
  if (number) parts.push(`Experiment ${number}`);
  const kind = experimentKind(record?.value);
  if (kind) parts.push(kind);
  return parts;
}

/* ── what the reactions add up to ─────────────────────────────────────────── */

/** When a reaction was left: its own date, or its record key's. */
export function reactionDate(reaction) {
  const own = reaction?.value?.createdAt;
  if (own && !Number.isNaN(Date.parse(own))) return own;
  return tidToTimestamp(reaction?.rkey) || null;
}

/**
 * One reaction per person: the newest each account left, newest first.
 *
 * Nothing stops an account from writing several records at one experiment (the
 * page replaces the old one when a reaction is changed, but a record can be
 * written straight to a PDS). Counting them all would let one person be a
 * crowd, so only the latest stands, here, where every reader goes through.
 */
export function latestPerPerson(reactions) {
  const sorted = (Array.isArray(reactions) ? reactions : [])
    .filter((r) => r?.did && r?.value)
    .slice()
    .sort((a, b) => compareIsoDesc(reactionDate(a), reactionDate(b)));
  const seen = new Set();
  const out = [];
  for (const r of sorted) {
    if (seen.has(r.did)) continue;
    seen.add(r.did);
    out.push(r);
  }
  return out;
}

/**
 * The reactions that count: one per person, minus the ones the host has
 * hidden (`hiddenUris`, the experiment record's `hidden` list). A person whose
 * newest reaction is hidden doesn't fall back to an older one.
 */
export function standingReactions(reactions, hiddenUris = null) {
  const hidden = hiddenUris instanceof Set ? hiddenUris : new Set(hiddenUris || []);
  return latestPerPerson(reactions).filter((r) => !hidden.has(r.uri));
}

/**
 * Counts by verdict: `{ total, up, down, other }`. `total` is
 * everyone who reacted; `other` is reactions in a word this page doesn't
 * offer, counted but not named.
 */
export function tallyReactions(standing) {
  const tally = { total: 0, other: 0 };
  for (const r of REACTIONS) tally[r.key] = 0;
  for (const reaction of standing || []) {
    tally.total += 1;
    const known = reactionFor(reaction?.value?.reaction);
    if (known) tally[known.key] += 1;
    else tally.other += 1;
  }
  return tally;
}

/**
 * A tally in words: "4 more of this · 2 not for me". Verdicts nobody chose are
 * left out, and with no reactions at all it is ''.
 */
export function tallyLine(tally) {
  if (!tally?.total) return '';
  const parts = REACTIONS.filter((r) => tally[r.key] > 0).map((r) => `${tally[r.key]} ${r.tally}`);
  if (tally.other > 0) parts.push(`${tally.other} other`);
  return parts.join(' · ');
}

/** "1 reaction", "12 reactions", or '' for none. */
export function reactionCountLabel(total) {
  if (!total) return '';
  return `${total.toLocaleString('en-US')} ${total === 1 ? 'reaction' : 'reactions'}`;
}

/** The standing reactions that came with a note, newest first. */
export function reactionNotes(standing) {
  return (standing || []).filter((r) => String(r?.value?.text || '').trim());
}

/* ── the reactor's session ────────────────────────────────────────────────── */

/**
 * Does an OAuth grant's scope let its holder write a reaction? The owner's
 * broad scope does; so does the granular one for the reaction collection, in
 * any of the spellings an authorization server may echo it back in.
 *
 * A visitor who signed the guestbook before /experimenting existed holds a
 * session that can write guestbook entries and nothing else. Asking first
 * means they are sent to approve the one new permission, instead of having a
 * write refused and reading it as the site being broken.
 */
export function scopeAllowsReaction(scope) {
  return scopeAllowsCollection(scope, EXPERIMENT_REACTION_NSID);
}

/**
 * The same question for any collection: does this grant let its holder write
 * records of `nsid` to their own repo?
 */
export function scopeAllowsCollection(scope, nsid) {
  const tokens = String(scope || '').split(/\s+/).filter(Boolean);
  return tokens.some((t) => {
    if (t === 'transition:generic') return true;
    if (!t.startsWith('repo:') && !t.startsWith('repo?')) return false;
    const [head, query = ''] = t.split('?');
    const named = head.slice('repo:'.length);
    const collections = [
      ...(named ? [named] : []),
      ...new URLSearchParams(query).getAll('collection'),
    ];
    return collections.some((c) => c === '*' || c === nsid);
  });
}

/* ── a reaction that has to wait for a sign-in ────────────────────────────── */

/** Where a reaction waits while its author is away approving it on their PDS. */
export const PENDING_REACTION_KEY = 'dame.experiment.pending';

// How long a waiting reaction is good for. The hop to a PDS and back takes a
// minute; one found hours later belongs to a sign-in that was abandoned, and
// must not fire on whatever that tab does next.
const PENDING_MAX_AGE_MS = 15 * 60_000;

function storage() {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Keep `{ subject, reaction, text }` for the return from the PDS. */
export function savePendingReaction({ subject, reaction, text = '' } = {}, now = Date.now()) {
  if (!subject || !reaction) return;
  try {
    storage()?.setItem(
      PENDING_REACTION_KEY,
      JSON.stringify({ subject, reaction, text: String(text || ''), at: now }),
    );
  } catch {
    // Storage blocked (a private window): the reaction just won't survive the hop.
  }
}

/** The waiting reaction, or null when there is none or it has gone stale. */
export function readPendingReaction(now = Date.now()) {
  try {
    const raw = storage()?.getItem(PENDING_REACTION_KEY);
    if (!raw) return null;
    return parsePendingReaction(raw, now);
  } catch {
    return null;
  }
}

/** What a stored string says is waiting, or null. Split out so it can be tested. */
export function parsePendingReaction(raw, now = Date.now()) {
  let pending;
  try {
    pending = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!pending || typeof pending !== 'object') return null;
  const subject = String(pending.subject || '');
  const reaction = String(pending.reaction || '');
  if (!subject.startsWith(`at://${ME_DID}/${EXPERIMENT_NSID}/`) || !reaction) return null;
  const at = Number(pending.at);
  if (!Number.isFinite(at) || now - at > PENDING_MAX_AGE_MS || at - now > 60_000) return null;
  return { subject, reaction, text: String(pending.text || '') };
}

export function clearPendingReaction() {
  try {
    storage()?.removeItem(PENDING_REACTION_KEY);
  } catch {
    // Nothing was stored, then.
  }
}
