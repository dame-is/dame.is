// The climb: five worlds, one dimension apart. Each ends at something that
// cannot be passed from inside it, and the next dimension up is the way past.
// You are the book's own series: "Points, Lines, Squares, Cubes, Extra-Cubes".
//
// This file is the rules and the words. It draws nothing and keeps no state:
// the game (src/flatland.js) holds where you are and asks.

import { HS } from './geometry.js';

export const LEVELS = [
  'Pointland',
  'Lineland',
  'Flatland',
  'Spaceland',
  'Thoughtland',
];
/** What you are in each. */
export const IDENTITY = [
  'You are a Point.',
  'You are a Line.',
  'You are a Square, and flat.',
  'You are a Cube.',
  'You are an Extra-Cube.',
];
/** The moment in each level at which you become that, and its name is shown. */
export const INTRO_PHASE = ['start', 'start', 'find', 'grow', 'unfold'];
/** Moments when the game is moving you and the controls stand down. */
export const BUSY = [
  'collapse',
  'lift',
  'grow',
  'takeoff',
  'descend',
  'swellup',
  'unfold',
];

/** How far along the fourth direction before Space lets go of you. */
export const OUT = 6;
/** The closed box that hangs in Space: its middle, its floor and lid, and half its width. */
export const BOX = { x: 318, y: 132, z0: 22, z1: 48, h: 13 };

export const SPHERE_QUOTE = '“I am not a plane Figure, but a Solid.”';

/**
 * What is said and what is asked at a moment in a level. `say` is a line
 * that passes; `goal` is the thing to do now; `canRise` is whether the way up
 * has been found. `at` is { level, phase, tries, bumpW, bumpE }.
 */
export function levelCopy(at) {
  const { level: L, phase: p } = at;
  let say = '';
  let goal = '';
  let canRise = false;
  if (L === 0) {
    if (at.tries === 0) goal = 'Try to move.';
    else if (at.tries < 3) {
      say = 'Nothing happens. There is nowhere to go.';
      goal = 'Try again.';
    } else {
      say = 'No direction exists here.';
      canRise = true;
    }
  } else if (L === 1) {
    if (!at.bumpW && !at.bumpE) goal = 'Walk to a neighbour.';
    else if (!(at.bumpW && at.bumpE)) {
      say = 'You cannot pass.';
      goal = 'Try the other neighbour.';
    } else {
      say = '“Once neighbours, always neighbours.”';
      canRise = true;
    }
  } else if (L === 2) {
    if (p === 'descend' || p === 'swellup') say = 'Back down into the plane.';
    else if (p === 'find') {
      say = 'Near things are bright. Far things fade.';
      goal = 'Follow the voice.';
    } else if (p === 'meet') say = SPHERE_QUOTE;
    else if (p === 'sealed') {
      say = 'It vanished into the house.';
      goal = 'Find the door.';
    } else {
      say = 'Five walls and no door. “Upward, not Northward.”';
      canRise = true;
    }
  } else if (L === 3) {
    if (p === 'collapse' || p === 'lift')
      say = 'The Stranger lifts you out of the plane.';
    else if (p === 'grow' || p === 'takeoff') say = 'Out here you have height.';
    else if (p === 'fly') goal = 'Lower yourself into the closed house.';
    else if (p === 'inside') {
      say =
        'In the plane you are a Square again. It is the slice of you the plane can hold.';
    } else if (p === 'box') goal = 'Get inside the box.';
    else if (p === 'boxwall') {
      say = 'Six walls and no door. “There is no such land.”';
      canRise = true;
    }
  } else {
    if (p === 'unfold') say = 'You go anyway.';
    else if (p === 'ana') {
      say = 'Your second cube lies along a fourth direction.';
      goal = 'Leave Space.';
    } else if (p === 'out') {
      say = 'You have left Space. From here the box has no sides.';
      goal = 'Reach the middle of the box, then come back.';
    } else if (p === 'inbox') say = 'You are inside, and no wall was opened.';
    else if (p === 'end') {
      say =
        '“In that blessed region of Four Dimensions, shall we linger on the threshold of the Fifth, and not enter therein?”';
    }
  }
  if (canRise) goal = `Rise to ${LEVELS[L + 1]}.`;
  return { say, goal, canRise };
}

/**
 * A nudge for anyone who has been stuck in one place for a while, or ''.
 * `at` is { level, phase, idle (seconds without getting anywhere), canRise,
 * bumpW, bumpE, w (how far along the fourth direction you are), touch }.
 */
