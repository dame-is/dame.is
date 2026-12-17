// The moderation analyst, on a droplet.
//
// Two loops feeding one answering path:
//
//   1. Jetstream — dame's own app.bsky.feed.post creates, filtered at the
//      transport to dame's DID. Sub-second. Answers in the public thread. The
//      same subscription carries dame's new follows and list items, which are
//      protected at once (ownerGraph.js) and need no queue.
//   2. chat.bsky.convo.getLog on a 2s poll — the ONLY option for DMs. There is
//      no push: the three protocol subscriptions are subscribeRepos,
//      subscribeLabels and chat.bsky.moderation.subscribeModEvents (private,
//      Ozone-only), and chat.bsky.* conversations are not repository records at
//      all. They live in the chat service (did:web:api.bsky.chat) with separate
//      storage, so they never enter a repo, never hit the firehose, and never
//      hit Jetstream. This is settled; it is not worth re-investigating.
//
// Both call `answer()` from src/lib/moderation/agent.js. The DM pass is the
// same module api/mod-agent.js runs, so the droplet and the fallback cannot
// drift apart.
//
// Also Spacedust (spacedust.js): replies and quotes aimed at dame's posts and
// at watched posts, held in memory (ownerActivity.js) for the alerts and
// watches to read. Nothing is written or answered from it directly.
//
// ONE JOB AT A TIME. Every answer is a 5-20s model call that holds a ~73k-row
// reference in memory, and this box has 512 MB with three other services on it.
// Serialising also means a burst of triggers cannot open eight concurrent
// harvests against the AppView.

import { generateText } from 'ai';

import { ME_DID } from '../../../src/config.js';
import { classify } from '../../../src/lib/moderation/trigger.js';
import {
  answer,
  chunkForPost,
  ancestorsOf,
  threadHistoryFrom,
  DEFAULT_MODEL,
} from '../../../src/lib/moderation/agent.js';
import {
  createAtmosphereClient,
  loadAtmosphereTools,
} from '../../../src/lib/moderation/mcp.js';
import { loadReference, makeIo } from '../../../api/_lib/reference.js';
import { loadAgentConfig } from '../../../api/_lib/agentConfig.js';
import { runDmPass, runContinuation } from '../../../api/_lib/dmLoop.js';
import { stopWrites } from '../../../api/_lib/bulkPlan.js';
import { watchedUris } from '../../../api/_lib/watch.js';
import {
  JUDGE_MODEL,
  CHECK_MODEL,
  ESCALATION_MODEL,
} from '../../../api/_lib/tiers.js';
import { botAgent, chatView } from '../../../api/_lib/botAgent.js';
import { upsert } from '../../../api/_lib/modDb.js';

import { config, assertConfig } from './config.js';
import { logger } from './logger.js';
import { loadState, setCursor, hasAnswered, markAnswered } from './state.js';
import { connectJetstream } from './jetstream.js';
import { connectSpacedust } from './spacedust.js';
import { createActivity } from './ownerActivity.js';
import { ownerGraphHandler, OWNER_GRAPH_COLLECTIONS } from './ownerGraph.js';
import { replyInThread } from './publicReply.js';
import { maybeRunDrift, ownerConvo } from './drift.js';
import { tickWatches, tickAlerts } from './watching.js';
import { isAuthError, createReconnector } from './session.js';

const model = process.env.MOD_AGENT_MODEL || DEFAULT_MODEL;

let agent = null;
let chat = null;
let botDid = null;

// --- counters ----------------------------------------------------------------
const stats = {
  events: 0,
  triggers: 0,
  publicAnswers: 0,
  dmAnswers: 0,
  errors: 0,
};

// --- the reference, held only while it is being used -------------------------
// 73k vouch rows is the largest thing this process ever holds. Keeping it
// forever to answer a question every few days is the wrong trade on a 512 MB
// box; reloading it is ~74 paged requests, which is seconds, once.
let cached = null;
let idleTimer = null;

function releaseLater() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!cached) return;
    cached = null;
    logger.info('Released the reference snapshot', {
      heap_mb: (process.memoryUsage().heapUsed / 1048576).toFixed(1),
    });
  }, config.referenceIdleMs);
  if (idleTimer.unref) idleTimer.unref();
}

