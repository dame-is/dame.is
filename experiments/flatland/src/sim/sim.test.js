import { describe, expect, it } from 'vitest';
import {
  FIG,
  HS,
  KINDS,
  SPH_R,
  WALL_R,
  houseShape,
  inPoly,
  localShape,
  pushFromWalls,
  sectionRadius,
} from './geometry.js';
import { createSight, fogHalf } from './sight.js';
import {
  BOX,
  BUSY,
  IDENTITY,
  INTRO_PHASE,
  LEVELS,
  boxPush,
  insideBox,
  levelCopy,
  levelTip,
  lineAt,
} from './levels.js';

// A figure standing at (x, y) and facing along `a`, as the game keeps one.
function figure(kind, x, y, a = 0, id = 1) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const local =
    kind === 'line'
      ? [
          [5.5, 0],
          [-5.5, 0],
        ]
      : localShape(kind);
  const verts = local.map(([lx, ly]) => [
    x + lx * c - ly * s,
    y + lx * s + ly * c,
  ]);
  return { id, kind, x, y, a, verts, eye: verts[0] };
}
function house(x, y, sealed) {
  const g = houseShape(x, y, 46, sealed);
  return { x, y, sealed, pts: g.P, walls: g.walls };
}
// What `from` sees straight ahead: [brightness, distance].
function ahead(sight, from, extra = {}) {
  const out = new Float32Array(9);
  const dist = new Float32Array(9);
  sight.cast(
    {
      eye: from.eye,
      heading: from.a,
      self: from.id,
      half: 0,
      sphere: null,
      mode: 'angle',
      ...extra,
    },
    9,
    out,
    dist,
  );
  return [out[4], dist[4]];
}

describe('the figures', () => {
  it('are named for their shapes and nothing else', () => {
    const words = Object.values(KINDS)
      .flatMap((k) => [k.label, k.note])
      .join(' ');
    expect(words).not.toMatch(
      /\b(wom[ae]n|m[ae]n|lady|ladies|gentlem[ae]n|soldier|priest)\b/i,
    );
    expect(Object.keys(KINDS)).toEqual([
      'line',
      'isosceles',
      'triangle',
      'square',
      'pentagon',
      'hexagon',
      'polygon',
      'circle',
    ]);
  });

  it('keep their eye on the front corner, a figure’s reach from the middle', () => {
    for (const kind of Object.keys(KINDS)) {
      const [x, y] = localShape(kind)[0];
      expect(Math.hypot(x, y)).toBeCloseTo(FIG, 5);
      expect(y).toBeCloseTo(0, 5);
    }
  });
});

describe('a house', () => {
  it('has a narrow door on the east and a wide one on the west', () => {
    const h = house(0, 0, false);
    // roof, roof, and the floor are whole; the east and west walls are each in two
    expect(h.walls).toHaveLength(7);
    const gap = (a, b) => Math.hypot(b[0][0] - a[1][0], b[0][1] - a[1][1]);
    const east = gap(h.walls[1], h.walls[2]);
    const west = gap(h.walls[4], h.walls[5]);
    expect(east).toBeCloseTo(14, 5);
    expect(west).toBeCloseTo(24, 5);
    expect(h.walls[1][0][0]).toBeGreaterThan(0); // the first of them really is the east
  });

  it('has no way in when it is sealed', () => {
    const h = house(0, 0, true);
    expect(h.walls).toHaveLength(5);
    expect(inPoly(0, 0, h.pts)).toBe(true);
    expect(inPoly(60, 0, h.pts)).toBe(false);
  });

  it('keeps a figure’s eye off its walls, however hard it is pushed', () => {
    // The glitch this guards: an eye that reached a wall saw through it.
    const h = house(100, 100, true);
    const f = { x: 100, y: 100 + 46 * 0.81 + 1, a: -Math.PI / 2 }; // just under the floor, facing it
    expect(pushFromWalls(f, [h], WALL_R)).toBe(true);
    const eyeY = f.y + Math.sin(f.a) * FIG;
    const floorY = h.pts[2][1];
    expect(eyeY - floorY).toBeGreaterThan(0.5);
  });
});

