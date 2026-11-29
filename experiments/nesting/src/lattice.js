// The diagram's lattice, in three dimensions. Plain geometry: no canvas and
// no clock, so it can be tested without a browser.
//
// On paper each node stands on the two below it, and a triangle of them
// forms. Off the paper a node can stand on three, and the triangle becomes a
// tetrahedron: row k is itself a triangle of k nodes a side. Spacing is 1
// throughout, so every strut is 1 long.

import { GROUPS, LEVELS, ROWS } from './levels.js';

/** How far one row sits below the last, for struts of length 1. */
export const RISE = Math.sqrt(2 / 3);

/** A node's radius, in the same units. Read off the diagram: about 0.31. */
export const NODE_RADIUS = 0.31;

// The three ways a node's children lean away from it, in the ground plane
// (x, z). The first leans away from a viewer on +z, so the face between the
// other two is the one seen head-on.
const LEAN = [0, 1, 2].map((f) => {
  const a = -Math.PI / 2 + (f * 2 * Math.PI) / 3;
  return [Math.cos(a) / Math.sqrt(3), Math.sin(a) / Math.sqrt(3)];
});

/** Distance from a row's centre to its corners. */
export function rowRadius(layer) {
  return (layer - 1) / Math.sqrt(3);
}

const key = (layer, i, j) => `${layer}:${i}:${j}`;

/**
 * One tetrahedron of `rows` rows, tip at the origin, growing down.
 *
 * A node is named by how many steps it took along each lean: (h, i, j), with
 * h + i + j = layer - 1. Its children are one more step along each.
 *
 * `hollow` keeps only the three faces: the nodes with a zero among h, i, j,
 * and the struts that lie in a face. Each face is then the diagram's own
 * triangle, k nodes on row k.
 */
export function tetrahedron(rows = ROWS, { hollow = false } = {}) {
  const nodes = [];
  const edges = [];
  const at = new Map();
  for (let layer = 1; layer <= rows; layer += 1) {
    for (let i = 0; i < layer; i += 1) {
      for (let j = 0; i + j < layer; j += 1) {
        const h = layer - 1 - i - j;
        if (hollow && h && i && j) continue;
        at.set(key(layer, i, j), nodes.length);
        nodes.push({
          layer,
          h,
          i,
          j,
          x: h * LEAN[0][0] + i * LEAN[1][0] + j * LEAN[2][0],
          y: (1 - layer) * RISE,
          z: h * LEAN[0][1] + i * LEAN[1][1] + j * LEAN[2][1],
        });
      }
    }
  }
  nodes.forEach((n, index) => {
    if (n.layer === rows) return;
    for (const [dh, di, dj] of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]) {
      const child = at.get(key(n.layer + 1, n.i + di, n.j + dj));
      if (child === undefined) continue;
      const sameFace = (!n.h && !dh) || (!n.i && !di) || (!n.j && !dj);
      if (hollow && !sameFace) continue;
      edges.push([index, child]);
    }
  });
  return { nodes, edges, find: (layer, i, j) => at.get(key(layer, i, j)) };
}

/**
 * The node of the bottom row the next tetrahedron grows from. A solid one has
 * a node dead centre under its tip (rows - 1 must divide by 3; 10 does). A
 * hollow one has no middle, so it is the node nearest the middle of the face
 * seen head-on, as on the diagram.
 */
export function seedOf(rows, hollow) {
  if (!hollow) {
    const third = (rows - 1) / 3;
    return [third, third];
  }
  return [Math.floor((rows - 1) / 2), Math.ceil((rows - 1) / 2)];
}

/**
 * The whole diagram: one tetrahedron per group of levels, each growing from a
 * node of the one above.
 *
 *   hollow  faces only (see tetrahedron)
 *   shrink  how much smaller each is than the one it grows from. 1 stacks
 *           three of a size, as the diagram draws them; a small fraction
 *           tucks each under a single node of the last.
 *
 * Returns nodes ({ x, y, z, r, level, group, seed? }), edges ([a, b]), and one entry
 * per level for whatever draws it: where its row is centred, how wide it is
 * and how big its tetrahedron is.
 */
export function column({ hollow = false, shrink = 1 } = {}) {
  const nodes = [];
  const edges = [];
  const levels = LEVELS.map((level) => ({ ...level }));
  const firstLevel = GROUPS.map((_, g) =>
    GROUPS.slice(0, g).reduce((sum, names) => sum + names.length, 0),
  );
  const [si, sj] = seedOf(ROWS, hollow);

  let origin = { x: 0, y: 0, z: 0 };
  let scale = 1;
  let seed = -1;
  GROUPS.forEach((names, group) => {
    const local = tetrahedron(ROWS, { hollow });
    const index = local.nodes.map((n) => {
      // The tip of a later one is the node it grew from, already there.
      if (n.layer === 1 && seed >= 0) return seed;
      const level = firstLevel[group] + n.layer - (group ? 2 : 1);
      nodes.push({
        x: origin.x + n.x * scale,
        y: origin.y + n.y * scale,
        z: origin.z + n.z * scale,
        r: NODE_RADIUS * scale,
        level,
        group,
      });
      return nodes.length - 1;
    });
    for (const [a, b] of local.edges) edges.push([index[a], index[b]]);

    names.forEach((_, n) => {
      const layer = n + 1 + (group ? 1 : 0);
      Object.assign(levels[firstLevel[group] + n], {
        x: origin.x,
        y: origin.y - (layer - 1) * RISE * scale,
        z: origin.z,
        radius: rowRadius(layer) * scale,
        scale,
      });
    });

    seed = index[local.find(ROWS, si, sj)];
    // Marked, so a drawing can leave it open to show what grows from it.
    if (group < GROUPS.length - 1) nodes[seed].seed = true;
    origin = { x: nodes[seed].x, y: nodes[seed].y, z: nodes[seed].z };
    scale *= shrink;
  });

  return { nodes, edges, levels };
}