async function reference() {
  if (cached && Date.now() - cached.loadedAt < config.referenceTtlMs) {
    releaseLater();
    return cached;
  }
  const started = Date.now();
  const { ref, takenAt } = await loadReference();
  cached = {
    ref,
    takenAt,
    io: makeIo({ ref, takenAt, pulseBudgetMs: config.pulseBudgetMs }),
    loadedAt: Date.now(),
  };
  logger.info('Loaded the reference snapshot', {
    snapshot: takenAt,
    scored: ref.vouches.size,
    circle: ref.circle.size,
    ms: Date.now() - started,
  });
  releaseLater();
  return cached;
}

// --- the Atmosphere toolset, refreshed on a long TTL -------------------------
// Unlike the reference this is small — 38 schemas, no rows — so it is held
// rather than released, and refetched only in case aturi.to publishes something
// new. A failure here is not fatal: the gate's own tools answer every scoring
// question on their own.
//
// A FAILED LOAD IS REMEMBERED TOO. Only a non-empty list used to count as
// loaded, so while aturi.to was down every 2s DM poll asked again, waited up to
// 20s on a request that was going to fail, and logged that it had -- on the box
// whose original outage was a log that would not stop growing.
const ATMOSPHERE_RETRY_MS = 5 * 60_000;
let atmoTools = {};
let atmoNextAt = 0;

async function atmosphereTools() {
  if (!config.atmosphere) return {};
  if (Date.now() < atmoNextAt) return atmoTools;
  atmoTools = await loadAtmosphereTools({
    client: createAtmosphereClient({ url: config.atmosphereUrl }),
    log: (msg, fields) => logger.info(msg, fields),
  });
  atmoNextAt =
    Date.now() +
    (Object.keys(atmoTools).length
      ? config.atmosphereTtlMs
      : ATMOSPHERE_RETRY_MS);
  return atmoTools;
}

// --- the session, and getting it back -------------------------------------------
/**
 * Log in (resuming the stored session where possible) and swap the result in.
 * Everything reads `agent` and `chat` when it runs, so the next job uses it.
 */
async function connect() {
  // Only once this session is in use: a stale stored session expiring inside
  // botAgent's own resume is handled there, by logging in.
  let inUse = false;
  const session = await botAgent({
    onExpired: () => {
      if (inUse) reconnector.reconnect('the session expired');
    },
  });
  inUse = true;
  agent = session.agent;
  chat = chatView(agent);
  botDid = agent.session?.did;
  return session;
}

const reconnector = createReconnector({
  connect,
  log: (level, msg, fields) => logger[level](msg, fields),
});

/** The reconnector's schedule (session.js), for the first connect. */
const BOOT_FIRST_WAIT_MS = 30_000;
const BOOT_MAX_WAIT_MS = 15 * 60_000;

/**
 * The first connect, retried in this process after any failure. Exiting would
 * hand the retry to systemd, which restarts in 10 seconds, and with a revoked
 * app password every restart spends a createSession, which is capped at 30 per
 * 5 minutes and 300 a day.
 */
