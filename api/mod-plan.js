// The in-depth review surface: one plan, every account in it, and what they
// wrote.
//
// WHY THIS EXISTS SEPARATELY FROM THE DM. The DM is good at a decision and bad
// at a corpus. It can show ten quotes as a spot check before a bulk action and
// it cannot show 231, because nobody reads 231 of anything in a chat bubble --
// and a menu that implies otherwise is the exact failure this system was built
// against. A screen can. So the DM stays the place you ACT quickly and this is
// the place you LOOK properly, and they read the same rows from the same table.
//
// The ordering is trust descending everywhere, as it is in the audit queue and
// in the DM review: the accounts most embedded in dame's world first, so that
// attention running out halfway down runs out in the right place.
//
// WRITES ARE NAMED, NEVER BULK. `add` takes an explicit list of DIDs that dame
// ticked, and records them as `individual` rather than as a band or a label --
// because that is what actually happened. Approving a whole label is still a DM
// command; if you are on this screen you are here to look at people one at a
// time, and the log should say so.
//
// Actions (POST body):
//   { action: 'plans', before?, kind? }        recent plans, newest first
//   { action: 'detail', code, ...filters }     one plan, one page of rows
//   { action: 'add', code, dids: [] }          add those accounts, by name
//   { action: 'undo', code }                   take the plan's additions back off

import { APPVIEW } from '../src/config.js';
import { postWebUrl } from '../src/lib/moderation/links.js';
import {
  shortCode,
  undoPlan,
  findPlan,
  applyPlanToActors,
} from './_lib/bulkPlan.js';
import { botAgent } from './_lib/botAgent.js';
import { select, selectAll } from './_lib/modDb.js';
import { authorize } from './_lib/serviceAuth.js';

export const config = { maxDuration: 60 };

const LXM = 'is.dame.mod.plan';

/** Rows per page. Enough to scan, small enough to resolve handles for. */
const PAGE = 50;

/** Profiles for a page of DIDs, 25 at a time. Best effort. */
async function profilesFor(dids) {
  const out = new Map();
  for (let i = 0; i < dids.length; i += 25) {
    const q = dids
      .slice(i, i + 25)
      .map((d) => `actors=${encodeURIComponent(d)}`)
      .join('&');
    try {
      const res = await fetch(
        `${APPVIEW}/xrpc/app.bsky.actor.getProfiles?${q}`,
      );
      if (!res.ok) continue;
      const body = await res.json();
      for (const p of body?.profiles || []) {
        out.set(p.did, {
          handle: p.handle,
          displayName: p.displayName ?? null,
          followers: p.followersCount ?? null,
          avatar: p.avatar ?? null,
        });
      }
    } catch {
      // An account we cannot fetch still has a DID, a band and its own words,
      // which is the part being reviewed. A missing handle is ugly, not wrong.
    }
  }
  return out;
}

/**
 * The post a plan came from, for plans written before totals carried it.
 *
 * The note has always read "bulk <kind> from <uri>", so the information was
 * there; it was just in prose. Reading it back is less bad than showing an
 * audit log that cannot say what half its entries were about.
 */
function sourceFromNote(note) {
  return /from (at:\/\/\S+)/.exec(String(note ?? ''))?.[1] ?? null;
}

/** Plans per page of the Activity tab. */
const PLANS_PAGE = 25;

/**
 * Recent plans with enough shape to choose one, a page at a time.
 *
 * `before` is the created_at of the last plan already shown. `kind` narrows to
 * scans or to direct actions: every typed block and unblock is a plan of one,
 * so an evening of them used to push every scan off the only page there was.
 * A scan's note has always read "bulk <kind> from <uri>", and a direct
 * action's is dame's own words, which is the split.
 */
export async function plans({ before = null, kind = 'all' } = {}) {
  const where = {};
  if (before) where.created_at = `lt.${before}`;
  if (kind === 'scans') where.note = 'like.bulk*';
  if (kind === 'direct') where.or = '(note.is.null,note.not.like.bulk*)';
  const rows = await select('plan', {
    select: 'id,created_at,approved_at,approved_bands,totals,note',
    where,
    order: 'created_at.desc',
    limit: PLANS_PAGE,
  });
  // One read for the decisions of these plans rather than one per plan, and
  // only these plans': reading the whole table to count 25 of them grew with
  // every scan ever run.
  const ids = rows.map((r) => r.id);
  const all = ids.length
    ? await selectAll('decision', {
        select: 'plan_id,triage,action,acted_at,undone_at,approved_via',
        where: { plan_id: `in.(${ids.join(',')})` },
        order: 'plan_id.asc,did.asc',
      })
    : [];
  const byPlan = new Map();
  for (const d of all) {
    const agg = byPlan.get(d.plan_id) || {
      accounts: 0,
      added: 0,
      removed: 0,
      undone: 0,
      hostile: 0,
      arguing: 0,
      neutral: 0,
      labelled: 0,
      via: {},
    };
    agg.accounts += 1;
    // An unblock is a plan of one too, and it took someone OFF. Counting it
    // as "on the list" made every unblock read as an addition.
    if (d.acted_at && d.action === 'list_remove') {
      agg.removed += 1;
    } else if (d.acted_at && !d.undone_at) {
      agg.added += 1;
      // HOW each account got there, not just how many. "you were in a band I
      // approved", "I read your profile", and "a model read what you wrote"
      // are three different answers to why somebody is on this list, and an
      // audit log that cannot tell them apart is not much of one.
      const via = d.approved_via || 'unknown';
      agg.via[via] = (agg.via[via] || 0) + 1;
    }
    if (d.undone_at) agg.undone += 1;
    if (d.triage && d.triage in agg) {
      agg[d.triage] += 1;
      agg.labelled += 1;
    }
    byPlan.set(d.plan_id, agg);
  }

  return {
    next: rows.length === PLANS_PAGE ? rows[rows.length - 1].created_at : null,
    plans: rows.map((p) => ({
      code: shortCode(p.id),
      createdAt: p.created_at,
      approvedAt: p.approved_at,
      approvedBands: p.approved_bands,
      approvedWho: p.totals?.approved_who ?? null,
      note: p.note,
      uri: p.totals?.uri ?? null,
      // The at:// URI answers "which record"; this answers "what was it".
      webUrl: postWebUrl(p.totals?.uri ?? sourceFromNote(p.note)),
      kind: p.totals?.kind ?? null,
      ...(byPlan.get(p.id) || {
        accounts: 0,
        added: 0,
        removed: 0,
        undone: 0,
      }),
    })),
  };
}

