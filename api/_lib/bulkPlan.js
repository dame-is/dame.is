// The bulk operation, behind the gate that exists because of it.
//
// This is the thing the old tool did in one step: take a post, walk everyone who
// touched it, add them all to a modlist. A September sweep that way added 8,473
// accounts in a day, 275 of them followed by someone dame follows, none of them
// looked at. The capability is genuinely useful; what it lacked was a moment
// between "do this" and "done".
//
// So it is two commands, not one:
//
//   add likers <post>          -> harvest, score, write an UNAPPROVED plan,
//                                 reply with the counts by band
//   approve <code> <bands>     -> create the listitems for those bands only
//
// CONSENT IS PER BAND, NOT PER ACCOUNT. That is what mod.plan.approved_bands has
// always modelled, and it is what makes "my system decided this, I did not
// review you personally" an accurate sentence rather than a convenient one.
// Approving UNKNOWN is a claim about a category dame can defend; approving 400
// individuals she never saw is not.
//
// THE MODEL IS NOT IN THIS FILE. The post comes from dame's own message, the
// participants come from Constellation, the bands come from score.js, and the
// approval is dame's literal typed code. A prompt-injected turn cannot reach any
// of it — see src/lib/moderation/command.js.
//
// PROTECTED IS NEVER CARRIED, whatever is approved. The veto is checked here as
// well as in the parser, because this is where the record gets created, and
// again at the write against the `protected` table and dame's follows as the
// AppView reports them then, because a plan's bands are as old as the plan.

import crypto from 'node:crypto';

import { APPVIEW, ME_DID } from '../../src/config.js';
import { fetchWithTimeout } from '../../src/lib/atproto.js';
import {
  resolveActor,
  resolveTarget,
  TargetError,
} from '../../src/lib/moderation/target.js';
import { harvestPost } from '../../src/lib/moderation/harvest.js';
import {
  createScorer,
  summarise,
  BANDS,
} from '../../src/lib/moderation/score.js';
import { KINDS } from '../../src/lib/moderation/command.js';
import { select, selectAll, upsert, update, count } from './modDb.js';
import { loadReference } from './reference.js';
import { listUri, ownerOf, protectedAmong, nextActedSeq } from './listWrite.js';
import { evidenceUriFor } from './triage.js';
import { closeAdds } from './closeAdds.js';
import { stopContinuation } from './continuation.js';
import {
  graphFacts,
  isListed,
  noteListed,
  noteUnlisted,
  rkeysForWrite,
} from './graphFacts.js';

/**
 * How many listitems one `approve` will create.
 *
 * 500 creates is 1,500 points against a 5,000/hour ceiling, which leaves room
 * for the bot to also answer DMs and post replies in the same hour. Approving
 * again continues where it stopped, so the cap costs a second message rather
 * than a truncated result.
 */
export const PER_APPROVAL = 500;

const BATCH = 50;

/** Short enough to retype in a DM, long enough not to collide. */
const shortCode = (uuid) => uuid.replace(/-/g, '').slice(0, 8);

/**
 * Bands a label approval nobody reviewed never adds without a thumbs-up:
 * someone close to dame or widely followed is never blocked on a model's
 * reading alone. PROTECTED is never added at all.
 */
export const CLOSE_BANDS = ['CONNECTED', 'NOTABLE'];
export const HELD_BANDS = ['PROTECTED', ...CLOSE_BANDS];

/**
 * The command that repeats a band approval. "approve 75aa8c97 likers" rather
 * than every band spelled out in front of the kind: the long form read as more
 * than likers to the person it was meant to reassure.
 */
export function approveCommand(code, bands, kinds = null) {
  const whole = BANDS.filter((b) => b !== 'PROTECTED').every((b) =>
    bands.includes(b),
  );
  const words = kinds?.length && whole ? kinds : [...bands, ...(kinds || [])];
  return `approve ${code} ${words.join(',')}`;
}

/**
 * Which engagements a plan's band approvals have covered, for its row.
 *
 * approved_bands says which bands and never said "likers only", so a scan of
 * everyone approved for its likers read back as everyone, and the agent told
 * dame that reposters "may have gone on" when none had (75aa8c97, 2026-12-08).
 * It grows rather than being replaced, so a narrow approval after a wide one
 * cannot hide the wide one. null when a band approval from before this was
 * recorded makes the answer unknown: nothing is claimed rather than a guess.
 */
export function approvedWho(plan, kinds) {
  const before = plan?.totals?.approved_who;
  if (plan?.approved_bands?.length && !Array.isArray(before)) return null;
  if (!kinds?.length || before?.includes('everyone')) return ['everyone'];
  return [...new Set([...(before || []), ...kinds])];
}

/**
 * The `approved_via` for a write, given who asked for it.
 *
 * `by` is null for a typed command and 'agent' when agent mode called the
 * function on dame's behalf. Prefixed rather than replaced, because the basis
 * still holds -- a band is still a band -- and what changed is that a model
 * chose it from her sentence instead of her typing it. "agent:band" says both.
 */
const viaFor = (basis, by) => (by ? `${by}:${basis}` : basis);

/**
 * What an approval that stopped short says about the rest: the command to
 * send again, or, when the caller carries it on (`carryOn`, continuation.js),
 * that it goes on by itself.
 */
function restLine({ left, again, rateLimited, carryOn }) {
  if (!left) return '';
  if (carryOn && left === 1) {
    return rateLimited
      ? " Bluesky's write limit is reached, so the last one goes on in about an hour by itself."
      : " The last one goes on by itself, and I'll message you when it's done.";
  }
  if (carryOn) {
    return rateLimited
      ? ` Bluesky's write limit is reached, so the other ${nf(left)} go on in about an hour by themselves.`
      : ` The other ${nf(left)} go on by themselves, and I'll message you when they're done.`;
  }
  return rateLimited
    ? ` Hit the write rate limit. Send "${again}" again in an hour for the remaining ${left}.`
    : ` ${left} left. Send "${again}" again to continue.`;
}

const nf = (n) => Number(n || 0).toLocaleString('en-US');

/**
 * An approval's `summary`, `message` and `next`. `summary` says what happened
 * and how many are left; `message` adds how the rest goes on; `next` is the
 * command that finishes it, for a caller to offer as a yes, and null when the
 * caller carries it on itself or the write limit means a yes now would only
 * hit it again.
 */
function receipt(base, { left, again, rateLimited = false, carryOn = false }) {
  return {
    summary: base + (left ? ` ${left} left.` : ''),
    message: base + restLine({ left, again, rateLimited, carryOn }),
    next: left && !carryOn && !rateLimited ? again : null,
  };
}

/** Does this participant match the requested engagement kind? */
function matchesKind(row, kind) {
  const wanted = KINDS[kind];
  if (!wanted) return true; // everyone
  return wanted.some((k) => (row.engagements || {})[k] > 0);
}

/**
 * Did this stored decision row engage in any of these ways?
 *
 * Rows from before `engaged` was recorded have none, and for those the plan's
 * own kind is the only evidence: every row of a likers scan liked the post.
 */
export function engagedAs(row, kinds, plan) {
  if (!kinds?.length) return true;
  if (Array.isArray(row.engaged)) {
    return kinds.some((kind) =>
      (KINDS[kind] || []).some((k) => row.engaged.includes(k)),
    );
  }
  return kinds.includes(plan?.totals?.kind);
}

