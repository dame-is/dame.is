// The only write the moderator account makes to the graph on dame's say-so.
//
// Reached from `parseCommand`, never from the tool loop — see
// src/lib/moderation/command.js for why that distinction is the whole design.
// Nothing here is callable by the model.
//
// THE PROTECTED VETO IS ENFORCED HERE, not only in the scorer. `mod.protected`
// is the hard set: accounts dame follows, mutuals, curation-list members. The
// documented rule is that no automated path may ever act on them, and a typed
// command travelling down an automated path is still an automated path. The
// audit found three of them already sitting on the block list, which is the
// argument for checking at the write rather than trusting that nothing upstream
// will ever get it wrong. dame can still do it by hand in a client; what is
// refused is this system doing it quietly.
//
// The table is as old as the last snapshot, so a follow made since then is
// read live from the AppView at the write. dame's own account and the bot's
// are never added either.

import { APPVIEW, ME_DID } from '../../src/config.js';
import { fetchWithTimeout } from '../../src/lib/atproto.js';
import {
  mapLimit,
  chunks,
  APPVIEW_CONCURRENCY,
} from '../../src/lib/moderation/limit.js';
import { resolveActor } from '../../src/lib/moderation/target.js';
import { rpc, select, upsert } from './modDb.js';
import { rkeysForWrite, noteListed, noteUnlisted } from './graphFacts.js';
import { closeAdds } from './closeAdds.js';

/**
 * Which list a command acts on.
 *
 * THE FALLBACK IS THE MIGRATED LIST, not the one this started as. It pointed at
 * dame's own repo long after that list was deleted in the retire step, so
 * anywhere MOD_LIST_URI is unset -- Vercel, as it turned out -- every read asked
 * the AppView for a record that no longer exists and got a 400 with nothing to
 * say why. A hardcoded default that outlives the thing it names is worse than
 * no default: it fails as a bug rather than as a missing setting.
 */
export function listUri() {
  return (
    process.env.MOD_LIST_URI ||
    'at://did:plc:louxcf2mpmyrsbmf2axmchat/app.bsky.graph.list/3mvog3lqj5c2k'
  );
}

/** The DID whose repo an at:// URI points into, or null. */
export function ownerOf(uri) {
  const m = /^at:\/\/(did:[^/]+)\//.exec(String(uri ?? ''));
  return m ? m[1] : null;
}

// A veto that cannot be read is a veto that cannot be honoured, so the write
// is refused rather than falling through to it: the failure mode of guessing
// wrong here is blocking someone dame follows.
const VETO_UNREADABLE =
  'could not read the protected set, so the write is refused rather than risked';
const FOLLOWS_UNREADABLE =
  'could not check who you follow, so the write is refused rather than risked';
// Every snapshot puts dame's follows in the table, so a set no snapshot has
// filled means none has run yet (or the table was emptied), not that nobody
// is protected. Rows added by hand do not count: they can be there first.
const VETO_EMPTY =
  'the protected set is not built yet, so nothing is added until a snapshot fills it';

/** `getRelationships` takes at most 30 `others` per call. */
const REL_BATCH = 30;
/** DIDs per read of the protected table, so the query string stays short. */
const TABLE_BATCH = 50;

/**
 * Has a snapshot filled the protected set? Either it left a derived row, or
 * it wrote the circle, which it does only once the set is in. The circle
 * covers a set whose every follow is also a row added by hand, which a
 * snapshot leaves as it is.
 */
async function snapshotFilled() {
  const derived = await select('protected', {
    select: 'did',
    eq: { source: 'derived' },
    limit: 1,
  });
  if (derived?.length) return true;
  const circle = await select('circle', { select: 'did', limit: 1 });
  return Boolean(circle?.length);
}

