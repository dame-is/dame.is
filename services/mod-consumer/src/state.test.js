// The Jetstream cursor and the answered set survive a restart, and are written
// whole or not at all.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterAll, vi } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-consumer-state-'));
process.env.STATE_DIR = path.join(dir, 'state');
const { config } = await import('./config.js');

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the stream cursor', () => {
  it('is read back after a restart', async () => {
    const first = await import('./state.js');
    first.loadState();
    first.setCursor(1700000000000000);
    first.markAnswered('at://did:plc:a/app.bsky.feed.post/1');
    expect(
      fs.readFileSync(path.resolve(config.stateDir, config.cursorFile), 'utf8'),
    ).toBe('1700000000000000');
    // Written through a temporary file that is renamed into place.
    expect(fs.readdirSync(config.stateDir).sort()).toEqual([
      config.answeredFile,
      config.cursorFile,
    ]);

    vi.resetModules();
    const again = await import('./state.js');
    expect(again.loadState()).toEqual({
      cursor: '1700000000000000',
      answered: 1,
    });
    expect(again.getCursor()).toBe('1700000000000000');
    expect(again.hasAnswered('at://did:plc:a/app.bsky.feed.post/1')).toBe(true);
  });
});
