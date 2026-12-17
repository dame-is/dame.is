// index.js runs start() when it is imported, so each test imports a fresh copy
// with the network-facing modules mocked and fake timers in place. The mocks
// record what ran, in order, in `h.events`. Each copy also adds its own
// process listeners, which afterEach removes so they do not pile up.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ME_DID } from '../../../src/config.js';

const BOT = 'did:plc:bot0000000000000000000000';
const GUEST = 'did:plc:guest00000000000000000000';
const FRIEND = 'did:plc:friend0000000000000000000';

const h = vi.hoisted(() => ({
  events: [],
  logins: 0,
  loginFailures: 0,
  dmFailures: [],
  carryFailures: [],
  dmArgs: [],
  stream: null,
  dust: null,
  writes: [],
}));

vi.mock('../../../api/_lib/dmLoop.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runDmPass: async (opts) => {
    h.events.push('dm');
    h.dmArgs.push(opts);
    const failure = h.dmFailures.shift();
    if (failure) throw failure();
    return { answered: 0 };
  },
  runContinuation: async () => {
    h.events.push('continue');
    const failure = h.carryFailures.shift();
    if (failure) throw failure;
    return null;
  },
}));

vi.mock('../../../api/_lib/bulkPlan.js', async (importOriginal) => ({
  ...(await importOriginal()),
  stopWrites: () => {
    h.events.push('stopWrites');
  },
}));

vi.mock('../../../api/_lib/botAgent.js', () => {
  const agent = {
    session: { did: 'did:plc:bot0000000000000000000000', handle: 'bot.test' },
  };
  const chat = {
    chat: { bsky: { convo: { getLog: async () => ({ data: { logs: [] } }) } } },
  };
  return {
    botAgent: async () => {
      h.logins += 1;
      h.events.push('login');
      if (h.logins <= h.loginFailures) {
        throw Object.assign(new Error('Invalid identifier or password'), {
          status: 401,
        });
      }
      return { agent, via: 'login' };
    },
    chatView: () => chat,
  };
});

vi.mock('../../../api/_lib/reference.js', () => ({
  loadReference: async () => ({
    ref: { vouches: new Map(), circle: new Set() },
    takenAt: '2026-11-01T00:00:00.000Z',
  }),
  makeIo: () => ({}),
}));

vi.mock('../../../api/_lib/agentConfig.js', () => ({
  loadAgentConfig: async () => null,
}));

vi.mock('../../../api/_lib/modDb.js', () => ({
  select: async () => [],
  selectAll: async () => [],
  upsert: async (table, rows) => {
    h.writes.push({ table, rows });
    return rows.length;
  },
  update: async () => {},
  del: async () => {},
}));

vi.mock('./drift.js', () => ({
  ownerConvo: async () => 'owner-convo',
  maybeRunDrift: async () => {
    h.events.push('drift');
    return null;
  },
}));

vi.mock('./watching.js', () => ({
  tickWatches: async () => {
    h.events.push('watch');
  },
  tickAlerts: async () => {
    h.events.push('alerts');
  },
}));

vi.mock('./jetstream.js', () => ({
  connectJetstream: ({ dids, collections, onEvent }) => {
    h.events.push('jetstream');
    h.stream = { dids, collections, onEvent };
    return { close() {} };
  },
}));

vi.mock('./spacedust.js', () => ({
  connectSpacedust: (opts) => {
    h.events.push('spacedust');
    h.dust = opts;
    return { close() {}, refresh() {} };
  },
}));

// Placeholders: nothing here reaches a real service.
const ENV = {
  SUPABASE_URL: 'https://db.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'not-a-real-key',
  MOD_IDENTIFIER: BOT,
  MOD_APP_PASSWORD: 'not-a-real-password',
  AI_GATEWAY_API_KEY: 'not-a-real-key',
  ATMOSPHERE: 'false',
  DRIFT_EVERY_HOURS: '0',
  MOD_WATCH_EVERY_MS: '0',
  MOD_ALERTS: 'off',
  STATS_INTERVAL_MS: '0',
  LOG_LEVEL: 'error',
};
const CLEARED = ['MOD_OWNER_DID', 'MOD_ALLOWED_DIDS', 'MOD_WRITER_DIDS'];

const PROCESS_EVENTS = [
  'SIGINT',
  'SIGTERM',
  'uncaughtException',
  'unhandledRejection',
];
/** The process listeners there were before index.js was imported. */
let listenersBefore = null;
let savedEnv;

async function boot(extraEnv = {}) {
  savedEnv = { ...process.env };
  for (const name of CLEARED) delete process.env[name];
  Object.assign(process.env, ENV, extraEnv, {
    STATE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'mod-consumer-index-')),
  });
  listenersBefore = Object.fromEntries(
    PROCESS_EVENTS.map((e) => [e, new Set(process.listeners(e))]),
  );
  await import('./index.js');
  // Let start() run up to its timers.
  await vi.advanceTimersByTimeAsync(10);
}

beforeEach(() => {
  Object.assign(h, {
    events: [],
    logins: 0,
    loginFailures: 0,
    dmFailures: [],
    carryFailures: [],
    dmArgs: [],
    stream: null,
    dust: null,
    writes: [],
  });
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(process, 'exit').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env = savedEnv;
  for (const e of PROCESS_EVENTS) {
    for (const fn of process.listeners(e)) {
      if (listenersBefore && !listenersBefore[e].has(fn)) process.off(e, fn);
    }
  }
  listenersBefore = null;
});

