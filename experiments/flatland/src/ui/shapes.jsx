// The small drawings the interface uses: the figures themselves, a house,
// the Sphere, and one mark for each of the five worlds. They are drawn from
// the same outlines the game uses, so a button shows the thing it adds.

import { localShape, houseShape } from '../sim/geometry.js';

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

/** A figure, a house or the Sphere, by the name the game knows it by. */
export function Shape({ kind, className = 'fl-glyph' }) {
  if (kind === 'house') {
    const d = houseShape(0, 6, 44)
      .walls.map(
        ([p, q]) =>
          `M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}`,
      )
      .join('');
    return (
      <svg viewBox="-52 -52 104 104" className={className} aria-hidden="true">
        <path d={d} {...stroke} strokeWidth="5" />
      </svg>
    );
  }
  if (kind === 'sphere') {
    return (
      <svg viewBox="-8 -8 16 16" className={className} aria-hidden="true">
        <circle r="6.5" {...stroke} strokeWidth="1" />
        <ellipse rx="6.5" ry="2" {...stroke} strokeWidth="0.7" />
        <ellipse cy="-3.6" rx="5.4" ry="1.6" {...stroke} strokeWidth="0.5" />
        <ellipse cy="3.6" rx="5.4" ry="1.6" {...stroke} strokeWidth="0.5" />
      </svg>
    );
  }
  if (kind === 'line') {
    return (
      <svg viewBox="-8 -8 16 16" className={className} aria-hidden="true">
        <path d="M-5.5 0H5.5" {...stroke} strokeWidth="1.3" />
        <circle cx="5.5" r="1.1" fill="currentColor" />
      </svg>
    );
  }
  const points = localShape(kind)
    .map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`)
    .join(' ');
  return (
    <svg viewBox="-8 -8 16 16" className={className} aria-hidden="true">
      <polygon points={points} {...stroke} strokeWidth="1" />
      <circle cx="5.5" r="1" fill="currentColor" />
    </svg>
  );
}

/** What you are in each world: a point, a line, a square, a cube, a cube in a cube. */
export function Rung({ level, className = 'fl-rung' }) {
  return (
    <svg viewBox="-8 -8 16 16" className={className} aria-hidden="true">
      {level === 0 && <circle r="1.8" fill="currentColor" />}
      {level === 1 && <path d="M-6 0H6" {...stroke} strokeWidth="1.5" />}
      {level === 2 && (
        <rect
          x="-5"
          y="-5"
          width="10"
          height="10"
          {...stroke}
          strokeWidth="1.3"
        />
      )}
      {level === 3 && (
        <path
          d="M-6 -2.5h8v8h-8zM-2 -6h8v8M-6 -2.5l4 -3.5M2 -2.5l4 -3.5M2 5.5l4 -3.5"
          {...stroke}
          strokeWidth="1.1"
        />
      )}
      {level === 4 && (
        <path
          d="M-6.5 -6.5h13v13h-13zM-2.5 -2.5h5v5h-5zM-6.5 -6.5l4 4M6.5 -6.5l-4 4M6.5 6.5l-4 -4M-6.5 6.5l4 -4"
          {...stroke}
          strokeWidth="1"
        />
      )}
    </svg>
  );
}
