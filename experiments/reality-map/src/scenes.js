// What each level looks like in the view that travels: one line drawing a
// level, built once, with no canvas and no clock.
//
// A scene is one thing of its level, drawn to fit a ball of radius 1:
//
//   out    how it looks from outside (its outline). The level above draws
//          one of these for each of its parts.
//   in     what shows once it is close enough to see into
//   kids   its parts, each a thing of the next level down: where it is, how
//          big, and how it is turned. kids[0] is the one the track goes
//          into, and is never turned, so the next scene sits exactly where
//          its outline was.
//   tilt   how far above level the camera likes to be for it
//   mark   a character drawn at its centre (the question marks)
//   spin   how fast the whole of it turns about its own upright, in radians
//          a second (a galaxy, a planet)
//   live   called with the time in seconds to move what moves by itself:
//          planets along their orbits, the string as it vibrates
//
// A drawing is { segs, dots, rings }: flat arrays of line segments
// (x1 y1 z1 x2 y2 z2), dots (x y z size) and spheres seen as circles
// (x y z r). y is up.
//
// None of it is to scale, and the planet, the country and the family are
// nobody's in particular. Each level is drawn so that it can be recognised
// and so that the next one can be found inside it. See README.md.

import { LEVELS } from './levels.js';

const TAU = Math.PI * 2;

/** A small seeded generator, so the same drawings come out every time. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── drawing ───────────────────────────────────────────────────────────── */

const sketch = () => ({ segs: [], dots: [], rings: [] });
const seg = (s, a, b) => s.segs.push(a[0], a[1], a[2], b[0], b[1], b[2]);
const dot = (s, p, size = 1.3) => s.dots.push(p[0], p[1], p[2], size);
const ring = (s, p, r) => s.rings.push(p[0], p[1], p[2], r);

function line(s, pts, closed = false) {
  for (let k = 1; k < pts.length; k += 1) seg(s, pts[k - 1], pts[k]);
  if (closed && pts.length > 2) seg(s, pts[pts.length - 1], pts[0]);
}

const X = [1, 0, 0];
const Y = [0, 1, 0];
const Z = [0, 0, 1];
const O = [0, 0, 0];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const mag = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => mul(a, 1 / (mag(a) || 1));
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const gap = (a, b) => mag(sub(a, b));

/** n points round c, in the plane of u and v (whose lengths are the radii). */
function loop(c, u, v, n = 24) {
  const pts = [];
  for (let k = 0; k < n; k += 1) {
    const a = (k / n) * TAU;
    pts.push(add(c, add(mul(u, Math.cos(a)), mul(v, Math.sin(a)))));
  }
  return pts;
}

/** A limb: a loop at each end and four lines between. */
function tube(s, a, b, ra, rb, n = 8) {
  const d = unit(sub(b, a));
  const u = unit(cross(d, Math.abs(d[1]) < 0.9 ? Y : X));
  const v = cross(d, u);
  const A = loop(a, mul(u, ra), mul(v, ra), n);
  const B = loop(b, mul(u, rb), mul(v, rb), n);
  line(s, A, true);
  line(s, B, true);
  for (let k = 0; k < n; k += n / 4) seg(s, A[k], B[k]);
}

/* ── chance ────────────────────────────────────────────────────────────── */

function inBall(rnd, radius) {
  for (;;) {
    const p = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
    if (mag(p) <= 1) return mul(p, radius);
  }
}

const onSphere = (rnd) => unit(inBall(rnd, 1).map((v) => v || 0.01));
const bell = (rnd) => (rnd() + rnd() + rnd()) / 1.5 - 1;

/* ── turning a part ────────────────────────────────────────────────────── */

// A turn is nine numbers, the images of x, y and z as columns, read by rows.
function turnTo(up, spin = 0) {
  const v = unit(up);
  const u0 = unit(cross(Math.abs(v[1]) < 0.9 ? Y : X, v));
  const w0 = cross(u0, v);
  const c = Math.cos(spin);
  const s = Math.sin(spin);
  const u = add(mul(u0, c), mul(w0, s));
  const w = cross(u, v);
  return [u[0], v[0], w[0], u[1], v[1], w[1], u[2], v[2], w[2]];
}

const spinY = (a) => turnTo(Y, a);
const anyTurn = (rnd) => turnTo(onSphere(rnd), rnd() * TAU);
const kid = (p, r, m = null) => ({ x: p[0], y: p[1], z: p[2], r, m });

/* ── maps: outlines on the ground, cut into regions ────────────────────── */

// A map is a polygon of [x, z] points, lying at y = 0.

function blob(rnd, n, wobble) {
  const waves = [2, 3, 4, 5, 7].map((k) => [
    k,
    (rnd() * wobble) / Math.sqrt(k),
    rnd() * TAU,
  ]);
  const pts = [];
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * TAU;
    let r = 1;
    for (const [k, amp, phase] of waves) r += amp * Math.sin(k * a + phase);
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const far = Math.max(...pts.map((p) => Math.hypot(p[0], p[1])));
  return pts.map((p) => [p[0] / far, p[1] / far]);
}