/** One plan, filtered and paged, with the words each account wrote. */
export async function detail(body) {
  const plan = await findPlan(body.code);
  if (!plan) return { error: 'no plan with that code' };

  const rows = await selectAll('decision', {
    select:
      'did,band,trust,vouches,triage,triage_quote,action,acted_at,undone_at,approved_via,evidence_uri,already_listed',
    eq: { plan_id: plan.id },
    order: 'did.asc',
  });

  const label = body.label || null;
  const band = body.band || null;
  const state = body.state || 'all';

  // On the list because of this plan. An unblock's row is acted on too, and
  // it is the opposite of an addition.
  const live = (r) => r.acted_at && r.action !== 'list_remove' && !r.undone_at;
  // On the list through something else when this plan was scanned, which is
  // why approving it skipped them. Not "not on the list", which is what the
  // pending filter is for.
  const elsewhere = (r) => !r.acted_at && r.already_listed;
  const filtered = rows.filter((r) => {
    if (label && r.triage !== label) return false;
    if (band && r.band !== band) return false;
    if (state === 'pending' && (live(r) || elsewhere(r))) return false;
    if (state === 'added' && !live(r) && !elsewhere(r)) return false;
    return true;
  });

  // Most connected first, as everywhere else a person reads a queue here.
  filtered.sort((a, b) => (b.trust ?? 0) - (a.trust ?? 0));

  const offset = Math.max(0, Number(body.offset) || 0);
  const page = filtered.slice(offset, offset + PAGE);
  const profiles = await profilesFor(page.map((r) => r.did));

  const counts = { total: rows.length, added: 0, labelled: 0 };
  const byLabel = { hostile: 0, arguing: 0, neutral: 0, gone: 0 };
  const byBand = {};
  for (const r of rows) {
    if (live(r)) counts.added += 1;
    if (r.triage) {
      counts.labelled += 1;
      if (r.triage in byLabel) byLabel[r.triage] += 1;
    }
    byBand[r.band] = (byBand[r.band] || 0) + 1;
  }

  return {
    code: shortCode(plan.id),
    note: plan.note,
    uri: plan.totals?.uri ?? sourceFromNote(plan.note),
    webUrl: postWebUrl(plan.totals?.uri ?? sourceFromNote(plan.note)),
    createdAt: plan.created_at,
    counts,
    byLabel,
    byBand,
    matched: filtered.length,
    offset,
    pageSize: PAGE,
    rows: page.map((r) => ({
      did: r.did,
      band: r.band,
      trust: r.trust,
      vouches: r.vouches,
      triage: r.triage,
      quote: r.triage_quote,
      evidenceUri: r.evidence_uri,
      added: Boolean(live(r)),
      alreadyListed: Boolean(elsewhere(r)),
      removed: Boolean(r.acted_at && r.action === 'list_remove'),
      undone: Boolean(r.undone_at),
      approvedVia: r.approved_via,
      ...(profiles.get(r.did) || {}),
    })),
  };
}

export default async function handler(req, res) {
  if (!(await authorize(req, res, { lxm: LXM }))) return;
  const action = req.body?.action || req.query?.action || 'plans';

  try {
    if (action === 'plans') {
      return res.status(200).json(
        await plans({
          before: req.body?.before || null,
          kind: req.body?.kind || 'all',
        }),
      );
    }
    if (action === 'detail') {
      const out = await detail(req.body || {});
      return res.status(out.error ? 404 : 200).json(out);
    }

    if (action === 'add') {
      const plan = await findPlan(req.body?.code);
      if (!plan) return res.status(404).json({ error: 'no plan' });
      const dids = Array.isArray(req.body?.dids) ? req.body.dids : [];
      if (!dids.length) return res.status(400).json({ error: 'no accounts' });
      // Named, so recorded as `individual`. Somebody sat and read these.
      const { agent } = await botAgent();
      return res
        .status(200)
        .json(await applyPlanToActors(agent, plan, dids.slice(0, 200)));
    }

    if (action === 'undo') {
      const plan = await findPlan(req.body?.code);
      if (!plan) return res.status(404).json({ error: 'no plan' });
      const { agent } = await botAgent();
      return res.status(200).json(
        await undoPlan(agent, plan, {
          reason: req.body?.reason || 'undone from the portal',
        }),
      );
    }

    return res.status(400).json({ error: `unknown action ${action}` });
  } catch (err) {
    return res.status(500).json({ error: String(err?.message || err) });
  }
}
