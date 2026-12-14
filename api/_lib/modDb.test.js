import { afterEach, describe, expect, it, vi } from 'vitest';
import { authHeaders, serviceKey } from './modDb.js';

describe('authHeaders', () => {
  it('sends a newer sb_ key as apikey only', () => {
    expect(authHeaders('sb_secret_example')).toEqual({ apikey: 'sb_secret_example' });
  });
  it('sends a legacy JWT key as apikey and Bearer', () => {
    expect(authHeaders('eyJexample')).toEqual({
      apikey: 'eyJexample',
      Authorization: 'Bearer eyJexample',
    });
  });
});

describe('serviceKey', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('prefers SUPABASE_SECRET_KEY over the legacy names', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_new');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'eyJold');
    expect(serviceKey()).toBe('sb_secret_new');
  });
  it('falls back to SUPABASE_SERVICE_ROLE_KEY', () => {
    vi.stubEnv('SUPABASE_SECRET_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'eyJold');
    expect(serviceKey()).toBe('eyJold');
  });
});
