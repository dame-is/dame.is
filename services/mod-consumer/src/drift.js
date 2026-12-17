// Re-score the list against today's graph, and say what moved.
//
// The system's founding argument is that a bulk sweep knows the graph around one
// post at one moment and nothing about how those accounts relate to dame. That
// argument does not stop being true after the sweep. Someone blocked in
// September as a stranger may have three vouches now, and until this existed
// nothing checked: the audit was a thing dame ran by hand, twice ever.
//
// So this runs the audit on a timer and DMs only the DELTAS. A weekly message
// saying "6 accounts on your list are no longer strangers" is a list that
// corrects itself. A weekly message restating 8,543 unchanged rows is a message
// that stops being read, which is the same failure as a batch nobody reviews.
//
// On the droplet rather than a cron because scoring 8,500 accounts is about 600
// AppView requests, and a serverless budget is exactly what turned the
// precompute into a resumable state machine with three bugs in it.

import crypto from 'node:crypto';

import { ME_DID } from '../../../src/config.js';
import { createScorer } from '../../../src/lib/moderation/score.js';
import { loadReference } from '../../../api/_lib/reference.js';
import { listUri } from '../../../api/_lib/listWrite.js';
import { latestAudit } from '../../../api/_lib/queue.js';
import { select, selectAll, update, upsert } from '../../../api/_lib/modDb.js';
import { chunkForDm } from '../../../src/lib/moderation/agent.js';
import { adminUrl, ownLinkFacets } from '../../../src/lib/moderation/links.js';
import { config } from './config.js';
import { logger } from './logger.js';

/** "1 are gone" is the sort of thing that makes a machine sound like a machine. */
const plural = (n, one, many) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Bands that mean "this one is not a stranger any more". */
const NOT_A_STRANGER = new Set([
  'PROTECTED',
  'CONNECTED',
  'PERIPHERAL',
  'NOTABLE',
]);

/** The body recorded for a run that had nothing to say, and sent nothing. */
const NO_DRIFT = 'No drift.';

/**
 * listRecords pages to read before stopping: half a million listitems. A list
 * is re-scored in full up to there, since an account past a cut would never be
 * audited at all, and a cut is logged. This used to stop at 400 pages without
 * saying so.
 */
const MAX_LIST_PAGES = 5000;

/** decision rows asked about per request, so the URL stays short. */
const IN_CHUNK = 50;

/** Every subject currently on the list, read from the repo that owns it. */
async function listMembers(agent) {
  const uri = listUri();
  const owner = /^at:\/\/(did:[^/]+)\//.exec(uri)?.[1];
  const subjects = [];
  let cursor;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const res = await agent.com.atproto.repo.listRecords({
      repo: owner,
      collection: 'app.bsky.graph.listitem',
      limit: 100,
      cursor,
    });
    for (const rec of res.data.records || []) {
      if (rec.value?.list === uri && rec.value?.subject) {
        subjects.push(rec.value.subject);
      }
    }
    cursor = res.data.cursor;
    if (!cursor || !(res.data.records || []).length) {
      return [...new Set(subjects)];
    }
  }
  logger.warn('The re-score read only part of the list', {
    pages: MAX_LIST_PAGES,
    accounts: new Set(subjects).size,
  });
  return [...new Set(subjects)];
}

/**
 * What each account was at the last audit: its band, and whether it was gone
 * (an item with no handle is one the AppView had no profile for).
 *
 * The last one that FINISHED and scored something, of this list: the same
 * question the hub's queue asks, answered by the same function. Runs that
 * scored nothing are skipped (one shadowed a real queue of 495 for hours), and
 * so are runs that never finished. A run writes its row before it scores
 * anything, so one killed partway -- an OOM restart on this box, an AppView
 * error -- used to become the baseline, and the next brief called thousands of
 * accounts "added since the last audit". A drift run's audit is finished once
 * its brief has gone, or once it had nothing to say (maybeRunDrift), so one
 * whose brief was never delivered cannot hide what that brief said.
 */
