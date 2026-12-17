// Watching a post: pile-ons run for hours, and the only way to keep up used to be
// sending the same post again (the same triage was asked for three times on
// 2026-09-18).
//
// A watch is a plan that keeps growing. Every few minutes the post's quotes and
// replies are harvested again; anyone new is scored, added to the watch's plan
// with what they wrote, and read by the same two-wave triage as everything else.
// The baseline, everyone already there when the watch started, is a scan of its
// own and never on the watch's plan, so the watch never reads or adds it,
// whatever else labels it. Then, depending on what dame asked for:
//
//   ask   (the default) nothing is added. The hourly digest says what was found
//         and a 👍 adds the hostile ones.
//   auto  ("watch this and block the hostile ones") the accounts both waves call
//         hostile are added as they are found, and the digest says who, with the
//         way to take one back. CONNECTED and NOTABLE accounts are held for a 👍
//         even then: someone your circle follows is never blocked on a model's
//         reading alone.
//
// Likes and reposts are not read: they carry no words to judge. The first scan
// covers them, and "likers" / "unknowns" on the card are the tools for those.
//
// Also here: noticing when one of dame's own posts suddenly draws quotes and
// replies, so the bot can offer a watch before dame has to ask.
//
// On the droplet, the Spacedust stream (services/mod-consumer/src/spacedust.js)
// says what arrived on a post since it was last read, so a quiet post is not
// read from Constellation every time, and an alert is counted from memory.
// Anything that runs without the stream (Vercel, or MOD_STREAM=false) passes
// no `activity` and reads as before.

import crypto from 'node:crypto';

import { ME_DID, APPVIEW } from '../../src/config.js';
import { resolveTarget, TargetError } from '../../src/lib/moderation/target.js';
import { harvestPost } from '../../src/lib/moderation/harvest.js';
import { summarise } from '../../src/lib/moderation/score.js';
import { postWebUrl, planLink } from '../../src/lib/moderation/links.js';
import { select, selectAll, upsert, update } from './modDb.js';
import { listUri, ownerOf } from './listWrite.js';
import {
  proposePlan,
  applyPlanToTriage,
  countDecisions,
  shortCode,
  CLOSE_BANDS,
  HELD_BANDS,
} from './bulkPlan.js';
import { runTriage, evidenceUriFor } from './triage.js';

/** How often a watched post is read again. */
export const WATCH_EVERY_MS = 5 * 60_000;
/** How often a watch with news reports. */
export const DIGEST_EVERY_MS = 60 * 60_000;
/** Engagement worth reading on a watched post. */
const READ_KINDS = ['quote', 'reply', 'threadReply'];
/**
 * The longest a watch goes without reading its post from Constellation, even
 * when the stream says nothing new arrived. The stream has no replay and can
 * drop a link without anyone noticing; this bounds what such a drop costs.
 */
export const FULL_READ_EVERY_MS = 30 * 60_000;

/**
 * Posts being watched, as last read, that the stream must ask about by URI:
 * everyone's but dame's, whose posts it follows already by dame's DID.
 */
let watching = [];
export const watchedUris = () => watching;

const hoursLeft = (w, now) =>
  Math.max(0, Math.round((Date.parse(w.until) - now) / 3_600_000));

/** Live watches, newest first. */
export async function liveWatches({ now = Date.now() } = {}) {
  const rows = await select('watch', {
    select:
      'id,convo_id,uri,plan_id,mode,created_at,until,last_checked_at,last_digest_at,stats',
    is: { stopped_at: 'null' },
    order: 'created_at.desc',
  });
  const live = (rows || []).filter((w) => Date.parse(w.until) > now);
  watching = [
    ...new Set(live.map((w) => w.uri).filter((u) => ownerOf(u) !== ME_DID)),
  ];
  return live;
}

/**
 * Nothing new on this post since the watch last read it, by the stream's
 * account, and the last full read recent enough to trust that. Only when the
 * stream has covered the post without a break since then: a gap, or a post
 * the stream did not ask about yet, means reading it.
 */
