// One filtered Jetstream subscription, reconnecting on its own.
//
// FILTERED TO THE ROSTER. Jetstream filters by `wantedCollections` and
// `wantedDids` only, and `wantedDids` matches the record's AUTHOR, not its
// subject. That is usually the awkward half of the API; here it is exactly
// right, because the only posts this consumer may act on are the ones written
// by accounts on the roster. The alternative — taking the whole post firehose
// at ~62 events/s and ~3.3 GB/day to match subjects in process — would move
// 3 GB a day to find a handful of posts we could have asked for by name.
//
// EVERY ANSWERED DID MUST BE HERE or that account's mentions never arrive at
// all: the transport drops them before `classify` is ever asked. An allowlist
// that widens the rule without widening the subscription looks exactly like an
// allowlist that does not work, with nothing in the log to say why.
//
// The same subscription carries dame's own follows and list items
// (ownerGraph.js). The two filters are ANDed, so asking for those collections
// also brings the roster's follows and list items, which ownerGraph.js ignores
// and classify() rejects as the wrong collection.
//
// It does mean the socket is idle almost all the time, which is why config
// carries a forced reconnect interval: with no traffic, a dead connection and a
// quiet one look identical, and the difference would otherwise be discovered by
// dame asking a question into the void. The recycling lives in socket.js.

import { config } from './config.js';
import { getCursor } from './state.js';
import { connectSocket } from './socket.js';

function buildUrl({ dids, collections }) {
  const params = new URLSearchParams();
  // One parameter per value, which is how Jetstream expects a repeated filter.
  // Keep an eye on the length here if the roster ever grows: jetstream1.us-east
  // sits behind a Cloudflare edge that 414s a long URL, which is why the
  // default host is us-west.
  for (const c of collections) params.append('wantedCollections', c);
  for (const did of dids) params.append('wantedDids', did);
  const cursor = getCursor();
  if (cursor) params.append('cursor', cursor);
  return `wss://${config.jetstreamHost}/subscribe?${params}`;
}

/**
 * @param {object} opts
 * @param {string[]} opts.dids         whose repos to follow
 * @param {string[]} opts.collections  which record types
 * @param {Function} opts.onEvent      called with each parsed event
 */
export function connectJetstream({ dids, collections, onEvent }) {
  return connectSocket({
    name: 'Jetstream',
    url: () => buildUrl({ dids, collections }),
    onMessage: onEvent,
    describe: () => ({
      host: config.jetstreamHost,
      dids: dids.join(','),
      collections: collections.join(','),
      resumingFrom: getCursor() ?? '(live tail)',
    }),
  });
}
