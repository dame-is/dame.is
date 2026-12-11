import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import Modal from './Modal.jsx';
import { useOverlayHistory } from '../hooks/useOverlayHistory.js';
import './Lightbox.css';

/**
 * Image lightbox. Built on top of <Modal />, so it inherits the scrim
 * click + Escape dismiss and the symmetric enter/exit animation.
 *
 * Pass either a single image as the first/only entry, or an array — when
 * there's more than one, prev/next chevrons and arrow-key navigation
 * appear. The image itself doesn't dismiss on click so the reader can
 * actually rest their eyes on it; close happens via scrim, Escape, or
 * the explicit close button.
 *
 * Each entry is `{ src, alt }` plus optional extras:
 *   - `width` / `height`: intrinsic dimensions. Passed through as <img>
 *     attributes so the browser reserves the final display box before the
 *     file arrives — without them the image pops from a dot to full size.
 *   - `thumb`: a small already-cached variant painted behind the full image
 *     while it loads (grid thumbnails are ideal).
 *   - `sourceUrl` / `searchUrl`: add "source" / "reverse image search" links
 *     to the control bar. Only the curated galleries (/curating) pass these:
 *     their blocks come from elsewhere and pointing at where is the point.
 *     Everywhere else the picture is the site's own, so the viewer stays
 *     bare — image, navigation, close.
 *   - `recordHref`: the picture's own record page (a moth's observation, the
 *     post a photo came in), linked as "record" in the control bar, so a
 *     plate opened from a grid leads to what it is a plate of. Left out on
 *     the page it would link to. `recordLabel` renames the link where the
 *     page isn't a record: a curated block's is "page".
 *   - `embedSrc`: a video player URL (YouTube/Vimeo). The entry plays in an
 *     iframe instead of showing `src`, which is then only its poster in the
 *     grid. `width` / `height` give the player's aspect (16:9 without them).
 *   - `text`: words in place of a picture. The entry needs no `src` and opens
 *     as a card of text, scrolling when it runs long, so a curated gallery's
 *     text blocks step along with its pictures.
 *
 * The links ("page", "source", "reverse image search") sit in the control bar
 * on a wide screen. On a phone they move under the caption, where they can
 * wrap, so the arrows and close button always fit on the bar's one line.
 */