export function quietSinceLastRead(watch, activity, { now = Date.now() } = {}) {
  if (!activity) return false;
  const last = Date.parse(watch.last_checked_at ?? '');
  const full = Date.parse(watch.stats?.lastReadAt ?? '');
  if (!Number.isFinite(last) || !Number.isFinite(full)) return false;
  if (now - full >= FULL_READ_EVERY_MS) return false;
  const since = activity.coveredSince(watch.uri);
  if (since === null || since > last) return false;
  return (
    activity.events({ post: watch.uri, kinds: READ_KINDS, sinceMs: now - last })
      .length === 0
  );
}

/**
 * Start watching, or extend and re-mode a watch already running on that post.
 * `code` is the watch's own plan, which holds what the watch adds, so undo
 * and cancel take it. `plan` is the baseline scan on a new watch, and the
 * watch's plan row on one that was running already. `signal` is the turn's,
 * handed to the baseline scan.
 *
 * @returns {Promise<{ watch, plan, code: string|null, extended: boolean }>}
 */
export async function startWatch({
  convoId,
  target,
  hours = 24,
  auto = false,
  now = Date.now(),
  signal,
}) {
  const resolved = await resolveTarget(target);
  // A watch reads a post's quotes and replies. A list's members or a feed's
  // subscribers are not that, and never harvested as if they were.
  if (resolved.collection !== 'app.bsky.feed.post') {
    throw new TargetError('I watch posts, and that is not a post.');
  }
  const until = new Date(now + hours * 3_600_000).toISOString();
  const mode = auto ? 'auto' : 'ask';
  const running = (await liveWatches({ now })).find(
    (w) => w.uri === resolved.uri,
  );
  if (running) {
    await update('watch', { eq: { id: running.id } }, { until, mode });
    const plan = running.plan_id ? await findPlanById(running.plan_id) : null;
    return {
      watch: { ...running, until, mode },
      plan,
      code: running.plan_id ? shortCode(running.plan_id) : null,
      extended: true,
    };
  }
  // The baseline: everyone so far, scored, with what they wrote, as a scan of
  // its own. The watch's plan starts empty and holds only who arrives later,
  // so its adds, its counts and the 👍 on its digest never reach anyone who
  // was already there, even once a triage of the scan labels them.
  const plan = await proposePlan({
    link: resolved.uri,
    kind: 'everyone',
    signal,
  });
  const planId = crypto.randomUUID();
  await upsert('plan', [
    {
      id: planId,
      created_at: new Date(now).toISOString(),
      approved_at: null,
      approved_bands: null,
      totals: { uri: resolved.uri, kind: 'watch' },
      note: `watch of ${resolved.uri}`,
    },
  ]);
  const watch = {
    convo_id: convoId,
    uri: resolved.uri,
    plan_id: planId,
    mode,
    until,
    stats: {
      baseline: plan.total,
      baselinePlan: plan.planId,
      newSinceDigest: 0,
      checks: 0,
    },
  };
  await upsert('watch', [watch]);
  const [row] = await select('watch', {
    select: 'id,convo_id,uri,plan_id,mode,created_at,until,stats',
    eq: { plan_id: planId },
    limit: 1,
  });
  return {
    watch: row || watch,
    plan,
    code: shortCode(planId),
    extended: false,
  };
}

async function findPlanById(id) {
  const rows = await select('plan', {
    select: 'id,created_at,approved_at,approved_bands,totals,note',
    eq: { id },
    limit: 1,
  });
  return rows?.[0] ?? null;
}

/** Stop the watch on this post, or the newest one if no post was named. */
export async function stopWatch({ target = null, now = Date.now() } = {}) {
  const live = await liveWatches({ now });
  let watch = live[0] ?? null;
  if (target) {
    const uri = (await resolveTarget(target).catch(() => null))?.uri;
    watch = live.find((w) => w.uri === uri) ?? null;
  }
  if (!watch) return null;
  await update(
    'watch',
    { eq: { id: watch.id } },
    { stopped_at: new Date(now).toISOString() },
  );
  return watch;
}

/** The reply to "what are you watching". */
export function watchesText(watches, { now = Date.now() } = {}) {
  if (!watches.length) {
    return 'Not watching anything. Send a post with "watch this" to start.';
  }
  return [
    `Watching ${watches.length === 1 ? 'one post' : `${watches.length} posts`}:`,
    ...watches.map(
      (w) =>
        `- ${postWebUrl(w.uri) || w.uri} (${hoursLeft(w, now)}h left, ${w.mode === 'auto' ? 'blocking the hostile ones' : 'asking before adding'})`,
    ),
    '',
    '"stop watching" ends the newest; send the post with it to end that one.',
  ].join('\n');
}

