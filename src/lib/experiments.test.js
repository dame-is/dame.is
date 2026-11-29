import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  ATMOSPHERIC_WORKBENCH_PATH,
  CULTURING_PATH,
  REALITY_MAP_PATH,
  SUNFARMING_PATH,
  EXPERIMENT_PAGE_PATHS,
  IMMERSIVE_EXPERIMENT_PATHS,
  REACTIONS,
  experimentDate,
  experimentFacts,
  experimentForPage,
  BUILT_IN_EXPERIMENTS,
  builtInRecordDraft,
  builtInsWithoutRecords,
  cleanSlug,
  demoImagePath,
  experimentLink,
  experimentNumbers,
  experimentPath,
  experimentPicture,
  experimentSlug,
  experimentStatus,
  experimentUri,
  findExperiment,
  hasWriteUp,
  isExperimentPagePath,
  isImmersiveExperimentPath,
  latestPerPerson,
  listExperiments,
  parsePendingReaction,
  reactionCountLabel,
  reactionFor,
  reactionNotes,
  scopeAllowsReaction,
  standingReactions,
  takesReactions,
  tallyLine,
  tallyReactions,
} from './experiments.js';
import { ME_DID, EXPERIMENT_NSID } from '../config.js';
import { matchRoute } from '../../og/routes.js';
import { isRecordRoute } from '../../og/records.js';
import { PAGES } from '../../og/pages.js';
import { isDeclaredRoute } from './breadcrumbs.js';

const uri = (rkey) => `at://${ME_DID}/${EXPERIMENT_NSID}/${rkey}`;
const experiment = (rkey, value) => ({ uri: uri(rkey), cid: `cid-${rkey}`, value });

/** A reaction as the pages hold one. */
function reaction(did, verdict, createdAt, extra = {}) {
  const rkey = extra.rkey || `r${did.slice(-1)}${createdAt.slice(8, 10)}`;
  return {
    uri: `at://${did}/is.dame.experiment.reaction/${rkey}`,
    cid: null,
    did,
    rkey,
    value: { subject: uri('a'), reaction: verdict, createdAt, ...(extra.text ? { text: extra.text } : {}) },
    profile: null,
    flagged: false,
  };
}

describe('addresses', () => {
  it('puts an experiment at /experimenting/{slug} and on my repo', () => {
    expect(experimentPath('3abc')).toBe('/experimenting/3abc');
    expect(experimentPath('')).toBe('/experimenting');
    expect(experimentPath(experiment('3abc', { title: 'T', slug: 'nesting' }))).toBe(
      '/experimenting/nesting',
    );
    expect(experimentUri('3abc')).toBe(`at://${ME_DID}/is.dame.experiment/3abc`);
  });

  it('answers to its slug, else its built-in demo’s name, else its record key', () => {
    expect(experimentSlug(experiment('3abc', { title: 'T', slug: 'my-thing' }))).toBe('my-thing');
    expect(
      experimentSlug(
        experiment('3abc', { title: 'T', url: 'https://dame.is/experimenting/culturing/demo' }),
      ),
    ).toBe('culturing');
    // A link written before the demos moved under /demo names the same demo.
    expect(
      experimentSlug(
        experiment('3abc', { title: 'T', url: 'https://dame.is/experimenting/reality-map' }),
      ),
    ).toBe('reality-map');
    expect(experimentSlug(experiment('3abc', { title: 'T', url: 'https://example.com/' }))).toBe(
      '3abc',
    );
    // A slug that folds to nothing is no slug.
    expect(experimentSlug(experiment('3abc', { title: 'T', slug: ' -- ' }))).toBe('3abc');
  });

  it('folds whatever is typed into an address', () => {
    expect(cleanSlug('Nesting, take 2')).toBe('nesting-take-2');
    expect(cleanSlug('  Atmospheric   Workbench ')).toBe('atmospheric-workbench');
    expect(cleanSlug('Café’s sky')).toBe('cafes-sky');
    expect(cleanSlug('already-fine')).toBe('already-fine');
    expect(cleanSlug('')).toBe('');
    expect(cleanSlug(null)).toBe('');
    expect(cleanSlug('x'.repeat(100))).toHaveLength(80);
  });
});