/**
 * Split rows into those to write and those already on the list.
 *
 * Bulk approvals never checked, so an account in two plans got two listitems:
 * mudfire4 was added at 19:53 and again at 19:58 on 2026-10-01, and the repo
 * held about 10,000 listitems for about 8,900 accounts. Read from the held copy
 * (graphFacts.js), which this process's own writes keep current. An account it
 * cannot answer for (past the end of a walk cut short on a very long list, or
 * every account when the copy cannot be read) is asked of Constellation, ten
 * at a time. One Constellation cannot answer for either is written: a
 * duplicate is the cheaper mistake than a block that silently did not happen.
 *
 * An account some approval sent but never saw confirmed (see writeRows) is
 * looked up in the repo itself instead (listitemsFor). A lost reply never
 * reaches the held copy, and Constellation may not have indexed the write yet,
 * so either would answer that it is not on the list. When the lookup fails,
 * Constellation is asked.
 */
async function splitListed(uri, rows, { agent, bot }) {
  const doubted = await sentUnconfirmed(rows.map((r) => r.did));
  const fresh = [];
  const listed = [];
  const unknown = [];
  if (doubted.size) {
    const found = await listitemsFor(agent, {
      bot,
      uri,
      dids: [...doubted],
    }).catch(() => null);
    for (const r of rows.filter((x) => doubted.has(x.did))) {
      if (found?.byDid.has(r.did)) listed.push(r);
      else if (found?.exhaustive) fresh.push(r);
      else unknown.push(r);
    }
  }
  const rest = rows.filter((r) => !doubted.has(r.did));
  const facts = rest.length
    ? await graphFacts({ list: uri }).catch(() => null)
    : null;
  for (const r of rest) {
    const known = facts ? isListed(uri, r.did) : null;
    if (known === true) listed.push(r);
    else if (known === false) fresh.push(r);
    else unknown.push(r);
  }
  for (let i = 0; i < unknown.length; i += 10) {
    const batch = unknown.slice(i, i + 10);
    const found = await Promise.all(
      batch.map((r) =>
        rkeysForWrite(uri, r.did, { walk: false }).catch(() => null),
      ),
    );
    batch.forEach((r, j) => (found[j]?.length ? listed : fresh).push(r));
  }
  return { fresh, listed };
}

/** Which of these accounts some plan sent an add of but never confirmed. */
async function sentUnconfirmed(dids) {
  const out = new Set();
  for (let i = 0; i < dids.length; i += 50) {
    const rows = await selectAll('decision', {
      select: 'did',
      eq: { action: 'list_add' },
      where: {
        did: { in: dids.slice(i, i + 50) },
        acted_at: 'is.null',
        undone_at: 'is.null',
      },
      order: 'did.asc',
    });
    for (const r of rows) out.add(r.did);
  }
  return out;
}

/**
 * The harvest without these accounts, with its participant and engagement
 * counts recounted, so neither the plan's rows nor any count it reports
 * includes them.
 */
function withoutSelves(harvest, dids) {
  const skip = new Set(dids.filter(Boolean));
  const participants = harvest.participants.filter((p) => !skip.has(p.did));
  const engagements = {};
  for (const p of participants) {
    for (const [k, n] of Object.entries(p.engagements || {})) {
      engagements[k] = (engagements[k] || 0) + n;
    }
  }
  return {
    ...harvest,
    participants,
    totals: {
      ...harvest.totals,
      participants: participants.length,
      engagements,
    },
  };
}

/**
 * Harvest a post, score everyone on it, and store an unapproved plan.
 *
 * `signal` stops the harvest and the scoring, and a plan cut short by it is
 * not stored: a plan from half a harvest would read as the whole post.
 *
 * @returns {Promise<{code, uri, kind, total, byBand, truncated, unread, protectedCount}>}
 */
export async function proposePlan({ link, kind, signal }) {
  const target = await resolveTarget(link);
  // A list, starter pack or feed has members or subscribers, not people who
  // engaged with it, and a scan would read them as the second.
  if (target.collection !== 'app.bsky.feed.post') {
    throw new TargetError('I scan posts, and that is not a post.');
  }
  // Not dame, not the bot (which replies in threads), and not the author,
  // who has a choice of their own on the card: a band approval of "everyone"
  // never takes any of them along, and no count includes them.
  const harvest = withoutSelves(await harvestPost(target.uri, { signal }), [
    ME_DID,
    ownerOf(listUri()),
    target.did,
  ]);
  // An aborted harvest returns what it had, marked truncated, rather than
  // throwing.
  signal?.throwIfAborted();
  const { ref, takenAt } = await loadReference();
  const scorer = createScorer(ref);

  // THE AUTHOR IS SCORED WITH THE PARTICIPANTS, in the same call. A post with
  // no likes and no replies used to come back with every band at zero and "Do
  // nothing" as the only option -- a report about the graph AROUND a post,
  // offering nothing about the person who wrote it, who is the one actually in
  // front of dame. summarise() maps over the harvest, so an extra entry in the
  // score map cannot leak into the plan's rows.
  const scores = await scorer.score(
    [...new Set([...harvest.participants.map((p) => p.did), target.did])],
    { signal },
  );
  signal?.throwIfAborted();
  const summary = summarise(harvest, scores);
  const author = scores.get(target.did) ?? null;

  // The kind filter runs AFTER scoring so the stored plan records the band of
  // everyone on the post, not only the slice being asked about. Re-reading an
  // old plan then answers "who else was there" without a second harvest.
  const chosen = summary.rows.filter((r) => matchesKind(r, kind));

  const planId = crypto.randomUUID();
  const byBand = Object.fromEntries(BANDS.map((b) => [b, 0]));
  for (const r of chosen) byBand[r.band] = (byBand[r.band] || 0) + 1;
  const alreadyListed = chosen.filter((r) => r.alreadyListed).length;
  const blocksYou = chosen.filter((r) => r.blocksYou).length;
  // Who an approval could still add: not PROTECTED, not on the list already.
  // A post whose engagers are mostly listed should not offer "add everyone"
  // for the one account that is left.
  const freshRows = chosen.filter(
    (r) => !r.alreadyListed && r.band !== 'PROTECTED',
  );
  const fresh = {
    total: freshRows.length,
    byBand: Object.fromEntries(
      BANDS.map((b) => [b, freshRows.filter((r) => r.band === b).length]),
    ),
    likers: freshRows.filter((r) => (r.engagements || {}).like > 0).length,
  };

  await upsert('plan', [
    {
      id: planId,
      created_at: new Date().toISOString(),
      approved_at: null,
      approved_bands: null,
      totals: {
        ...summary.totals,
        // The post itself, so a later triage does not have to read it back out
        // of a prose note.
        uri: target.uri,
        kind,
        selected: chosen.length,
        byBand,
        alreadyListed,
        blocksYou,
        snapshot: takenAt,
        truncated: summary.truncated,
        unread: summary.unread,
      },
      note: `bulk ${kind} from ${target.uri}`,
    },
  ]);

  // One decision row per account, with the inputs that produced the band. This
  // is the answer to "why am I on your list", written BEFORE anything is
  // approved so a plan that is never approved is still a record of what was
  // nearly done.
  await upsert(
    'decision',
    chosen.map((r) => ({
      plan_id: planId,
      did: r.did,
      band: r.band,
      trust: r.trust ?? null,
      distance: r.distance ?? null,
      vouches: r.vouches ?? null,
      action: null,
      // Where this account's words live, recorded now so a later triage does
      // not have to re-walk 60 pages of Constellation to find them again.
      evidence_uri: evidenceUriFor(r),
      // How they engaged, so "the likers" of a whole-post scan can be approved
      // without harvesting the post again.
      engaged: Object.keys(r.engagements || {}),
      already_listed: Boolean(r.alreadyListed),
      blocks_me: Boolean(r.blocksYou),
    })),
  );

  return {
    code: shortCode(planId),
    planId,
    uri: target.uri,
    author,
    // How many wrote something. Likes and reposts carry no words, so this is
    // the ceiling on what a content triage could ever say anything about.
    withText: chosen.filter((r) => evidenceUriFor(r)).length,
    kind,
    total: chosen.length,
    byBand,
    // Per-kind counts, so a scan can say "15 likes, 1 repost" rather than only
    // a participant total.
    engagements: summary.totals?.engagements || {},
    // Said before the approval rather than discovered during it. The relay
    // ceiling was nearly hit twice in one day with no warning anywhere. Counts
    // only who an approval could still add.
    cost: estimateWrites(fresh.total),
    truncated: summary.truncated,
    // The kinds the harvest could not read, with how many records each held.
    unread: summary.unread,
    protectedCount: byBand.PROTECTED || 0,
    alreadyListed,
    blocksYou,
    fresh,
  };
}

