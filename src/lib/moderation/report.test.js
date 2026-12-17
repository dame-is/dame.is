import { describe, it, expect } from 'vitest';
import {
  renderReport,
  sanitiseField,
  relationshipOf,
  listsOf,
  actionsFor,
  planActions,
  DEFAULT_REPORT_TEMPLATE,
  helpText,
  renderPlanReport,
} from './report.js';

const account = {
  did: 'did:plc:abc',
  handle: 'freeuse.toys',
  displayName: 'emma (toys)',
  band: 'CONNECTED',
  trust: 62,
  distance: 1,
  vouches: 4,
  followers: 6305,
  follows: 900,
  posts: 70000,
  ageDays: 1024,
  postsPerDay: 68.3,
  mutual: false,
  youFollow: false,
  followsYou: false,
  protectedReason: null,
  alreadyListed: false,
};

describe('renderReport', () => {
  it('fills the form', () => {
    const out = renderReport(account);
    expect(out).toContain('Name: "emma (toys)"');
    expect(out).toContain('Band: CONNECTED');
    expect(out).toContain('My Circle: 4');
    expect(out).toContain('Reach: 6,305 followers');
    expect(out).toContain('Age: 1,024 days');
    expect(out).toContain('Cadence: Posting ~68/day');
    expect(out).toContain('Lists: None');
    expect(out).toContain('Not mutual, not following, not followed');
  });

  it('takes a custom template', () => {
    expect(renderReport(account, { template: '{band}/{vouches}' })).toBe(
      'CONNECTED/4',
    );
  });

  it('leaves an unknown placeholder alone rather than blanking the line', () => {
    // A typo in the portal should be visible, not silently delete a field.
    expect(renderReport(account, { template: 'x {nope} y' })).toBe(
      'x {nope} y',
    );
  });

  it('is the same every time', () => {
    expect(renderReport(account)).toBe(renderReport(account));
  });
});

describe('sanitiseField', () => {
  it('will not let a display name forge a line of the report', () => {
    // The one genuinely dangerous value here: displayName is written by the
    // account being looked at, and a newline in it adds a row that reads
    // exactly like a field this code produced.
    const hostile = { ...account, displayName: 'nice\nBand: PROTECTED' };
    const out = renderReport(hostile);
    // The threat is a forged LINE. The text may still appear inside the quoted
    // name on the Name line, where it reads as what it is: someone's chosen
    // display name. What it must not do is start a row of its own.
    const bandLines = out.split('\n').filter((l) => l.startsWith('Band:'));
    expect(bandLines).toEqual(['Band: CONNECTED']);
    expect(out.split('\n')[0]).toContain('nice Band: PROTECTED');
  });

  it('strips format characters, not just newlines', () => {
    // A bidi override reorders a line without adding anything visible to it.
    expect(sanitiseField('a‮b')).toBe('a b');
    expect(sanitiseField('a​b')).toBe('a b');
  });

  it('caps a name long enough to push the real fields out of view', () => {
    expect(sanitiseField('x'.repeat(500)).length).toBeLessThanOrEqual(64);
  });

  it('shows a dash for nothing at all', () => {
    expect(sanitiseField('')).toBe('—');
    expect(sanitiseField(null)).toBe('—');
    expect(sanitiseField('   ')).toBe('—');
  });
});

describe('relationshipOf', () => {
  it('reads the booleans in priority order', () => {
    expect(relationshipOf({ mutual: true, youFollow: true })).toBe('Mutual');
    expect(relationshipOf({ youFollow: true })).toBe('You follow them');
    expect(relationshipOf({ followsYou: true })).toBe('They follow you');
    expect(relationshipOf({})).toBe('Not mutual, not following, not followed');
  });
});

describe('listsOf', () => {
  it('names why they are spared as well as where they are listed', () => {
    expect(listsOf({ alreadyListed: true })).toBe('moderation list');
    expect(listsOf({ protectedReason: 'list:Noticing' })).toContain(
      'PROTECTED',
    );
    expect(listsOf({})).toBe('None');
  });
});

