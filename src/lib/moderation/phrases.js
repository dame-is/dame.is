// What the bot says when it is not the model talking.
//
// Acknowledgements, nudges and receipts are written here rather than generated,
// because the whole point of an ack is that it arrives before the model does.
// An LLM call to say "on it" would cost the five seconds the ack exists to fill.
//
// THE SAME SPLIT AS VOICE AND SURFACE. An OPENER is character and is editable
// from the portal: "Acknowledged.", "On it boss.", whatever dame wants the thing
// to sound like. A CLAUSE is a statement of fact about what is happening next,
// and stays here. An editable clause could say "Writing to the list" while the
// thing is actually harvesting, which is a receipt that lies.
//
// No em dashes. They are everywhere in this codebase's comments and nowhere in
// what it says out loud, which is a deliberate difference: the comments are
// prose for a reader and these are a machine talking.

/** Openers. Overridden by `openers` in the config record. */
export const DEFAULT_OPENERS = [
  'Acknowledged.',
  'On it.',
  'On it, boss.',
  'Got it.',
  'Right.',
  'Heard you.',
  'Yep.',
];

/** What is about to happen. Not editable: a false receipt is worse than a dull one. */
export const ACK_CLAUSE = {
  plan: [
    'Harvesting and scoring that post.',
    'Pulling everyone who touched it and scoring them.',
    'Running the harvest now.',
  ],
  approve: [
    'Writing to the list.',
    'Adding them now.',
    'Putting those on the list.',
  ],
  review: [
    'Pulling the accounts that need a look.',
    'Fetching the ones worth reading.',
  ],
  // Not "nothing will be written": a plan that is part way through has
  // already written some, and cancel only stops the rest.
  cancel: ['Standing down.'],
  undo: ['Taking those back off the list.', 'Undoing that.'],
  history: ['Pulling the record.'],
  list_add: ['Checking the list.', 'Looking them up.'],
  list_remove: ['Checking the list.', 'Looking them up.'],
  think: ['Thinking.', 'Having a look.', 'Reading up.'],
  triage: [
    'Reading what they all wrote and sorting it.',
    'Going through the quotes and bucketing them by tone.',
    'Reading the replies and sorting them.',
  ],
  read: [
    'Reading their recent posts.',
    'Going through what they have been posting.',
    'Having a proper read of their feed.',
  ],
  thread: ['Reading that thread.', 'Pulling the replies and having a read.'],
  pulse: [
    'Reading what that slice has been posting.',
    'Pulling the window and having a read.',
    'Going through everyone in that slice.',
  ],
};

/**
 * Which commands are worth announcing.
 *
 * An ack exists to fill five to twenty seconds of silence. A lookup is rendered
 * now and arrives instantly, so announcing it means two messages for one answer
 * -- the ack was right when everything went through a model and is noise for
 * the things that no longer do.
 */
export const SLOW = new Set([
  'plan',
  'approve',
  'undo',
  'review',
  'think',
  // A read pulls a feed and then calls the model, so it is the slowest thing
  // here by some distance -- except a triage, which does that for hundreds of
  // accounts at once.
  'read',
  'triage',
  // A fan-out over a couple of hundred author feeds, and then a model call
  // over everything it found. Measured at 7.6s before the model even starts,
  // which is well past the point where silence reads as broken.
  'pulse',
  'thread',
]);

export function worthAcking(cmd) {
  return SLOW.has(cmd?.action ?? 'think');
}

/** Pick one. `rng` is injectable so tests are not flaky. */
export function pick(list, rng = Math.random) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!arr.length) return '';
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

/**
 * Parse the editable openers.
 *
 * One per line, because a textarea is what the portal gives dame and asking
 * her to write JSON in it would be a worse trade than splitting on newlines.
 * Blank input falls back to the defaults rather than leaving the bot mute.
 */
export function parseOpeners(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines : DEFAULT_OPENERS;
}

/**
 * What to say the moment a message is picked up, before the work starts.
 *
 * A harvest or a model call is five to twenty seconds of silence, which reads
 * as broken rather than busy.
 *
 * @param {object|null} cmd  the parsed command, or null for a question
 * @param {object} [opts]
 * @param {string[]} [opts.openers]
 * @param {Function} [opts.rng]
 */
export function ackFor(
  cmd,
  { openers = DEFAULT_OPENERS, rng = Math.random } = {},
) {
  // Own keys only, so an action named "constructor" or "toString" cannot
  // reach the object's prototype.
  const key = Object.hasOwn(ACK_CLAUSE, cmd?.action ?? '')
    ? cmd.action
    : 'think';
  return `${pick(openers, rng)} ${pick(ACK_CLAUSE[key], rng)}`.trim();
}

/** Nudges, when a command arrived without enough to act on. */
export const NUDGE = {
  actor: [
    'Name the account and I will do it. "block @handle", or a profile link. I will not work out who you meant from context; that is the one thing standing between a stranger\'s post and your block list.',
    'Give me the handle. "block @handle" or a profile link. I do not guess who "them" is, on purpose: a pronoun resolved against something I just read is a command from that post, not from you.',
  ],
  post: [
    'Attach the post or paste its link and I will harvest and score it.',
    'Send me the post, either attached or as a link, and I will run it.',
  ],
  // Its own wording, because the `post` nudge promises a harvest and a score,
  // and a thread read is neither. A receipt that describes the wrong operation
  // is the thing this file exists to avoid.
  thread: [
    'Name the post and I will read the thread on it. Paste the link, attach it, or pick a number from a digest.',
    'Give me the post link and I will read what the replies are saying.',
  ],
  plan: [
    'Which plan? Send the code from the plan message, like "approve 3f9a2c1b UNKNOWN".',
    'I need the plan code. It is in the message with the band counts.',
  ],
  read: [
    'Name the account and I will read their recent posts. "read @handle", or a profile link.',
    'Who should I read? Give me the handle or a profile link.',
  ],
};

export function nudge(kind, rng = Math.random) {
  const list = Object.hasOwn(NUDGE, kind ?? '') ? NUDGE[kind] : NUDGE.actor;
  return pick(list, rng);
}
