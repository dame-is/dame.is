import { describe, expect, it } from 'vitest';
import { LEVELS } from './levels.js';
import { buildScenes, seeded } from './scenes.js';

const drawings = (scene) => [scene.out, scene.in];
const reach = (scene) => {
  let far = 0;
  for (const d of drawings(scene)) {
    for (let n = 0; n < d.segs.length; n += 3) {
      far = Math.max(far, Math.hypot(d.segs[n], d.segs[n + 1], d.segs[n + 2]));
    }
    for (let n = 0; n < d.dots.length; n += 4) {
      far = Math.max(far, Math.hypot(d.dots[n], d.dots[n + 1], d.dots[n + 2]));
    }
    for (let n = 0; n < d.rings.length; n += 4) {
      far = Math.max(
        far,
        Math.hypot(d.rings[n], d.rings[n + 1], d.rings[n + 2]) + d.rings[n + 3],
      );
    }
  }
  return far;
};

describe('the scenes', () => {
  const scenes = buildScenes();

  it('are one a level, in the diagram’s order', () => {
    expect(scenes.map((s) => s.name)).toEqual(LEVELS.map((l) => l.name));
  });

  it('come out the same every time', () => {
    const again = buildScenes();
    scenes.forEach((scene, i) => {
      expect(again[i].out).toEqual(scene.out);
      expect(again[i].in).toEqual(scene.in);
      expect(again[i].kids).toEqual(scene.kids);
    });
    expect(seeded(7)()).toBe(seeded(7)());
  });

  it('each have a part to go into, unturned, except the last', () => {
    scenes.forEach((scene, i) => {
      if (i === scenes.length - 1) {
        expect(scene.kids).toHaveLength(0);
        return;
      }
      expect(scene.kids.length).toBeGreaterThan(0);
      // The next scene is drawn where this part's outline was, so it can't
      // be turned, and it has to be smaller than what it is part of.
      expect(scene.kids[0].m).toBeNull();
      expect(scene.kids[0].r).toBeGreaterThan(0.03);
      expect(scene.kids[0].r).toBeLessThan(0.7);
    });
  });

  it('are drawn to fit a ball of radius 1, with every number a number', () => {
    scenes.forEach((scene) => {
      for (const d of drawings(scene)) {
        expect(d.segs.length % 6).toBe(0);
        expect(d.dots.length % 4).toBe(0);
        expect(d.rings.length % 4).toBe(0);
        expect([...d.segs, ...d.dots, ...d.rings].every(Number.isFinite)).toBe(
          true,
        );
      }
      expect(reach(scene)).toBeLessThan(1.25);
      for (const part of scene.kids) {
        expect([part.x, part.y, part.z, part.r].every(Number.isFinite)).toBe(
          true,
        );
        expect(Math.hypot(part.x, part.y, part.z)).toBeLessThan(1.25);
        if (part.m) expect(part.m).toHaveLength(9);
      }
    });
  });

  it('have something to show from outside, all but the multiverse', () => {
    scenes.forEach((scene, i) => {
      const drawn =
        scene.out.segs.length + scene.out.dots.length + scene.out.rings.length;
      if (i === 0) expect(drawn).toBe(0);
      else expect(drawn).toBeGreaterThan(0);
    });
  });

  it('cut each map out of the one above it', () => {
    const at = (name) => scenes[LEVELS.findIndex((l) => l.name === name)];
    for (const name of ['Country', 'State or Province']) {
      // A region is moved and scaled to fill its own map: its farthest
      // corner is at the edge, and it lies flat.
      const { segs } = at(name).out;
      let far = 0;
      for (let n = 0; n < segs.length; n += 3) {
        expect(segs[n + 1]).toBe(0);
        far = Math.max(far, Math.hypot(segs[n], segs[n + 2]));
      }
      expect(far).toBeCloseTo(1, 9);
    }
    expect(at('Continent').kids).toHaveLength(1);
    expect(at('Country').kids).toHaveLength(1);
    expect(at('State or Province').kids.length).toBeGreaterThan(8);
  });

  it('keep the planets on their orbits as they go round', () => {
    const system =
      buildScenes()[LEVELS.findIndex((l) => l.name === 'Star system')];
    const radii = system.kids.map((p) => Math.hypot(p.x, p.z));
    const before = system.kids.map((p) => [p.x, p.z]);
    system.live(40);
    system.kids.forEach((p, k) => {
      expect(Math.hypot(p.x, p.z)).toBeCloseTo(radii[k], 9);
      expect(p.y).toBe(0);
      expect([p.x, p.z]).not.toEqual(before[k]);
    });
    // Nearer the star, quicker round it.
    const swept = (k) => {
      const a = Math.atan2(before[k][1], before[k][0]);
      const b = Math.atan2(system.kids[k].z, system.kids[k].x);
      return Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    };
    const inner = radii.indexOf(Math.min(...radii));
    const outer = radii.indexOf(Math.max(...radii));
    expect(swept(inner)).toBeGreaterThan(swept(outer));
  });

  it('keep the string closed, and its parts on it, as it vibrates', () => {
    const string =
      buildScenes()[LEVELS.findIndex((l) => l.name === 'Strings (?)')];
    for (const time of [0, 1.7, 30]) {
      string.live(time);
      const { segs } = string.out;
      expect(segs.length).toBe(72 * 6);
      for (let n = 0; n < segs.length; n += 6) {
        const next = (n + 6) % segs.length;
        expect(segs.slice(n + 3, n + 6)).toEqual(segs.slice(next, next + 3));
      }
      for (const part of string.kids) {
        let nearest = Infinity;
        for (let n = 0; n < segs.length; n += 6) {
          nearest = Math.min(
            nearest,
            Math.hypot(
              segs[n] - part.x,
              segs[n + 1] - part.y,
              segs[n + 2] - part.z,
            ),
          );
        }
        // Nearest drawn corner of the loop, so within one stroke's length.
        expect(nearest).toBeLessThan(0.09);
      }
    }
  });
});