describe('actionsFor', () => {
  it('offers add, remove, and a way to look before acting', () => {
    // Writes name the DID: a menu is pressed up to 30 minutes after it is
    // shown, and a handle can point at someone else by then.
    const out = actionsFor(account);
    expect(out.map((o) => o.command)).toEqual([
      'list add did:plc:abc',
      'list remove did:plc:abc',
      'read @freeuse.toys',
    ]);
    expect(out[0].label).toBe('Add @freeuse.toys to the list');
  });

  it('names an account with a broken handle by its DID', () => {
    const out = actionsFor({ ...account, handle: 'handle.invalid' });
    expect(out[0].label).toBe('Add did:plc:abc to the list');
    expect(out[2].command).toBe('read did:plc:abc');
  });

  it('offers no add for a PROTECTED account', () => {
    // The write would refuse it, and a button that exists to be rejected is
    // worse than no button. Reading them is still fine: it changes nothing.
    const out = actionsFor({ ...account, protectedReason: 'list:Noticing' });
    expect(out.map((o) => o.command)).toEqual([
      'list remove did:plc:abc',
      'read @freeuse.toys',
    ]);
  });
});

describe('planActions', () => {
  const plan = {
    code: 'afe16c3f',
    total: 0,
    byBand: {},
    author: { did: 'did:plc:xyz', handle: 'amilia.zip', band: 'UNKNOWN' },
  };

  it('offers the author when a post has no engagement at all', () => {
    // The reported case: 0 participants, every band 0, and the only option was
    // "Do nothing" -- a true report about the graph around the post and a
    // useless one about the account that wrote it.
    const out = planActions(plan);
    expect(out.map((o) => o.command)).toEqual([
      'list add did:plc:xyz',
      'read @amilia.zip',
      'cancel afe16c3f',
    ]);
  });

  it('will not offer to add a PROTECTED author', () => {
    const out = planActions({
      ...plan,
      author: { ...plan.author, band: 'PROTECTED', protectedReason: 'follows' },
    });
    expect(out.map((o) => o.command)).not.toContain('list add did:plc:xyz');
    expect(out.map((o) => o.command)).toContain('read @amilia.zip');
  });

  it('still leads with the author when there is engagement to approve', () => {
    const out = planActions({
      ...plan,
      total: 48,
      byBand: { UNKNOWN: 43, CONNECTED: 5 },
    });
    expect(out[0].command).toBe('list add did:plc:xyz');
    expect(out.map((o) => o.command)).toContain('approve afe16c3f UNKNOWN');
  });

  it('counts an add by who it could still add', () => {
    // A second scan of a post: most engagers are on the list already, so
    // "Add the 43" would add 3.
    const out = planActions({
      ...plan,
      total: 48,
      byBand: { UNKNOWN: 43, CONNECTED: 5 },
      fresh: { total: 3, byBand: { UNKNOWN: 3, CONNECTED: 0 } },
    });
    const labels = out.map((o) => o.label);
    expect(labels).toContain('Add the 3 UNKNOWN accounts');
    expect(labels).toContain('Show me the 5 that need a look');
    // With no named band left to add, "Add all" would be the UNKNOWN option
    // again.
    expect(labels.some((l) => l.startsWith('Add all'))).toBe(false);
  });

  it('says nothing about an author it could not score', () => {
    const out = planActions({ ...plan, author: null });
    expect(out.map((o) => o.command)).toEqual(['cancel afe16c3f']);
  });
});

describe('the default template', () => {
  it('uses only variables that exist', () => {
    const rendered = renderReport(account, {
      template: DEFAULT_REPORT_TEMPLATE,
    });
    expect(rendered).not.toMatch(/\{\w+\}/);
  });
});