describe('listExperiments', () => {
  const records = [
    experiment('old', { title: 'Old', createdAt: '2026-01-01T00:00:00Z' }),
    experiment('new', { title: 'New', createdAt: '2026-03-01T00:00:00Z' }),
    experiment('draft', { title: 'Draft', draft: true, createdAt: '2026-04-01T00:00:00Z' }),
    experiment('blank', { title: '   ', createdAt: '2026-05-01T00:00:00Z' }),
    { cid: 'no-uri', value: { title: 'No uri' } },
  ];

  it('lists public experiments newest first, without drafts or untitled ones', () => {
    expect(listExperiments(records).map((r) => r.value.title)).toEqual(['New', 'Old']);
  });

  it('shows the owner their drafts', () => {
    expect(listExperiments(records, { includeDrafts: true }).map((r) => r.value.title)).toEqual([
      'Draft',
      'New',
      'Old',
    ]);
  });

  it('takes anything that isn’t a list as an empty one', () => {
    expect(listExperiments(null)).toEqual([]);
    expect(listExperiments({ experiments: [] })).toEqual([]);
  });

  it('does not reorder the list it was handed', () => {
    const before = records.map((r) => r.uri);
    listExperiments(records);
    expect(records.map((r) => r.uri)).toEqual(before);
  });

  it('finds one by slug or by record key, and a draft only when asked', () => {
    expect(findExperiment(records, 'new')?.value.title).toBe('New');
    const slugged = [...records, experiment('3zzz', { title: 'Slugged', slug: 'a-slug' })];
    expect(findExperiment(slugged, 'a-slug')?.value.title).toBe('Slugged');
    expect(findExperiment(slugged, '3zzz')?.value.title).toBe('Slugged');
    expect(findExperiment(records, 'draft')).toBeNull();
    expect(findExperiment(records, 'draft', { includeDrafts: true })?.value.title).toBe('Draft');
    expect(findExperiment(records, 'nope')).toBeNull();
    expect(findExperiment(records, '')).toBeNull();
  });

  it('numbers the public ones from the oldest, so a draft never leaves a gap', () => {
    const numbers = experimentNumbers(records);
    expect(numbers.get(uri('old'))).toBe(1);
    expect(numbers.get(uri('new'))).toBe(2);
    expect(numbers.has(uri('draft'))).toBe(false);
  });
});