async function connectAtBoot() {
  for (let failures = 1; ; failures += 1) {
    try {
      return await connect();
    } catch (err) {
      const waitMs = Math.min(
        BOOT_MAX_WAIT_MS,
        BOOT_FIRST_WAIT_MS * 2 ** (failures - 1),
      );
      logger.error('Could not log in as the moderator; trying again', {
        err: String(err?.message || err),
        retryInS: Math.round(waitMs / 1000),
      });
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

// --- one job at a time -------------------------------------------------------
let chain = Promise.resolve();
let pending = 0;

function enqueue(label, job) {
  pending += 1;
  chain = chain
    .then(async () => {
      try {
        await job();
      } catch (err) {
        stats.errors += 1;
        logger.error('Job failed', { label, err });
        // A dead session fails every job the same way until someone logs in
        // again, so the first one to notice asks for that.
        if (isAuthError(err)) {
          reconnector.reconnect(`${label}: ${String(err?.message || err)}`);
        }
      } finally {
        pending -= 1;
      }
    })
    // The count is already settled in `finally`. Taking one off here as well,
    // when the catch block itself threw, sent it below zero, and then quiet()
    // was never true again and drift, watches and alerts stopped for good.
    // This only keeps one bad job from breaking the chain for every job after.
    .catch(() => {});
  return chain;
}

// --- the public path ---------------------------------------------------------

/**
 * What the model is asked.
 *
 * dame's own text, plus the subject when it came from the thread rather than
 * from a pasted link — otherwise "check this" names nothing the analyst can
 * look up. The added line is derived by us from the record, not copied from
 * anyone's writing, so it is not untrusted input.
 */
function composeMessage(t) {
  if (!t.target || t.targetSource === 'link') return t.text;
  const verb = t.targetSource === 'quote' ? 'quoting' : 'replying to';
  // "they", not "dame". The asker is whoever is on the roster, and naming the
  // wrong person in the one line the model is told to trust is a cheap way to
  // get a confidently wrong answer about whose post this is.
  return `${t.text}\n\n[The post they are ${verb}: ${t.target}]`;
}

async function readThreadHistory(t) {
  if (!t.isFollowUp) return [];
  try {
    const res = await agent.app.bsky.feed.getPostThread({
      uri: t.uri,
      depth: 0,
      parentHeight: 20,
    });
    return threadHistoryFrom(ancestorsOf(res.data.thread), {
      // The ASKER, not the owner. With a roster these differ, and labelling a
      // guest's own posts as somebody else's turns their follow-up into a
      // conversation the model thinks it was watching rather than having.
      selfDid: t.author ?? config.ownerDid,
      botDid,
    });
  } catch (err) {
    // A thread we cannot read is still a question we can answer, just without
    // context. Better a reply that misses the reference than silence.
    logger.warn('Could not read the thread for history', { err: err.message });
    return [];
  }
}

async function answerPublicly(t) {
  const { io } = await reference();
  const [history, extraTools, config] = await Promise.all([
    readThreadHistory(t),
    atmosphereTools(),
    loadAgentConfig(),
  ]);

  const activeModel = config?.model || model;
  const limits = config?.limits || {};
  const reply = await answer({
    generate: generateText,
    message: composeMessage(t),
    io,
    history,
    model: activeModel,
    surface: 'post',
    extraTools,
    voice: config?.style,
    guidance: config?.guidance,
    maxSteps: limits.maxSteps,
    reviewRows: limits.reviewRows,
  });

  const text = reply.text || 'No answer produced.';
  const chunks = chunkForPost(text);
  const posted = await replyInThread(agent, t.reply, chunks);

  await upsert('llm_usage', [
    {
      kind: 'post',
      model: activeModel,
      input_tokens: reply.usage?.inputTokens ?? null,
      output_tokens: reply.usage?.outputTokens ?? null,
    },
  ]).catch((err) => logger.warn('Could not record llm usage', { err }));

  stats.publicAnswers += 1;
  logger.info('Answered publicly', {
    trigger: t.uri,
    target: t.target ?? '(follow-up)',
    posts: posted.length || chunks.length,
    steps: reply.steps,
  });
}

function onEvent(event) {
  stats.events += 1;
  if (event.time_us) setCursor(event.time_us);

  const t = classify(event, {
    ownerDid: config.ownerDid,
    botDid,
    answers: config.roster.answers,
  });
  if (!t.trigger) {
    logger.trace('Not a trigger', { reason: t.reason });
    return;
  }
  if (!config.publicReplies) {
    logger.info('Public replies are off; ignoring a mention', { uri: t.uri });
    return;
  }
  // Marked BEFORE the answer, not after. Jetstream replays from a cursor and
  // this consumer recycles its connection on a timer, so the same trigger
  // arrives again as a matter of course. One duplicate public reply under
  // someone else's thread is worse than one missed answer dame can see is
  // missing and simply ask again.
  if (hasAnswered(t.uri)) {
    logger.debug('Already answered', { uri: t.uri });
    return;
  }
  // Not in a dry run: a rehearsal must not leave a real trigger marked as
  // handled, or turning DRY_RUN off would skip the very posts it just showed
  // you. A dry run re-logging the same trigger on reconnect is the cheaper
  // annoyance.
  if (!config.dryRun) markAnswered(t.uri);

  stats.triggers += 1;
  logger.info('Trigger', {
    uri: t.uri,
    target: t.target ?? '(none)',
    source: t.targetSource ?? '-',
    followUp: t.isFollowUp,
  });
  enqueue('public', () => answerPublicly(t));
}

// --- the DM path -------------------------------------------------------------
let dmTimer = null;
/** When dame last sent something. The slow loops wait for a quiet minute. */
let lastDmAt = 0;

async function pollDms() {
  const res = await runDmPass({
    chat,
    writeAgent: agent,
    // Lazy on purpose. A poll that finds nothing is almost every poll, and
    // loading the snapshot on each one would both waste the read and keep the
    // idle timer below from ever firing — so the memory this is all arranged
    // to release would never be released.
    getIo: async () => (await reference()).io,
    extraTools: await atmosphereTools(),
    model,
    botDid,
    // PASSED, not left to the default. runDmPass can build a roster from the
    // environment on its own, and it would build an identical one here -- but
    // then this process would hold two rosters constructed independently, and
    // the next change to how config builds one would move the public boundary
    // while the DM boundary quietly kept the old answer. That is the drift
    // senders.js exists to prevent, and it is not prevented by a module if the
    // callers each make their own.
    roster: config.roster,
    mode: config.dmMode,
    operatorModel: config.operatorModel,
    // Bursts of quiet blocks are summarised once they go quiet, which only a
    // process that keeps polling can wait for.
    persistent: true,
    // An approval past its cap goes on by itself (scheduleContinuations)
    // rather than asking for "continue".
    carryOn: true,
    log: (msg, fields) => logger.info(msg, fields),
  });
  if (res.answered) {
    stats.dmAnswers += res.answered;
    lastDmAt = Date.now();
  }
}

function scheduleDmPoll() {
  dmTimer = setInterval(() => {
    // Skipped while anything is queued or in flight. The poll exists to notice
    // a new message quickly, and noticing it 2s into a 15s answer changes
    // nothing — while stacking 8 polls behind that answer would then fire them
    // back to back against the chat service.
    if (pending > 0 || shuttingDown) return;
    enqueue('dm', pollDms);
  }, config.dmPollMs);
  if (dmTimer.unref) dmTimer.unref();
}

// --- approvals carrying on by themselves -------------------------------------
let carryTimer = null;
/** How often to look for the next batch of a big approval. */
const CARRY_EVERY_MS = 15_000;
/**
 * How long to leave it after a look that failed, so a database that cannot
 * answer (or has no continuation table yet) is one line in the journal every
 * ten minutes rather than four a minute.
 */
const CARRY_AFTER_FAILURE_MS = 10 * 60_000;
let carryPausedUntil = 0;

/**
 * One batch at a time, and only with nothing else queued, so DMs come first.
 * Not held for a quiet minute: dame asked for this and is waiting on it.
 */
function scheduleContinuations() {
  carryTimer = setInterval(() => {
    if (pending > 0 || shuttingDown || Date.now() < carryPausedUntil) return;
    enqueue('continue', async () => {
      try {
        await runContinuation({
          chat,
          writeAgent: agent,
          log: (msg, fields) => logger.info(msg, fields),
        });
      } catch (err) {
        carryPausedUntil = Date.now() + CARRY_AFTER_FAILURE_MS;
        throw err;
      }
    });
  }, CARRY_EVERY_MS);
  if (carryTimer.unref) carryTimer.unref();
}

// --- the slow jobs wait for a quiet minute ------------------------------------
const QUIET_FOR_MS = 60_000;

/**
 * Nothing queued, and nothing from dame for a minute. Anything long waits for
 * this, because while it runs the DM poll skips itself, and an evening of
 * "block" must not sit behind a harvest or a re-score.
 */
const quiet = () =>
  pending === 0 && !shuttingDown && Date.now() - lastDmAt >= QUIET_FOR_MS;

// --- the weekly re-score -----------------------------------------------------
let driftTimer = null;

function scheduleDrift() {
  if (!config.driftEveryHours) {
    logger.info('Drift audits are off');
    return;
  }
  const tick = () => {
    // Queued like everything else, so a re-score of 8,500 accounts cannot run
    // alongside a model call on a 512 MB box. And only once the DMs are quiet:
    // it is minutes of AppView calls, and the DM poll waits for all of them.
    if (!quiet()) return;
    enqueue('drift', async () => {
      const convoId = await ownerConvo(chat);
      const body = await maybeRunDrift(agent, chat, convoId);
      if (body) logger.info('Sent a drift brief');
    });
  };
  driftTimer = setInterval(tick, config.driftCheckMs);
  if (driftTimer.unref) driftTimer.unref();
}

// --- watched posts, and dame's own posts taking off ---------------------------
let watchTimer = null;
let alertTimer = null;

function scheduleWatching() {
  if (config.watchEveryMs > 0) {
    watchTimer = setInterval(() => {
      if (!quiet()) return;
      // A watch started or ended changes which posts the stream asks for, so
      // it is told once the watches have been read.
      enqueue('watch', () =>
        tickWatches({
          chat,
          agent,
          reference,
          model,
          everyMs: config.watchEveryMs,
          log: (msg, fields) => logger.info(msg, fields),
          activity,
        }).finally(() => dust?.refresh()),
      );
    }, config.watchEveryMs);
    if (watchTimer.unref) watchTimer.unref();
  }
  if (config.alertEveryMs > 0) {
    alertTimer = setInterval(() => {
      if (!quiet()) return;
      enqueue('alerts', () =>
        tickAlerts({
          chat,
          convoFor: () => ownerConvo(chat),
          log: (msg, fields) => logger.info(msg, fields),
          activity,
        }),
      );
    }, config.alertEveryMs);
    if (alertTimer.unref) alertTimer.unref();
  }
}

// --- stats -------------------------------------------------------------------
function logStats() {
  logger.info('stats', {
    ...stats,
    reference: cached ? 'held' : 'released',
    ...(activity ? { streamed: activity.size() } : {}),
    queued: pending,
    rss_mb: (process.memoryUsage().rss / 1048576).toFixed(1),
    heap_mb: (process.memoryUsage().heapUsed / 1048576).toFixed(1),
  });
}

// --- start -------------------------------------------------------------------
let stream = null;
let statsTimer = null;
let shuttingDown = false;
/** The Spacedust connection, and what it has heard, while the stream is on. */
let dust = null;
let activity = null;

async function start() {
  // Inside start(), not at module scope, so a missing environment variable is
  // one readable line in the journal instead of an ESM stack trace.
  assertConfig();
  loadState();

  const session = await connectAtBoot();
  logger.info('Moderator session ready', {
    did: botDid,
    handle: agent.session?.handle,
    via: session.via,
  });

  if (botDid === config.ownerDid) {
    // The bot answering itself is a loop with a credit card attached.
    throw new Error(
      'MOD_IDENTIFIER and MOD_OWNER_DID are the same account — the bot would answer its own posts',
    );
  }

  // Probe the chat service once at boot rather than discovering at 3am that the
  // app password was created without "Allow access to your direct messages".
  // That failure is silent by design: a plain app password is simply excluded
  // from chat.bsky.*, so the loop finds nothing and reports success forever.
  try {
    await chat.chat.bsky.convo.getLog({});
    logger.info('Chat access confirmed');
  } catch (err) {
    logger.error(
      'Chat access FAILED — the app password is probably missing DM access. ' +
        'Bluesky: Settings -> Privacy and Security -> App Passwords, with ' +
        '"Allow access to your direct messages" ticked. The DM loop will find nothing.',
      { err: err.message },
    );
  }

  // A dry run never posts or DMs. The DM loop, carrying approvals on, the
  // re-score, watches and alerts all send DMs or write to the list, so they
  // stay off, and so does the stream only watches and alerts read. Public
  // mentions are still read and answered into the log (publicReply.js).
  if (config.dryRun) {
    logger.info(
      'DRY_RUN: DMs, carrying approvals on, the re-score, watches, alerts and the Spacedust stream are off',
    );
  } else {
    if (config.stream) {
      activity = createActivity({ coveredFromStart: false, ownerDid: ME_DID });
      dust = connectSpacedust({
        subjectDids: [ME_DID],
        subjects: watchedUris,
        onLink: (msg) => activity.record(msg),
        // No replay: what was said while the socket was down is not known, so
        // the tracker counts its window from when the stream came back.
        onOpen: (subjects) => activity.opened(subjects),
        onDown: () => activity.closed(),
      });
    }
    scheduleDmPoll();
    scheduleContinuations();
    scheduleDrift();
    scheduleWatching();
  }

  const protect = ownerGraphHandler({
    ownerDid: ME_DID,
    // The held reference has the old protected set; the next use reloads it.
    // The write path's veto reads the table itself, so it needs nothing.
    onProtect: () => {
      cached = null;
    },
    log: (msg, fields) => logger.info(msg, fields),
  });
  stream = connectJetstream({
    // The roster, whose posts may be answered, and dame, whose follows and
    // curation lists PROTECTED is built from (the snapshot reads ME_DID).
    // classify() checks the author again, so adding ME_DID here when it is
    // not on the roster answers nothing new.
    dids: [...new Set([...config.roster.all, ME_DID])],
    collections: ['app.bsky.feed.post', ...OWNER_GRAPH_COLLECTIONS],
    // Started first, so a public trigger that throws cannot stop it.
    onEvent: (event) => {
      const protecting = protect(event).catch((err) =>
        logger.error('Could not protect a new follow or list member', {
          err: String(err?.message || err),
        }),
      );
      onEvent(event);
      return protecting;
    },
  });

  if (config.statsIntervalMs > 0) {
    statsTimer = setInterval(logStats, config.statsIntervalMs);
    if (statsTimer.unref) statsTimer.unref();
  }

  // Warm the tool list at boot so the first question does not pay for it, and
  // so a misconfigured URL shows up now rather than mid-answer.
  await atmosphereTools();

  logger.info('Consumer started', {
    owner: config.ownerDid,
    answering: config.roster.all.length,
    writers: config.roster.allWriters.length,
    atmosphere: config.atmosphere ? Object.keys(atmoTools).length : 'off',
    dmPollMs: config.dmPollMs,
    publicReplies: config.publicReplies,
    driftEveryHours: config.driftEveryHours,
    dryRun: config.dryRun,
    model,
    dmMode: config.dmMode,
    ...(config.dmMode === 'agent'
      ? { operatorModel: config.operatorModel || '(same as analyst)' }
      : {}),
    // The other tiers. Triage uses the judge and the escalation model in
    // classic mode too, so these are logged whatever the DM mode is.
    judge: JUDGE_MODEL,
    check: CHECK_MODEL,
    escalation: ESCALATION_MODEL,
    watchEveryMs: config.watchEveryMs,
    alertEveryMs: config.alertEveryMs,
    stream: dust ? config.spacedustHost : 'off',
    logLevel: logger.level,
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  // No new approval batch starts; one already sent can finish and be
  // recorded within the wait below.
  stopWrites();
  logger.info('Shutting down', { signal });
  if (dmTimer) clearInterval(dmTimer);
  if (carryTimer) clearInterval(carryTimer);
  if (driftTimer) clearInterval(driftTimer);
  if (watchTimer) clearInterval(watchTimer);
  if (alertTimer) clearInterval(alertTimer);
  if (statsTimer) clearInterval(statsTimer);
  stream?.close();
  dust?.close();
  // Let an in-flight answer finish rather than killing it mid-thread and
  // leaving half a reply posted. systemd gives 60s (TimeoutStopSec).
  await Promise.race([chain, new Promise((r) => setTimeout(r, 45_000))]);
  logStats();
  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  stats.errors += 1;
  logger.error('uncaughtException', { err });
});
process.on('unhandledRejection', (err) => {
  stats.errors += 1;
  logger.error('unhandledRejection', { err });
});

start().catch((err) => {
  logger.error('Failed to start', { err });
  process.exit(1);
});
