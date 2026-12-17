// Configuration, read once at startup and validated loudly.
//
// Values arrive from systemd's EnvironmentFile, not from dotenv — the three
// consumers already on this box do the same, and a dependency to read a file
// systemd will read for you is a dependency for nothing.

import { ME_DID } from '../../../src/config.js';
import { normaliseMode } from '../../../api/_lib/dmLoop.js';
import {
  rosterFromEnv,
  parseDids,
} from '../../../src/lib/moderation/senders.js';
import { readFlag, badFlags } from './flags.js';

/** Number settings that did not parse, reported by assertConfig. */
const badNumbers = [];

/** The longest delay a Node timer takes. A longer one fires after 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A number setting, or its default when unset. A typo must not reach a timer:
 * setInterval given NaN or 0 fires at once, over and over. `min` and `max`
 * bound a value above 0; 0 itself is allowed unless `positive`.
 */
function num(
  name,
  fallback,
  { positive = false, min = 0, max = Infinity, whole = false } = {},
) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  const inRange = n === 0 ? !positive : n >= min && n <= max;
  if (!Number.isFinite(n) || !inRange || (whole && !Number.isInteger(n))) {
    badNumbers.push(`${name} must be ${wanted({ positive, min, max, whole })}`);
    return fallback;
  }
  return n;
}

/** What num() takes, in words. */
function wanted({ positive, min, max, whole }) {
  const low = min > 0 ? String(min) : positive ? null : '0';
  const range =
    max === Infinity
      ? low
        ? `, ${low} or more`
        : ' above 0'
      : low
        ? ` from ${low} to ${max}`
        : ` above 0 and at most ${max}`;
  const kind = whole ? 'a whole number' : 'a number';
  return `${!positive && min > 0 ? '0 (off) or ' : ''}${kind}${range}`;
}

/**
 * A delay setting that goes to setTimeout or setInterval. `min` is set where a
 * slip of units (seconds for milliseconds) would turn a slow loop into one that
 * runs back to back against the network.
 */
const delay = (name, fallback, opts = {}) =>
  num(name, fallback, { ...opts, max: MAX_TIMER_MS });

/** Read once, since the alert interval's default depends on it too. */
const streamOn = readFlag('MOD_STREAM', true);

