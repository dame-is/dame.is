// The game, with no React in it: this owns the canvas, the clock and the
// pointer. A host hands it an element to draw in, lays its own interface over
// that (src/ui/Hud.jsx does), reads what to show from `getSnapshot()` and
// calls the methods below.
//
// There are two ways to be here. The levels climb one dimension at a time:
// Pointland, Lineland, Flatland, Spaceland, Thoughtland. Free roam is a small
// town of Flatland to look at from above, from inside one of its figures, or
// from Space as the Sphere. The rules both lean on are plain functions in
// src/sim, and have tests; everything drawn is drawn here.

import {
  TAU,
  D2R,
  W,
  H,
  FIG,
  COLL,
  WALL_R,
  SPH_R,
  HOUSE_R,
  FOV,
  EDGE,
  HS,
  KINDS,
  HOUSE_ANG,
  clamp,
  lerp,
  ease,
  easeOut,
  angDiff,
  mulberry32,
  localShape,
  houseShape,
  houseSpot,
  inPoly,
  segDist,
  pushFromWalls,
  sectionRadius,
} from './sim/geometry.js';
import { createSight, fogHalf } from './sim/sight.js';
import {
  LEVELS,
  IDENTITY,
  INTRO_PHASE,
  BUSY,
  OUT,
  BOX,
  SPHERE_QUOTE,
  levelCopy,
  levelTip,
  lineAt,
  insideBox,
  boxPush,
} from './sim/levels.js';
import {
  NEAR,
  sub,
  dot3,
  cross,
  norm,
  toCam,
  poly3,
  seg3,
  circ3,
  planePoint,
} from './view/projection.js';

/** Which key does what. Arrows and W A S D are the same thing. */
export const KEYMAP = Object.freeze({
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  KeyE: 'rise',
  PageUp: 'rise',
  KeyQ: 'sink',
  PageDown: 'sink',
  KeyR: 'ana',
  KeyF: 'kata',
});

export const VIEWS = Object.freeze(['above', 'inside', 'space']);

const SAVE_KEY = 'flatland';

/**
 * Where progress is kept: how far up you have been, and how you like the
 * game set. localStorage by default; a browser that refuses it keeps nothing.
 */
export function browserStorage(key = SAVE_KEY) {
  return {
    load() {
      try {
        return JSON.parse(localStorage.getItem(key)) || null;
      } catch {
        return null;
      }
    },
    save(state) {
      try {
        localStorage.setItem(key, JSON.stringify(state));
      } catch {
        // A private window, or storage switched off: play on without it.
      }
    },
  };
}

// The colours, if the stylesheet isn't there to give them (see flatland.css,
// where they are the --fl-* properties on .flatland).
const COLOURS = {
  bg: '#08090a',
  fg: '#e3e6e4',
  muted: '#9aa19d',
  rule: '#2c302e',
  world: '#0d0f10',
  ink: '#e3e6e4',
  house: '#747c78',
  fov: 'rgba(227,230,228,.07)',
  rain: '#4a514e',
  bandbg: '#08090a',
  bandfg: '#f5f7f5',
  sky1: '#050607',
  sky2: '#0d1011',
  sph1: '#1c3a55',
  sph2: '#a6cbe6',
};

const NARRATOR_NOTE =
  'The narrator of Abbott’s book. Four equal sides, like any other Square.';
const HOUSE_NOTE =
  'Five walls, with the roof pointing north, where the rain comes from, and a door on each side.';
const SCENES = [
  'Pointland: a single point of light, which is you. There is nowhere to move.',
  'Lineland: a short line in the middle, which is you, and a point of light on either side: the near ends of your two neighbours.',
  'Flatland: a single line of light, brighter where things are near.',
  'Spaceland: the plane seen from above as a sheet, with houses and figures drawn on it, and you as a cube above it.',
  'Thoughtland: the same scene, with you drawn as one cube inside another, and a closed box whose sides fade as you leave Space.',
];
const VIEW_SCENES = {
  above:
    'The town seen from above. Drag figures to move them; the strip at the top shows what the chosen figure sees.',
  inside:
    'What a Flatlander sees: a single line, brighter where things are near and dimmer where the fog takes them.',
  space:
    'The plane as a sheet seen from Space, with the Sphere passing through it.',
};
// how far the rotate handle stands off a chosen figure
const HANDLE = 17;

