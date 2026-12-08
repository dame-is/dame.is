// The kinds of thing site search finds, in the order its filters list them.
// Each is the verb the site's feeds already use for it, which is also what the
// search index stores (docs/sql/search-index.sql) and what /api/search's
// `kinds` parameter takes. Section pages are found too, under `page`, but
// always show with the other pages rather than behind a filter.
export const SEARCH_KINDS = [
  'posting',
  'blogging',
  'creating',
  'logging',
  'listening',
  'mothing',
  'observing',
  'curating',
  'experimenting',
  'photographing',
];

export const PAGE_KIND = 'page';

const KNOWN = new Set([...SEARCH_KINDS, PAGE_KIND]);

/** The kinds named in a comma list, known ones only, or null for everything. */
export function parseKinds(value) {
  const list = String(value || '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => KNOWN.has(k));
  return list.length ? [...new Set(list)] : null;
}