/** did -> reason, for those of these DIDs in the `protected` table. */
async function fromTable(dids) {
  const out = new Map();
  let filled;
  try {
    filled = await snapshotFilled();
    for (const batch of chunks(dids, TABLE_BATCH)) {
      const rows = await select('protected', {
        select: 'did,reason',
        where: { did: { in: batch } },
      });
      for (const r of rows || []) out.set(r.did, r.reason);
    }
  } catch {
    throw new Error(VETO_UNREADABLE);
  }
  if (!filled) throw new Error(VETO_EMPTY);
  return out;
}

/**
 * Which of these DIDs dame follows, asked of the AppView at the write.
 *
 * A few batches at once: an approval of 500 asks 17 of them before it writes
 * anything. Any batch that cannot be read refuses the whole write.
 */
async function followedNow(dids) {
  const out = new Set();
  await mapLimit(
    chunks(dids, REL_BATCH),
    APPVIEW_CONCURRENCY,
    async (batch) => {
      const q = batch.map((d) => `others=${encodeURIComponent(d)}`).join('&');
      let body = null;
      try {
        const res = await fetchWithTimeout(
          `${APPVIEW}/xrpc/app.bsky.graph.getRelationships?actor=${encodeURIComponent(ME_DID)}&${q}`,
          { headers: { Accept: 'application/json' } },
        );
        if (res.ok) body = await res.json();
      } catch {
        body = null;
      }
      if (!Array.isArray(body?.relationships)) {
        throw new Error(FOLLOWS_UNREADABLE);
      }
      for (const r of body.relationships) {
        if (r?.did && r.following) out.add(r.did);
      }
    },
  );
  return out;
}

/** Is this DID in the hard veto set, and why? Throws when that cannot be known. */
async function protectedReason(did) {
  const [table, followed] = await Promise.all([
    fromTable([did]),
    followedNow([did]),
  ]);
  return table.get(did) || (followed.has(did) ? 'you follow them' : null);
}

/**
 * Which of these DIDs may not be added: the `protected` table, dame's follows
 * as the AppView reports them now, and dame's and the bot's own accounts.
 *
 * For bulk writes, whose bands were scored when the plan was made: someone
 * dame followed since then is refused here, whatever the plan says. Throws if
 * the table or the follows cannot be read.
 *
 * `follows: false` leaves out the AppView and reads only the table, for a
 * count of what an approval could add. It is not a veto: a follow made since
 * the last snapshot is only found with the AppView.
 *
 * @param {string[]} dids
 * @param {{ follows?: boolean }} [opts]
 * @returns {Promise<Set<string>>}
 */
export async function protectedAmong(dids, { follows = true } = {}) {
  const self = new Set([ME_DID, ownerOf(listUri())].filter(Boolean));
  const wanted = [...new Set(dids.filter(Boolean))];
  const out = new Set(wanted.filter((did) => self.has(did)));
  const others = wanted.filter((did) => !self.has(did));
  if (!others.length) return out;
  const [table, followed] = await Promise.all([
    fromTable(others),
    follows ? followedNow(others) : new Set(),
  ]);
  for (const did of table.keys()) out.add(did);
  for (const did of followed) out.add(did);
  return out;
}

/**
 * Add to or remove from the moderation list.
 *
 * @param {object} agent  the moderator account's agent (NOT chat-proxied)
 * @param {'list_add'|'list_remove'} action
 * @param {string} actor  handle, DID or profile link, as dame typed it
 * @param {object} [opts]
 * @param {string} [opts.raw]   dame's literal message, for the decision log
 * @param {string} [opts.band]  the band at the time, if it was scored
 * @param {string} [opts.via]   how it was asked for. 'command' is dame's typed
 *   verb; 'agent' is agent mode acting on what she wrote in words. Both are her
 *   say-so, and the log still has to tell them apart: one is her literal
 *   target and the other is a model's reading of her sentence.
 * @returns {Promise<{ ok: boolean, message: string, did?: string,
 *   changed?: boolean, already?: boolean, vetoed?: string, account?: object,
 *   logged?: boolean }>}
 *   `changed` is whether the list moved; `already` is "was already on / not
 *   on"; `vetoed` is the PROTECTED reason; `account` is the scored account, so
 *   a receipt can say who that was without scoring them a second time.
 *   `logged` is false when the decision log could not be written, so undo and
 *   history cannot see this write.
 */
