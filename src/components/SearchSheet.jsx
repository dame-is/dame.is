import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import BottomSheet from './BottomSheet.jsx';
import { useChromePanel } from '../hooks/useChromePanel.jsx';
import { useNavRoutes } from '../hooks/useNavRoutes.js';
import { recordPath } from '../lib/recordRoutes.js';
import { formatDateShort } from '../lib/time.js';
import './SearchSheet.css';

// Below this many characters a query isn't worth a request.
const MIN_QUERY = 2;
const DEBOUNCE_MS = 300;

// Answers already fetched this visit, by query, so retyping or reopening
// the sheet doesn't ask again.
const answers = new Map();

/** The query as /api/search reads it: whitespace collapsed, capped at 200. */
function normalize(q) {
  return q.replace(/\s+/g, ' ').trim().slice(0, 200);
}

const coarsePointer = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

/**
 * Site search, expanded up out of the bottom chrome bar's search button (see
 * useChromePanel) or opened with ⌘K / Ctrl+K. As you type it lists the nav
 * pages whose names match and, from /api/search, Dame's posts closest in
 * meaning to the query, from the whole post history.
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
  const [answer, setAnswer] = useState({ q: '', status: 'idle', posts: [] });
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const requestRef = useRef(null);

  const query = normalize(draft);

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

  const runSearch = useCallback((q) => {
    requestRef.current?.abort();
    if (q.length < MIN_QUERY) {
      setAnswer({ q, status: 'idle', posts: [] });
      return;
    }
    if (answers.has(q)) {
      setAnswer({ q, status: 'done', posts: answers.get(q) });
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    setAnswer((prev) => ({ ...prev, q, status: 'loading' }));
    fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body) => {
        const posts = Array.isArray(body?.results) ? body.results : [];
        answers.set(q, posts);
        setAnswer({ q, status: 'done', posts });
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') setAnswer({ q, status: 'error', posts: [] });
      });
  }, []);

  // Search a beat after typing stops.
  useEffect(() => {
    if (!open) return undefined;
    const id = setTimeout(() => runSearch(query), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [open, query, runSearch]);

  useEffect(() => () => requestRef.current?.abort(), []);

  const pages = useMemo(() => {
    const needle = query.toLowerCase();
    if (!needle) return [];
    return routes.filter((r) => r.label.toLowerCase().includes(needle)).slice(0, 4);
  }, [routes, query]);

  // Posts belong to the query they answered. Until the next answer arrives,
  // the last one stays up, dimmed, rather than the list emptying between
  // keystrokes.
  const posts = useMemo(
    () => (answer.q && query.length >= MIN_QUERY ? answer.posts : []),
    [answer, query],
  );
  const stale = answer.q !== query || answer.status === 'loading';
  const items = useMemo(
    () => [
      ...pages.map((r) => ({ key: `page:${r.to}`, to: r.to, page: r })),
      ...posts.map((p) => ({ key: `post:${p.rkey}`, to: recordPath('posting', p.rkey), post: p })),
    ],
    [pages, posts],
  );

  useEffect(() => setActive(-1), [query]);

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
      runSearch(query);
      inputRef.current?.blur();
      return undefined;
    }
    if (items.length && !stale) return go(items[0].to);
    runSearch(query);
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
  } else if (answer.status === 'error') {
    status = 'Search isn’t working right now.';
  } else if (answer.status === 'loading' && !items.length) {
    status = 'Searching…';
  } else if (answer.status === 'done' && answer.q === query && !items.length) {
    status = 'Nothing found.';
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
            placeholder="Search posts and pages"
            aria-label="Search posts and pages"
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
      {items.length > 0 && (
        <ul
          ref={listRef}
          id={listId}
          className={`search-sheet-results${stale && posts.length ? ' is-stale' : ''}`}
          aria-label="Results"
        >
          {items.map((item, i) => (
            <li key={item.key}>
              <Link
                to={item.to}
                id={`${listId}-${i}`}
                data-index={i}
                className={`search-sheet-result${i === active ? ' is-active' : ''}`}
                onClick={(e) => go(item.to, e)}
                onMouseMove={() => i !== active && setActive(i)}
              >
                {item.page ? (
                  <span className="search-sheet-page">{item.page.label}</span>
                ) : (
                  <>
                    <span className="search-sheet-date">{formatDateShort(item.post.createdAt)}</span>
                    <span className="search-sheet-text">{item.post.text}</span>
                  </>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
}

// Memoised: it takes no props, and the bottom bar that renders it re-renders
// as the page scrolls.
export default memo(SearchSheet);