const PLAN_COLUMNS = 'id,created_at,approved_at,approved_bands,totals,note';

/**
 * Find a plan by its short code.
 *
 * A code is the first eight hex digits of the plan's uuid, so every plan it
 * could name sits in one range of the primary key. Asked for as that range
 * rather than by reading every plan ever written to compare eight characters
 * in memory, which every approve, review, undo and Activity filter used to do.
 */
export async function findPlan(code) {
  const c = String(code ?? '').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(c)) return null;
  const rows = await select('plan', {
    select: PLAN_COLUMNS,
    where: {
      id: [
        `gte.${c}-0000-0000-0000-000000000000`,
        `lte.${c}-ffff-ffff-ffff-ffffffffffff`,
      ],
    },
    order: 'created_at.desc',
    limit: 1,
  });
  return rows?.[0] ?? null;
}

/**
 * Create listitems for the approved bands.
 *
 * Resumable and idempotent: rows already carrying `acted_at` are skipped, so
 * running `approve` again continues rather than duplicating. Stops at
 * PER_APPROVAL and says how many are left.
 *
 * `again` on the result is the command that continues it, in the short form
 * (approveCommand). A caller that runs it on a timer passes `carryOn`, stores
 * `again` (continuation.js), and gets a message saying the rest goes on by
 * itself. Any other caller gets `next`, to offer as a yes.
 */