export async function applyCommand(
  agent,
  action,
  actor,
  { raw = '', band = null, lookUp = null, via = 'command' } = {},
) {
  // Anything else would fall through to the removal below.
  if (action !== 'list_add' && action !== 'list_remove') {
    throw new Error(`applyCommand: unknown action ${action}`);
  }
  const uri = listUri();
  const bot = agent.session?.did;
  const owner = ownerOf(uri);

  if (owner !== bot) {
    // The honest error. This is the state the system is in until the migration
    // runs, and a permission failure from the PDS would say nothing useful.
    return {
      ok: false,
      message:
        `That list is in ${owner === null ? 'an unreadable repo' : "dame's own repo"}, and I can only write to lists this account owns. ` +
        'The list has to move to this account first, or remove them from your client.',
    };
  }

  // The reason is kept: "no account found" and "the AppView answered 503"
  // ask different things of dame.
  let did;
  try {
    did = await resolveActor(actor);
  } catch (err) {
    const why = String(err?.message || err).replace(/\.$/, '');
    return {
      ok: false,
      message: `I could not resolve ${actor}: ${why}.`,
    };
  }

  // A post dame or the bot wrote names one of these as its author. Neither
  // belongs on the list.
  if (action === 'list_add' && (did === ME_DID || did === bot)) {
    return {
      ok: false,
      did,
      message:
        did === ME_DID
          ? `${actor} is your own account, so I have not added it. If you meant someone else, name them.`
          : `${actor} is this bot's own account, so I have not added it.`,
    };
  }

  // Score it before writing, so the log records what the gate saw rather than
  // UNSCORED. The whole claim of this system is that a decision is replayable,
  // and a row that says only "dame typed this" cannot be replayed against
  // anything. Best effort: a scoring failure must not stop dame acting.
  //
  // IN PARALLEL with the veto and the membership check. A block used to do them
  // one after another, and the membership check alone walked every listitem in
  // the repo -- 102 pages, 2.7 seconds -- on every block. It is one
  // Constellation request now; see rkeysForWrite in graphFacts.js. The veto
  // (the table and one AppView request) is only for an add: taking someone off
  // must not wait on, or fail with, a set that only guards against adding.
  const [account, reason, rkeys] = await Promise.all([
    !band && lookUp
      ? Promise.resolve(lookUp(actor)).catch(() => null)
      : Promise.resolve(null),
    action === 'list_add' ? protectedReason(did) : null,
    rkeysForWrite(uri, did),
  ]);
  const scored = band || account?.band || null;

  if (action === 'list_add') {
    // What the lookup saw counts as well, so an account the bot has just
    // called PROTECTED is never written.
    const vetoed = reason || account?.protectedReason || null;
    if (vetoed) {
      return {
        ok: false,
        did,
        vetoed,
        account,
        message:
          `${actor} is PROTECTED (${vetoed}). You follow them, or they are on one of your curation lists. ` +
          'No automated path acts on those, including this one. Do it in your client if you mean it.',
      };
    }
    if (rkeys?.length) {
      return {
        ok: true,
        did,
        already: true,
        changed: false,
        account,
        message: `${actor} was already on the list.`,
      };
    }
    const created = await agent.com.atproto.repo.createRecord({
      repo: bot,
      collection: 'app.bsky.graph.listitem',
      record: {
        $type: 'app.bsky.graph.listitem',
        subject: did,
        list: uri,
        createdAt: new Date().toISOString(),
      },
    });
    noteListed(
      uri,
      did,
      String(created?.data?.uri || '')
        .split('/')
        .pop(),
    );
    const logged = await log(did, 'list_add', raw, scored, via);
    return {
      ok: true,
      did,
      changed: true,
      account,
      logged,
      message: logged
        ? `Added ${actor} to the list.`
        : `Added ${actor} to the list, but I could not record it, so undo and history will not find it. "unblock ${actor}" takes it back.`,
    };
  }

  if (rkeys === null) {
    return {
      ok: false,
      did,
      account,
      message: `I could not check whether ${actor} is on the list, so I changed nothing.`,
    };
  }
  if (!rkeys.length) {
    return {
      ok: true,
      did,
      already: true,
      changed: false,
      account,
      message: `${actor} was not on the list.`,
    };
  }
  // EVERY copy. An account two plans both added has two listitems, and
  // deleting only the first left them on the list while this said "Removed".
  for (const rkey of rkeys) {
    try {
      await agent.com.atproto.repo.deleteRecord({
        repo: bot,
        collection: 'app.bsky.graph.listitem',
        rkey,
      });
    } catch (err) {
      // Constellation can lag a deletion. Already gone is the outcome asked for.
      if (!/not ?found|could not locate/i.test(String(err?.message || err))) {
        throw err;
      }
    }
  }
  noteUnlisted(uri, did);
  // Close what put them on, as the queue's Remove does. Left open, "undo last"
  // keeps choosing the plan that added them and reports them as still to take
  // off, however many times it is asked. Best effort, like the log below: the
  // listitems are already gone, and that is the part dame asked for.
  await closeAdds(did, raw || 'unblocked').catch(() => {});
  const logged = await log(did, 'list_remove', raw, scored, via);
  return {
    ok: true,
    did,
    changed: true,
    account,
    logged,
    message: logged
      ? `Removed ${actor} from the list.`
      : `Removed ${actor} from the list, but I could not record it, so history will not show it.`,
  };
}