export default function Lightbox({ open, onClose, images, index = 0 }) {
  const list = Array.isArray(images) ? images.filter((im) => im?.src || im?.text) : [];
  const count = list.length;
  const [active, setActive] = useState(index);
  const [loadedSrcs, setLoadedSrcs] = useState(() => new Set());
  const reduce = useReducedMotion();
  const { pathname } = useLocation();
  // Back closes the photo rather than leaving the gallery behind it (MOB-04).
  useOverlayHistory(open, onClose);
  // The control bar renders beside the Modal panel rather than inside it (a
  // scale transform on the panel would trap the fixed bar inside the panel's
  // box). Handing this ref to the Modal's focus trap keeps the controls inside
  // the lightbox's Tab cycle from there.
  const controlsRef = useRef(null);
  // The set of already-painted sources is mirrored in a ref so `markLoaded`
  // can bail BEFORE enqueueing an update. That guard has to live outside the
  // state updater: the `ref` callback below is an inline closure, so React
  // detaches and re-attaches it on every render, and a cached image reports
  // `complete` synchronously at attach time (WebKit does this reliably) — so
  // an updater-only guard enqueues one update per render forever. Because each
  // pass rebuilds the queue from the base state and returns a *fresh* Set, no
  // two passes are `Object.is`-equal, React never bails out, and the cascade
  // dies as "Maximum update depth exceeded" instead. Guarding here means a
  // known-loaded src enqueues nothing at all.
  const loadedRef = useRef(loadedSrcs);
  const markLoaded = useCallback((src) => {
    if (!src || loadedRef.current.has(src)) return;
    const next = new Set(loadedRef.current).add(src);
    loadedRef.current = next;
    setLoadedSrcs(next);
  }, []);

  // Sync external index changes (e.g. opening to a different starting
  // image without unmounting). Also re-clamp when the source list shrinks.
  useEffect(() => {
    if (!open) return;
    setActive(Math.min(Math.max(0, index), Math.max(0, count - 1)));
  }, [open, index, count]);

  /**
   * Dismiss on a click anywhere in the panel except the photo itself.
   *
   * The lightbox panel is not a surface, it's a transparent stage: 1200px
   * wide, the height of the viewport, with the photo centred in it. Modal
   * only dismisses clicks that land on modal-root — which means the couple
   * of hundred pixels either side of the photo LOOK like the blurred
   * backdrop and behave like the panel, swallowing the click. Tapping to
   * close then worked or didn't depending on how far out you happened to
   * tap, which reads as "it takes two or three taps".
   *
   * The photo stays inert on purpose: a reader can rest their eyes on it,
   * and a drag across it can't close the viewer out from under them.
   */
  const dismissOutsideImage = useCallback(
    (e) => {
      // The links under the caption (on a phone) are tapped, not dismissed.
      if (e.target.closest?.('.lightbox-frame, .lightbox-caption-links')) return;
      onClose?.();
    },
    [onClose],
  );

  const prev = useCallback(() => {
    if (count < 2) return;
    setActive((i) => (i - 1 + count) % count);
  }, [count]);
  const next = useCallback(() => {
    if (count < 2) return;
    setActive((i) => (i + 1) % count);
  }, [count]);

  // Swiping steps through the images, as the arrow keys do. Off under
  // reduced motion, where the arrows and keys still work. A swipe swallows
  // the click it ends on, so it never also dismisses the lightbox.
  const swipe = useRef(null);
  const swiped = useRef(false);
  const onPointerDown = (e) => {
    if (reduce || count < 2 || e.pointerType === 'mouse') return;
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped.current = true;
      if (dx < 0) next();
      else prev();
    }
  };

  useEffect(() => {
    if (!open || count < 2) return;
    function onKey(e) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        next();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, count, prev, next]);

  if (count === 0) return null;
  const current = list[active] || list[0];
  const alt = current.alt || '';
  // With intrinsic dimensions we can size the frame before the file
  // arrives: natural width, clamped by the panel width and by the
  // viewport-height budget (transferred through the aspect ratio).
  //
  // Without them the frame takes the SIZER's intrinsic box instead, and that
  // is a real difference, not a shrug. Only the curated galleries carry
  // dimensions (are.na hands them over with the block), so only they fill the
  // viewport. Everything else — a moth, an observation, an illustration in a
  // post — sizes to its thumb: iNaturalist's `medium` is 500×375, so a moth
  // opens at 500 CSS px on a desktop of any width, scaled down to fit on a
  // phone.
  //
  // Small, and deliberately so: 500 CSS px against the 1024px `large` this
  // viewer loads is ~2× coverage on a retina screen, i.e. pixel-sharp. Filling
  // a 2560px monitor would mean serving `original` — 2048px and 2.8MB a photo,
  // times however many the arrow keys walk through — or the same 1024px file
  // stretched to half density. Both were considered and neither was worth it.
  // If you came here to "fix" the small photo, that's the trade you're making.
  const embed = current.embedSrc || null;
  const text = !embed && current.text ? String(current.text) : null;
  const ratio =
    current.width > 0 && current.height > 0
      ? current.width / current.height
      : embed
        ? 16 / 9
        : null;
  // A player's width/height is its aspect, not a resolution to stay under, so
  // a video fills the stage rather than capping at the 640px are.na quotes.
  // A text card takes the reading measure, narrowed to fit a phone.
  const frameStyle = text
    ? { width: 'min(100%, var(--measure))' }
    : ratio
      ? {
          width: embed
            ? `min(100%, calc(var(--lightbox-maxh) * ${ratio.toFixed(5)}))`
            : `min(${current.width}px, 100%, calc(var(--lightbox-maxh) * ${ratio.toFixed(5)}))`,
        }
      : undefined;
  // The sizer holds the frame's box open. When the intrinsic ratio is known it
  // reserves the exact box immediately (before any pixels arrive); otherwise it
  // sizes to the thumb's own aspect once that small, already-cached image
  // paints — either way the full-res photo fades in over a sized, visible
  // frame instead of a collapsed box (the old "flash on open").
  const sizerStyle = ratio
    ? { width: '100%', aspectRatio: `${current.width} / ${current.height}` }
    : undefined;
  const noun = embed ? 'Video' : text ? 'Text' : 'Image';
  const label = alt
    ? `${noun}: ${alt}`
    : count > 1
      ? `${noun} ${active + 1} of ${count}`
      : noun;

  // Where the picture is from and where it can be followed: in the bar on a
  // wide screen, under the caption on a phone (Lightbox.css).
  const showRecord = Boolean(current.recordHref && current.recordHref !== pathname);
  const hasLinks = showRecord || Boolean(current.sourceUrl) || Boolean(current.searchUrl);
  const linkClass = 'lightbox-controls-link';
  const links = hasLinks ? (
    <>
      {showRecord && (
        <Link to={current.recordHref} className={linkClass}>
          {current.recordLabel || 'record'}
        </Link>
      )}
      {current.sourceUrl && (
        <a href={current.sourceUrl} target="_blank" rel="noreferrer noopener" className={linkClass}>
          source
        </a>
      )}
      {current.searchUrl && (
        <a href={current.searchUrl} target="_blank" rel="noreferrer noopener" className={linkClass}>
          reverse image search
        </a>
      )}
    </>
  ) : null;

  // Control bar — pinned to the viewport bottom at the exact position +
  // height of the bottom chrome nav, on the same raised surface, so the nav
  // appears to morph into the photo controls when the lightbox opens (and back
  // on close). Rendered through the Modal's `outside` slot, inside the dialog
  // but not inside the scaled panel, and stacked above the scrim so it reads
  // as the persistent chrome the rest of the page dims behind.
  const controls = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="lightbox-controls"
          ref={controlsRef}
          className="lightbox-controls"
          role="group"
          aria-label="Image controls"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
          transition={{ duration: reduce ? 0 : 0.26, ease: [0.32, 0.72, 0, 1] }}
        >
          <div className="lightbox-controls-row">
            <div className="lightbox-controls-cluster lightbox-controls-links">
              {links}
            </div>

            <div className="lightbox-controls-spacer" aria-hidden="true" />

            {count > 1 && (
              <div className="lightbox-controls-cluster lightbox-controls-nav">
                <button
                  type="button"
                  className="lightbox-ctl"
                  onClick={prev}
                  aria-label="Previous image"
                >
                  <ChevronLeft
                    className="lightbox-ctl-glyph"
                    aria-hidden="true"
                  />
                </button>
                <span className="lightbox-controls-count">
                  {active + 1} / {count}
                </span>
                <button
                  type="button"
                  className="lightbox-ctl"
                  onClick={next}
                  aria-label="Next image"
                >
                  <ChevronRight
                    className="lightbox-ctl-glyph"
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}

            <button
              type="button"
              className="lightbox-ctl lightbox-ctl-close"
              onClick={onClose}
              aria-label="Close image"
            >
              <X className="lightbox-ctl-glyph" aria-hidden="true" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={label}
      motionPreset="scale"
      scrim="dark"
      className="lightbox-panel"
      scrimLabel="Close image"
      focusTrapRef={controlsRef}
      outside={controls}
    >
      <figure
        className="lightbox-figure"
        onClick={(e) => {
          if (swiped.current) {
            swiped.current = false;
            return;
          }
          dismissOutsideImage(e);
        }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          swipe.current = null;
        }}
      >
        <div className="lightbox-frame" style={frameStyle}>
          {text ? (
            // Keyed so stepping from one text to the next starts at its top.
            <div
              key={`text-${active}`}
              className={`lightbox-text${text.length <= 140 ? ' is-short' : ''}`}
            >
              {text}
            </div>
          ) : embed ? (
            // Keyed so stepping to the next video swaps the player outright
            // (stopping the last one) instead of navigating the old iframe.
            <iframe
              key={embed}
              src={embed}
              title={alt || 'Video'}
              className="lightbox-embed"
              style={{ aspectRatio: String(ratio) }}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          ) : (
            <>
              {/* In-flow sizer: the low-res thumb (already cached from the grid the
                  lightbox was opened from) gives the frame real dimensions the
                  instant it opens, so the full-resolution photo — which usually has
                  to download — fades in over a visible picture rather than a blank,
                  collapsed box. Decorative; the real alt lives on the full image
                  below. Falls back to the full src when a caller passes no thumb. */}
              <img
                src={current.thumb || current.src}
                alt=""
                aria-hidden="true"
                className="lightbox-sizer"
                decoding="async"
                style={sizerStyle}
              />
              <img
                key={current.src}
                src={current.src}
                alt={alt}
                className={`lightbox-image${loadedSrcs.has(current.src) ? ' is-loaded' : ''}`}
                decoding="async"
                onLoad={() => markLoaded(current.src)}
                ref={(el) => {
                  // onLoad can be missed for cache hits that complete before
                  // React attaches the handler; the ref callback catches those.
                  if (el?.complete && el.naturalWidth) markLoaded(current.src);
                }}
              />
            </>
          )}
        </div>
        {/* A tipped-in plate's caption: what it is, and where it came from. */}
        {(current.caption || current.credit) && (
          <figcaption className="lightbox-caption">
            {current.caption && <span className="lightbox-caption-title">{current.caption}</span>}
            {current.credit && <span className="lightbox-caption-credit">{current.credit}</span>}
          </figcaption>
        )}
        {links && <p className="lightbox-caption-links">{links}</p>}
      </figure>
    </Modal>
  );
}