export async function applyPlan(
  agent,
  plan,
  bands,
  { by = null, kinds = null, carryOn = false } = {},
) {
  const uri = listUri();
  const bot = agent.session?.did;
  if (!uri.startsWith(`at://${bot}/`)) {
    return {
      ok: false,
      message:
        'That list is not owned by this account, so I cannot write to it. ' +
        'Point MOD_LIST_URI at the migrated list.',
    };
  }

  // PROTECTED is dropped here as well as in the parser. This is where the
  // record is created, and a veto that is only enforced upstream is a veto that
  // holds until someone adds a second caller.
  const wanted = bands.filter((b) => b !== 'PROTECTED' && BANDS.includes(b));
  if (!wanted.length) {
    return {
      ok: false,
      message: `Name the bands: ${BANDS.filter((b) => b !== 'PROTECTED').join(', ')}.`,
    };
  }

  const rows = await selectAll('decision', {
    select: 'did,band,action,acted_at,undone_at,engaged,already_listed',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const asked = rows.filter(
    (r) => wanted.includes(r.band) && engagedAs(r, kinds, plan),
  );
  const { rows: pending, refused } = await withoutProtected(
    asked.filter((r) => !r.acted_at && !r.already_listed),
  );
  if (!pending.length) {
    return {
      ok: true,
      added: 0,
      remaining: 0,
      next: null,
      message:
        'Nothing left to add for those bands.' +
        vetoNote(refused) +
        undoneNote(asked.filter((r) => r.undone_at).length),
    };
  }

  const again = approveCommand(shortCode(plan.id), wanted, kinds);
  const slice = pending.slice(0, PER_APPROVAL);
  const {
    added,
    recorded,
    unstamped,
    failed,
    rateLimited,
    already,
    vetoed,
    note,
  } = await writeRows(agent, plan, slice, {
    uri,
    bot,
    via: viaFor('band', by),
  });

  // Recorded as soon as anything was attempted, rate limit or not, and added
  // to what earlier approvals of the plan recorded rather than put in place of
  // it: a narrow approval after a wide one must not hide the wide one. Who it
  // covered only with the totals in hand: the column is written whole, and a
  // plan read without it would lose its post, its counts and its kind.
  const who = plan.totals ? approvedWho(plan, kinds) : null;
  await update(
    'plan',
    { eq: { id: plan.id } },
    {
      approved_at: plan.approved_at || new Date().toISOString(),
      approved_bands: [...new Set([...(plan.approved_bands || []), ...wanted])],
      ...(who ? { totals: { ...plan.totals, approved_who: who } } : {}),
    },
  );
  const live = await liveCount(plan);

  // The batch the limit stopped is still pending, so it is not taken off
  // what is left.
  const remaining = rateLimited
    ? pending.length - added - recorded - already - vetoed
    : pending.length - added - recorded - already - failed - vetoed;
  const base = rateLimited
    ? `Added ${added}.${recordedNote(recorded)}`
    : `Added ${added} to the list${failed ? `, ${failed} failed` : ''}.` +
      recordedNote(recorded) +
      alreadyNote(already) +
      vetoNote(vetoed + refused) +
      note;
  return {
    ok: true,
    added,
    recorded,
    unstamped,
    failed,
    already,
    remaining,
    rateLimited,
    again,
    live,
    ...receipt(base, { left: remaining, again, rateLimited, carryOn }),
  };
}

/**
 * " Recorded 50 that an earlier approval wrote." when an approval found an
 * earlier one's batch on the list and recorded it (see writeRows), nothing
 * otherwise. Kept apart from "Added", so that two receipts never count one
 * account twice.
 */
function recordedNote(n) {
  return n ? ` Recorded ${n} that an earlier approval wrote.` : '';
}

/** " 3 were already on it." when some were, nothing when none were. */
function alreadyNote(n) {
  if (!n) return '';
  return n === 1 ? ' 1 was already on it.' : ` ${n} were already on it.`;
}

/** " 2 refused: PROTECTED." when any were, nothing when none were. */
function vetoNote(n) {
  return n ? ` ${n} refused: PROTECTED.` : '';
}

/**
 * Why an approval finds nothing to add when accounts this plan added have
 * since come off the list, by an undo, an unblock or a removal the bot found.
 * Such a row stays done for its own plan, so a fresh scan is the way back.
 */
function undoneNote(n) {
  if (!n) return '';
  return ` ${n === 1 ? '1 was' : `${n} were`} added by this plan and ${n === 1 ? 'has' : 'have'} since come off the list; scan the post again to add them back.`;
}

/**
 * Above this many accounts, a count reads the protected table whole (a few
 * pages, as reference.js does) rather than fifty accounts a request: a scan of
 * 8,000 would otherwise be 160 requests before anything is written.
 */
const WHOLE_TABLE_OVER = 250;

/**
 * These rows without the ones the veto refuses at the time of the call, and
 * how many that was: the `protected` table and dame's and the bot's own
 * accounts, read fresh rather than taken from when the plan was scored. Such a
 * row stays pending, since protection lapses when dame unfollows, so it is
 * dropped here on every read. Kept in, it is counted as left to add, and
 * enough of them fill an approval's slice so that nothing behind them is ever
 * reached.
 *
 * Follows made since the last snapshot are only found by the check at the
 * write, which keeps a count free of AppView calls. Best effort: when the
 * table cannot be read nothing is dropped, and the write refuses on its own.
 */
async function withoutProtected(rows) {
  if (!rows.length) return { rows, refused: 0 };
  const dids = rows.map((r) => r.did);
  const veto = await (
    dids.length > WHOLE_TABLE_OVER
      ? selectAll('protected', { select: 'did', order: 'did.asc' }).then(
          (table) => {
            const all = new Set([
              ME_DID,
              ownerOf(listUri()),
              ...table.map((r) => r.did),
            ]);
            return new Set(dids.filter((did) => all.has(did)));
          },
        )
      : protectedAmong(dids, { follows: false })
  ).catch(() => null);
  if (!veto?.size) return { rows, refused: 0 };
  const kept = rows.filter((r) => !veto.has(r.did));
  return { rows: kept, refused: rows.length - kept.length };
}

/**
 * How many of this plan's adds an `undo <code>` takes back after this write,
 * every approval of the plan included, for a receipt's undo option to say.
 * Null when it cannot be read, since the write has happened by then.
 */
const liveCount = (plan) =>
  countDecisions(plan, { state: 'live' }).catch(() => null);

/**
 * Set at shutdown, so no new batch is started while the process is on its way
 * out. A batch already sent is left to finish and be recorded. Only the
 * droplet stops this way; a Vercel function never calls it.
 */
let stopping = false;
export function stopWrites() {
  stopping = true;
}

/** An error's message, short enough for a DM. */
const brief = (err) => String(err?.message || err).slice(0, 160);

const RATE_LIMIT = /rate ?limit/i;

/**
 * Did the PDS refuse the call, so that nothing in it was written? A 4xx, the
 * rate limit among them. A timeout, a dropped connection or a 5xx may have
 * come after the commit, so those are not.
 */
const refusedByPds = (err) =>
  RATE_LIMIT.test(String(err?.message || err)) ||
  (typeof err?.status === 'number' && err.status >= 400 && err.status < 500);

/** A decision row with its mark as asked for taken off (see writeRows). */
const unmarked = (plan, r) => ({
  plan_id: plan.id,
  did: r.did,
  band: r.band,
  action: null,
  approved_via: null,
  acted_seq: null,
});

/**
 * Create the listitems for a set of already-chosen rows.
 *
 * Shared by band approvals and label approvals so there is one place that knows
 * how a listitem gets made and how it gets logged. `via` is the whole reason
 * both exist: "you were in a category I approved", "I read your profile and
 * decided" and "a model read what you wrote and I approved that reading" are
 * three different answers to why someone is on the list, and the log has to be
 * able to tell them apart.
 *
 * Rows are checked against the veto as it stands at the write (protectedAmong
 * in listWrite.js), since a plan's bands date from when it was made. That check
 * failing throws, so nothing is written.
 *
 * Each batch is marked as asked for (`action` set, `acted_at` not yet) before
 * it is sent, with the next number in the order of changes, and stamped
 * `acted_at` once the PDS has taken it. A batch the PDS refused has its mark
 * taken off again. A batch whose reply was lost, or whose stamp failed, keeps
 * its mark: a bare undo counts it as a change (lastChange), an undo's count
 * includes it (countDecisions), and the next approval or undo looks for it on
 * the list. Found there, it is recorded as this plan's add, rather than as
 * someone another plan put there, unless another plan holds a live add of
 * that account. Not found by a walk of the whole repo, it never reached the
 * list, and an undo takes the mark off. A stamp that fails twice stops the
 * run, since every batch after it would go unrecorded too.
 *
 * `added` counts the accounts this call wrote. `recorded` counts the ones an
 * earlier call sent that this one found on the list and stamped, kept out of
 * `added` so that two receipts never count one account twice. `unstamped`
 * counts the ones in `added` whose stamp failed, which a later call records;
 * a caller that counts them only when recorded counts each account once.
 * `note` is a sentence for the reply when the run stopped early for a reason
 * other than the rate limit.
 */
async function writeRows(agent, plan, rows, { uri, bot, via }) {
  let added = 0;
  let recorded = 0;
  let failed = 0;
  let unstamped = 0;
  let note = '';
  const veto = await protectedAmong(rows.map((r) => r.did));
  const allowed = rows.filter((r) => !veto.has(r.did));
  const vetoed = rows.length - allowed.length;
  const { fresh, listed } = await splitListed(uri, allowed, { agent, bot });
  const marked = listed.filter((r) => r.action === 'list_add' && !r.acted_at);
  const elsewhere = await addsElsewhere(
    plan,
    marked.map((r) => r.did),
  );
  const landed = marked.filter((r) => !elsewhere.has(r.did));
  const others = listed.filter((r) => !landed.includes(r));
  if (others.length) {
    await upsert(
      'decision',
      others.map((r) => ({ ...unmarked(plan, r), already_listed: true })),
    ).catch(() => {});
  }
  if (landed.length) {
    await upsert('decision', await stampRows(plan, landed, via));
    recorded = landed.length;
  }
  const already = others.length;
  for (let i = 0; i < fresh.length && !stopping; i += BATCH) {
    const batch = fresh.slice(i, i + BATCH);
    let seq;
    try {
      seq = await nextActedSeq();
      await upsert(
        'decision',
        batch.map((r) => ({
          plan_id: plan.id,
          did: r.did,
          band: r.band,
          action: 'list_add',
          approved_via: via,
          acted_seq: seq,
          // A scan that saw them listed set this; this batch writes them.
          already_listed: false,
        })),
      );
    } catch (err) {
      note = ` Nothing more was written, because the approval could not be recorded first (${brief(err)}).`;
      break;
    }
    let res;
    try {
      res = await agent.com.atproto.repo.applyWrites({
        repo: bot,
        writes: batch.map((r) => ({
          $type: 'com.atproto.repo.applyWrites#create',
          collection: 'app.bsky.graph.listitem',
          value: {
            $type: 'app.bsky.graph.listitem',
            subject: r.did,
            list: uri,
            createdAt: new Date().toISOString(),
          },
        })),
      });
    } catch (err) {
      failed += batch.length;
      // Nothing was written, so the marks this run made come off. A mark
      // from an earlier run stays, since that run's outcome is still unknown.
      if (refusedByPds(err)) {
        const mine = batch.filter((r) => r.action !== 'list_add');
        if (mine.length) {
          await upsert(
            'decision',
            mine.map((r) => unmarked(plan, r)),
          ).catch(() => {});
        }
      }
      // A rate limit means stop, not retry. The remaining budget is gone and
      // approving again in an hour is the correct backoff.
      if (RATE_LIMIT.test(String(err?.message || err))) {
        return {
          added,
          recorded,
          unstamped,
          failed,
          rateLimited: true,
          already,
          vetoed,
          note,
        };
      }
      continue;
    }
    const created = res?.data?.results || [];
    batch.forEach((r, n) =>
      noteListed(
        uri,
        r.did,
        String(created[n]?.uri || '')
          .split('/')
          .pop(),
      ),
    );
    added += batch.length;
    // Tried twice, like the log of a single write: a blip on the first try
    // may have cleared by the second.
    let unrecorded = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await upsert('decision', await stampRows(plan, batch, via, seq));
        unrecorded = null;
        break;
      } catch (err) {
        unrecorded = err;
      }
    }
    if (unrecorded) {
      unstamped = batch.length;
      note = ` ${batch.length} of them could not be recorded (${brief(unrecorded)}), so I stopped there. The same approval sent again records them.`;
      break;
    }
  }
  return {
    added,
    recorded,
    unstamped,
    failed,
    rateLimited: false,
    already,
    vetoed,
    note,
  };
}

/**
 * Decision rows saying these accounts were added by this plan, stamped with
 * the current time and `seq`, the number the batch was marked with when it
 * was sent, or else the next number in the order of changes (nextActedSeq in
 * listWrite.js). Without `via`, each row keeps the one it was marked with.
 */
async function stampRows(plan, rows, via = null, seq = null) {
  const now = new Date().toISOString();
  seq ??= await nextActedSeq();
  return rows.map((r) => ({
    plan_id: plan.id,
    did: r.did,
    band: r.band,
    action: 'list_add',
    acted_at: now,
    acted_seq: seq,
    already_listed: false,
    ...(via ? { approved_via: via } : {}),
  }));
}