/**
 * The next number in the order changes reached the list (`decision.acted_seq`).
 * A bare "undo" reads the newest change by it rather than by acted_at, which a
 * clock stepped back, or two writers whose clocks disagree, would put out of
 * order. Handed out by a Postgres sequence, since the Vercel functions and the
 * droplet both write, and reading the highest number and adding one would let
 * both take the same one. Throws when it cannot be read: a change with no
 * number would sort wrongly for a bare undo, so it is not written unnumbered.
 */
export async function nextActedSeq() {
  const seq = Number(await rpc('next_acted_seq'));
  if (!Number.isSafeInteger(seq)) {
    throw new Error('could not number the change (next_acted_seq)');
  }
  return seq;
}

/**
 * Record it where "why am I on your list" is already answered.
 *
 * A command is a plan of one, approved by dame at the moment she typed it, so
 * it goes in mod.plan + mod.decision like every other action rather than into a
 * log of its own. `note` keeps her LITERAL words: when someone asks why they
 * were listed, "dame typed this sentence on this date" is the whole answer, and
 * it is the one kind of entry in that table that needs no reconstruction.
 *
 * Runs after the write, so a log that is down does not stop dame acting: the
 * repo itself is the record. Undo, history and "why is this person on the
 * list" read only the log, though, so a write it misses is invisible to them.
 * It is tried twice under one plan id, so a first try that wrote the plan row
 * and not the decision leaves one plan rather than two. Returns whether it was
 * recorded, for the receipt to say so when it was not.
 *
 * The row is numbered in the order of changes (nextActedSeq), as a plan's
 * batches are, so a bare undo after a typed block takes the block and one
 * after a batch takes the batch.
 */
async function log(did, action, raw, band, via = 'command') {
  const planId = crypto.randomUUID();
  const now = new Date().toISOString();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const seq = await nextActedSeq();
      await upsert('plan', [
        {
          id: planId,
          created_at: now,
          approved_at: now,
          approved_bands: [via],
          note: raw,
        },
      ]);
      await upsert('decision', [
        {
          plan_id: planId,
          did,
          band: band || 'UNSCORED',
          action,
          acted_at: now,
          acted_seq: seq,
          approved_via: via,
        },
      ]);
      return true;
    } catch {
      // A blip on the first try may have cleared by the second.
    }
  }
  return false;
}
