import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import BottomSheet from './BottomSheet.jsx';
import { useChromePanel } from '../hooks/useChromePanel.jsx';
import { useNavRoutes } from '../hooks/useNavRoutes.js';
import { formatDateShort } from '../lib/time.js';
import { PAGE_KIND, SEARCH_KINDS } from '../lib/searchKinds.js';
import { ME_DID } from '../config.js';
import {
  blueskyUrl,
  fetchPostContext,
  resultCount,
  resultLabel,
  resultLink,
  resultPictures,
  searchRequestUrl,
} from '../lib/searchResults.js';
import './SearchSheet.css';

// Below this many characters a query isn't worth a request.
const MIN_QUERY = 2;
const DEBOUNCE_MS = 300;
const NO_FILTERS = { kinds: [], replies: true, sort: 'best' };

// Answers already fetched this visit, by request URL, so retyping or
// reopening the sheet doesn't ask again.
const answers = new Map();

// PROTOTYPE: which of the layout directions to draw. Set in the browser with
// localStorage.setItem('search-variant', 'b'). Goes once one is chosen.
const VARIANT =
  (typeof localStorage !== 'undefined' && localStorage.getItem('search-variant')) || 'a';

/** The query as /api/search reads it: whitespace collapsed, capped at 200. */
function normalize(q) {
  return q.replace(/\s+/g, ' ').trim().slice(0, 200);
}

const coarsePointer = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

const sameFilters = (a, b) =>
  a.replies === b.replies && a.sort === b.sort && a.kinds.join() === b.kinds.join();

/**
 * Site search, expanded up out of the bottom chrome bar's search button (see
 * useChromePanel) or opened with ⌘K / Ctrl+K. As you type it lists the nav
 * pages whose names match and, from /api/search, whatever on the site best
 * answers the query: posts, blog posts, moths, songs and the rest, each
 * labelled with the verb its feed uses.
 *
 * Arrow keys choose a result and Enter opens it; with nothing chosen, Enter
 * opens the first result with a mouse and keyboard, and on a phone just puts
 * the keyboard away so the results can be seen. The field keeps a 16px/1rem
 * font so iOS Safari doesn't auto-zoom on focus.
 */
