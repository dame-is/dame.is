// The Ratioed studio: compose a piece, watch it, seal it, announce it.
//
// A piece has a fixed lifecycle that dame has been running by hand since June
// 2025 — write the post, watch, close replies the instant somebody likes it,
// reply naming them, measure. Every step of that is here except the one that
// matters: the studio never seals on its own. The reaction time is the
// project's central finding and it measures a person noticing; a loop that
// sealed for you would replace it with a polling interval and end the
// measurement without saying so. What the studio does instead is watch hard
// and shout, so the person noticing does it sooner.
//
// The piece's RECORD is written when the post goes up, not when it's sealed.
// That's what makes the link inside the post work while the piece is still
// alive, and it's why the lexicon's seal fields are optional (see the note on
// `isLive`). Sealing fills them in.
//
// As a studio it is a BODY, not a page: the workbench pane draws the title, the
// blurb and the NSID, and the rail is the way back — so this file renders no
// PageShell and no back link of its own. Two things follow from living in a
// shell that never remounts:
//
//  1. **Seal is not a staged Save.** Every millisecond between the like and
//     the threadgate write is in the recorded reaction time, so nothing stands
//     in front of it: no confirm, no debounce, no dirty state. On a desk it is
//     drawn here, next to the alarm. On a phone it is published as the site's
//     bottom-bar primary (`lend`, below), which runs the action the moment it
//     is pressed — the same `seal`, under the thumb, with the alarm's colour.
//  2. **Unmounting is what stops the watch.** The pane keys the studio on the
//     surface, so selecting another surface really does unmount this component
//     — and the effect teardowns below are the only thing that close a ~166
//     KB/s firehose socket, an 8s poll and a 1s clock. Every effect that starts
//     something here returns the thing that stops it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { RichText } from '@atproto/api';
import { Send, Lock, RefreshCw, Radio, Wrench, UserPen } from 'lucide-react';
import Button from './Button.jsx';
import Figures from './Figures.jsx';
import SectionHead from './SectionHead.jsx';
import Time from './Time.jsx';
import RatioedClock from './RatioedClock.jsx';
import RatioedStanding, { RatioedCounts } from './RatioedStanding.jsx';
import { RecordTrack } from './RatioedRecord.jsx';
import RatioedTicker, { RatioedCounters } from './RatioedTicker.jsx';
import RatioedSeismograph from './RatioedSeismograph.jsx';
import RatioedSeries from './RatioedSeries.jsx';
import { AdminRecordListSkeleton } from './Skeleton.jsx';
import { useWaypointsModal } from '../hooks/useWaypointsModal.jsx';
import { useAdminChrome } from '../hooks/useAdminChrome.jsx';
import { useAdminShell } from '../admin/useAdminShell.jsx';
import { COLLECTIONS, ME_DID, ME_HANDLE, RATIOED_PATH } from '../config.js';
import {
  loadPieces,
  readPieces,
  normalizePiece,
  isLive,
  finished,
  longestPiece,
  piecePath,
  pieceSlug,
  fetchPieceRecords,
  fmtDuration,
  fmtSeconds,
} from '../lib/ratioed.js';
import { measureWindows, buildEventLog, UNRESOLVED_HANDLE } from '../lib/ratioedDiscovery.js';
import { pieceGaps, repairPiece } from '../lib/ratioedRepair.js';
import { COPY_FIELDS, DEFAULT_COPY, mergeCopy } from '../lib/ratioedCopy.js';
import { pieceReach, fmtReach } from '../lib/ratioedReach.js';
import {
  witnessRow,
  witnessToRecord,
  witnessFromRecord,
  mergeWitness,
  mergeWitnessRow,
  withdrawWitness,
  witnessChanged,
  breakingWitness,
  withdrawnOnly,
  tallyWitness,
  resolveBreaker,
  unindexedWitness,
  withWitnessed,
  sourceWithWitness,
  WITNESS_SOURCE,
  INDEX_GRACE_MS,
  watchCheckpoint,
  readWatchCheckpoint,
} from '../lib/ratioedLive.js';
import { useProfiles } from '../hooks/useProfiles.js';
import {
  DEFAULT_TEMPLATE,
  DEFAULT_ANNOUNCEMENT,
  fillTemplate,
  loadTemplateRecord,
  templateProblems,
  nextTake,
  previousPiece,
  announcementDraft,
  announcementParts,
  announcementProblems,
  shortenPost,
  announcementLengths,
  graphemes,
  ANNOUNCEMENT_TOKENS,
  ANNOUNCEMENT_BREAK,
  FEED_MAX as POST_MAX,
} from '../lib/ratioedStudio.js';
import { watchSubject, LOOKBACK_MS } from '../lib/jetstream.js';
import {
  resolvePds,
  getRecord,
  getLikes,
  getPosts,
  resolveProfiles,
  resolveHandle,
  rkeyFromAtUri,
  tidToTimestamp,
} from '../lib/atproto.js';
import { ratioedScaleVars } from '../lib/ratioedPalette.js';
import { useTheme } from '../hooks/useTheme.jsx';
import './RatioedStudio.css';

const NSID = COLLECTIONS.ratioedPiece;
const TEMPLATE_NSID = COLLECTIONS.ratioedTemplate;
const COPY_NSID = COLLECTIONS.ratioedCopy;
const POST = 'app.bsky.feed.post';
const GATE = 'app.bsky.feed.threadgate';
const LIKE = 'app.bsky.feed.like';

// How often the live watch asks the AppView whether anybody has liked it.
//
// The stream is the fast reader and the poll is the backstop, which is why this
// stays on even while the socket is open: a websocket can drop, a laptop can
// sleep through a reconnect, and the cost of missing the one like this whole
// panel exists to catch is the piece. Slower than it was, because the stream is
// now doing the noticing.
const WATCH_MS = 8000;

// How many rows the feed keeps. Enough to hold any piece the project has ever
// produced several times over, and a ceiling all the same. Past it the EARLIEST
// rows are the ones kept: the beginning of a piece is where the reaction time
// lives, and the end of a runaway thread is where it doesn't.
const FEED_MAX = 300;

// How long a new arrival waits before the witnessed log is written to the piece's
// record. Short enough that the piece's own page, which reads that record, is
// never far behind what the studio can see; long enough that a burst of replies
// is one write rather than nine.
const WITNESS_SAVE_MS = 2500;

// And how long the log is allowed to go unwritten while arrivals keep resetting
// that timer. A busy piece must still reach the record.
const WITNESS_SAVE_MAX_MS = 12_000;


// How far before the post the watch starts reading. Nothing can point at a post
// before it exists, so this is margin for the relay's clock and nothing else.
const WATCH_LEAD_MS = 5000;

// Further behind real time than this, the stream is replaying rather than live.
// Live it trails by a few hundred ms.
const CATCHING_UP_MS = 5000;

// How long a seal holds a catching-up stream open to read as far as the seal,
// before measuring with whatever it has.
const CATCH_UP_WAIT_MS = 90_000;

// A log that began within this of the post saw the whole piece: the second the
// socket takes to open, which the piece's page also ignores before it says
// "watching began N in".
const LOG_WHOLE_MS = 1000;

// Where this browser's watch of the live piece had got to, and the rows it had
// seen by then (see watchCheckpoint). One key: one piece is live at a time.
const WATCH_KEY = 'dame.ratioed.watch';

/** The kept place for this piece, or null. Storage can throw; that is a null. */
function loadCheckpoint(rkey) {
  try {
    return readWatchCheckpoint(localStorage.getItem(WATCH_KEY), rkey, { maxAgeMs: LOOKBACK_MS });
  } catch {
    return null;
  }
}

function keepCheckpoint(point) {
  try {
    if (point) localStorage.setItem(WATCH_KEY, JSON.stringify(point));
    else localStorage.removeItem(WATCH_KEY);
  } catch {
    // Full or refused. A reload then replays from the post, as it always did.
  }
}

// How long a live read gets before this panel calls what it has final.
const PDS_DEADLINE_MS = 6000;

/** Resolve to null rather than hang. */
function deadline(promise, ms = PDS_DEADLINE_MS) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r(null), ms))]);
}

/** The subject post's at:// URI for a piece record key. */
const subjectUri = (rkey) => `at://${ME_DID}/${POST}/${rkey}`;

/** A piece's subject: the field the record carries, or the key it implies. */
const subjectOf = (piece) => piece?.subject || subjectUri(piece?.rkey);

/** `[did, handle]` pairs as a map, dropping the ones missing either half. */
const namedHandles = (pairs) => Object.fromEntries(pairs.filter(([d, h]) => d && h));

// Which collection a witnessed row lives in. A quote and a reply are both
// posts; only the way they point at the piece differs.
const KIND_COLLECTION = {
  like: 'app.bsky.feed.like',
  repost: 'app.bsky.feed.repost',
  quote: POST,
  reply: POST,
};

/**
 * The at:// URI of a witnessed row, which the stream gives us in parts.
 *
 * Wider than the ticker's own `rowUri`, deliberately: that one answers "can a
 * reader open this?" and only a post can be opened, while this one has to
 * address a LIKE and a REPOST as well, because the studio deletes and undoes
 * them.
 */
const rowUri = (row) => (row?.did && row?.rkey ? `at://${row.did}/${KIND_COLLECTION[row.k]}/${row.rkey}` : '');

/** The two kinds you can answer. A like and a repost carry no text to answer. */
const ANSWERABLE = new Set(['reply', 'quote']);

// Whether this browser can hold the display on (the Screen Wake Lock API).
// Checked once at module load: the API arrives with the platform, not
// mid-session, and the checkbox only renders where it can do the thing.
const CAN_WAKE = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

