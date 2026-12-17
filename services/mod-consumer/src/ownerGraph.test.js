// dame's new follows and curation-list items protect their subjects at once,
// by the same rule the snapshot uses for which lists protect.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = { protected: [] };

vi.mock('../../../api/_lib/modDb.js', () => ({
  select: vi.fn(async (table, { eq = {}, limit } = {}) => {
    const rows = (db[table] || []).filter((r) =>
      Object.entries(eq).every(([k, v]) => r[k] === v),
    );
    return limit ? rows.slice(0, limit) : rows;
  }),
  upsert: vi.fn(async (table, rows) => {
    for (const row of rows) {
      const list = (db[table] ||= []);
      const at = list.findIndex((r) => r.did === row.did);
      if (at === -1) list.push({ ...row });
      else list[at] = { ...list[at], ...row };
    }
    return rows.length;
  }),
}));

vi.mock('../../../src/lib/atproto.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolvePds: async () => 'https://pds.test',
}));

const { ownerGraphHandler, protectingLists, readProtectingLists } =
  await import('./ownerGraph.js');
const { readCurationMembers } =
  await import('../../../src/lib/moderation/precompute.js');

const OWNER = 'did:plc:owner0000000000000000000';
const FRIEND = 'did:plc:friend000000000000000000';
const CURATE = 'app.bsky.graph.defs#curatelist';
const MODLIST = 'app.bsky.graph.defs#modlist';
const FRIENDS = `at://${OWNER}/app.bsky.graph.list/3friends`;
const MODS = `at://${OWNER}/app.bsky.graph.list/3mods`;
const ENGAGED = `at://${OWNER}/app.bsky.graph.list/3engaged`;
const CHOSEN = `at://${OWNER}/app.bsky.graph.list/3chosen`;

/** dame's lists and managed-list definitions, as listRecords returns them. */
const LISTS = [
  { uri: FRIENDS, value: { purpose: CURATE, name: 'Friends' } },
  { uri: MODS, value: { purpose: MODLIST, name: 'Spam' } },
  { uri: ENGAGED, value: { purpose: CURATE, name: 'Engaged most' } },
  { uri: CHOSEN, value: { purpose: CURATE, name: 'Close circle' } },
];
const DEFINITIONS = [
  { uri: 'at://x/is.dame.graph.list/engaged', value: { listUri: ENGAGED } },
  {
    uri: 'at://x/is.dame.graph.list/chosen',
    value: { listUri: CHOSEN, protects: true },
  },
];

const commit = (
  collection,
  record,
  { did = OWNER, operation = 'create' } = {},
) => ({
  kind: 'commit',
  did,
  time_us: 1,
  commit: { operation, collection, rkey: '3abc', record },
});
const follow = (subject, opts) =>
  commit('app.bsky.graph.follow', { subject }, opts);
const listItem = (list, subject) =>
  commit('app.bsky.graph.listitem', { list, subject });

let handle;
let protectedNow;
let readLists;

beforeEach(() => {
  db.protected = [];
  protectedNow = [];
  readLists = vi.fn(async () => protectingLists(LISTS, DEFINITIONS));
  handle = ownerGraphHandler({
    ownerDid: OWNER,
    readLists,
    onProtect: (did) => protectedNow.push(did),
  });
});