function hex(c) {
  c = (c || '').trim();
  if (c[0] !== '#' || c.length < 7) return [128, 128, 128];
  return [
    parseInt(c.slice(1, 3), 16),
    parseInt(c.slice(3, 5), 16),
    parseInt(c.slice(5, 7), 16),
  ];
}
const rgba = (a, al) => `rgba(${a[0]},${a[1]},${a[2]},${al})`;
const mixc = (a, b, t) =>
  `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;
const lerp3 = (a, b, t) => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

/**
 * Start the game in `host`, an element with a size. `storage` is where
 * progress is kept (see browserStorage; pass null to keep nothing).
 *
 * It starts in the levels, at the level last played. Returns the running
 * game: subscribe/getSnapshot for an interface to draw from, the things a
 * player can do, and destroy().
 */
export function createFlatland({ host, storage = browserStorage() } = {}) {
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TOUCH = matchMedia('(pointer: coarse)').matches;
  const DPR = Math.min(2, window.devicePixelRatio || 1);

  const cv = document.createElement('canvas');
  cv.className = 'flatland-canvas';
  cv.setAttribute('role', 'img');
  host.prepend(cv);
  const mctx = cv.getContext('2d');
  const focus = () => host.focus({ preventScroll: true });

  const saved = (storage && storage.load()) || {};
  let rng = mulberry32(1884);
  const R = () => rng();
  const sight = createSight();

  // ---------- colours, from the stylesheet ----------
  const TOK = {};
  function readTokens() {
    const cs = getComputedStyle(host);
    for (const n of Object.keys(COLOURS))
      TOK[n] = cs.getPropertyValue('--fl-' + n).trim() || COLOURS[n];
    for (const n of ['bg', 'bandbg', 'bandfg', 'sph1', 'sph2', 'world', 'ink'])
      TOK[n + 'RGB'] = hex(TOK[n]);
  }
  let fontName = null;
  function getFont() {
    if (!fontName) fontName = getComputedStyle(host).fontFamily;
    return fontName;
  }

  // ---------- the state ----------
  const S = {
    mode: 'levels',
    dir: 'point',
    figures: [],
    houses: [],
    nextId: 1,
    narrator: null,
    sel: null,
    lastViewer: null,
    entered: null,
    armed: null,
    drag: null,
    paused: false,
    halted: false,
    captions: saved.captions !== false,
    time: 0,
    fogV: 60,
    pullV: 15,
    rainOn: true,
    rainAcc: 0,
    drops: [],
    splashes: [],
    sphere: { on: false, x: W / 2, y: H / 2, z: 9, anim: null },
    view: { cx: W / 2, cy: H / 2, zoom: 1, rot: 0, squash: 1 },
    fogState: 'above',
    lift: null,
    // how much of the top and bottom of the canvas the interface covers
    inset: { top: 64, bottom: 150 },
    cam3: {
      tx: W / 2,
      ty: H / 2,
      tz: 0,
      az: -2.0,
      el: 0.62,
      dist: 150,
      pull: 0,
      eyeK: 0,
      eyeTarget: 0,
      eyeFig: null,
    },
    keys: {
      up: 0,
      down: 0,
      left: 0,
      right: 0,
      rise: 0,
      sink: 0,
      ana: 0,
      kata: 0,
    },
    stick: { x: 0, y: 0 },
    vals: new Float32Array(1200),
    dists: new Float32Array(1200),
    nRays: 0,
  };
  // where you are in the levels
  const J = {
    level: 0,
    reached: 0,
    phase: 'start',
    t: 0,
    pt: 0,
    idle: 0,
    open: 1,
    closing: null,
    swell: 1,
    fade: 0,
    say: '',
    said: '',
    goal: '',
    tip: '',
    introduced: false,
    canRise: false,
    ended: false,
    tries: 0,
    strain: 0,
    lx: 0,
    lv: 0,
    coast: 0,
    coastDir: 0,
    bumpW: false,
    bumpE: false,
    touching: 0,
    shake: 0,
    shakeSide: 0,
    dots: [0, 0],
    dist: [50, 50],
    player: null,
    sealed: null,
    voice: null,
    touched: new Set(),
    contact: 0,
    fly: null,
    box: null,
    boxFaces: new Set(),
    boxContact: 0,
    azTo: null,
  };
  // the words on screen: a level's name as you arrive, and a line that passes
  const words = { intro: null, introUntil: 0, cap: null, capUntil: 0 };
  let FREE = null;
  let lastView = VIEWS.includes(saved.view) ? saved.view : 'above';
  let stickHeld = false;
  let lastSphereText = '';

  const dur = (s) => (RM ? 0.01 : s);
  const behind = (p) => Math.atan2(Math.sin(p.a), -Math.cos(p.a)); // where a camera sits to look the way p is facing
  const axisX = () =>
    clamp((S.keys.right ? 1 : 0) - (S.keys.left ? 1 : 0) + S.stick.x, -1, 1);
  const axisY = () =>
    clamp((S.keys.up ? 1 : 0) - (S.keys.down ? 1 : 0) + S.stick.y, -1, 1);
  function zeroInput() {
    for (const k in S.keys) S.keys[k] = 0;
    S.stick.x = 0;
    S.stick.y = 0;
    stickHeld = false;
  }

  // ---------- what an interface is told ----------
  const listeners = new Set();
  let snapshot = null;
  let pending = false;
  function notify() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      snapshot = snap();
      for (const l of listeners) l();
    });
  }
  function save() {
    if (storage)
      storage.save({
        level: J.level,
        reached: J.reached,
        view: lastView,
        captions: S.captions,
      });
  }
  function viewName() {
    if (S.dir === 'spaceland') return 'space';
    if (S.lift) return S.lift.dir > 0 ? 'above' : 'inside';
    return S.fogState === 'above' ? 'above' : 'inside';
  }
  function lead() {
    const sel =
      S.sel && S.sel.type === 'fig' && alive(S.sel.ref) ? S.sel.ref : null;
    return sel || (alive(S.narrator) ? S.narrator : S.figures[0]) || null;
  }
  function selInfo() {
    const s = S.sel;
    if (!s || S.entered || S.lift) return null;
    if (s.type === 'fig') {
      if (!alive(s.ref)) return null;
      const f = s.ref;
      return {
        type: 'fig',
        kind: f.kind,
        title: f.name || KINDS[f.kind].label,
        note: f.name ? NARRATOR_NOTE : KINDS[f.kind].note,
        canEnter: true,
        remove: 'Remove',
      };
    }
    if (s.type === 'house')
      return {
        type: 'house',
        kind: 'house',
        title: 'House',
        note: HOUSE_NOTE,
        canEnter: false,
        remove: 'Remove',
      };
    return {
      type: 'sphere',
      kind: 'sphere',
      title: 'The Sphere',
      note: SPHERE_QUOTE,
      canEnter: false,
      remove: S.dir === 'spaceland' ? null : 'Send it away',
    };
  }
  function snap() {
    const lv = S.mode === 'levels';
    const busy = lv ? !!J.closing || BUSY.includes(J.phase) : !!S.lift;
    let move = 'none',
      vertical = false,
      fourth = false,
      look = false,
      out = null;
    if (lv) {
      if (!J.ended && !busy) {
        move = ['try', 'walk', 'turn', 'fly', 'fly'][J.level];
        vertical = J.level >= 3;
        fourth = J.level === 4;
        look = J.level >= 3;
      }
    } else if (S.dir === 'fog') {
      if (S.fogState === 'inside' && S.entered && !S.lift) {
        move = 'turn';
        out = 'Rise';
      }
    } else if (S.entered) {
      move = 'turn';
      out = 'Rise out';
    } else if (!S.cam3.eyeTarget && S.cam3.eyeK < 0.02) {
      move = 'fly';
      vertical = true;
      look = true;
    }
    const h = fogHalf(S.fogV),
      v = S.pullV,
      sp = S.sphere;
    return {
      mode: S.mode,
      touch: TOUCH,
      busy,
      level: J.level,
      reached: J.reached,
      levels: LEVELS,
      identity: IDENTITY,
      ended: lv && J.ended,
      view: lv ? null : viewName(),
      intro: lv ? words.intro : null,
      caption: words.cap
        ? { text: words.cap.text, kind: words.cap.kind }
        : null,
      goal: lv
        ? J.goal
        : S.armed
          ? `${TOUCH ? 'Tap' : 'Click'} the plane to place ${S.armed === 'house' ? 'a House' : youAre({ kind: S.armed })}.`
          : '',
      captions: S.captions,
      rise: lv
        ? {
            to: LEVELS[J.level + 1] || '',
            locked: !(J.canRise && !J.ended && !busy),
          }
        : null,
      down: lv
        ? {
            to: LEVELS[J.level - 1] || '',
            locked: J.level === 0 || !!J.closing,
          }
        : null,
      controls: { move, vertical, fourth, look },
      out,
      sel: lv ? null : selInfo(),
      armed: S.armed,
      conditions: {
        fog: S.fogV,
        pull: S.pullV,
        rain: S.rainOn,
        paused: S.paused,
        fogText: h
          ? `Lines dim by half every ${fmtLen(h)}`
          : 'None. Every line looks equally clear.',
        pullText:
          v === 0
            ? 'None'
            : v < 25
              ? 'Slight, as in temperate climates'
              : v < 60
                ? 'Noticeable'
                : 'Strong, as in the hotter South',
      },
      sphere: {
        on: sp.on,
        z: Math.round(sp.z * 10) / 10,
        text: sphereText(),
        fixed: S.dir === 'spaceland',
      },
    };
  }
  function describe() {
    cv.setAttribute(
      'aria-label',
      S.mode === 'levels' ? SCENES[J.level] : VIEW_SCENES[viewName()],
    );
  }
  function showCap(text, kind) {
    const from = Math.max(performance.now(), words.introUntil);
    words.cap = { text, kind };
    words.capUntil =
      kind === 'say' ? from + Math.max(4500, text.length * 75) : Infinity;
  }
  function tickWords(now) {
    if (words.intro && now > words.introUntil) {
      words.intro = null;
      notify();
    }
    if (words.cap && now > words.capUntil) {
      words.cap = null;
      notify();
    }
  }

  // ---------- the town ----------
  function makeFig(kind, x, y, a, name) {
    const f = {
      id: S.nextId++,
      kind,
      x,
      y,
      a,
      v: 0,
      turn: 0,
      wander: R() * 2,
      idle: 0,
      sway: R() * TAU,
      name: name || null,
      verts: [],
      eye: [x, y],
    };
    f.shape = kind === 'line' ? null : localShape(kind);
    updateVerts(f);
    return f;
  }
  function updateVerts(f) {
    const c = Math.cos(f.a),
      s = Math.sin(f.a);
    let loc;
    if (f.kind === 'line') {
      const sw = Math.sin(f.sway) * 0.28;
      loc = [
        [5.5, 0],
        [5.5 - 11 * Math.cos(sw), 11 * Math.sin(sw)],
      ];
    } else loc = f.shape;
    f.verts = loc.map(([lx, ly]) => [
      f.x + lx * c - ly * s,
      f.y + lx * s + ly * c,
    ]);
    f.eye = f.verts[0];
  }
  function houseGeom(h) {
    const g = houseShape(h.x, h.y, HOUSE_R, h.sealed);
    h.pts = g.P;
    h.walls = g.walls;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    h.doors = { east: mid(g.P[1], g.P[2]), west: mid(g.P[3], g.P[4]) };
  }
  function makeHouse(x, y, sealed) {
    const h = { id: S.nextId++, x, y, sealed: !!sealed };
    houseGeom(h);
    return h;
  }
  function freeSpot(avoid) {
    for (let t = 0; t < 400; t++) {
      const x = 30 + R() * (W - 60),
        y = 30 + R() * (H - 60);
      if (S.houses.some((h) => Math.hypot(x - h.x, y - h.y) < HOUSE_R + 10))
        continue;
      if (S.figures.some((f) => Math.hypot(x - f.x, y - f.y) < 18)) continue;
      if (avoid && avoid(x, y)) continue;
      return [x, y];
    }
    return null;
  }
  function seedWorld() {
    rng = mulberry32(1884);
    S.houses = [
      [100, 105],
      [255, 98],
      [415, 108],
      [170, 292],
      [335, 300],
      [505, 288],
    ].map(([x, y]) => makeHouse(x, y));
    S.figures = [];
    const narr = makeFig('square', 268, 196, 0, 'A Square');
    S.figures.push(
      narr,
      makeFig('triangle', 316, 188, Math.PI),
      makeFig('pentagon', 322, 210, Math.PI),
    );
    const plan = {
      line: 5,
      isosceles: 4,
      triangle: 1,
      square: 1,
      pentagon: 1,
      hexagon: 1,
      polygon: 1,
      circle: 1,
    };
    for (const [k, n] of Object.entries(plan))
      for (let i = 0; i < n; i++) {
        const p = freeSpot();
        if (p) S.figures.push(makeFig(k, p[0], p[1], R() * TAU));
      }
    S.narrator = narr;
  }
  function buildSegs() {
    sight.build(S.figures, S.houses);
  }
  function sectionR() {
    return S.sphere.on ? sectionRadius(S.sphere.z) : 0;
  }
  function cast(f, n, mode) {
    const sr = sectionR();
    sight.cast(
      {
        eye: f.eye,
        heading: f.a,
        self: f.id,
        half: fogHalf(S.fogV),
        sphere: sr > 0 ? { x: S.sphere.x, y: S.sphere.y, r: sr } : null,
        mode,
      },
      n,
      S.vals,
      S.dists,
    );
  }

  // ---------- motion ----------
  function blocked(px, py, self) {
    if (px < 6 || px > W - 6 || py < 6 || py > H - 6) return true;
    for (const h of S.houses) {
      if (Math.abs(px - h.x) > HOUSE_R + 8 || Math.abs(py - h.y) > HOUSE_R + 8)
        continue;
      for (const [p, q] of h.walls) if (segDist(px, py, p, q) < 7) return true;
    }
    for (const g of S.figures)
      if (g !== self && (px - g.x) ** 2 + (py - g.y) ** 2 < 110) return true;
    const sr = sectionR();
    return sr > 0 && Math.hypot(px - S.sphere.x, py - S.sphere.y) < sr + 6;
  }
  function ai(f, dt) {
    const k = KINDS[f.kind];
    f.wander -= dt;
    if (f.wander <= 0) {
      f.turn = (R() * 2 - 1) * 0.8;
      f.wander = 1.2 + R() * 3;
      if (R() < 0.18) f.idle = 1 + R() * 3;
    }
    let tv = k.speed;
    if (f.idle > 0) {
      f.idle -= dt;
      tv = 0;
    }
    let steer = f.turn;
    const bl = blocked(
      f.x + Math.cos(f.a - 0.45) * 15,
      f.y + Math.sin(f.a - 0.45) * 15,
      f,
    );
    const br = blocked(
      f.x + Math.cos(f.a + 0.45) * 15,
      f.y + Math.sin(f.a + 0.45) * 15,
      f,
    );
    if (bl && br) {
      steer += 3.2;
      tv *= 0.4;
    } else if (bl) steer += 2.6;
    else if (br) steer -= 2.6;
    const m = 26;
    if (f.x < m || f.x > W - m || f.y < m || f.y > H - m)
      steer += angDiff(Math.atan2(H / 2 - f.y, W / 2 - f.x), f.a) * 1.5;
    f.v += (tv - f.v) * Math.min(1, dt * 2);
    f.a += steer * dt;
    f.x += Math.cos(f.a) * f.v * dt;
    f.y += Math.sin(f.a) * f.v * dt;
  }
  function drive(f, dt) {
    const turn = axisX(),
      fw = axisY();
    f.a += turn * 2.0 * dt;
    const tv = fw > 0 ? 18 * fw : 8 * fw;
    f.v += (tv - f.v) * Math.min(1, dt * 6);
    f.x += Math.cos(f.a) * f.v * dt;
    f.y += Math.sin(f.a) * f.v * dt;
  }
  function collide() {
    const F = S.figures,
      n = F.length,
      held = S.drag && S.drag.type === 'move' ? S.drag.ref : null;
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const a = F[i],
          b = F[j],
          dx = b.x - a.x,
          dy = b.y - a.y,
          d2 = dx * dx + dy * dy,
          min = COLL * 2;
        if (d2 < min * min && d2 > 1e-6) {
          const d = Math.sqrt(d2),
            p = (min - d) / d;
          const wa = a === held ? 0 : b === held ? 1 : 0.5,
            wb = a === held ? 1 : b === held ? 0 : 0.5;
          a.x -= dx * p * wa;
          a.y -= dy * p * wa;
          b.x += dx * p * wb;
          b.y += dy * p * wb;
        }
      }
    const sr = sectionR(),
      sp = S.sphere;
    for (const f of F) {
      if (f === held) continue;
      pushFromWalls(f, S.houses, WALL_R);
      if (sr > 0) {
        let dx = f.x - sp.x,
          dy = f.y - sp.y;
        const d = Math.hypot(dx, dy),
          min = sr + WALL_R;
        if (d < min) {
          if (d < 1e-6) {
            dx = Math.cos(f.a);
            dy = Math.sin(f.a);
          } else {
            dx /= d;
            dy /= d;
          }
          f.x = sp.x + dx * min;
          f.y = sp.y + dy * min;
        }
      }
      f.x = clamp(f.x, COLL, W - COLL);
      f.y = clamp(f.y, COLL, H - COLL);
    }
  }
  function vCross(x, ya, yb, p, q) {
    const x1 = p[0],
      y1 = p[1],
      x2 = q[0],
      y2 = q[1];
    if (x1 === x2 || x < Math.min(x1, x2) || x > Math.max(x1, x2)) return null;
    const y = y1 + ((x - x1) / (x2 - x1)) * (y2 - y1);
    return y >= ya && y <= yb ? y : null;
  }
  function stepRain(dt) {
    const ph = S.time % 40,
      raining = S.rainOn && ph > 2 && ph < 16;
    if (raining) {
      S.rainAcc += dt * 90;
      while (S.rainAcc > 1) {
        S.rainAcc--;
        S.drops.push({ x: Math.random() * W, y: -4 });
      }
    }
    const v = 150 * dt,
      keep = [],
      sr = sectionR(),
      sp = S.sphere;
    for (const d of S.drops) {
      const ya = d.y,
        yb = d.y + v;
      let hit = null;
      for (const h of S.houses) {
        if (Math.abs(d.x - h.x) > HOUSE_R) continue;
        for (const [p, q] of h.walls) {
          const y = vCross(d.x, ya, yb, p, q);
          if (y !== null && (hit === null || y < hit)) hit = y;
        }
      }
      for (const f of S.figures) {
        const dx = d.x - f.x;
        if (Math.abs(dx) < COLL) {
          const top = f.y - Math.sqrt(COLL * COLL - dx * dx);
          if (top >= ya && top <= yb && (hit === null || top < hit)) hit = top;
        }
      }
      if (sr > 0) {
        const dx = d.x - sp.x;
        if (Math.abs(dx) < sr) {
          const top = sp.y - Math.sqrt(sr * sr - dx * dx);
          if (top >= ya && top <= yb && (hit === null || top < hit)) hit = top;
        }
      }
      if (hit !== null) {
        S.splashes.push({ x: d.x, y: hit, t: 0 });
        continue;
      }
      d.y = yb;
      if (d.y < H + 6) keep.push(d);
    }
    S.drops = keep;
    S.splashes = S.splashes.filter((s) => (s.t += dt) < 0.35);
  }
  function step(dt) {
    S.time += dt;
    const sp = S.sphere;
    if (sp.anim) {
      sp.anim.t += dt;
      const k = Math.min(1, sp.anim.t / sp.anim.dur);
      sp.z = lerp(sp.anim.from, sp.anim.to, ease(k));
      if (k >= 1) sp.anim = null;
      sphereMoved();
    }
    stepRain(dt);
    const pull = (S.pullV / 100) * 6,
      held = S.drag && S.drag.type === 'move' ? S.drag.ref : null;
    for (const f of S.figures) {
      if (f === held || f.frozen) continue;
      if (f === S.entered) drive(f, dt);
      else ai(f, dt);
      f.y += pull * dt;
      if (f.kind === 'line') f.sway += dt * (f.v > 1 ? 4 : 2.4);
    }
    collide();
    for (const f of S.figures) updateVerts(f);
  }

  // ---------- the plane from above ----------
  function fitCanvas(c) {
    const pw = Math.max(1, Math.round(c.clientWidth * DPR)),
      ph = Math.max(1, Math.round(c.clientHeight * DPR));
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
    }
  }
  function fitScale(cw, ch) {
    return Math.min(cw / (W + 24), ch / (H + 24));
  }
  const viewMid = (ch) => (S.inset.top + ch - S.inset.bottom) / 2;
  // The map keeps clear of the interface, and of the strip of sight above it.
  function mapFrame(cw, ch) {
    const top = S.inset.top + 68,
      bottom = S.inset.bottom + 10;
    return { x: 0, y: top, w: cw, h: Math.max(100, ch - top - bottom) };
  }
  function mapX() {
    const cw = cv.clientWidth,
      ch = cv.clientHeight,
      v = S.view,
      fr = mapFrame(cw, ch);
    let ox = fr.x + fr.w / 2,
      oy = fr.y + fr.h / 2;
    if (S.lift) {
      const k2 = S.lift.k2 || 0;
      ox = lerp(cw / 2, ox, k2);
      oy = lerp(bandRect(cw, ch).cy, oy, k2);
    }
    return {
      cw,
      ch,
      ox,
      oy,
      fw: fr.w,
      fh: fr.h,
      s: fitScale(fr.w, fr.h) * v.zoom,
      rot: v.rot,
      squash: v.squash,
      cx: v.cx,
      cy: v.cy,
    };
  }
  function applyMap(ctx, X) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.translate(X.ox, X.oy);
    ctx.scale(1, X.squash);
    ctx.rotate(X.rot);
    ctx.scale(X.s, X.s);
    ctx.translate(-X.cx, -X.cy);
  }
  function w2s(X, x, y) {
    const dx = (x - X.cx) * X.s,
      dy = (y - X.cy) * X.s,
      c = Math.cos(X.rot),
      s = Math.sin(X.rot);
    return [X.ox + dx * c - dy * s, X.oy + (dx * s + dy * c) * X.squash];
  }
  function s2w(X, sx, sy) {
    const rx = sx - X.ox,
      ry = (sy - X.oy) / Math.max(X.squash, 1e-4),
      c = Math.cos(-X.rot),
      s = Math.sin(-X.rot);
    return [X.cx + (rx * c - ry * s) / X.s, X.cy + (rx * s + ry * c) / X.s];
  }
  function clampView() {
    const X = mapX(),
      v = S.view,
      s = X.s;
    const hw = X.fw / (2 * s),
      hh = X.fh / (2 * s);
    v.cx = hw >= W / 2 + 12 ? W / 2 : clamp(v.cx, hw - 12, W - hw + 12);
    v.cy = hh >= H / 2 + 12 ? H / 2 : clamp(v.cy, hh - 12, H - hh + 12);
  }
  function alive(f) {
    return f && S.figures.includes(f);
  }
  const bandCv = document.createElement('canvas');
  bandCv.height = 1;
  const bctx = bandCv.getContext('2d');
  let bandImg = null;
  function drawBand(ctx, x, y, w, h, n, bg, fg) {
    if (!n) return;
    if (bandCv.width !== n || !bandImg) {
      bandCv.width = n;
      bandImg = bctx.createImageData(n, 1);
    }
    const d = bandImg.data,
      vals = S.vals;
    for (let i = 0; i < n; i++) {
      const v = Math.pow(vals[i], 0.85),
        o = i * 4;
      d[o] = bg[0] + (fg[0] - bg[0]) * v;
      d[o + 1] = bg[1] + (fg[1] - bg[1]) * v;
      d[o + 2] = bg[2] + (fg[2] - bg[2]) * v;
      d[o + 3] = 255;
    }
    bctx.putImageData(bandImg, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bandCv, 0, 0, n, 1, x, y, w, h);
  }
  function figPath(ctx, f) {
    const V = f.verts;
    ctx.beginPath();
    ctx.moveTo(V[0][0], V[0][1]);
    for (let i = 1; i < V.length; i++) ctx.lineTo(V[i][0], V[i][1]);
    if (f.kind !== 'line') ctx.closePath();
  }
  function drawMap(ctx, X, opt) {
    const T = TOK,
      px = 1 / X.s;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, X.cw, X.ch);
    applyMap(ctx, X);
    ctx.fillStyle = T.world;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = T.rule;
    ctx.lineWidth = px;
    ctx.strokeRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (opt.viewer && S.nRays) {
      const f = opt.viewer,
        n = S.nRays,
        half = fogHalf(),
        cap = half ? half * 4.3 : 900;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(f.eye[0], f.eye[1]);
      const stepI = Math.max(1, Math.floor(n / 160));
      for (let i = 0; i < n; i += stepI) ray(i);
      ray(n - 1);
      function ray(i) {
        const a = f.a + ((((i + 0.5) / n) * 2 - 1) * FOV) / 2,
          d = Math.min(S.dists[i], cap);
        ctx.lineTo(f.eye[0] + Math.cos(a) * d, f.eye[1] + Math.sin(a) * d);
      }
      ctx.closePath();
      ctx.fillStyle = T.fov;
      ctx.fill();
      ctx.restore();
    }
    if (S.drops.length) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.strokeStyle = T.rain;
      ctx.lineWidth = 1.1 * px;
      ctx.beginPath();
      for (const d of S.drops) {
        ctx.moveTo(d.x, d.y - 5);
        ctx.lineTo(d.x, d.y);
      }
      ctx.stroke();
      for (const s of S.splashes) {
        ctx.globalAlpha = 1 - s.t / 0.35;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 0.5 + s.t * 6, Math.PI, TAU);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }
    ctx.strokeStyle = T.house;
    ctx.lineWidth = 1.8 * px;
    ctx.beginPath();
    for (const h of S.houses)
      for (const [p, q] of h.walls) {
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(q[0], q[1]);
      }
    ctx.stroke();
    const sp = S.sphere,
      sr = sectionR();
    if (sp.on) {
      ctx.setLineDash([3 * px, 3 * px]);
      ctx.strokeStyle = T.muted;
      ctx.lineWidth = px;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, SPH_R, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
      if (sr > 0) {
        ctx.strokeStyle = T.ink;
        ctx.lineWidth = 1.6 * px;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sr, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = T.ink;
    ctx.fillStyle = T.ink;
    const dot = Math.max(0.8, 1.7 * px);
    for (const f of S.figures) {
      ctx.lineWidth = (f.kind === 'line' ? 1.9 : 1.5) * px;
      figPath(ctx, f);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(f.eye[0], f.eye[1], dot, 0, TAU);
      ctx.fill();
    }
    const sel = S.sel;
    if (sel && X.squash > 0.98) {
      ctx.strokeStyle = T.fg;
      ctx.lineWidth = px;
      ctx.setLineDash([3 * px, 3 * px]);
      if (sel.type === 'fig' && alive(sel.ref)) {
        const f = sel.ref;
        ctx.beginPath();
        ctx.arc(f.x, f.y, 10, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
        const hx = f.x + Math.cos(f.a) * HANDLE,
          hy = f.y + Math.sin(f.a) * HANDLE;
        ctx.beginPath();
        ctx.moveTo(f.x + Math.cos(f.a) * 10, f.y + Math.sin(f.a) * 10);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hx, hy, Math.max(2.2, 4 * px), 0, TAU);
        ctx.fillStyle = T.world;
        ctx.fill();
        ctx.stroke();
      } else if (sel.type === 'house' && S.houses.includes(sel.ref)) {
        const h = sel.ref,
          g = houseShape(h.x, h.y, HOUSE_R + 5);
        ctx.beginPath();
        g.P.forEach((p, i) =>
          i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]),
        );
        ctx.closePath();
        ctx.stroke();
      } else if (sel.type === 'sphere' && sp.on) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, SPH_R + 4, 0, TAU);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    // words, in screen space
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.font = '14px ' + getFont();
    ctx.fillStyle = T.muted;
    ctx.textBaseline = 'middle';
    if (Math.abs(X.rot) < 0.01 && X.squash > 0.98) {
      const n = w2s(X, W / 2, 0);
      ctx.textAlign = 'center';
      ctx.fillText('North', n[0], Math.max(10, n[1] - 9));
      if (sel && sel.type === 'house' && S.houses.includes(sel.ref)) {
        const h = sel.ref,
          names = ['O', 'F', 'B', 'A', 'R'];
        h.pts.forEach((p, i) => {
          const t = HOUSE_ANG[i],
            q = w2s(X, p[0] + Math.cos(t) * 9, p[1] + Math.sin(t) * 9);
          ctx.fillText(names[i], q[0], q[1]);
        });
        if (!h.sealed) {
          const m = w2s(X, h.doors.west[0] - 8, h.doors.west[1]),
            wd = w2s(X, h.doors.east[0] + 8, h.doors.east[1]);
          ctx.textAlign = 'right';
          ctx.fillText('Wide door', m[0], m[1]);
          ctx.textAlign = 'left';
          ctx.fillText('Narrow door', wd[0], wd[1]);
        }
      }
      if (sp.on) {
        const q = w2s(X, sp.x + SPH_R + 3, sp.y);
        ctx.textAlign = 'left';
        ctx.fillText('the Sphere', q[0], q[1]);
      }
    }
  }
  // What the chosen figure sees, as a strip across the top of the map.
  function drawStrip(viewer) {
    const cw = cv.clientWidth,
      x = 16,
      w = cw - 32,
      y = S.inset.top + 10,
      h = 30,
      ctx = mctx;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = TOK.world;
    ctx.fillRect(x, y, w, h);
    if (viewer && S.nRays)
      drawBand(ctx, x, y, w, h, S.nRays, TOK.worldRGB, TOK.bandfgRGB);
    ctx.strokeStyle = TOK.rule;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.fillStyle = TOK.muted;
    ctx.fillRect(Math.round(x + w / 2) - 0.5, y, 1, 5);
    ctx.fillRect(Math.round(x + w / 2) - 0.5, y + h - 5, 1, 5);
    ctx.font = '14px ' + getFont();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      viewer
        ? `What ${thisName(viewer)} sees`
        : 'Choose a figure to see what it sees.',
      x,
      y + h + 13,
    );
  }
  // Where the line of sight sits: between the interface's top and bottom, in the middle if there is room.
  function bandRect(cw, ch) {
    const top = S.inset.top + 18,
      bottom = ch - S.inset.bottom - 18;
    const bh = Math.round(Math.min(ch * 0.42, Math.max(110, bottom - top)));
    const cy = Math.round(
      Math.max(top + bh / 2, Math.min(ch / 2, bottom - bh / 2)),
    );
    return { y0: cy - Math.round(bh / 2), bh, cy };
  }
  const fbCv = document.createElement('canvas');
  fbCv.height = 64;
  const fbx = fbCv.getContext('2d');
  let fbMask = null;
  function fogBand(ctx, cw, ch, viewer, alpha, swell = 1, at = null) {
    const n = S.nRays;
    if (alpha <= 0.002 || !viewer || !n) return;
    if (bandCv.width !== n || !bandImg) {
      bandCv.width = n;
      bandImg = bctx.createImageData(n, 1);
    }
    const d = bandImg.data,
      vals = S.vals,
      fg = TOK.bandfgRGB;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      d[o] = fg[0];
      d[o + 1] = fg[1];
      d[o + 2] = fg[2];
      d[o + 3] = 255 * Math.pow(vals[i], 0.85);
    }
    bctx.putImageData(bandImg, 0, 0);
    if (fbCv.width !== n) fbCv.width = n;
    fbx.globalCompositeOperation = 'copy';
    fbx.imageSmoothingEnabled = true;
    fbx.drawImage(bandCv, 0, 0, n, 1, 0, 0, n, 64);
    if (!fbMask) {
      fbMask = fbx.createLinearGradient(0, 0, 0, 64);
      for (const [t, a] of [
        [0, 0],
        [0.225, 0.45],
        [0.5, 1],
        [0.775, 0.45],
        [1, 0],
      ])
        fbMask.addColorStop(t, `rgba(0,0,0,${a})`);
    }
    fbx.globalCompositeOperation = 'destination-in';
    fbx.fillStyle = fbMask;
    fbx.fillRect(0, 0, n, 64);
    const r = bandRect(cw, ch),
      hgt = lerp(7, r.bh, ease(clamp(swell, 0, 1))); // swell 0 is the bare line
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = alpha;
    ctx.drawImage(
      fbCv,
      0,
      0,
      n,
      64,
      0,
      (at == null ? r.cy : at) - hgt / 2,
      cw,
      hgt,
    );
    ctx.globalAlpha = 1;
  }
  function drawFogDir(viewer) {
    const cw = cv.clientWidth,
      ch = cv.clientHeight;
    if (S.fogState === 'inside' && !S.lift) {
      mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      mctx.fillStyle = TOK.bg;
      mctx.fillRect(0, 0, cw, ch);
      fogBand(mctx, cw, ch, viewer, 1);
      return;
    }
    drawMap(mctx, mapX(), { viewer: S.lift ? null : viewer });
    if (S.lift)
      fogBand(mctx, cw, ch, viewer, 1 - clamp(S.view.squash * 6, 0, 1));
    else drawStrip(viewer);
  }

  // ---------- the plane from Space ----------
  let CAM = null;
  function camera3() {
    const cw = cv.clientWidth,
      ch = cv.clientHeight,
      c = S.cam3;
    const T0 = [c.tx, -c.ty, c.tz || 0],
      ce = Math.cos(c.el);
    const dist = c.dist * (1 + (c.pull || 0));
    let P = [
      T0[0] + dist * ce * Math.cos(c.az),
      T0[1] + dist * ce * Math.sin(c.az),
      T0[2] + dist * Math.sin(c.el),
    ];
    let Tg = T0,
      fov = 55 * D2R;
    const k = ease(c.eyeK),
      f = alive(c.eyeFig) ? c.eyeFig : null;
    if (k > 0 && f) {
      const e = f.eye,
        ca = Math.cos(f.a),
        sa = Math.sin(f.a);
      const Pe = [e[0] - ca * 0.4, -(e[1] - sa * 0.4), 0.6],
        Te = [e[0] + ca * 200, -(e[1] + sa * 200), 0.6];
      // leaving the eye, the camera goes up before it draws back
      const u = 1 - k,
        uh = Math.pow(u, 1.7),
        uv = 1 - Math.pow(1 - u, 1.7);
      P = [lerp(Pe[0], P[0], uh), lerp(Pe[1], P[1], uh), lerp(Pe[2], P[2], uv)];
      Tg = lerp3(Te, T0, u);
      fov = lerp(FOV, 55 * D2R, u);
    }
    const fw = norm(sub(Tg, P));
    let r = cross(fw, [0, 0, 1]);
    if (Math.hypot(r[0], r[1], r[2]) < 1e-6) r = [1, 0, 0];
    r = norm(r);
    const u = cross(r, fw);
    CAM = {
      P,
      fw,
      r,
      u,
      F: cw / 2 / Math.tan(fov / 2),
      cw,
      ch,
      cx: cw / 2,
      cy: lerp(
        viewMid(ch),
        S.mode === 'levels' ? bandRect(cw, ch).cy : viewMid(ch),
        k,
      ),
      k,
      fig: f,
    };
    return CAM;
  }
  const plane = (sx, sy) => (CAM ? planePoint(CAM, sx, sy) : null);
  function drawSlices(ctx, C, list) {
    for (const s of list) {
      ctx.beginPath();
      if (!circ3(ctx, C, S.sphere.x, S.sphere.y, s.z, s.r, 36)) continue;
      ctx.fillStyle = mixc(
        TOK.sph1RGB,
        TOK.sph2RGB,
        0.12 + (0.88 * (s.zl / SPH_R + 1)) / 2,
      );
      ctx.fill();
      ctx.strokeStyle = rgba(TOK.sph1RGB, 0.3);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  function draw3D(C, viewer) {
    const ctx = mctx,
      T = TOK,
      sp = S.sphere;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, C.ch);
    g.addColorStop(0, T.sky1);
    g.addColorStop(1, T.sky2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, C.cw, C.ch);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // the Sphere as Abbott's Stranger describes himself: "an infinite number of Circles … one placed on the top of the other"
    let slices = [];
    if (sp.on) {
      const N = 18;
      for (let i = 0; i < N; i++) {
        const zl = -SPH_R + (i + 0.5) * ((2 * SPH_R) / N);
        slices.push({
          z: sp.z + zl,
          zl,
          r: Math.sqrt(SPH_R * SPH_R - zl * zl),
        });
      }
      slices.sort((a, b) => Math.abs(b.z - C.P[2]) - Math.abs(a.z - C.P[2]));
    }
    drawSlices(
      ctx,
      C,
      slices.filter((s) => s.z < 0),
    );
    ctx.beginPath();
    if (
      poly3(ctx, C, [
        [0, 0, 0],
        [W, 0, 0],
        [W, -H, 0],
        [0, -H, 0],
      ])
    ) {
      ctx.globalAlpha = 0.86;
      ctx.fillStyle = T.world;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = T.rule;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (S.drops.length) {
      ctx.strokeStyle = T.rain;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const d of S.drops)
        seg3(ctx, C, [d.x, -(d.y - 5), 0], [d.x, -d.y, 0]);
      ctx.stroke();
    }
    ctx.strokeStyle = T.house;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const h of S.houses)
      for (const [p, q] of h.walls)
        seg3(ctx, C, [p[0], -p[1], 0], [q[0], -q[1], 0]);
    ctx.stroke();
    ctx.strokeStyle = T.ink;
    ctx.lineWidth = 1.5;
    for (const f of S.figures) {
      if (C.k > 0.85 && f === C.fig) continue;
      ctx.beginPath();
      const V = f.verts;
      if (f.kind === 'line')
        seg3(ctx, C, [V[0][0], -V[0][1], 0], [V[1][0], -V[1][1], 0]);
      else
        poly3(
          ctx,
          C,
          V.map((p) => [p[0], -p[1], 0]),
        );
      ctx.stroke();
    }
    const sr = sectionR();
    if (sr > 0) {
      ctx.beginPath();
      if (circ3(ctx, C, sp.x, sp.y, 0, sr, 48)) {
        ctx.strokeStyle = T.ink;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    const sel = S.sel;
    if (sel && C.k < 0.3) {
      ctx.strokeStyle = T.fg;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      if (sel.type === 'fig' && alive(sel.ref)) {
        const f = sel.ref;
        circ3(ctx, C, f.x, f.y, 0, 10);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        seg3(
          ctx,
          C,
          [f.x + Math.cos(f.a) * 10, -(f.y + Math.sin(f.a) * 10), 0],
          [f.x + Math.cos(f.a) * HANDLE, -(f.y + Math.sin(f.a) * HANDLE), 0],
        );
        ctx.stroke();
        const hp = toScreen(
          f.x + Math.cos(f.a) * HANDLE,
          f.y + Math.sin(f.a) * HANDLE,
        );
        if (hp) {
          ctx.beginPath();
          ctx.arc(hp[0], hp[1], 4.5, 0, TAU);
          ctx.fillStyle = T.world;
          ctx.fill();
          ctx.stroke();
        }
      } else if (sel.type === 'house' && S.houses.includes(sel.ref)) {
        const h = sel.ref;
        poly3(
          ctx,
          C,
          houseShape(h.x, h.y, HOUSE_R + 5).P.map((p) => [p[0], -p[1], 0]),
        );
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    drawSlices(
      ctx,
      C,
      slices.filter((s) => s.z >= 0),
    );
    if (S.mode === 'levels') {
      drawLevel3D(ctx, C);
      drawTags3D(ctx, C);
      // At eye level the plane is edge-on, which is the line you were seeing all along. So the line stays while
      // the camera starts to rise, and the plane opens out from under it.
      const still = J.phase === 'collapse' || J.phase === 'swellup';
      if (C.k > 0.001 || still) {
        const hide = still ? 1 : clamp((C.k - 0.9) / 0.1, 0, 1);
        if (hide > 0) {
          ctx.globalAlpha = hide;
          ctx.fillStyle = T.bg;
          ctx.fillRect(0, 0, C.cw, C.ch);
          ctx.globalAlpha = 1;
        }
        // the line rides the plane's horizon as the camera tips down, and is gone before the plane is fully open
        const d = norm([C.fw[0], C.fw[1], 0]),
          den = dot3(d, C.fw);
        fogBand(
          ctx,
          C.cw,
          C.ch,
          viewer,
          clamp((C.k - 0.7) / 0.22, 0, 1),
          J.swell,
          den > 0.05 ? C.cy - (C.F * dot3(d, C.u)) / den : C.cy,
        );
      }
      return;
    }
    if (viewer && C.k > 0.6) {
      const a = ease(clamp((C.k - 0.6) / 0.4, 0, 1)),
        bh = Math.round(C.ch * 0.28),
        y0 = Math.round(C.cy - bh / 2);
      ctx.globalAlpha = a;
      drawBand(ctx, 0, y0, C.cw, bh, S.nRays, TOK.bandbgRGB, TOK.bandfgRGB);
      ctx.fillStyle = T.rule;
      ctx.fillRect(0, y0 - 1, C.cw, 1);
      ctx.fillRect(0, y0 + bh, C.cw, 1);
      ctx.globalAlpha = 1;
    }
  }

  // ---------- pointing ----------
  function toWorld(sx, sy) {
    return S.dir === 'spaceland' ? plane(sx, sy) : s2w(mapX(), sx, sy);
  }
  function toScreen(x, y) {
    if (S.dir !== 'spaceland') return w2s(mapX(), x, y);
    const C = CAM;
    if (!C) return null;
    const q = toCam(C, [x, -y, 0]);
    if (q[2] < NEAR) return null;
    return [C.cx + (C.F * q[0]) / q[2], C.cy - (C.F * q[1]) / q[2]];
  }
  function imode() {
    if (S.halted) return 'none';
    if (S.mode === 'levels')
      return J.closing || J.open < 1 || BUSY.includes(J.phase)
        ? 'none'
        : J.level === 2
          ? 'turn'
          : J.level >= 3
            ? 'look'
            : 'none';
    if (S.dir === 'fog')
      return S.lift ? 'none' : S.fogState === 'inside' ? 'turn' : 'map';
    if (S.cam3.eyeTarget || S.cam3.eyeK > 0.02)
      return S.entered ? 'turn' : 'none';
    return '3d';
  }
  function hitTest(sx, sy) {
    if (S.sel && S.sel.type === 'fig' && alive(S.sel.ref)) {
      const f = S.sel.ref,
        hp = toScreen(
          f.x + Math.cos(f.a) * HANDLE,
          f.y + Math.sin(f.a) * HANDLE,
        );
      if (hp && Math.hypot(hp[0] - sx, hp[1] - sy) < 16)
        return { type: 'rotate', ref: f };
    }
    let best = null,
      bd = 1e9;
    for (const f of S.figures) {
      const c = toScreen(f.x, f.y);
      if (!c) continue;
      const e = toScreen(f.x + FIG, f.y),
        rr = e ? Math.hypot(e[0] - c[0], e[1] - c[1]) : 8,
        d = Math.hypot(c[0] - sx, c[1] - sy);
      if (d < Math.max(rr + 5, 15) && d < bd) {
        bd = d;
        best = { type: 'fig', ref: f };
      }
    }
    if (best) return best;
    if (imode() === 'map' && S.sphere.on) {
      const c = toScreen(S.sphere.x, S.sphere.y),
        e = toScreen(S.sphere.x + SPH_R, S.sphere.y);
      if (
        Math.hypot(c[0] - sx, c[1] - sy) <
        Math.max(Math.hypot(e[0] - c[0], e[1] - c[1]), 15)
      )
        return { type: 'sphere', ref: S.sphere };
    }
    const w = toWorld(sx, sy);
    if (!w) return null;
    for (let i = S.houses.length - 1; i >= 0; i--)
      if (inPoly(w[0], w[1], S.houses[i].pts))
        return { type: 'house', ref: S.houses[i] };
    return null;
  }
  const ptrs = new Map();
  function local(e) {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  cv.addEventListener('pointerdown', (e) => {
    const [sx, sy] = local(e);
    ptrs.set(e.pointerId, { x: sx, y: sy });
    try {
      cv.setPointerCapture(e.pointerId);
    } catch {
      // an old browser without pointer capture: the drag still works over the canvas
    }
    const m = imode();
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      S.drag = {
        type: 'pinch',
        d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        z0: S.view.zoom,
        dist0: S.cam3.dist,
      };
      return;
    }
    if (ptrs.size > 2 || m === 'none') return;
    if (m === 'turn') {
      S.drag = { type: 'turn', lx: sx };
      return;
    }
    if (m === 'look') {
      J.azTo = null;
      S.drag = { type: 'orbit', lx: sx, ly: sy, moved: 99 };
      return;
    }
    if (S.armed) {
      const w = toWorld(sx, sy);
      if (w) place(S.armed, w);
      setArmed(null);
      return;
    }
    const h = hitTest(sx, sy);
    if (!h) {
      S.drag = { type: m === '3d' ? 'orbit' : 'pan', lx: sx, ly: sy, moved: 0 };
      return;
    }
    if (h.type === 'rotate') {
      S.drag = { type: 'rotate', ref: h.ref };
      return;
    }
    select(h);
    const w = toWorld(sx, sy) || [h.ref.x, h.ref.y];
    S.drag = {
      type: 'move',
      kind: h.type,
      ref: h.ref,
      ox: h.ref.x - w[0],
      oy: h.ref.y - w[1],
    };
    cv.style.cursor = 'grabbing';
  });
  cv.addEventListener('pointermove', (e) => {
    const [sx, sy] = local(e);
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: sx, y: sy });
    const d = S.drag;
    if (!d) {
      if (e.pointerType === 'mouse') {
        const m = imode();
        cv.style.cursor = S.armed
          ? 'crosshair'
          : (m === 'map' || m === '3d') && hitTest(sx, sy)
            ? 'grab'
            : m === 'turn'
              ? 'ew-resize'
              : 'default';
      }
      return;
    }
    if (d.type === 'pinch') {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()],
        dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const im = imode();
      if (im === '3d' || im === 'look')
        S.cam3.dist = clamp((d.dist0 * d.d0) / dist, 20, 700);
      else if (im === 'map')
        zoomAt(
          (a.x + b.x) / 2,
          (a.y + b.y) / 2,
          (d.z0 * dist) / d.d0 / S.view.zoom,
        );
      return;
    }
    if (d.type === 'turn') {
      if (S.entered) {
        S.entered.a += (sx - d.lx) * 0.006;
        updateVerts(S.entered);
      }
      d.lx = sx;
      return;
    }
    if (d.type === 'pan') {
      const s = mapX().s;
      S.view.cx -= (sx - d.lx) / s;
      S.view.cy -= (sy - d.ly) / s;
      d.moved += Math.abs(sx - d.lx) + Math.abs(sy - d.ly);
      d.lx = sx;
      d.ly = sy;
      clampView();
      return;
    }
    if (d.type === 'orbit') {
      S.cam3.az -= (sx - d.lx) * 0.008;
      S.cam3.el = clamp(S.cam3.el + (sy - d.ly) * 0.006, 0.012, 1.45);
      d.moved += Math.abs(sx - d.lx) + Math.abs(sy - d.ly);
      d.lx = sx;
      d.ly = sy;
      return;
    }
    const w = toWorld(sx, sy);
    if (!w) return;
    if (d.type === 'move') {
      const r = d.ref;
      r.x = clamp(w[0] + d.ox, 0, W);
      r.y = clamp(w[1] + d.oy, 0, H);
      if (d.kind === 'house') {
        [r.x, r.y] = houseSpot(r.x, r.y);
        houseGeom(r);
      } else if (d.kind === 'fig') updateVerts(r);
    } else if (d.type === 'rotate') {
      d.ref.a = Math.atan2(w[1] - d.ref.y, w[0] - d.ref.x);
      updateVerts(d.ref);
    }
  });
  function endPointer(e) {
    ptrs.delete(e.pointerId);
    const d = S.drag;
    if (
      d &&
      (d.type === 'pan' || d.type === 'orbit') &&
      d.moved < 6 &&
      e.type === 'pointerup'
    )
      select(null);
    if (ptrs.size === 0 || (d && d.type === 'pinch')) S.drag = null;
    cv.style.cursor = '';
  }
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  function zoomAt(sx, sy, f) {
    const before = toWorld(sx, sy);
    S.view.zoom = clamp(S.view.zoom * f, 1, 8);
    const after = toWorld(sx, sy);
    S.view.cx += before[0] - after[0];
    S.view.cy += before[1] - after[1];
    clampView();
  }
  cv.addEventListener(
    'wheel',
    (e) => {
      const m = imode();
      if (m !== 'map' && m !== '3d' && m !== 'look') return;
      e.preventDefault();
      const [sx, sy] = local(e);
      if (m === 'map') zoomAt(sx, sy, Math.exp(-e.deltaY * 0.0015));
      else
        S.cam3.dist = clamp(S.cam3.dist * Math.exp(e.deltaY * 0.0012), 20, 700);
    },
    { passive: false },
  );

  // ---------- keys ----------
  function wantsKeys() {
    return (
      S.mode === 'levels' ||
      !!S.entered ||
      (S.dir === 'spaceland' && !S.cam3.eyeTarget)
    );
  }
  function onKeyDown(e) {
    const tag = e.target && e.target.tagName,
      field = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const here =
      !document.activeElement ||
      document.activeElement === document.body ||
      host.contains(document.activeElement);
    if (S.halted || field || !here || e.metaKey || e.ctrlKey || e.altKey)
      return;
    const k = KEYMAP[e.code];
    if (k && wantsKeys()) {
      if (!e.repeat) onPress(k);
      S.keys[k] = 1;
      e.preventDefault();
      return;
    }
    if (S.mode === 'levels') return;
    if (e.code === 'Space' && tag !== 'BUTTON') {
      togglePause();
      e.preventDefault();
      return;
    }
    if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      S.sel &&
      tag !== 'BUTTON'
    ) {
      removeSel();
      e.preventDefault();
    }
  }
  function onKeyUp(e) {
    const k = KEYMAP[e.code];
    if (k) S.keys[k] = 0;
  }
  function onBlur() {
    zeroInput();
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ---------- what a player does in the town ----------
  function youAre(f) {
    return (
      f.name ||
      `${/^[AEIOU]/.test(KINDS[f.kind].label) ? 'an' : 'a'} ${KINDS[f.kind].label}`
    );
  }
  function thisName(f) {
    return f.name || `this ${KINDS[f.kind].label}`;
  }
  function select(h) {
    S.sel = h ? { type: h.type, ref: h.ref } : null;
    if (h && h.type === 'fig') S.lastViewer = h.ref;
    notify();
  }
  function place(kind, [x, y]) {
    x = clamp(x, 8, W - 8);
    y = clamp(y, 8, H - 8);
    if (kind === 'house') {
      const h = makeHouse(...houseSpot(x, y));
      S.houses.push(h);
      select({ type: 'house', ref: h });
    } else {
      const f = makeFig(kind, x, y, Math.random() * TAU);
      S.figures.push(f);
      select({ type: 'fig', ref: f });
    }
  }
  function setArmed(kind) {
    S.armed = kind;
    cv.style.cursor = kind ? 'crosshair' : '';
    notify();
  }
  function enterFig(f) {
    if (!alive(f) || S.lift) return;
    S.sel = { type: 'fig', ref: f };
    if (S.dir === 'fog') {
      descend(f);
      return;
    }
    S.entered = f;
    S.cam3.eyeFig = f;
    S.cam3.eyeTarget = 1;
    notify();
    focus();
  }
  function exitFig() {
    if (S.dir === 'fog') {
      rise();
      return;
    }
    S.entered = null;
    S.cam3.eyeTarget = 0;
    notify();
  }
  // Out of a figure's eye and up over the town: the line opens into the plane.
  function rise() {
    if (S.dir !== 'fog' || S.lift) return;
    const f = alive(S.entered) ? S.entered : null;
    if (!f) {
      S.fogState = 'above';
      S.entered = null;
      notify();
      return;
    }
    S.sel = { type: 'fig', ref: f };
    S.lift = { k: 0, dir: 1, dur: RM ? 0.01 : 3.4, fig: f };
    Object.assign(S.view, {
      cx: f.x,
      cy: f.y,
      zoom: 3.4,
      rot: -Math.PI / 2 - f.a,
      squash: 0.0001,
    });
    lastView = 'above';
    save();
    describe();
    notify();
  }
  function descend(f) {
    if (S.dir !== 'fog' || S.lift || !alive(f)) return;
    S.entered = f;
    S.sel = { type: 'fig', ref: f };
    S.lift = { k: 1, dir: -1, dur: RM ? 0.01 : 2.8, fig: f };
    S.armed = null;
    cv.style.cursor = '';
    lastView = 'inside';
    save();
    describe();
    notify();
    focus();
  }
  function updateLift(dt) {
    const L = S.lift,
      f = L.fig;
    if (!alive(f)) {
      S.lift = null;
      S.entered = null;
      S.fogState = 'above';
      notify();
      return;
    }
    L.k = clamp(L.k + (dt / L.dur) * L.dir, 0, 1);
    const k1 = ease(clamp(L.k / 0.6, 0, 1)),
      k2 = ease(clamp((L.k - 0.45) / 0.55, 0, 1));
    L.k2 = k2;
    const r0 = -Math.PI / 2 - f.a;
    Object.assign(S.view, {
      squash: Math.max(0.0001, k1),
      cx: lerp(f.x, W / 2, k2),
      cy: lerp(f.y, H / 2, k2),
      zoom: lerp(3.4, 1, k2),
      rot: r0 + angDiff(0, r0) * k2,
    });
    if (L.dir > 0 && L.k >= 1) {
      S.lift = null;
      S.entered = null;
      S.fogState = 'above';
      Object.assign(S.view, { rot: 0, squash: 1 });
      notify();
    } else if (L.dir < 0 && L.k <= 0) {
      S.lift = null;
      S.fogState = 'inside';
      notify();
    }
  }
  function removeSel() {
    const s = S.sel;
    if (!s || S.mode !== 'free') return;
    if (s.type === 'fig') {
      if (S.dir === 'fog' && S.fogState !== 'above') return;
      S.figures = S.figures.filter((f) => f !== s.ref);
      if (S.entered === s.ref) {
        S.entered = null;
        Object.assign(S.cam3, { eyeTarget: 0, eyeK: 0, eyeFig: null });
      }
      if (S.narrator === s.ref) S.narrator = null;
    } else if (s.type === 'house')
      S.houses = S.houses.filter((h) => h !== s.ref);
    else {
      if (S.dir === 'spaceland') return;
      S.sphere.on = false;
      S.sphere.anim = null;
    }
    S.sel = null;
    notify();
  }
  function togglePause() {
    S.paused = !S.paused;
    notify();
  }
  // The Sphere comes down into the plane just in front of f.
  function visitBefore(f) {
    const sp = S.sphere;
    sp.on = true;
    if (f) {
      sp.x = clamp(f.eye[0] + Math.cos(f.a) * 30, 10, W - 10);
      sp.y = clamp(f.eye[1] + Math.sin(f.a) * 30, 10, H - 10);
    } else {
      sp.x = W / 2;
      sp.y = H / 2;
    }
    sp.z = SPH_R + 2;
    sp.anim = { from: SPH_R + 2, to: 0, dur: RM ? 3 : 9, t: 0 };
    notify();
  }
  function sphereText() {
    const sp = S.sphere,
      r = sectionR();
    if (!sp.on) return 'Not here.';
    if (r > 0)
      return `In the plane, where it shows as a Circle ${(2 * r).toFixed(1)} in across`;
    return sp.z > 0
      ? `${sp.z.toFixed(1)} in above the plane`
      : `${(-sp.z).toFixed(1)} in below the plane`;
  }
  function sphereMoved() {
    const t = sphereText();
    if (t !== lastSphereText) {
      lastSphereText = t;
      notify();
    }
  }
  function fmtLen(inch) {
    if (inch < 24) return `${Math.round(inch)} in`;
    const ft = inch / 12;
    return `${ft < 10 ? ft.toFixed(1).replace(/\.0$/, '') : Math.round(ft)} ft`;
  }

  // ---------- free roam: one town, three ways of looking ----------
  function resetView() {
    S.entered = null;
    S.drag = null;
    S.lift = null;
    S.armed = null;
    cv.style.cursor = '';
    Object.assign(S.cam3, {
      eyeK: 0,
      eyeTarget: 0,
      eyeFig: null,
      tz: 0,
      pull: 0,
    });
    zeroInput();
  }
  function setView(v, at) {
    if (S.mode !== 'free' || S.lift || !VIEWS.includes(v)) return;
    const f = lead(),
      inFog = S.dir === 'fog' && !at;
    if (v === 'inside' && !f) return;
    if (v === 'above' && inFog && S.fogState === 'inside' && S.entered) {
      rise();
      return;
    }
    if (v === 'inside' && inFog && S.fogState === 'above') {
      descend(f);
      return;
    }
    if (v === viewName() && !at) return;
    resetView();
    if (v === 'space') {
      S.dir = 'spaceland';
      const sp = S.sphere;
      if (!sp.on) {
        sp.on = true;
        sp.anim = null;
        if (f) {
          sp.x = clamp(f.x + 22, 10, W - 10);
          sp.y = clamp(f.y - 16, 10, H - 10);
        }
        sp.z = 9;
      }
      if (S.sel && S.sel.type === 'sphere') S.sel = null;
      Object.assign(S.cam3, {
        tx: sp.x,
        ty: sp.y,
        az: -2.0,
        el: 0.5,
        dist: 250,
      });
    } else {
      S.dir = 'fog';
      Object.assign(S.view, {
        cx: W / 2,
        cy: H / 2,
        zoom: 1,
        rot: 0,
        squash: 1,
      });
      if (v === 'inside') {
        S.fogState = 'inside';
        S.entered = f;
        S.sel = { type: 'fig', ref: f };
      } else {
        S.fogState = 'above';
        if (cv.clientWidth < 500 && f)
          Object.assign(S.view, { zoom: 1.8, cx: f.x, cy: f.y });
        clampView();
      }
    }
    lastView = v;
    save();
    describe();
    notify();
  }
  // Free roam's town is set aside while the levels run, and put back as it was.
  function snapFree() {
    return {
      figures: S.figures,
      houses: S.houses,
      narrator: S.narrator,
      sel: S.sel,
      lastViewer: S.lastViewer,
      sphere: { ...S.sphere, anim: null },
      fogV: S.fogV,
      pullV: S.pullV,
      rainOn: S.rainOn,
    };
  }
  function restoreFree() {
    if (!FREE) return;
    Object.assign(S, FREE, {
      sphere: { ...FREE.sphere },
      drops: [],
      splashes: [],
    });
    FREE = null;
  }
  function toLevels(level) {
    if (S.mode !== 'levels') {
      FREE = snapFree();
      S.mode = 'levels';
    }
    S.armed = null;
    cv.style.cursor = '';
    S.paused = false;
    startLevel(level == null ? J.level : level, { user: true, cut: true });
  }
  function toFree(view) {
    if (S.mode === 'levels') restoreFree();
    S.mode = 'free';
    words.cap = null;
    words.intro = null;
    setView(VIEWS.includes(view) ? view : lastView, true);
    focus();
  }

  // ---------- the levels ----------
  // something has changed: say the new line, set the new goal
  function announce() {
    const c = levelCopy(J);
    J.say = c.say;
    J.goal = c.goal;
    J.canRise = c.canRise;
    if (J.phase === INTRO_PHASE[J.level] && !J.introduced) {
      J.introduced = true;
      words.intro = { name: LEVELS[J.level], identity: IDENTITY[J.level] };
      words.introUntil = performance.now() + 2800;
    }
    if (J.say && J.say !== J.said) {
      J.said = J.say;
      if (S.captions || J.phase === 'end')
        showCap(J.say, J.phase === 'end' ? 'end' : 'say');
    }
    describe();
    notify();
  }
  function setTip(t) {
    J.tip = t;
    if (t) showCap(t, 'tip');
    else if (words.cap && words.cap.kind === 'tip') words.cap = null;
    notify();
  }
  function setPhase(ph) {
    J.phase = ph;
    J.pt = 0;
    J.idle = 0;
    announce();
  }
  function tag(ctx, x, y, text, alpha = 1) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.font = '14px ' + getFont();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = TOK.bg;
    ctx.shadowBlur = 5;
    ctx.fillStyle = TOK.muted;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  // names on the things themselves, as in the lettered figures of the book
  function drawTags3D(ctx, C) {
    if (J.level < 3 || C.k > 0.15) return;
    const at = (p3, text, a = 1, dy = -13) => {
      const q = toCam(C, p3);
      if (q[2] > NEAR)
        tag(
          ctx,
          C.cx + (C.F * q[0]) / q[2],
          C.cy - (C.F * q[1]) / q[2] + dy,
          text,
          a,
        );
    };
    const sp = S.sphere,
      h = J.sealed,
      f = J.fly,
      ph = J.phase;
    if (J.level === 3 && (ph === 'fly' || ph === 'inside')) {
      at([sp.x, -sp.y, sp.z + SPH_R], 'the Stranger');
      at([h.x, -(h.y + HOUSE_R * 0.81), 0], 'no door', 1, 15);
    }
    if (J.box) at([J.box.x, -J.box.y, J.box.z1], 'closed box');
    if (f) {
      const a =
        ph === 'grow' || ph === 'takeoff' || ph === 'unfold'
          ? 1
          : ph === 'fly' || ph === 'ana'
            ? clamp(8 - J.pt, 0, 1)
            : 0;
      at(
        [f.x, -f.y, f.z + EDGE * f.grow + (J.level === 4 ? HS * 0.5 : 0)],
        'you',
        a,
      );
    }
  }
  function buildLevelWorld() {
    rng = mulberry32(7);
    const sealed = makeHouse(414, 205, true),
      beacon = [330, 214];
    S.houses = [
      makeHouse(95, 205),
      makeHouse(270, 80),
      makeHouse(250, 335),
      makeHouse(535, 330),
      sealed,
    ];
    const p = makeFig('square', 205, 215, Math.PI, 'A Square');
    // two neighbours and a house stand in view at the start; the voice is behind you
    S.figures = [
      p,
      makeFig('triangle', 158, 198, 0),
      makeFig('pentagon', 164, 238, 0),
    ];
    S.figures[1].idle = 5;
    S.figures[2].idle = 7;
    const taken = (x, y) =>
      Math.hypot(x - p.x, y - p.y) < 70 ||
      Math.hypot(x - beacon[0], y - beacon[1]) < 60 ||
      (x > 190 && x < 345 && Math.abs(y - 214) < 28);
    for (const k of ['line', 'line', 'isosceles', 'hexagon']) {
      const q = freeSpot(taken);
      if (q) S.figures.push(makeFig(k, q[0], q[1], R() * TAU));
    }
    Object.assign(S, {
      narrator: p,
      sel: null,
      lastViewer: null,
      fogV: 36,
      pullV: 8,
      rainOn: true,
      drops: [],
      splashes: [],
      time: 0,
      rainAcc: 0,
    });
    S.sphere = { on: true, x: beacon[0], y: beacon[1], z: 0, anim: null };
    J.player = p;
    J.sealed = sealed;
  }
  function startLevel(n, opt = {}) {
    n = clamp(n | 0, 0, LEVELS.length - 1);
    const arrived = !!opt.arrived && !RM,
      keep = !!opt.keep,
      c = S.cam3;
    Object.assign(J, {
      level: n,
      phase: 'start',
      t: 0,
      pt: 0,
      idle: 0,
      open: arrived && (n === 1 || n === 2) ? 0 : 1,
      closing: null,
      swell: 1,
      fade: opt.cut && !RM ? 1 : 0,
      ended: false,
      canRise: false,
      tries: 0,
      strain: 0,
      lx: 0,
      lv: 0,
      coast: 0,
      bumpW: false,
      bumpE: false,
      touching: 0,
      shake: 0,
      voice: null,
      contact: 0,
      boxContact: 0,
      azTo: null,
      said: '',
      tip: '',
      introduced: false,
    });
    J.touched = new Set();
    J.boxFaces = new Set();
    if (n === 1 || !opt.arrived) {
      const m = lineAt(0, 0);
      J.dist = m.dist;
      J.dots = m.dots;
    }
    if (!keep) {
      J.fly = null;
      J.box = null;
    }
    J.reached = Math.max(J.reached, n);
    Object.assign(S, {
      entered: null,
      drag: null,
      lift: null,
      sel: null,
      fogState: 'inside',
    });
    zeroInput();
    words.cap = null;
    words.intro = null;
    words.introUntil = 0;
    if (!(keep && n === 4))
      Object.assign(c, { eyeK: 0, eyeTarget: 0, eyeFig: null, tz: 0, pull: 0 });
    if (n === 0) S.dir = 'point';
    else if (n === 1) S.dir = 'line';
    else if (n === 2) {
      buildLevelWorld();
      S.dir = 'fog';
      const p = J.player;
      if (opt.fromAbove && !RM) {
        // coming back down: the camera sinks into the Square's eye
        p.frozen = true;
        Object.assign(c, {
          tx: p.x,
          ty: p.y,
          az: behind(p),
          el: 0.6,
          dist: 190,
          eyeFig: p,
          eyeK: 0,
        });
        J.phase = 'descend';
        J.swell = 0;
      } else {
        S.entered = p;
        J.phase = 'find';
      }
    } else if (n === 3) {
      S.dir = 'spaceland';
      if (opt.fromAbove && keep && J.fly) {
        Object.assign(J.fly, { w: 0, g4: 0 });
        J.box = null;
        J.phase = 'fly';
        J.introduced = true;
      } else {
        if (!keep) {
          buildLevelWorld();
          const q = J.player,
            h = J.sealed;
          q.x = h.x - 56;
          q.y = h.y + 12;
          q.a = 0;
          updateVerts(q);
          Object.assign(S.sphere, { x: h.x + 6, y: h.y + 4, z: 0 });
        }
        const p = J.player;
        p.frozen = true;
        p.v = 0;
        // the camera goes up out of the Square's own eye, looking the way it was looking
        Object.assign(c, {
          tx: p.x,
          ty: p.y,
          az: behind(p),
          el: 0.6,
          dist: 190,
          eyeFig: p,
          eyeK: RM ? 0 : 1,
        });
        J.phase = arrived ? 'collapse' : 'lift';
        J.swell = arrived ? 1 : 0;
      }
    } else {
      S.dir = 'spaceland';
      if (!(keep && J.fly)) {
        buildLevelWorld();
        S.figures = S.figures.filter((g) => g !== J.player);
        Object.assign(S.sphere, { x: J.sealed.x + 6, y: J.sealed.y + 4, z: 0 });
        J.box = { ...BOX, born: -9 };
        J.fly = { x: 392, y: 176, z: 28, a: 0, grow: 1, w: 0, g4: 0 };
        Object.assign(c, {
          tx: J.fly.x,
          ty: J.fly.y,
          tz: 18,
          az: Math.atan2(-(J.fly.y - BOX.y), J.fly.x - BOX.x),
          el: 0.5,
          dist: 230,
        });
      }
      Object.assign(J.fly, { w: 0, g4: RM ? 1 : 0 });
      J.box.born = -9; // already there: no fading in again
      J.phase = RM ? 'ana' : 'unfold';
    }
    save();
    announce();
    if (opt.arrived || opt.user) focus();
  }
  function levelRise() {
    if (S.mode !== 'levels' || !J.canRise || J.ended || J.closing) return;
    startLevel(J.level + 1, { arrived: true, keep: J.level >= 2 });
  }
  function levelDown() {
    const L = J.level;
    if (S.mode !== 'levels' || L === 0 || J.closing) return;
    if (L === 4) startLevel(3, { fromAbove: true, keep: true, user: true });
    else if (L === 3) startLevel(2, { fromAbove: true, cut: true, user: true });
    else if (RM || J.open < 1 || BUSY.includes(J.phase))
      startLevel(L - 1, { fromAbove: true, cut: true, user: true });
    else {
      // the way up, played backwards
      if (L === 2) {
        const m = lineAt(0, 0);
        Object.assign(J, { dist: m.dist, dots: m.dots, shake: 0 });
        S.entered = null;
        if (J.player) J.player.frozen = true;
      }
      J.closing = { to: L - 1 };
      J.canRise = false;
      words.cap = null;
      J.tip = '';
      notify();
      focus();
    }
  }
  function onPress(k) {
    if (S.mode !== 'levels' || J.closing || S.halted) return;
    if (J.level === 1 && (k === 'left' || k === 'right')) {
      J.coast = 0.22;
      J.coastDir = k === 'right' ? 1 : -1;
      return;
    }
    if (J.level !== 0 || !['up', 'down', 'left', 'right', 'stick'].includes(k))
      return;
    J.tries++;
    J.strain = 1;
    J.idle = 0;
    if (J.tries <= 3) announce();
  }
  // you as a Cube (and then more than one), flown about over the plane
  function controlFlyer(dt) {
    const f = J.fly,
      c = S.cam3,
      L = J.level;
    if (!f) return;
    const free =
      !J.ended &&
      (L === 3
        ? ['fly', 'inside', 'box', 'boxwall']
        : ['ana', 'out', 'inbox']
      ).includes(J.phase);
    const so = L === 4 ? clamp(Math.abs(f.w) / OUT, 0, 1) : 0;
    if (free) {
      const k = S.keys,
        az = c.az,
        fw = axisY(),
        st = axisX(),
        lift = (k.rise ? 1 : 0) - (k.sink ? 1 : 0);
      if (fw || st) {
        const dx = -Math.cos(az) * fw - Math.sin(az) * st,
          dy = Math.sin(az) * fw - Math.cos(az) * st;
        f.x = clamp(f.x + dx * 34 * dt, 6, W - 6);
        f.y = clamp(f.y + dy * 34 * dt, 6, H - 6);
        f.a += angDiff(Math.atan2(dy, dx), f.a) * Math.min(1, dt * 8);
      }
      if (lift) f.z = clamp(f.z + lift * 14 * dt, -HS, 70);
      if (L === 4) {
        const dw = (k.ana ? 1 : 0) - (k.kata ? 1 : 0);
        if (dw) f.w = clamp(f.w + dw * 7 * dt, -14, 14);
      }
      if (so < 1) {
        if (f.z < 0.6) {
          // where you cut the plane, its walls are walls to you too
          pushFromWalls(f, S.houses, WALL_R);
          const sr = sectionR(),
            sp = S.sphere,
            d = Math.hypot(f.x - sp.x, f.y - sp.y);
          if (sr > 0 && d < sr + WALL_R && d > 1e-6) {
            f.x = sp.x + ((f.x - sp.x) / d) * (sr + WALL_R);
            f.y = sp.y + ((f.y - sp.y) / d) * (sr + WALL_R);
          }
        }
        const face = boxPush(f, J.box);
        if (face) {
          J.boxFaces.add(face);
          J.boxContact += dt;
        }
      }
    }
    const b = J.box,
      w = b && !J.ended ? 0.45 : 0; // with the box out, look between it and you
    const gx = b ? lerp(f.x, b.x, w) : f.x,
      gy = b ? lerp(f.y, b.y, w) : f.y,
      gz = b ? lerp((f.z + HS) * 0.6, (b.z0 + b.z1) / 2, w) : (f.z + HS) * 0.6;
    c.tx += (gx - c.tx) * Math.min(1, dt * 4);
    c.ty += (gy - c.ty) * Math.min(1, dt * 4);
    c.tz += (gz - c.tz) * Math.min(1, dt * 3);
    c.pull += (0.22 * so - c.pull) * Math.min(1, dt * 3); // further out of Space, the whole of it draws back
    if (J.azTo != null) {
      const d = angDiff(J.azTo, c.az);
      c.az += d * Math.min(1, dt * 2);
      c.dist += (230 - c.dist) * Math.min(1, dt * 2);
      if (Math.abs(d) < 0.02) J.azTo = null;
    }
  }
  function levelUpdate(dt) {
    J.t += dt;
    J.pt += dt;
    J.idle += dt;
    J.fade = Math.max(0, J.fade - dt / 0.5);
    J.strain = Math.max(0, J.strain - dt * 2.5);
    J.shake = Math.max(0, J.shake - dt * 3);
    const L = J.level,
      c = S.cam3;
    if (J.closing) {
      J.open = Math.max(0, J.open - dt / 1.8);
      if (J.open <= 0) {
        startLevel(J.closing.to, { fromAbove: true });
        return;
      }
    } else if (J.open < 1)
      J.open = Math.min(1, J.open + dt / (L === 2 ? 2.8 : 2));
    const live = !J.closing && J.open >= 1;
    if (L === 1) {
      let dir = live ? axisX() : 0;
      if (Math.abs(dir) < 0.2) dir = 0;
      if (live && !dir && J.coast > 0) dir = J.coastDir;
      J.coast = Math.max(0, J.coast - dt);
      J.lv += (dir * 30 - J.lv) * Math.min(1, dt * 12);
      J.lx += J.lv * dt;
      const n = lineAt(J.t, J.lx);
      let touching = 0;
      if (J.lx <= n.lo) {
        J.lx = n.lo;
        J.lv = Math.max(0, J.lv);
        if (dir < 0) touching = -1;
      }
      if (J.lx >= n.hi) {
        J.lx = n.hi;
        J.lv = Math.min(0, J.lv);
        if (dir > 0) touching = 1;
      }
      if (touching && touching !== J.touching) {
        J.shake = 1;
        J.shakeSide = touching;
        const first = touching < 0 ? !J.bumpW : !J.bumpE;
        if (touching < 0) J.bumpW = true;
        else J.bumpE = true;
        if (first) {
          J.idle = 0;
          announce();
        }
      }
      J.touching = touching;
      const m = lineAt(J.t, J.lx);
      J.dist = m.dist;
      J.dots = m.dots;
    } else if (L === 2) {
      const p = J.player,
        sp = S.sphere,
        h = J.sealed;
      if (J.phase === 'descend') {
        sp.z = 5.8 * Math.sin(J.t * 1.5);
        c.eyeK = clamp(c.eyeK + dt / 2.6, 0, 1);
        if (c.eyeK >= 1) setPhase('swellup');
      } else if (J.phase === 'swellup') {
        sp.z = 5.8 * Math.sin(J.t * 1.5);
        J.swell = Math.min(1, J.swell + dt / 0.8);
        if (J.swell >= 1) {
          Object.assign(c, { eyeFig: null, eyeK: 0 });
          p.frozen = false;
          S.entered = p;
          setPhase('find');
        }
      } else if (live) {
        if (J.phase === 'find') {
          // the Stranger "varied every instant with gradations of size and brightness"
          sp.z = 5.8 * Math.sin(J.t * 1.5);
          J.voice = [sp.x, sp.y];
          if (Math.hypot(p.x - sp.x, p.y - sp.y) < 21) setPhase('meet');
        } else if (J.phase === 'meet') {
          if (J.pt < 2.8) sp.z += (0 - sp.z) * Math.min(1, dt * 4);
          else if (J.pt < 4.6)
            sp.z = lerp(0, SPH_R + 0.4, ease((J.pt - 2.8) / 1.8));
          else {
            sp.x = h.x + 6;
            sp.y = h.y + 4;
            sp.z = 0;
            setPhase('sealed');
          }
        } else if (J.phase === 'sealed') {
          J.voice = [sp.x, sp.y];
          h.walls.forEach((w, i) => {
            if (segDist(p.x, p.y, w[0], w[1]) < WALL_R + 0.8) {
              J.touched.add(i);
              J.contact += dt;
            }
          });
          if (J.touched.size >= 2 || J.contact > 2.2 || J.pt > 30)
            setPhase('wall');
        }
      }
    } else if (L === 3) {
      const f = J.fly;
      if (J.phase === 'collapse') {
        // what you saw was always a line: the band draws in to one before you leave it
        J.swell = Math.max(0, J.swell - dt / dur(0.9));
        if (J.swell <= 0) setPhase('lift');
      } else if (J.phase === 'lift') {
        c.eyeK = RM ? 0 : clamp(c.eyeK - dt / 3, 0, 1);
        if (c.eyeK <= 0) {
          const p = J.player;
          S.figures = S.figures.filter((g) => g !== p); // the Square has left Flatland
          J.fly = { x: p.x, y: p.y, z: 0, a: p.a, grow: 0, w: 0, g4: 0 };
          c.eyeFig = null;
          setPhase('grow');
        }
      } else if (J.phase === 'grow') {
        f.grow = ease(Math.min(1, J.pt / dur(1.2)));
        if (J.pt >= dur(1.2)) setPhase('takeoff');
      } else if (J.phase === 'takeoff') {
        f.z = 10 * ease(Math.min(1, J.pt / dur(1.3)));
        if (J.pt >= dur(1.3)) setPhase('fly');
      } else if (J.phase === 'fly') {
        const ca = Math.cos(f.a),
          sa = Math.sin(f.a);
        if (
          f.z <= -1 &&
          localShape('square').every(([lx, ly]) =>
            inPoly(
              f.x + lx * ca - ly * sa,
              f.y + lx * sa + ly * ca,
              J.sealed.pts,
            ),
          )
        )
          setPhase('inside');
      } else if (J.phase === 'inside') {
        if (J.pt > 5) {
          J.box = { ...BOX, born: J.t };
          J.azTo = Math.atan2(-(f.y - BOX.y), f.x - BOX.x);
          setPhase('box');
        }
      } else if (J.phase === 'box') {
        if (J.boxFaces.size >= 2 || J.boxContact > 0.4 || J.pt > 45)
          setPhase('boxwall');
      }
      controlFlyer(dt);
    } else if (L === 4) {
      const f = J.fly;
      if (J.phase === 'unfold') {
        f.g4 = ease(Math.min(1, J.pt / dur(1.8)));
        if (J.pt >= dur(1.8)) setPhase('ana');
      } else if (J.phase === 'ana') {
        if (Math.abs(f.w) >= OUT) setPhase('out');
      } else if (J.phase === 'out') {
        if (Math.abs(f.w) < 1 && insideBox(f, J.box)) setPhase('inbox');
      } else if (J.phase === 'inbox') {
        if (J.pt > 5) {
          J.ended = true;
          setPhase('end');
        }
      }
      controlFlyer(dt);
    }
    const quiet = J.ended || J.closing || J.open < 1 || BUSY.includes(J.phase);
    const tip = quiet
      ? ''
      : levelTip({
          level: L,
          phase: J.phase,
          idle: J.idle,
          canRise: J.canRise,
          bumpW: J.bumpW,
          bumpE: J.bumpE,
          w: J.fly ? J.fly.w : 0,
          touch: TOUCH,
        });
    if (tip !== J.tip) setTip(tip);
  }
  function drawDot(ctx, x, y, b) {
    if (b <= 0.004) return;
    const fg = TOK.bandfgRGB,
      r = 5 + 22 * b,
      g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(fg, 0.5 * b));
    g.addColorStop(1, rgba(fg, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.fillStyle = rgba(fg, Math.min(1, 0.12 + 0.88 * b));
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, TAU);
    ctx.fill();
  }
  // Lineland on the screen: you are the short line in the middle, and each neighbour's near end is a point as far
  // from you as it really is. `open` grows it out of Pointland: the point stretches into your line, and only then
  // do the neighbours come out of the dark.
  function drawLineland(ctx, cx, cy, cw, open, alpha) {
    if (alpha <= 0.004) return;
    const sc = Math.min(cw * 0.42, 420) / 118,
      half = 5.5 * sc,
      fg = TOK.bandfgRGB;
    const a = clamp(open / 0.5, 0, 1),
      b = ease(clamp((open - 0.4) / 0.6, 0, 1)),
      hl = half * easeOut(a);
    const sh = Math.sin(J.shake * 28) * 4 * J.shake;
    if (a < 1)
      drawDot(ctx, cx, cy, 0.7 * (1 - clamp(open / 0.3, 0, 1)) * alpha);
    ctx.strokeStyle = rgba(fg, lerp(0.95, 0.5, a) * alpha);
    ctx.lineWidth = lerp(5, 2, a);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - hl, cy);
    ctx.lineTo(cx + hl + 0.01, cy);
    ctx.stroke();
    drawDot(
      ctx,
      cx - half - J.dist[0] * sc + (J.shakeSide < 0 ? sh : 0),
      cy,
      J.dots[0] * b * alpha,
    );
    drawDot(
      ctx,
      cx + half + J.dist[1] * sc + (J.shakeSide > 0 ? sh : 0),
      cy,
      J.dots[1] * b * alpha,
    );
    tag(ctx, cx, cy + 20, 'you', a * alpha);
    tag(ctx, cx - half - J.dist[0] * sc, cy + 40, 'a neighbour', b * alpha);
    tag(ctx, cx + half + J.dist[1] * sc, cy + 40, 'a neighbour', b * alpha);
  }
  // Flatland opening out of Lineland: your short line runs on to both edges of the screen and becomes your line of
  // sight, taking the two points into it; then it swells into the band you read it by.
  function drawFlat(ctx, cw, ch, cx, cy, p, o) {
    if (o >= 1) {
      fogBand(ctx, cw, ch, p, 1, 1);
      if (p && !J.closing) drawVoice(ctx, cw, ch, p);
      return;
    }
    const a = clamp(o / 0.55, 0, 1),
      b = clamp((o - 0.55) / 0.45, 0, 1),
      ea = ease(a);
    drawLineland(ctx, cx, cy, cw, 1, 1 - ea);
    const hw = lerp((5.5 * Math.min(cw * 0.42, 420)) / 118, cw / 2 + 1, ea);
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - hw, 0, hw * 2, ch);
    ctx.clip();
    fogBand(ctx, cw, ch, p, Math.min(1, a * 1.6), b);
    ctx.restore();
  }
  function drawVoice(ctx, cw, ch, p) {
    const v = J.voice;
    if (!v) return;
    const d = angDiff(Math.atan2(v[1] - p.eye[1], v[0] - p.eye[0]), p.a),
      r = bandRect(cw, ch),
      y = r.y0 + 2;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.font = '15px ' + getFont();
    ctx.fillStyle = TOK.muted;
    ctx.textBaseline = 'middle';
    if (Math.abs(d) <= FOV / 2) {
      const x = cw / 2 + (d / (FOV / 2)) * (cw / 2);
      ctx.textAlign = 'center';
      ctx.fillText('the voice', clamp(x, 44, cw - 44), y);
      ctx.fillRect(Math.round(x) - 0.5, y + 11, 1, 9);
    } else if (d < 0) {
      ctx.textAlign = 'left';
      ctx.fillText('‹ the voice, to your left', 16, y);
    } else {
      ctx.textAlign = 'right';
      ctx.fillText('the voice, to your right ›', cw - 16, y);
    }
  }
  function renderLevels() {
    const ctx = mctx,
      cw = cv.clientWidth,
      ch = cv.clientHeight,
      L = J.level;
    const p = alive(J.player) ? J.player : null;
    const sight = () => {
      if (p) {
        const n = clamp(Math.round(cw / 1.25), 160, 900);
        cast(p, n, 'angle');
        S.nRays = n;
      }
    };
    S.nRays = 0;
    if (
      L >= 3 ||
      (L === 2 && (J.phase === 'descend' || J.phase === 'swellup'))
    ) {
      buildSegs();
      const C = camera3();
      if (C.k > 0.001) sight();
      draw3D(C, p);
    } else {
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.fillStyle = TOK.bg;
      ctx.fillRect(0, 0, cw, ch);
      const cx = cw / 2,
        cy = bandRect(cw, ch).cy,
        o = L === 2 ? J.open : ease(J.open);
      if (L === 0) {
        drawDot(
          ctx,
          cx,
          cy,
          clamp(0.7 + 0.08 * Math.sin(J.t * 1.3) + 0.3 * J.strain, 0, 1),
        );
        tag(ctx, cx, cy + 34, 'you');
      } else if (L === 1) drawLineland(ctx, cx, cy, cw, o, 1);
      else {
        buildSegs();
        sight();
        drawFlat(ctx, cw, ch, cx, cy, p, o);
      }
    }
    if (J.fade > 0) {
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.globalAlpha = J.fade;
      ctx.fillStyle = TOK.bg;
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalAlpha = 1;
    }
  }
  function drawBox(ctx, C, b, so) {
    const T = TOK,
      a = clamp((J.t - b.born) / 1.2, 0, 1),
      c = [];
    for (const z of [b.z0, b.z1])
      for (const [sx, sy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ])
        c.push([b.x + sx * b.h, -(b.y + sy * b.h), z]);
    ctx.globalAlpha = a;
    if (so < 1) {
      ctx.fillStyle = rgba(T.inkRGB, 0.06 * (1 - so));
      for (const q of [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ]) {
        ctx.beginPath();
        if (
          poly3(
            ctx,
            C,
            q.map((i) => c[i]),
          )
        )
          ctx.fill();
      }
    }
    const mid = toCam(C, [b.x, -b.y, (b.z0 + b.z1) / 2]);
    if (mid[2] > NEAR) {
      ctx.fillStyle = mixc(T.sph1RGB, T.sph2RGB, 0.95);
      ctx.beginPath();
      ctx.arc(
        C.cx + (C.F * mid[0]) / mid[2],
        C.cy - (C.F * mid[1]) / mid[2],
        Math.max(2.5, (C.F * 1.5) / mid[2]) *
          (0.85 + 0.15 * Math.sin(J.t * 3)) *
          (1 + 0.5 * so),
        0,
        TAU,
      );
      ctx.fill();
    }
    // out of Space the box has no sides to you: they thin to dashes
    ctx.strokeStyle = rgba(T.inkRGB, lerp(1, 0.45, so));
    ctx.lineWidth = 1.3;
    if (so >= 1) ctx.setLineDash([3, 6]);
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      seg3(ctx, C, c[i], c[(i + 1) % 4]);
      seg3(ctx, C, c[4 + i], c[4 + ((i + 1) % 4)]);
      seg3(ctx, C, c[i], c[4 + i]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  function drawCube(ctx, C, sq, z0, z1, alpha, edges) {
    const T = TOK,
      lo = sq.map((q) => [q[0], -q[1], z0]),
      hi = sq.map((q) => [q[0], -q[1], z1]);
    if (alpha > 0.01) {
      ctx.fillStyle = rgba(T.worldRGB, 0.5 * alpha);
      for (const face of [
        lo,
        [lo[0], lo[1], hi[1], hi[0]],
        [lo[1], lo[2], hi[2], hi[1]],
        [lo[2], lo[3], hi[3], hi[2]],
        [lo[3], lo[0], hi[0], hi[3]],
        hi,
      ]) {
        ctx.beginPath();
        if (poly3(ctx, C, face)) ctx.fill();
      }
    }
    if (!edges) return;
    ctx.strokeStyle = T.ink;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      seg3(ctx, C, lo[i], lo[(i + 1) % 4]);
      seg3(ctx, C, hi[i], hi[(i + 1) % 4]);
      seg3(ctx, C, lo[i], hi[i]);
    }
    ctx.stroke();
  }
  // The Extra-Cube: sixteen corners, as the Square works out in the book. Its second cube sits along the fourth
  // direction, drawn smaller as far things are, and moving along that direction turns the two through each other.
  function drawTess(ctx, C, f, so) {
    const T = TOK,
      V = [],
      th = f.w * 0.11,
      ct = Math.cos(th),
      st = Math.sin(th),
      D = 3.2 * HS;
    const ca = Math.cos(f.a + Math.PI / 4),
      sa = Math.sin(f.a + Math.PI / 4);
    for (let i = 0; i < 16; i++) {
      let x = i & 1 ? HS : -HS,
        y = i & 2 ? HS : -HS,
        z = i & 4 ? HS : -HS;
      const w = (i & 8 ? HS : -HS) * f.g4,
        x2 = x * ct - w * st,
        w2 = x * st + w * ct,
        s = D / (D - w2);
      x = x2 * s;
      y *= s;
      z *= s;
      V.push([
        f.x + x * ca - y * sa,
        -(f.y + x * sa + y * ca),
        f.z + HS + z,
        w2,
      ]);
    }
    if (so >= 1) ctx.setLineDash([4, 5]);
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 16; i++)
      for (const bit of [1, 2, 4, 8]) {
        const j = i ^ bit;
        if (j < i) continue;
        ctx.strokeStyle = rgba(
          T.inkRGB,
          (0.5 +
            0.5 * clamp(((V[i][3] + V[j][3]) / (2 * HS)) * 0.5 + 0.5, 0, 1)) *
            lerp(1, 0.7, so),
        );
        ctx.beginPath();
        seg3(ctx, C, V[i], V[j]);
        ctx.stroke();
      }
    ctx.setLineDash([]);
  }
  function drawLevel3D(ctx, C) {
    const L = J.level;
    if (L < 3) return;
    const T = TOK,
      f = J.fly;
    const so = L === 4 && f ? clamp(Math.abs(f.w) / OUT, 0, 1) : 0; // how far out of Space you are
    if (J.box) drawBox(ctx, C, J.box, so);
    if (!f) return;
    const ca = Math.cos(f.a),
      sa = Math.sin(f.a),
      sq = localShape('square').map(([lx, ly]) => [
        f.x + lx * ca - ly * sa,
        f.y + lx * sa + ly * ca,
      ]);
    const top = f.z + EDGE * f.grow;
    if (so < 1) {
      if (f.z > 0.3) {
        // where you would come down, and how far up you are
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = rgba(hex(T.muted), 1 - so);
        ctx.lineWidth = 1;
        ctx.beginPath();
        poly3(
          ctx,
          C,
          sq.map((q) => [q[0], -q[1], 0]),
        );
        seg3(ctx, C, [f.x, -f.y, 0], [f.x, -f.y, f.z]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (top > 0) {
        // where you cut the plane you are a Square again, to anyone in it
        ctx.strokeStyle = rgba(T.inkRGB, 1 - so);
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        poly3(
          ctx,
          C,
          sq.map((q) => [q[0], -q[1], 0]),
        );
        ctx.stroke();
      }
    }
    if (L === 4) {
      drawCube(ctx, C, sq, f.z, top, (1 - so) * (1 - 0.5 * f.g4), f.g4 < 0.02);
      if (f.g4 >= 0.02) drawTess(ctx, C, f, so);
    } else drawCube(ctx, C, sq, f.z, top, 1, true);
  }

  // ---------- the loop ----------
  function controlSphere(dt) {
    if (S.dir !== 'spaceland' || S.entered) return;
    const k = S.keys,
      sp = S.sphere,
      az = S.cam3.az,
      fw = axisY(),
      st = axisX(),
      lift = (k.rise ? 1 : 0) - (k.sink ? 1 : 0);
    if (fw || st) {
      sp.x = clamp(
        sp.x + (-Math.cos(az) * fw - Math.sin(az) * st) * 32 * dt,
        0,
        W,
      );
      sp.y = clamp(
        sp.y + (Math.sin(az) * fw - Math.cos(az) * st) * 32 * dt,
        0,
        H,
      );
    }
    if (lift) {
      sp.anim = null;
      sp.z = clamp(sp.z + lift * 8 * dt, -20, 20);
      sphereMoved();
    }
    const c = S.cam3;
    c.tx += (sp.x - c.tx) * Math.min(1, dt * 5);
    c.ty += (sp.y - c.ty) * Math.min(1, dt * 5);
  }
  function updateViews(dt) {
    if (S.mode === 'levels') {
      levelUpdate(dt);
      return;
    }
    if (S.dir === 'fog') {
      if (S.lift) updateLift(dt);
      else if (S.fogState === 'above') clampView();
    } else {
      const c = S.cam3,
        was = c.eyeK;
      c.eyeK = RM
        ? c.eyeTarget
        : clamp(c.eyeK + (c.eyeTarget ? dt / 1.6 : -dt / 1.2), 0, 1);
      if (c.eyeK <= 0 && !c.eyeTarget) c.eyeFig = null;
      if (was < 0.02 !== c.eyeK < 0.02) notify(); // the Sphere's controls come and go with the camera
      controlSphere(dt);
    }
  }
  function render() {
    if (S.mode === 'levels') {
      renderLevels();
      return;
    }
    buildSegs();
    S.nRays = 0;
    const cw = cv.clientWidth;
    if (S.dir === 'fog') {
      const inside = S.fogState === 'inside' && !S.lift;
      const picked =
        S.sel && S.sel.type === 'fig' && alive(S.sel.ref)
          ? S.sel.ref
          : alive(S.lastViewer)
            ? S.lastViewer
            : null;
      const viewer = inside
        ? alive(S.entered)
          ? S.entered
          : null
        : S.lift
          ? alive(S.lift.fig)
            ? S.lift.fig
            : null
          : picked;
      if (viewer) {
        const n = clamp(
          Math.round(cw / (inside || S.lift ? 1.25 : 1.5)),
          160,
          900,
        );
        cast(viewer, n, 'angle');
        S.nRays = n;
      }
      drawFogDir(viewer);
    } else {
      const C = camera3();
      const viewer =
        S.cam3.eyeK > 0.01 && alive(S.cam3.eyeFig) ? S.cam3.eyeFig : null;
      if (viewer && C.k > 0.6) {
        const n = clamp(Math.round(cw / 1.5), 160, 800);
        cast(viewer, n, 'tan');
        S.nRays = n;
      }
      draw3D(C, viewer);
    }
  }
  let raf = 0;
  let last = performance.now();
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    fitCanvas(cv);
    if (!S.halted) {
      if (!S.paused && !(S.mode === 'levels' && J.level < 2)) step(dt);
      updateViews(dt);
    }
    tickWords(now);
    render();
  }

  // ---------- begin ----------
  readTokens();
  seedWorld();
  S.sel = { type: 'fig', ref: S.narrator };
  S.lastViewer = S.narrator;
  J.reached = clamp(saved.reached | 0, 0, LEVELS.length - 1);
  J.level = clamp(saved.level | 0, 0, J.reached);
  FREE = snapFree();
  startLevel(J.level);
  snapshot = snap();
  raf = requestAnimationFrame(frame);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    /** The live state, for tests and the console. Not for an interface to draw from. */
    inspect: () => ({ S, J }),

    /** Into the levels, at `level` or wherever you last were. */
    play: (level) => toLevels(level),
    /** A level you have already reached. */
    startLevel(i) {
      if (i >= 0 && i <= J.reached) toLevels(i);
    },
    rise: levelRise,
    down: levelDown,

    /** Into free roam, looking the way you last were ('above', 'inside' or 'space'). */
    roam: (view) => toFree(view),
    setView: (v) => setView(v),

    /** A stick pushed to (x, y), each from -1 to 1; y is forward. */
    setStick(x, y) {
      S.stick.x = clamp(x, -1, 1);
      S.stick.y = clamp(y, -1, 1);
      // In Pointland a push counts as a try, the way a key press does. It is
      // counted here and not once a frame, so a tap too short to span a frame
      // still counts.
      const m = Math.hypot(S.stick.x, S.stick.y);
      if (m >= 0.5 && !stickHeld) {
        stickHeld = true;
        onPress('stick');
      } else if (m < 0.25) stickHeld = false;
    },
    /** A held button: 'rise', 'sink', 'ana' or 'kata'. */
    setKey(name, on) {
      if (name in S.keys) S.keys[name] = on ? 1 : 0;
    },

    /** Pick up a kind of figure (or 'house') to put down with the next tap; null puts it away. */
    arm(kind) {
      if (S.mode === 'free') setArmed(S.armed === kind ? null : kind);
    },
    /** Into the chosen figure, and back out of whichever you are in. */
    enter() {
      const s = S.sel;
      if (S.mode === 'free' && s && s.type === 'fig') enterFig(s.ref);
    },
    leave() {
      if (S.mode === 'free') exitFig();
    },
    remove: removeSel,
    deselect() {
      if (S.mode === 'free') select(null);
    },

    setFog(v) {
      S.fogV = clamp(+v || 0, 0, 100);
      notify();
    },
    setPull(v) {
      S.pullV = clamp(+v || 0, 0, 100);
      notify();
    },
    setRain(on) {
      S.rainOn = !!on;
      notify();
    },
    togglePause,

    sphereToggle() {
      const sp = S.sphere;
      if (S.mode !== 'free' || S.dir === 'spaceland') return;
      if (sp.on) {
        sp.on = false;
        sp.anim = null;
        if (S.sel && S.sel.type === 'sphere') S.sel = null;
        notify();
      } else visitBefore(lead());
    },
    /** Send the Sphere all the way through the plane. */
    spherePass() {
      const sp = S.sphere;
      if (!sp.on) return;
      const from = sp.z < 0 ? -(SPH_R + 5) : SPH_R + 5;
      sp.z = from;
      sp.anim = { from, to: -from, dur: RM ? 4 : 10, t: 0 };
      notify();
    },
    setSphereZ(z) {
      S.sphere.anim = null;
      S.sphere.z = clamp(+z || 0, -20, 20);
      notify();
    },

    setCaptions(on) {
      S.captions = !!on;
      if (!on && words.cap && words.cap.kind === 'say') words.cap = null;
      save();
      notify();
    },
    /** Hold everything still, for a menu laid over the game. */
    halt(on) {
      S.halted = !!on;
      zeroInput();
    },
    /** How much of the top and bottom of the game the interface covers, in pixels. */
    setInsets({ top, bottom }) {
      S.inset.top = Math.max(0, top || 0);
      S.inset.bottom = Math.max(0, bottom || 0);
    },

    destroy() {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      listeners.clear();
      cv.remove();
    },
  };
}