export const config = {
  /** The account that owns the list. Always answered, always may write. */
  ownerDid: process.env.MOD_OWNER_DID || ME_DID,

  /**
   * Who else is answered, and who may change the list.
   *
   * MOD_ALLOWED_DIDS is read-only: the analyst, lookups, post scans, `review`
   * and `history`. MOD_WRITER_DIDS is the upgrade path and is empty by design,
   * because being able to talk to the bot and being able to add someone to a
   * live block list are different powers with very different costs.
   *
   * Both surfaces consult this one object, which they did not used to: the
   * public path checked MOD_OWNER_DID and the DM path checked the hardcoded
   * ME_DID, so setting the env var moved one boundary and left the other.
   */
  roster: rosterFromEnv(process.env, ME_DID),

  /**
   * Jetstream. One host is enough here in a way it is not for the other
   * consumers: they index records, where a silently dropped event is a hole in
   * a dataset nobody notices. This one answers questions, and a missed trigger
   * shows up immediately as "it didn't reply" — to the one person who can just
   * ask again.
   */
  jetstreamHost:
    process.env.JETSTREAM_HOST || 'jetstream2.us-west.bsky.network',
  reconnectBaseMs: delay('RECONNECT_BASE_MS', 1000, {
    positive: true,
    min: 100,
  }),
  reconnectMaxMs: delay('RECONNECT_MAX_MS', 30_000, {
    positive: true,
    min: 1000,
  }),

  /**
   * Spacedust (spacedust.js): replies and quotes aimed at dame's posts, and at
   * any post being watched, as they happen. Lets the alert on a post taking
   * off read memory instead of the AppView, and a watch skip a Constellation
   * read when nothing new arrived. MOD_STREAM=false turns it off, and both go
   * back to polling.
   */
  stream: streamOn,
  spacedustHost: process.env.SPACEDUST_HOST || 'spacedust.microcosm.blue',

  /**
   * Force a reconnect on this interval.
   *
   * The subscription is filtered to one DID, so the socket is silent for hours
   * at a time and "no traffic" cannot be told apart from "the connection died
   * quietly". A dead socket would otherwise be discovered by dame asking a
   * question and getting nothing back. Reconnecting resumes from the stored
   * cursor, so a cycle costs nothing and misses nothing.
   *
   * The cycle starts before the handshake (socket.js), so the minimum also
   * keeps it well above the time a connection takes to open.
   */
  reconnectEveryMs: delay('RECONNECT_EVERY_MS', 15 * 60_000, {
    positive: true,
    min: 60_000,
  }),

  /**
   * DM poll interval.
   *
   * 2s is 0.5 req/s against a documented 10/s per-IP ceiling, and getLog with a
   * stored cursor returns almost nothing when idle. Do not tune this down: the
   * model call is 5-20s, so going from 2s to 500ms moves felt latency by under
   * 10%. The lever for speed is the model, not the transport.
   */
  dmPollMs: delay('DM_POLL_MS', 2000, { positive: true, min: 1000 }),

  /**
   * How long a loaded reference snapshot is reused, and how long after the last
   * question it is dropped.
   *
   * This box has 512 MB of RAM and three other services on it. The vouch table
   * is ~73k rows and holding it forever to answer a question every few days is
   * the wrong trade; reloading it costs ~74 paged requests, which is seconds,
   * once.
   */
  referenceTtlMs: num('REFERENCE_TTL_MS', 15 * 60_000),
  referenceIdleMs: delay('REFERENCE_IDLE_MS', 10 * 60_000),

  /** Where the resume point and the answered set live. */
  stateDir: process.env.STATE_DIR || process.cwd(),
  cursorFile: process.env.CURSOR_FILE || 'mod-consumer-cursor.txt',
  answeredFile: process.env.ANSWERED_FILE || 'mod-consumer-answered.json',
  answeredKeep: num('ANSWERED_KEEP', 500, { positive: true, whole: true }),

  /**
   * Who answers a DM by default: "classic" (typed commands, numbered menus,
   * a read-only analyst for everything else) or "agent" (one model with the
   * write tools, talked to in sentences). In agent mode a message starting
   * with "!" still takes the classic path. Public replies are unaffected.
   */
  dmMode: normaliseMode(process.env.MOD_DM_MODE),

  /** The agent's model, when it should differ from the analyst's. */
  operatorModel: process.env.MOD_OPERATOR_MODEL || null,

  /**
   * true = classify and log, never post or DM. The DM loop, the re-score,
   * watches and alerts all send DMs, so they stay off (index.js); a public
   * answer is composed and logged but not posted (publicReply.js).
   */
  dryRun: readFlag('DRY_RUN', false),

  /** Answer public mentions at all. Off leaves the DM loop running alone. */
  publicReplies: readFlag('PUBLIC_REPLIES', true),

  /**
   * The Atmosphere MCP server, which gives the analyst the rest of the network:
   * author feeds, threads, post search, identity history, the atproto docs.
   * Off leaves it with the gate's three tools, which still answer every scoring
   * question — just not "what have they been posting about".
   */
  atmosphere: readFlag('ATMOSPHERE', true),
  atmosphereUrl: process.env.ATMOSPHERE_URL || 'https://aturi.to/api/mcp',
  /** How long the tool list is reused before it is fetched again. */
  atmosphereTtlMs: num('ATMOSPHERE_TTL_MS', 6 * 60 * 60_000, {
    positive: true,
  }),

  /**
   * How often to re-score the list and report what moved.
   *
   * Weekly by default. The argument the whole gate rests on -- that a sweep
   * knows one moment and nothing about how those accounts relate to dame --
   * does not stop being true after the sweep, and nothing was re-checking.
   * 0 turns it off.
   */
  driftEveryHours: num('DRIFT_EVERY_HOURS', 168),
  /** How often to ask whether a drift run is due. */
  driftCheckMs: delay('DRIFT_CHECK_MS', 60 * 60_000, {
    positive: true,
    min: 60_000,
  }),

  /**
   * How often watched posts are read again ("watch this"). Each read waits for
   * the DMs to have been quiet for a minute, so a burst of blocks never sits
   * behind a harvest. 0 turns watching off.
   */
  watchEveryMs: delay('MOD_WATCH_EVERY_MS', 5 * 60_000, { min: 60_000 }),
  /**
   * How often dame's own recent posts are checked for a sudden run of quotes
   * and replies, which gets a DM offering to watch it. MOD_ALERTS=off stops it;
   * MOD_ALERT_THRESHOLD (default 15 in an hour) sets what counts.
   *
   * With the stream on, a check reads memory rather than the AppView, so it
   * runs every two minutes instead of ten; the AppView is polled only while
   * the stream has not covered the last hour.
   */
  alertEveryMs: readFlag('MOD_ALERTS', true)
    ? delay('MOD_ALERT_EVERY_MS', streamOn ? 2 * 60_000 : 10 * 60_000, {
        min: 60_000,
      })
    : 0,

  /**
   * How long a network digest may spend reading author feeds.
   *
   * Longer than the serverless default because this box has no function
   * ceiling: api/mod-agent.js has 60s for the fan-out AND the model call, and
   * this has as long as dame will wait. The circle fan-out measured 8.8s over
   * 228 accounts, so 45s is headroom for a slow day rather than a target. When
   * it IS spent, circleWindow reports how many accounts went unread instead of
   * returning a short answer that looks complete.
   */
  pulseBudgetMs: num('PULSE_BUDGET_MS', 45_000, { positive: true }),

  statsIntervalMs: delay('STATS_INTERVAL_MS', 30 * 60_000),
};