describe('reading an experiment', () => {
  it('dates it by its own date, and by its record key when it has none', () => {
    expect(experimentDate(experiment('a', { createdAt: '2026-03-01T00:00:00Z' }))).toBe(
      '2026-03-01T00:00:00Z',
    );
    // 3lgq2b6x2c22a is a real TID; a human-chosen key carries no time.
    expect(experimentDate(experiment('3lgq2b6x2c22a', {}))).toMatch(/^20\d\d-/);
    expect(experimentDate(experiment('hand-made', { createdAt: 'not a date' }))).toBeNull();
  });

  it('is open unless it says how it came out', () => {
    expect(experimentStatus({}).key).toBe('open');
    expect(experimentStatus({ status: 'pursuing' }).label).toBe('Being built');
    expect(experimentStatus({ status: 'whatever' }).key).toBe('open');
    expect(takesReactions({ status: 'open' })).toBe(true);
    expect(takesReactions({ status: 'shelved' })).toBe(false);
  });

  it('offers a link only when it is a web address', () => {
    expect(experimentLink({ url: 'https://www.example.com/try?x=1' })).toEqual({
      href: 'https://www.example.com/try?x=1',
      host: 'example.com',
      local: false,
      path: null,
    });
    expect(experimentLink({ url: 'javascript:alert(1)' })).toBeNull();
    expect(experimentLink({ url: 'not a url' })).toBeNull();
    expect(experimentLink({})).toBeNull();
  });

  it('knows a link to this site from one that leaves it', () => {
    // The site's own host, with or without www: a page here, at its path.
    for (const url of [
      'https://dame.is/experimenting/culturing/demo?plate=abc#top',
      'https://www.dame.is/experimenting/culturing/demo?plate=abc#top',
      // The demo's address from before demos moved under /demo is the demo.
      'https://dame.is/experimenting/culturing?plate=abc#top',
    ]) {
      const link = experimentLink({ url });
      expect(link.local).toBe(true);
      expect(link.path).toBe('/experimenting/culturing/demo?plate=abc#top');
      expect(link.host).toBe('dame.is');
    }
    expect(experimentLink({ url: 'https://dame.is/blogging/x' }).path).toBe('/blogging/x');
    // Wherever the page is being read (a preview deployment, a dev server)
    // is here too.
    const preview = experimentLink(
      { url: 'https://dame-is-git-x.vercel.app/experimenting/culturing' },
      { here: 'dame-is-git-x.vercel.app' },
    );
    expect(preview.local).toBe(true);
    expect(preview.path).toBe('/experimenting/culturing/demo');
    // Anywhere else leaves, and has no path on this site.
    for (const url of ['https://example.com/', 'https://notdame.is/x', 'https://dame.is.example.com/x']) {
      const link = experimentLink({ url }, { here: 'dame.is' });
      expect(link.local).toBe(false);
      expect(link.path).toBeNull();
    }
  });

  it('shows an uploaded picture only once its blob has an address', () => {
    const upload = (value) => experimentPicture({ imageFrom: 'upload', ...value });
    expect(upload({ image: { ref: { $link: 'bafk' } } })).toBeNull();
    expect(upload({ image: { _url: 'https://pds/blob' }, imageAlt: ' A sketch ' })).toEqual({
      url: 'https://pds/blob',
      alt: 'A sketch',
    });
  });

  it('takes the picture from where the record says, or the upload, or the demo', () => {
    const image = { _url: 'https://pds/blob' };
    const builtIn = 'https://dame.is/experimenting/reality-map/demo';
    const elsewhere = 'https://example.com/try';
    // A built-in demo's share image is a file of this site.
    expect(experimentPicture({ url: builtIn })).toEqual({
      url: demoImagePath('reality-map'),
      alt: '',
    });
    expect(experimentPicture({ imageFrom: 'demo', url: builtIn, image })?.url).toBe(
      '/data/experiments/reality-map.jpg',
    );
    // Anyone else's has to be read off their page.
    expect(experimentPicture({ url: elsewhere })).toEqual({ url: null, alt: '', lookup: elsewhere });
    // Unset: the upload when there is one.
    expect(experimentPicture({ url: builtIn, image })?.url).toBe('https://pds/blob');
    // Or nothing, when it says so, or when there is nothing to take one from.
    expect(experimentPicture({ imageFrom: 'none', url: builtIn, image })).toBeNull();
    expect(experimentPicture({ imageFrom: 'upload', url: builtIn })).toBeNull();
    expect(experimentPicture({})).toBeNull();
    expect(experimentPicture({ url: 'https://dame.is/blogging/x' })).toBeNull();
  });

  it('tells a write-up from the empty shell the block editor leaves', () => {
    const body = (blocks) => ({
      content: { pages: [{ blocks: blocks.map((block) => ({ block })) }] },
    });
    const text = (plaintext) => ({ $type: 'pub.leaflet.blocks.text', plaintext });
    expect(hasWriteUp({})).toBe(false);
    expect(hasWriteUp(body([text('')]))).toBe(false);
    expect(hasWriteUp(body([text('  ')]))).toBe(false);
    expect(hasWriteUp(body([text('Something.')]))).toBe(true);
    expect(hasWriteUp(body([{ $type: 'pub.leaflet.blocks.image' }]))).toBe(true);
  });

  it('sets out its facts: its number, then its kind', () => {
    expect(experimentFacts(experiment('a', { kind: ' Prototype ' }), 7)).toEqual([
      'Experiment 7',
      'prototype',
    ]);
    expect(experimentFacts(experiment('a', {}))).toEqual([]);
  });
});