describe('sight', () => {
  it('stops at the first thing in the way', () => {
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    const near = figure('square', 40, 0, Math.PI, 2);
    const far = figure('square', 90, 0, Math.PI, 3);
    sight.build([me, near, far], []);
    const [bright, d] = ahead(sight, me);
    expect(bright).toBe(1);
    expect(d).toBeCloseTo(40 - FIG - FIG, 3);
  });

  it('dims by half for every stretch of fog the same length', () => {
    const half = fogHalf(60);
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    sight.build([me, figure('square', FIG * 2 + half, 0, Math.PI, 2)], []);
    expect(ahead(sight, me, { half })[0]).toBeCloseTo(0.5, 3);
    sight.build([me, figure('square', FIG * 2 + half * 2, 0, Math.PI, 2)], []);
    expect(ahead(sight, me, { half })[0]).toBeCloseTo(0.25, 3);
  });

  it('cannot tell near from far without fog', () => {
    expect(fogHalf(0)).toBe(0);
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    sight.build([me, figure('square', 300, 0, Math.PI, 2)], []);
    expect(ahead(sight, me)[0]).toBe(1);
  });

  it('shows a Line bright towards its front and dim towards its back', () => {
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    // Lying across the view, pointing north: first its front end is in the
    // way, then its back end.
    sight.build([me, figure('line', 40, 4, -Math.PI / 2, 2)], []);
    const front = ahead(sight, me)[0];
    sight.build([me, figure('line', 40, -4, -Math.PI / 2, 2)], []);
    const back = ahead(sight, me)[0];
    expect(front).toBeGreaterThan(0.85);
    expect(back).toBeLessThan(0.45);
  });

  it('all but loses a Line seen end-on, which is only a point', () => {
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    sight.build([me, figure('line', 40, 0, Math.PI, 2)], []);
    expect(ahead(sight, me)[0]).toBe(0);
  });

  it('shows a wall dimmer than a figure, and hides what is behind it', () => {
    const sight = createSight();
    const h = house(120, 0, true);
    const me = figure('square', 30, 0, 0, 1);
    const inside = figure('circle', 120, 0, 0, 2);
    sight.build([me, inside], [h]);
    const [bright, d] = ahead(sight, me);
    expect(bright).toBe(0.5);
    expect(d).toBeLessThan(120 - 30 - FIG);
  });

  it('sees the Sphere as a circle where it cuts the plane, and not at all once it has left', () => {
    expect(sectionRadius(0)).toBe(SPH_R);
    expect(sectionRadius(SPH_R)).toBe(0);
    expect(sectionRadius(4)).toBeLessThan(SPH_R);
    const sight = createSight();
    const me = figure('square', 0, 0, 0, 1);
    sight.build([me], []);
    expect(
      ahead(sight, me, { sphere: { x: 50, y: 0, r: sectionRadius(0) } })[0],
    ).toBe(1);
    expect(ahead(sight, me)[0]).toBe(0);
  });
});

describe('the levels', () => {
  const at = (level, phase, more = {}) => ({
    level,
    phase,
    tries: 0,
    bumpW: false,
    bumpE: false,
    ...more,
  });

  it('are five, and you are something different in each', () => {
    expect(LEVELS).toHaveLength(5);
    expect(IDENTITY).toHaveLength(5);
    expect(INTRO_PHASE).toHaveLength(5);
    expect(new Set(IDENTITY).size).toBe(5);
  });

  it('open the way up only at the thing that cannot be passed', () => {
    expect(levelCopy(at(0, 'start')).canRise).toBe(false);
    expect(levelCopy(at(0, 'start', { tries: 2 })).canRise).toBe(false);
    expect(levelCopy(at(0, 'start', { tries: 3 })).canRise).toBe(true);
    expect(levelCopy(at(1, 'start', { bumpE: true })).canRise).toBe(false);
    expect(
      levelCopy(at(1, 'start', { bumpE: true, bumpW: true })).canRise,
    ).toBe(true);
    for (const phase of ['find', 'meet', 'sealed']) {
      expect(levelCopy(at(2, phase)).canRise).toBe(false);
    }
    expect(levelCopy(at(2, 'wall')).canRise).toBe(true);
    for (const phase of ['lift', 'grow', 'fly', 'inside', 'box']) {
      expect(levelCopy(at(3, phase)).canRise).toBe(false);
    }
    expect(levelCopy(at(3, 'boxwall')).canRise).toBe(true);
    // Nothing is above the last one.
    for (const phase of ['unfold', 'ana', 'out', 'inbox', 'end']) {
      expect(levelCopy(at(4, phase)).canRise).toBe(false);
    }
  });

  it('say where the way up leads, once it is open', () => {
    expect(levelCopy(at(0, 'start', { tries: 3 })).goal).toBe(
      'Rise to Lineland.',
    );
    expect(levelCopy(at(2, 'wall')).goal).toBe('Rise to Spaceland.');
    expect(levelCopy(at(3, 'boxwall')).goal).toBe('Rise to Thoughtland.');
  });

  it('always have something to do or something to say while you can play', () => {
    const playable = [
      at(0, 'start'),
      at(1, 'start'),
      at(2, 'find'),
      at(2, 'sealed'),
      at(3, 'fly'),
      at(3, 'box'),
      at(4, 'ana'),
      at(4, 'out'),
    ];
    for (const moment of playable) expect(levelCopy(moment).goal).not.toBe('');
  });

  it('are written without the tells', () => {
    const every = [];
    for (let level = 0; level < 5; level++) {
      for (const phase of [
        'start',
        'find',
        'meet',
        'sealed',
        'wall',
        'descend',
        'fly',
        'inside',
        'box',
        'boxwall',
        'ana',
        'out',
        'inbox',
        'end',
        ...BUSY,
      ]) {
        for (const tries of [0, 1, 3]) {
          for (const bumpW of [false, true]) {
            const copy = levelCopy(
              at(level, phase, { tries, bumpW, bumpE: true }),
            );
            every.push(copy.say, copy.goal);
            every.push(
              levelTip({
                level,
                phase,
                idle: 99,
                canRise: copy.canRise,
                bumpW,
                bumpE: true,
                w: 3,
                touch: tries > 0,
              }),
            );
          }
        }
      }
    }
    const text = every.join(' ');
    expect(text).not.toMatch(/—/); // no em dashes
    expect(text).not.toMatch(/\bwom[ae]n\b/i);
  });

  it('only nudge after a while, and point at the way up once it is open', () => {
    const stuck = {
      level: 2,
      phase: 'find',
      idle: 5,
      canRise: false,
      bumpW: false,
      bumpE: false,
      w: 0,
      touch: false,
    };
    expect(levelTip(stuck)).toBe('');
    expect(levelTip({ ...stuck, idle: 30 })).toMatch(/voice/);
    expect(
      levelTip({ ...stuck, phase: 'wall', canRise: true, idle: 20 }),
    ).toMatch(/Spaceland/);
    // In Thoughtland the way back is whichever of the two leads home.
    const out = {
      level: 4,
      phase: 'out',
      idle: 40,
      canRise: false,
      touch: false,
    };
    expect(levelTip({ ...out, w: 8 })).toMatch(/hold F/);
    expect(levelTip({ ...out, w: -8 })).toMatch(/hold R/);
  });
});

