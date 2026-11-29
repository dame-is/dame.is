import { describe, expect, it } from 'vitest';
import { ARTICLES, RETRIEVED } from './articles.js';
import { LEVELS } from './levels.js';

describe('what the info sheet says', () => {
  it('has an entry for every level, in the levels’ order', () => {
    expect(ARTICLES).toHaveLength(LEVELS.length);
    expect(RETRIEVED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('gives each named level an article, and the question marks none', () => {
    LEVELS.forEach((level, i) => {
      if (level.name === '(?)') expect(ARTICLES[i]).toEqual([]);
      else expect(ARTICLES[i].length).toBeGreaterThan(0);
    });
    // A level that names two things has one for each.
    const at = (name) => ARTICLES[LEVELS.findIndex((l) => l.name === name)];
    expect(at('Hadrons & Electrons').map((a) => a.title)).toEqual([
      'Hadron',
      'Electron',
    ]);
    expect(at('Quarks & Gluons').map((a) => a.title)).toEqual([
      'Quark',
      'Gluon',
    ]);
    // The diagram's star system is a star and what goes round it.
    expect(at('Star system')[0].title).toBe('Planetary system');
  });

  it('links each excerpt to the article it came from, and nowhere else', () => {
    for (const article of ARTICLES.flat()) {
      expect(article.url.startsWith('https://en.wikipedia.org/wiki/')).toBe(
        true,
      );
      expect(article.revision).toMatch(/^\d+$/);
      expect(article.title).toBeTruthy();
    }
  });

  it('keeps each excerpt to whole sentences that fit the sheet', () => {
    for (const { extract } of ARTICLES.flat()) {
      expect(extract.length).toBeGreaterThan(60);
      expect(extract.length).toBeLessThanOrEqual(380);
      expect(extract).toMatch(/[.!?]["”)]?$/);
      // No markup left over from the summary's HTML.
      expect(extract).not.toMatch(/[<>]|&[a-z]+;/);
    }
  });
});