/**
 * Read a watched post again: new quote-posters and repliers join the plan with
 * what they wrote, the triage reads them, and an auto watch adds the hostile.
 *
 * When the stream says nothing new has arrived (quietSinceLastRead), the post
 * is not read from Constellation this time; what is still waiting for a model
 * from earlier checks is read as usual.
 *
 * @param {object} deps { score(dids) -> Map, writeAgent, generate, model, log,
 *   activity } where `activity` is the stream's tracker, or null for none
 * @returns {Promise<{ fresh: number, hostile: number, added: number, held: number, skipped: boolean }>}
 */
export async function checkWatch(watch, deps, { now = Date.now() } = {}) {
  const {
    score,
    writeAgent,
    generate,
    model,
    log = () => {},
    activity = null,
  } = deps;
  const plan = await findPlanById(watch.plan_id);
  if (!plan) return { fresh: 0, hostile: 0, added: 0, held: 0, skipped: false };
  const stats = watch.stats || {};

  const skipped = quietSinceLastRead(watch, activity, { now });
  const harvest = skipped
    ? { participants: [] }
    : await harvestPost(watch.uri, {
        only: READ_KINDS,
        maxPages: 20,
      });
  // Known: on the watch's plan already, or in the baseline scan. A watch
  // started before the baseline had a scan of its own has it on its plan.
  const known = new Set();
  for (const id of [plan.id, stats.baselinePlan].filter(Boolean)) {
    const rows = await selectAll('decision', {
      select: 'did',
      eq: { plan_id: id },
      order: 'did.asc',
    });
    for (const r of rows) known.add(r.did);
  }
  // Never dame, the bot or the watched post's author, whose replies in their
  // own thread are not a pile-on, as a scan leaves them out.
  const skip = new Set([ME_DID, ownerOf(watch.uri), ownerOf(listUri())]);
  const newcomers = harvest.participants.filter(
    (p) => !known.has(p.did) && !skip.has(p.did),
  );

  if (newcomers.length) {
    const scores = await score(newcomers.map((p) => p.did));
    const { rows } = summarise(
      { ...harvest, participants: newcomers },
      scores,
      { excludeSelf: ME_DID },
    );
    await upsert(
      'decision',
      rows.map((r) => ({
        plan_id: plan.id,
        did: r.did,
        band: r.band,
        trust: r.trust ?? null,
        distance: r.distance ?? null,
        vouches: r.vouches ?? null,
        action: null,
        evidence_uri: evidenceUriFor(r),
        engaged: Object.keys(r.engagements || {}),
        already_listed: Boolean(r.alreadyListed),
        blocks_me: Boolean(r.blocksYou),
      })),
    );
  }

  // Triage reads newcomers from earlier checks that no model has labelled
  // yet, oldest first, then this check's. One check reads one wave of model
  // calls, and the rest wait in `unread` for the next. Nobody else on the
  // plan is read, so a check that finds nobody new and has nothing waiting
  // calls no model at all.
  const toRead = [
    ...new Set([...(stats.unread || []), ...newcomers.map((p) => p.did)]),
  ];
  const hostileBefore = await countDecisions(plan, { label: 'hostile' });
  if (toRead.length) {
    await runTriage(plan, {
      generate,
      model,
      log,
      dids: toRead,
      // An auto watch adds what it reads before anyone looks, so each post
      // gets a model call of its own and can sway no label but its own.
      ...(watch.mode === 'auto' ? { perCall: 1 } : {}),
    }).catch((err) =>
      log('Watch triage failed', {
        uri: watch.uri,
        err: String(err?.message || err),
      }),
    );
  }
  const unread = toRead.length ? await stillUnread(plan, toRead) : [];
  const hostileNow = await countDecisions(plan, { label: 'hostile' });
  const hostile = Math.max(0, hostileNow - hostileBefore);

  // A failed add is logged and the check goes on, so what it found is still
  // counted. The rows stay hostile and not acted on, and the next check tries
  // them again.
  let added = 0;
  if (watch.mode === 'auto' && hostileNow && writeAgent) {
    const out = await applyPlanToTriage(writeAgent, plan, 'hostile', {
      by: 'watch',
      skipBands: HELD_BANDS,
    }).catch((err) => {
      log('Watch add failed', {
        uri: watch.uri,
        err: String(err?.message || err),
      });
      return { added: 0 };
    });
    // Each account counts once, when it is recorded: a batch written but not
    // stamped counts at the check that finds it on the list and stamps it.
    added = (out.added || 0) - (out.unstamped || 0) + (out.recorded || 0);
  }
  const held =
    watch.mode === 'auto'
      ? await countDecisions(plan, { label: 'hostile', bands: CLOSE_BANDS })
      : hostileNow;
  // A 👍 on the digest adds only what was labelled by now. The labels of
  // later checks carry later times, so they wait for the next digest.
  const heldAsOf = held ? await newestLabelAt(plan, 'hostile') : null;

  const next = {
    ...stats,
    checks: (stats.checks || 0) + 1,
    newSinceDigest: (stats.newSinceDigest || 0) + newcomers.length,
    hostileSinceDigest: (stats.hostileSinceDigest || 0) + hostile,
    addedSinceDigest: (stats.addedSinceDigest || 0) + added,
    addedTotal: (stats.addedTotal || 0) + added,
    newTotal: (stats.newTotal || 0) + newcomers.length,
    held,
    heldAsOf,
    unread,
    lastReadAt: skipped ? stats.lastReadAt : new Date(now).toISOString(),
    readsSkipped: (stats.readsSkipped || 0) + (skipped ? 1 : 0),
  };
  await update(
    'watch',
    { eq: { id: watch.id } },
    { last_checked_at: new Date(now).toISOString(), stats: next },
  );
  watch.stats = next;
  log('Checked a watched post', {
    uri: watch.uri,
    fresh: newcomers.length,
    hostile,
    added,
    held,
    ...(skipped ? { read: 'skipped: nothing new on the stream' } : {}),
  });
  return { fresh: newcomers.length, hostile, added, held, skipped };
}

