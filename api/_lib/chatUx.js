// How a DM turn feels, as opposed to what it does to the list.
//
// Built from how the bot was actually used (120 requests, 2026-09-16 to 10-01):
// about fifty were "block" plus a shared post, often twenty in an evening, each
// taking 8-15 seconds and leaving a receipt behind; a bare post was answered
// from a numbered menu; and agent mode turned "yes" into a second full model
// turn. So:
//
//   REACTIONS, NOT ACKS. 👀 on dame's message when it is picked up, ✅ when
//   something changed, ❌ when it failed. No "Thinking." message, and a plain
//   block needs no reply at all.
//
//   THE BURST SUMMARY. Quiet blocks are collected, and once a minute passes
//   without another, one message lists them: who, how many were already on the
//   list, how many already block dame, and how to take one back.
//
//   CONFIRMATIONS A 👍 CAN ANSWER. When the bot asks before changing something,
//   the exact change is stored with the message that asked. "yes" or a 👍 on
//   that message runs it as described, through the classic commands, with no
//   model in between; "no" or 👎 drops it. Anything else lets it lapse.
//
//   THE POST CARD. A post with no words gets one compact summary and answers to
//   words -- author, likers, unknowns, everyone, hostile -- instead of numbers.

import { unreadText } from '../../src/lib/moderation/report.js';
import { select, upsert } from './modDb.js';

export const REACTION = { working: '👀', done: '✅', failed: '❌' };
/** Reactions on the bot's question that mean yes, and no. */
export const YES_REACTIONS = new Set(['👍', '✅', '👌']);
export const NO_REACTIONS = new Set(['👎', '❌']);

/** How long a stored question stays answerable. */
export const PENDING_TTL_MS = 30 * 60_000;
/** How long a burst has to go quiet before it is summarised. */
export const QUIET_MS = 60_000;

/**
 * React to a message. Never throws: a reaction that did not land is not a
 * reason to lose the answer behind it. Returns whether it landed, so a caller
 * can fall back to a text ack.
 */
export async function react(chat, convoId, messageId, value) {
  const convo = chat?.chat?.bsky?.convo;
  if (!convo?.addReaction || !messageId) return false;
  try {
    await convo.addReaction({ convoId, messageId, value });
    return true;
  } catch {
    return false;
  }
}

export async function unreact(chat, convoId, messageId, value) {
  const convo = chat?.chat?.bsky?.convo;
  if (!convo?.removeReaction || !messageId) return false;
  try {
    await convo.removeReaction({ convoId, messageId, value });
    return true;
  } catch {
    return false;
  }
}

/** Swap 👀 for how it went: ✅, ❌, or nothing for an answer without a change. */
export async function settle(chat, convoId, messageId, outcome) {
  await unreact(chat, convoId, messageId, REACTION.working);
  if (outcome === 'done') await react(chat, convoId, messageId, REACTION.done);
  if (outcome === 'failed') {
    await react(chat, convoId, messageId, REACTION.failed);
  }
}

// --- confirmations -----------------------------------------------------------

/**
 * Store a question the bot just asked.
 *
 * `commands` are classic command strings ("list add @x", "approve 1c2d3e4f
 * UNKNOWN"), so a "yes" runs exactly what parseCommand reads, through the same
 * path a typed command takes, vetoes and all. `describe` is the code-written
 * sentence dame was shown.
 *
 * `background` marks a question nobody was talking to the bot about: a watch
 * digest or an alert, sent on a timer. There is one question per convo, so
 * those must never replace one asked in conversation -- see questionOpen.
 */
export async function savePending(
  convoId,
  { commands, describe, messageIds, background = false },
) {
  await upsert('dm_choice', [
    {
      convo_id: convoId,
      pending: {
        commands,
        describe,
        message_ids: messageIds || [],
        created_at: new Date().toISOString(),
        ...(background ? { background: true } : {}),
      },
    },
  ]);
}

/**
 * The live question for this convo, or null. A question whose age cannot be
 * read counts as expired: a "yes" should never run something stale.
 */
export async function readPending(convoId, { now = Date.now() } = {}) {
  const rows = await select('dm_choice', {
    select: 'pending',
    eq: { convo_id: convoId },
  }).catch(() => []);
  const p = rows?.[0]?.pending;
  if (!p?.commands?.length) return null;
  // A question dated more than a few minutes ahead was stored while the
  // clock ran fast, and counts as expired rather than live until it catches
  // up. NaN, an unreadable time, is expired too.
  const age = now - Date.parse(p.created_at);
  if (!(age >= -5 * 60_000 && age <= PENDING_TTL_MS)) return null;
  return p;
}

/**
 * Is a question from the conversation still waiting for dame's answer?
 *
 * The timed loops ask this before saying anything that asks something. A digest
 * that stored its own question over one the agent had just asked meant a "yes"
 * typed a minute later ran the digest's bulk approve instead, and a 👍 on the
 * original question matched nothing and did nothing.
 */
