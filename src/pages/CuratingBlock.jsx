import { Link, useParams } from 'react-router-dom';
import PageShell from '../components/PageShell.jsx';
import { CreatingWorkSkeleton } from '../components/Skeleton.jsx';
import { useCuratingGallery } from '../hooks/useCuratingGallery.js';
import {
  arenaText,
  blockCopy,
  blockCredit,
  blockName,
  findBlock,
  reverseImageSearchUrl,
} from '../lib/arena.js';
import { videoEmbedSrc } from '../lib/videoEmbed.js';
import './Curating.css';

/**
 * One block of a curating gallery, on a page of its own: the picture whole
 * (or the video, or the words), what it is and where it came from, and the
 * way back to the gallery it is one of.
 *
 * A block is not one of this site's records; it is the gallery's, read from
 * the same snapshot and live are.na pull the gallery page reads, so a block
 * that has left the channel has no page here. That is also why the address
 * names the gallery as well as the block: are.na connects one block into any
 * number of channels, and only one of them is being looked at.
 */
export default function CuratingBlock() {
  const { slug, block: blockId } = useParams();
  const { items, status } = useCuratingGallery(slug);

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
      // The block's own name when it has one; an unnamed picture is the
      // gallery's, and is headed by it.
      title={blockName(block) || galleryTitle}
      headTitle={`${title} — dame.is`}
      facts={blockCredit(block, size) || undefined}
    >
      <figure className="curating-plate">{plate}</figure>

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