async function previousBands() {
  const last = await latestAudit();
  if (!last) return new Map();
  const items = await selectAll('audit_item', {
    select: 'did,band,handle',
    eq: { audit_id: last.id },
    order: 'did.asc',
  });
  return new Map(
    items.map((i) => [i.did, { band: i.band, missing: i.handle == null }]),
  );
}

/**
 * The band each of these accounts was added under, from the newest add of it
 * that still stands. A typed add with no score is logged as UNSCORED.
 *
 * Every acted list_add here is a real write: a typed block of someone already
 * listed logs nothing, and a plan's rows flagged already_listed are never the
 * ones it adds. So already_listed needs no reading here, unlike in bluesky-mod,
 * where it marks a typed block that wrote nothing.
 */
async function bandsAtAdd(dids) {
  const out = new Map();
  for (let i = 0; i < dids.length; i += IN_CHUNK) {
    const chunk = dids.slice(i, i + IN_CHUNK);
    const rows = await selectAll('decision', {
      select: 'did,band,acted_at',
      eq: { action: 'list_add' },
      where: {
        did: `in.(${chunk.map((d) => `"${d}"`).join(',')})`,
        acted_at: 'not.is.null',
        undone_at: 'is.null',
      },
      order: 'acted_at.desc,plan_id.asc',
    });
    for (const r of rows) if (!out.has(r.did)) out.set(r.did, r.band);
  }
  return out;
}

/**
 * Score the list, store the audit, and return what changed.
 *
 * The audit is left unfinished, and so is not yet anyone's baseline nor the
 * hub queue's, until maybeRunDrift has delivered its brief.
 *
 * @returns {Promise<{scored:number, drifted:Array, gone:Array, added:number, auditId:string}>}
 */
export async function runDrift(agent) {
  const started = Date.now();
  const members = await listMembers(agent);
  if (!members.length) return { scored: 0, drifted: [], gone: [], added: 0 };

  const { ref, thresholds, takenAt } = await loadReference();
  const scorer = createScorer({ ...ref, thresholds });
  const before = await previousBands();

  const auditId = crypto.randomUUID();
  await upsert('audit', [
    {
      id: auditId,
      list_uri: listUri(),
      started_at: new Date().toISOString(),
      total: members.length,
      scored: 0,
    },
  ]);

  const drifted = [];
  const gone = [];
  let added = 0;
  let scored = 0;

  for (let i = 0; i < members.length; i += 200) {
    const batch = members.slice(i, i + 200);
    const scores = await scorer.score(batch);
    const atAdd = await bandsAtAdd(batch.filter((did) => !before.has(did)));
    const rows = [];
    for (const did of batch) {
      const a = scores.get(did);
      if (!a) continue;
      rows.push({
        audit_id: auditId,
        did,
        handle: a.handle ?? null,
        band: a.band,
        trust: a.trust ?? null,
        vouches: a.vouches ?? null,
        followers: a.followers ?? null,
        protected_reason: a.protectedReason ?? null,
      });

      const prev = before.get(did);
      if (!prev) added += 1;
      // An account with no earlier audit is compared with the band it was
      // added under, so one added as a stranger who is connected by the first
      // audit after is reported, not just counted. One added with no score, or
      // with no record of the add, counts as a stranger.
      const at = prev ? prev.band : atAdd.get(did);
      const was = !at || at === 'UNSCORED' ? 'UNKNOWN' : at;
      if (
        // The one that matters: a stranger who is not one any more.
        (was === 'UNKNOWN' && NOT_A_STRANGER.has(a.band)) ||
        // Or one who has become PROTECTED, from any band. No automated path
        // may add them, so one on the list is always news.
        (a.band === 'PROTECTED' && was !== 'PROTECTED')
      ) {
        drifted.push({
          did,
          handle: a.handle,
          was,
          now: a.band,
          vouches: a.vouches,
        });
      }
      // `missing` means the AppView has no profile: deactivated, taken down, or
      // deleted. Dead weight on a list, and worth saying once, so one already
      // gone at the last audit is left out.
      if (a.missing && !prev?.missing) gone.push({ did, handle: a.handle });
    }
    await upsert('audit_item', rows);
    scored += rows.length;
  }

  await upsert('audit', [
    {
      id: auditId,
      list_uri: listUri(),
      total: members.length,
      scored,
    },
  ]);

  logger.info('Drift audit complete', {
    scored,
    drifted: drifted.length,
    gone: gone.length,
    added,
    snapshot: takenAt,
    ms: Date.now() - started,
  });
  return { scored, drifted, gone, added, auditId };
}