export async function questionOpen(convoId, { now = Date.now() } = {}) {
  const p = await readPending(convoId, { now });
  return Boolean(p && !p.background);
}

export async function clearPending(convoId) {
  await upsert('dm_choice', [{ convo_id: convoId, pending: null }]).catch(
    () => {},
  );
}

/** The line that tells dame what a 👍 will do, written by code. */
export function confirmLine(items) {
  if (!items?.length) return '';
  if (items.length === 1) return `👍 or "yes" to: ${items[0]}`;
  return `👍 or "yes" to do all of this:\n${items.map((d, i) => `${i + 1}. ${d}`).join('\n')}`;
}

// --- the burst summary -------------------------------------------------------

const quiet = new Map();

/**
 * Remember a block that got only a ✅. `item` is { action, handle, already,
 * blocksYou }.
 */
export function noteQuiet(convoId, item, now = Date.now()) {
  const entry = quiet.get(convoId) || { items: [], firstAt: now, lastAt: now };
  entry.items.push(item);
  entry.lastAt = now;
  quiet.set(convoId, entry);
}

/**
 * Bursts that have gone quiet, taken out of the buffer. A burst of one is
 * dropped without a summary: its ✅ already said everything.
 */
export function takeDueSummaries({
  now = Date.now(),
  quietMs = QUIET_MS,
  force = false,
} = {}) {
  const out = [];
  for (const [convoId, entry] of quiet) {
    if (!force && now - entry.lastAt < quietMs) continue;
    quiet.delete(convoId);
    if (entry.items.length >= 2) out.push({ convoId, ...entry });
  }
  return out;
}

/** For tests. */
export function resetQuiet() {
  quiet.clear();
}

const names = (items, max = 6) => {
  const handles = items.map((i) => `@${i.handle}`);
  return handles.length > max
    ? `${handles.slice(0, max).join(', ')} and ${handles.length - max} more`
    : handles.join(', ');
};

/** One message for a burst of quiet blocks. */
export function summaryText({ items, firstAt, lastAt }) {
  const added = items.filter((i) => i.action === 'list_add' && !i.already);
  const again = items.filter((i) => i.action === 'list_add' && i.already);
  const removed = items.filter((i) => i.action === 'list_remove' && !i.already);
  const minutes = Math.max(1, Math.round((lastAt - firstAt) / 60_000));
  const lines = [];
  if (added.length) {
    lines.push(
      `Blocked ${added.length} in the last ${minutes} min: ${names(added)}.`,
    );
  }
  if (again.length) {
    lines.push(
      `${again.length === 1 ? '1 was' : `${again.length} were`} already on the list: ${names(again, 4)}.`,
    );
  }
  if (removed.length)
    lines.push(`Unblocked ${removed.length}: ${names(removed, 4)}.`);
  const blockers = added.filter((i) => i.blocksYou).length;
  if (blockers) {
    lines.push(
      `${blockers === 1 ? '1 of them already blocks' : `${blockers} of them already block`} you, so they can't reply to or quote you; the list still covers your subscribers.`,
    );
  }
  if (added.length) lines.push('"unblock @handle" takes one back.');
  return lines.join('\n');
}

// --- the post card -----------------------------------------------------------

const nf = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;

/**
 * What a bare post gets instead of the agent or a numbered menu.
 *
 * Counts only; no handles but the author's, so nothing a stranger wrote can
 * shape it. Built from proposePlan's return.
 */