describe('the first login', () => {
  it('is retried in the process on a backoff instead of exiting', async () => {
    h.loginFailures = 2;
    await boot();
    expect(process.exit).not.toHaveBeenCalled();
    expect(h.logins).toBe(1);

    await vi.advanceTimersByTimeAsync(29_000);
    expect(h.logins).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.logins).toBe(2);

    // The wait doubles after each failure.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.logins).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.logins).toBe(3);

    // Nothing else starts until a login works.
    expect(h.events.slice(0, 3)).toEqual(['login', 'login', 'login']);
    expect(h.events).toContain('jetstream');
    expect(process.exit).not.toHaveBeenCalled();
  });
});

describe('a dry run', () => {
  it('never polls DMs, re-scores, reads watches or sends alerts', async () => {
    await boot({
      DRY_RUN: 'true',
      DRIFT_EVERY_HOURS: '168',
      DRIFT_CHECK_MS: '60000',
      MOD_WATCH_EVERY_MS: '60000',
      MOD_ALERTS: 'on',
    });
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(h.events).toContain('jetstream');
    expect(h.events).not.toContain('dm');
    expect(h.events).not.toContain('drift');
    expect(h.events).not.toContain('watch');
    expect(h.events).not.toContain('alerts');
  });

  it('is the only thing that stops them', async () => {
    await boot({ MOD_WATCH_EVERY_MS: '60000' });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(h.events).toContain('dm');
    expect(h.events).toContain('watch');
  });
});

describe('the job queue', () => {
  it('keeps running timed jobs after a job whose failure could not be logged', async () => {
    // An error whose message cannot be read makes the log call in the queue's
    // catch block throw. That once took the count below zero, so the queue
    // never looked quiet again and watches stopped for good.
    h.dmFailures.push(() => {
      const err = new Error('x');
      Object.defineProperty(err, 'message', {
        get() {
          throw new Error('unreadable');
        },
      });
      return err;
    });
    await boot({ MOD_WATCH_EVERY_MS: '60000' });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(h.events).toContain('watch');
  });

  it('does not log in again when the token lacks DM permission', async () => {
    h.dmFailures.push(
      ...Array.from(
        { length: 5 },
        () => () =>
          Object.assign(new Error('Bad token method'), {
            error: 'InvalidToken',
            status: 400,
          }),
      ),
    );
    await boot();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.events.filter((e) => e === 'dm').length).toBeGreaterThan(5);
    expect(h.logins).toBe(1);
  });
});

describe('the Jetstream subscription', () => {
  it('carries the roster and dame, for posts and for the graph', async () => {
    await boot({ MOD_ALLOWED_DIDS: GUEST });
    expect(h.stream.dids).toEqual([ME_DID, GUEST]);
    expect(h.stream.collections).toEqual([
      'app.bsky.feed.post',
      'app.bsky.graph.follow',
      'app.bsky.graph.listitem',
      'app.bsky.graph.list',
      'is.dame.graph.list',
    ]);
  });

  it('protects an account dame follows as it happens', async () => {
    await boot();
    await h.stream.onEvent({
      did: ME_DID,
      time_us: 1,
      kind: 'commit',
      commit: {
        operation: 'create',
        collection: 'app.bsky.graph.follow',
        rkey: 'r1',
        record: { subject: FRIEND },
      },
    });
    expect(h.writes).toContainEqual({
      table: 'protected',
      rows: [{ did: FRIEND, reason: 'you follow them', source: 'live' }],
    });
  });

  it('protects in a dry run too, since that only writes the table', async () => {
    await boot({ DRY_RUN: 'true' });
    await h.stream.onEvent({
      did: ME_DID,
      time_us: 1,
      kind: 'commit',
      commit: {
        operation: 'create',
        collection: 'app.bsky.graph.follow',
        rkey: 'r1',
        record: { subject: FRIEND },
      },
    });
    expect(h.writes.map((w) => w.table)).toContain('protected');
  });
});

describe('a big approval', () => {
  it('carries on by itself rather than asking for "continue"', async () => {
    await boot();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.dmArgs[0]).toMatchObject({ carryOn: true });
  });

  it('is looked at every 15 seconds, between DMs', async () => {
    await boot();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(h.events).not.toContain('continue');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.events).toContain('continue');
  });

  it('is not carried on in a dry run', async () => {
    await boot({ DRY_RUN: 'true' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.events).not.toContain('continue');
  });

  it('is looked at again ten minutes after a look that failed', async () => {
    // As it would be with no continuation table yet: one failure in the
    // journal every ten minutes, not four a minute.
    h.carryFailures.push(new Error('relation "mod.continuation" not found'));
    await boot();
    await vi.advanceTimersByTimeAsync(15_000);
    const looks = () => h.events.filter((e) => e === 'continue').length;
    expect(looks()).toBe(1);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(looks()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(looks()).toBe(2);
  });

  it('starts no new batch once the droplet is shutting down', async () => {
    await boot();
    const [stop] = process
      .listeners('SIGTERM')
      .filter((fn) => !listenersBefore.SIGTERM.has(fn));
    stop();
    expect(h.events).toContain('stopWrites');
    const looked = h.events.filter((e) => e === 'continue').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.events.filter((e) => e === 'continue').length).toBe(looked);
  });
});

describe('the Spacedust stream', () => {
  it("asks for links to dame's posts, and the watched posts of others", async () => {
    await boot();
    expect(h.dust.subjectDids).toEqual([ME_DID]);
    expect(h.dust.subjects()).toEqual([]);
  });

  it('is off with MOD_STREAM=false', async () => {
    await boot({ MOD_STREAM: 'false' });
    expect(h.events).not.toContain('spacedust');
  });

  it('is off in a dry run, since only watches and alerts read it', async () => {
    await boot({ DRY_RUN: 'true' });
    expect(h.events).not.toContain('spacedust');
  });
});