function within(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)
      inside = !inside;
  }
  return inside;
}

// What is left of a polygon on the near side of a line (n·p <= c).
function cut(poly, nx, nz, c) {
  const out = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = nx * a[0] + nz * a[1] - c;
    const db = nx * b[0] + nz * b[1] - c;
    if (da <= 0) out.push(a);
    if (da < 0 !== db < 0 && da !== db) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** The part of `poly` nearer to seed `a` than to any other seed. */
function regionOf(poly, seeds, a) {
  let cell = poly;
  seeds.forEach((b, k) => {
    if (k === a || cell.length < 3) return;
    const nx = b[0] - seeds[a][0];
    const nz = b[1] - seeds[a][1];
    const c = (b[0] ** 2 + b[1] ** 2 - seeds[a][0] ** 2 - seeds[a][1] ** 2) / 2;
    cell = cut(cell, nx, nz, c);
  });
  return cell;
}

function scatter(rnd, poly, count, apart) {
  const pts = [];
  for (let tries = 0; pts.length < count && tries < 4000; tries += 1) {
    const p = [rnd() * 2 - 1, rnd() * 2 - 1];
    if (!within(poly, p[0], p[1])) continue;
    if (pts.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < apart)) continue;
    pts.push(p);
  }
  return pts;
}

function middle(poly) {
  const c = poly.reduce((s, p) => [s[0] + p[0], s[1] + p[1]], [0, 0]);
  return [c[0] / poly.length, c[1] / poly.length];
}

const flat = (poly) => poly.map((p) => [p[0], 0, p[1]]);

/**
 * Cut a map into regions round scattered seeds, draw their borders into `s`,
 * and return the region nearest the middle, moved and scaled to fill a map
 * of its own, with where it was.
 */
function divide(rnd, s, poly, count, apart) {
  const seeds = scatter(rnd, poly, count, apart);
  const cells = seeds.map((_, a) => regionOf(poly, seeds, a));
  for (const cell of cells) if (cell.length > 2) line(s, flat(cell), true);
  const c = middle(poly);
  let best = 0;
  seeds.forEach((p, k) => {
    const d = Math.hypot(p[0] - c[0], p[1] - c[1]);
    if (d < Math.hypot(seeds[best][0] - c[0], seeds[best][1] - c[1])) best = k;
  });
  const cell = cells[best];
  const at = middle(cell);
  const r = Math.max(
    ...cell.map((p) => Math.hypot(p[0] - at[0], p[1] - at[1])),
  );
  return {
    at: [at[0], 0, at[1]],
    r,
    poly: cell.map((p) => [(p[0] - at[0]) / r, (p[1] - at[1]) / r]),
  };
}

// The runs of a straight line that lie inside a map.
function clipped(s, poly, a, b, steps = 40) {
  let from = null;
  for (let k = 0; k <= steps; k += 1) {
    const p = [
      a[0] + ((b[0] - a[0]) * k) / steps,
      a[1] + ((b[1] - a[1]) * k) / steps,
    ];
    const inside = within(poly, p[0], p[1]);
    if (inside && !from) from = p;
    if ((!inside || k === steps) && from) {
      seg(s, [from[0], 0, from[1]], [p[0], 0, p[1]]);
      from = null;
    }
  }
}

/* ── a few things drawn by hand ────────────────────────────────────────── */

// A house: walls, a pitched roof, a door and two windows. Its floor is at
// y = -0.5 and its front faces +z.
function house(s) {
  const w = 0.7;
  const d = 0.5;
  const floor = -0.5;
  const eave = 0.15;
  const base = [
    [-w, floor, -d],
    [w, floor, -d],
    [w, floor, d],
    [-w, floor, d],
  ];
  const top = base.map((p) => [p[0], eave, p[2]]);
  line(s, base, true);
  line(s, top, true);
  base.forEach((p, k) => seg(s, p, top[k]));
  const ridge = [
    [-w, 0.6, 0],
    [w, 0.6, 0],
  ];
  seg(s, ridge[0], ridge[1]);
  seg(s, top[0], ridge[0]);
  seg(s, top[3], ridge[0]);
  seg(s, top[1], ridge[1]);
  seg(s, top[2], ridge[1]);
  line(s, [
    [-0.1, floor, d],
    [-0.1, -0.08, d],
    [0.1, -0.08, d],
    [0.1, floor, d],
  ]);
  for (const x of [-0.45, 0.4]) {
    line(
      s,
      [
        [x - 0.1, -0.25, d],
        [x + 0.1, -0.25, d],
        [x + 0.1, -0.05, d],
        [x - 0.1, -0.05, d],
      ],
      true,
    );
  }
}

