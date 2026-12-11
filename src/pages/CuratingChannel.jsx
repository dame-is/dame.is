import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Play } from 'lucide-react';
import PageShell from '../components/PageShell.jsx';
import Lightbox from '../components/Lightbox.jsx';
import SortSwitch from '../components/SortSwitch.jsx';
import { CreatingGridSkeleton } from '../components/Skeleton.jsx';
import { useCuratingGallery } from '../hooks/useCuratingGallery.js';
import { useSortParam } from '../hooks/useSortParam.js';
import { toAtUri } from '../lib/atproto.js';
import {
  arenaText,
  orderBlocks,
  resolveBlockOrder,
  BLOCK_ORDERS,
  galleryFacts,
  blockName,
  blockCopy,
  blockCredit,
  blockPath,
  reverseImageSearchUrl,
} from '../lib/arena.js';
import { videoEmbedSrc } from '../lib/videoEmbed.js';
import { ME_DID, COLLECTIONS } from '../config.js';
import './Curating.css';

// The player for an Embed block whose host we can frame (YouTube, Vimeo);
// null for the rest, which open as their preview image like a link does.
// Autoplays — the reader clicked the tile to watch it.
function playerSrc(b) {
  if (b.type !== 'embed') return null;
  const src = videoEmbedSrc(b.sourceUrl);
  return src ? `${src}?autoplay=1` : null;
}

