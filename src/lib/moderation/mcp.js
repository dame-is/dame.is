// The Atmosphere MCP server, as tools the analyst can call.
//
// aturi.to/api/mcp is dame's own service and exposes 38 read tools over the
// atproto network: author feeds, threads, post search, identity history,
// lexicon activity, the atproto docs. Wiring it in is what turns the analyst
// from "scores a DID" into something that can answer "what has this person been
// posting about", which is a different and more useful question.
//
// WHO IS TRUSTED HERE, AND WHO IS NOT. The server is first-party; the CONTENT it
// returns is not. Post text, bios and display names are written by the people
// being analysed, and this is the change that puts a lot more of that writing in
// front of the model than the handful of handles it saw before. So every result
// goes back fenced, whole, as data.
//
// THE GUARD IS AN ALLOW-PATTERN, NOT A DENY-PATTERN. A denylist of write verbs
// only protects against the writes someone thought of; this file does not
// control what aturi.to publishes next, and a `create_record` added there next
// month would walk straight into a system whose stated rule is that the analyst
// can only look. So a tool is available only if its name begins with a verb that
// reads. Everything else is dropped, loudly enough to see in the log.
//
// LOOKING STILL SENDS SOMETHING OUT. The model fills in the arguments, a post
// it read can tell it what to put there, and every argument reaches aturi.to.
// A lookup by URL or host makes aturi.to fetch that server, so it could carry
// whatever the turn holds (the DM history, and in agent mode dame's notes) to
// a server the post's author runs. Arguments named `url` or `host` are
// refused, and a tool that cannot run without one is not offered. A handle, a
// did:web or an NSID still resolves through DNS and HTTPS at the host it
// names, which is a narrower channel of the same kind that stays open.
//
// Note `list_` is a READ here and a write in buildTools' guard. Both are right:
// in MCP `list_records` enumerates, and in this codebase "listing someone" means
// adding them to a modlist. The two namespaces keep their own vocabularies, and
// conflating them is how you would end up allowing the wrong one.

import { tool } from 'ai';
import { z } from 'zod';
import { untrusted } from './agent.js';

export const ATMOSPHERE_URL = 'https://aturi.to/api/mcp';

/** A tool is exposed only if it starts with a verb that reads. */
export const READ_VERB = /^(get|list|search|resolve|describe|read|sample)_/;

/**
 * Arguments that name a page or a server for aturi.to to fetch, as its
 * schemas call them. Refused on every tool, in any letter case.
 */
const FETCH_ARGS = ['url', 'host'];
const isFetchArg = (key) => FETCH_ARGS.includes(String(key).toLowerCase());

/**
 * The most of one result the model is handed, in characters (about 12k
 * tokens). Every step of the loop resends what came before, so one large
 * page would be paid for again on each step after it.
 */
const MAX_RESULT_CHARS = 50_000;

/**
 * Per-call ceiling.
 *
 * Most calls answer in about a second, but `sample_jetstream` opens a live
 * firehose window and returns when it decides to. A tool loop that can spend
 * eight steps is a tool loop that can spend eight of those, and the person
 * waiting is watching a DM thread do nothing.
 */
const CALL_TIMEOUT_MS = 20_000;

/**
 * The JSON-RPC message answering request `id`. Streamable HTTP may answer with
 * plain JSON or with an SSE stream, and a stream can carry notifications ahead
 * of the response, so each SSE event is read on its own.
 */
function parseBody(text, id) {
  const events = text
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n'),
    )
    .filter(Boolean);
  if (!events.length) return JSON.parse(text);
  for (const data of events) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      continue;
    }
    // An error about a request the server could not read carries a null id.
    if (message?.id === id || (message?.error && message.id == null)) {
      return message;
    }
  }
  throw new Error('no response in the event stream');
}

/**
 * A client for a STATELESS MCP server.
 *
 * aturi.to returns no `Mcp-Session-Id` and accepts `tools/call` with no prior
 * handshake, so there is no session to keep, resume or expire — which is why
 * this is forty lines of JSON-RPC rather than a dependency. If the server ever
 * starts issuing session ids, this is the file that has to learn about them.
 */
export function createAtmosphereClient({
  url = ATMOSPHERE_URL,
  fetchImpl = fetch,
  timeoutMs = CALL_TIMEOUT_MS,
} = {}) {
  let nextId = 0;

  async function rpc(method, params) {
    const id = (nextId += 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`atmosphere ${method} failed: ${res.status}`);
      }
      let body;
      try {
        body = parseBody(await res.text(), id);
      } catch (err) {
        throw new Error(`atmosphere ${method}: ${err.message}`);
      }
      if (body.error) {
        throw new Error(
          `atmosphere ${method}: ${body.error.message || JSON.stringify(body.error)}`,
        );
      }
      return body.result;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    listTools: () => rpc('tools/list', {}),
    callTool: (name, args) =>
      rpc('tools/call', { name, arguments: args || {} }),
  };
}

/** Result content as one string, whatever shape the server used. */
export function flatten(result) {
  const parts = result?.content;
  if (!Array.isArray(parts)) return JSON.stringify(result ?? null);
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : JSON.stringify(p)))
    .join('\n');
}

/**
 * Cut text to `max` characters without splitting a surrogate pair. Returns
 * the kept text and how many characters were left out.
 */
function cap(text, max = MAX_RESULT_CHARS) {
  if (text.length <= max) return { text, cut: 0 };
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), cut: text.length - end };
}

/**
 * A one-line summary for the catalogue.
 *
 * These descriptions are written as prose ("You have an account and want...")
 * and run to 435 characters. The catalogue only needs to be enough to pick from,
 * so it takes the first clause and stops.
 */
