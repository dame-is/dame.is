// The slow loops: watched posts, and dame's own posts taking off.
//
// Both run in the consumer's one job queue like everything else, and only once
// the DMs have been quiet for a minute (see index.js), so an evening of "block"
// never waits behind a harvest. Everything they say goes to the convo it is
// about, and anything they offer is stored as a question a thumbs-up answers.
//
// Both take `activity`, the Spacedust stream's tracker (ownerActivity.js), or
// null when the stream is off; without it they read as they always did.

import { generateText } from 'ai';

import { chunkForDm } from '../../../src/lib/moderation/agent.js';
import { ownLinkFacets } from '../../../src/lib/moderation/links.js';
import { upsert } from '../../../api/_lib/modDb.js';
import {
  liveWatches,
  checkWatch,
  digestFor,
  digestSent,
  expiredWatches,
  endWatch,
  ownPostAlerts,
  alertSent,
  alertText,
  WATCH_EVERY_MS,
} from '../../../api/_lib/watch.js';
import {
  savePending,
  confirmLine,
  questionOpen,
} from '../../../api/_lib/chatUx.js';

/**
 * Send one digest or alert, with its question stored when it asks one.
 * `links` are the URLs this code built and may render tappable.
 *
 * A QUESTION FROM THE CONVERSATION WINS. There is one stored question per
 * convo, and this runs on a timer while dame may be mid-answer to something the
 * agent asked. When one is open, the message still goes, without its 👍 line
 * and without replacing what a "yes" or a 👍 would run.
 *
 * The convo's numbered menu is cleared first, as the DM loop does before each
 * of its own replies that offers none, so a "1" typed after a digest cannot
 * run an option offered before it.
 */
export async function say(
  chat,
  convoId,
  { text, pending, describe, links = [] },
) {
  if (!convoId || !text) return [];
  const asks = pending?.length > 0 && !(await questionOpen(convoId));
  const body = asks ? `${text}\n\n${confirmLine([describe])}` : text;
  await upsert('dm_choice', [
    { convo_id: convoId, options: [], created_at: new Date().toISOString() },
  ]).catch(() => {});
  const ids = [];
  for (const chunk of chunkForDm(body)) {
    const facets = ownLinkFacets(chunk, { allow: links });
    const sent = await chat.chat.bsky.convo.sendMessage({
      convoId,
      message: facets.length ? { text: chunk, facets } : { text: chunk },
    });
    if (sent?.data?.id) ids.push(sent.data.id);
  }
  if (asks) {
    await savePending(convoId, {
      commands: pending,
      describe,
      messageIds: ids,
      background: true,
    });
  }
  return ids;
}

/**
 * How long after a watch ends its closing digest is retried before the watch
 * is closed without it.
 */
const CLOSE_RETRY_MS = 24 * 3_600_000;

/**
 * Read every watch that is due, send the digests that are, end the expired.
 * `everyMs` is how often a watch is read again (MOD_WATCH_EVERY_MS).
 *
 * A digest waits while a question from the conversation is open in its convo:
 * the watch keeps reading, its counts keep adding up, and the update goes once
 * dame has answered or the question has lapsed. A closing digest cannot wait,
 * so say() sends that one without a question of its own.
 *
 * A digest is recorded only once it has gone, and an expired watch is closed
 * only once its closing digest has gone, so a failed send is tried again on
 * the next tick. One watch failing does not stop the others.
 */
export async function tickWatches({
  chat,
  agent,
  reference,
  model,
  everyMs = WATCH_EVERY_MS,
  log = () => {},
  now = Date.now(),
  activity = null,
}) {
  const asking = new Map();
  const busy = async (convoId) => {
    if (!asking.has(convoId)) {
      asking.set(convoId, await questionOpen(convoId, { now }));
    }
    return asking.get(convoId);
  };
  for (const w of await expiredWatches({ now })) {
    try {
      const d = await digestFor(w, { now, ending: true });
      if (d) await say(chat, w.convo_id, d);
      await endWatch(w, { now });
    } catch (err) {
      log('Closing digest failed', {
        uri: w.uri,
        err: String(err?.message || err),
      });
      if (now - Date.parse(w.until) >= CLOSE_RETRY_MS) {
        await endWatch(w, { now }).catch(() => {});
      }
    }
  }
  for (const w of await liveWatches({ now })) {
    // Half a minute of slack, so timer jitter does not skip a round.
    const due =
      !w.last_checked_at ||
      now - Date.parse(w.last_checked_at) >= everyMs - 30_000;
    if (!due) continue;
    try {
      const { io } = await reference();
      await checkWatch(
        w,
        {
          score: io.score,
          writeAgent: agent,
          generate: generateText,
          model,
          log,
          activity,
        },
        { now },
      );
    } catch (err) {
      log('Watch check failed', {
        uri: w.uri,
        err: String(err?.message || err),
      });
      continue;
    }
    try {
      if (await busy(w.convo_id)) continue;
      const d = await digestFor(w, { now });
      if (d) {
        await say(chat, w.convo_id, d);
        await digestSent(w, { now });
        log('Sent a watch digest', { uri: w.uri });
      }
    } catch (err) {
      log('Watch digest failed', {
        uri: w.uri,
        err: String(err?.message || err),
      });
    }
  }
}

/**
 * Offer a watch on any of dame's posts that has suddenly taken off.
 *
 * An alert is offered once, so it waits for the next tick while there is no
 * convo to send it to, or while a question from the conversation is open (it
 * would go out without the 👍 that is the point of it). Each alert asks one,
 * so one goes per tick and the rest wait rather than each replacing the last
 * one's question seconds later. It counts as offered only once it has gone,
 * so a failed send is offered again.
 */
export async function tickAlerts({
  chat,
  convoFor,
  log = () => {},
  now = Date.now(),
  activity = null,
}) {
  const convoId = await convoFor();
  if (!convoId || (await questionOpen(convoId, { now }))) return 0;
  const alerts = await ownPostAlerts({ now, activity });
  for (const a of alerts) {
    try {
      await say(chat, convoId, alertText(a));
      await alertSent(a, { now });
      log('Offered a watch on a post taking off', {
        uri: a.uri,
        growth: a.growth,
        from: activity?.coversMs() >= 3_600_000 ? 'stream' : 'poll',
      });
      return 1;
    } catch (err) {
      log('Alert failed', { uri: a.uri, err: String(err?.message || err) });
    }
  }
  return 0;
}