export default function RatioedStudio({ agent, did, onFocus = null }) {
  const [pieces, setPieces] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState('');

  const [draft, setDraft] = useState('');
  const [likes, setLikes] = useState(null); // AppView view while a piece is up
  const [announce, setAnnounce] = useState(null); // { text, piece, ref } after a seal
  const [now, setNow] = useState(() => Date.now());
  // Set the instant the threadgate lands, before the measurement that follows
  // it. The gate IS the seal; measuring is a slow read over an index that lags.
  // Without this the panel went on offering "Seal this piece" for as long as
  // the read took, on a piece that was already closed.
  const [sealed, setSealed] = useState(null); // { rkey, sealedAt }
  // Which piece's breaker is being named by hand, and what has been typed.
  const [naming, setNaming] = useState(null); // { rkey, text }
  // The strong ref to the piece a new one will quote. Resolved when the
  // composer opens, not when Post is pressed: an embed needs the target post's
  // CID, and looking it up mid-publish means a momentary network failure takes
  // the piece down with it. Resolving early also makes the composer honest —
  // it can say whether the quote is actually in hand.
  const [quote, setQuote] = useState(undefined); // undefined = looking, null = no

  // The template, as stored on the PDS. `undefined` while it's being read;
  // DEFAULT_TEMPLATE when no record exists yet.
  const [template, setTemplate] = useState(undefined);
  // The concluding reply's opening sentence, from the same record. Declared in
  // the lexicon since the beginning and read by nothing until now — the
  // sentence was hardcoded, so the record's promise that the wording changes
  // without a deploy held for the post and not for the reply.
  const [announceTpl, setAnnounceTpl] = useState(null);
  const [tplDraft, setTplDraft] = useState(null); // non-null while editing
  const [annDraft, setAnnDraft] = useState(null);
  // The piece page's own prose. `null` until read; a draft while being edited.
  const [copy, setCopy] = useState(null);
  const [copyDraft, setCopyDraft] = useState(null);

  // What the stream has seen on the live piece, earliest first. Separate from
  // the measurement — this is a witness, not an index — and its value is that
  // it arrives in real time and carries rkeys, so at seal time the breaking
  // like's exact write time is already in hand without waiting for the backlink
  // index to catch up.
  //
  // It is no longer thrown away when the panel closes. It's written to the
  // piece's record as it happens (see saveWitness), which survives this tab,
  // feeds the piece's own public page while it runs, and is the only account
  // that will exist of a like somebody cast and took back.
  const [feed, setFeed] = useState([]);
  // Milliseconds after postedAt at which watching began. Everything before it
  // is unwitnessed rather than empty, and the record says which.
  const [witnessFrom, setWitnessFrom] = useState(null);
  // What has actually reached the record, so a tick of the clock isn't a write.
  // `stop` is the measurement taking the record over at seal time.
  // A post that landed with no record behind it. Blocks a second publish, and
  // offers the one write that is missing.
  const [orphan, setOrphan] = useState(null);
  const savedWitness = useRef({ rows: null, at: 0, busy: false, stop: false });
  // { state, bytes, seen, msgs, rate, coveredFrom, gapMs, atMs, behindMs, seq },
  // plus `piece`, the record key of the piece it was reported for.
  const [stream, setStream] = useState(null);
  // The same two, for code that runs after the render that set them: the seal
  // is one async function, and the feed it closes over is the one from the
  // moment it was pressed.
  const streamRef = useRef(null);
  const feedRef = useRef([]);
  // The feed by record key, for the stream to recognise a delete of a row it
  // never saw created: one from the record, or from before a reload.
  const feedKeys = useRef(new Map());
  // A seal that landed while the stream was still replaying. See the stream's
  // effect: `{ rkey, sealedMs, release, done }`.
  const linger = useRef(null);

  // Set when the PLC read misses its deadline and the series is therefore the
  // bundled snapshot rather than a live one. `resolvePds` is an un-timed fetch
  // of a third-party directory — measured here at 8.0s on one run and 24–28s on
  // another — so this says plainly which of the two you are looking at.
  const [pdsSlow, setPdsSlow] = useState(false);

  // Answering the thread from here rather than from the app. Keyed by the
  // target's record key: what has been liked (so it can be un-liked), what is
  // being worked on, and which row has the composer open.
  const [acted, setActed] = useState({}); // rkey → { likeUri }
  const [acting, setActing] = useState(null); // rkey
  const [replyTo, setReplyTo] = useState(null); // a row, plus `text`

  // The chips in the feed use the same scale the charts do, derived from
  // whatever hour the sky is showing: reply, repost and quote are an analogous
  // trio around that hour's hue, and the like is its complement. The studio is
  // where that matters most — it's the one screen somebody reads at a glance
  // while deciding whether to act in the next four seconds.
  const { skyDisplayHour } = useTheme();
  const scale = useMemo(() => ratioedScaleVars(skyDisplayHour), [skyDisplayHour]);

  // The site's own "Open in…" picker, so a row in the feed can be opened in
  // whichever client you actually want to read it in — the same sheet every
  // at:// link on the site goes through.
  const { openWaypoints } = useWaypointsModal();

  const refresh = useCallback(async () => {
    setError(null);
    setPdsSlow(false);
    try {
      // The snapshot first and on its own. Resolving the PDS goes to
      // plc.directory, and waiting on that before showing anything meant a slow
      // or unreachable directory left this panel reading "Reading the series…"
      // indefinitely — with the answer already in hand, and at the one moment
      // it matters most, which is while a piece is up.
      //
      // Only into an empty panel, though. On every refresh after the first, the
      // pieces on screen are a PDS read and the snapshot is older than they
      // are — and a take published since the last build is not in it. Put back
      // over a live piece, it emptied `live` for as long as the PDS took to
      // answer: the witness feed cleared, the socket reopened with no cursor,
      // and the composer drew itself for the take already up. Repairing an old
      // piece mid-take was enough to do it.
      const fromSnap = await loadPieces(null);
      if (fromSnap?.length) setPieces((prev) => prev ?? fromSnap);

      // Then the PDS, which is the only place a piece published since the last
      // build exists. Worth waiting for; not worth waiting for forever.
      const pds = await deadline(resolvePds(did).catch(() => null));
      const read = pds ? await deadline(readPieces(pds).catch(() => null)) : null;
      // Only a read the PDS itself answered counts as current. `loadPieces`
      // swallows a failure and falls through to the snapshot, which is never
      // empty — so testing the result for emptiness detected a slow PLC lookup
      // and nothing else, and a 500 from the PDS installed the build's snapshot
      // in silence while a piece published since that build stood unwatched.
      const fresh = read?.source === 'pds' ? read.pieces : null;
      if (!fresh?.length) setPdsSlow(true);
      setPieces(fresh?.length ? fresh : (prev) => prev ?? fromSnap ?? []);
    } catch (err) {
      setError(err?.message || String(err));
      setPieces((prev) => prev ?? []);
    }
  }, [did]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    let alive = true;
    // No record yet is the normal state until one is saved, not a fault, so
    // loadTemplate answers with the default rather than throwing. The scan
    // reads the same record through the same function, which is what keeps the
    // post this composes and the post that scan looks for in step.
    loadTemplateRecord(agent, did).then(({ text, announcement }) => {
      if (!alive) return;
      setTemplate(text);
      setAnnounceTpl(announcement);
    });
    // The page's prose, read through the same agent rather than the public
    // snapshot: this studio edits it, so it wants what is on the PDS now.
    agent.com.atproto.repo
      .getRecord({ repo: did, collection: COPY_NSID, rkey: 'self' })
      .then((res) => {
        if (alive) setCopy(mergeCopy(res?.data?.value));
      })
      // No record yet is the ordinary state, and the defaults are the answer.
      .catch(() => {
        if (alive) setCopy(mergeCopy(null));
      });
    return () => {
      alive = false;
    };
  }, [agent, did]);

  const live = useMemo(() => (pieces || []).find(isLive) || null, [pieces]);

  // Whether the piece on screen is the one this session just sealed.
  //
  // `sealed` holds the last seal this tab performed and is cleared in exactly
  // one place — after the announcement reply posts. Dismiss the announcement,
  // or have that reply throw, and it stands. The effects below then read it as
  // "the live piece is sealed" for the whole rest of the session, so publishing
  // the NEXT take opened no socket, ran no poll and wrote no witnessed rows: no
  // alarm could fire, the panel read "Nobody has liked it yet", and the clock
  // counted backwards off a `now` that had stopped ticking. The render already
  // asked the right question further down; the effects were asking a different
  // one.
  const sealedNow = Boolean(live && sealed?.rkey === live.rkey);
  const done = useMemo(() => finished(pieces), [pieces]);
  const take = useMemo(() => nextTake(pieces), [pieces]);
  const prev = useMemo(() => previousPiece(done), [done]);
  // The record a live piece is running at: the longest one that has ended.
  const longest = useMemo(() => longestPiece(done), [done]);

  useEffect(() => {
    if (!prev || live) {
      setQuote(null);
      return undefined;
    }
    let alive = true;
    setQuote(undefined);
    (async () => {
      // Bounded by the same deadline the series read uses. Unbounded, this
      // could sit in "looking" indefinitely against a PLC directory this file
      // has measured at 8s and at 24–28s — and the Post button beside it is
      // disabled for exactly as long, so an untimed lookup is a locked panel.
      const rec = await deadline(
        resolvePds(did)
          .then((pds) => getRecord(pds, { repo: did, collection: POST, rkey: prev.rkey }))
          .catch(() => null),
      );
      if (!alive) return;
      setQuote(rec?.cid ? { uri: subjectUri(prev.rkey), cid: rec.cid } : null);
    })();
    return () => {
      alive = false;
    };
  }, [prev, live, did]);

  // Seed the composer once the take number is known, and leave it alone after —
  // it's a draft, and a background refresh must not overwrite typing.
  //
  // Except when it is still exactly what was filled in, for a take that is no
  // longer next. Posting clears the draft and then refreshes, and in between
  // the pieces still say the old take is next — so this refilled the composer
  // with the take just posted, and after its seal the composer read "take N",
  // with a link to take N's page, beside a button saying "Post take N+1".
  // `filled` is what the template last wrote, so an edited draft is never
  // touched.
  const filled = useRef(null); // { take, text }
  const fillDraft = useCallback((tpl, forTake) => {
    const text = fillTemplate(tpl, forTake);
    filled.current = { take: forTake, text };
    setDraft(text);
  }, []);
  useEffect(() => {
    if (!pieces || live || template === undefined) return;
    const untouched = filled.current && draft === filled.current.text;
    if (draft && !(untouched && filled.current.take !== take)) return;
    fillDraft(template, take);
  }, [pieces, live, draft, take, template, fillDraft]);

  // A ticking clock while a piece is up, so "alive for" counts rather than
  // sits. It stops at the seal: after that the number is the lifespan, and a
  // lifespan does not keep growing.
  useEffect(() => {
    if (!live || sealedNow) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live, sealedNow]);

  // The watch. Only runs while something is actually up and unsealed.
  // Either reader will do; the stream simply gets there first.
  //
  // Except while it is replaying the piece so far. A like that was cast and
  // taken back minutes ago arrives as a create and, a fraction of a second
  // later, as its delete, and in between the panel would light up for a like
  // nobody is holding. The poll reads the present and keeps the alarm honest
  // until the stream has caught up to it.
  const catchingUp = (stream?.behindMs || 0) > CATCHING_UP_MS;
  const streamLike = catchingUp ? null : breakingWitness(feed);
  const seenLike = Boolean(streamLike) || Boolean(likes?.likes?.length);
  // Somebody liked it and took it back before it was sealed. The alarm must not
  // simply go quiet on that: it's the project's own subject matter happening in
  // front of you, and whether a withdrawn like still ends a piece is a question
  // for the artist, not for a boolean.
  const withdrawn = !seenLike && !catchingUp && withdrawnOnly(feed);
  // Both watches are keyed on which piece is up and what it points at, never on
  // the `live` object: every refresh builds a new one for the same piece, and
  // keyed on that, each refresh closed the socket and opened another with no
  // cursor and no memory of the likes it had seen — so a like cast before the
  // refresh and deleted after it was no longer recognised as one coming back.
  const liveKey = live?.rkey || null;
  const liveSubject = live ? subjectOf(live) : null;
  const livePostedMs = live ? Date.parse(live.postedAt) : NaN;
  useEffect(() => {
    if (!liveKey || sealedNow) {
      if (!liveKey) setLikes(null);
      return undefined;
    }
    let alive = true;
    const poll = async () => {
      const res = await getLikes(liveSubject).catch(() => null);
      if (alive && res) setLikes(res);
    };
    poll();
    const id = setInterval(poll, WATCH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [liveKey, liveSubject, sealedNow]);

  // A new piece starts a new log. Keyed on the record key rather than on the
  // object, which a background refresh replaces without anything having changed.
  useEffect(() => {
    setFeed([]);
    setWitnessFrom(null);
    setActed({});
    setReplyTo(null);
    savedWitness.current = { rows: null, at: 0, busy: false, stop: false };
  }, [liveKey]);

  // Keeping the vigil on a phone. An untouched screen dims and locks on the
  // OS's own schedule, and a dark screen is a watch that has stopped without
  // saying so — this panel exists so a person sees the like the second it
  // lands. While the box is checked and a piece is up, hold a screen wake
  // lock. The OS drops the lock every time the tab leaves the screen, so the
  // visibility listener takes it back on return; if the platform refuses while
  // the tab is right there on screen (battery saver, mostly), the box unchecks
  // itself rather than claim a vigil it isn't keeping.
  const [keepAwake, setKeepAwake] = useState(false);
  useEffect(() => {
    if (!keepAwake || !liveKey || !CAN_WAKE) return undefined;
    let on = true;
    let lock = null;
    const grab = async () => {
      try {
        const held = await navigator.wakeLock.request('screen');
        if (!on) {
          held.release().catch(() => {});
          return;
        }
        lock = held;
      } catch {
        if (on && document.visibilityState === 'visible') setKeepAwake(false);
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') grab();
    };
    grab();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      on = false;
      document.removeEventListener('visibilitychange', onVis);
      lock?.release().catch(() => {});
    };
  }, [keepAwake, liveKey]);

  // Focus. While a piece is up the studio asks the pane for the whole frame
  // (StudioPane, NEEDS_FOCUS): the rail and the pane's head give way, and the
  // piece is laid out on the page grid. Asked for on every live piece, given up
  // when there isn't one, and on unmount; the owner can hand it back for the
  // rest of the session with "show the workbench".
  const [focusOn, setFocusOn] = useState(true);
  useEffect(() => {
    if (!onFocus) return undefined;
    onFocus(Boolean(liveKey) && focusOn);
    return undefined;
  }, [onFocus, liveKey, focusOn]);
  useEffect(() => () => onFocus?.(false), [onFocus]);

  // On a phone the admin wears the site's own two bars, and while a piece is up
  // the studio borrows both. The running head's status says what is happening
  // ("getting ratioed", and for how long) and carries the record bar as a strip
  // under its row (useAdminChrome.jsx, "the running head, lent"); the seal is
  // the bottom bar's primary action, under the thumb. That is what lets the
  // page drop its own dock and the statement's floor, which between them held
  // a fifth of a phone's screen. A desk keeps the seal row; a desk window too
  // narrow for the grid keeps the dock, since it has no site bars to borrow.
  const { stacked, registerBar } = useAdminShell();
  const { head } = useAdminChrome();
  const lend = stacked && Boolean(liveKey);
  const claimHead = head.claim;
  useEffect(() => {
    claimHead(lend);
    return () => claimHead(false);
  }, [claimHead, lend]);

  // The seal, published. Through refs, because the bar's payload sits above
  // the admin and is compared by identity: a fresh function every render would
  // republish on every tick of the clock. The ref always holds this render's
  // `seal`, so the press is never a stale closure over an old `live`.
  const sealRef = useRef(null);
  sealRef.current = seal;
  const remeasureRef = useRef(null);
  remeasureRef.current = remeasure;
  const sealAlarm = seenLike && !sealedNow;
  const sealColor = scale['--ratioed-seal'];
  const sealFailed = Boolean(error);
  useEffect(() => {
    if (!lend) return undefined;
    // What the seal's place holds, as the studio's own seal control has it:
    // the seal until it is pressed, then the one thing left to do if the
    // measurement after it failed, then nothing.
    const action = !sealedNow
      ? {
          id: 'seal',
          label: 'Seal',
          tone: 'seal',
          alarm: sealAlarm,
          color: sealAlarm ? sealColor : undefined,
          busy: busy === 'seal',
          busyLabel: 'Sealing…',
          disabled: Boolean(busy),
          onPress: () => sealRef.current?.(),
        }
      : sealFailed
        ? {
            id: 'measure',
            label: 'Measure again',
            busy: busy === 'measure',
            busyLabel: 'Measuring…',
            disabled: Boolean(busy),
            onPress: () => {
              setError(null);
              remeasureRef.current?.();
            },
          }
        : null;
    registerBar({ status: null, actions: action ? [action] : [], overflow: null });
    return () => registerBar(null);
  }, [lend, sealedNow, sealAlarm, sealColor, sealFailed, busy, registerBar]);

  // The seal row's height, for the two wings under it: they stay in view
  // beside the thread, and have to stop where the row pinned above them ends,
  // which changes when a like lands and the statement becomes two lines.
  // Published on the section as --rs-pin-h (RatioedStudio.css).
  const liveRef = useRef(null);
  const sealRowRef = useRef(null);
  useEffect(() => {
    const row = sealRowRef.current;
    const section = liveRef.current;
    if (!row || !section || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      section.style.setProperty('--rs-pin-h', `${row.getBoundingClientRect().height}px`);
    });
    ro.observe(row);
    return () => ro.disconnect();
  }, [liveKey]);

  // What the record already holds, folded in. This is what makes the studio
  // survivable: a tab closed and reopened mid-piece, or a second one on another
  // machine, picks up everything the first witnessed instead of starting blind
  // and then overwriting it with less.
  const recordedWitness = live?.witnessed;
  const recordedFrom = live?.witnessFromMs;
  useEffect(() => {
    if (!liveKey || !recordedWitness?.length) return;
    // What's already on the record counts as written, so reopening the studio
    // mid-piece doesn't write the same log straight back to it.
    if (!savedWitness.current.rows) {
      savedWitness.current.rows = witnessToRecord(recordedWitness);
    }
    setFeed((f) => {
      const next = mergeWitness(f, recordedWitness);
      return witnessChanged(f, next) ? next : f;
    });
    setWitnessFrom((v) =>
      typeof recordedFrom === 'number' ? Math.min(v ?? recordedFrom, recordedFrom) : v,
    );
  }, [liveKey, recordedWitness, recordedFrom]);

  useEffect(() => {
    feedRef.current = feed;
    feedKeys.current = new Map(feed.map((r) => [r.rkey, r]));
  }, [feed]);

  // The stream. Open only while a piece is actually up and unsealed — it is a
  // firehose, ~180 KB/s, and it exists to shave four seconds off noticing one
  // like. The moment the piece is sealed there is nothing left to notice.
  //
  // It reads from the moment the piece went up, not from the moment this panel
  // opened. A watch that started live had a hole the size of whatever the
  // panel wasn't open for: take 42's record says watching began 3m13s in, and
  // two replies had landed before that which its log never saw. Jetstream
  // holds 36 hours behind its live tail, so the first connection asks for the
  // post's own second, reads the piece so far at a few hundred times real time,
  // and carries on live on the same socket. Deletes come through in order too,
  // which is the part nothing else can recover: a like cast and taken back
  // while the tab was closed is replayed as both. It costs what keeping the tab
  // open the whole time would have.
  //
  // But only once per browser. Reading from the post on every open meant a
  // reload forty minutes in replayed all forty again, after the page it
  // replaced had already caught up. So the place the watch had reached is kept
  // here with the rows it had seen by then, and a reload carries on from that
  // place, as if the old socket had dropped and come back. A delete of a row
  // from before it is still recognised: the rows are handed back to the
  // stream as already known.
  useEffect(() => {
    if (!liveKey || sealedNow) return undefined;
    const kept = loadCheckpoint(liveKey);
    const keptKeys = new Map((kept?.rows || []).map((r) => [r.rkey, r]));
    if (kept?.rows.length) {
      setFeed((f) => {
        const next = mergeWitness(f, kept.rows);
        return witnessChanged(f, next) ? next : f;
      });
    }
    let lingering = null;
    let lingerTimer = null;
    let close = () => {};
    const finishLinger = () => {
      const l = lingering;
      lingering = null;
      clearTimeout(lingerTimer);
      close();
      l?.release();
      if (linger.current === l) linger.current = null;
    };
    close = watchSubject(liveSubject, {
      // No budget here. A cap made sense while this was a curiosity; it does not
      // survive contact with a piece that stands for an hour, because the thing
      // the cap ends is the watch, and the watch is the measurement. The bytes
      // are the artist's own and are reported as they accrue; the socket closes
      // with the panel, and on the seal, which is when there is nothing left to
      // notice. There is no switch, because there was never a moment during a
      // piece when throwing it was the right thing to do.
      budgetBytes: null,
      fromMs: livePostedMs - WATCH_LEAD_MS,
      resume: kept,
      known: (rkey, author) => {
        const row = feedKeys.current.get(rkey) || keptKeys.get(rkey);
        return row && (!row.did || row.did === author) ? row.k : null;
      },
      // And a drop resumes exactly, however long it lasted: a phone locked in
      // a pocket for ten minutes comes back to those ten minutes, not to now.
      maxReplayMs: LOOKBACK_MS,
      onStatus: (status) => {
        // Tagged with its piece, so a checkpoint is never written from the
        // last status of the watch before.
        const s = { ...status, piece: liveKey };
        streamRef.current = s;
        setStream(s);
        // What the record claims to have watched is what the stream actually
        // delivered, read off its first event, not when this effect ran.
        if (s.coveredFrom != null) {
          const from = Math.max(0, s.coveredFrom - livePostedMs);
          setWitnessFrom((v) => (v == null ? from : Math.min(v, from)));
        }
        if (lingering && s.atMs >= lingering.sealedMs) finishLinger();
      },
      onEvent: (ev) => {
        // Held open past a seal to finish a replay: what it reads from after
        // the gate is the afterlife, which the measurement owns.
        if (lingering) {
          const row = ev.op === 'delete' ? null : witnessRow(ev, livePostedMs);
          const at = row ? livePostedMs + row.offMs : Date.parse(ev.time || '');
          if (!(at < lingering.sealedMs)) return;
        }
        setFeed((f) => {
          if (ev.op === 'delete') {
            // Somebody taking it back, watched rather than inferred. Six of the
            // thirteen breaking likes were deleted; this is the only way to see
            // one happen — and now the only way it gets recorded.
            return withdrawWitness(f, ev.rkey, ev.time ? Date.parse(ev.time) : Date.now(), livePostedMs);
          }
          const row = witnessRow(ev, livePostedMs);
          if (!row) return f;
          // Bounded: a piece draws tens of records, but this is pointed at
          // whatever post it's given and must not grow forever.
          if (f.length >= FEED_MAX && !f.some((x) => x.rkey === row.rkey)) return f;
          return mergeWitnessRow(f, row);
        });
      },
    });
    return () => {
      // Sealed while the stream was still replaying the piece so far. Closing
      // now would leave the log ending wherever the replay had got to, under a
      // `witnessFromMs` that says it covers the start, so the socket is held
      // until it reads past the seal and the measurement waits for it.
      const l = linger.current;
      if (l && l.rkey === liveKey) {
        lingering = l;
        if ((streamRef.current?.atMs || 0) >= l.sealedMs) {
          finishLinger();
        } else {
          lingerTimer = setTimeout(finishLinger, CATCH_UP_WAIT_MS);
        }
        return;
      }
      close();
    };
  }, [liveKey, liveSubject, sealedNow, livePostedMs]);

  // Faces for whoever turns up, resolved as new DIDs appear. An answer is kept
  // whenever it lands, and a miss is asked again; see profileAsker.
  const profiles = useProfiles(feed.map((e) => e.did));

  // The place the stream has reached, kept with the rows it had seen by then,
  // so a reload carries on from here. Both come out of the same render, which
  // is what makes them agree: a status's seq has already delivered every event
  // before it, and those events' rows were queued before the status was. The
  // seal ends it, since the measurement owns the piece from there.
  useEffect(() => {
    if (!liveKey) return;
    if (sealedNow) {
      keepCheckpoint(null);
      return;
    }
    if (stream?.piece !== liveKey) return;
    const point = watchCheckpoint(liveKey, stream, feed, { profiles });
    if (point) keepCheckpoint(point);
  }, [liveKey, sealedNow, stream, feed, profiles]);

  /**
   * Write the witnessed log onto the piece's record, mid-piece.
   *
   * A read-modify-write rather than a blind put: the record is small and the
   * piece is live, but the seal writes the same key and losing a measurement to
   * a late witness write would be much worse than losing a witness row. If the
   * record has been sealed since this was scheduled, the measurement owns it
   * from here and this backs off entirely.
   *
   * Never surfaces an error. The log is a bonus on top of the watch; a PDS
   * hiccup must not put a red line across the panel at the one moment its job
   * is to show one like.
   */
  async function saveWitness(piece, rows, fromMs) {
    if (!piece || !rows.length || savedWitness.current.busy || savedWitness.current.stop) return;
    savedWitness.current.busy = true;
    try {
      const current = await readPiece(piece.rkey);
      if (current.sealedAt) return; // measured since; not ours to write
      // Folded over what the record already holds, not written in place of it.
      // Two tabs can watch one piece — a laptop open since it went up and a
      // phone opened forty seconds in — and Jetstream only reports a delete to
      // a subscription that saw the create, so the phone never learns that a
      // like from +10s was taken back at +60s. Writing this panel's rows flat
      // would erase the laptop's `goneMs`, and if the phone is the tab that
      // seals, the withdrawal is gone for good. `mergeWitnessRow` keeps a row
      // known to be gone gone, which is exactly the rule this needs.
      const merged = witnessToRecord(
        mergeWitness(witnessFromRecord(current.witnessed) || [], witnessFromRecord(rows) || []),
      );
      await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: NSID,
        rkey: piece.rkey,
        record: {
          ...current,
          witnessed: merged,
          ...(fromMs != null
            ? {
                // The earliest watch wins: a tab that started later must not
                // narrow the window the record claims to have covered.
                witnessFromMs: Math.round(
                  typeof current.witnessFromMs === 'number'
                    ? Math.min(current.witnessFromMs, fromMs)
                    : fromMs,
                ),
              }
            : {}),
        },
      });
      savedWitness.current.rows = rows;
      savedWitness.current.at = Date.now();
    } catch {
      /* try again on the next arrival */
    } finally {
      savedWitness.current.busy = false;
    }
  }

  // The log, on its way to the record while the piece is still running. The
  // first arrival goes immediately — a viewer on the piece's own page should
  // see it — and a burst after that is collected for a couple of seconds so a
  // busy thread is one write rather than nine.
  useEffect(() => {
    if (!live || sealedNow || !feed.length) return undefined;
    const rows = witnessToRecord(feed, { profiles });
    if (!witnessChanged(savedWitness.current.rows, rows)) return undefined;
    const since = Date.now() - savedWitness.current.at;
    const id = setTimeout(
      () => saveWitness(live, rows, witnessFrom),
      since > WITNESS_SAVE_MAX_MS ? 0 : WITNESS_SAVE_MS,
    );
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, sealedNow, feed, profiles, witnessFrom]);

  /* ---------------------------------------------------------------- */
  /* Answering the thread from the dashboard                            */
  /* ---------------------------------------------------------------- */

  /**
   * A strong ref for something the stream just reported.
   *
   * Liking or replying needs the target's CID, and a stream event carries a
   * record key and no hash. The AppView has both and is one call — but it is
   * also the index the stream exists to beat, and a reply written four seconds
   * ago may not be in it yet. So the author's own PDS is the fallback: slower
   * (a DID document, then the record) and always right.
   */
  async function strongRef(uri, { did: author, collection, rkey }) {
    const viaApp = await getPosts([uri]).catch(() => ({}));
    if (viaApp[uri]?.cid) return { uri, cid: viaApp[uri].cid };
    const pds = await resolvePds(author);
    const rec = await getRecord(pds, { repo: author, collection, rkey });
    if (!rec?.cid) throw new Error('could not read that post’s CID to act on it');
    return { uri, cid: rec.cid };
  }

  /**
   * Like a reply or a quote. Not the piece — nothing here can like the piece,
   * and a like on somebody's reply is a like on their post, which is neither a
   * backlink of the piece nor in any of its counts.
   *
   * Toggles, because the reason to have this at all is that the piece is up and
   * you are moving fast, and moving fast is how you like the wrong row.
   */
  async function likeRow(row) {
    const uri = rowUri(row);
    if (!uri || acting) return;
    setActing(row.rkey);
    setError(null);
    try {
      const existing = acted[row.rkey]?.likeUri;
      if (existing) {
        await agent.com.atproto.repo.deleteRecord({
          repo: did,
          collection: LIKE,
          rkey: rkeyFromAtUri(existing),
        });
        setActed((a) => ({ ...a, [row.rkey]: {} }));
        return;
      }
      const subject = await strongRef(uri, {
        did: row.did,
        collection: KIND_COLLECTION[row.k],
        rkey: row.rkey,
      });
      const res = await agent.com.atproto.repo.createRecord({
        repo: did,
        collection: LIKE,
        record: { $type: LIKE, subject, createdAt: new Date().toISOString() },
      });
      setActed((a) => ({ ...a, [row.rkey]: { likeUri: res?.data?.uri || '' } }));
    } catch (err) {
      // Said on the row as well. The error line is at the top of the panel,
      // which on a phone scrolled down to the thread is off screen, and a like
      // that failed there looked exactly like a tap that never registered.
      setActed((a) => ({ ...a, [row.rkey]: { ...a[row.rkey], failed: true } }));
      setError(err?.message || String(err));
    } finally {
      setActing(null);
    }
  }

  /**
   * Answer a row, in the thread it belongs to.
   *
   * A reply to the piece is in the piece's thread, so the root is the piece. A
   * quote is the root of its own thread somewhere else entirely, so it is its
   * own root. Getting that backwards doesn't fail — it posts into the wrong
   * conversation, which is worse.
   */
  async function sendReply() {
    const target = replyTo;
    if (!target?.text?.trim() || !live) return;
    setActing(target.rkey);
    setError(null);
    try {
      const parent = await strongRef(rowUri(target), {
        did: target.did,
        collection: KIND_COLLECTION[target.k],
        rkey: target.rkey,
      });
      const root =
        target.k === 'reply'
          ? await strongRef(subjectOf(live), { did, collection: POST, rkey: live.rkey })
          : parent;
      const rt = new RichText({ text: target.text.trim() });
      await rt.detectFacets(agent);
      await agent.com.atproto.repo.createRecord({
        repo: did,
        collection: POST,
        record: {
          $type: POST,
          text: rt.text,
          ...(rt.facets?.length ? { facets: rt.facets } : {}),
          reply: { root, parent },
          langs: ['en'],
          createdAt: new Date().toISOString(),
        },
      });
      setReplyTo(null);
      setNote(`Replied to @${profiles[target.did]?.handle || target.h || 'them'}.`);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setActing(null);
    }
  }

  // The tab title carries the alarm, so a piece that gets liked while this is
  // in a background tab still says so in the tab strip.
  //
  // It sits ON TOP of the shell's title rather than replacing it: the surface's
  // own "Ratioed studio — Admin — dame.is" is set by the pane, this captures
  // whatever is there and puts it back on the way out, and React flushes every
  // cleanup in a commit before any effect — so leaving the surface restores the
  // shell's title a beat before the next surface sets its own. With no piece
  // live this effect does nothing at all, which is why the tab reads correctly
  // on arrival.
  useEffect(() => {
    if (!live) return undefined;
    const prevTitle = document.title;
    document.title = sealed
      ? `sealed · take ${live.take}`
      : seenLike
        ? '● LIKED — seal it'
        : withdrawn
          ? '○ un-liked · take ' + live.take
          : `alive · take ${live.take}`;
    return () => {
      document.title = prevTitle;
    };
  }, [live, seenLike, withdrawn, sealed]);

  /* ---------------------------------------------------------------- */

  /** Write the post, then its record. The piece is alive from here. */
  async function publish() {
    if (!draft.trim()) return;
    if (!window.confirm(`Post take ${take} to Bluesky now?\n\nThe piece is live the moment this lands.`)) {
      return;
    }
    setBusy('publish');
    setError(null);
    try {
      const rt = new RichText({ text: draft.trim() });
      await rt.detectFacets(agent);

      const embed = quote ? { $type: 'app.bsky.embed.record', record: quote } : undefined;

      const res = await agent.com.atproto.repo.createRecord({
        repo: did,
        collection: POST,
        record: {
          $type: POST,
          text: rt.text,
          ...(rt.facets?.length ? { facets: rt.facets } : {}),
          ...(embed ? { embed } : {}),
          langs: ['en'],
          createdAt: new Date().toISOString(),
        },
      });
      const rkey = rkeyFromAtUri(res?.data?.uri);
      if (!rkey) throw new Error('the post was written but its record key came back empty');

      // Held from here on, because the post now EXISTS. Everything downstream
      // — the stream, the poll, the seal button, this page's whole reason to be
      // open — hangs off the record below, and a failure writing it used to
      // leave the composer exactly as it was: same draft, same take number,
      // same button. Pressing it again posted a byte-identical duplicate, and
      // only the second one got a record. The first was invisible to the studio
      // and to the scan until it was threadgated by hand, while the link inside
      // it 404'd.
      setOrphan({ rkey, take });
      await writePieceRecord(rkey, take);
      setOrphan(null);
      setDraft('');
      setNote(`Take ${take} is up. Watching for the like.`);
      await refresh();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /** The record a live piece needs: itself, and nothing measured. */
  async function writePieceRecord(rkey, forTake) {
    await agent.com.atproto.repo.putRecord({
      repo: did,
      collection: NSID,
      rkey,
      record: {
        $type: NSID,
        take: forTake,
        subject: subjectUri(rkey),
        // The PDS write time, decoded from the key it just assigned — the same
        // clock every other piece's postedAt was read from.
        postedAt: tidToTimestamp(rkey) || new Date().toISOString(),
      },
    });
  }

  /** Finish a post whose record never landed. */
  async function finishOrphan() {
    if (!orphan) return;
    setBusy('publish');
    setError(null);
    try {
      await writePieceRecord(orphan.rkey, orphan.take);
      setOrphan(null);
      setDraft('');
      setNote(`Take ${orphan.take} is up. Watching for the like.`);
      await refresh();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Close replies, measure, and post the concluding reply: one press.
   *
   * The gate goes first and alone: it is the artwork, and every millisecond
   * between the like and this write is in the recorded reaction time. Measuring
   * is a read and can wait the extra second. The reply goes last, after the
   * gate's write has come back and the record is written, so it can't land
   * before the seal it announces; no fixed delay is needed for that.
   *
   * The reply posts itself unless it shouldn't go out unread: nobody to blame
   * yet, a part too long to post, or counts that lean on the log for a stretch
   * it wasn't watching while Constellation is behind. Then it waits in the panel
   * below with the reason, as every reply used to.
   */
  async function seal() {
    if (!live) return;
    setBusy('seal');
    setError(null);
    try {
      const sealedAt = new Date().toISOString();
      await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: GATE,
        rkey: live.rkey,
        record: {
          $type: GATE,
          post: subjectOf(live),
          allow: [],
          createdAt: sealedAt,
        },
      });
      // The artwork is finished as of this line. Say so before the read.
      //
      // If the stream is still replaying the piece so far (a panel opened or
      // reloaded moments ago), it is held open past the seal rather than shut
      // on it; `measureAndFinish` waits on `done`. Decided here, before the
      // render that closes it, so the two can't race.
      const s = streamRef.current;
      if (s && s.state !== 'spent' && (s.behindMs || 0) > CATCHING_UP_MS) {
        let release = () => {};
        const done = new Promise((r) => {
          release = r;
        });
        linger.current = { rkey: live.rkey, sealedMs: Date.parse(sealedAt), release, done };
      }
      setSealed({ rkey: live.rkey, sealedAt });
      setNote('Sealed. Measuring…');

      // When it ended, written before anything is measured.
      //
      // The measurement can fail — the backlink index goes down, a token
      // expires — and everything after this point used to be one write at the
      // end, so a failure left a record with no `sealedAt` at all. `isLive`
      // stayed true while `justSealed` hid both seal buttons, and the series
      // list iterates finished pieces, so nothing could reach it. Reloading
      // re-offered "Seal this piece", which putRecords a fresh `createdAt` over
      // the same threadgate rkey — destroying both witnesses to when the gate
      // actually landed, and inflating the lifespan and the reaction time by
      // however long the recovery took.
      const held = await readPiece(live.rkey).catch(() => null);
      await agent.com.atproto.repo
        .putRecord({
          repo: did,
          collection: NSID,
          rkey: live.rkey,
          record: {
            ...(held || {}),
            $type: NSID,
            sealedAt,
            lifespanMs: Date.parse(sealedAt) - Date.parse(live.postedAt),
          },
        })
        .catch(() => {}); // the measurement below is the one that must land
      const measured = await measureAndFinish(live, sealedAt);
      if (!measured) return;
      const tooLong = announcementParts(measured.announce.text).some(
        (part) => graphemes(shortenPost(part).text) > POST_MAX,
      );
      const hold = !measured.named
        ? 'nobody to name as the breaker yet'
        : tooLong
          ? `a part of it is over ${POST_MAX} characters`
          : !measured.countsWhole
            ? 'the log didn’t watch the whole piece and Constellation is behind, so the counts may be short'
            : null;
      if (hold) {
        setNote(`${measured.note} The reply is drafted below and not posted: ${hold}.`);
        return;
      }
      await postAnnouncement(measured.announce, { after: measured.note });
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Read the piece's backlinks and fill in everything the record was missing.
   *
   * Separate from `seal` and re-runnable, because the backlink index lags: a
   * like cast eight seconds ago may not be indexed yet. The log the studio kept
   * covers that, since the alive window counts whatever either of them saw, so
   * pressing this again is for the afterlife and for a piece nothing watched.
   *
   * Returns the concluding reply as drafted, and whether its counts can be
   * trusted without a person reading them first (see `seal`).
   */
  async function measureAndFinish(piece, sealedAtIso) {
    const sealedAt = sealedAtIso || piece.sealedAt;
    if (!sealedAt) return null;
    const subject = subjectOf(piece);
    const sealedMs = Date.parse(sealedAt);
    const postedMs = Date.parse(piece.postedAt);
    const lifespanMs = sealedMs - postedMs;
    // Read now, used after the log is in hand: an index that doesn't answer is
    // only fatal when the log can't stand in for it.
    const indexRead = fetchPieceRecords(subject).then(
      (r) => ({ records: r, error: null }),
      (error) => ({ records: [], error }),
    );

    // A seal that caught the stream mid-replay: let it read up to the seal
    // first, so the log written below runs all the way to the gate.
    const lingering = linger.current;
    if (lingering?.rkey === piece.rkey) {
      setNote('Sealed. Reading the stream up to the seal…');
      await Promise.race([
        lingering.done,
        new Promise((r) => setTimeout(r, CATCH_UP_WAIT_MS + 1000)),
      ]);
      setNote('Sealed. Measuring…');
    }

    // From here the measurement owns this record. A pending witness write is
    // cancelled by the effect that scheduled it, but one already in flight read
    // an unsealed record and would put the piece back to alive if it landed
    // last, so it gets waited out rather than raced.
    savedWitness.current.stop = true;
    for (let i = 0; i < 40 && savedWitness.current.busy; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }

    // The witnessed log, as it will be written: whatever is in this panel now,
    // folded over whatever the record already holds. Read back rather than
    // assumed, because a re-measure minutes later runs with an empty feed — the
    // piece stopped being live and the panel let it go — and the log written
    // while it ran must survive that.
    const held = await readPiece(piece.rkey).catch(() => null);
    // The panel's feed and its start belong to whichever piece is live, and
    // "Measure" can be pressed on an older one while a new one is up. Only the
    // piece they were collected for gets them.
    const ours = piece.rkey === liveKey;
    const witnessRows = mergeWitness(
      witnessFromRecord(held?.witnessed) || [],
      ours ? feedRef.current : [],
    );
    const witnessed = witnessToRecord(witnessRows, { profiles });
    // The earlier of the two. The record's used to win outright, so a panel
    // that had replayed the piece from its first second sealed it still saying
    // "watching began 3m13s in" — whatever a tab had written before it.
    const fromCandidates = [
      typeof held?.witnessFromMs === 'number' ? held.witnessFromMs : null,
      ours && witnessFrom != null ? Math.round(witnessFrom) : null,
    ].filter((v) => v != null);
    const witnessFromMs = fromCandidates.length ? Math.min(...fromCandidates) : null;
    // Whether the log can speak for the whole piece: watching began within the
    // second the socket takes to open, and no reconnect lost a stretch of it.
    const gapMs = ours ? streamRef.current?.gapMs || 0 : 0;
    const logIsWhole = witnessFromMs != null && witnessFromMs <= LOG_WHOLE_MS && !(gapMs > 0);

    // The index's records, and the log's standing ones it lacks: the alive
    // window counts whatever either of them saw. See `withWitnessed`.
    const { records: indexed, error: indexError } = await indexRead;
    if (indexError && !logIsWhole) throw indexError;
    const { records, added: fromLog } = withWitnessed(indexed, witnessRows, { lifespanMs });
    const windows = measureWindows(records, sealedMs, did);
    // Profiles rather than handles alone: the same call carries how many
    // followers each participant had, which is the one figure on the record
    // that would be a different number tomorrow. Reading it now is what makes
    // the reach score a measurement instead of a guess about the past.
    const measuredProfiles = await resolveProfiles(records.map((r) => r.did));
    const handles = Object.fromEntries(
      Object.entries(measuredProfiles).map(([k, p]) => [k, p.handle]).filter(([, h]) => h),
    );

    // Every name this pass has any claim on, weakest first.
    //
    // The measurement's own read is the freshest and wins, but it is one call
    // to one AppView and it can simply fail — and when it does, `buildEventLog`
    // labels every row "(unresolvable)" and writes that onto the record, where
    // it is indistinguishable from an account that has since been deleted. It
    // happened on take 16: thirteen people, all of them named in the witnessed
    // log by the stream that watched them arrive, all of them recorded as
    // unresolvable because one getProfiles call didn't answer.
    //
    // So the log's own handles, the profiles the panel resolved while the piece
    // was running, and — on a re-measure — whatever the record already says,
    // stand behind it. None of them is a measurement; a handle isn't one either.
    const knownHandles = {
      ...namedHandles((held?.events || []).map((e) => [e.did, e.h === UNRESOLVED_HANDLE ? '' : e.h])),
      ...namedHandles(witnessRows.map((r) => [r.did, r.h])),
      ...namedHandles(Object.entries(profiles).map(([d, p]) => [d, p?.handle])),
      ...handles,
    };
    const events = buildEventLog(records, {
      postedAtMs: postedMs,
      sealedAtMs: sealedMs,
      selfDid: did,
      profiles: measuredProfiles,
      handles: knownHandles,
    });

    // Whether the index had caught up with the log. On take 46 Constellation
    // hadn't, and on take 47 it had stopped indexing hours before the post, and
    // both times it answered with an empty list. The log's records are counted
    // either way; this says whether the reply's counts lean on the log for a
    // stretch it wasn't watching (see `seal`), and goes in the note.
    // A record from the last minute is the index trailing, as it always does
    // by a few seconds, rather than stopping.
    const fromLogKeys = new Set(fromLog.map((r) => r.rkey));
    const indexBehind =
      Boolean(indexError) ||
      witnessRows.some(
        (r) => fromLogKeys.has(r.rkey) && r.did !== did && r.offMs < lifespanMs - INDEX_GRACE_MS,
      );
    const countsWhole = logIsWhole || !indexBehind;

    // Who to name, and when they did it. See resolveBreaker: the index first,
    // the standing witnessed like when the index is only lagging, and the
    // withdrawn one when there is nothing left for any index to hold.
    const breaking = resolveBreaker({
      indexLike: windows.breakingLike,
      rows: witnessRows,
      postedMs,
      sealedMs,
    });

    const breakerDid = breaking?.did || likes?.likes?.[0]?.actor?.did || null;
    const handle =
      (breakerDid && knownHandles[breakerDid]) ||
      breaking?.handle ||
      likes?.likes?.[0]?.actor?.handle ||
      'unknown';
    const likeSurvives = Boolean(breaking?.likeSurvives);
    const measuredAt = new Date().toISOString();
    const hasAudience = events.some((e) => typeof e.fr === 'number');

    // Who broke it, with the held answer underneath: a name this pass cannot
    // find must not erase one somebody entered by hand, and a re-measure runs
    // with no live piece, so it finds no breaker of its own.
    const breaker = { ...(held?.breaker || {}) };
    if (handle !== 'unknown' || !breaker.handle) breaker.handle = handle;
    if (breakerDid) breaker.did = breakerDid;
    breaker.likeSurvives = likeSurvives;
    // Present with `likeSurvives: false` when the log timed a like the index
    // can no longer be shown — the lexicon's `reactionRecovered` case, and the
    // reason the log is written to the record at all.
    if (breaking) breaker.reactionMs = sealedMs - breaking.at;
    if (breaking?.recovered) breaker.reactionRecovered = true;
    // Cleared by a pass that found the like standing, so the flag can never
    // outlive the condition it describes.
    else if (likeSurvives) delete breaker.reactionRecovered;

    // Whatever the record already holds, with this pass's measurement over it.
    //
    // This used to be a bare literal, which made "Measure again" the one writer
    // in the subsystem that replaced instead of patching — every other one
    // ({...current}, {...held}, {...v}) merges. The cost was specific and
    // silent: a piece measured while the index lagged offers "name the breaker"
    // and "Measure again" side by side, and pressing the second after the first
    // put back `{handle: 'unknown', likeSurvives: false}` over the name and DID
    // just entered by hand, because a re-measure runs with no live piece and so
    // finds no breaker of its own. `lede`, `statedTally` and `announceLagMs` —
    // none of which this pass produces — went the same way.
    const value = {
      ...(held || {}),
      $type: NSID,
      take: piece.take,
      subject,
      postedAt: piece.postedAt,
      sealedAt,
      lifespanMs,
      breaker,
      preSeal: windows.preSeal,
      postSeal: windows.postSeal,
      ...(events.length ? { events } : {}),
      // The log stays on the record as it was watched, withdrawals and all,
      // beside the events it supplied: it is the only account of a record cast
      // and taken back, and the page marks those rows as what they are.
      ...(witnessed.length ? { witnessed } : {}),
      ...(witnessFromMs != null ? { witnessFromMs } : {}),
      measuredAt,
      // Measured in the same pass, so the audiences are as current as the
      // counts are. Stamped anyway — a backfilled piece carries a date years
      // off its own, and only this field says which kind a piece is.
      ...(hasAudience ? { audienceAt: measuredAt } : {}),
      source: indexError
        ? WITNESS_SOURCE
        : fromLog.length
          ? sourceWithWitness('constellation.microcosm.blue')
          : 'constellation.microcosm.blue',
    };
    await agent.com.atproto.repo.putRecord({ repo: did, collection: NSID, rkey: piece.rkey, record: value });

    const shaped = normalizePiece(piece.rkey, value);
    // The reply needs a strong ref to the post it concludes. Read it here,
    // while already on the network, so pressing "Post the reply" is one write
    // and can't fail on a lookup.
    const pds = await resolvePds(did).catch(() => null);
    const post = pds
      ? await getRecord(pds, { repo: did, collection: POST, rkey: piece.rkey }).catch(() => null)
      : null;
    const drafted = {
      piece: shaped,
      ref: post?.cid ? { uri: subject, cid: post.cid } : null,
      // The reply's counts are the record's: everything either source saw
      // before the seal.
      text: announcementDraft({
        handle,
        piece: shaped,
        others: finished(pieces),
        announcement: announceTpl,
      }),
    };
    setAnnounce(drafted);
    // How far it got before the gate closed, said here because this is the one
    // moment the figure is worth acting on: an amplifier who has just carried
    // the piece to a real audience is the difference between a take nobody saw
    // and a take that travelled, and the announcement is still unwritten.
    const reach = pieceReach(shaped.events);
    const reachNote = reach.measurable
      ? ` Reach while alive: ${fmtReach(reach.alive.raw)}${
          reach.alive.top ? ` — mostly @${reach.alive.top.handle}.` : '.'
        }`
      : '';
    // What the index couldn't supply, said once. Not a fault in the record any
    // more, since the log's records are counted, but worth knowing: an index
    // that has stopped will also miss the afterlife until it recovers.
    const behindNote = indexError
      ? ' Constellation didn’t answer, so the figures are the log’s alone.'
      : indexBehind
        ? ` Constellation was missing ${fromLog.length} record${fromLog.length === 1 ? '' : 's'} the log saw; they’re counted from the log.`
        : '';
    const note =
      (!breaking
        ? 'Measured, but neither the index nor the log has a like — measure again in a minute.'
        : breaking.recovered
          ? `Measured. @${handle} liked it and deleted the like; the reaction time — ${fmtSeconds(
              sealedMs - breaking.at,
            )} — is off the log the stream kept, and the record says so.`
          : `Measured. Reaction ${fmtSeconds(sealedMs - breaking.at)}.`) +
      behindNote +
      reachNote;
    setNote(note);
    await refresh();
    return { announce: drafted, note, countsWhole, named: handle !== 'unknown' };
  }

  /** Measure a sealed piece. Defaults to the one the announcement panel is
   *  holding; also reachable from a piece whose measurement failed at the seal,
   *  which has no announcement panel because it never got that far. */
  async function remeasure(target) {
    const piece = target || announce?.piece;
    if (!piece?.sealedAt) return;
    setBusy('measure');
    setError(null);
    try {
      await measureAndFinish(piece, piece.sealedAt);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Save the page's words.
   *
   * A field left at its default is written as an empty string rather than as
   * the default's text: the record then says "the site's own sentence" rather
   * than freezing a copy of it, and rewording the built-in later reaches every
   * page that never overrode it. Nothing here is validated against anything —
   * it is prose, and the only thing it can break is a sentence.
   */
  async function saveCopy() {
    setBusy('copy');
    setError(null);
    try {
      const record = { $type: COPY_NSID, updatedAt: new Date().toISOString() };
      for (const { key } of COPY_FIELDS) {
        const written = (copyDraft?.[key] ?? '').trim();
        if (written && written !== DEFAULT_COPY[key]) record[key] = written;
      }
      await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: COPY_NSID,
        rkey: 'self',
        record,
      });
      setCopy(mergeCopy(record));
      setCopyDraft(null);
      setNote('Saved. The piece pages read it on their next load.');
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Save the template.
   *
   * Refused if the discovery scan wouldn't recognise what it produces. That is
   * the failure this whole editor risks introducing and the one the project
   * has already had: take #13 reworded the opening line, the scan stopped
   * seeing it, and it went unmeasured until somebody checked by hand.
   */
  async function saveTemplate() {
    const announcement = annDraft ?? announceTpl ?? DEFAULT_ANNOUNCEMENT;
    const problems = [...templateProblems(tplDraft, take), ...announcementProblems(announcement)];
    if (problems.length) {
      setError(problems.join(' '));
      return;
    }
    setBusy('template');
    setError(null);
    try {
      await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: TEMPLATE_NSID,
        rkey: 'self',
        record: {
          $type: TEMPLATE_NSID,
          text: tplDraft,
          announcement,
          updatedAt: new Date().toISOString(),
        },
      });
      setTemplate(tplDraft);
      setAnnounceTpl(announcement);
      setAnnDraft(null);
      fillDraft(tplDraft, take);
      setTplDraft(null);
      setNote('Template saved. The composer above is rewritten from it.');
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Repair one piece: fill in whatever it is missing, break nothing.
   *
   * This replaced four buttons — recover the reaction, put names back, backfill
   * audiences, read the afterlife — each of which knew a different amount about
   * what was safe to touch, and between them made the artist diagnose a record
   * before fixing it. What is missing is something the record can be asked (see
   * lib/ratioedRepair.js), so it is asked, and the answer decides what is
   * written.
   *
   * It cannot damage a measurement. Every step either fills a gap or replaces
   * the window the lexicon defines as re-readable — everything after the seal.
   * The alive figures, the reaction time and the witnessed log are never
   * re-derived, because a like cast and deleted while a piece was up is gone
   * from every index and a second reading of that window is always the smaller
   * one.
   */
  async function repair(piece) {
    setBusy(`repair:${piece.rkey}`);
    setError(null);
    try {
      const value = await readPiece(piece.rkey);
      const { changes, written } = await repairPiece({
        agent,
        did,
        collection: NSID,
        rkey: piece.rkey,
        value,
        onProgress: (m) => setNote(`Take ${pieceSlug(piece)}: ${m}…`),
      });
      setNote(
        written
          ? `Take ${pieceSlug(piece)}: ${changes.join(', ')}.`
          : `Take ${pieceSlug(piece)} has nothing missing.`,
      );
      await refresh();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }


  /** The record as it stands, so a recovery patches rather than rewrites. */
  async function readPiece(rkey) {
    const res = await agent.com.atproto.repo.getRecord({ repo: did, collection: NSID, rkey });
    const value = res?.data?.value;
    if (!value) throw new Error('could not read the piece record to update it');
    return value;
  }

  /**
   * Say who ended a piece, by hand.
   *
   * Everything else on a record is measured or witnessed, and this is neither:
   * it is the artist naming somebody the apparatus lost. Take 16 is why it
   * exists — a like deleted 329ms after it landed, recorded as "unknown", and
   * with no name on the record the breaker is in no roster, has no face on the
   * piece's page, and cannot be replayed against, because the replay filters
   * the firehose by the account it is looking for.
   *
   * The DID is resolved and stored alongside the handle, which is the point of
   * doing this in a form rather than by editing JSON: a handle is a rented name
   * and the roster is keyed by DID. Nothing else on the record is touched, and
   * a reaction time is NOT invented — if one is recoverable it comes from the
   * log or the replay, both of which are measurements.
   */
  async function nameBreaker(piece, typed) {
    const handle = String(typed || '').trim().replace(/^@+/, '').toLowerCase();
    if (!handle) return;
    setBusy(`name:${piece.rkey}`);
    setError(null);
    try {
      const breakerDid = handle.startsWith('did:')
        ? handle
        : await resolveHandle(handle).catch(() => null);
      if (!breakerDid) throw new Error(`@${handle} doesn’t resolve to a DID`);
      const held = await readPiece(piece.rkey);
      const b = held.breaker || {};
      await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: NSID,
        rkey: piece.rkey,
        record: {
          ...held,
          breaker: {
            ...b,
            handle: handle.startsWith('did:') ? b.handle || handle : handle,
            did: breakerDid,
            // Untouched unless it was never set: whether the like still exists
            // is a fact about the network, and naming somebody is not evidence
            // either way.
            likeSurvives: b.likeSurvives ?? false,
          },
        },
      });
      setNaming(null);
      setNote(`Take ${pieceSlug(piece)} was ended by @${handle}. ${breakerDid} is on the record.`);
      await refresh();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }


  /**
   * Post the concluding reply, in the thread it concludes.
   *
   * Takes the draft rather than reading the panel's state, because the seal
   * posts it in the same press that drafted it and that state hasn't rendered
   * yet. `after` is the seal's measurement note, kept beside "finished".
   */
  async function postAnnouncement(reply, { after = '' } = {}) {
    if (!reply?.text.trim() || !reply.piece) return;
    setBusy('announce');
    setError(null);
    try {
      let ref = reply.ref;
      if (!ref) {
        // The seal-time lookup didn't land. One retry, since without a strong
        // ref there is no reply.
        const pds = await resolvePds(did);
        const post = await getRecord(pds, { repo: did, collection: POST, rkey: reply.piece.rkey });
        if (!post?.cid) throw new Error('could not read the piece post’s CID to reply to it');
        ref = { uri: subjectUri(reply.piece.rkey), cid: post.cid };
      }

      // One reply, or a thread of them. What a piece has to say about itself
      // as it ends outgrew a single post once it started carrying links — see
      // ANNOUNCEMENT_BREAK — so the template says where it breaks and each
      // part is posted as a reply to the one before it. The root stays the
      // piece throughout, which is what keeps the whole thing one thread.
      //
      // The first is the one that matters: it carries the blame sentence the
      // site reads the breaker back out of, and it is the one the record is
      // stamped from. A later part that fails leaves a posted announcement and
      // a reported error rather than an unposted piece.
      const parts = announcementParts(reply.text);
      let posted = null;
      let parent = ref;
      for (const part of parts) {
        // The draft carries whole URLs, because a link somebody cannot read the
        // end of is one they cannot check. The post carries the short form and
        // the whole URL in a facet beside it, which is how the client that
        // composes these posts by hand does it and why its counter and ours now
        // agree. See shortenPost.
        const { text, links } = shortenPost(part);
        const rt = new RichText({ text });
        await rt.detectFacets(agent);
        // Whatever the detector made of a shortened URL is wrong by
        // construction — it is a plausible host and it points at itself — so
        // our spans win over anything overlapping them. The mentions it found
        // are the reason it runs at all.
        const overlaps = (f) =>
          links.some((l) => f.index.byteStart < l.end && l.start < f.index.byteEnd);
        const facets = [
          ...(rt.facets || []).filter((f) => !overlaps(f)),
          ...links.map((l) => ({
            index: { byteStart: l.start, byteEnd: l.end },
            features: [{ $type: 'app.bsky.richtext.facet#link', uri: l.uri }],
          })),
        ].sort((a, b) => a.index.byteStart - b.index.byteStart);
        const res = await agent.com.atproto.repo.createRecord({
          repo: did,
          collection: POST,
          record: {
            $type: POST,
            text: rt.text,
            ...(facets.length ? { facets } : {}),
            reply: { root: ref, parent },
            langs: ['en'],
            createdAt: new Date().toISOString(),
          },
        });
        posted ||= res;
        if (res?.data?.uri && res?.data?.cid) parent = { uri: res.data.uri, cid: res.data.cid };
      }

      // How long the piece stood finished before it was announced.
      //
      // Takes 1–13 all carry this; 14 onwards carry none, because the only
      // thing that ever wrote it was the legacy scan path — this function
      // created the reply, discarded the response and never touched the record.
      // There is no later pass that could backfill it either: `pieceGaps` has
      // no case for it, and posting the announcement is what clears this panel.
      // Read off the reply's own key, like every other time in the project.
      const replyRkey = rkeyFromAtUri(posted?.data?.uri);
      const announcedMs = Date.parse(tidToTimestamp(replyRkey) || '');
      const sealedMs = Date.parse(reply.piece.sealedAt || '');
      if (Number.isFinite(announcedMs) && Number.isFinite(sealedMs)) {
        const held = await readPiece(reply.piece.rkey).catch(() => null);
        if (held) {
          await agent.com.atproto.repo
            .putRecord({
              repo: did,
              collection: NSID,
              rkey: reply.piece.rkey,
              record: { ...held, $type: NSID, announceLagMs: Math.max(0, announcedMs - sealedMs) },
            })
            .catch(() => {}); // the reply is posted; this is a footnote to it
        }
      }

      setAnnounce(null);
      setSealed(null);
      setNote(
        `Take ${reply.piece.take} is finished.${
          parts.length > 1 ? ` The reply went out as ${parts.length} posts.` : ''
        }${after ? ` ${after}` : ''}`,
      );
      await refresh();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  }

  /* ---------------------------------------------------------------- */

  // The log is held earliest-first, the way it's recorded and replayed. It's
  // read newest-first, the way a feed is watched.
  // The same counts the public deck shows, by the same rule: the artist's own
  // records are in the log and in none of the figures.
  const tally = useMemo(() => tallyWitness(feed, { selfDid: did }), [feed, did]);

  const justSealed = sealedNow;
  const aliveMs = live
    ? (justSealed ? Date.parse(sealed.sealedAt) : now) - Date.parse(live.postedAt)
    : 0;
  const firstLike = likes?.likes?.[0] || null;
  // Who ended it, and how long ago. The second number is the reaction time
  // accruing in front of you: it stops when you press the button, and what it
  // reads at that moment is what the record will carry forever.
  const breakerName =
    (streamLike && (profiles[streamLike.did]?.handle || streamLike.h)) ||
    firstLike?.actor?.handle ||
    'somebody';
  // When the like landed, on the same clock the record will subtract from.
  // Null when only the AppView poll has seen it: that answers WHO but not the
  // instant, and a stopwatch counting from a guess is worse than no stopwatch.
  const likeAtMs = streamLike && live ? Date.parse(live.postedAt) + streamLike.offMs : null;
  // A like has landed and nothing has been sealed yet: the panel is an alarm.
  // Named once because three things below key off exactly this state — the
  // panel's own colour, the alarm box, and the state line it speaks for.
  const alarming = seenLike && !justSealed;
  // One seal. It is drawn in two places, the seal row's wing on a wide pane and
  // the dock at the pane's floor on a narrow one, and only one of them is ever
  // on screen (RatioedStudio.css). Louder once somebody has liked it.
  const sealButton = (
    <Button variant="primary" className="rs-seal" onClick={seal} disabled={!!busy}>
      <Lock size={alarming ? 17 : 15} aria-hidden="true" />
      {busy === 'seal' ? 'Sealing…' : 'Seal'}
    </Button>
  );
  // Once it has been sealed, the seal's place holds the one thing left to do:
  // measure it again, when the seal landed and the measurement didn't. Without
  // this the only way back is a reload, which re-offers the seal and writes a
  // second threadgate over the first — moving the one timestamp the lifespan is
  // measured from.
  const sealControl = !justSealed ? (
    sealButton
  ) : error ? (
    <Button
      variant="primary"
      className="rs-seal"
      onClick={() => {
        setError(null);
        remeasure();
      }}
      disabled={!!busy}
    >
      <RefreshCw size={15} aria-hidden="true" />
      {busy === 'measure' ? 'Measuring…' : 'Measure this piece'}
    </Button>
  ) : null;
  // Likes cast and taken back, as marks on the record bar at the moment they
  // landed: the one thing on that bar about this piece rather than the others.
  const takenBackMarks = useMemo(
    () =>
      feed
        .filter((r) => r.k === 'like' && r.goneMs != null && r.did !== did)
        .map((r) => ({
          offMs: r.offMs,
          title: `liked at +${fmtDuration(r.offMs)}, taken back at +${fmtDuration(r.goneMs)}`,
        })),
    [feed, did],
  );

  return (
    // `.rs-root` earns its place twice over. It is where the three --ratioed-*
    // hues are defined (see RatioedStudio.css — they belong to the .ratioed
    // chart block, which is not on this page, so the studio was rendering their
    // fallbacks by accident). And as a plain block it keeps the studio's own
    // vertical rhythm: the sections below space themselves with collapsing
    // margins, which only happens inside a block container — the pane itself is
    // a flex column with a gap.
    <div className="rs-root">
      {/* The running head, borrowed on a phone while a piece is up (see
          `lend`). Drawn from here and portalled into the two elements the
          site's top bar hands back, so the clock re-renders in the chrome
          without the chrome re-rendering. The hour's ratioed hues are set on
          each, since neither is inside the section that defines them. */}
      {lend &&
        live &&
        head.slots.status &&
        createPortal(
          // One status for the whole of the piece: what the site is doing, and
          // for how long. The like is said by the strip, the seal and the
          // statement in the page; the status is not where it is announced.
          <span className="chrome-signal-value rs-head-status">
            <strong>getting ratioed</strong>
            <span className="chrome-signal-meta">{fmtDuration(aliveMs)}</span>
          </span>,
          head.slots.status,
        )}
      {lend &&
        live &&
        head.slots.strip &&
        createPortal(
          <div
            className={`rs-strip${alarming ? ' is-liked' : ''}${justSealed ? ' is-sealed' : ''}`}
            style={scale}
          >
            {/* Somebody liked it: nothing left to measure toward, and the strip
                says so in the like's colour, end to end, as the statement's own
                rule does. */}
            {alarming ? (
              <span className="rs-strip-rule" aria-hidden="true" />
            ) : (
              <RecordTrack
                elapsedMs={aliveMs}
                record={longest}
                pieces={done}
                marks={takenBackMarks}
                className="rs-strip-track"
              />
            )}
          </div>,
          head.slots.strip,
        )}
      {error && (
        <p className="rs-error" role="alert">
          {error}
        </p>
      )}
      {note && <p className="rs-note">{note}</p>}

      {/* Said once the wait is over, not during it: the series below is the
          bundled measurement, which is right for every sealed piece and stale
          only for one published in the last few minutes. Retry re-runs the same
          read rather than reloading the page. */}
      {pdsSlow && pieces !== null && (
        <div className="rs-degraded">
          <p className="rs-note">
            The PDS didn’t answer, so this is the build’s snapshot rather than a fresh read —
            anything published since the last deploy is missing from it, including a piece that
            might be live right now. Don’t post from this state.
          </p>
          <Button variant="text" size="sm" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}

      {pieces === null ? (
        /* The same skeleton the catalogue draws for the same wait — a shape
           where the series is about to be, rather than one line of grey text
           that reads as the finished answer. */
        <AdminRecordListSkeleton rows={4} label="Reading the series" />
      ) : live ? (
        <section
          style={scale}
          ref={liveRef}
          className={`rs-live${alarming ? ' liked' : !justSealed && withdrawn ? ' withdrawn' : ''}${
            justSealed ? ' sealed' : ''
          }`}
          // The site's bars are carrying the record bar and the seal.
          data-chrome={lend ? '' : undefined}
          aria-label={`Take ${pieceSlug(live)}, live`}
        >
          {/* THE SEAL ROW. On a wide pane it is laid on the page grid and held
              at the top of the pane while the thread scrolls under it: the seal
              in the left wing, what is happening in the type area, the take and
              its errands in the right wing. On a narrow one it is the head of a
              single column, and the seal moves to the dock at the pane's floor
              (below), where the thumb is. Either way there is one seal on screen
              and it never moves: it changes instead, bigger and in the seal's
              own colour once somebody has liked it. */}
          <div className="rs-sealrow" ref={sealRowRef}>
            <div className="rs-grid">
              <div className="rs-seal-cell">{sealControl}</div>

              <div className="rs-say">
                <p className="rs-live-label">
                  <span className="rs-live-pulse" aria-hidden="true" />
                  {justSealed ? 'Sealed' : alarming ? 'Liked' : withdrawn ? 'Taken back' : 'Live'}
                </p>
                {/* How long it has stood and how that compares — or, once
                    somebody has liked it, who and the reaction time running.
                    The same block either way and the same height, so nothing
                    beside or under it moves at the moment it changes. The
                    measurement freezes the moment the seal is pressed, because
                    that is when it stops being a display and becomes what the
                    record says. */}
                <RatioedStanding
                  aliveMs={aliveMs}
                  record={longest}
                  pieces={done}
                  marks={takenBackMarks}
                  sealed={justSealed}
                  like={
                    alarming
                      ? { handle: breakerName, offMs: streamLike?.offMs ?? null, atMs: likeAtMs }
                      : null
                  }
                  clockRunning={!busy}
                />
                {/* What it has drawn, in one sentence, with the likes said
                    apart. On a wide pane the tally in the left wing says it. */}
                <RatioedCounts rows={feed} selfDid={did} className="rs-counts" />

                {/* Words only where words are the answer: it has been sealed, or
                    somebody liked it and took it back. */}
                {(justSealed || withdrawn) && !alarming && (
                  <p className="rs-live-state">
                    {justSealed && error ? (
                      <>
                        Sealed at <Time value={sealed.sealedAt} variant="clock" />, and the
                        measurement failed. The seal is on the record; nothing else is. Measure it
                        again — the index is the part that was unreachable, and it is the only part
                        still missing.
                      </>
                    ) : justSealed ? (
                      busy === 'seal' ? <>Sealed. Reading its records&hellip;</> : <>Sealed.</>
                    ) : (
                      <>
                        Somebody liked it and <strong>un-liked it</strong>. Nothing is standing
                        against it now — seal it or let it run.
                      </>
                    )}
                  </p>
                )}

                {/* Only when a reconnect could not resume and had to start live —
                    the server refused both the seq and the time. Rare, and the one
                    case where the log has a hole nothing on the record describes. */}
                {stream?.gapMs > 0 && (
                  <p className="rs-note">
                    The stream lost {fmtDuration(stream.gapMs)} to a reconnect it couldn&rsquo;t
                    resume. Anything in that stretch wasn&rsquo;t witnessed.
                  </p>
                )}

                {justSealed && (
                  <p className="rs-note">
                    Replies are closed. The figures below are what the stream watched; the record
                    counts those and anything the backlink index adds.
                  </p>
                )}
              </div>

              <div className="rs-info">
                {/* The take and when it went up, as the home feed heads a day. */}
                <div className="rs-live-head">
                  <h2 className="rs-live-take">Take {pieceSlug(live)}</h2>
                  <p className="rs-live-posted">
                    posted <Time value={live.postedAt} variant="clock" />
                  </p>
                </div>
                {/* The errands, as one quiet line of words: open the post, open
                    its page, hold the screen awake. */}
                <p className="rs-live-links">
                  <a
                    className="ratioed-live-act"
                    href={`https://bsky.app/profile/${ME_HANDLE}/post/${live.rkey}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    title="Open the post on Bluesky"
                  >
                    Bluesky
                  </a>
                  <span className="ratioed-live-sep" aria-hidden="true">
                    ·
                  </span>
                  <Link className="ratioed-live-act" to={piecePath(live)} title="The piece’s own page">
                    page
                  </Link>
                  {CAN_WAKE && (
                    <>
                      <span className="ratioed-live-sep" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        className={`ratioed-live-act${keepAwake ? ' is-on' : ''}`}
                        onClick={() => setKeepAwake((v) => !v)}
                        aria-pressed={keepAwake}
                        title={
                          keepAwake
                            ? 'The screen is being held awake — tap to let it sleep'
                            : 'Keep the screen awake'
                        }
                      >
                        {keepAwake ? 'kept awake' : 'keep awake'}
                      </button>
                    </>
                  )}
                </p>
                {/* The way back to the rest of the admin while the piece holds
                    the frame. A desk only: a phone has no rail to give back. */}
                {onFocus && (
                  <p className="rs-focus-toggle">
                    <button
                      type="button"
                      className="ratioed-live-act"
                      onClick={() => setFocusOn((v) => !v)}
                      aria-pressed={!focusOn}
                      title={
                        focusOn
                          ? 'Bring back the rail and the rest of the admin'
                          : 'Give the piece the whole frame'
                      }
                    >
                      {focusOn ? 'show the workbench' : 'focus'}
                    </button>
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="rs-grid rs-body">
            {/* The piece on the page grid's clock: a lane for each kind of
                record, every record where it landed, the series along the top.
                Wide panes only; a phone has the record bar in the statement. */}
            <RatioedSeismograph
              className="rs-scope"
              rows={feed}
              elapsedMs={aliveMs}
              pieces={done}
              record={longest}
              take={live.take}
              selfDid={did}
              profiles={profiles}
              breaker={streamLike}
            />

            {/* What it has drawn, by the same rule as every figure here: the
                artist's own records are in the log and in none of the counts. */}
            <aside className="rs-tally" aria-label="What it has drawn">
              <p className="rs-side-head">Drawn</p>
              <RatioedCounters tally={tally} likes={false} />
            </aside>

            <div className="rs-feed">
              {/* THE THREAD, headed as the home feed heads a day, and the socket's
                  reading at the head's far end. It used to close the seal's row,
                  where "catching up · 3m51s behind" was too long to fit beside
                  the seal and three icons on a phone and wrapped onto a line of
                  its own under them. Here it has the width of the panel, and it
                  sits over the list it is describing: while it is replaying, how
                  far behind it is says when the list below will be whole. The
                  session totals, what the watch costs in data, are on its title. */}
              <div className="rs-thread-head">
                <h3 className="rs-thread-label">Thread</h3>
                <span
                  className={`rs-stream is-${stream?.state || 'connecting'}`}
                  title={
                    stream?.state === 'open'
                      ? `${((stream.bytes || 0) / 1024 / 1024).toFixed(1)} MB pulled, ${(
                          stream.msgs || 0
                        ).toLocaleString()} records scanned`
                      : undefined
                  }
                >
                  <Radio size={12} aria-hidden="true" />
                  {stream?.state === 'open'
                    ? catchingUp
                      ? `catching up · ${fmtDuration(stream.behindMs)} behind`
                      : `live · ${(stream.rate || 0).toLocaleString()} rec/s`
                    : stream?.state || 'connecting'}
                </span>
              </div>
              {/* The rows the public page shows, on the same markup it shows them
                  on. What the studio adds is its words under an opened row —
                  reply, like, open elsewhere — and the composer, which arrive as
                  render props. The list runs on in the pane rather than in a
                  window of its own: the seal row, or on a narrow pane the dock,
                  keeps the seal in reach. */}
              <RatioedTicker
                rows={feed}
                profiles={profiles}
                bounded={false}
                empty="Nothing yet."
                actions={(e) => {
                  const mine = e.did === did;
                  // A post that still exists can be opened anywhere. Acting on
                  // one is narrower: not your own, not deleted, not after the
                  // seal.
                  const openable = ANSWERABLE.has(e.k) && e.goneMs == null && Boolean(e.did);
                  if (!openable) return null;
                  const answerable = !mine && !justSealed;
                  const liked = Boolean(acted[e.rkey]?.likeUri);
                  const answering = replyTo?.rkey === e.rkey;
                  const acts = [];
                  if (answerable) {
                    acts.push(
                      <button
                        key="reply"
                        type="button"
                        className={`ratioed-live-act${answering ? ' is-on' : ''}`}
                        onClick={() => setReplyTo((r) => (r?.rkey === e.rkey ? null : { ...e, text: '' }))}
                        disabled={Boolean(acting)}
                        aria-pressed={answering}
                        title={e.k === 'quote' ? 'Reply in their thread' : 'Reply in the piece’s thread'}
                      >
                        reply
                      </button>,
                      // On the row, not the piece: this likes somebody's reply,
                      // which is not a backlink of the piece and is in none of
                      // its counts.
                      <button
                        key="like"
                        type="button"
                        className="ratioed-live-act"
                        onClick={() => likeRow(e)}
                        disabled={Boolean(acting)}
                        title={liked ? 'Undo that like' : 'Like this reply — not the piece'}
                      >
                        {/* A like waits on two network calls, and on a phone
                            whose link the stream is filling that can take
                            seconds. The label says so rather than sitting
                            still. */}
                        {acting === e.rkey
                          ? liked
                            ? 'unliking…'
                            : 'liking…'
                          : liked
                            ? 'unlike'
                            : acted[e.rkey]?.failed
                              ? 'like failed, retry'
                              : 'like'}
                      </button>,
                    );
                  }
                  acts.push(
                    <button
                      key="open"
                      type="button"
                      className="ratioed-live-act"
                      onClick={() => openWaypoints(rowUri(e))}
                      title="Open this post in another client"
                    >
                      open elsewhere
                    </button>,
                  );
                  return acts.flatMap((a, i) =>
                    i === 0
                      ? [a]
                      : [
                          <span key={`sep${i}`} className="ratioed-live-sep" aria-hidden="true">
                            ·
                          </span>,
                          a,
                        ],
                  );
                }}
                // Under its row while that row is open. Opening another row
                // closes this one, and the composer goes with it rather than
                // being left under a row that no longer shows its controls;
                // what was typed is kept and comes back with the row.
                below={(e, isOpen) =>
                  isOpen && replyTo?.rkey === e.rkey ? (
                    <div className="rs-reply-box">
                      <label className="rs-reply-label">
                        <span className="rs-reply-where">
                          {e.k === 'quote' ? 'Under their quote post' : 'In the piece’s thread'}
                        </span>
                        <textarea
                          className="admin-input"
                          rows={3}
                          autoFocus
                          placeholder={`Reply to @${profiles[e.did]?.handle || e.h || 'them'}…`}
                          value={replyTo.text}
                          onChange={(ev) => setReplyTo((r) => ({ ...r, text: ev.target.value }))}
                        />
                      </label>
                      <div className="rs-reply-acts">
                        <Button
                          size="sm"
                          onClick={sendReply}
                          disabled={Boolean(acting) || !replyTo.text.trim()}
                        >
                          <Send size={13} aria-hidden="true" />
                          {acting === e.rkey ? 'Posting…' : 'Post reply'}
                        </Button>
                        <Button variant="text" size="sm" onClick={() => setReplyTo(null)}>
                          cancel
                        </Button>
                      </div>
                      <p className="rs-reply-note">
                        {e.k === 'quote'
                          ? 'Their thread, which this piece never sees.'
                          : 'Your own replies are left out of every count.'}
                      </p>
                    </div>
                  ) : null
                }
              />
            </div>
            {/* Where it stands among every take, climbing while it stands, and
                settled at the like. */}
            {done.length > 0 && (
              <RatioedSeries
                className="rs-series-side"
                pieces={done}
                take={live.take}
                standingMs={streamLike ? streamLike.offMs : aliveMs}
                ended={alarming || justSealed}
              />
            )}
          </div>

          {/* THE DOCK. The narrow pane's seal, held at the pane's floor where a
              thumb rests, with the one number that matters beside it: how long
              it has stood, or, once somebody has liked it, the reaction time
              running. Not drawn on a wide pane, where the seal row has it, nor
              on a phone, where the site's own bars carry both (`lend`). */}
          {!lend && (
            <div className="rs-dock">
              <p className="rs-dock-say">
                <span className="rs-dock-top">
                  {alarming ? `@${breakerName}` : justSealed ? 'sealed' : `take ${pieceSlug(live)}, standing`}
                </span>
                <span className="rs-dock-big">
                  {alarming && likeAtMs != null ? (
                    <RatioedClock fromMs={likeAtMs} running={!busy && !justSealed} />
                  ) : (
                    fmtDuration(aliveMs)
                  )}
                </span>
              </p>
              {sealControl}
            </div>
          )}
        </section>
      ) : announce ? null : (
        <section className="rs-compose">
          <SectionHead title={`Take ${String(take).padStart(2, '0')}`} />
          <p className="rs-note">
            {!prev ? (
              <>Nothing to quote yet. </>
            ) : quote === undefined ? (
              <>Reading take {pieceSlug(prev)} to quote it… </>
            ) : quote ? (
              <>Quoting take {pieceSlug(prev)}. </>
            ) : (
              <>
                <strong>Take {pieceSlug(prev)} couldn&rsquo;t be read, so this will post without
                the quote.</strong>{' '}
              </>
            )}
            The link resolves to this piece&rsquo;s own page, which works from the moment it&rsquo;s
            posted because the record is written with it.
          </p>
          <textarea
            className="admin-input rs-draft"
            rows={13}
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {/* The post landed; its record did not. Nothing else can be done
              from here until that write goes through — the piece is standing on
              Bluesky right now with a link in it to a page that needs this
              record to resolve, and posting again would only duplicate it. */}
          {orphan && (
            <p className="rs-degraded">
              Take {String(orphan.take).padStart(2, '0')} is posted, but its record was not
              written — so nothing is watching it and its own page does not exist yet.{' '}
              <a
                href={`https://bsky.app/profile/${ME_HANDLE}/post/${orphan.rkey}`}
                target="_blank"
                rel="noreferrer noopener"
              >
                the post
              </a>
            </p>
          )}
          <div className="rs-actions">
            {orphan ? (
              <Button variant="primary" onClick={finishOrphan} disabled={!!busy}>
                <Send size={14} aria-hidden="true" />
                {busy === 'publish'
                  ? 'Writing…'
                  : `Finish take ${String(orphan.take).padStart(2, '0')}'s record`}
              </Button>
            ) : (
              /* Disabled while the quote lookup is outstanding. `quote` is
                 tri-state and the hint below distinguishes all three, but
                 `publish` collapses `undefined` into "no quote" — and the
                 lookup runs against a `resolvePds` this file has measured at
                 eight seconds and at twenty-eight. */
              <Button variant="primary" onClick={publish} disabled={!!busy || quote === undefined}>
                <Send size={14} aria-hidden="true" />
                {busy === 'publish'
                  ? 'Posting…'
                  : quote === undefined
                    ? 'Reading the take to quote…'
                    : `Post take ${String(take).padStart(2, '0')}`}
              </Button>
            )}
            <Button
              variant="text"
              size="sm"
              onClick={() => fillDraft(template ?? DEFAULT_TEMPLATE, take)}
              disabled={!!busy}
            >
              Reset to the template
            </Button>
          </div>
        </section>
      )}

      {announce && (
        <section className="rs-announce">
          <SectionHead title={`Take ${pieceSlug(announce.piece)} is sealed`} />
          {/* The kit's figures band. The reaction's provenance rides as its
              note: same number, different source, and the record says which —
              a like nothing can be shown any more, timed by the log that
              watched it land. */}
          <Figures
            label="The sealed piece in figures"
            columns={3}
            items={[
              { key: 'alive', label: 'Alive', value: fmtDuration(announce.piece.lifespanMs) },
              { key: 'breaker', label: 'Broken by', value: `@${announce.piece.breaker?.handle}` },
              typeof announce.piece.breaker?.reactionMs === 'number'
                ? {
                    key: 'reaction',
                    label: 'Reaction',
                    value: fmtSeconds(announce.piece.breaker.reactionMs),
                    note: announce.piece.breaker.likeSurvives
                      ? undefined
                      : 'off the log; the like is gone',
                  }
                : { key: 'reaction', label: 'Reaction', value: 'not indexed yet' },
            ]}
          />
          <p className="rs-note">
            The first line is the one every take has carried, and it&rsquo;s what the site reads
            the breaker back out of — keep its shape. The rest is computed and yours to cut.
          </p>
          <textarea
            className="admin-input rs-draft"
            rows={10}
            value={announce.text}
            onChange={(e) => setAnnounce((a) => ({ ...a, text: e.target.value }))}
          />
          {/* This one is the real thing rather than a worst case, and it is the
              last moment before a post is made: a reply over the limit is
              rejected by the PDS, and finding that out here costs an edit
              rather than a failed seal. */}
          <p className="rs-count">
            {announcementParts(announce.text).map((part, i, all) => {
              const n = graphemes(shortenPost(part).text);
              return (
                <span key={i} className={n > POST_MAX ? 'is-over' : undefined}>
                  {all.length > 1 ? `reply ${i + 1}: ` : ''}
                  {n}/{POST_MAX}
                </span>
              );
            })}
          </p>
          <div className="rs-actions">
            <Button variant="primary" onClick={() => postAnnouncement(announce)} disabled={!!busy}>
              <Send size={14} aria-hidden="true" />
              {busy === 'announce' ? 'Replying…' : 'Post the reply'}
            </Button>
            <Button onClick={remeasure} disabled={!!busy}>
              <RefreshCw size={14} aria-hidden="true" />
              {busy === 'measure' ? 'Measuring…' : 'Measure again'}
            </Button>
            <Button
              variant="text"
              size="sm"
              onClick={() => {
                // Both, or the panel goes but the seal state stays and the next
                // piece of the session runs unwatched.
                setAnnounce(null);
                setSealed(null);
              }}
            >
              Dismiss
            </Button>
          </div>
        </section>
      )}

      {!live && (
        <section className="rs-template">
          {/* No glyph. Its siblings — "Take 12", "The page's words" and "The
              series" — are the same SectionHead with none, and one iconised
              heading among them reads as an accident rather than a system. */}
          <SectionHead title="The template" />
          {tplDraft === null ? (
            <>
              <p className="rs-note">
                Stored on your PDS at <code className="ident">{TEMPLATE_NSID}/self</code>, so the
                wording can change without a deploy. <code className="ident">{'{take}'}</code> becomes
                the number and <code className="ident">{'{link}'}</code> the piece&rsquo;s own page.
              </p>
              <pre className="rs-template-preview">{template ?? '…'}</pre>
              <div className="rs-actions">
                <Button
                  onClick={() => setTplDraft(template ?? DEFAULT_TEMPLATE)}
                  disabled={template === undefined}
                >
                  Edit the template
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="rs-note">
                Checked against the scan that measures pieces before it saves. A template the scan
                can&rsquo;t recognise makes pieces the site never finds — which is exactly how take
                13 went missing.
              </p>
              <textarea
                className="admin-input rs-draft"
                rows={13}
                spellCheck={false}
                value={tplDraft}
                onChange={(e) => setTplDraft(e.target.value)}
              />
              {templateProblems(tplDraft, take).map((p) => (
                <p className="rs-problem" key={p}>
                  {p}
                </p>
              ))}

              {/* The other half of the record, and the reason it is here rather
                  than in the code: on a piece whose like was deleted, this
                  sentence is the only evidence the like ever existed. */}
              <label className="eyebrow rs-label" htmlFor="rs-announce-tpl">
                The concluding reply
              </label>
              <p className="rs-note">
                The whole of it, figures included. A line of{' '}
                <code className="ident">{ANNOUNCEMENT_BREAK}</code> on its own starts a second reply in the same
                thread, which is how it carries more than a post holds.
              </p>
              <ul className="rs-tokens">
                {ANNOUNCEMENT_TOKENS.map(([token, what]) => (
                  <li key={token}>
                    <code className="ident">{token}</code> {what}
                  </li>
                ))}
              </ul>
              <textarea
                id="rs-announce-tpl"
                className="admin-input rs-draft"
                rows={10}
                spellCheck={false}
                value={annDraft ?? announceTpl ?? DEFAULT_ANNOUNCEMENT}
                onChange={(e) => setAnnDraft(e.target.value)}
              />
              {/* What it comes to for the longest handle the project has drawn,
                  which is the case it fails on and the case nobody writing it
                  has in mind. */}
              <p className="rs-note">
                {announcementLengths(annDraft ?? announceTpl ?? DEFAULT_ANNOUNCEMENT)
                  .map((n, i, all) => `${all.length > 1 ? `reply ${i + 1}: ` : ''}${n}/${POST_MAX}`)
                  .join(' · ')}{' '}
                at its longest
              </p>
              {announcementProblems(annDraft ?? announceTpl ?? DEFAULT_ANNOUNCEMENT).map((p) => (
                <p className="rs-problem" key={p}>
                  {p}
                </p>
              ))}
              <div className="rs-actions">
                <Button
                  onClick={saveTemplate}
                  disabled={
                    !!busy ||
                    templateProblems(tplDraft, take).length > 0 ||
                    announcementProblems(annDraft ?? announceTpl ?? DEFAULT_ANNOUNCEMENT).length > 0
                  }
                >
                  {busy === 'template' ? 'Saving…' : 'Save the template'}
                </Button>
                <Button
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setTplDraft(null);
                    setAnnDraft(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setTplDraft(DEFAULT_TEMPLATE);
                    setAnnDraft(DEFAULT_ANNOUNCEMENT);
                  }}
                >
                  Restore the built-in
                </Button>
              </div>
            </>
          )}
        </section>
      )}

      {/* The words on the piece pages, which are the artist's rather than the
          build's — the same argument the template makes, and the same shape:
          a record, edited here, read by the page with the built-in sentence
          behind every field.
          Not gated on there being no live piece, unlike the template beside it:
          composing a post while one is up is meaningless, but rewording the
          page a piece is being READ on while it runs is the likeliest moment
          anybody would want to. */}
      <section className="rs-copy">
        <SectionHead title="The page’s words" />
        {copyDraft === null ? (
          <>
            <p className="rs-note">
              The captions on a piece&rsquo;s own page, stored at{' '}
              <code className="ident">{COPY_NSID}/self</code> so they can be rewritten without a
              deploy. The figures are not here: they are
              measured, and a caption is not.
            </p>
            <div className="rs-actions">
              <Button
                onClick={() => setCopyDraft({ ...(copy || DEFAULT_COPY) })}
                disabled={copy === null}
              >
                {copy === null ? 'Reading…' : 'Edit the words'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="rs-note">
              Every field falls back to the site&rsquo;s own sentence, so clearing one restores it
              rather than emptying it.
            </p>
            {COPY_FIELDS.map((f) => (
              <label className="rs-copy-field" key={f.key}>
                <span className="rs-copy-label eyebrow">{f.label}</span>
                <span className="rs-note">{f.hint}</span>
                <textarea
                  className="admin-input"
                  rows={2}
                  value={copyDraft[f.key] ?? ''}
                  placeholder={DEFAULT_COPY[f.key]}
                  onChange={(e) =>
                    setCopyDraft((d) => ({ ...d, [f.key]: e.target.value }))
                  }
                />
              </label>
            ))}
            <div className="rs-actions">
              <Button onClick={saveCopy} disabled={!!busy}>
                {busy === 'copy' ? 'Saving…' : 'Save the words'}
              </Button>
              <Button variant="text" size="sm" onClick={() => setCopyDraft(null)}>
                Cancel
              </Button>
              <Button variant="text" size="sm" onClick={() => setCopyDraft({ ...DEFAULT_COPY })}>
                Restore the built-ins
              </Button>
            </div>
          </>
        )}
      </section>

      <section className="rs-series">
        <SectionHead
          title="The series"
          meta={done.length > 6 ? `latest 6 of ${done.length}` : null}
        />
        <ul className="rs-series-list">
          {[...done]
            .sort((a, b) => b.take - a.take)
            .slice(0, 6)
            .map((p) => {
              const b = p.breaker || {};
              const timed = typeof b.reactionMs === 'number';
              // What this piece is missing, asked of the record rather than
              // worked out here. `needsAName` is the one gap a repair cannot
              // close on its own: nothing watched the like and no reply named
              // whoever cast it, so only a person can say.
              const gaps = pieceGaps(p);
              const unnamed = !b.handle || b.handle === 'unknown';
              const isNaming = naming?.rkey === p.rkey;
              // Measured, but its own witnessed log has records the measurement
              // lacks: an index that had stopped, as on take 46.
              const short = p.measuredAt
                ? unindexedWitness(p.witnessed, p.events, { lifespanMs: p.lifespanMs, selfDid: did })
                : [];
              return (
                <li key={p.rkey}>
                  <Link to={piecePath(p)}>take {pieceSlug(p)}</Link>
                  <span className="rs-series-meta">
                    {fmtDuration(p.lifespanMs)} · @{b.handle || 'unknown'}
                    {b.did ? '' : ' (no did)'}
                    {timed
                      ? ` · ${fmtSeconds(b.reactionMs)}${b.reactionRecovered ? ' (recovered)' : ''}`
                      : ' · like deleted'}
                  </span>
                  <span className="rs-series-acts">
                    {/* A seal that landed with no measurement behind it: the
                        index was unreachable in the seconds after the gate.
                        Repair cannot fix this one — it never re-derives the
                        alive window — so the measurement has to be offered
                        again, and it is the only button here that writes a
                        pre-seal figure. Also offered when the index answered
                        but had stopped, and the measurement it gave is short of
                        what the stream watched. */}
                    {(!p.measuredAt || short.length > 0) && (
                      <Button
                        variant="text"
                        size="sm"
                        className="rs-series-wanted"
                        onClick={() => remeasure(p)}
                        disabled={!!busy}
                        title={
                          p.measuredAt
                            ? `The measurement is missing ${short.length} record${short.length === 1 ? '' : 's'} the stream saw while it was up. Read its records again.`
                            : 'This piece was sealed but never measured. Read its records now.'
                        }
                      >
                        <RefreshCw size={12} aria-hidden="true" />
                        {busy === 'measure' ? 'Measuring…' : 'Measure'}
                      </Button>
                    )}
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => repair(p)}
                      disabled={!!busy}
                      title="Fill in whatever this record is missing: the breaker's name and DID, a reaction time the log or the replay still holds, handles and audiences on the log, the stretch the witnessed log missed while Jetstream still holds it, and everything that has landed since the seal. The measured alive window is never re-read."
                    >
                      <Wrench size={12} aria-hidden="true" />
                      {busy === `repair:${p.rkey}` ? 'Repairing…' : 'Repair'}
                    </Button>
                    {/* Offered on any piece, not only the unnamed ones: a
                        breaker recorded by handle alone predates the DID being
                        stored, and the roster is keyed by DID. */}
                    <Button
                      variant="text"
                      size="sm"
                      className={gaps.needsAName ? 'rs-series-wanted' : ''}
                      onClick={() =>
                        setNaming(isNaming ? null : { rkey: p.rkey, text: unnamed ? '' : b.handle })
                      }
                      disabled={!!busy}
                      title="Say who ended this piece. The handle is resolved to a DID and both go on the record; nothing else is touched. The one repair nothing can do for you."
                    >
                      <UserPen size={12} aria-hidden="true" />
                      {unnamed ? 'Name the breaker' : 'Rename'}
                    </Button>
                  </span>
                  {isNaming && (
                    <span className="rs-series-name">
                      <input
                        className="admin-input"
                        value={naming.text}
                        autoFocus
                        placeholder="handle.example.com"
                        onChange={(e) => setNaming((n) => ({ ...n, text: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') nameBreaker(p, naming.text);
                          if (e.key === 'Escape') setNaming(null);
                        }}
                      />
                      <Button
                        size="sm"
                        onClick={() => nameBreaker(p, naming.text)}
                        disabled={!!busy || !naming.text.trim()}
                      >
                        {busy === `name:${p.rkey}` ? 'Resolving…' : 'Save'}
                      </Button>
                      <Button variant="text" size="sm" onClick={() => setNaming(null)}>
                        Cancel
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
        </ul>
        {/* Both links lowercase. They are one caption, and "The essay · the
            full catalogue" set one of them as a title and the other as a
            phrase. */}
        <p className="rs-note">
          A breaking like that was deleted can still have its reaction time recovered. A piece the
          studio watched carries the answer on its own record — the log saw the like land and saw
          it go — and that never expires. A piece nothing was watching has 36 hours, for as long as
          Jetstream&rsquo;s lookback holds the like and the reply naming the breaker lets the replay
          be filtered down to one account. After that the number is gone, as it is for six of the
          first thirteen.
        </p>
        <p className="rs-note">
          <Link to={`/creating/${RATIOED_PATH}`}>the essay</Link> ·{' '}
          {/* An ordinary <Link>: it is a whole-query replacement rather than a
              merge, so it cannot leave a stale `c` or `r` behind, and this
              studio never holds an unsaved edit for the shell's `go` guard to
              protect. */}
          <Link to="/admin?view=ratioed">the full catalogue</Link>
        </p>
      </section>
    </div>
  );
}