function summarise(description) {
  const first = String(description || '')
    .split(/[.\n]/)[0]
    .replace(/^You (have|want|need|already have)\s*/i, '')
    .trim();
  return first.length > 64 ? `${first.slice(0, 61)}...` : first;
}

/**
 * ONE tool instead of thirty-eight.
 *
 * Measured: exposing all 38 as separate tools cost 7,346 tokens of definitions,
 * resent on every step of the loop. Real usage went from ~1,900 input tokens a
 * turn to ~15,800 the day it landed. The tools are worth having; paying for all
 * of their schemas on every step of every turn, including the turns that never
 * touch the network, is not.
 *
 * So the model gets a dispatcher carrying a catalogue of names, and fetches a
 * schema only for the tool it actually wants. An unfamiliar tool costs one extra
 * step; a familiar one costs none. Every tool stays reachable.
 *
 * `describe` is also the error path: a call with bad arguments comes back with
 * the schema rather than just a complaint, so the retry has what it needs.
 */
export function bridgeTools(listed, { call, log = () => {} }) {
  const allowed = new Map();
  const skipped = [];
  const fetching = [];

  for (const t of listed || []) {
    if (!t?.name) continue;
    if (!READ_VERB.test(t.name)) {
      skipped.push(t.name);
      continue;
    }
    // A tool that cannot run without a server to fetch is not offered.
    const required = t.inputSchema?.required;
    if (Array.isArray(required) && required.some(isFetchArg)) {
      fetching.push(t.name);
      continue;
    }
    allowed.set(t.name, t);
  }
  if (skipped.length) {
    log('Atmosphere tools withheld, not a read verb', { skipped });
  }
  if (fetching.length) {
    log('Atmosphere tools withheld, they need a server to fetch', {
      skipped: fetching,
    });
  }
  if (!allowed.size) return {};

  const catalogue = [...allowed.values()]
    .map((t) => `${t.name}: ${summarise(t.description)}`)
    .join('\n');

  // The schema handed back leaves out the refused arguments, so a retry is
  // not invited to use them.
  const describe = (t) => {
    const schema = t.inputSchema ?? { type: 'object', properties: {} };
    const properties = Object.fromEntries(
      Object.entries(schema.properties ?? {}).filter(([k]) => !isFetchArg(k)),
    );
    return {
      tool: t.name,
      description: t.description,
      inputSchema: { ...schema, properties },
    };
  };

  return {
    atmosphere: tool({
      description:
        'Read the atproto network: profiles, author feeds, threads, post search, ' +
        'identity history, lexicon activity, the atproto docs. Read-only. ' +
        "Pass `tool` plus `args`. If you are unsure of a tool's arguments, call " +
        'it with `describe: true` first to get its schema.\n\nAvailable:\n' +
        catalogue,
      inputSchema: z.object({
        tool: z.string().describe('one of the names listed in the description'),
        args: z
          .record(z.string(), z.any())
          .optional()
          .describe('arguments for that tool'),
        describe: z
          .boolean()
          .optional()
          .describe('true to return the schema instead of calling it'),
      }),
      execute: async ({ tool: name, args, describe: wantSchema }) => {
        const t = allowed.get(name);
        if (!t) {
          return `No atmosphere tool called ${name}. Names are listed in this tool's description.`;
        }
        if (wantSchema) return describe(t);
        // Refused before the call, so aturi.to never sees it.
        const refused = Object.keys(args || {}).filter(isFetchArg);
        if (refused.length) {
          return {
            error: `The atmosphere tool does not take a ${refused.join(' or ')} argument. Pass an at:// URI, a handle or a DID instead.`,
            ...describe(t),
          };
        }
        try {
          const result = await call(name, args || {});
          // Fenced WHOLE. The structural half (counts, URIs, timestamps) is
          // harmless to read as data, and splitting it from the prose half so
          // one could be trusted would mean deciding which fields are safe on
          // a schema this file does not own. Cut before fencing, so the
          // closing tag survives.
          const { text, cut } = cap(flatten(result));
          const fenced = untrusted(`atmosphere:${name}`, text);
          // MCP reports a failed tool call as a result with isError set, and
          // the model has to be told it failed.
          if (result?.isError) {
            return {
              error: `The ${name} lookup failed:\n${fenced}`,
              ...describe(t),
            };
          }
          return cut
            ? `${fenced}\n(Cut at ${MAX_RESULT_CHARS} characters, ${cut} more not shown. A lower limit, where the tool takes one, returns less.)`
            : fenced;
        } catch (err) {
          // Hand back the schema with the failure: a bad-arguments error that
          // does not say what the arguments are costs another round trip to
          // find out.
          return {
            error: `The ${name} lookup failed: ${err.message}`,
            ...describe(t),
          };
        }
      },
    }),
  };
}

/**
 * Every allowed Atmosphere tool, ready to merge into the analyst's toolset.
 *
 * Returns an empty object rather than throwing when the server cannot be
 * reached: the gate's own tools are the ones that matter, and losing the
 * network's colour commentary must not stop dame getting a band back.
 */
export async function loadAtmosphereTools({
  client = createAtmosphereClient(),
  log = () => {},
} = {}) {
  try {
    const listed = await client.listTools();
    const tools = bridgeTools(listed?.tools, {
      call: (name, args) => client.callTool(name, args),
      log,
    });
    log('Atmosphere tools loaded', { count: Object.keys(tools).length });
    return tools;
  } catch (err) {
    log('Atmosphere unavailable — continuing with the gate tools only', {
      err: err.message,
    });
    return {};
  }
}