describe("dame's graph, watched", () => {
  it('protects someone dame just followed', async () => {
    await handle(follow(FRIEND));
    expect(db.protected).toEqual([
      { did: FRIEND, reason: 'you follow them', source: 'live' },
    ]);
    expect(protectedNow).toEqual([FRIEND]);
  });

  it('protects someone added to a curation list, named by the list', async () => {
    await handle(listItem(FRIENDS, FRIEND));
    expect(db.protected).toEqual([
      { did: FRIEND, reason: 'list:Friends', source: 'live' },
    ]);
  });

  it('leaves members of a moderation list and of generated lists alone', async () => {
    await handle(listItem(MODS, FRIEND));
    await handle(listItem(ENGAGED, FRIEND));
    expect(db.protected).toEqual([]);
  });

  it('protects members of a generated list whose definition says protects', async () => {
    await handle(listItem(CHOSEN, FRIEND));
    expect(db.protected).toEqual([
      { did: FRIEND, reason: 'list:Close circle', source: 'live' },
    ]);
  });

  it('keeps a row already there as it is', async () => {
    db.protected.push({
      did: FRIEND,
      reason: 'added by hand',
      source: 'manual',
    });
    await handle(follow(FRIEND));
    expect(db.protected).toEqual([
      { did: FRIEND, reason: 'added by hand', source: 'manual' },
    ]);
    expect(protectedNow).toEqual([]);
  });

  it("ignores deletes, other people's repos, and anything that is not a DID", async () => {
    await handle(follow(FRIEND, { operation: 'delete' }));
    await handle(follow(FRIEND, { did: 'did:plc:someoneelse000000000000' }));
    await handle(follow('not-a-did'));
    await handle(follow(OWNER));
    await handle(listItem('at://did:plc:other/app.bsky.graph.list/3x', FRIEND));
    expect(db.protected).toEqual([]);
  });

  it('leaves a list member for the snapshot when the lists cannot be read', async () => {
    readLists.mockRejectedValue(new Error('PDS down'));
    await handle(listItem(FRIENDS, FRIEND));
    expect(db.protected).toEqual([]);
    // A follow needs no list, so it is still protected.
    await handle(follow(FRIEND));
    expect(db.protected).toHaveLength(1);
  });

  it('reads the lists once, and again after one of them changes', async () => {
    await handle(listItem(FRIENDS, FRIEND));
    await handle(listItem(ENGAGED, 'did:plc:other000000000000000000'));
    expect(readLists).toHaveBeenCalledTimes(1);

    // dame turns protection on for the generated list.
    await handle(
      commit(
        'is.dame.graph.list',
        { listUri: ENGAGED, protects: true },
        { operation: 'update' },
      ),
    );
    readLists.mockImplementation(async () =>
      protectingLists(LISTS, [
        { uri: 'x', value: { listUri: ENGAGED, protects: true } },
      ]),
    );
    await handle(listItem(ENGAGED, 'did:plc:later000000000000000000'));
    expect(readLists).toHaveBeenCalledTimes(2);
    expect(db.protected.map((r) => r.did)).toContain(
      'did:plc:later000000000000000000',
    );
  });
});

describe('which lists protect', () => {
  it("is read from dame's repo, every page of it", async () => {
    const pages = {
      'app.bsky.graph.list': [
        { records: [LISTS[0]], cursor: 'p2' },
        { records: LISTS.slice(1) },
      ],
      'is.dame.graph.list': [{ records: DEFINITIONS }],
    };
    const fetchImpl = vi.fn(async (url) => {
      const q = new URL(url).searchParams;
      const page = q.get('cursor') ? 1 : 0;
      return { ok: true, json: async () => pages[q.get('collection')][page] };
    });
    const lists = await readProtectingLists({ did: OWNER, fetchImpl });
    expect([...lists.keys()]).toEqual([FRIENDS, CHOSEN]);
  });

  it('is not guessed from a page that could not be read', async () => {
    const fetchImpl = async (url) =>
      new URL(url).searchParams.get('collection') === 'is.dame.graph.list'
        ? { ok: false, status: 502, json: async () => ({}) }
        : { ok: true, json: async () => ({ records: LISTS }) };
    await expect(
      readProtectingLists({ did: OWNER, fetchImpl }),
    ).rejects.toThrow(/502/);
  });

  it('is the rule the snapshot builds the protected set by', async () => {
    // The precompute reads members as well, so give each list one.
    const members = LISTS.map((l, i) => ({
      uri: `at://${OWNER}/app.bsky.graph.listitem/${i}`,
      value: { list: l.uri, subject: `did:plc:member${i}` },
    }));
    const records = {
      'app.bsky.graph.list': LISTS,
      'is.dame.graph.list': DEFINITIONS,
      'app.bsky.graph.listitem': members,
    };
    const fetchImpl = async (url) => ({
      ok: true,
      json: async () => ({
        records: records[new URL(url).searchParams.get('collection')] || [],
      }),
    });
    const fromSnapshot = await readCurationMembers({
      pds: 'https://pds.test',
      did: OWNER,
      fetchImpl,
    });
    const here = protectingLists(LISTS, DEFINITIONS);
    const expected = new Map(
      members
        .filter((m) => here.has(m.value.list))
        .map((m) => [m.value.subject, `list:${here.get(m.value.list)}`]),
    );
    expect(fromSnapshot).toEqual(expected);
  });
});