/**
 * Is this labelled row inside an approval's bounds: one of `bands` when any
 * are named, and labelled no later than `asOf` when that is given. A watch
 * digest's thumbs-up can carry both, so it adds what the digest counted and
 * nothing a later check labelled.
 */
const within = (r, { bands = null, asOf = null } = {}) =>
  (!bands?.length || bands.includes(r.band)) &&
  (!asOf || Date.parse(r.triage_at) <= Date.parse(asOf));

/**
 * Add the accounts a content triage gave this label.
 *
 * Recorded as `approved_via: triage:<label>`, never as a band. A band is
 * reproducible from the snapshot; this is a model reading that nobody can
 * reproduce, so the log says which one it was. `bands` and `asOf` narrow it
 * (see within), and `carryOn` is as for applyPlan.
 */
export async function applyPlanToTriage(
  agent,
  plan,
  label,
  {
    by = null,
    skipBands = [],
    bands = null,
    asOf = null,
    carryOn = false,
  } = {},
) {
  const uri = listUri();
  const bot = agent.session?.did;
  if (!uri.startsWith(`at://${bot}/`)) {
    return { ok: false, message: 'That list is not owned by this account.' };
  }

  const rows = (
    await selectAll('decision', {
      select:
        'did,band,triage,triage_at,action,acted_at,undone_at,already_listed',
      eq: { plan_id: plan.id, triage: label },
      order: 'did.asc',
    })
  ).filter((r) => within(r, { bands, asOf }));
  // The veto, at the write, as everywhere else.
  // skipBands is how a watch holds CONNECTED and NOTABLE back for a 👍 even
  // when it was asked to add the hostile ones on its own.
  const { rows: pending, refused } = await withoutProtected(
    rows.filter(
      (r) =>
        r.band !== 'PROTECTED' &&
        !skipBands.includes(r.band) &&
        !r.acted_at &&
        !r.already_listed,
    ),
  );
  if (!pending.length) {
    return {
      ok: true,
      added: 0,
      remaining: 0,
      next: null,
      message:
        `Nothing left to add for ${label}.` +
        vetoNote(refused) +
        undoneNote(rows.filter((r) => r.undone_at).length),
    };
  }

  // The bands held back stay held in the command that continues this, so
  // sending it again, or carrying it on, adds no more than this call would.
  const kept = skipBands.length
    ? (bands?.length ? bands : BANDS).filter(
        (b) => b !== 'PROTECTED' && !skipBands.includes(b),
      )
    : bands;
  const again = [
    `approve ${shortCode(plan.id)} ${label}`,
    ...(kept?.length ? [kept.join(',')] : []),
    ...(asOf ? [`asof=${asOf}`] : []),
  ].join(' ');
  const slice = pending.slice(0, PER_APPROVAL);
  const {
    added,
    recorded,
    unstamped,
    failed,
    rateLimited,
    already,
    vetoed,
    note,
  } = await writeRows(agent, plan, slice, {
    uri,
    bot,
    via: viaFor(`triage:${label}`, by),
  });
  const live = await liveCount(plan);

  const remaining = rateLimited
    ? pending.length - added - recorded - already - vetoed
    : pending.length - added - recorded - already - failed - vetoed;
  const base = rateLimited
    ? `Added ${added} that a model read as ${label}.${recordedNote(recorded)}`
    : `Added ${added} that a model read as ${label}${failed ? `, ${failed} failed` : ''}.` +
      recordedNote(recorded) +
      alreadyNote(already) +
      vetoNote(vetoed + refused) +
      note;
  return {
    ok: true,
    added,
    recorded,
    unstamped,
    failed,
    already,
    remaining,
    rateLimited,
    again,
    live,
    ...receipt(base, { left: remaining, again, rateLimited, carryOn }),
  };
}

/**
 * How many accounts a plan action would touch, counted the way the action
 * itself counts them: `pending` is what an approval would still add (never
 * PROTECTED, by the plan's band or by the protected table as it stands, never
 * anyone already acted on, and with `asOf` nothing labelled after it), `live`
 * is the most an undo would take back (see openAdds). Read before a write so
 * the check on it can see the size of it.
 */