describe('what the reactions add up to', () => {
  const A = 'did:plc:a';
  const B = 'did:plc:b';
  const C = 'did:plc:c';

  it('knows its two verdicts and nothing else', () => {
    expect(REACTIONS.map((r) => r.key)).toEqual(['up', 'down']);
    expect(reactionFor('up')?.label).toBe('More of this');
    expect(reactionFor('down')?.label).toBe('Not for me');
    expect(reactionFor('love')).toBeNull();
    expect(reactionFor(undefined)).toBeNull();
  });

  it('reads the old words as the votes they were', () => {
    expect(reactionFor('more')?.key).toBe('up');
    expect(reactionFor('pass')?.key).toBe('down');
    // Curious was neither, so it stays a word of its own.
    expect(reactionFor('curious')).toBeNull();
  });

  it('counts one reaction per person: their newest', () => {
    const list = [
      reaction(A, 'pass', '2026-03-01T00:00:00Z'),
      reaction(A, 'more', '2026-03-05T00:00:00Z'),
      reaction(B, 'curious', '2026-03-03T00:00:00Z'),
    ];
    const latest = latestPerPerson(list);
    expect(latest.map((r) => [r.did, r.value.reaction])).toEqual([
      [A, 'more'],
      [B, 'curious'],
    ]);
  });

  it('leaves out what the host has hidden, without falling back to an older one', () => {
    const older = reaction(A, 'more', '2026-03-01T00:00:00Z');
    const newer = reaction(A, 'pass', '2026-03-05T00:00:00Z');
    const other = reaction(B, 'curious', '2026-03-03T00:00:00Z');
    const standing = standingReactions([older, newer, other], [newer.uri]);
    expect(standing.map((r) => r.did)).toEqual([B]);
    // A set works as well as a list, and nothing hidden means everyone stands.
    expect(standingReactions([older, other], new Set())).toHaveLength(2);
  });

  it('tallies by verdict and counts a word it doesn’t know as other', () => {
    const tally = tallyReactions([
      reaction(A, 'up', '2026-03-01T00:00:00Z'),
      reaction(B, 'up', '2026-03-02T00:00:00Z'),
      reaction(C, 'obsessed', '2026-03-03T00:00:00Z'),
    ]);
    expect(tally).toEqual({ total: 3, up: 2, down: 0, other: 1 });
    expect(tallyLine(tally)).toBe('2 more of this · 1 other');
  });

  it('counts old reactions with the new ones', () => {
    const D = 'did:plc:d';
    const tally = tallyReactions([
      reaction(A, 'more', '2026-03-01T00:00:00Z'),
      reaction(B, 'up', '2026-03-02T00:00:00Z'),
      reaction(C, 'pass', '2026-03-03T00:00:00Z'),
      reaction(D, 'curious', '2026-03-04T00:00:00Z'),
    ]);
    expect(tally).toEqual({ total: 4, up: 2, down: 1, other: 1 });
    expect(tallyLine(tally)).toBe('2 more of this · 1 not for me · 1 other');
  });

  it('says nothing for no reactions', () => {
    expect(tallyReactions([])).toEqual({ total: 0, up: 0, down: 0, other: 0 });
    expect(tallyLine(tallyReactions([]))).toBe('');
    expect(reactionCountLabel(0)).toBe('');
    expect(reactionCountLabel(1)).toBe('1 reaction');
    expect(reactionCountLabel(1200)).toBe('1,200 reactions');
  });

  it('picks out the reactions that came with a note', () => {
    const noted = reaction(A, 'more', '2026-03-01T00:00:00Z', { text: 'Yes.' });
    const bare = reaction(B, 'more', '2026-03-02T00:00:00Z');
    expect(reactionNotes([noted, bare])).toEqual([noted]);
  });
});

describe('scopeAllowsReaction', () => {
  it('accepts the owner’s grant and the reaction collection’s', () => {
    expect(scopeAllowsReaction('atproto transition:generic')).toBe(true);
    expect(
      scopeAllowsReaction('atproto repo:is.dame.guestbook.entry repo:is.dame.experiment.reaction'),
    ).toBe(true);
    expect(scopeAllowsReaction('atproto repo:is.dame.experiment.reaction?action=create')).toBe(true);
    expect(scopeAllowsReaction('atproto repo?collection=is.dame.experiment.reaction')).toBe(true);
    expect(scopeAllowsReaction('atproto repo:*')).toBe(true);
  });

  it('refuses a guestbook-only grant, which is what an older session holds', () => {
    expect(scopeAllowsReaction('atproto repo:is.dame.guestbook.entry')).toBe(false);
    expect(scopeAllowsReaction('atproto')).toBe(false);
    expect(scopeAllowsReaction('')).toBe(false);
    // A collection that only starts the same is another collection.
    expect(scopeAllowsReaction('atproto repo:is.dame.experiment.reaction.extra')).toBe(false);
  });
});

