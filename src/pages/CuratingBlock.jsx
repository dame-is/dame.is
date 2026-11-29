import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import PageShell from '../components/PageShell.jsx';
import { CreatingWorkSkeleton } from '../components/Skeleton.jsx';
import { useCuratingGallery } from '../hooks/useCuratingGallery.js';
import { resolvePds, getRecord, toAtUri } from '../lib/atproto.js';
import {
  arenaText,
  blockCopy,
  blockCredit,
  blockName,
  findBlock,
  reverseImageSearchUrl,
} from '../lib/arena.js';
import { videoEmbedSrc } from '../lib/videoEmbed.js';
import { ME_DID, COLLECTIONS, ARENA_MIRROR_BLOCK_NSID } from '../config.js';
import './Curating.css';

/**
 * The block's record in the are.na mirror on the PDS, `{ uri, cid }`, once
 * there is one. The mirror runs daily, so a block added since has none yet,
 * and the page names no record rather than one that isn't there.
 */
function useMirroredBlock(id) {
  const [found, setFound] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setFound(null);
    if (!id) return undefined;
    resolvePds(ME_DID)
      .then((pds) => getRecord(pds, { repo: ME_DID, collection: ARENA_MIRROR_BLOCK_NSID, rkey: String(id) }))
      .then((rec) => {
        if (!cancelled && rec?.uri) setFound({ uri: rec.uri, cid: rec.cid || null });
      })
      .catch(() => {
        /* not mirrored yet, or the PDS didn't answer: no record named */
      });
    return () => {
      cancelled = true;
    };
  }, [id]);
  return found;
}

/**
 * One block of a curating gallery, on a page of its own: the picture whole
 * (or the video, or the words), what it is and where it came from, and the
 * way back to the gallery it is one of.
 *
 * The block is read out of the gallery, from the same snapshot and live
 * are.na pull the gallery page reads, so a block that has left the channel
 * has no page here. That is also why the address names the gallery as well as
 * the block: are.na connects one block into any number of channels, and only
 * one of them is being looked at. The page's record is the block's copy in
 * the are.na mirror on the PDS, when it has one.
 *
 * The picture comes first and the title under it, as a plate is captioned.
 */
export default function CuratingBlock() {
  const { slug, block: blockId } = useParams();
  const { items, status } = useCuratingGallery(slug);
  const mirrored = useMirroredBlock(blockId);

  if (status === 'loading') {
    return (
      <PageShell headTitle={`${slug} — dame.is`}>
        <CreatingWorkSkeleton />
      </PageShell>
    );
  }

  if (status === 'error') {
    return (
      <PageShell title="Couldn’t load this right now" headTitle="Couldn’t load — dame.is">
        <p>
          Couldn&rsquo;t load this block right now. Refresh to try again.
        </p>
        <p>
          <button type="button" onClick={() => window.location.reload()}>
            Refresh
          </button>{' '}
          <Link to={`/curating/${encodeURIComponent(slug)}`}>Back to the gallery.</Link>
        </p>
      </PageShell>
    );
  }

  const gallery = items && !items.notFound ? items.gallery : null;
  const block = gallery ? findBlock(items.blocks, blockId) : null;

  if (!block) {
    return (
      <PageShell title="No block here" headTitle="Not found — dame.is">
        <p>
          {gallery ? (
            <>
              Nothing in {arenaText(gallery.title)} answers to <code>{blockId}</code>. It may have
              been taken out of the channel.{' '}
              <Link to={`/curating/${encodeURIComponent(slug)}`}>Back to the gallery.</Link>
            </>
          ) : (
            <>
              No gallery with slug <code>{slug}</code>.{' '}
              <Link to="/curating">Back to curating.</Link>
            </>
          )}
        </p>
      </PageShell>
    );
  }

  const galleryTitle = arenaText(gallery.title) || slug;
  const { title } = blockCopy(block, gallery);
  const count = gallery.blockCount;
  const player = block.type === 'embed' ? videoEmbedSrc(block.sourceUrl) : null;
  // A player sizes to its own aspect, not its preview image's.
  const size = player ? block.embed || {} : block;
  const ratio = size.width > 0 && size.height > 0 ? size.width / size.height : 16 / 9;
  const galleryPath = `/curating/${encodeURIComponent(slug)}`;

  let plate;
  if (block.type === 'text') {
    plate = <div className="curating-plate-text">{block.text}</div>;
  } else if (player) {
    plate = (
      <iframe
        src={player}
        title={blockName(block) || 'Video'}
        className="curating-plate-embed"
        style={{ aspectRatio: String(ratio) }}
        allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
      />
    );
  } else {
    plate = (
      <img
        src={block.large}
        alt={block.alt || ''}
        width={size.width || undefined}
        height={size.height || undefined}
        className="curating-plate-image"
        decoding="async"
      />
    );
  }

  return (
    <PageShell
      above={<figure className="curating-plate">{plate}</figure>}
      // The block's own name when it has one; an unnamed picture is the
      // gallery's, and is headed by it.
      title={blockName(block) || galleryTitle}
      headTitle={`${title} — dame.is`}
      facts={blockCredit(block, size) || undefined}
      atUri={mirrored?.uri}
      cid={mirrored?.cid || undefined}
      // The owner's pencil opens the gallery's record (to pin this block, say):
      // the mirrored one is rewritten by every mirror run.
      editAtUri={toAtUri({ did: ME_DID, collection: COLLECTIONS.arenaChannel, rkey: slug })}
    >
      {(block.sourceUrl || block.type !== 'text') && (
        <p className="curating-plate-links">
          {block.sourceUrl && (
            <a href={block.sourceUrl} target="_blank" rel="noreferrer noopener">
              source
            </a>
          )}
          {/* Reverse-searching a video's poster frame finds nothing worth
              having, as in the gallery's lightbox. */}
          {block.type !== 'embed' && block.large && (
            <a href={reverseImageSearchUrl(block.large)} target="_blank" rel="noreferrer noopener">
              reverse image search
            </a>
          )}
        </p>
      )}

      <p className="curating-plate-from">
        {count > 1 ? `One of ${count.toLocaleString('en-US')} blocks in ` : 'A block in '}
        <Link to={galleryPath}>{galleryTitle}</Link>.
      </p>
    </PageShell>
  );
}
