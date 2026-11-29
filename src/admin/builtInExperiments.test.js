import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_META, builtInDraft, builtInTitle } from './builtInExperiments.js';
import { BUILT_IN_EXPERIMENTS } from '../lib/experiments.js';

const EXPERIMENTS_DIR = fileURLToPath(new URL('../../experiments/', import.meta.url));

describe('the experiments built into the site, as the admin knows them', () => {
  it('registers every experiment in the repo, so none goes unnoticed', () => {
    const folders = readdirSync(EXPERIMENTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`${EXPERIMENTS_DIR}${d.name}/package.json`))
      .map((d) => d.name)
      .sort();
    expect(BUILT_IN_EXPERIMENTS.map((e) => e.name).sort()).toEqual(folders);
  });

  it('reads each one’s title and pitch from its own package', () => {
    for (const { name } of BUILT_IN_EXPERIMENTS) {
      const meta = BUILT_IN_META[name];
      expect(meta, `@dame-is/${name}/meta is read in src/admin/builtInExperiments.js`).toBeTruthy();
      expect(meta.SLUG).toBe(name);
      expect(String(meta.TITLE).trim()).not.toBe('');
      // The record's description is capped at 600 graphemes.
      expect([...String(meta.PITCH || '')].length).toBeLessThanOrEqual(600);
    }
  });

  it('fills in a record for one, and for nothing else', () => {
    expect(builtInDraft('sunfarming')).toMatchObject({
      title: 'Sunfarming',
      slug: 'sunfarming',
      url: 'https://dame.is/experimenting/sunfarming/demo',
      imageFrom: 'demo',
    });
    expect(builtInDraft('sunfarming').pitch).toBe(BUILT_IN_META.sunfarming.PITCH);
    expect(builtInDraft('nope')).toBeNull();
    expect(builtInDraft('')).toBeNull();
    expect(builtInTitle('reality-map')).toBe('Reality map');
  });
});