function SearchSheet() {
  const { panel, closePanel, togglePanel } = useChromePanel();
  const open = panel === 'search';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const routes = useNavRoutes();
  const [draft, setDraft] = useState('');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [answer, setAnswer] = useState({ url: '', status: 'idle', results: [] });
  const [context, setContext] = useState(() => new Map());
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const requestRef = useRef(null);

  const query = normalize(draft);
  const url = query.length >= MIN_QUERY ? searchRequestUrl(query, filters) : '';
  const filtered = !sameFilters(filters, NO_FILTERS);

  // ⌘K / Ctrl+K opens and closes the sheet from anywhere.
  useEffect(() => {
    function onKey(e) {
      if (e.defaultPrevented || e.altKey || e.shiftKey) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        togglePanel('search');
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePanel]);

  // Start from a feed's ?q= filter when there is one.
  const currentQ = params.get('q') || '';
  useEffect(() => {
    if (open && currentQ) setDraft(currentQ);
  }, [open, currentQ]);

  // Auto-focus the input on open. Slight delay so the panel's expand
  // animation can settle before the keyboard slides up on mobile.
  useEffect(() => {
    if (!open) return undefined;
    const id = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(id);
  }, [open]);

  const runSearch = useCallback((next) => {
    requestRef.current?.abort();
    if (!next) {
      setAnswer({ url: '', status: 'idle', results: [] });
      return;
    }
    if (answers.has(next)) {
      setAnswer({ url: next, status: 'done', results: answers.get(next) });
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    setAnswer((prev) => ({ ...prev, status: 'loading' }));
    fetch(next, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        const results = Array.isArray(body?.results) ? body.results : [];
        answers.set(next, results);
        setAnswer({ url: next, status: 'done', results });
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') setAnswer({ url: next, status: 'error', results: [] });
      });
  }, []);

  // Search a beat after typing stops; at once when a filter changes.
  const lastFilters = useRef(filters);
  useEffect(() => {
    if (!open) return undefined;
    const now = lastFilters.current !== filters;
    lastFilters.current = filters;
    const id = setTimeout(() => runSearch(url), now ? 0 : DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [open, url, filters, runSearch]);

  useEffect(() => () => requestRef.current?.abort(), []);

  // Results belong to the request they answered. Until the next answer
  // arrives, the last one stays up, dimmed, rather than the list emptying
  // between keystrokes.
  const results = useMemo(() => (url && answer.url ? answer.results : []), [url, answer]);
  const stale = Boolean(url) && (answer.url !== url || answer.status === 'loading');

  // The posts that results reply to or quote, fetched live from Bluesky.
  useEffect(() => {
    const uris = results.flatMap((r) => [r.meta?.parent, r.meta?.quote]).filter(Boolean);
    if (!uris.length) return undefined;
    const controller = new AbortController();
    fetchPostContext(uris, { signal: controller.signal })
      .then((found) => setContext((prev) => new Map([...prev, ...found])))
      .catch(() => {});
    return () => controller.abort();
  }, [results]);

  const pages = useMemo(() => {
    const needle = query.toLowerCase();
    if (!needle) return [];
    const named = routes
      .filter((r) => r.label.toLowerCase().includes(needle))
      .slice(0, 4)
      .map((r) => ({ key: `page:${r.to}`, to: r.to, page: { label: r.label } }));
    const seen = new Set(named.map((p) => p.to));
    const found = results
      .filter((r) => r.kind === PAGE_KIND && !seen.has(r.path))
      .map((r) => ({ key: `page:${r.path}`, to: r.path, page: { label: r.title, text: r.text } }));
    return [...named, ...found];
  }, [routes, query, results]);

  const items = useMemo(
    () => [
      ...pages,
      ...results.filter((r) => r.kind !== PAGE_KIND).map((r) => ({ key: r.uri, to: r.path, result: r })),
    ],
    [pages, results],
  );

  useEffect(() => setActive(-1), [query, filters]);

  useEffect(() => {
    if (active < 0) return;
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // Close first and navigate two frames later, as the nav dock does, so the
  // sheet's closing slide starts before the next page's render holds the
  // main thread. A modified click (new tab, new window) is left to the link.
  const go = useCallback(
    (to, event) => {
      if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0)) return;
      event?.preventDefault();
      closePanel();
      requestAnimationFrame(() => requestAnimationFrame(() => navigate(to)));
    },
    [closePanel, navigate],
  );

  function handleKeyDown(e) {
    if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault();
      setActive((i) => (i + 1) % items.length);
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (active >= 0 && items[active]) return go(items[active].to);
    if (coarsePointer()) {
      runSearch(url);
      inputRef.current?.blur();
      return undefined;
    }
    if (items.length && !stale) return go(items[0].to);
    runSearch(url);
    return undefined;
  }

  function handleClear() {
    setDraft('');
    inputRef.current?.focus();
  }

  let status = null;
  if (query.length < MIN_QUERY) {
    status = coarsePointer() ? null : (
      <>
        <kbd>↑</kbd>
        <kbd>↓</kbd> to choose · <kbd>Enter</kbd> to open · <kbd>Esc</kbd> to close
      </>
    );
  } else if (answer.status === 'error' && !stale) {
    status = 'Search isn’t working right now.';
  } else if (stale) {
    status = 'Searching…';
  } else if (answer.status === 'done' && !items.length) {
    status = filtered ? 'Nothing found with these filters.' : 'Nothing found.';
  }

  const listId = 'chrome-search-results';
  const view = {
    items,
    active,
    setActive,
    go,
    listRef,
    listId,
    context,
    stale: stale && results.length > 0,
    filters,
    setFilters,
    showFilters: query.length >= MIN_QUERY,
  };

  return (
    <BottomSheet
      open={open}
      onClose={closePanel}
      title="Search"
      id="chrome-search-sheet"
      className={`search-sheet-panel search-v-${VARIANT}`}
      bodyClassName="search-sheet-content"
    >
      <form className="search-sheet-form" onSubmit={handleSubmit} role="search">
        <div className="search-sheet-field">
          <Search size={18} aria-hidden="true" className="search-sheet-icon" />
          <input
            ref={inputRef}
            type="search"
            name="q"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search everything on dame.is"
            aria-label="Search everything on dame.is"
            aria-controls={listId}
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {draft && (
            <button type="button" className="search-sheet-clear" onClick={handleClear} aria-label="Clear search">
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        {status && (
          <p className="search-sheet-hint gutter" role="status">
            {status}
          </p>
        )}
      </form>
      {VARIANT === 'b' ? (
        <GroupedView {...view} />
      ) : VARIANT === 'c' ? (
        <StackedView {...view} />
      ) : VARIANT === 'd' ? (
        <TabbedView {...view} />
      ) : VARIANT === 'e' ? (
        <PreviewView {...view} />
      ) : (
        <LedgerView {...view} />
      )}
    </BottomSheet>
  );
}

// ---------------------------------------------------------------------------
// Pieces every layout uses

function Pictures({ result, size = 'small' }) {
  const pictures = resultPictures(result);
  if (!pictures.length) return null;
  return (
    <span className={`search-pictures is-${size}`}>
      {pictures.slice(0, 4).map((p) => (
        <img key={p.src} src={p.src} alt={p.alt} loading="lazy" decoding="async" />
      ))}
    </span>
  );
}

function LinkCard({ result }) {
  const link = resultLink(result);
  if (!link) return null;
  return (
    <span className="search-link">
      {link.thumb && <img src={link.thumb} alt="" loading="lazy" decoding="async" />}
      <span className="search-link-words">
        <span className="search-link-title">{link.title}</span>
        <span className="search-link-host">{link.host}</span>
      </span>
    </span>
  );
}

/** What a reply answers or a post quotes, as Bluesky has it now. */
function Context({ result, context }) {
  const lines = [];
  for (const [field, verb] of [
    ['parent', 'replying to'],
    ['quote', 'quoting'],
  ]) {
    const uri = result.meta?.[field];
    if (!uri) continue;
    const post = context.get(uri);
    // The post before it in Dame's own thread.
    const own = field === 'parent' && uri.startsWith(`at://${ME_DID}/`);
    const who = own ? 'continuing a thread' : verb;
    lines.push(
      <span key={field} className="search-context">
        {!post ? (
          <span className="search-context-who">{own ? who : `${verb} a post`}</span>
        ) : post.missing ? (
          <span className="search-context-who">{own ? who : `${verb} a deleted post`}</span>
        ) : (
          <>
            <span className="search-context-who">{own ? `${who}:` : `${verb} @${post.handle}`}</span>{' '}
            <span className="search-context-text">{post.text}</span>
          </>
        )}
      </span>,
    );
  }
  return lines.length ? <>{lines}</> : null;
}

/** The result's own words: a title over its text, or just the text. */
function Words({ result, clamp = 3 }) {
  const { title, kind } = result;
  // Blank lines would spend the few lines a preview has.
  const text = result.text.replace(/\n\s*\n+/g, '\n');
  const lead = kind === 'listening' && text ? `by ${text}` : text;
  const plays = resultCount(result);
  return (
    <span className="search-words">
      {title && <span className="search-title">{title}</span>}
      {lead && (
        <span className={title ? 'search-sub' : 'search-text'} style={{ WebkitLineClamp: clamp }}>
          {lead}
        </span>
      )}
      {plays && <span className="search-sub">{plays}</span>}
    </span>
  );
}

const dateOf = (result) => (result.createdAt ? formatDateShort(result.createdAt) : '');

function BlueskyLink({ result }) {
  const href = blueskyUrl(result);
  if (!href) return null;
  return (
    <a className="search-bsky" href={href} target="_blank" rel="noreferrer">
      on Bluesky
    </a>
  );
}

/** A page row: the same in every layout. */
function PageRow({ item }) {
  return (
    <span className="search-page">
      <span className="search-page-label">{item.page.label}</span>
      {item.page.text && <span className="search-page-text">{item.page.text}</span>}
    </span>
  );
}

/** One list row, with the link that is the option and any links beside it. */
function Row({ item, i, view, className = '', children, after = null }) {
  const { active, setActive, go, listId } = view;
  return (
    <li
      className={`search-row ${className}${after ? ' has-aside' : ''}${i === active ? ' is-active' : ''}`}
      onMouseMove={() => i !== active && setActive(i)}
    >
      <Link
        to={item.to}
        id={`${listId}-${i}`}
        data-index={i}
        className="search-row-link"
        onClick={(e) => go(item.to, e)}
      >
        {children}
      </Link>
      {after}
    </li>
  );
}

function List({ view, children, className = '' }) {
  if (!view.items.length) return null;
  return (
    <ul
      ref={view.listRef}
      id={view.listId}
      className={`search-sheet-results ${className}${view.stale ? ' is-stale' : ''}`}
      aria-label="Results"
    >
      {children}
    </ul>
  );
}

function toggleKind(filters, kind) {
  const has = filters.kinds.includes(kind);
  return { ...filters, kinds: has ? filters.kinds.filter((k) => k !== kind) : [...filters.kinds, kind] };
}

// ---------------------------------------------------------------------------
// A: the ledger. Verb in the margin, the thing, the date; filters as a line of
// words under the field.

function LedgerView(view) {
  const { items, filters, setFilters, context, showFilters } = view;
  return (
    <>
      {showFilters && (
        <div className="search-a-filters" role="group" aria-label="Filters">
          <button
            type="button"
            aria-pressed={!filters.kinds.length}
            onClick={() => setFilters({ ...filters, kinds: [] })}
          >
            everything
          </button>
          {SEARCH_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={filters.kinds.includes(k)}
              onClick={() => setFilters(toggleKind(filters, k))}
            >
              {k}
            </button>
          ))}
          <span className="search-a-sep" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={!filters.replies}
            onClick={() => setFilters({ ...filters, replies: !filters.replies })}
          >
            no replies
          </button>
          <button
            type="button"
            aria-pressed={filters.sort === 'new'}
            onClick={() => setFilters({ ...filters, sort: filters.sort === 'new' ? 'best' : 'new' })}
          >
            newest first
          </button>
        </div>
      )}
      <List view={view} className="search-a-list">
        {items.map((item, i) =>
          item.page ? (
            <Row key={item.key} item={item} i={i} view={view} className="search-a-row">
              <span className="search-a-verb">page</span>
              <PageRow item={item} />
              <span className="search-a-date" />
            </Row>
          ) : (
            <Row
              key={item.key}
              item={item}
              i={i}
              view={view}
              className="search-a-row"
              after={<BlueskyLink result={item.result} />}
            >
              <span className="search-a-verb">{resultLabel(item.result)}</span>
              <span className="search-a-body">
                <Context result={item.result} context={context} />
                <Words result={item.result} />
                <LinkCard result={item.result} />
                <Pictures result={item.result} />
              </span>
              <span className="search-a-date">{dateOf(item.result)}</span>
            </Row>
          ),
        )}
      </List>
    </>
  );
}

// ---------------------------------------------------------------------------
// B: grouped by kind, the best group first. A group's heading narrows the
// search to it.

function GroupedView(view) {
  const { items, filters, setFilters, context } = view;
  const single = filters.kinds.length === 1 ? filters.kinds[0] : null;
  const groups = [];
  const byLabel = new Map();
  items.forEach((item, i) => {
    const label = item.page ? 'pages' : item.result.kind;
    if (!byLabel.has(label)) {
      const g = { label, rows: [] };
      byLabel.set(label, g);
      groups.push(g);
    }
    byLabel.get(label).rows.push({ item, i });
  });
  const cap = single ? Infinity : 3;
  return (
    <>
      {single && (
        <div className="search-b-narrowed">
          <span>Only {single}</span>
          <button type="button" onClick={() => setFilters({ ...filters, kinds: [] })}>
            show everything
          </button>
        </div>
      )}
      <List view={view} className="search-b-list">
        {groups.map((g) => (
          <li key={g.label} className="search-b-group">
            <div className="search-b-head">
              <span className="search-b-label">{g.label}</span>
              {!single && g.label !== 'pages' && g.rows.length > cap && (
                <button type="button" onClick={() => setFilters({ ...filters, kinds: [g.label] })}>
                  all {g.rows.length}
                </button>
              )}
            </div>
            <ul>
              {g.rows.slice(0, cap).map(({ item, i }) =>
                item.page ? (
                  <Row key={item.key} item={item} i={i} view={view} className="search-b-row">
                    <PageRow item={item} />
                  </Row>
                ) : (
                  <Row key={item.key} item={item} i={i} view={view} className="search-b-row">
                    <span className="search-b-body">
                      <Context result={item.result} context={context} />
                      <Words result={item.result} clamp={2} />
                      <span className="search-b-date">{dateOf(item.result)}</span>
                    </span>
                    <Pictures result={item.result} size="square" />
                  </Row>
                ),
              )}
            </ul>
          </li>
        ))}
      </List>
      {view.showFilters && (
        <div className="search-b-sort" role="group" aria-label="Order">
          <button type="button" aria-pressed={filters.sort === 'best'} onClick={() => setFilters({ ...filters, sort: 'best' })}>
            best match
          </button>
          <button type="button" aria-pressed={filters.sort === 'new'} onClick={() => setFilters({ ...filters, sort: 'new' })}>
            newest
          </button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// C: one column, a caption line over each result; filters behind a button.

function StackedView(view) {
  const { items, filters, setFilters, context, showFilters } = view;
  const [open, setOpen] = useState(false);
  const n = filters.kinds.length + (filters.replies ? 0 : 1) + (filters.sort === 'new' ? 1 : 0);
  return (
    <>
      {showFilters && (
        <div className="search-c-bar">
          <button type="button" className="search-c-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {n ? `Filters (${n})` : 'Filters'}
          </button>
          {n > 0 && (
            <button type="button" className="search-c-reset" onClick={() => setFilters(NO_FILTERS)}>
              clear
            </button>
          )}
        </div>
      )}
      {showFilters && open && (
        <fieldset className="search-c-panel">
          <legend className="visually-hidden">Filters</legend>
          <div className="search-c-kinds">
            {SEARCH_KINDS.map((k) => (
              <label key={k}>
                <input type="checkbox" checked={filters.kinds.includes(k)} onChange={() => setFilters(toggleKind(filters, k))} />
                {k}
              </label>
            ))}
          </div>
          <label>
            <input
              type="checkbox"
              checked={filters.replies}
              onChange={() => setFilters({ ...filters, replies: !filters.replies })}
            />
            include replies
          </label>
          <span className="search-c-order">
            <label>
              <input type="radio" name="search-sort" checked={filters.sort === 'best'} onChange={() => setFilters({ ...filters, sort: 'best' })} />
              best match
            </label>
            <label>
              <input type="radio" name="search-sort" checked={filters.sort === 'new'} onChange={() => setFilters({ ...filters, sort: 'new' })} />
              newest
            </label>
          </span>
        </fieldset>
      )}
      <List view={view} className="search-c-list">
        {items.map((item, i) =>
          item.page ? (
            <Row key={item.key} item={item} i={i} view={view} className="search-c-row">
              <PageRow item={item} />
            </Row>
          ) : (
            <Row key={item.key} item={item} i={i} view={view} className="search-c-row" after={<BlueskyLink result={item.result} />}>
              <span className="search-c-caption">
                {resultLabel(item.result)} · {dateOf(item.result)}
              </span>
              <Context result={item.result} context={context} />
              <Words result={item.result} />
              <LinkCard result={item.result} />
              <Pictures result={item.result} />
            </Row>
          ),
        )}
      </List>
    </>
  );
}

// ---------------------------------------------------------------------------
// D: a strip of kinds to pick one from; pictures lead each row.

function TabbedView(view) {
  const { items, filters, setFilters, context, showFilters } = view;
  const current = filters.kinds.length === 1 ? filters.kinds[0] : null;
  return (
    <>
      {showFilters && (
        <div className="search-d-tabs" role="group" aria-label="Kind">
          {[null, ...SEARCH_KINDS].map((k) => (
            <button
              key={k || 'all'}
              type="button"
              aria-pressed={current === k}
              onClick={() => setFilters({ ...filters, kinds: k ? [k] : [] })}
            >
              {k || 'everything'}
            </button>
          ))}
          <select
            className="search-d-sort"
            aria-label="Order"
            value={filters.sort}
            onChange={(e) => setFilters({ ...filters, sort: e.target.value })}
          >
            <option value="best">best match</option>
            <option value="new">newest</option>
          </select>
        </div>
      )}
      <List view={view} className="search-d-list">
        {items.map((item, i) =>
          item.page ? (
            <Row key={item.key} item={item} i={i} view={view} className="search-d-row">
              <span className="search-d-thumb is-empty" aria-hidden="true" />
              <PageRow item={item} />
            </Row>
          ) : (
            <Row key={item.key} item={item} i={i} view={view} className="search-d-row">
              <span className={`search-d-thumb${resultPictures(item.result).length ? '' : ' is-empty'}`}>
                <Pictures result={item.result} size="square" />
              </span>
              <span className="search-d-body">
                <span className="search-d-caption">
                  {current ? '' : `${resultLabel(item.result)} · `}
                  {dateOf(item.result)}
                </span>
                <Context result={item.result} context={context} />
                <Words result={item.result} clamp={2} />
              </span>
            </Row>
          ),
        )}
      </List>
    </>
  );
}

// ---------------------------------------------------------------------------
// E: a list of one-liners and, on a wide screen, the chosen one in full
// beside it.

function PreviewView(view) {
  const { items, active, filters, setFilters, context, showFilters } = view;
  const shown = items[active >= 0 ? active : 0];
  return (
    <>
      {showFilters && (
        <div className="search-e-filters">
          <select
            aria-label="Kind"
            value={filters.kinds[0] || ''}
            onChange={(e) => setFilters({ ...filters, kinds: e.target.value ? [e.target.value] : [] })}
          >
            <option value="">everything</option>
            {SEARCH_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select aria-label="Order" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value })}>
            <option value="best">best match</option>
            <option value="new">newest</option>
          </select>
          <label>
            <input type="checkbox" checked={filters.replies} onChange={() => setFilters({ ...filters, replies: !filters.replies })} />
            replies
          </label>
        </div>
      )}
      <div className="search-e-split">
        <List view={view} className="search-e-list">
          {items.map((item, i) =>
            item.page ? (
              <Row key={item.key} item={item} i={i} view={view} className="search-e-row">
                <span className="search-e-verb">page</span>
                <span className="search-e-line">{item.page.label}</span>
              </Row>
            ) : (
              <Row key={item.key} item={item} i={i} view={view} className="search-e-row">
                <span className="search-e-verb">{resultLabel(item.result)}</span>
                <span className="search-e-line">{item.result.title || item.result.text}</span>
                <span className="search-e-date">{dateOf(item.result)}</span>
              </Row>
            ),
          )}
        </List>
        {shown && (
          <aside className={`search-e-preview${view.stale ? ' is-stale' : ''}`} aria-label="Preview">
            {shown.page ? (
              <PageRow item={shown} />
            ) : (
              <>
                <span className="search-e-caption">
                  {resultLabel(shown.result)} · {dateOf(shown.result)}
                </span>
                <Context result={shown.result} context={context} />
                <Words result={shown.result} clamp={12} />
                <LinkCard result={shown.result} />
                <Pictures result={shown.result} size="large" />
                <span className="search-e-actions">
                  <Link to={shown.to} onClick={(e) => view.go(shown.to, e)}>
                    Open
                  </Link>
                  <BlueskyLink result={shown.result} />
                </span>
              </>
            )}
          </aside>
        )}
      </div>
    </>
  );
}

// Memoised: it takes no props, and the bottom bar that renders it re-renders
// as the page scrolls.
export default memo(SearchSheet);
