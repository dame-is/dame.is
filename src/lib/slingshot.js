// Tiny client for the Slingshot record edge-cache
// (https://slingshot.microcosm.blue). Slingshot serves
// `com.atproto.repo.getRecord` for ANY repo on the network, resolving the
// DID → PDS hop itself and caching hot records — which makes it the cheap
// way to hydrate a pile of backlinks that point at many different PDSes.
// Mirrors constellation.js: every call swallows errors and returns `null`
// so callers can fall back (e.g. to a direct PDS fetch) without try/catch.
//
// It also resolves identities, which the moderation bot uses when the AppView
// cannot answer for a handle (moderation/target.js). Slingshot checks the
// handle against the DID document both ways before it answers.

import { fetchWithTimeout } from './atproto.js';

const SLINGSHOT_BASE = 'https://slingshot.microcosm.blue';

const MINI_DOC_DID = /^did:(plc|web):[a-zA-Z0-9._:%-]+$/;

/**
 * A handle or DID as `{ did, handle, pds }`, verified both ways by Slingshot,
 * or `null` on any failure. Asked by DID, an answer about any other DID is
 * refused, and a PDS that is not https is left out.
 */
export async function resolveMiniDoc(
  identifier,
  { fetchImpl = fetchWithTimeout, signal, base = SLINGSHOT_BASE } = {},
) {
  if (!identifier) return null;
  let body;
  try {
    const res = await fetchImpl(
      `${base}/xrpc/blue.microcosm.identity.resolveMiniDoc?identifier=${encodeURIComponent(identifier)}`,
      { headers: { Accept: 'application/json' }, signal },
    );
    if (!res.ok) return null;
    body = await res.json();
  } catch {
    return null;
  }
  if (!MINI_DOC_DID.test(body?.did ?? '')) return null;
  if (String(identifier).startsWith('did:') && body.did !== identifier) {
    return null;
  }
  return {
    did: body.did,
    handle: typeof body.handle === 'string' ? body.handle : null,
    pds:
      typeof body.pds === 'string' && /^https:\/\//.test(body.pds)
        ? body.pds.replace(/\/$/, '')
        : null,
  };
}

/**
 * Fetch one record through the cache. Returns the usual getRecord shape
 * (`{ uri, cid, value }`) or `null` on any failure — including
 * RecordNotFound, so a `null` may mean "deleted since it was indexed".
 */
export async function getRecordCached({ repo, collection, rkey }) {
  if (!repo || !collection || !rkey) return null;
  const params = new URLSearchParams({ repo, collection, rkey });
  try {
    const res = await fetchWithTimeout(
      `${SLINGSHOT_BASE}/xrpc/com.atproto.repo.getRecord?${params}`,
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
