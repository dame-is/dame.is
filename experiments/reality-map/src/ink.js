// The little that both drawings share: easing, and mixing paper with ink.

export const TAU = Math.PI * 2;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const smooth = (t) => t * t * (3 - 2 * t);

/** The numbers out of a computed colour: "rgb(31, 35, 27)" to [31, 35, 27]. */
export function parseColor(value) {
  const m = String(value).match(/[\d.]+/g) || [0, 0, 0];
  return [Number(m[0]), Number(m[1]), Number(m[2])];
}

/** A colour t of the way from a to b, as a CSS colour. */
export function mix(a, b, t) {
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}
