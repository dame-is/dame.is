// What a Flatlander sees: one line. Every figure and wall in view lands on it
// as a stretch whose brightness says how near it is, because there is no light
// and shade in a plane, only fog. This file works that line out by casting
// rays across the plane, and knows nothing about drawing it.

import { FOV } from './geometry.js';

/**
 * How far a line has to be for the fog to halve its brightness, in inches,
 * for a fog setting from 0 (none) to 100 (thick). Zero means no fog: then
 * every line looks equally clear, and nothing can be told from anything.
 */
export function fogHalf(v) {
  return v <= 0 ? 0 : 12 * Math.pow(30, (100 - v) / 99);
}

/**
 * A sight to cast with. `build` takes the figures and houses as they stand;
 * `cast` then looks out from one eye and fills `out` with a brightness for
 * each of `count` directions across its view (0 is nothing there), and `dist`
 * with how far away the thing was (1e9 for nothing).
 */
export function createSight() {
  // Each stretch is seven numbers: its two ends, how lustrous it is at each
  // end, and whose it is (-1 for a wall).
  let buf = new Float32Array(7 * 512);
  let segs = 0;

  function push(x1, y1, x2, y2, l1, l2, own) {
    if ((segs + 1) * 7 > buf.length) {
      const next = new Float32Array(buf.length * 2);
      next.set(buf);
      buf = next;
    }
    const o = segs * 7;
    buf[o] = x1;
    buf[o + 1] = y1;
    buf[o + 2] = x2;
    buf[o + 3] = y2;
    buf[o + 4] = l1;
    buf[o + 5] = l2;
    buf[o + 6] = own;
    segs++;
  }

  return {
    build(figures, houses) {
      segs = 0;
      for (const f of figures) {
        const V = f.verts;
        // A Line is bright at its front end and dim at its back, so from
        // behind it all but vanishes.
        if (f.kind === 'line')
          push(V[0][0], V[0][1], V[1][0], V[1][1], 1, 0.28, f.id);
        else {
          for (let i = 0; i < V.length; i++) {
            const p = V[i];
            const q = V[(i + 1) % V.length];
            push(p[0], p[1], q[0], q[1], 1, 1, f.id);
          }
        }
      }
      // Houses are dimmer than figures.
      for (const h of houses) {
        for (const [p, q] of h.walls)
          push(p[0], p[1], q[0], q[1], 0.5, 0.5, -1);
      }
    },

    /**
     * @param {object} from  eye [x, y], heading (radians), self (the looker's
     *   id, so it doesn't see itself), half (see fogHalf), sphere ({x, y, r}
     *   where it cuts the plane, or null), mode ('angle' spreads the rays
     *   evenly by angle; 'tan' evenly across a flat screen)
     */
    cast({ eye, heading, self, half, sphere, mode }, count, out, dist) {
      const ex = eye[0];
      const ey = eye[1];
      const tf = Math.tan(FOV / 2);
      for (let i = 0; i < count; i++) {
        const u = ((i + 0.5) / count) * 2 - 1;
        const a =
          heading + (mode === 'tan' ? Math.atan(u * tf) : (u * FOV) / 2);
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        let best = 1e9;
        let lustre = 0;
        for (let s = 0; s < segs; s++) {
          const o = s * 7;
          if (buf[o + 6] === self) continue;
          const ax = buf[o];
          const ay = buf[o + 1];
          const sx = buf[o + 2] - ax;
          const sy = buf[o + 3] - ay;
          const den = dx * sy - dy * sx;
          if (den > -1e-9 && den < 1e-9) continue;
          const wx = ax - ex;
          const wy = ay - ey;
          const t = (wx * sy - wy * sx) / den;
          if (t <= 0.05 || t >= best) continue;
          const along = (wx * dy - wy * dx) / den;
          if (along < 0 || along > 1) continue;
          best = t;
          lustre = buf[o + 4] + (buf[o + 5] - buf[o + 4]) * along;
        }
        if (sphere) {
          const ox = ex - sphere.x;
          const oy = ey - sphere.y;
          const b = ox * dx + oy * dy;
          const c = ox * ox + oy * oy - sphere.r * sphere.r;
          const disc = b * b - c;
          if (disc >= 0) {
            const root = Math.sqrt(disc);
            let t = -b - root;
            if (t <= 0.05) t = -b + root;
            if (t > 0.05 && t < best) {
              best = t;
              lustre = 1;
            }
          }
        }
        dist[i] = best;
        out[i] =
          best < 1e9 ? lustre * (half ? Math.pow(0.5, best / half) : 1) : 0;
      }
    },
  };
}
