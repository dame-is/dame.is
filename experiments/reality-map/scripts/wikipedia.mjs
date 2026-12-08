// Fetches the opening of each level's Wikipedia article and writes
// src/articles.js, which the info sheet reads. Run it again to refresh them:
//
//   npm run excerpts -w @dame-is/reality-map
//
// The excerpts are kept in the repo, not fetched by the page, so opening the
// sheet costs a visitor nothing and tells Wikipedia nothing about them.

import { writeFile } from 'node:fs/promises';
import { LEVELS } from '../src/levels.js';

// Which article stands for each level. Most are the level's own name. Where
// the diagram's word and Wikipedia's differ, the article is the one about
// what the diagram means by it:
//
//   Supercluster complex   Wikipedia files these under galaxy filaments.
//   Galactic cluster       a cluster of galaxies, not a cluster of stars.
//   Star system            on the diagram, a star and what goes round it,
//                          which Wikipedia calls a planetary system. Its
//                          "Star system" is about stars orbiting each other.
//   State or Province,     the general articles, since the diagram means
//   City, Town or Village  any of them.
//   Person                 the organism, as the levels under it are its parts.
//
// The three "(?)" levels have no article, and get none.
//
// An entry is an article's title, or { title, sentences } to stop sooner
// than the room allows. Hadron stops after one: its second sentence opens
// with a pronunciation that the summary leaves out, and reads oddly without.
const SOURCES = {
  Multiverse: ['Multiverse'],
  Universe: ['Universe'],
  'Supercluster complex': ['Galaxy filament'],
  'Galactic supercluster': ['Supercluster'],
  'Galactic cluster': ['Galaxy cluster'],
  Galaxy: ['Galaxy'],
  'Star system': ['Planetary system'],
  Planet: ['Planet'],
  Continent: ['Continent'],
  Country: ['Country'],
  'State or Province': ['Administrative division'],
  'City, Town or Village': ['Human settlement'],
  'Local community': ['Neighbourhood'],
  Family: ['Family'],
  Person: ['Human'],
  'Organ system': ['Organ system'],
  Organ: ['Organ (biology)'],
  Tissue: ['Tissue (biology)'],
  Cell: ['Cell (biology)'],
  Organelle: ['Organelle'],
  Molecule: ['Molecule'],
  Atom: ['Atom'],
  'Hadrons & Electrons': [{ title: 'Hadron', sentences: 1 }, 'Electron'],
  'Quarks & Gluons': ['Quark', 'Gluon'],
  'Strings (?)': ['String (physics)'],
  '(?)': [],
};

// About how much to show: whole sentences from the start, up to this many
// characters, and always at least the first.
const ROOM = 380;

const SUPER = {
  0: '⁰',
  1: '¹',
  2: '²',
  3: '³',
  4: '⁴',
  5: '⁵',
  6: '⁶',
  7: '⁷',
  8: '⁸',
  9: '⁹',
  '-': '⁻',
  '−': '⁻',
  '+': '⁺',
};
const SUB = {
  0: '₀',
  1: '₁',
  2: '₂',
  3: '₃',
  4: '₄',
  5: '₅',
  6: '₆',
  7: '₇',
  8: '₈',
  9: '₉',
};
const raised = (text, map) => [...text].map((c) => map[c] ?? c).join('');

// The summary comes as HTML. Its plain-text twin drops superscripts, which
// turns ten to the fourteenth into 1014, so the text is made from the HTML:
// raised and lowered figures kept as such, every other tag dropped.
function plain(html) {
  return html
    .replace(/<sup[^>]*>(.*?)<\/sup>/gs, (_, t) =>
      raised(t.replace(/<[^>]+>/g, ''), SUPER),
    )
    .replace(/<sub[^>]*>(.*?)<\/sub>/gs, (_, t) =>
      raised(t.replace(/<[^>]+>/g, ''), SUB),
    )
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function opening(text, most = Infinity) {
  const sentences = text.split(/(?<=[.!?]["”)]?)\s+(?=["“(]?[A-Z])/);
  let out = sentences[0];
  for (const s of sentences.slice(1, most)) {
    if (out.length + 1 + s.length > ROOM) break;
    out += ` ${s}`;
  }
  return out;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function summary({ title, sentences }) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'excerpt-fetcher/0.1 (static site build script)',
      },
    });
    if (res.status === 429 || res.status >= 500) {
      await wait(
        Number(res.headers.get('retry-after')) * 1000 || 4000 * (attempt + 1),
      );
      continue;
    }
    if (!res.ok) throw new Error(`${title}: HTTP ${res.status}`);
    const page = await res.json();
    if (page.type !== 'standard')
      throw new Error(`${title}: a ${page.type} page, not an article`);
    return {
      title: page.title,
      url: page.content_urls.desktop.page,
      extract: opening(plain(page.extract_html), sentences),
      revision: String(page.revision),
    };
  }
  throw new Error(`${title}: kept being told to wait`);
}

const fetched = new Map();
for (const entries of Object.values(SOURCES)) {
  for (const entry of entries) {
    const source = typeof entry === 'string' ? { title: entry } : entry;
    fetched.set(entry, await summary(source));
    process.stdout.write('.');
    await wait(1200);
  }
}

const articles = LEVELS.map((level) => {
  const entries = SOURCES[level.name];
  if (!entries) throw new Error(`No source set for the level "${level.name}".`);
  return entries.map((entry) => fetched.get(entry));
});

const today = new Date().toISOString().slice(0, 10);
const body = `// Written by scripts/wikipedia.mjs on ${today}. Don't edit it by hand: change
// SOURCES there and run it again.
//
// One entry a level, in the order of levels.js. Each excerpt is the opening
// of the English Wikipedia article it links to, at the revision given, and
// is Wikipedia's text, not this project's: it is used under CC BY-SA 4.0
// (https://creativecommons.org/licenses/by-sa/4.0/), and the rest of this
// repo's licence does not cover it.

export const RETRIEVED = '${today}';

export const ARTICLES = ${JSON.stringify(articles, null, 2)};
`;
await writeFile(new URL('../src/articles.js', import.meta.url), body);
console.log(`\nWrote ${fetched.size} excerpts to src/articles.js`);