/** The brief, or null when there is nothing worth saying. */
export function renderBrief({ scored, drifted, gone, added }) {
  if (!drifted.length && !gone.length) return null;

  const lines = [
    `Re-scored ${plural(scored, 'account', 'accounts')} on the list.`,
    '',
  ];
  // A member who became PROTECTED is one no path may add, such as someone dame
  // follows. Every one is named, first: the audit that reports one is the
  // baseline after it, so a name cut here is never given.
  const nowProtected = drifted.filter((d) => d.now === 'PROTECTED');
  const strangers = drifted
    .filter((d) => d.now !== 'PROTECTED')
    .sort((a, b) => (b.vouches ?? 0) - (a.vouches ?? 0));
  const vouches = (d) => plural(d.vouches ?? 0, 'vouch', 'vouches');
  if (nowProtected.length) {
    lines.push(
      `${plural(nowProtected.length, 'account on the list is', 'accounts on the list are')} now PROTECTED:`,
      ...nowProtected.map(
        (d) =>
          `  @${d.handle ?? d.did} is now PROTECTED${d.was ? `, was ${d.was}` : ''}, ${vouches(d)}`,
      ),
      '',
    );
  }
  // The strangers who moved are cut to the twelve with the most vouches.
  if (strangers.length) {
    lines.push(
      `${plural(strangers.length, 'account is', 'accounts are')} no longer a stranger:`,
      ...strangers
        .slice(0, 12)
        .map((d) => `  @${d.handle ?? d.did} is now ${d.now}, ${vouches(d)}`),
    );
    if (strangers.length > 12) {
      lines.push(`  and ${strangers.length - 12} more`);
    }
    lines.push('');
  }
  if (gone.length) {
    lines.push(
      `${plural(gone.length, 'account is', 'accounts are')} gone: deactivated, taken down, or deleted.`,
      '',
    );
  }
  if (added) {
    lines.push(
      `${plural(added, 'account', 'accounts')} added since the last audit.`,
      '',
    );
  }
  // The queue, linked. This used to name an "Audit" tab the hub no longer has.
  lines.push(`Work through them: ${adminUrl({ tab: 'queue' })}`);
  return lines.join('\n');
}

/**
 * How far ahead of the clock a stored time may be before it is taken for one
 * written while the clock ran fast.
 */
