// Links pointing AT dame, as they happen, from Spacedust
// (https://spacedust.microcosm.blue), microcosm's filtered link firehose.
//
// Jetstream filters by a record's author, so it can follow dame's own repo but
// not the replies and quotes other people write about dame's posts without
// reading the whole network. Spacedust filters by a link's SUBJECT: asking for
// dame's DID returns every link whose subject is a record in dame's repo, which
// is exactly "someone just replied to or quoted you". A watched post someone
// else wrote is asked for by its URI.
//
// THIS TELLS MICROCOSM WHO IS WATCHED. The subscription names dame's DID, and
// the URI of each post of someone else's that is being watched. Constellation,
// also microcosm's, already sees every post a scan or a watch reads.
//
// What arrives is a link, not a record: who wrote what kind of record, and
// what it points at. No text. Anything that needs the words reads them later,
// the way a scan does.
//
// NO CURSOR. Spacedust has no replay, so links written while the socket is
// down are not seen. Every reader treats the stream as a fast signal with a
// fallback (a poll of the AppView or Constellation), never as the record.
//
// Spacedust holds each link 21 seconds before sending it, so an interaction
// undone at once never arrives. That suits a harassment signal, and `instant`
// stays off.

import { config } from './config.js';
import { connectSocket } from './socket.js';
import { WORD_SOURCES } from './ownerActivity.js';

/**
 * The subscription URL. Each filter is a repeated parameter, as Spacedust
 * expects.
 */
export function spacedustUrl({
  host = config.spacedustHost,
  sources = WORD_SOURCES,
  subjectDids = [],
  subjects = [],
} = {}) {
  const params = new URLSearchParams();
  for (const s of sources) params.append('wantedSources', s);
  for (const d of subjectDids) params.append('wantedSubjectDids', d);
  for (const s of subjects) params.append('wantedSubjects', s);
  return `wss://${host}/subscribe?${params}`;
}

/**
 * Subscribe to links pointing at these DIDs (anything in their repos) and at
 * these records.
 *
 * `subjects` is read on every connect, so a caller whose set has changed (a
 * watch started or ended) calls `refresh()` and the next connection asks for
 * the new set.
 *
 * @param {object} opts
 * @param {string[]} opts.subjectDids
 * @param {() => string[]} [opts.subjects]
 * @param {(msg: object) => any} opts.onLink  each frame, as Spacedust sends it:
 *   { kind: 'link', link: { operation, source, source_record, subject } }
 * @param {(subjects: string[]) => any} [opts.onOpen]  each time a connection
 *   opens, with the records it asked for
 * @param {() => any} [opts.onDown]  each time one stops
 * @returns {{ close(): void, refresh(): void }}
 */
export function connectSpacedust({
  subjectDids,
  subjects = () => [],
  onLink,
  onOpen = () => {},
  onDown = () => {},
}) {
  let asked = [];
  const sock = connectSocket({
    name: 'Spacedust',
    url: () => {
      asked = [...new Set(subjects())];
      return spacedustUrl({ subjectDids, subjects: asked });
    },
    onMessage: onLink,
    onOpen: () => onOpen(asked),
    onDown,
    describe: () => ({
      host: config.spacedustHost,
      dids: subjectDids.join(','),
      records: asked.length,
    }),
  });
  return {
    close: () => sock.close(),
    /** Reconnect when the set of records asked for has changed. */
    refresh() {
      const now = [...new Set(subjects())];
      const same =
        now.length === asked.length && now.every((s) => asked.includes(s));
      if (!same) sock.reconnect();
    },
  };
}
