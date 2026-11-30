// Seeing the plane from Space: a camera, and the arithmetic of putting a point
// of space onto the screen. Points here are [east, north, up], so a place
// (x, y) on the plane is [x, -y, 0].
//
// A camera `C` is { P (where it is), fw, r, u (which way it looks, and its
// right and up), F (focal length in pixels), cx, cy (the screen's middle) }.

/** Nearer than this to the camera, things are cut off. */
export const NEAR = 0.25;

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** A point of space as the camera has it: [right, up, ahead]. */
export function toCam(C, p) {
  const v = sub(p, C.P);
  return [dot3(v, C.r), dot3(v, C.u), dot3(v, C.fw)];
}

function clipPoly(cs) {
  const out = [];
  for (let i = 0; i < cs.length; i++) {
    const a = cs[i];
    const b = cs[(i + 1) % cs.length];
    const ain = a[2] >= NEAR;
    const bin = b[2] >= NEAR;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (NEAR - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]);
    }
  }
  return out;
}

/** Add a closed outline in space to the canvas path. False if none of it is in view. */
export function poly3(ctx, C, pts) {
  const cs = clipPoly(pts.map((p) => toCam(C, p)));
  if (cs.length < 2) return false;
  cs.forEach((q, i) => {
    const x = C.cx + (C.F * q[0]) / q[2];
    const y = C.cy - (C.F * q[1]) / q[2];
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  ctx.closePath();
  return true;
}

/** Add one straight stretch in space to the canvas path. */
export function seg3(ctx, C, a, b) {
  let p = toCam(C, a);
  let q = toCam(C, b);
  if (p[2] < NEAR && q[2] < NEAR) return;
  if (p[2] < NEAR) {
    const t = (NEAR - p[2]) / (q[2] - p[2]);
    p = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, NEAR];
  } else if (q[2] < NEAR) {
    const t = (NEAR - q[2]) / (p[2] - q[2]);
    q = [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t, NEAR];
  }
  ctx.moveTo(C.cx + (C.F * p[0]) / p[2], C.cy - (C.F * p[1]) / p[2]);
  ctx.lineTo(C.cx + (C.F * q[0]) / q[2], C.cy - (C.F * q[1]) / q[2]);
}

/** Add a level circle, `z` above the plane at (x, y), to the canvas path. */
export function circ3(ctx, C, x, y, z, r, n = 40) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    pts.push([x + r * Math.cos(t), -(y + r * Math.sin(t)), z]);
  }
  return poly3(ctx, C, pts);
}

/** Where on the plane a spot on the screen is looking at, as [x, y], or null if it looks at the sky. */
export function planePoint(C, sx, sy) {
  const dx = (sx - C.cx) / C.F;
  const dy = -(sy - C.cy) / C.F;
  const d = [
    C.fw[0] + C.r[0] * dx + C.u[0] * dy,
    C.fw[1] + C.r[1] * dx + C.u[1] * dy,
    C.fw[2] + C.r[2] * dx + C.u[2] * dy,
  ];
  if (d[2] >= -1e-6) return null;
  const t = -C.P[2] / d[2];
  return [C.P[0] + d[0] * t, -(C.P[1] + d[1] * t)];
}