const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Move back the times stored while the clock ran fast. Left alone, a brief
 * dated a year ahead holds off every run for that year, and an audit dated
 * ahead stays the baseline (and the hub queue's audit) over every audit after
 * it.
 *
 * A brief's time says when the last run was, and one dated ahead cannot say,
 * so it is dated to make the next run due. Audits dated ahead are the newest
 * there are, so they are dated just before now, keeping their order.
 */
async function moveBackTimesAhead(dueAfter) {
  const now = Date.now();
  const ahead = `gt.${new Date(now + CLOCK_SKEW_MS).toISOString()}`;
  const [briefs, audits] = await Promise.all([
    selectAll('brief', {
      select: 'id,for_date',
      where: { for_date: ahead },
      order: 'for_date.asc,id.asc',
    }),
    selectAll('audit', {
      select: 'id,started_at',
      where: { started_at: ahead },
      order: 'started_at.asc,id.asc',
    }),
  ]);
  const newest = briefs.at(-1)?.for_date ?? audits.at(-1)?.started_at;
  if (!newest) return;
  logger.warn('Drift records were dated ahead of the clock; moved them back', {
    aheadHours: Number(((Date.parse(newest) - now) / 3_600_000).toFixed(1)),
    briefs: briefs.length,
    audits: audits.length,
  });
  // update() matches on eq alone, so each row is put right by its id.
  for (const { id } of briefs) {
    await update(
      'brief',
      { eq: { id } },
      { for_date: new Date(now - dueAfter).toISOString() },
    );
  }
  for (const [i, { id }] of audits.entries()) {
    await update(
      'audit',
      { eq: { id } },
      { started_at: new Date(now - audits.length + i).toISOString() },
    );
  }
}

/**
 * Send a recorded brief, then finish its audit and stamp the brief sent. A
 * send that throws leaves both for the next check to try again; one that
 * fails partway sends the earlier parts a second time then. The audit is
 * finished before the brief is stamped, so a failure between the two sends
 * the brief again rather than leaving a sent brief whose audit never becomes
 * the baseline, which would report the same accounts again next week.
 *
 * The convo's numbered menu is cleared first, as the DM loop does before a
 * reply that offers none, so a "1" typed after the brief cannot run an option
 * offered before it.
 */
async function deliver(chat, convoId, brief) {
  await upsert('dm_choice', [
    { convo_id: convoId, options: [], created_at: new Date().toISOString() },
  ]).catch(() => {});
  for (const chunk of chunkForDm(brief.body)) {
    // Facets for the hub link only; ownLinkFacets matches nothing else.
    const facets = ownLinkFacets(chunk);
    await chat.chat.bsky.convo.sendMessage({
      convoId,
      message: facets.length ? { text: chunk, facets } : { text: chunk },
    });
  }
  await finishAudit(brief.id);
  await upsert('brief', [{ ...brief, sent_at: new Date().toISOString() }]);
  return brief.body;
}

/** Make an audit the baseline for the next one, and the hub queue's. */
async function finishAudit(auditId) {
  await update(
    'audit',
    { eq: { id: auditId } },
    { finished_at: new Date().toISOString() },
  );
}

/**
 * Run if it is due, and tell dame if anything moved.
 *
 * Silence is the correct output most weeks. A brief that arrives every week
 * saying nothing changed is one that stops being read.
 *
 * A brief is recorded under its audit's id before it is sent, and stamped
 * sent once every part has gone. Until then each check tries it again, and its
 * audit stays out of the baseline, so a run that falls due meanwhile compares
 * with the audit before it and finds the same things. It used to be stamped
 * sent, and its audit finished, before anything was sent, so a send that
 * failed lost the brief for good.
 */
export async function maybeRunDrift(agent, chat, convoId) {
  // Nowhere to send it: wait for the next check rather than spend the week's
  // run on a brief nobody receives.
  if (!convoId) return null;
  const dueAfter = config.driftEveryHours * 3600_000;
  await moveBackTimesAhead(dueAfter);
  // Not caught: a failed read used to count as "never ran", which started a
  // full re-score at every hourly check while the read kept failing.
  const [latest] = await select('brief', {
    select: 'id,for_date,body,sent_at',
    order: 'for_date.desc',
    limit: 1,
  });
  // `for_date` is written as the moment of the run. The live column is a
  // `date`, so it reads back as that day, and the next run is due a week
  // from the start of it, as it always was.
  const last = latest?.for_date ? Date.parse(latest.for_date) : 0;
  if (Date.now() - last < dueAfter) {
    if (latest && !latest.sent_at && latest.body !== NO_DRIFT) {
      return deliver(chat, convoId, latest);
    }
    return null;
  }

  const result = await runDrift(agent);
  const body = renderBrief(result);
  const brief = {
    id: result.auditId ?? crypto.randomUUID(),
    for_date: new Date().toISOString(),
    body: body ?? NO_DRIFT,
    sent_at: null,
  };
  await upsert('brief', [brief]);

  if (!body) {
    if (result.auditId) await finishAudit(result.auditId);
    return null;
  }
  return deliver(chat, convoId, brief);
}

/** The conversation to send a brief into: dame's, or none. */
export async function ownerConvo(chat) {
  try {
    const res = await chat.chat.bsky.convo.getConvoForMembers({
      members: [ME_DID],
    });
    return res.data.convo?.id ?? null;
  } catch {
    return null;
  }
}