// A standing figure, feet at y = -1 and crown at y = 1, facing +z: an
// artist's mannequin of loops and tubes.
const BODY = {
  spine: [
    [0, 0.48, 0],
    [0, 0.1, 0],
  ],
  neck: [
    [0, 0.56, 0],
    [0, 0.72, 0],
    [0, 0.84, 0],
  ],
  arm: [
    [0.22, 0.6, 0],
    [0.27, 0.33, 0],
    [0.29, 0.08, 0.03],
  ],
  leg: [
    [0.085, 0.06, 0],
    [0.09, -0.42, 0.01],
    [0.09, -0.9, 0],
  ],
};

const mirror = (p) => [-p[0], p[1], p[2]];

function figure(s) {
  ring(s, [0, 0.86, 0], 0.13);
  line(s, loop([0, 0.86, 0], [0.13, 0, 0], [0, 0, 0.13], 12), true);
  tube(s, [0, 0.74, 0], [0, 0.66, 0], 0.05, 0.055, 8);
  const torso = [
    [0.64, 0.2, 0.09],
    [0.5, 0.17, 0.11],
    [0.32, 0.13, 0.09],
    [0.16, 0.16, 0.1],
    [0.05, 0.13, 0.09],
  ].map(([y, rx, rz]) => loop([0, y, 0], [rx, 0, 0], [0, 0, rz], 12));
  for (const l of torso) line(s, l, true);
  for (const k of [0, 3, 6, 9])
    line(
      s,
      torso.map((l) => l[k]),
    );
  for (const side of [(p) => p, mirror]) {
    const [shoulder, elbow, wrist] = BODY.arm.map(side);
    tube(s, shoulder, elbow, 0.048, 0.04, 8);
    tube(s, elbow, wrist, 0.04, 0.03, 8);
    ring(s, add(wrist, [0, -0.06, 0]), 0.04);
    const [hip, knee, ankle] = BODY.leg.map(side);
    tube(s, hip, knee, 0.078, 0.055, 8);
    tube(s, knee, ankle, 0.055, 0.04, 8);
    line(s, [
      ankle,
      side([0.09, -0.99, 0.13]),
      side([0.09, -0.99, -0.03]),
      ankle,
    ]);
  }
}

// A branching run of lines along a path, with twigs off it: vessels,
// airways.
function branches(rnd, s, path, twig, every = 0.07) {
  for (let k = 1; k < path.length; k += 1) {
    const a = path[k - 1];
    const b = path[k];
    seg(s, a, b);
    const steps = Math.max(1, Math.round(gap(a, b) / every));
    for (let n = 1; n <= steps; n += 1) {
      const from = add(a, mul(sub(b, a), n / (steps + 1)));
      const dir = unit(add(onSphere(rnd), mul(unit(sub(b, a)), 0.6)));
      const mid = add(from, mul(dir, twig * (0.5 + rnd() * 0.5)));
      seg(s, from, mid);
      if (rnd() < 0.6) seg(s, mid, add(mid, mul(onSphere(rnd), twig * 0.5)));
    }
  }
}

// A tree that forks, each fork shorter than the last: the airways.
function forks(rnd, s, from, dir, length, depth) {
  const to = add(from, mul(dir, length));
  seg(s, from, to);
  if (!depth) return;
  for (let k = 0; k < 2; k += 1) {
    const lean = unit(add(dir, mul(onSphere(rnd), 0.75)));
    forks(rnd, s, to, lean, length * 0.68, depth - 1);
  }
}

// A coil from a to b: the pull between two quarks.
function spring(s, a, b, radius, turns) {
  const d = sub(b, a);
  const u = unit(cross(d, Math.abs(unit(d)[1]) < 0.9 ? Y : X));
  const v = unit(cross(d, u));
  const pts = [];
  const n = turns * 10;
  for (let k = 0; k <= n; k += 1) {
    const t = k / n;
    const a2 = t * turns * TAU;
    const r = radius * Math.sin(Math.PI * t);
    pts.push(
      add(
        add(a, mul(d, t)),
        add(mul(u, r * Math.cos(a2)), mul(v, r * Math.sin(a2))),
      ),
    );
  }
  line(s, pts);
}

/* ── the twenty-eight ──────────────────────────────────────────────────── */

