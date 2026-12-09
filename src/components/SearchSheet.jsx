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

  return (
    <BottomSheet
      open={open}
      onClose={closePanel}
      title="Search"
      id="chrome-search-sheet"
      className="search-sheet-panel"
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
      {query.length >= MIN_QUERY && <Filters filters={filters} setFilters={setFilters} />}
      {items.length > 0 && (
        <ul
          ref={listRef}
          id={listId}
          className={`search-sheet-results${stale ? ' is-stale' : ''}`}
          aria-label="Results"
        >
          {items.map((item, i) => (
            <li
              key={item.key}
              className={`search-row${i === active ? ' is-active' : ''}`}
              onMouseMove={() => i !== active && setActive(i)}
            >
              <Link
                to={item.to}
                id={`${listId}-${i}`}
                data-index={i}
                className="search-row-link"
                onClick={(e) => go(item.to, e)}
              >
                {item.page ? <PageRow page={item.page} /> : <ResultRow result={item.result} context={context} />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
}

// ---------------------------------------------------------------------------
// The filters and the rows

const toggle = (list, k) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);

/**
 * Which kinds to search, all of them or the ones chosen, then the two ways to
 * narrow or order them. "no replies" shows only while posts are searched,
 * since nothing else replies.
 */
function Filters({ filters, setFilters }) {
  const set = (change) => setFilters({ ...filters, ...change });
  const posts = !filters.kinds.length || filters.kinds.includes('posting');
  return (
    <div className="search-filters">
      <div className="search-kinds" role="group" aria-label="Kinds">
        <button type="button" aria-pressed={!filters.kinds.length} onClick={() => set({ kinds: [] })}>
          everything
        </button>
        {SEARCH_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={filters.kinds.includes(k)}
            onClick={() => set({ kinds: toggle(filters.kinds, k) })}
          >
            {k}
          </button>
        ))}
      </div>
      <div className="search-options" role="group" aria-label="Options">
        {posts && (
          <button type="button" aria-pressed={!filters.replies} onClick={() => set({ replies: !filters.replies })}>
            no replies
          </button>
        )}
        <button
          type="button"
          aria-pressed={filters.sort === 'new'}
          onClick={() => set({ sort: filters.sort === 'new' ? 'best' : 'new' })}
        >
          newest first
        </button>
      </div>
    </div>
  );
}

const dateOf = (result) => (result.createdAt ? formatDateShort(result.createdAt) : '');

/** A row of the ledger: the verb it's filed under, the thing, its date. */
function ResultRow({ result, context }) {
  return (
    <>
      <span className="search-verb">{resultLabel(result)}</span>
      <span className="search-body">
        <Context result={result} context={context} />
        <Words result={result} />
        <LinkCard result={result} />
        <Pictures result={result} />
      </span>
      <span className="search-date">{dateOf(result)}</span>
    </>
  );
}

function PageRow({ page }) {
  return (
    <>
      <span className="search-verb">page</span>
      <span className="search-body">
        <span className="search-page-label">{page.label}</span>
        {page.text && <span className="search-sub">{page.text}</span>}
      </span>
      <span className="search-date" />
    </>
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
function Words({ result }) {
  const { title, kind } = result;
  // Blank lines would spend the few lines a preview has.
  const text = result.text.replace(/\n\s*\n+/g, '\n');
  const lead = kind === 'listening' && text ? `by ${text}` : text;
  const plays = resultCount(result);
  return (
    <span className="search-words">
      {title && <span className="search-title">{title}</span>}
      {lead && <span className={title ? 'search-sub' : 'search-text'}>{lead}</span>}
      {plays && <span className="search-sub">{plays}</span>}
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

function Pictures({ result }) {
  const pictures = resultPictures(result);
  if (!pictures.length) return null;
  return (
    <span className="search-pictures">
      {pictures.slice(0, 4).map((p) => (
        <img key={p.src} src={p.src} alt={p.alt} loading="lazy" decoding="async" />
      ))}
    </span>
  );
}

// Memoised: it takes no props, and the bottom bar that renders it re-renders
// as the page scrolls.
export default memo(SearchSheet);
