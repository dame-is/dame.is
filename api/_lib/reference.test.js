// The scoring reference names the moderator account, so the scorer protects it
// wherever it runs, including on Vercel where MOD_LIST_URI is unset.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const BOT = 'did:plc:bot0000000000000000000000';

vi.mock('./modDb.js', () => ({
  select: async (table) =>
    table === 'vouch' ? [{ taken_at: '2026-12-01T00:00:00.000Z' }] : [],
  selectAll: async (table) =>
    table === 'vouch' ? [{ did: 'did:plc:someone', vouches: 1 }] : [],
}));

vi.mock('./graphFacts.js', () => ({
  graphFacts: async () => null,
  listedView: () => null,
  blockersView: () => null,
}));

describe('loadReference', () => {
  beforeEach(() => {
    process.env.MOD_LIST_URI = `at://${BOT}/app.bsky.graph.list/3abc`;
  });

  it('carries the bot account, taken from the list it writes to', async () => {
    const { loadReference } = await import('./reference.js');
    const { ref } = await loadReference();
    expect(ref.botDid).toBe(BOT);
  });

  it('lets the scorer protect the bot without MOD_LIST_URI at score time', async () => {
    const { loadReference } = await import('./reference.js');
    const { createScorer } = await import('../../src/lib/moderation/score.js');
    const { ref } = await loadReference();
    delete process.env.MOD_LIST_URI;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ profiles: [], relationships: [] }),
    }));
    const scorer = createScorer(ref, { fetchImpl });
    const scores = await scorer.score([BOT]);
    expect(scores.get(BOT).band).toBe('PROTECTED');
  });
});