export default function CuratingChannel() {
  const { slug } = useParams();
  const [lightbox, setLightbox] = useState(-1);

  const { items, status } = useCuratingGallery(slug);

  // One seed for the visit. A gallery paints from the build snapshot and then
  // again from are.na, and a re-render (opening the lightbox) paints a third
  // time — an unseeded shuffle would deal the page anew each time, under the
  // reader. Fresh per mount, so "random" still means a different gallery when
  // you come back.
  const [shuffleSeed] = useState(() => Math.floor(Math.random() * 2 ** 32));
  const gallery = items?.notFound ? null : items?.gallery || null;
  // The record's blockOrder is where the gallery starts (newest when it names
  // none); the sort switch at the top lets a reader take it elsewhere. Pins
  // lead whichever order is picked.
  const [sort, setSort] = useSortParam(resolveBlockOrder(gallery?.blockOrder), resolveBlockOrder);
  const blocks = useMemo(
    () =>
      orderBlocks(gallery ? items?.blocks : [], {
        order: sort,
        pinned: gallery?.pinnedBlockIds,
        seed: shuffleSeed,
      }),
    [items, gallery, sort, shuffleSeed],
  );

  if (status === 'loading') {
    return (
      <PageShell headTitle={`${slug} — dame.is`}>
        <CreatingGridSkeleton cells={9} />
      </PageShell>
    );
  }

  // A transient failure (snapshot and are.na both out of reach) must not read
  // as "not found" — not in the page, and not in the tab or history either,
  // where a shared link would carry it. Keep the URL and offer another go, as
  // the other detail pages do. Only a resolved-but-absent gallery is a 404.
  if (status === 'error') {
    return (
      <PageShell
        title="Couldn’t load this right now"
        headTitle="Couldn’t load — dame.is"
      >
        <p>
          Couldn&rsquo;t load this gallery right now — refresh to try again.
        </p>
        <p>
          <button type="button" onClick={() => window.location.reload()}>
            Refresh
          </button>{' '}
          <Link to="/curating">Back to curating.</Link>
        </p>
      </PageShell>
    );
  }

  if (!items || items.notFound) {
    return (
      <PageShell title="Gallery not found" headTitle="Not found — dame.is">
        <p>
          No gallery with slug <code>{slug}</code>.{' '}
          <Link to="/curating">Back to curating.</Link>
        </p>
      </PageShell>
    );
  }

  const { truncated, recordCid } = items;

  return (
    <PageShell
      title={arenaText(gallery.title) || undefined}
      intro={arenaText(gallery.description) || undefined}
      // Register the backing arena-channel record so owner edit mode offers
      // "Edit page" for this gallery. The rkey is the slug, so the at-uri is
      // deterministic even before the live fetch resolves.
      atUri={toAtUri({ did: ME_DID, collection: COLLECTIONS.arenaChannel, rkey: slug })}
      cid={recordCid || undefined}
      headTitle={`${gallery.title} — dame.is`}
      facts={galleryFacts(gallery).join(' · ') || undefined}
    >
      {gallery.blockCount > 1 && (
        <div className="curating-channel-meta gutter">
          <SortSwitch
            value={sort}
            options={BLOCK_ORDERS}
            onChange={setSort}
            label="Sort the blocks by"
          />
        </div>
      )}

      {blocks.length === 0 ? (
        <p className="feed-empty">No blocks in this gallery yet.</p>
      ) : (
        <>
          <ul className="curating-block-grid reveal-stagger">
            {blocks.map((b, i) => {
              // A text tile opens in the lightbox too, as a card of its words,
              // since a long one is cut off on the tile. Its name starts with
              // the words it shows, as a captioned tile's does.
              if (b.type === 'text') {
                return (
                  <li key={b.id} className="curating-block">
                    <button
                      type="button"
                      className="curating-block-button curating-text-card"
                      onClick={() => setLightbox(i)}
                      aria-label={`${blockCopy(b, gallery).title}, read in full`}
                    >
                      <span>{b.text}</span>
                    </button>
                  </li>
                );
              }
              // Image / link / embed tile — opens the lightbox at its place in
              // the gallery. A link or embed tile is captioned with the page
              // title, falling back to its domain.
              const caption = b.type === 'link' || b.type === 'embed' ? blockName(b) || null : null;
              const playable = Boolean(playerSrc(b));
              const noun = playable ? 'video' : 'image';
              // A captioned tile's name starts with its caption, so what's on
              // screen is what a screen reader says and what voice control
              // can be told to press; a bare image tile names its picture.
              const label = caption
                ? `${caption}, view ${noun}`
                : b.alt
                  ? `View ${noun}: ${b.alt}`
                  : `View ${noun} ${i + 1}`;
              const img = (
                <img
                  src={b.thumb.src}
                  srcSet={b.thumb.src2x ? `${b.thumb.src2x} 2x` : undefined}
                  alt={b.alt}
                  loading="lazy"
                  decoding="async"
                />
              );
              return (
                <li key={b.id} className="curating-block">
                  <button
                    type="button"
                    className="curating-block-button"
                    onClick={() => setLightbox(i)}
                    aria-label={label}
                  >
                    {playable ? (
                      <span className="curating-block-media">
                        {img}
                        <span className="curating-block-play" aria-hidden="true">
                          <Play />
                        </span>
                      </span>
                    ) : (
                      img
                    )}
                    {caption && <span className="curating-block-domain gutter">{caption}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {truncated && (
            <p className="curating-truncated gutter">
              Showing the first {blocks.length} blocks.
            </p>
          )}
          <Lightbox
            open={lightbox >= 0}
            index={Math.max(0, lightbox)}
            onClose={() => setLightbox(-1)}
            images={blocks.map((b) => {
              if (b.type === 'text') {
                return {
                  text: b.text,
                  alt: blockCopy(b, gallery).title,
                  credit: blockCredit(b),
                  recordHref: blockPath(slug, b.id),
                  recordLabel: 'page',
                };
              }
              const embedSrc = playerSrc(b);
              // A player sizes to its own aspect, not the preview image's
              // (YouTube's is a letterboxed 4:3 frame around a 16:9 video).
              const size = embedSrc ? b.embed || {} : b;
              return {
                src: b.large,
                alt: b.alt,
                // What the block is called, or the channel when it is only a
                // filename ("0_0-1-.jpeg"), which says nothing.
                caption: blockName(b) || gallery?.title || undefined,
                credit: blockCredit(b, size),
                width: size.width || undefined,
                height: size.height || undefined,
                thumb: b.thumb?.src || undefined,
                // The block's own page, to send somebody one block rather than
                // the whole gallery. Its link unfurls as the block.
                recordHref: blockPath(slug, b.id),
                recordLabel: 'page',
                sourceUrl: b.sourceUrl || undefined,
                embedSrc: embedSrc || undefined,
                // Reverse-searching a video's poster frame finds nothing worth
                // having, so embeds keep only their source link.
                searchUrl: b.type === 'embed' ? undefined : reverseImageSearchUrl(b.large),
              };
            })}
          />
        </>
      )}
    </PageShell>
  );
}
