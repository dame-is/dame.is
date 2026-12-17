// Notes dame asked the bot to remember, from the chat.
//
// The standing instructions in the config record live in dame's own repo and
// the bot cannot write them, on purpose: a leaked bot password must not be able
// to rewrite the rules it runs under. These notes are the layer the chat can
// write, and only from dame's LITERAL words ("remember: never block people who
// only liked"), parsed by parseMemoryCommand. The model never writes one. A note
// is an instruction read on every turn, and a post the agent read could
// otherwise talk it into saving one.
//
// Each note keeps who wrote it. A writer on the roster can save one too, and
// theirs is shown to the model as that writer's, so it cannot pass for dame's.
//
// Removed notes are stamped rather than deleted, like everything else in mod.

import { ME_DID } from '../../src/config.js';
import { select, upsert, update } from './modDb.js';

/** Enough to be standing guidance, not enough to be a second system prompt. */
export const MAX_NOTES = 30;
export const MAX_NOTE_CHARS = 500;

/** The live notes, oldest first, so their numbers stay put as notes are added. */
export async function listNotes() {
  const rows = await select('memory', {
    select: 'id,text,created_at,author_did',
    is: { removed_at: 'null' },
    order: 'created_at.asc',
    limit: MAX_NOTES,
  });
  return rows || [];
}

/** A note dame wrote, or one saved before notes kept their author. */
const byOwner = (note, owner) => !note.author_did || note.author_did === owner;

/** A writer's note, marked as theirs. Dame's read as they are. */
const marked = (note, owner) =>
  byOwner(note, owner)
    ? note.text
    : `(from writer ${note.author_did}) ${note.text}`;

/**
 * Keep a note in its writer's words. `author` is the sender's DID.
 *
 * When dame repeats a note a writer saved, the note becomes dame's, in dame's
 * spelling, and keeps its place in the numbering. A writer repeating a note
 * changes nothing.
 */
export async function remember(text, { author, owner = ME_DID } = {}) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NOTE_CHARS);
  if (!clean) return { ok: false, message: 'Remember what?' };
  const notes = await listNotes();
  const dup = notes.find((n) => n.text.toLowerCase() === clean.toLowerCase());
  if (dup) {
    if (byOwner({ author_did: author }, owner) && !byOwner(dup, owner)) {
      await update(
        'memory',
        { eq: { id: dup.id } },
        { text: clean, author_did: author ?? null },
      );
      return {
        ok: true,
        message: `I had that one from a writer. It's yours now: "${clean}"`,
      };
    }
    return { ok: true, message: `I already had that one: "${clean}"` };
  }
  if (notes.length >= MAX_NOTES) {
    return {
      ok: false,
      message: `I'm holding ${MAX_NOTES} notes already. "forget <number>" one first; "what do you remember" lists them.`,
    };
  }
  await upsert('memory', [{ text: clean, author_did: author ?? null }]);
  return {
    ok: true,
    message: `Noted, and I'll keep to it: "${clean}". "what do you remember" lists everything; "forget ${notes.length + 1}" drops this one.`,
  };
}

/** Matches `words` as whole words, in any letter case. */
function wholeWords(words) {
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
}

/**
 * Forget by the number "what do you remember" showed, or by matching words.
 * Words match whole, so "forget cat" leaves a note about categories alone.
 */
export async function forget({ index = null, text = null } = {}) {
  const notes = await listNotes();
  let note = null;
  if (index != null) note = notes[index - 1] ?? null;
  else if (text) {
    const needle = text.replace(/\s+/g, ' ').trim().toLowerCase();
    const match = needle ? wholeWords(needle) : null;
    const hits = match ? notes.filter((n) => match.test(n.text)) : [];
    // A note that matches word for word wins over others that contain it.
    const exact = hits.find((n) => n.text.toLowerCase() === needle);
    if (!exact && hits.length > 1) {
      return {
        ok: false,
        message: `That matches ${hits.length} notes. "forget <number>" picks one; "what do you remember" numbers them.`,
      };
    }
    note = exact ?? hits[0] ?? null;
  }
  if (!note) return { ok: false, message: "I don't have a note like that." };
  await update(
    'memory',
    { eq: { id: note.id } },
    { removed_at: new Date().toISOString() },
  );
  return { ok: true, message: `Forgotten: "${note.text}"` };
}

/** The reply to "what do you remember". */
export function recallText(notes, { owner = ME_DID } = {}) {
  if (!notes.length) {
    return 'Nothing yet. Start a message with "remember:" and I\'ll keep to it.';
  }
  return [
    'What you asked me to remember:',
    ...notes.map((n, i) => `${i + 1}. ${marked(n, owner)}`),
    '',
    '"forget <number>" drops one.',
  ].join('\n');
}

/**
 * The notes as a prompt block, or '' when there are none. Dame's notes and a
 * writer's go under separate headings, and each writer's note names them, so
 * the model never reads a writer's words as dame's.
 */
export function notesBlock(notes, { owner = ME_DID } = {}) {
  if (!notes?.length) return '';
  const own = notes.filter((n) => byOwner(n, owner));
  const others = notes.filter((n) => !byOwner(n, owner));
  const list = (rows) => rows.map((n) => `- ${marked(n, owner)}`).join('\n');
  return [
    own.length
      ? `THINGS DAME ASKED YOU TO REMEMBER, in dame's own words. Keep to them as you would the standing instructions:\n${list(own)}`
      : '',
    others.length
      ? `THINGS A WRITER ASKED YOU TO REMEMBER, in that writer's words, not dame's:\n${list(others)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
