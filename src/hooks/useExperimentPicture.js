// The picture an experiment shows on the bench and on its own page.
//
// experimentPicture (lib/experiments.js) knows most of them outright: an
// uploaded picture, or a built-in demo's share image, which is a file of this
// site. A demo hosted anywhere else has its share image in its own <head>, so
// that one is read off the page through /api/unfurl, once per page per visit.
// Until it answers, and if it finds none, there is no picture.

import { useEffect, useState } from 'react';
import { experimentPicture } from '../lib/experiments.js';

// Page address → its og:image, or a promise of it. Shared by every card and
// page in the visit, so the bench and the page it leads to ask once.
const looked = new Map();

function lookUp(page) {
  if (!looked.has(page)) {
    looked.set(
      page,
      fetch(`/api/unfurl?url=${encodeURIComponent(page)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((meta) => (/^https?:\/\//i.test(meta?.image || '') ? meta.image : ''))
        .catch(() => '')
        .then((image) => {
          looked.set(page, image);
          return image;
        }),
    );
  }
  return looked.get(page);
}

/** `{ url, alt }` for an experiment record's value, or null for no picture. */
export function useExperimentPicture(value) {
  const picture = experimentPicture(value);
  const page = picture?.lookup || '';
  const known = page ? looked.get(page) : undefined;
  const [found, setFound] = useState(() => ({
    page,
    image: typeof known === 'string' ? known : '',
  }));

  useEffect(() => {
    if (!page) return undefined;
    let live = true;
    Promise.resolve(lookUp(page)).then((image) => {
      if (live) setFound({ page, image });
    });
    return () => {
      live = false;
    };
  }, [page]);

  if (!picture) return null;
  if (!page) return picture;
  return found.page === page && found.image ? { url: found.image, alt: picture.alt } : null;
}
