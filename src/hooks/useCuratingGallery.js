import { useLiveFeed } from './useLiveFeed.js';
import { fetchSnapshot } from '../lib/snapshot.js';
import { resolvePds, getRecord } from '../lib/atproto.js';
import { fetchChannelMeta, fetchAllBlocks, arenaText } from '../lib/arena.js';
import { ME_DID, COLLECTIONS } from '../config.js';

// Live-fetch result for "this gallery does not exist / is disabled". A
// sentinel (rather than null) so useLiveFeed treats it as a resolved value
// and it replaces any stale snapshot render.
const NOT_FOUND = { notFound: true };

/**
 * One curating gallery: its record, its are.na channel and every block in it,
 * painted from the build's `curating-{slug}` snapshot and confirmed live.
 *
 * Shared by the gallery (CuratingChannel.jsx) and the page for one of its
 * blocks (CuratingBlock.jsx), so a block's page knows exactly the blocks its
 * gallery does, and a block that has left the channel has no page.
 *
 * `items` is `{ gallery, blocks, truncated, recordCid }`, `{ notFound: true }`
 * once the PDS says there is no such gallery, or null while nothing has
 * answered.
 */
export function useCuratingGallery(slug) {
  return useLiveFeed({
    strategy: 'snapshot-first',
    name: `curating-${slug}`,
    fetchLive: async () => {
      const pds = await resolvePds(ME_DID);
      let record;
      try {
        record = await getRecord(pds, {
          repo: ME_DID,
          collection: COLLECTIONS.arenaChannel,
          rkey: slug,
        });
      } catch (err) {
        // The PDS answers 400 RecordNotFound for unknown rkeys; anything
        // else (network, 5xx) should keep the snapshot render instead of
        // flashing "not found".
        if (err?.status === 400 || err?.status === 404) return NOT_FOUND;
        throw err;
      }
      const v = record?.value || {};
      if (!v.arenaSlug || v.enabled === false) return NOT_FOUND;
      const meta = await fetchChannelMeta(v.arenaSlug);
      // The meta call carries the channel's updated_at; when it matches
      // the snapshot we already painted from, reuse those blocks instead
      // of re-paginating the whole channel (the expensive part).
      const snap = await fetchSnapshot(`curating-${slug}`).catch(() => null);
      const snapIsCurrent =
        snap?.gallery?.arenaSlug === v.arenaSlug &&
        Boolean(snap?.gallery?.updatedAt) &&
        snap.gallery.updatedAt === meta?.updated_at;
      const { blocks, truncated } = snapIsCurrent
        ? { blocks: snap.blocks || [], truncated: !!snap.truncated }
        : await fetchAllBlocks(v.arenaSlug);
      return {
        gallery: {
          slug,
          arenaSlug: v.arenaSlug,
          title: v.title || arenaText(meta?.title) || slug,
          description: v.description || arenaText(meta?.description) || '',
          blockCount: blocks.length,
          updatedAt: meta?.updated_at || null,
          createdAt: meta?.created_at || null,
          // How the record wants the blocks laid out. Applied at render rather
          // than baked in here, so a random gallery is random per visit and a
          // change to the record takes hold without waiting for a rebuild.
          blockOrder: v.blockOrder || undefined,
          pinnedBlockIds: Array.isArray(v.pinnedBlockIds) ? v.pinnedBlockIds : undefined,
        },
        truncated,
        blocks,
        // Carry the record cid so the page can hint at its backing record; the
        // at-uri itself is derived from the slug (the rkey is the slug).
        recordCid: record?.cid || null,
      };
    },
    mapItems: (d) => {
      if (!d) return null;
      if (d.notFound) return d;
      if (!d.gallery) return null;
      return {
        gallery: d.gallery,
        blocks: d.blocks || [],
        truncated: !!d.truncated,
        recordCid: d.recordCid || null,
      };
    },
    deps: [slug],
  });
}