describe('Lineland', () => {
  it('hems you in between two neighbours you cannot pass', () => {
    for (const t of [0, 3, 11, 40]) {
      const here = lineAt(t, 0);
      expect(here.lo).toBeLessThan(0);
      expect(here.hi).toBeGreaterThan(0);
      // As far as you can go either way, you are touching and no further.
      expect(lineAt(t, here.lo).dist[0]).toBeCloseTo(0.2, 5);
      expect(lineAt(t, here.hi).dist[1]).toBeCloseTo(0.2, 5);
    }
  });

  it('shows a neighbour brighter as you come nearer', () => {
    const far = lineAt(0, 0);
    const near = lineAt(0, far.hi);
    expect(near.dots[1]).toBeGreaterThan(far.dots[1]);
    expect(near.dots[0]).toBeLessThan(far.dots[0]);
    expect(near.dots[1]).toBeGreaterThan(0.95);
  });
});

describe('the closed box', () => {
  const mid = (BOX.z0 + BOX.z1) / 2;
  const cube = (x, y, z) => ({ x, y, z });

  it('turns you back from outside, and cannot be entered through a wall', () => {
    const f = cube(BOX.x - BOX.h - 2, BOX.y, mid - HS); // pressing into the west wall
    expect(boxPush(f, BOX)).toBe('w');
    expect(f.x).toBeCloseTo(BOX.x - BOX.h - HS, 5);
    expect(boxPush(f, BOX)).toBeNull();
    expect(insideBox(f, BOX)).toBe(false);
    // However it is driven, a Cube that starts outside ends outside.
    for (let i = 0; i < 400; i++) {
      f.x += 0.5;
      boxPush(f, BOX);
    }
    expect(insideBox(f, BOX)).toBe(false);
    expect(f.x).toBeLessThan(BOX.x - BOX.h);
  });

  it('holds you once you are in it', () => {
    const f = cube(BOX.x, BOX.y, mid - HS);
    expect(insideBox(f, BOX)).toBe(true);
    expect(boxPush(f, BOX)).toBeNull();
    for (let i = 0; i < 400; i++) {
      f.x += 0.5;
      boxPush(f, BOX);
    }
    expect(insideBox(f, BOX)).toBe(true);
    expect(f.x).toBeLessThan(BOX.x + BOX.h);
  });

  it('is nothing to you when there isn’t one', () => {
    expect(boxPush(cube(0, 0, 0), null)).toBeNull();
    expect(insideBox(cube(0, 0, 0), null)).toBe(false);
  });
});