export function buildScenes() {
  const rnd = seeded(2811);
  const S = LEVELS.map((level) => ({
    name: level.name,
    out: sketch(),
    in: sketch(),
    kids: [],
    tilt: 0.3,
    mark: '',
    spin: 0,
    live: null,
  }));
  const named = (name) => S[LEVELS.findIndex((l) => l.name === name)];
  // Every third part, as dots: how a loose gathering looks from far off,
  // where there is no edge to draw round it.
  const speckle = (s) =>
    s.kids.forEach((k, n) => n % 3 === 0 && dot(s.out, [k.x, k.y, k.z], 1.6));

  // Multiverse: a foam of universes. Nothing is known to be outside it, so
  // it has no outline.
  {
    const s = named('Multiverse');
    const first = [0.1, -0.04, 0.12];
    s.kids.push(kid(first, 0.2));
    for (let k = 0; k < 46; k += 1) {
      const p = inBall(rnd, 0.92);
      const r = 0.04 + rnd() * rnd() * 0.2;
      if (gap(p, first) < 0.2 + r * 0.7) continue;
      s.kids.push(kid(p, r));
    }
  }

  // Universe: a web. Matter gathers along threads, and thickest where they
  // meet.
  {
    const s = named('Universe');
    ring(s.out, O, 1);
    const knots = [[0.16, 0.08, -0.1]];
    for (let tries = 0; knots.length < 58 && tries < 5000; tries += 1) {
      const p = inBall(rnd, 0.88);
      if (knots.every((q) => gap(p, q) > 0.17)) knots.push(p);
    }
    const drawn = new Set();
    knots.forEach((p, a) => {
      knots
        .map((q, b) => [gap(p, q), b])
        .filter((e) => e[1] !== a)
        .sort((e, f) => e[0] - f[0])
        .slice(0, 2)
        .forEach(([, b]) => {
          const id = a < b ? `${a}-${b}` : `${b}-${a}`;
          if (drawn.has(id)) return;
          drawn.add(id);
          seg(s.in, p, knots[b]);
        });
    });
    knots.forEach((p, k) =>
      s.kids.push(k ? kid(p, 0.05 + rnd() * 0.035, anyTurn(rnd)) : kid(p, 0.1)),
    );
  }

  // Supercluster complex: a wall of superclusters, longer than it is deep.
  {
    const s = named('Supercluster complex');
    const at = (u, j) => [
      0.86 * u + j() * 0.07,
      0.34 * Math.sin(2.4 * u) + j() * 0.2,
      0.36 * Math.cos(1.9 * u) * u + j() * 0.24,
    ];
    const first = at(0.1, () => 0);
    s.kids.push(kid(first, 0.16));
    for (let k = 0; k < 30; k += 1) {
      const p = at(-1 + (2 * (k + 0.5)) / 30, () => rnd() * 2 - 1);
      if (gap(p, first) < 0.24) continue;
      s.kids.push(kid(p, 0.07 + rnd() * 0.07, anyTurn(rnd)));
    }
    speckle(s);
  }

  // Galactic supercluster: clusters of galaxies, crowded toward a middle.
  {
    const s = named('Galactic supercluster');
    const first = [0.2, 0.04, 0.1];
    s.kids.push(kid(first, 0.16));
    for (let k = 0; k < 34; k += 1) {
      const p = [bell(rnd) * 1.1, bell(rnd) * 0.8, bell(rnd) * 1.1];
      if (gap(p, first) < 0.26 || mag(p) > 0.9) continue;
      s.kids.push(kid(p, 0.07 + rnd() * 0.08, anyTurn(rnd)));
    }
    speckle(s);
  }

  // Galactic cluster: galaxies, each a disc lying its own way.
  {
    const s = named('Galactic cluster');
    const first = [-0.1, 0, 0.15];
    s.kids.push(kid(first, 0.15));
    for (let k = 0; k < 34; k += 1) {
      const p = [bell(rnd) * 0.9, bell(rnd) * 0.7, bell(rnd) * 0.9];
      const r = 0.045 + rnd() * 0.07;
      if (gap(p, first) < 0.17 + r || mag(p) > 0.92) continue;
      s.kids.push(kid(p, r, anyTurn(rnd)));
    }
    speckle(s);
  }

  // Galaxy: a disc with two arms and a bulge, and stars along them.
  {
    const s = named('Galaxy');
    s.tilt = 0.8;
    s.spin = 0.04;
    const wind = TAU * 1.15;
    const armAt = (u, phase) => {
      const r = 0.16 + 0.8 * u;
      return [
        r * Math.cos(phase + u * wind),
        0,
        r * Math.sin(phase + u * wind),
      ];
    };
    line(s.out, loop(O, X, Z, 40), true);
    line(s.out, loop(O, mul(X, 0.16), mul(Z, 0.16), 14), true);
    for (const phase of [0, Math.PI]) {
      const arm = [];
      for (let k = 0; k <= 26; k += 1) arm.push(armAt(k / 26, phase));
      line(s.out, arm);
    }
    for (let k = 0; k < 1250; k += 1) {
      const u = Math.sqrt(rnd());
      const r = 0.12 + 0.86 * u;
      const a =
        (rnd() < 0.5 ? 0 : Math.PI) +
        ((r - 0.16) / 0.8) * wind +
        bell(rnd) * (0.25 + u * 0.5);
      dot(s.in, [r * Math.cos(a), (rnd() - 0.5) * 0.05, r * Math.sin(a)], 0.9);
    }
    for (let k = 0; k < 220; k += 1) {
      dot(s.in, [bell(rnd) * 0.2, bell(rnd) * 0.1, bell(rnd) * 0.2], 0.9);
    }
    s.kids.push(kid(armAt(0.55, 0), 0.045));
  }

  // Star system: a star, and planets on their orbits.
  {
    const s = named('Star system');
    s.tilt = 0.55;
    line(s.out, loop(O, X, Z, 36), true);
    dot(s.out, O, 3);
    ring(s.in, O, 0.045);
    // The first is the planet the track goes to; the rest are in order out
    // from the star. Each goes round at the pace its distance sets, the
    // near ones quickest.
    const orbits = [0.3, 0.13, 0.21, 0.42, 0.58, 0.73, 0.87, 1];
    const sizes = [0.05, 0.014, 0.022, 0.018, 0.045, 0.04, 0.03, 0.03];
    const from = orbits.map((_, k) => (k ? rnd() * TAU : 0.9));
    orbits.forEach((r, k) => {
      if (r < 1)
        line(
          s.in,
          loop(O, mul(X, r), mul(Z, r), 16 + Math.round(r * 30)),
          true,
        );
      s.kids.push(kid(O, sizes[k]));
    });
    s.live = (time) => {
      s.kids.forEach((part, k) => {
        const r = orbits[k];
        const a = from[k] - (time * 0.035) / r ** 1.5;
        part.x = r * Math.cos(a);
        part.z = r * Math.sin(a);
      });
    };
    s.live(0);
  }

  // Planet: a globe with land on it. The continent the track goes to is at
  // the top, so that its ground is level.
  {
    const s = named('Planet');
    s.tilt = 0.5;
    s.spin = 0.07;
    ring(s.out, O, 1);
    line(s.out, loop(O, X, Z, 28), true);
    line(s.out, loop(O, X, Y, 28), true);
    line(s.out, loop(O, Z, Y, 28), true);
    const lands = [
      [Y, 0.36],
      [[0.9, 0.2, 0.4], 0.3],
      [[-0.7, 0.3, 0.6], 0.34],
      [[-0.3, -0.5, -0.8], 0.4],
      [[0.5, -0.7, 0.3], 0.26],
      [[0.2, 0.3, -0.9], 0.22],
      [[0, -1, 0.1], 0.3],
    ];
    lands.forEach(([dir, r], k) => {
      const d = unit(dir);
      s.kids.push(
        kid(
          mul(d, Math.sqrt(1 - r * r * 0.8)),
          r,
          k ? turnTo(d, rnd() * TAU) : null,
        ),
      );
    });
  }

  // Continent, country, state: one map, cut finer each time.
  {
    const land = blob(rnd, 72, 0.3);
    const continent = named('Continent');
    continent.tilt = 0.8;
    line(continent.out, flat(land), true);
    const country = divide(rnd, continent.in, land, 11, 0.3);
    continent.kids.push(kid(country.at, country.r));

    const c = named('Country');
    c.tilt = 0.8;
    line(c.out, flat(country.poly), true);
    const state = divide(rnd, c.in, country.poly, 8, 0.3);
    c.kids.push(kid(state.at, state.r));

    // State or Province: towns, and the roads between them.
    const st = named('State or Province');
    st.tilt = 0.8;
    line(st.out, flat(state.poly), true);
    const towns = scatter(rnd, state.poly, 15, 0.24);
    const mid = middle(state.poly);
    towns.sort(
      (a, b) =>
        Math.hypot(a[0] - mid[0], a[1] - mid[1]) -
        Math.hypot(b[0] - mid[0], b[1] - mid[1]),
    );
    towns.forEach((p, k) => {
      st.kids.push(
        kid(
          [p[0], 0, p[1]],
          k ? 0.03 + rnd() * 0.06 : 0.17,
          k ? spinY(rnd() * TAU) : null,
        ),
      );
      if (!k) return;
      // Each town's road runs to the nearest one already on the map.
      const near = towns
        .slice(0, k)
        .reduce((a, b) =>
          Math.hypot(a[0] - p[0], a[1] - p[1]) <
          Math.hypot(b[0] - p[0], b[1] - p[1])
            ? a
            : b,
        );
      seg(st.in, [p[0], 0, p[1]], [near[0], 0, near[1]]);
    });
  }

  // City, Town or Village: streets inside its limits, and neighbourhoods.
  {
    const s = named('City, Town or Village');
    s.tilt = 0.8;
    const limits = blob(rnd, 30, 0.16);
    line(s.out, flat(limits), true);
    const pitch = 0.3;
    for (let k = -4; k <= 4; k += 1) {
      const at = (k + 0.5) * pitch;
      clipped(s.in, limits, [-1.2, at], [1.2, at]);
      clipped(s.in, limits, [at, -1.2], [at, 1.2]);
    }
    // A neighbourhood fills a block, and is only there if the whole block
    // is inside the limits.
    const spots = [];
    for (let i = -3; i <= 3; i += 1) {
      for (let j = -3; j <= 3; j += 1) {
        const p = [i * pitch, j * pitch];
        const corners = [-0.13, 0.13].flatMap((a) =>
          [-0.13, 0.13].map((b) => [p[0] + a, p[1] + b]),
        );
        if (corners.every((q) => within(limits, q[0], q[1]))) spots.push(p);
      }
    }
    spots.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    spots.forEach((p, k) => {
      if (k % 2 === 0 || k < 3) s.kids.push(kid([p[0], 0, p[1]], 0.14));
    });
  }

  // Local community: a few streets of houses.
  {
    const s = named('Local community');
    s.tilt = 0.6;
    const edge = [];
    const w = 0.92;
    const d = 0.74;
    const round = 0.16;
    for (const [cx, cz, a0] of [
      [w - round, d - round, 0],
      [-w + round, d - round, 1],
      [-w + round, -d + round, 2],
      [w - round, -d + round, 3],
    ]) {
      for (let k = 0; k <= 3; k += 1) {
        const a = ((a0 + k / 3) * TAU) / 4;
        edge.push([cx + round * Math.cos(a), 0, cz + round * Math.sin(a)]);
      }
    }
    line(s.out, edge, true);
    for (const z of [-0.37, 0.37]) seg(s.in, [-w, 0, z], [w, 0, z]);
    seg(s.in, [0.02, 0, -d], [0.02, 0, d]);
    const r = 0.085;
    const rows = [
      [0.56, Math.PI],
      [0.18, 0],
      [-0.18, Math.PI],
      [-0.56, 0],
    ];
    const lots = [];
    for (const [z, facing] of rows) {
      for (let k = 0; k < 6; k += 1) {
        const x = -0.72 + k * 0.26 + (k > 2 ? 0.14 : 0);
        lots.push([[x, r * 0.5, z], facing]);
      }
    }
    // The house the track goes into faces the viewer and is not turned.
    const home = lots.findIndex(
      ([p, facing]) => !facing && p[2] > 0 && p[0] > 0,
    );
    [lots[home], ...lots.filter((_, k) => k !== home)].forEach(
      ([p, facing], k) => {
        if (k && rnd() < 0.14) return;
        s.kids.push(kid(p, r, facing ? spinY(facing) : null));
      },
    );
  }

  // Family: a household, standing in front of where it lives.
  {
    const s = named('Family');
    s.tilt = 0.2;
    house(s.out);
    const people = [
      [-0.06, 0.25, 0],
      [-0.4, 0.23, 0.3],
      [0.24, 0.16, -0.35],
      [0.5, 0.12, 0.5],
    ];
    people.forEach(([x, r, turn], k) =>
      s.kids.push(
        kid([x, -0.5 + r, 0.66 + (k % 2) * 0.1], r, k ? spinY(turn) : null),
      ),
    );
  }

  // Person: a body, its vessels, and one organ system in the chest.
  {
    const s = named('Person');
    s.tilt = 0.08;
    figure(s.out);
    branches(rnd, s.in, BODY.neck, 0.05);
    branches(rnd, s.in, BODY.spine, 0.07);
    for (const side of [(p) => p, mirror]) {
      branches(rnd, s.in, [BODY.spine[0], ...BODY.arm.map(side)], 0.04);
      branches(rnd, s.in, [BODY.spine[1], ...BODY.leg.map(side)], 0.05);
    }
    s.kids.push(kid([0, 0.46, 0], 0.2));
  }

  // Organ system: the airways, and a lung on each side.
  {
    const s = named('Organ system');
    s.tilt = 0.1;
    const fork = [0, 0.3, 0];
    seg(s.out, [0, 0.98, 0], fork);
    for (const side of [1, -1]) {
      forks(rnd, s.out, fork, unit([side * 0.8, -0.5, 0]), 0.3, 3);
    }
    const arc = [];
    for (let k = 0; k <= 12; k += 1) {
      const a = Math.PI * (k / 12);
      arc.push([0.9 * Math.cos(a), -0.78 + 0.16 * Math.sin(a), 0]);
    }
    line(s.out, arc);
    s.kids.push(kid([0.45, -0.1, 0], 0.5));
    s.kids.push(kid([-0.45, -0.1, 0], 0.5, [-1, 0, 0, 0, 1, 0, 0, 0, 1]));
  }

  // Organ: a lung, its airways, and the sheets of tissue it is built up
  // from, drawn as slices across it.
  {
    const s = named('Organ');
    s.tilt = 0.3;
    const [rx, ry, rz] = [0.55, 0.95, 0.5];
    line(s.out, loop(O, [rx, 0, 0], [0, ry, 0], 22), true);
    line(s.out, loop(O, [0, 0, rz], [0, ry, 0], 22), true);
    forks(rnd, s.in, [-0.5, 0.35, 0], unit([0.9, -0.3, 0]), 0.34, 4);
    for (const h of [0, 0.36, -0.36, 0.68, -0.68]) {
      s.kids.push(kid([0, h * ry, 0], (rx * Math.sqrt(1 - h * h)) / 0.98));
    }
  }

  // Tissue: a sheet of cells, packed.
  {
    const s = named('Tissue');
    s.tilt = 0.55;
    const edge = (y) => loop([0, y, 0], [0.98, 0, 0], [0, 0, 0.8], 20);
    const upper = edge(0.16);
    const lower = edge(-0.16);
    line(s.out, upper, true);
    line(s.out, lower, true);
    for (let k = 0; k < 20; k += 5) seg(s.out, upper[k], lower[k]);
    const r = 0.14;
    const cells = [];
    for (let row = -3; row <= 3; row += 1) {
      for (let col = -4; col <= 4; col += 1) {
        const x = (col + (row % 2 ? 0.5 : 0)) * r * 2.05;
        const z = row * r * 1.78;
        if ((x / 0.84) ** 2 + (z / 0.66) ** 2 < 1) cells.push([x, 0, z]);
      }
    }
    cells.sort((a, b) => mag(a) - mag(b));
    cells.forEach((p, k) => s.kids.push(kid(p, r, k ? anyTurn(rnd) : null)));
  }

  // Cell: a membrane, a nucleus, and organelles adrift between them.
  {
    const s = named('Cell');
    ring(s.out, O, 1);
    line(s.out, loop(O, X, Z, 16), true);
    line(s.out, loop(O, X, Y, 16), true);
    const nucleus = [-0.2, 0.05, -0.05];
    ring(s.in, nucleus, 0.32);
    line(s.in, loop(nucleus, mul(X, 0.32), mul(Z, 0.32), 18), true);
    ring(s.in, add(nucleus, [0.08, 0.04, 0]), 0.09);
    const first = [0.5, 0.08, 0.25];
    s.kids.push(kid(first, 0.16));
    for (let k = 0; k < 60 && s.kids.length < 13; k += 1) {
      const p = mul(onSphere(rnd), 0.45 + rnd() * 0.4);
      if (
        gap(p, nucleus) < 0.46 ||
        s.kids.some((q) => gap(p, [q.x, q.y, q.z]) < 0.27)
      )
        continue;
      s.kids.push(kid(p, 0.09 + rnd() * 0.04, anyTurn(rnd)));
    }
    for (let k = 0; k < 26; k += 1) {
      const p = inBall(rnd, 0.9);
      if (gap(p, nucleus) > 0.36) dot(s.in, p, 1.2);
    }
  }

  // Organelle: a mitochondrion, its inner membrane folded back and forth.
  {
    const s = named('Organelle');
    const r = 0.45;
    const stations = [-0.9, -0.62, -0.31, 0, 0.31, 0.62, 0.9];
    const girth = (x) =>
      r * Math.sqrt(Math.max(0.05, 1 - (Math.abs(x) / 1) ** 4));
    const loops = stations.map((x) =>
      loop([x, 0, 0], [0, girth(x), 0], [0, 0, girth(x)], 12),
    );
    for (const l of loops) line(s.out, l, true);
    for (const k of [0, 3, 6, 9])
      line(s.out, [[-1, 0, 0], ...loops.map((l) => l[k]), [1, 0, 0]]);
    const fold = [];
    for (let k = 0; k <= 28; k += 1) {
      const x = -0.75 + (1.5 * k) / 28;
      const side = k % 2 ? 1 : -1;
      fold.push([x, side * girth(x) * 0.72, 0.05 * side]);
    }
    line(s.in, fold);
    const first = [0.12, 0.02, 0.2];
    s.kids.push(kid(first, 0.075));
    for (let k = 0; k < 200 && s.kids.length < 30; k += 1) {
      const x = (rnd() * 2 - 1) * 0.85;
      const a = rnd() * TAU;
      const rr = girth(x) * (0.25 + rnd() * 0.6);
      const p = [x, rr * Math.cos(a), rr * Math.sin(a)];
      if (s.kids.some((q) => gap(p, [q.x, q.y, q.z]) < 0.16)) continue;
      s.kids.push(kid(p, 0.045 + rnd() * 0.02, anyTurn(rnd)));
    }
  }

  // Molecule: atoms and the bonds between them, a ring of six with arms.
  // It is the shape of a small sugar, not any one molecule.
  {
    const s = named('Molecule');
    const atoms = [];
    const bonds = [];
    for (let k = 0; k < 6; k += 1) {
      const a = (k / 6) * TAU;
      atoms.push([
        [0.5 * Math.cos(a), k % 2 ? 0.1 : -0.1, 0.5 * Math.sin(a)],
        0.13,
      ]);
      bonds.push([k, (k + 1) % 6]);
    }
    for (let k = 0; k < 6; k += 1) {
      const [p] = atoms[k];
      const out = unit([p[0], (k % 2 ? 1 : -1) * 0.45, p[2]]);
      atoms.push([add(p, mul(out, 0.36)), 0.1]);
      bonds.push([k, atoms.length - 1]);
      if (k === 2 || k === 5) {
        atoms.push([add(p, mul(out, 0.66)), 0.085]);
        bonds.push([atoms.length - 2, atoms.length - 1]);
      }
    }
    // A bond stops at the edge of each atom, as a strut does on the diagram.
    for (const [a, b] of bonds) {
      const [pa, ra] = atoms[a];
      const [pb, rb] = atoms[b];
      const d = unit(sub(pb, pa));
      seg(s.out, add(pa, mul(d, ra)), sub(pb, mul(d, rb)));
    }
    atoms.forEach(([p, r]) => s.kids.push(kid(p, r)));
  }

  // Atom: a nucleus far smaller than the cloud of electrons round it, and
  // still drawn far too big here.
  {
    const s = named('Atom');
    s.spin = 0.5;
    ring(s.out, O, 1);
    for (let k = 0; k < 280; k += 1) {
      const shell = rnd() < 0.3 ? 0.4 : 0.82;
      dot(s.in, mul(onSphere(rnd), shell + bell(rnd) * 0.12), 0.9);
    }
    for (let k = 0; k < 6; k += 1)
      dot(s.in, mul(onSphere(rnd), k < 2 ? 0.4 : 0.82), 2.4);
    s.kids.push(kid(O, 0.05));
    for (let k = 0; k < 11; k += 1) {
      const a = (k / 11) * TAU;
      const y = ((k % 3) - 1) * 0.06;
      const rr = Math.sqrt(Math.max(0, 0.085 ** 2 - y * y));
      s.kids.push(
        kid([rr * Math.cos(a * 2.4), y, rr * Math.sin(a * 2.4)], 0.045),
      );
    }
  }

  // Hadrons & Electrons: a proton or neutron, three quarks held together.
  {
    const s = named('Hadrons & Electrons');
    s.spin = 0.35;
    ring(s.out, O, 1);
    const quarks = [0, 1, 2].map((k) => {
      const a = Math.PI / 2 + (k / 3) * TAU;
      return [0.5 * Math.cos(a), 0.5 * Math.sin(a), k === 1 ? 0.2 : -0.1];
    });
    quarks.forEach((p) => s.kids.push(kid(p, 0.2)));
    quarks.forEach((p, k) => {
      const q = quarks[(k + 1) % 3];
      const d = unit(sub(q, p));
      spring(s.in, add(p, mul(d, 0.2)), sub(q, mul(d, 0.2)), 0.07, 7);
    });
  }

  // Quarks & Gluons: a quark, and the string it may be.
  {
    const s = named('Quarks & Gluons');
    s.tilt = 0.7;
    ring(s.out, O, 1);
    s.kids.push(kid(O, 0.5));
  }

  // Strings (?): one closed loop, vibrating. What it would be made of,
  // nobody knows.
  {
    const s = named('Strings (?)');
    s.tilt = 0.7;
    const points = 72;
    const at = (a, time) => {
      const r =
        0.8 *
        (1 +
          0.16 * Math.sin(3 * a + 1.3 * time) +
          0.09 * Math.sin(5 * a + 1 - 2.1 * time));
      return [
        r * Math.cos(a),
        0.24 * Math.sin(4 * a + 0.5 + 1.7 * time) +
          0.1 * Math.sin(7 * a - 2.6 * time),
        r * Math.sin(a),
      ];
    };
    for (let k = 0; k < 8; k += 1) s.kids.push(kid(O, 0.11));
    s.live = (time) => {
      s.out.segs.length = 0;
      const pts = [];
      for (let k = 0; k < points; k += 1)
        pts.push(at((k / points) * TAU, time));
      line(s.out, pts, true);
      s.kids.forEach((part, k) => {
        [part.x, part.y, part.z] = at(0.4 + (k / 8) * TAU, time);
      });
    };
    s.live(0);
  }

  // The three rows the diagram names only "(?)".
  LEVELS.forEach((level, i) => {
    if (level.name !== '(?)') return;
    const s = S[i];
    ring(s.out, O, 1);
    s.mark = '?';
    if (i === LEVELS.length - 1) return;
    const count = i === LEVELS.length - 2 ? 4 : 7;
    s.kids.push(kid([0.1, -0.05, 0.1], 0.2));
    for (let tries = 0; s.kids.length < count && tries < 400; tries += 1) {
      const p = inBall(rnd, 0.72);
      if (s.kids.some((q) => gap(p, [q.x, q.y, q.z]) < 0.46)) continue;
      s.kids.push(kid(p, 0.11 + rnd() * 0.05));
    }
  });

  return S;
}