describe('a reaction waiting on a sign-in', () => {
  const now = Date.parse('2026-11-09T12:00:00Z');
  const stored = (over = {}) =>
    JSON.stringify({ subject: uri('a'), reaction: 'more', text: 'hi', at: now, ...over });

  it('comes back as it was left', () => {
    expect(parsePendingReaction(stored(), now + 60_000)).toEqual({
      subject: uri('a'),
      reaction: 'more',
      text: 'hi',
    });
  });

  it('is dropped once the sign-in it belonged to is long over', () => {
    expect(parsePendingReaction(stored(), now + 16 * 60_000)).toBeNull();
    // Nor one stamped in the future, which no real hop produces.
    expect(parsePendingReaction(stored({ at: now + 10 * 60_000 }), now)).toBeNull();
  });

  it('only ever names an experiment on this site', () => {
    expect(
      parsePendingReaction(stored({ subject: 'at://did:plc:else/is.dame.experiment/a' }), now),
    ).toBeNull();
    expect(
      parsePendingReaction(stored({ subject: `at://${ME_DID}/app.bsky.feed.post/a` }), now),
    ).toBeNull();
    expect(parsePendingReaction(stored({ reaction: '' }), now)).toBeNull();
    expect(parsePendingReaction('not json', now)).toBeNull();
    expect(parsePendingReaction('null', now)).toBeNull();
  });
});