export function renderCard(plan, { choices = cardChoices(plan) } = {}) {
  const a = plan.author;
  const lines = [];
  if (a) {
    const facts = [a.band];
    if (a.followers != null) facts.push(`${nf(a.followers)} followers`);
    if (a.blocksYou) facts.push('blocks you');
    if (a.alreadyListed) facts.push('already on the list');
    if (a.protectedReason) facts.push(`PROTECTED: ${a.protectedReason}`);
    lines.push(`@${a.handle || a.did} (${facts.join(', ')}) wrote this.`);
  }
  const e = plan.engagements || {};
  // A direct reply to a thread's first post links to it as both parent and
  // root, so it is counted under `reply` and `threadReply`. On a first post
  // every reply has it as root; on a post deeper in a thread none do. The
  // larger count is the number of replies either way, where the sum counted
  // each reply twice.
  const replies = Math.max(e.reply || 0, e.threadReply || 0);
  const parts = [
    e.like && plural(e.like, 'like', 'likes'),
    e.repost && plural(e.repost, 'repost', 'reposts'),
    e.quote && plural(e.quote, 'quote', 'quotes'),
    replies && plural(replies, 'reply', 'replies'),
  ].filter(Boolean);
  // A card that leaves out "likers" because the likes could not be read says
  // why, and any cut harvest says the counts are partial.
  const missing = unreadText(plan.unread);
  if (plan.total) {
    lines.push(
      `${plural(plan.total, 'account', 'accounts')} engaged${parts.length ? `: ${parts.join(', ')}` : ''}.`,
    );
    if (missing) {
      lines.push(
        `I couldn't read ${missing}, so these counts cover part of the post. Send it again to retry.`,
      );
    } else if (plan.truncated) {
      lines.push(
        'Not every engagement was read, so these counts cover part of the post.',
      );
    }
    const b = plan.byBand || {};
    const bands = ['UNKNOWN', 'PERIPHERAL', 'NOTABLE', 'CONNECTED', 'PROTECTED']
      .filter((k) => b[k])
      .map((k) => `${nf(b[k])} ${k.toLowerCase()}`);
    if (bands.length) lines.push(`By band: ${bands.join(', ')}.`);
    const known = [
      plan.alreadyListed && `${nf(plan.alreadyListed)} already on the list`,
      plan.blocksYou && `${nf(plan.blocksYou)} already block you`,
    ].filter(Boolean);
    if (known.length) lines.push(`${known.join(', ')}.`);
  } else if (missing) {
    lines.push(`I couldn't read ${missing}. Send it again to retry.`);
  } else if (plan.truncated) {
    // Nothing failed outright. The cut is a cap, which a retry meets again,
    // or a source that failed part way, which the harvest does not tell
    // apart, so there is no retry advice.
    lines.push('Nobody found so far, and not every engagement was read.');
  } else {
    lines.push('Nobody has engaged with it yet.');
  }
  // Only words that do something are shown. The rest are still understood
  // (see cardChoices).
  const keys = choices.filter((o) => o.command && !o.hidden).map((o) => o.key);
  if (keys.length) lines.push('', `Reply with: ${keys.join(' · ')}`);
  return lines.join('\n');
}

/**
 * The words the card answers to, each with the classic command it runs.
 *
 * Only words that would do something are shown: no "likers" on a post nobody
 * liked. The others are still understood, after the shown ones so a number
 * still means the same option: one that cannot run carries `unavailable`,
 * the reason it is not done, and "everyone" on a post where everyone left is
 * UNKNOWN is `hidden` and runs what "unknowns" runs. So "likers and author",
 * with the author already listed, adds the likers and says why the author was
 * left, instead of being read as something the card does not know.
 */
export function cardChoices(plan) {
  const out = [];
  const extra = [];
  const a = plan.author;
  // Counts of who an approval could still ADD, when the scan knows them: an
  // engager already on the list is not a reason to offer "everyone".
  const b = plan.fresh?.byBand || plan.byBand || {};
  const e = plan.fresh
    ? { ...plan.engagements, like: plan.fresh.likers }
    : plan.engagements || {};
  // Written by DID: the card is answered up to 30 minutes later, and a handle
  // resolved then can belong to someone else. The handle names them only
  // while it verifies.
  if (a && !a.protectedReason && !a.alreadyListed) {
    const name =
      a.handle && a.handle !== 'handle.invalid' ? `@${a.handle}` : a.did;
    out.push({
      key: 'author',
      label: `Add the author ${name}`,
      command: `list add ${a.did}`,
    });
  } else if (a) {
    extra.push({
      key: 'author',
      unavailable: a.protectedReason
        ? `PROTECTED (${a.protectedReason}), so not added`
        : 'already on the list',
    });
  }
  if (e.like) {
    out.push({
      key: 'likers',
      label: 'Add everyone who liked it',
      command: `approve ${plan.code} likers`,
    });
  } else {
    extra.push({
      key: 'likers',
      unavailable: plan.engagements?.like
        ? 'every liker is already on the list'
        : 'nobody has liked it',
    });
  }
  if (b.UNKNOWN) {
    out.push({
      key: 'unknowns',
      label: `Add the ${b.UNKNOWN} UNKNOWN accounts`,
      command: `approve ${plan.code} UNKNOWN`,
    });
  }
  const bands = ['UNKNOWN', 'PERIPHERAL', 'NOTABLE', 'CONNECTED'].filter(
    (k) => b[k],
  );
  if (bands.length > 1 || (bands.length === 1 && bands[0] !== 'UNKNOWN')) {
    out.push({
      key: 'everyone',
      label: 'Add everyone, every band but PROTECTED',
      command: `approve ${plan.code} ${bands.join(',')}`,
    });
  } else if (b.UNKNOWN) {
    extra.push({
      key: 'everyone',
      label: `Add the ${b.UNKNOWN} UNKNOWN accounts`,
      command: `approve ${plan.code} UNKNOWN`,
      hidden: true,
    });
  } else {
    extra.push({ key: 'everyone', unavailable: 'nobody left to add' });
  }
  if (plan.withText) {
    out.push({
      key: 'hostile',
      label: 'Read the replies and quotes, add the hostile ones',
      command: `hostile ${plan.code}`,
    });
  } else {
    extra.push({
      key: 'hostile',
      unavailable: 'no replies or quotes with words to read',
    });
  }
  return [...out, ...extra];
}
