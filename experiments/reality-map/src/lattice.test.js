import { describe, expect, it } from 'vitest';
import { GROUPS, LEVELS, ROWS } from './levels.js';
import {
  NODE_RADIUS,
  RISE,
  column,
  rowRadius,
  tetrahedron,
} from './lattice.js';

const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe('the levels', () => {
  it('are the diagram’s twenty-eight, in its order', () => {
    expect(LEVELS).toHaveLength(28);
    expect(LEVELS[0].name).toBe('Multiverse');
    expect(LEVELS[9].name).toBe('Country');
    expect(LEVELS[10].name).toBe('State or Province');
    expect(LEVELS[18].name).toBe('Cell');
    expect(LEVELS.slice(-4).map((l) => l.name)).toEqual([
      'Strings (?)',
      '(?)',
      '(?)',
      '(?)',
    ]);
  });

  it('start a later triangle on its second row, the first being a node of the one above', () => {
    expect(GROUPS.map((names) => names.length)).toEqual([10, 9, 9]);
    expect(LEVELS[0].layer).toBe(1);
    expect(LEVELS[9].layer).toBe(ROWS);
    expect(LEVELS[10].layer).toBe(2);
    expect(LEVELS[18].layer).toBe(ROWS);
    expect(LEVELS[27].layer).toBe(ROWS);
  });
});

describe('a tetrahedron', () => {
  it('has a triangle of k a side on row k', () => {
    const { nodes } = tetrahedron(10);
    for (let k = 1; k <= 10; k += 1) {
      expect(nodes.filter((n) => n.layer === k)).toHaveLength(
        (k * (k + 1)) / 2,
      );
    }
    expect(nodes).toHaveLength(220);
  });

  it('stands each node on three, with every strut the same length', () => {
    const { nodes, edges } = tetrahedron(10);
    expect(edges).toHaveLength(3 * 165);
    for (const [a, b] of edges) {
      expect(nodes[b].layer).toBe(nodes[a].layer + 1);
      expect(length(nodes[a], nodes[b])).toBeCloseTo(1, 9);
    }
  });

  it('has its tip at the origin and its rows a rise apart, centred on the axis', () => {
    const { nodes } = tetrahedron(10);
    expect(nodes[0]).toMatchObject({ layer: 1, x: 0, y: 0, z: 0 });
    for (let k = 1; k <= 10; k += 1) {
      const row = nodes.filter((n) => n.layer === k);
      expect(row.every((n) => Math.abs(n.y + (k - 1) * RISE) < 1e-9)).toBe(
        true,
      );
      expect(row.reduce((s, n) => s + n.x, 0) / row.length).toBeCloseTo(0, 9);
      expect(row.reduce((s, n) => s + n.z, 0) / row.length).toBeCloseTo(0, 9);
      const far = Math.max(...row.map((n) => Math.hypot(n.x, n.z)));
      expect(far).toBeCloseTo(rowRadius(k), 9);
    }
  });

  it('hollow, keeps the three faces, each one the diagram’s triangle', () => {
    const { nodes, edges } = tetrahedron(10, { hollow: true });
    expect(nodes).toHaveLength(1 + 3 * 45);
    // 90 struts a face, less the 27 along the ridges that two faces share.
    expect(edges).toHaveLength(3 * 90 - 27);
    // The face seen head-on: k nodes on row k, each on the two below it.
    const face = (n) => n.h === 0;
    for (let k = 1; k <= 10; k += 1) {
      expect(
        nodes.filter((n) => n.layer === k && (face(n) || k === 1)),
      ).toHaveLength(k);
    }
    const onFace = edges.filter(
      ([a, b]) => (face(nodes[a]) || nodes[a].layer === 1) && face(nodes[b]),
    );
    expect(onFace).toHaveLength(90);
  });
});

describe('the column', () => {
  it('gives every level its row, and grows each tetrahedron from a node of the last', () => {
    const { nodes, edges, levels } = column();
    expect(levels).toHaveLength(LEVELS.length);
    // Three of 220, sharing the two nodes the later ones grow from.
    expect(nodes).toHaveLength(3 * 220 - 2);
    expect(edges).toHaveLength(3 * 495);
    expect(
      nodes.filter((n) => n.seed).map((n) => LEVELS[n.level].name),
    ).toEqual(['Country', 'Cell']);
    // Rows of 1, 3, 6 … 55, then 3 … 55 twice more.
    const counts = levels.map(
      (_, i) => nodes.filter((n) => n.level === i).length,
    );
    const tri = (k) => (k * (k + 1)) / 2;
    expect(counts).toEqual(LEVELS.map((l) => tri(l.layer)));
  });

  it('stacks three of a size on one axis, a rise between every level', () => {
    const { nodes, levels } = column();
    levels.forEach((level, i) => {
      expect(level.x).toBeCloseTo(0, 9);
      expect(level.z).toBeCloseTo(0, 9);
      expect(level.y).toBeCloseTo(-i * RISE, 9);
      expect(level.scale).toBe(1);
    });
    expect(nodes.every((n) => n.r === NODE_RADIUS)).toBe(true);
  });

  it('with a shrink, hangs each from its node at a fraction of the size', () => {
    const { nodes, levels } = column({ hollow: true, shrink: 0.1 });
    expect(levels[9].scale).toBe(1);
    expect(levels[10].scale).toBeCloseTo(0.1, 12);
    expect(levels[19].scale).toBeCloseTo(0.01, 12);
    const [country, cell] = nodes.filter((n) => n.seed);
    expect(levels[10]).toMatchObject({ x: country.x, z: country.z });
    expect(levels[10].y).toBeCloseTo(country.y - RISE * 0.1, 12);
    expect(levels[19]).toMatchObject({ x: cell.x, z: cell.z });
    // Hollow, there is no node under the tip, so each grows from the middle
    // of the face seen head-on.
    expect(country.z).toBeCloseTo(rowRadius(ROWS) / 2, 9);
    expect(Math.abs(country.x)).toBeCloseTo(0.5, 9);
  });
});