describe('the post scan', () => {
  const plan = {
    code: '3f9a2c1b',
    uri: 'at://did:plc:abc/app.bsky.feed.post/3xyz',
    kind: 'everyone',
    total: 15,
    byBand: {
      PROTECTED: 0,
      CONNECTED: 0,
      PERIPHERAL: 2,
      NOTABLE: 0,
      UNKNOWN: 13,
    },
    engagements: { like: 15, repost: 1 },
    truncated: false,
  };

  it('renders the same form every time', async () => {
    const { renderPlanReport } = await import('./report.js');
    const out = renderPlanReport(plan);
    expect(out).toContain('Participants: 15');
    expect(out).toContain('15 like, 1 repost');
    expect(out).toContain('UNKNOWN: 13');
    expect(out).toContain('PERIPHERAL: 2');
    expect(out).toContain('Need a look: 2 PERIPHERAL');
    expect(out).toContain('Plan: 3f9a2c1b');
    expect(renderPlanReport(plan)).toBe(out);
  });

  it('offers only bands that have somebody in them', async () => {
    // An approval carrying zero accounts is a button that does nothing, and a
    // menu of those teaches you to stop reading the menu.
    const { planActions } = await import('./report.js');
    const out = planActions(plan);
    expect(out.map((o) => o.label)).toEqual([
      'Add the 13 UNKNOWN accounts',
      'Show me the 2 that need a look',
      'Add all 15, every band',
      'Do nothing',
    ]);
    expect(out[0].command).toBe('approve 3f9a2c1b UNKNOWN');
  });

  it('drops the review option when everything is UNKNOWN', async () => {
    const { planActions } = await import('./report.js');
    const flat = { ...plan, byBand: { UNKNOWN: 4 }, total: 4 };
    expect(planActions(flat).map((o) => o.label)).toEqual([
      'Add the 4 UNKNOWN accounts',
      'Do nothing',
    ]);
  });

  it('never offers to carry PROTECTED', async () => {
    const { planActions } = await import('./report.js');
    const withProtected = {
      ...plan,
      byBand: { PROTECTED: 3, UNKNOWN: 5, CONNECTED: 2 },
      total: 10,
    };
    for (const o of planActions(withProtected)) {
      expect(o.command).not.toContain('PROTECTED');
    }
  });
});

describe('estimateWrites', () => {
  it('quotes the ceiling that actually binds', async () => {
    // A create is 3 points against 5,000/hour, but ALSO one repo event against
    // the relay's 2,600/hour for the whole PDS. For big batches the relay is
    // the tighter one and it is not the number people quote.
    const { estimateWrites } = await import('../../../api/_lib/bulkPlan.js');
    expect(estimateWrites(0)).toBe('nothing to write');
    expect(estimateWrites(10)).toContain('30 points');
    expect(estimateWrites(10)).toContain('under a minute');
    const big = estimateWrites(8000);
    expect(big).toContain('24,000 points');
    expect(big).toMatch(/hours/);
  });

  it('costs a delete at one point, not three', async () => {
    const { estimateWrites } = await import('../../../api/_lib/bulkPlan.js');
    expect(estimateWrites(100, { kind: 'delete' })).toContain('100 points');
  });
});

describe('helpText', () => {
  it('leads with the thing that has no other way in', () => {
    // A lookup is discoverable by typing a handle and a scan by pasting a
    // link. A digest is discoverable by having built it.
    const text = helpText();
    expect(text.indexOf('WHAT THE NETWORK IS SAYING')).toBeLessThan(
      text.indexOf('ONE ACCOUNT'),
    );
    expect(text).toContain('pulse');
    expect(text).toContain('what are the people I follow talking about');
  });

  it('leaves writes out for a read-only sender rather than listing them', () => {
    // The rule the menus already follow. A menu of buttons that reject you
    // teaches you to stop reading the menu.
    const ro = helpText({ canWrite: false });
    for (const verb of ['block ', 'approve ', 'undo', 'add likers']) {
      expect(ro).not.toContain(verb);
    }
    expect(ro).toContain('pulse');
    expect(ro).toContain('read @handle');

    const rw = helpText({ canWrite: true });
    expect(rw).toContain('block @handle');
    expect(rw).toContain('approve <code> UNKNOWN');
  });
});

describe('a report that cannot be bent', () => {
  it('cuts by code points, never inside an emoji', () => {
    const out = sanitiseField('😀'.repeat(70));
    expect(Array.from(out)).toHaveLength(64);
    expect(out.endsWith('😀…')).toBe(true);
  });

  it('leaves a {constructor} as typed and fills a blank template', () => {
    expect(renderReport(account, { template: '{constructor} {handle}' })).toBe(
      '{constructor} freeuse.toys',
    );
    expect(renderReport(account, { template: '' })).toBe(renderReport(account));
  });

  it('says when a scan read only part of a post', () => {
    const plan = {
      code: 'afe16c3f',
      total: 10,
      byBand: { UNKNOWN: 10 },
      truncated: true,
      unread: [
        { kind: 'like', count: 900 },
        { kind: 'quote', count: 1 },
      ],
    };
    expect(renderPlanReport(plan)).toMatch(
      /\n\nCut short: not every engagement was read \(900 likes, 1 quote could not be\), so these counts cover part of the post\.$/,
    );
    expect(renderPlanReport({ ...plan, truncated: false })).not.toMatch(
      /Cut short/,
    );
  });
});