// api/_lib/operator.js and src/lib/moderation/agent.js read their deadlines
// themselves, so they are checked here too, where a bad one stops the start
// instead of every agent turn. A whole-turn deadline of 0 would end every turn
// at once, while 0 turns a per-call watchdog off. All four must be whole
// numbers: AbortSignal.timeout throws on a fraction.
delay('MOD_OPERATOR_TIMEOUT_MS', null, { positive: true, whole: true });
delay('MOD_OPERATOR_CALL_TIMEOUT_MS', null, { whole: true });
delay('MOD_ESCALATION_CALL_TIMEOUT_MS', null, { whole: true });
delay('MOD_MODEL_TIMEOUT_MS', null, { positive: true, whole: true });
// logger.js reads LOG_JSON itself, for the same reason.
readFlag('LOG_JSON', false);

export function assertConfig() {
  const missing = [];
  if (!process.env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (
    !process.env.SUPABASE_SERVICE_ROLE_KEY &&
    !process.env.SUPABASE_SERVICE_KEY
  ) {
    // Named differently from the other consumers on this box, which use
    // SUPABASE_KEY. api/_lib/modDb.js reads these two names and only these two.
    missing.push('SUPABASE_SERVICE_ROLE_KEY');
  }
  // The template ships `MOD_IDENTIFIER=did:plc:` as a prompt to fill in, and a
  // bare prefix would pass a truthiness check, log in on the app password
  // alone, and only fail later in botAgent's account-mismatch guard.
  if (!/^did:[a-z]+:.+/.test(process.env.MOD_IDENTIFIER || '')) {
    missing.push('MOD_IDENTIFIER (a full DID, not a handle)');
  }
  if (!process.env.MOD_APP_PASSWORD) missing.push('MOD_APP_PASSWORD');
  if (!process.env.AI_GATEWAY_API_KEY) missing.push('AI_GATEWAY_API_KEY');
  if (missing.length) {
    throw new Error(`missing required environment: ${missing.join(', ')}`);
  }
  if (!config.ownerDid?.startsWith('did:')) {
    throw new Error('MOD_OWNER_DID must be a DID');
  }
  // A DID that fails to parse is DROPPED by parseDids rather than carried, so
  // a typo in an allowlist would otherwise be silent -- and the failure mode of
  // a silently ignored allowlist is an account that is simply never answered,
  // with nothing in the log to distinguish it from one that was never added.
  for (const [name, raw] of [
    ['MOD_ALLOWED_DIDS', process.env.MOD_ALLOWED_DIDS],
    ['MOD_WRITER_DIDS', process.env.MOD_WRITER_DIDS],
  ]) {
    const given = String(raw ?? '')
      .split(/[\s,]+/)
      .filter(Boolean);
    const kept = parseDids(raw);
    if (given.length !== kept.length) {
      const bad = given.filter((g) => !kept.includes(g));
      throw new Error(
        `${name} has ${bad.length} entry that is not a DID: ${bad.join(', ')}`,
      );
    }
  }
  if (config.roster.all.includes(process.env.MOD_IDENTIFIER)) {
    throw new Error(
      'the moderator account is on its own roster, so it would answer itself',
    );
  }
  // normaliseMode reads anything but "agent" as classic, so a typo would
  // quietly be the other mode.
  const mode = String(process.env.MOD_DM_MODE ?? '')
    .trim()
    .toLowerCase();
  const problems = [];
  if (mode && mode !== 'classic' && mode !== 'agent') {
    problems.push(
      `MOD_DM_MODE must be classic or agent, not "${process.env.MOD_DM_MODE}"`,
    );
  }
  // Every number and on/off word that did not read, at once, rather than one
  // restart per typo.
  problems.push(...badNumbers, ...new Set(badFlags));
  if (problems.length) {
    throw new Error(
      `the configuration is not usable:\n  - ${problems.join('\n  - ')}`,
    );
  }
}