/**
 * Which of these accounts have words that no model has labelled yet, in the
 * order given.
 */
async function stillUnread(plan, dids) {
  const rows = await selectAll('decision', {
    select: 'did,evidence_uri,triage',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });
  const open = new Set(
    rows.filter((r) => r.evidence_uri && !r.triage).map((r) => r.did),
  );
  return dids.filter((d) => open.has(d));
}

/** When the newest `label` on the plan was given, as an ISO time, or null. */
async function newestLabelAt(plan, label) {
  const rows = await select('decision', {
    select: 'triage_at',
    eq: { plan_id: plan.id, triage: label },
    // Nulls sort first in a descending order, and a label with no time
    // cannot bound anything.
    where: { triage_at: 'not.is.null' },
    order: 'triage_at.desc',
    limit: 1,
  }).catch(() => []);
  const at = Date.parse(rows?.[0]?.triage_at);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/**
 * The hourly digest for a watch, or null when there is nothing to say.
 * `pending` is the classic command a 👍 runs. Writes nothing: digestSent
 * resets the counters once the digest has gone, so one that fails to send is
 * still due on the next tick and still has its news.
 *
 * @returns {Promise<null | { text: string, pending: string[]|null, describe: string|null }>}
 */
export async function digestFor(
  watch,
  { now = Date.now(), ending = false } = {},
) {
  const s = watch.stats || {};
  const due =
    ending ||
    !watch.last_digest_at ||
    now - Date.parse(watch.last_digest_at) >= DIGEST_EVERY_MS;
  if (!due) return null;
  const news = s.newSinceDigest || s.hostileSinceDigest || s.addedSinceDigest;
  if (!news && !ending) return null;

  const code = shortCode(watch.plan_id);
  const link = postWebUrl(watch.uri) || watch.uri;
  const lines = [];
  if (ending) {
    lines.push(
      `Stopped watching ${link}: ${s.newTotal || 0} new quotes and replies, ${s.addedTotal || 0} added.`,
    );
  } else {
    lines.push(
      `Watching ${link} (${hoursLeft(watch, now)}h left): ${s.newSinceDigest || 0} new quotes and replies since the last update, ${s.hostileSinceDigest || 0} read as hostile.`,
    );
  }
  let pending = null;
  let describe = null;
  if (watch.mode === 'auto' && s.addedSinceDigest) {
    lines.push(
      `Added ${s.addedSinceDigest}. Who: ${planLink(code, { label: 'hostile', state: 'added' })}`,
    );
  }
  if (s.held) {
    lines.push(
      watch.mode === 'auto'
        ? `${s.held} hostile ${s.held === 1 ? 'one is' : 'ones are'} CONNECTED or NOTABLE, so I held ${s.held === 1 ? 'it' : 'them'}: ${planLink(code, { label: 'hostile', state: 'pending' })}`
        : `Read them: ${planLink(code, { label: 'hostile', state: 'pending' })}`,
    );
    // The accounts `held` counts and nothing labelled after them: hostile
    // labels up to the last check, and on an auto watch only the held bands.
    const bands = watch.mode === 'auto' ? ` ${CLOSE_BANDS.join(',')}` : '';
    const asOf = s.heldAsOf ? ` asof=${s.heldAsOf}` : '';
    pending = [`approve ${code} hostile${bands}${asOf}`];
    describe = `add the ${s.held} read as hostile on the watched post (plan ${code})`;
  }
  return {
    text: lines.join('\n'),
    pending,
    describe,
    links: [postWebUrl(watch.uri)],
  };
}

/** Record that a digest went: the next one is about what came after it. */
export async function digestSent(watch, { now = Date.now() } = {}) {
  const stats = {
    ...watch.stats,
    newSinceDigest: 0,
    hostileSinceDigest: 0,
    addedSinceDigest: 0,
  };
  const patch = { last_digest_at: new Date(now).toISOString(), stats };
  await update('watch', { eq: { id: watch.id } }, patch);
  Object.assign(watch, patch);
}

/**
 * Watches whose time is up and that are not closed yet. Each is closed with
 * endWatch once its closing digest has gone, so a digest that fails to send is
 * tried again. liveWatches already leaves them out, so nothing reads them in
 * between.
 */
export async function expiredWatches({ now = Date.now() } = {}) {
  const rows = await select('watch', {
    select: 'id,convo_id,uri,plan_id,mode,until,last_digest_at,stats',
    is: { stopped_at: 'null' },
  });
  return (rows || []).filter((w) => !(Date.parse(w.until) > now));
}

/** Close a watch whose time is up. */
export async function endWatch(watch, { now = Date.now() } = {}) {
  await update(
    'watch',
    { eq: { id: watch.id } },
    { stopped_at: new Date(now).toISOString() },
  );
}

// --- dame's own posts ----------------------------------------------------------

/** New quotes and replies in an hour, on one of dame's posts, worth a message. */
export const ALERT_THRESHOLD = Math.max(
  1,
  Number(process.env.MOD_ALERT_THRESHOLD) || 15,
);
const ALERT_AGAIN_MS = 6 * 3_600_000;
const BASELINE_MS = 60 * 60_000;
/** How far back dame's posts are checked when the AppView is polled. */
const RECENT_MS = 48 * 3_600_000;
/** A poll that hangs would hold the droplet's one job queue with it. */
const FEED_TIMEOUT_MS = 15_000;

const quoted = (uris) => `in.(${uris.map((u) => `"${u}"`).join(',')})`;

/**
 * dame's posts that drew `threshold` quotes and replies in the last hour,
 * counted from the stream: one per record, however many ways it links.
 * Alerted at most once every six hours per post, and never for a post being
 * watched. Null when the stream has not covered the whole hour, for the
 * caller to poll instead.
 *
 * @returns {Promise<null | Array<{ uri: string, growth: number, count: number }>>}
 */
export async function streamAlerts(
  activity,
  { now = Date.now(), threshold = ALERT_THRESHOLD } = {},
) {
  if (!activity || activity.coversMs() < BASELINE_MS) return null;
  const counts = [
    ...activity.byPost({ sinceMs: BASELINE_MS, kinds: READ_KINDS }),
  ]
    .filter(
      ([uri, p]) => ownerOf(uri) === ME_DID && p.records.length >= threshold,
    )
    .map(([uri, p]) => ({
      uri,
      growth: p.records.length,
      count: p.records.length,
    }));
  if (!counts.length) return [];
  const rows =
    (await select('post_alert', {
      select: 'uri,alerted_at',
      where: { uri: quoted(counts.map((c) => c.uri)) },
    }).catch(() => [])) || [];
  const alertedAt = new Map(rows.map((r) => [r.uri, r.alerted_at]));
  const watched = new Set((await liveWatches({ now })).map((w) => w.uri));
  return counts
    .filter((c) => {
      const at = alertedAt.get(c.uri);
      const quietSince = at ? now - Date.parse(at) >= ALERT_AGAIN_MS : true;
      return quietSince && !watched.has(c.uri);
    })
    .sort((a, b) => b.growth - a.growth);
}

/**
 * dame's recent posts that are suddenly drawing quotes and replies.
 *
 * Read from the stream when it has covered the last hour (streamAlerts), and
 * otherwise by polling the AppView as below.
 *
 * Each post's count is kept with when it was taken. A count at least an hour
 * old becomes the new baseline; growth past the threshold since a baseline
 * under an hour old is an alert, at most once every six hours per post, and
 * never for a post already being watched. An alert counts as made once
 * alertSent records it, after it has gone, so one that fails to send is
 * offered again.
 *
 * @returns {Promise<Array<{ uri: string, growth: number, count: number }>>}
 */
export async function ownPostAlerts({
  fetchImpl = (url) =>
    fetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) }),
  now = Date.now(),
  threshold = ALERT_THRESHOLD,
  activity = null,
} = {}) {
  const streamed = await streamAlerts(activity, { now, threshold });
  if (streamed) return streamed;
  const res = await fetchImpl(
    `${APPVIEW}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(ME_DID)}&limit=30&filter=posts_no_replies`,
  );
  if (!res.ok) return [];
  const body = await res.json();
  // Keyed by URI: a post dame reposted is in the feed twice, and would
  // otherwise be alerted on twice.
  const recent = [
    ...new Map(
      (body.feed || [])
        .map((f) => f?.post)
        .filter(
          (p) =>
            p?.author?.did === ME_DID &&
            now - Date.parse(p.indexedAt || p.record?.createdAt || 0) <
              RECENT_MS,
        )
        .map((p) => [p.uri, p]),
    ).values(),
  ];
  if (!recent.length) return [];

  const known = new Map(
    (
      (await select('post_alert', {
        select: 'uri,last_count,last_seen_at,alerted_at',
        where: { uri: quoted(recent.map((p) => p.uri)) },
      }).catch(() => [])) || []
    ).map((r) => [r.uri, r]),
  );
  const watched = new Set((await liveWatches({ now })).map((w) => w.uri));

  const alerts = [];
  const writes = [];
  for (const p of recent) {
    const count = (p.quoteCount || 0) + (p.replyCount || 0);
    const row = known.get(p.uri);
    const age = row?.last_seen_at
      ? now - Date.parse(row.last_seen_at)
      : Infinity;
    if (!row || age >= BASELINE_MS) {
      writes.push({
        uri: p.uri,
        last_count: count,
        last_seen_at: new Date(now).toISOString(),
        alerted_at: row?.alerted_at ?? null,
      });
      continue;
    }
    const growth = count - (row.last_count || 0);
    const quietSince = row.alerted_at
      ? now - Date.parse(row.alerted_at) >= ALERT_AGAIN_MS
      : true;
    if (growth >= threshold && quietSince && !watched.has(p.uri)) {
      alerts.push({ uri: p.uri, growth, count });
    }
  }
  if (writes.length) await upsert('post_alert', writes).catch(() => {});
  return alerts;
}

/** Record that an alert went, so the post is not offered again for a while. */
export async function alertSent({ uri }, { now = Date.now() } = {}) {
  await upsert('post_alert', [
    { uri, alerted_at: new Date(now).toISOString() },
  ]);
}

/** The message for one alert, and what a 👍 does. */
export function alertText({ uri, growth }) {
  return {
    text: `Your post ${postWebUrl(uri) || uri} picked up ${growth} ${growth === 1 ? 'quote or reply' : 'quotes and replies'} in the last hour.`,
    pending: [`watch ${uri}`],
    describe: 'watch it for 24 hours and hold anything hostile for your OK',
    links: [postWebUrl(uri)],
  };
}
