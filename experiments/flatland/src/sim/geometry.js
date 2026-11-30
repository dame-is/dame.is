// The measurements of Flatland and the plain geometry everything else leans
// on. Nothing here knows about a canvas or a clock. Lengths are in inches, as
// they are in the book: a figure is "about eleven of your inches" across.

export const TAU = Math.PI * 2;
export const D2R = Math.PI / 180;

/** The town: a plane 50 feet by a little over 33. */
export const W = 600;
export const H = 400;
/** A figure's corners sit this far from its middle. */
export const FIG = 5.5;
/** How close two figures' middles may come. */
export const COLL = 5.5;
/**
 * Walls and the Sphere keep a figure a little further off than its own
 * corners reach. A figure's eye is on its front corner, so with anything less
 * the eye can land on a wall and see through it.
 */
export const WALL_R = FIG + 0.7;
/** "A Circle of thirteen inches in diameter". */
export const SPH_R = 6.5;
export const HOUSE_R = 46;
/** How wide a figure's view is. */
export const FOV = 120 * D2R;
/** The Square's side, which is the Cube's edge. */
export const EDGE = FIG * Math.SQRT2;
export const HS = EDGE / 2;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const ease = (t) =>
  t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
export const easeOut = (t) => 1 - Math.pow(1 - t, 3);
/** The turn from angle `b` to angle `a`, the short way round. */
export const angDiff = (a, b) => {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

/** A small seeded generator, so a town is laid out the same way every time. */
export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The figures, named for their shapes and nothing else. `n` is the number of
 * corners (a Line has two ends), `speed` is inches a second at a walk, and
 * `note` says how each one looks to a neighbour.
 */
export const KINDS = {
  line: {
    label: 'Line',
    n: 2,
    speed: 9,
    note: 'From the side, a line. End-on, a single point: bright from the front, dim from behind.',
  },
  isosceles: {
    label: 'Isosceles',
    n: 3,
    speed: 12,
    note: 'Two long sides and one very short one. From most angles it passes for a Line.',
  },
  triangle: {
    label: 'Triangle',
    n: 3,
    speed: 10,
    note: 'Three equal sides. Seen corner-first, its line fades quickly on both sides.',
  },
  square: { label: 'Square', n: 4, speed: 9, note: 'Four equal sides.' },
  pentagon: {
    label: 'Pentagon',
    n: 5,
    speed: 8,
    note: 'Five sides. Its corners fade into the fog more slowly than a Triangle’s.',
  },
  hexagon: {
    label: 'Hexagon',
    n: 6,
    speed: 7,
    note: 'Six sides. Seen side-on, one bright stretch with a dimmer one at each end.',
  },
  polygon: {
    label: 'Polygon',
    n: 10,
    speed: 6,
    note: 'Ten sides here. Give it enough of them and it is hard to tell from a Circle.',
  },
  circle: {
    label: 'Circle',
    n: 48,
    speed: 5,
    note: 'No corners. Brightest in the middle, dimming evenly towards both ends.',
  },
};
export const ORDER = Object.keys(KINDS);

/** A figure's outline round its own middle, facing along +x. Its eye is the first point. */
export function localShape(kind) {
  if (kind === 'isosceles')
    return [
      [5.5, 0],
      [-5.5, 0.4],
      [-5.5, -0.4],
    ];
  const n = KINDS[kind].n;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * TAU;
    pts.push([FIG * Math.cos(t), FIG * Math.sin(t)]);
  }
  return pts;
}

// A house is the five-sided one in the book's figure, its corners lettered
// O, F, B, A, R from the roof's point round by the east. North is up the page
// (-y here), where the rain comes from, so the roof points that way.
export const HOUSE_ANG = [-90, -18, 54, 126, 198].map((d) => d * D2R);
/** The doors: a narrow one in the east wall and a wide one in the west. */
export const DOOR = { east: 14, west: 24 };

function gapSeg(p, q, w) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const L = Math.hypot(dx, dy);
  const ux = dx / L;
  const uy = dy / L;
  const m = L / 2;
  return [
    [p, [p[0] + ux * (m - w / 2), p[1] + uy * (m - w / 2)]],
    [[p[0] + ux * (m + w / 2), p[1] + uy * (m + w / 2)], q],
  ];
}

/** A house's corners `P` and its `walls` (pairs of points). A sealed one has no doors. */
export function houseShape(x, y, r, sealed) {
  const P = HOUSE_ANG.map((t) => [x + r * Math.cos(t), y + r * Math.sin(t)]);
  const [O, F, B, A, Rr] = P;
  const walls = sealed
    ? [
        [O, F],
        [F, B],
        [B, A],
        [A, Rr],
        [Rr, O],
      ]
    : [
        [O, F],
        ...gapSeg(F, B, (DOOR.east * r) / HOUSE_R),
        [B, A],
        ...gapSeg(A, Rr, (DOOR.west * r) / HOUSE_R),
        [Rr, O],
      ];
  return { P, walls };
}

/** The nearest place to (x, y) where a whole house fits on the plane. */
export function houseSpot(x, y) {
  return [
    clamp(x, HOUSE_R + 2, W - HOUSE_R - 2),
    clamp(y, HOUSE_R + 2, H - HOUSE_R * 0.81 - 2),
  ];
}

/** Whether (px, py) is inside the convex outline `P`. */
export function inPoly(px, py, P) {
  let sign = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const c = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
    if (c !== 0) {
      if (!sign) sign = Math.sign(c);
      else if (Math.sign(c) !== sign) return false;
    }
  }
  return true;
}

/** The point of the stretch p–q nearest to (px, py). */
export function closest(px, py, p, q) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const L2 = dx * dx + dy * dy;
  const t = L2 ? clamp(((px - p[0]) * dx + (py - p[1]) * dy) / L2, 0, 1) : 0;
  return [p[0] + dx * t, p[1] + dy * t];
}

export function segDist(px, py, p, q) {
  const c = closest(px, py, p, q);
  return Math.hypot(px - c[0], py - c[1]);
}

/**
 * Keep something round, of radius `r`, out of every wall: `at` is moved
 * ({x, y}, in place) to the nearest spot that clears them. Says whether it
 * was touching one.
 */
export function pushFromWalls(at, houses, r) {
  let touched = false;
  for (const h of houses) {
    if (
      Math.abs(at.x - h.x) > HOUSE_R + r + 2 ||
      Math.abs(at.y - h.y) > HOUSE_R + r + 2
    )
      continue;
    for (const [p, q] of h.walls) {
      const c = closest(at.x, at.y, p, q);
      let dx = at.x - c[0];
      let dy = at.y - c[1];
      const d = Math.hypot(dx, dy);
      if (d >= r) continue;
      if (d < 1e-6) {
        dx = 0;
        dy = -1;
      } else {
        dx /= d;
        dy /= d;
      }
      at.x = c[0] + dx * r;
      at.y = c[1] + dy * r;
      touched = true;
    }
  }
  return touched;
}

/**
 * The Sphere in the plane. It is a ball of radius SPH_R whose middle is `z`
 * above the plane, so what Flatland sees of it is a circle that swells and
 * shrinks as it passes through, and nothing at all once it is clear.
 */
export function sectionRadius(z) {
  const d = Math.abs(z);
  return d < SPH_R ? Math.sqrt(SPH_R * SPH_R - d * d) : 0;
}
