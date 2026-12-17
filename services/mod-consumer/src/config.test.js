// config.js reads the environment when it is imported, so each check imports a
// fresh copy with the settings under test in place.
import { describe, it, expect, vi, afterEach } from 'vitest';

const USABLE = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'not-a-real-key',
  MOD_IDENTIFIER: 'did:plc:bot00000000000000000000',
  MOD_APP_PASSWORD: 'not-a-real-password',
  AI_GATEWAY_API_KEY: 'not-a-real-key',
};

const savedEnv = { ...process.env };
afterEach(() => {
  process.env = { ...savedEnv };
});

/** A fresh config.js read with these settings. */
async function load(env) {
  process.env = { ...savedEnv, ...USABLE, ...env };
  vi.resetModules();
  return import('./config.js');
}

/** What assertConfig reports for these settings, one entry per problem. */
async function problemsWith(env) {
  const { assertConfig } = await load(env);
  try {
    assertConfig();
    return [];
  } catch (err) {
    return err.message.split('\n  - ').slice(1);
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;

describe('number settings', () => {
  it('accept the defaults', async () => {
    expect(await problemsWith({})).toEqual([]);
  });

  it.each([
    'DM_POLL_MS',
    'RECONNECT_BASE_MS',
    'RECONNECT_MAX_MS',
    'RECONNECT_EVERY_MS',
    'REFERENCE_IDLE_MS',
    'DRIFT_CHECK_MS',
    'MOD_WATCH_EVERY_MS',
    'MOD_ALERT_EVERY_MS',
    'STATS_INTERVAL_MS',
    'MOD_OPERATOR_TIMEOUT_MS',
    'MOD_OPERATOR_CALL_TIMEOUT_MS',
    'MOD_ESCALATION_CALL_TIMEOUT_MS',
    'MOD_MODEL_TIMEOUT_MS',
  ])(
    'refuse a %s too long for a timer, which would fire after 1 ms',
    async (name) => {
      const problems = await problemsWith({ [name]: String(MAX_TIMER_MS + 1) });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(new RegExp(`^${name} must be `));
      expect(problems[0]).toContain(String(MAX_TIMER_MS));
      expect(await problemsWith({ [name]: String(MAX_TIMER_MS) })).toEqual([]);
    },
  );

  it.each([
    ['DM_POLL_MS', 1_000],
    ['RECONNECT_BASE_MS', 100],
    ['RECONNECT_MAX_MS', 1_000],
    ['RECONNECT_EVERY_MS', 60_000],
    ['DRIFT_CHECK_MS', 60_000],
    ['MOD_WATCH_EVERY_MS', 60_000],
    ['MOD_ALERT_EVERY_MS', 60_000],
  ])(
    'refuse a %s below %i, which makes a slow loop a busy one',
    async (name, min) => {
      const problems = await problemsWith({ [name]: String(min - 1) });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(new RegExp(`^${name} must be `));
      expect(problems[0]).toContain(String(min));
      expect(await problemsWith({ [name]: String(min) })).toEqual([]);
    },
  );

  it('still take 0 to turn off drift, watches, alerts and stats', async () => {
    expect(
      await problemsWith({
        DRIFT_EVERY_HOURS: '0',
        MOD_WATCH_EVERY_MS: '0',
        MOD_ALERT_EVERY_MS: '0',
        STATS_INTERVAL_MS: '0',
        MOD_OPERATOR_CALL_TIMEOUT_MS: '0',
      }),
    ).toEqual([]);
  });

  it('refuse 0 where a timer must run, and a typo anywhere', async () => {
    expect(await problemsWith({ DM_POLL_MS: '0' })).toEqual([
      expect.stringMatching(/^DM_POLL_MS must be /),
    ]);
    expect(await problemsWith({ DRIFT_EVERY_HOURS: '1 week' })).toEqual([
      expect.stringMatching(/^DRIFT_EVERY_HOURS must be /),
    ]);
  });
});

describe('on/off settings', () => {
  it.each([
    'DRY_RUN',
    'PUBLIC_REPLIES',
    'ATMOSPHERE',
    'MOD_ALERTS',
    'MOD_STREAM',
    'LOG_JSON',
  ])(
    'take true/false, 1/0, yes/no and on/off for %s, and refuse anything else',
    async (name) => {
      for (const v of ['true', 'FALSE', '1', '0', 'yes', 'no', 'on', 'off']) {
        expect(await problemsWith({ [name]: v })).toEqual([]);
      }
      expect(await problemsWith({ [name]: 'ture' })).toEqual([
        `${name} must be true or false, not "ture"`,
      ]);
    },
  );

  it('read 1 as on, so DRY_RUN=1 is a dry run', async () => {
    const { config } = await load({ DRY_RUN: '1', MOD_ALERTS: 'no' });
    expect(config.dryRun).toBe(true);
    expect(config.alertEveryMs).toBe(0);
  });

  it('keep MOD_ALERTS=on and =off meaning what they always did', async () => {
    expect((await load({ MOD_ALERTS: 'on' })).config.alertEveryMs).toBe(
      2 * 60_000,
    );
    expect((await load({ MOD_ALERTS: 'off' })).config.alertEveryMs).toBe(0);
  });
});

describe('the Spacedust stream', () => {
  it('is on by default, and alerts read it every two minutes', async () => {
    const { config } = await load({});
    expect(config.stream).toBe(true);
    expect(config.spacedustHost).toBe('spacedust.microcosm.blue');
    expect(config.alertEveryMs).toBe(2 * 60_000);
  });

  it('turned off, leaves alerts polling the AppView every ten minutes', async () => {
    const { config } = await load({ MOD_STREAM: 'false' });
    expect(config.stream).toBe(false);
    expect(config.alertEveryMs).toBe(10 * 60_000);
  });

  it('leaves an interval that was set as it was', async () => {
    const { config } = await load({ MOD_ALERT_EVERY_MS: '300000' });
    expect(config.alertEveryMs).toBe(300_000);
  });
});

describe('the DM mode', () => {
  it('takes classic or agent and refuses a typo', async () => {
    expect(await problemsWith({ MOD_DM_MODE: 'agent' })).toEqual([]);
    expect(await problemsWith({ MOD_DM_MODE: 'agnet' })).toEqual([
      'MOD_DM_MODE must be classic or agent, not "agnet"',
    ]);
  });
});

describe('the cursor file', () => {
  it('keeps its old name, so an upgrade resumes where it was', async () => {
    const { config } = await load({});
    expect(config.cursorFile).toBe('mod-consumer-cursor.txt');
  });
});