export function levelTip(at) {
  const { level: L, phase: p, idle: i, touch } = at;
  if (at.canRise)
    return i > 12 ? `The way up to ${LEVELS[L + 1]} is open.` : '';
  if (L === 0) {
    if (i <= 10) return '';
    return touch
      ? 'Push the stick any way, three times.'
      : 'Press any arrow key, three times.';
  }
  if (L === 1) {
    if (i <= 12) return '';
    if (!at.bumpW && !at.bumpE) {
      return touch
        ? 'Hold the stick to the right until the point on that side reaches you.'
        : 'Hold the right arrow key until the point on that side reaches you.';
    }
    return `Now go ${at.bumpE ? 'left' : 'right'}, all the way to the other point.`;
  }
  if (L === 2) {
    if (p === 'find' && i > 22) {
      return 'The small words above the line say where the voice is. Turn until they sit in the middle, then go forward.';
    }
    if (p === 'sealed' && i > 18) {
      return 'Go forward until the house fills your view, then turn and follow its walls.';
    }
    return '';
  }
  if (L === 3) {
    if (p === 'fly' && i > 25) {
      return `Move until your dashed outline on the plane is inside the house with five unbroken walls, then hold ${touch ? 'Down' : 'Q'}.`;
    }
    if (p === 'box' && i > 25) {
      return `Hold ${touch ? 'Up' : 'E'} to climb to the height of the box, then fly into its side.`;
    }
    return '';
  }
  if (p === 'ana' && i > 16) {
    return `Hold ${touch ? 'Ana' : 'R'}. Your second cube will turn through your first, and the sides of the box will fade.`;
  }
  if (p === 'out' && i > 25) {
    const back = at.w > 0 ? (touch ? 'Kata' : 'F') : touch ? 'Ana' : 'R';
    return `Fly into the middle of the box, then hold ${back} until its sides come back.`;
  }
  return '';
}

/**
 * Lineland at a moment: you are a Line whose middle is at `lx`, hemmed in by
 * two neighbours who shuffle a little but never leave. `lo` and `hi` are as
 * far as your middle can go either way; `dist` is the gap to each neighbour's
 * near end, and `dots` how bright that end looks.
 */
export function lineAt(t, lx) {
  const w = -53.5 + 5 * Math.sin(t * 0.5);
  const e = 63 + 6 * Math.sin(t * 0.37 + 1);
  const dist = [lx - 5.5 - w, e - lx - 5.5];
  return {
    lo: w + 5.7,
    hi: e - 5.7,
    dist,
    dots: dist.map((d) => 0.14 + 0.86 * Math.pow(0.5, d / 36)),
  };
}

// The Cube is `f`: its middle over (f.x, f.y), its floor at height f.z.

/** Whether the Cube is wholly inside the box. */
export function insideBox(f, b) {
  if (!b) return false;
  return (
    Math.min(
      b.h - HS - Math.abs(f.x - b.x),
      b.h - HS - Math.abs(f.y - b.y),
      (b.z1 - b.z0) / 2 - HS - Math.abs(f.z + HS - (b.z0 + b.z1) / 2),
    ) >= -0.05
  );
}

/**
 * The box is hollow and closed: from outside you cannot get in, and from
 * inside you cannot get out. Moves the Cube clear of its walls, in place, and
 * says which wall it met ('n', 'e', 's', 'w', 'under', 'over'), or null.
 */
export function boxPush(f, b) {
  if (!b) return null;
  const dx = f.x - b.x;
  const dy = f.y - b.y;
  const dz = f.z + HS - (b.z0 + b.z1) / 2;
  const ex = b.h + HS - Math.abs(dx);
  const ey = b.h + HS - Math.abs(dy);
  const ez = (b.z1 - b.z0) / 2 + HS - Math.abs(dz);
  // Resting against a wall is not pushing into it.
  const eps = 1e-6;
  if (ex <= eps || ey <= eps || ez <= eps) return null;
  const m = Math.min(ex, ey, ez);
  if (m >= 2 * HS) return null;
  // Your middle is inside the wall line: back in. Otherwise back out.
  const push = m >= HS ? m - 2 * HS : m;
  if (m === ex) {
    f.x += (dx < 0 ? -1 : 1) * push;
    return dx < 0 ? 'w' : 'e';
  }
  if (m === ey) {
    f.y += (dy < 0 ? -1 : 1) * push;
    return dy < 0 ? 'n' : 's';
  }
  f.z += (dz < 0 ? -1 : 1) * push;
  return dz < 0 ? 'under' : 'over';
}