export async function countDecisions(
  plan,
  {
    bands = null,
    label = null,
    state = 'pending',
    kinds = null,
    asOf = null,
  } = {},
) {
  if (state === 'live') {
    const { recorded, unconfirmed } = await openAdds(plan);
    return recorded + unconfirmed;
  }
  const rows = await selectAll('decision', {
    select:
      'did,band,triage,triage_at,action,acted_at,undone_at,engaged,already_listed',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const pending = rows.filter((r) => {
    if (r.acted_at || r.band === 'PROTECTED' || r.already_listed) return false;
    if (bands?.length && !bands.includes(r.band)) return false;
    if (label && r.triage !== label) return false;
    if (asOf && !within(r, { asOf })) return false;
    return engagedAs(r, kinds, plan);
  });
  return (await withoutProtected(pending)).rows.length;
}

/**
 * This plan's adds that are still open: `recorded` were confirmed, and
 * `unconfirmed` were sent but never confirmed (see writeRows), so they may or
 * may not be on the list. Together they are the most an undo of the plan
 * takes off. It takes fewer when another plan also added someone by name, or
 * when an unconfirmed add never reached the list.
 */
async function openAdds(plan) {
  const rows = await selectAll('decision', {
    select: 'did,action,acted_at,undone_at',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const open = rows.filter((r) => r.action === 'list_add' && !r.undone_at);
  const recorded = open.filter((r) => r.acted_at).length;
  return { recorded, unconfirmed: open.length - recorded };
}

/** What a plan holds for these DIDs: band, triage label, whether acted on. */
export async function decisionsFor(plan, dids) {
  const wanted = new Set(dids.filter(Boolean));
  if (!wanted.size) return new Map();
  const rows = await selectAll('decision', {
    select: 'did,band,triage,acted_at,undone_at',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  return new Map(rows.filter((r) => wanted.has(r.did)).map((r) => [r.did, r]));
}

/**
 * Mark a plan as declined, so the log records the decision not to act.
 *
 * A cancel takes nobody off the list. A plan never approved is stamped
 * approved with no bands, which is how the hub tells a declined plan from one
 * nobody has looked at. A plan approved before keeps its `approved_at` and
 * `approved_bands`: they record what dame consented to, and the accounts added
 * under it are still there. The reply says how many of them are, and whether
 * an auto watch is still adding to the plan, since a cancel stops neither.
 * `live` is the most an undo takes off, adds that were sent but never
 * confirmed included. An approval being carried on (continuation.js) stops.
 *
 * @returns {Promise<{ live: number, watching: number, message: string }>}
 */
export async function cancelPlan(plan, { now = Date.now() } = {}) {
  await stopContinuation(plan.id).catch(() => {});
  const [{ recorded, unconfirmed }, watches] = await Promise.all([
    openAdds(plan),
    select('watch', {
      select: 'id,mode,until',
      eq: { plan_id: plan.id },
      where: { stopped_at: 'is.null' },
    }).catch(() => []),
  ]);
  await update(
    'plan',
    { eq: { id: plan.id } },
    {
      ...(plan.approved_at
        ? {}
        : { approved_at: new Date(now).toISOString(), approved_bands: [] }),
      note: `${plan.note || ''} (cancelled)`,
    },
  );
  const watching = (watches || []).filter(
    (w) => w.mode === 'auto' && Date.parse(w.until) > now,
  ).length;
  const code = shortCode(plan.id);
  const live = recorded + unconfirmed;
  const them = live === 1 ? 'it' : 'them';
  const onList = recorded
    ? `${recorded} it added ${recorded === 1 ? 'is' : 'are'} still on the list` +
      (unconfirmed ? `, and ${unconfirmed} more it sent may be` : '') +
      `; "undo ${code}" takes ${them} off.`
    : unconfirmed
      ? `${unconfirmed} it sent may be on the list but ${unconfirmed === 1 ? 'was' : 'were'} never recorded; "undo ${code}" looks for ${them} and takes ${them} off.`
      : 'Nothing was added.';
  return {
    live,
    watching,
    message:
      `Cancelled ${code}. ${onList}` +
      (watching
        ? ' The watch on that post is still running and adds the hostile ones as they come.'
        : ''),
  };
}

export { shortCode };

/** Handles for a page of DIDs, 25 at a time, best effort. */
export async function handlesFor(dids) {
  const out = new Map();
  for (let i = 0; i < dids.length; i += 25) {
    const q = dids
      .slice(i, i + 25)
      .map((d) => `actors=${encodeURIComponent(d)}`)
      .join('&');
    try {
      const res = await fetchWithTimeout(
        `${APPVIEW}/xrpc/app.bsky.actor.getProfiles?${q}`,
      );
      if (!res.ok) continue;
      const body = await res.json();
      for (const p of body?.profiles || []) {
        out.set(p.did, {
          handle: p.handle,
          followers: p.followersCount ?? null,
        });
      }
    } catch {
      // A profile we cannot fetch still has a DID and a band, which is the part
      // that matters. Reviewing with a DID instead of a handle is ugly, not wrong.
    }
  }
  return out;
}

/**
 * The accounts in a plan that are worth a person's attention.
 *
 * Defaults to everything that is not UNKNOWN, sorted by trust, because that is
 * the review queue the whole system is built around: the accounts most embedded
 * in dame's world read first, so if attention runs out it runs out in the right
 * place.
 *
 * DM ONLY. This prints handles and follower counts; the public reply path must
 * never reach it.
 */
export async function reviewPlan(plan, { bands = null, limit = 15 } = {}) {
  const rows = await selectAll('decision', {
    select: 'did,band,trust,vouches,acted_at',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const wanted = bands?.length
    ? rows.filter((r) => bands.includes(r.band))
    : rows.filter((r) => r.band !== 'UNKNOWN');
  const sorted = wanted.sort((a, b) => (b.trust ?? 0) - (a.trust ?? 0));
  const page = sorted.slice(0, limit);
  const profiles = await handlesFor(page.map((r) => r.did));
  return {
    total: sorted.length,
    shown: page.length,
    rows: page.map((r) => ({
      ...r,
      handle: profiles.get(r.did)?.handle || r.did,
      followers: profiles.get(r.did)?.followers ?? null,
    })),
  };
}

/**
 * Act on named accounts inside a plan — the personal path.
 *
 * Recorded as approved_via 'individual' rather than 'band'. Both write the same
 * listitem; only one of them means dame looked at the account. The log has to be
 * able to say which, because that is the difference between "you were in a
 * category I approved" and "I read your profile and decided".
 *
 * Written through writeRows like every other approval, so the veto is read at
 * the write and a batch whose reply was lost is found and recorded.
 */
export async function applyPlanToActors(
  agent,
  plan,
  actors,
  { by = null } = {},
) {
  const uri = listUri();
  const bot = agent.session?.did;
  if (!uri.startsWith(`at://${bot}/`)) {
    return { ok: false, message: 'That list is not owned by this account.' };
  }

  const rows = await selectAll('decision', {
    select: 'did,band,action,acted_at,undone_at,already_listed',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const byDid = new Map(rows.map((r) => [r.did, r]));

  // Keyed by DID, so one account named twice is written once.
  const resolved = new Map();
  const unknown = [];
  const undone = [];
  for (const a of actors) {
    let did;
    try {
      did = await resolveActor(a);
    } catch {
      unknown.push(a);
      continue;
    }
    const row = byDid.get(did);
    if (!row) {
      unknown.push(a);
      continue;
    }
    // An add that has since come off the list stays done for its own plan,
    // the same as for a band approval.
    if (row.undone_at && !resolved.has(did)) undone.push(a);
    resolved.set(did, row);
  }

  // The veto again, at the write. Approving someone by name does not outrank it.
  const named = [...resolved.values()];
  const banned = named.filter((r) => r.band === 'PROTECTED').length;
  const toWrite = named.filter((r) => r.band !== 'PROTECTED' && !r.acted_at);
  const { added, recorded, failed, rateLimited, already, vetoed, note } =
    await writeRows(agent, plan, toWrite, {
      uri,
      bot,
      via: viaFor('individual', by),
    });

  // As for a band approval: the batch the limit stopped is still pending.
  const remaining = rateLimited
    ? toWrite.length - added - recorded - already - vetoed
    : 0;
  const parts = [
    rateLimited
      ? `Added ${added} by name.${recordedNote(recorded)} Hit the write rate limit. Send "approve ${shortCode(plan.id)} ${actors.join(' ')}" again in an hour for the remaining ${remaining}.`
      : `Added ${added} by name${failed ? `, ${failed} failed` : ''}.${recordedNote(recorded)}${alreadyNote(already)}${note}`,
  ];
  if (banned + vetoed) parts.push(`${banned + vetoed} refused: PROTECTED.`);
  if (unknown.length) parts.push(`Not in this plan: ${unknown.join(', ')}.`);
  if (undone.length) {
    parts.push(
      `This plan added them and they have since come off the list: ${undone.join(', ')}. Block them by name to add them back.`,
    );
  }
  return {
    ok: true,
    added,
    recorded,
    already,
    failed,
    remaining,
    message: parts.join(' '),
  };
}

/**
 * Cost of a set of writes, in the units that actually bind.
 *
 * Two ceilings apply and the tighter one is usually not the one people quote.
 * A create is 3 points against 5,000/hour per account, but it is ALSO one repo
 * event against the relay's 2,600/hour for the whole PDS, shared with every
 * other account on it. Deletes are 1 point and still one event.
 */
export function estimateWrites(n, { kind = 'create' } = {}) {
  if (!n) return 'nothing to write';
  const points = n * (kind === 'create' ? 3 : 1);
  const byPoints = points / 5000;
  const byEvents = n / 2600;
  const hours = Math.max(byPoints, byEvents);
  const mins = Math.round(hours * 60);
  const time =
    mins < 2
      ? 'under a minute'
      : mins < 90
        ? `about ${mins} minutes`
        : `about ${hours.toFixed(1)} hours`;
  return `${n.toLocaleString()} writes, ${points.toLocaleString()} points, ${time}`;
}

/**
 * The newest change to the list, which is what a bare `undo` means.
 *
 * `plan` is the plan behind it when that change put someone on the list and
 * they are still there. When it took someone off, `removed` names them and
 * `plan` is null: undo only takes people off, so it has nothing to reverse,
 * and reaching past the removal to an older add would undo something else.
 * An add already undone is passed over, so undoing again steps back to the
 * change before it.
 *
 * By the order the changes were made in (`acted_seq`, see nextActedSeq in
 * listWrite.js), which a clock stepped back cannot reorder, and the newest
 * one is one row read, not every decision ever written sorted in memory. A
 * row an older writer left unnumbered sorts after the numbered ones.
 *
 * A batch sent but never confirmed (see writeRows) counts as a change in the
 * order it was sent, so its plan is named when it is the newest, and the undo
 * of that plan looks for it on the list.
 *
 * @returns {Promise<{ plan: object|null,
 *   removed: { did: string, planId: string, at: string }|null }>}
 */
export async function lastChange() {
  const [[last], [mark]] = await Promise.all([
    select('decision', {
      select: 'plan_id,did,action,acted_at,acted_seq',
      where: {
        action: 'in.(list_add,list_remove)',
        acted_at: 'not.is.null',
        undone_at: 'is.null',
      },
      order: 'acted_seq.desc.nullslast,acted_at.desc',
      limit: 1,
    }).then((rows) => rows || []),
    select('decision', {
      select: 'plan_id,acted_seq',
      eq: { action: 'list_add' },
      where: {
        acted_at: 'is.null',
        acted_seq: 'not.is.null',
        undone_at: 'is.null',
      },
      order: 'acted_seq.desc',
      limit: 1,
    }).then((rows) => rows || []),
  ]);
  if (mark && !(last?.acted_seq > mark.acted_seq)) {
    return { plan: await planById(mark.plan_id), removed: null };
  }
  if (!last) return { plan: null, removed: null };
  if (last.action === 'list_remove') {
    return {
      plan: null,
      removed: { did: last.did, planId: last.plan_id, at: last.acted_at },
    };
  }
  return { plan: await planById(last.plan_id), removed: null };
}

const planById = async (id) =>
  (await select('plan', { select: PLAN_COLUMNS, eq: { id } }))?.[0] ?? null;

/**
 * The plan a bare "undo" takes back: lastChange's plan, or null when there is
 * none or the newest change took someone off the list. For callers that only
 * need the plan; lastChange also says who a removal took off.
 */
export async function lastActedPlan() {
  return (await lastChange()).plan;
}

/**
 * Up to this many accounts, an undo asks Constellation where each one's
 * listitems are instead of walking the bot's whole repo. "Undo that" after a
 * single block was a hundred sequential pages to find one record.
 */
const LOOKUP_UNDER = 50;

/** A delete of something already gone. Constellation can lag a deletion. */
const ALREADY_GONE = /not ?found|could not (locate|find)/i;

/**
 * Where these accounts' listitems are, as did -> rkeys.
 *
 * `exhaustive` is true only when the repo walk ran to its end, which is the one
 * answer that can say an account missing from it is off the list. Constellation
 * cannot: "none" from it may be an add it has not indexed yet, so the lookup is
 * used only when it finds every account, and the walk is the fallback.
 */
async function listitemsFor(agent, { bot, uri, dids }) {
  if (dids.length <= LOOKUP_UNDER) {
    // No walk per account when Constellation cannot answer: the one walk
    // below covers all of them.
    const found = await Promise.all(
      dids.map((did) =>
        rkeysForWrite(uri, did, { walk: false }).catch(() => null),
      ),
    );
    if (found.every((rkeys) => rkeys?.length)) {
      return {
        byDid: new Map(dids.map((did, i) => [did, found[i]])),
        exhaustive: false,
      };
    }
  }

  const wanted = new Set(dids);
  const byDid = new Map();
  let cursor;
  for (let page = 0; page < 400; page += 1) {
    const res = await agent.com.atproto.repo.listRecords({
      repo: bot,
      collection: 'app.bsky.graph.listitem',
      limit: 100,
      cursor,
    });
    for (const rec of res.data.records || []) {
      const did = rec.value?.subject;
      if (rec.value?.list !== uri || !wanted.has(did)) continue;
      byDid.set(did, [...(byDid.get(did) || []), rec.uri.split('/').pop()]);
    }
    cursor = res.data.cursor;
    if (!cursor || !(res.data.records || []).length) {
      return { byDid, exhaustive: true };
    }
  }
  return { byDid, exhaustive: false };
}

/**
 * Delete listitems, in one applyWrites. That call is all or nothing, so one
 * record already gone fails the lot; the batch is then retried a record at a
 * time, which tolerates it.
 */
async function deleteListitems(agent, bot, rkeys) {
  try {
    await agent.com.atproto.repo.applyWrites({
      repo: bot,
      writes: rkeys.map((rkey) => ({
        $type: 'com.atproto.repo.applyWrites#delete',
        collection: 'app.bsky.graph.listitem',
        rkey,
      })),
    });
  } catch (err) {
    if (!ALREADY_GONE.test(String(err?.message || err))) throw err;
    for (const rkey of rkeys) {
      try {
        await agent.com.atproto.repo.deleteRecord({
          repo: bot,
          collection: 'app.bsky.graph.listitem',
          rkey,
        });
      } catch (one) {
        if (!ALREADY_GONE.test(String(one?.message || one))) throw one;
      }
    }
  }
}

/**
 * Was this add dame choosing one account by name, rather than a category: a
 * typed block, agent mode adding a named account, a restore from the queue,
 * or an approval by name.
 */
const byName = (via) =>
  via === 'command' ||
  via === 'agent' ||
  via === 'portal' ||
  /(^|:)individual$/.test(via || '');

/**
 * Which of these accounts another plan still holds a live add of, as
 * did -> that plan's `approved_via` values.
 */
async function addsElsewhere(plan, dids) {
  const out = new Map();
  for (let i = 0; i < dids.length; i += 50) {
    const rows = await selectAll('decision', {
      select: 'plan_id,did,approved_via',
      eq: { action: 'list_add' },
      where: {
        did: { in: dids.slice(i, i + 50) },
        acted_at: 'not.is.null',
        undone_at: 'is.null',
      },
      order: 'did.asc',
    });
    for (const r of rows) {
      if (r.plan_id === plan.id) continue;
      out.set(r.did, [...(out.get(r.did) || []), r.approved_via]);
    }
  }
  return out;
}

/** Which of these accounts another plan added by name and still holds. */
async function heldByName(plan, dids) {
  const held = await addsElsewhere(plan, dids);
  return new Set(
    [...held].filter(([, vias]) => vias.some(byName)).map(([did]) => did),
  );
}

/**
 * Take a plan's additions back off the list.
 *
 * The decision rows STAY, stamped undone rather than deleted. A log that erases
 * what it undid cannot answer "was I ever on this list", which is a question
 * somebody may reasonably ask after the fact -- and an append-only record that
 * quietly rewrites itself is not a record.
 *
 * The listitem rkey is not stored anywhere, so it is looked up: one
 * Constellation request per account for a handful, one walk of the repo for
 * more. Deletes are 1 point rather than 3, so the cap can be higher than an
 * approval's, but it is still capped and still resumable.
 *
 * AN ACCOUNT ALREADY OFF THE LIST IS CLOSED, NOT RETRIED. Someone taken off by
 * a path that left their decision open (a typed unblock did, for a while) kept
 * this plan "live" forever: every undo found no listitem, removed nothing, and
 * said "1 left, send undo again". When the walk has seen the whole repo, an
 * account it did not find is off the list, and the record says so. When it
 * stopped short of the end, each account it did not reach is asked of
 * Constellation instead.
 *
 * An add this plan sent but never saw confirmed (see writeRows) is looked for
 * too, and if it is on the list it is recorded and taken off with the rest.
 * When another plan holds a live add of that account, it is that plan's to
 * take back: the mark comes off, and the account stays.
 *
 * An account dame also added by name through another plan stays on the list:
 * undoing a batch takes back the batch, not dame's own choice. Only this plan's
 * row is closed. An approval being carried on (continuation.js) stops.
 */
export async function undoPlan(
  agent,
  plan,
  { max = 1000, reason = 'undo' } = {},
) {
  // Nothing more is added to a plan being taken back.
  await stopContinuation(plan.id).catch(() => {});
  const uri = listUri();
  const bot = agent.session?.did;
  if (!uri.startsWith(`at://${bot}/`)) {
    return { ok: false, message: 'That list is not owned by this account.' };
  }

  const rows = await selectAll('decision', {
    select: 'did,band,acted_at,action,approved_via,undone_at',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const open = rows.filter((r) => r.action === 'list_add' && !r.undone_at);
  const nothing = {
    ok: true,
    removed: 0,
    message: 'Nothing from that plan is still on the list.',
  };
  if (!open.length) return nothing;

  const { byDid, exhaustive } = await listitemsFor(agent, {
    bot,
    uri,
    dids: open.map((r) => r.did),
  });
  const found = open.filter((r) => !r.acted_at && byDid.has(r.did));
  const elsewhere = await addsElsewhere(
    plan,
    found.map((r) => r.did),
  );
  const claimed = found.filter((r) => elsewhere.has(r.did));
  if (claimed.length) {
    await upsert(
      'decision',
      claimed.map((r) => unmarked(plan, r)),
    );
    for (const r of claimed) byDid.delete(r.did);
  }
  const landed = found.filter((r) => !elsewhere.has(r.did));
  if (landed.length) {
    await upsert('decision', await stampRows(plan, landed));
  }
  // An unconfirmed add that a walk of the whole repo did not find never
  // reached the list, so its mark comes off: a later approval writes it, and
  // a bare undo steps back past it. Without a whole walk it is left as it is.
  const absent = exhaustive
    ? open.filter((r) => !r.acted_at && !found.includes(r))
    : [];
  if (absent.length) {
    await upsert(
      'decision',
      absent.map((r) => unmarked(plan, r)),
    );
  }
  const live = open.filter((r) => r.acted_at || landed.includes(r));
  if (!live.length) return nothing;

  let alreadyOff = 0;
  const unseen = live.map((r) => r.did).filter((did) => !byDid.has(did));
  if (exhaustive) {
    if (unseen.length) {
      await closeAdds(unseen, 'already off the list');
      alreadyOff = unseen.length;
    }
  } else {
    // The walk stopped before the end of a very long list. Constellation is
    // asked about each account it did not reach, so an undo there finishes
    // instead of answering "N left" forever. rkeysForWrite also holds this
    // process's adds from the last few minutes, which covers the index's lag.
    const off = [];
    for (let i = 0; i < unseen.length; i += 10) {
      const batch = unseen.slice(i, i + 10);
      const rkeys = await Promise.all(
        batch.map((did) =>
          rkeysForWrite(uri, did, { walk: false }).catch(() => null),
        ),
      );
      batch.forEach((did, j) => {
        if (rkeys[j]?.length) byDid.set(did, rkeys[j]);
        else if (rkeys[j]) off.push(did);
      });
    }
    if (off.length) {
      await closeAdds(off, 'already off the list');
      alreadyOff = off.length;
    }
  }

  const held = await heldByName(plan, [...byDid.keys()]);
  if (held.size) {
    await closeAdds([...held], reason, { plan: plan.id });
    for (const did of held) byDid.delete(did);
  }

  // Batched by ACCOUNT, so the copies of one account (two plans added them)
  // come off together and its row is written once: the same key twice in one
  // upsert is an error Postgres refuses the whole batch over.
  const batches = [];
  for (const [did, rkeys] of [...byDid].slice(0, max)) {
    const last = batches[batches.length - 1];
    if (last && last.rkeys.length + rkeys.length <= BATCH) {
      last.dids.push(did);
      last.rkeys.push(...rkeys);
    } else {
      batches.push({ dids: [did], rkeys: [...rkeys] });
    }
  }

  let removed = 0;
  for (const batch of batches) {
    try {
      await deleteListitems(agent, bot, batch.rkeys);
      for (const did of batch.dids) noteUnlisted(uri, did);
      // Every live add of theirs, not only this plan's: every copy came off,
      // including one another plan put there, and that plan's row left open
      // would count them as still on the list.
      await closeAdds(batch.dids, reason);
      removed += batch.dids.length;
    } catch (err) {
      const message = String(err?.message || err);
      if (/rate ?limit/i.test(message)) break;
      throw err;
    }
  }

  const kept = held.size;
  const remaining = live.length - removed - alreadyOff - kept;
  return {
    ok: true,
    removed,
    remaining,
    alreadyOff,
    kept,
    message:
      `Took ${removed} back off the list.` +
      (alreadyOff ? ` ${alreadyOff} had already come off another way.` : '') +
      (kept
        ? ` ${kept === 1 ? '1 stays' : `${kept} stay`} on the list, since you also added them by name.`
        : '') +
      (remaining
        ? ` ${remaining} left, send "undo ${shortCode(plan.id)}" again.`
        : ''),
  };
}

/**
 * What has been done lately, or to one account.
 *
 * The newest `limit` acted rows straight from the database, their plans in one
 * request, and the total as a count. It used to read every decision row ever
 * written, scan participants and all, to show eight.
 */
export async function historyFor(did = null, { limit = 8 } = {}) {
  const eq = did ? { did } : {};
  const [rows, total] = await Promise.all([
    select('decision', {
      select: 'plan_id,did,band,action,acted_at,approved_via,undone_at',
      eq,
      where: { acted_at: 'not.is.null' },
      order: 'acted_at.desc',
      limit,
    }),
    count('decision', { eq, not_null: 'acted_at' }).catch(() => null),
  ]);
  const acted = rows || [];
  const ids = [...new Set(acted.map((r) => r.plan_id))];
  const plans = ids.length
    ? await select('plan', {
        select: 'id,note,approved_bands,created_at',
        where: { id: `in.(${ids.join(',')})` },
      })
    : [];
  const byId = new Map((plans || []).map((p) => [p.id, p]));
  return {
    total: total ?? acted.length,
    rows: acted.map((row) => ({
      ...row,
      plan: byId.get(row.plan_id) ?? null,
      code: shortCode(row.plan_id),
    })),
  };
}

/**
 * What happened to the list in the last `hours`: adds, removals and undos,
 * grouped by plan, newest first. For "what did you do today?".
 *
 * Read from the decision log, so it covers every path that writes -- typed
 * commands, the agent, approvals, watches -- and says which one it was.
 */
export async function activitySince(hours = 24, { now = Date.now() } = {}) {
  const since = new Date(now - hours * 3_600_000).toISOString();
  const [acted, undone] = await Promise.all([
    selectAll('decision', {
      select: 'plan_id,did,action,acted_at,approved_via',
      where: { acted_at: `gte.${since}` },
      order: 'acted_at.desc',
    }),
    selectAll('decision', {
      select: 'plan_id,did,undone_at',
      where: { undone_at: `gte.${since}` },
      order: 'undone_at.desc',
    }),
  ]);
  const byPlan = new Map();
  const entry = (id) => {
    if (!byPlan.has(id)) {
      byPlan.set(id, {
        code: shortCode(id),
        added: 0,
        removed: 0,
        undone: 0,
        via: new Set(),
        at: null,
      });
    }
    return byPlan.get(id);
  };
  for (const r of acted) {
    const e = entry(r.plan_id);
    if (r.action === 'list_remove') e.removed += 1;
    else e.added += 1;
    if (r.approved_via) e.via.add(r.approved_via);
    if (!e.at || r.acted_at > e.at) e.at = r.acted_at;
  }
  for (const r of undone) {
    const e = entry(r.plan_id);
    e.undone += 1;
    if (!e.at || r.undone_at > e.at) e.at = r.undone_at;
  }
  const ids = [...byPlan.keys()];
  const notes = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const rows = await select('plan', {
      select: 'id,note',
      where: { id: `in.(${ids.slice(i, i + 50).join(',')})` },
    }).catch(() => []);
    for (const p of rows || []) notes.set(p.id, p.note);
  }
  const plans = ids
    .map((id) => ({
      ...byPlan.get(id),
      via: [...byPlan.get(id).via],
      note: notes.get(id) ?? null,
    }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    since,
    hours,
    totals: {
      added: plans.reduce((n, p) => n + p.added, 0),
      removed: plans.reduce((n, p) => n + p.removed, 0),
      undone: plans.reduce((n, p) => n + p.undone, 0),
    },
    plans: plans.slice(0, 40),
  };
}