describe('an experiment that is a page of this site', () => {
  it('runs its demo under its own page, at /demo', () => {
    expect(CULTURING_PATH).toBe('/experimenting/culturing/demo');
    expect(isExperimentPagePath('/experimenting/culturing/demo')).toBe(true);
    expect(isExperimentPagePath('/experimenting/culturing/demo/')).toBe(true);
    // Where the demo used to be is the experiment's own page now.
    expect(isExperimentPagePath('/experimenting/culturing')).toBe(false);
    expect(isExperimentPagePath('/experimenting')).toBe(false);
    expect(isExperimentPagePath('/experimenting/3mz4bbmjphc2l')).toBe(false);
    expect(isExperimentPagePath('/culturing')).toBe(false);
    expect(isExperimentPagePath(null)).toBe(false);
    expect(SUNFARMING_PATH).toBe('/experimenting/sunfarming/demo');
    expect(ATMOSPHERIC_WORKBENCH_PATH).toBe('/experimenting/atmospheric-workbench/demo');
    expect(REALITY_MAP_PATH).toBe('/experimenting/reality-map/demo');
    expect(EXPERIMENT_PAGE_PATHS).toEqual([
      CULTURING_PATH,
      SUNFARMING_PATH,
      ATMOSPHERIC_WORKBENCH_PATH,
      REALITY_MAP_PATH,
    ]);
  });

  it('ships a share image, which its package offers by name', () => {
    const require = createRequire(import.meta.url);
    for (const { name } of BUILT_IN_EXPERIMENTS) {
      const file = require.resolve(`@dame-is/${name}/og.jpg`);
      expect(existsSync(file)).toBe(true);
    }
  });

  it('takes the whole window, all but the one that predates that', () => {
    expect(isImmersiveExperimentPath('/experimenting/sunfarming/demo')).toBe(true);
    expect(isImmersiveExperimentPath('/experimenting/sunfarming/demo/')).toBe(true);
    expect(isImmersiveExperimentPath('/experimenting/culturing/demo')).toBe(true);
    expect(isImmersiveExperimentPath('/experimenting/reality-map/demo')).toBe(true);
    // The bench, an experiment's own page and the atmospheric workbench all
    // keep the site round them.
    expect(isImmersiveExperimentPath('/experimenting')).toBe(false);
    expect(isImmersiveExperimentPath('/experimenting/reality-map')).toBe(false);
    expect(isImmersiveExperimentPath('/experimenting/atmospheric-workbench/demo')).toBe(false);
    expect(isImmersiveExperimentPath('/experimenting/3mz4bbmjphc2l')).toBe(false);
    expect(isImmersiveExperimentPath('/experimenting/sunfarming/more')).toBe(false);
    expect(isImmersiveExperimentPath(null)).toBe(false);
    // Only a page of this site can be handed the window.
    for (const path of IMMERSIVE_EXPERIMENT_PATHS) {
      expect(isExperimentPagePath(path)).toBe(true);
    }
  });

  it('is a page to the router, the crumbs and the edge, and never a record', () => {
    for (const path of EXPERIMENT_PAGE_PATHS) {
      // Its own route, which a literal segment wins over `:rkey`.
      expect(matchRoute(path)).toBe(path);
      expect(isDeclaredRoute(path)).toBe(true);
      // Asked for as an experiment's record it would 404.
      expect(isRecordRoute(path)).toBe(false);
      // And it has copy of its own for the head and the card.
      expect(PAGES[path]?.title).toBeTruthy();
      expect(PAGES[path]?.desc).toBeTruthy();
    }
    expect(isRecordRoute('/experimenting/3mz4bbmjphc2l')).toBe(true);
    // The experiment's own page, at the address the demo had before /demo.
    expect(isRecordRoute('/experimenting/culturing')).toBe(true);
    // The address it had before it was an experiment is gone.
    expect(matchRoute('/culturing')).toBeNull();
  });

  it('knows which have no record yet, counting drafts as records', () => {
    const names = (records) => builtInsWithoutRecords(records).map((e) => e.name);
    expect(names([])).toEqual(BUILT_IN_EXPERIMENTS.map((e) => e.name));
    expect(names(null)).toEqual(BUILT_IN_EXPERIMENTS.map((e) => e.name));
    const records = [
      experiment('3aaa', { title: 'C', url: 'https://dame.is/experimenting/culturing/demo' }),
      // The address from before /demo still names the demo.
      experiment('3bbb', { title: 'S', url: 'https://dame.is/experimenting/sunfarming' }),
      // A draft has taken it too: adding another would make two.
      experiment('3ccc', { title: 'R', draft: true, url: 'https://dame.is/experimenting/reality-map/demo' }),
      experiment('3ddd', { title: 'Elsewhere', url: 'https://example.com/' }),
    ];
    expect(names(records)).toEqual(['atmospheric-workbench']);
  });

  it('fills in a record for one from what its package says', () => {
    expect(
      builtInRecordDraft('reality-map', { title: 'Reality map', pitch: 'What is inside what.' }),
    ).toEqual({
      title: 'Reality map',
      slug: 'reality-map',
      pitch: 'What is inside what.',
      kind: 'prototype',
      url: 'https://dame.is/experimenting/reality-map/demo',
      imageFrom: 'demo',
      status: 'open',
    });
    // The record it makes is found again by the demo, and answers at its name.
    const made = experiment('3new', builtInRecordDraft('reality-map', { title: 'Reality map' }));
    expect(experimentForPage([made], REALITY_MAP_PATH)?.uri).toBe(made.uri);
    expect(experimentSlug(made)).toBe('reality-map');
    expect(builtInsWithoutRecords([made]).map((e) => e.name)).not.toContain('reality-map');
    expect(builtInRecordDraft('not-one', { title: 'X' })).toBeNull();
  });

  it('finds the record whose "Try it" leads to it, whatever host it was written with', () => {
    const records = [
      experiment('3aaa', { title: 'Elsewhere', url: 'https://example.com/experimenting/other' }),
      experiment('3bbb', { title: 'Culturing', url: 'https://dame.is/experimenting/culturing/demo' }),
    ];
    expect(experimentForPage(records, CULTURING_PATH)?.uri).toBe(uri('3bbb'));
    // A preview deployment's address, a trailing slash, a query, the address
    // from before /demo: the same page.
    for (const url of [
      'https://dame-is-git-branch.vercel.app/experimenting/culturing/demo',
      'https://dame.is/experimenting/culturing/demo/',
      'https://dame.is/experimenting/culturing/demo?plate=abc',
      'https://dame.is/experimenting/culturing',
    ]) {
      expect(experimentForPage([experiment('3ccc', { title: 'C', url })], CULTURING_PATH)?.uri).toBe(
        uri('3ccc'),
      );
    }
  });

  it('finds nothing until one points at it, and never a draft', () => {
    expect(experimentForPage(null, CULTURING_PATH)).toBeNull();
    expect(experimentForPage([], CULTURING_PATH)).toBeNull();
    expect(
      experimentForPage([experiment('3aaa', { title: 'No link' })], CULTURING_PATH),
    ).toBeNull();
    expect(
      experimentForPage(
        [experiment('3aaa', { title: 'Not a link', url: 'javascript:alert(1)' })],
        CULTURING_PATH,
      ),
    ).toBeNull();
    expect(
      experimentForPage(
        [
          experiment('3aaa', {
            title: 'Draft',
            draft: true,
            url: 'https://dame.is/experimenting/culturing',
          }),
        ],
        CULTURING_PATH,
      ),
    ).toBeNull();
    expect(experimentForPage([experiment('3aaa', { title: 'T', url: 'https://dame.is/' })], '')).toBeNull();
  });
});
