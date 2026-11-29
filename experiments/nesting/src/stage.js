// The drawing: a 2D canvas, a camera that turns about the vertical, and the
// pointer. Not React; Nesting.jsx mounts this on a canvas and listens.
//
// It is drawn with strokes, back to front, because the diagram is a line
// drawing. A few hundred circles and struts need no 3D engine, start at once
// on a phone, and stay sharp at any pixel ratio.

import { LEVELS, ROWS } from './levels.js';
import { column, rowRadius, RISE } from './lattice.js';

/**
 * The ways of drawing it that are being tried. `lattice` is the one a host
 * gets by default; the others are there to be compared. See README.md.
 */
export const TAKES = Object.freeze({
  // Solid tetrahedra, drawn as the diagram draws its nodes: rings and struts.
  lattice: { hollow: false, shrink: 1 },
  // Solid, as touching balls, like stacked shot.
  packed: { hollow: false, shrink: 1, balls: true },
  // Each tetrahedron hangs small under one node of the last, and the camera
  // travels down through them a level at a time.
  descent: { hollow: true, shrink: 0.1, travel: true },
});

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (t) => t * t * (3 - 2 * t);
const MAX_TILT = 0.55;
const IDLE_SPIN = 0.12; // radians a second, when nobody is holding it
const SHADES = 16;

function parseColor(value) {
  const m = String(value).match(/[\d.]+/g) || [0, 0, 0];
  return [Number(m[0]), Number(m[1]), Number(m[2])];
}

function mix(a, b, t) {
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

export function createStage({ canvas, take = 'lattice', onSelect } = {}) {
  const config = TAKES[take] || TAKES.lattice;
  const model = column(config);
  const { nodes, edges, levels } = model;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas here.');

  const still =
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  // How far anything gets from the axis the whole thing turns on, and how far
  // each level does: the labels stand just outside that.
  const reach = (n) => Math.hypot(n.x, n.z) + n.r;
  const extent = Math.max(...nodes.map(reach));
  const levelReach = levels.map((_, i) =>
    Math.max(...nodes.filter((n) => n.level === i).map(reach)),
  );
  const top = nodes[0].r;
  const bottom = -levels[levels.length - 1].y + nodes[nodes.length - 1].r;

  const N = nodes.length;
  const M = edges.length;
  const sx = new Float32Array(N);
  const sy = new Float32Array(N);
  const sr = new Float32Array(N);
  const sz = new Float32Array(N);
  const depth = new Float32Array(N + M);
  const order = Array.from({ length: N + M }, (_, i) => i);
  const levelY = new Float32Array(levels.length);
  const labelX = new Float32Array(levels.length);

  const view = {
    yaw: 0.42,
    tilt: 0.13,
    spin: still ? 0 : IDLE_SPIN,
    travel: 0,
    travelTo: 0,
  };
  let selected = config.travel ? 0 : -1;
  let hover = -1;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let zoom = 1;
  let cx = 0;
  let cy = 0;
  let pitch = 20;
  let font = '12px serif';
  let fontPx = 12;
  let colors = null;
  let labelW = [];
  let sprites = null;
  let drag = null;
  let raf = 0;
  let last = 0;
  let dirty = true;
  let dead = false;

  /* ── measure ─────────────────────────────────────────────────────────── */

  function readStyle() {
    const style = getComputedStyle(canvas);
    const page = parseColor(style.backgroundColor);
    const ink = parseColor(style.color);
    colors = {
      page: mix(page, ink, 0),
      ink: mix(page, ink, 1),
      soft: mix(page, ink, 0.7),
      shade: Array.from({ length: SHADES }, (_, i) =>
        mix(page, ink, 0.2 + (0.8 * i) / (SHADES - 1)),
      ),
      raw: { page, ink },
      family: style.fontFamily,
      top: parseFloat(style.getPropertyValue('--nest-top')) || 0,
      bottom: parseFloat(style.getPropertyValue('--nest-bottom')) || 0,
      balls: ['--nest-ball-1', '--nest-ball-2', '--nest-ball-3'].map(
        (name) => style.getPropertyValue(name).trim() || 'gray',
      ),
    };
    sprites = null;
  }

  function resize() {
    const box = canvas.getBoundingClientRect();
    W = Math.max(1, box.width);
    H = Math.max(1, box.height);
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    readStyle();
    ctx.font = `100px ${colors.family}`;
    labelW = levels.map((level) => ctx.measureText(level.name).width);
    fit();
    dirty = true;
  }

  // Size the whole column, labels and all, to the room there is. Tilting it
  // spreads the rows down the screen and pushes the names outward, so the
  // fit is redone as it tilts and the camera seems to step back a little.
  function fit() {
    const margin = 14;
    const roomH = H - colors.top - colors.bottom - margin * 2;
    const roomW = W - margin * 2;
    cy = colors.top + margin + roomH / 2;
    if (config.travel) {
      setFont(clamp(W / 28, 12, 16));
      // Left of centre, to leave the names their room on the right.
      cx = W * 0.4;
      return;
    }
    const cosT = Math.cos(view.tilt);
    const sinT = Math.abs(Math.sin(view.tilt));
    const spread = levelReach[levels.length - 1] * sinT;
    zoom = roomH / ((top + bottom) * cosT + spread);
    let labelsW = 0;
    // The type follows the row pitch and the names' width follows the type,
    // so the width left for the lattice is found by going round a few times.
    for (let pass = 0; pass < 4; pass += 1) {
      setFont(clamp(zoom * RISE * 0.62, 10.5, 17));
      labelsW = 0;
      for (let i = 0; i < levels.length; i += 1) {
        labelsW = Math.max(
          labelsW,
          labelReach(i, cosT, sinT) * zoom +
            gapPx() +
            (labelW[i] * fontPx) / 100,
        );
      }
      const need = extent * zoom + labelsW;
      if (need <= roomW) break;
      zoom *= roomW / need;
    }
    const used = extent * zoom + labelsW;
    cx = margin + (roomW - used) / 2 + extent * zoom;
    // The spread is all at the bottom, where the rows are wide.
    cy -= (Math.sign(view.tilt) * spread * zoom) / 2;
    pitch = zoom * RISE * cosT;
  }

  // How far right the lattice comes at the height of level i's name. Seen
  // level, that is the row's own reach. Tilted, each row shows as an
  // ellipse, and a wider row below or above can come up alongside.
  function labelReach(i, cosT, sinT) {
    let out = levelReach[i];
    for (let k = 0; k < levels.length; k += 1) {
      if (k === i) continue;
      const gap = Math.abs(levels[k].y - levels[i].y) * cosT;
      const half = levelReach[k] * sinT + nodes[0].r;
      if (gap >= half) continue;
      out = Math.max(out, levelReach[k] * Math.sqrt(1 - (gap / half) ** 2));
    }
    return out;
  }

  function setFont(px) {
    fontPx = px;
    font = `${px}px ${colors.family}`;
    ctx.font = font;
  }

  const gapPx = () => fontPx * 0.7;

  /* ── the camera ──────────────────────────────────────────────────────── */

  // Where the camera looks and how close, for the take that travels: each
  // level framed in turn, with one long dive where a node opens into the
  // next tetrahedron.
  function frameFor(i) {
    const level = levels[i];
    const name = gapPx() + (labelW[i] * fontPx) / 100 + 14;
    return {
      x: level.x,
      y: level.y,
      z: level.z,
      zoom: Math.min(
        (W * 0.36) / (level.radius + 2.4 * level.scale),
        (W - cx - name) / (level.radius + 0.31 * level.scale),
      ),
      scale: level.scale,
    };
  }

  function camera() {
    if (!config.travel) {
      const mid = (top - bottom) / 2;
      return { x: 0, y: mid, z: 0, zoom, scale: 1 };
    }
    const t = clamp(view.travel, 0, levels.length - 1);
    const i = Math.min(Math.floor(t), levels.length - 2);
    const a = frameFor(i);
    const b = frameFor(i + 1);
    const s = smooth(t - i);
    const z = Math.exp(
      Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * s,
    );
    const ratio = a.zoom / b.zoom;
    // Move the target so that what is being dived at holds its course on
    // screen, instead of sliding off while the zoom catches up.
    const w =
      Math.abs(1 - ratio) < 1e-6 ? 1 - s : (a.zoom / z - ratio) / (1 - ratio);
    return {
      x: b.x + (a.x - b.x) * w,
      y: b.y + (a.y - b.y) * w,
      z: b.z + (a.z - b.z) * w,
      zoom: z,
      scale: Math.exp(
        Math.log(a.scale) + (Math.log(b.scale) - Math.log(a.scale)) * s,
      ),
    };
  }

  /* ── draw ────────────────────────────────────────────────────────────── */

  function ballSprites() {
    if (sprites) return sprites;
    sprites = [...colors.balls, colors.ink].map((color) => {
      const size = 96;
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      g.fillStyle = color;
      g.beginPath();
      g.arc(size / 2, size / 2, size / 2 - 1, 0, TAU);
      g.fill();
      const light = g.createRadialGradient(
        size * 0.36,
        size * 0.3,
        2,
        size / 2,
        size / 2,
        size / 2,
      );
      light.addColorStop(0, 'rgba(255,255,255,0.55)');
      light.addColorStop(0.5, 'rgba(255,255,255,0)');
      light.addColorStop(1, 'rgba(0,0,0,0.38)');
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = light;
      g.fillRect(0, 0, size, size);
      return c;
    });
    return sprites;
  }

  function draw() {
    const cam = camera();
    const cosY = Math.cos(view.yaw);
    const sinY = Math.sin(view.yaw);
    const cosT = Math.cos(view.tilt);
    const sinT = Math.sin(view.tilt);
    // A little perspective, across but not down: rows stay level however
    // tall the column is, and the near side still swells. It is capped, or
    // in the take that travels a node of the tetrahedron left behind would
    // swell to cover the screen.
    const persp = 0.026 / cam.scale;
    const span = (config.travel ? 6 : extent) * cam.scale;
    const ballR = config.balls ? 0.5 / 0.31 : 1;

    for (let n = 0; n < N; n += 1) {
      const node = nodes[n];
      const dx = node.x - cam.x;
      const dy = node.y - cam.y;
      const dz = node.z - cam.z;
      const xr = dx * cosY + dz * sinY;
      const zr = -dx * sinY + dz * cosY;
      const p = 1 + clamp(zr * persp, -0.25, 0.25);
      sx[n] = cx + xr * cam.zoom * p;
      sy[n] = cy - (dy * cosT - zr * sinT) * cam.zoom;
      sr[n] = node.r * ballR * cam.zoom * p;
      // Painted in order of true depth, but shaded by how far round the
      // back it is: tilting must not fade the whole bottom of the column.
      sz[n] = zr;
      depth[n] = dy * sinT + zr * cosT;
    }
    for (let e = 0; e < M; e += 1) {
      const [a, b] = edges[e];
      depth[N + e] = (depth[a] + depth[b]) / 2 - 1e-4 * cam.scale;
    }
    order.sort((a, b) => depth[a] - depth[b]);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colors.page;
    ctx.fillRect(0, 0, W, H);
    ctx.lineCap = 'round';

    // In the take that travels, a tetrahedron too small to make out is left
    // out, and comes up out of the paper as it grows.
    const groupAlpha = [0, 1, 2].map((g) => {
      if (!config.travel) return 1;
      const px = rowRadius(ROWS) * Math.pow(config.shrink, g) * cam.zoom;
      return smooth(clamp((px - 5) / 45, 0, 1));
    });

    const lit = selected >= 0 ? selected : hover;
    // Travelling, the tetrahedra already passed through are drawn as open
    // rings: seen from inside, their nodes are huge, and filled in they
    // would paper over the one in view.
    const inside = config.travel ? levels[Math.round(view.travel)].group : 0;
    const balls = config.balls ? ballSprites() : null;

    for (let k = 0; k < order.length; k += 1) {
      const id = order[k];
      if (id >= N) {
        if (balls) continue;
        const [a, b] = edges[id - N];
        const near = clamp(0.5 + (sz[a] + sz[b]) / (4 * span), 0, 1);
        const alpha = groupAlpha[nodes[b].group];
        if (alpha < 0.03) continue;
        const ax = sx[a];
        const ay = sy[a];
        const bx = sx[b];
        const by = sy[b];
        const len = Math.hypot(bx - ax, by - ay);
        if (len <= sr[a] + sr[b] || len > 4 * (W + H)) continue;
        if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > W) continue;
        if (Math.max(ay, by) < 0 || Math.min(ay, by) > H) continue;
        const ux = (bx - ax) / len;
        const uy = (by - ay) / len;
        ctx.strokeStyle = colors.shade[Math.round(near * alpha * (SHADES - 1))];
        ctx.lineWidth = 0.7 + 0.5 * near;
        ctx.beginPath();
        ctx.moveTo(ax + ux * sr[a], ay + uy * sr[a]);
        ctx.lineTo(bx - ux * sr[b], by - uy * sr[b]);
        ctx.stroke();
        continue;
      }
      const node = nodes[id];
      const near = clamp(0.5 + sz[id] / (2 * span), 0, 1);
      const alpha = groupAlpha[node.group];
      const r = sr[id];
      if (alpha < 0.03 || r < 0.3) continue;
      const x = sx[id];
      const y = sy[id];
      if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
      if (balls) {
        const sprite = balls[node.level === lit ? 3 : node.group];
        ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
        if (near < 0.98) {
          ctx.globalAlpha = (1 - near) * 0.42;
          ctx.fillStyle = colors.page;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        continue;
      }
      const shade = colors.shade[Math.round(near * alpha * (SHADES - 1))];
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.5, r - 0.5), 0, TAU);
      // So is the node a tetrahedron grows from, to show what is inside it.
      if (!(config.travel && (node.seed || node.group < inside))) {
        ctx.fillStyle = node.level === lit ? shade : colors.page;
        ctx.fill();
      }
      ctx.strokeStyle = shade;
      ctx.lineWidth = 0.8 + 0.6 * near;
      ctx.stroke();
    }

    // The names, down the right-hand edge as the diagram has them.
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let i = 0; i < levels.length; i += 1) {
      const level = levels[i];
      const dx = level.x - cam.x;
      const dz = level.z - cam.z;
      const zr = -dx * sinY + dz * cosY;
      const y = cy - ((level.y - cam.y) * cosT - zr * sinT) * cam.zoom;
      const axis = config.travel ? cx + (dx * cosY + dz * sinY) * cam.zoom : cx;
      const out = config.travel
        ? level.radius + level.scale * 0.31
        : labelReach(i, cosT, Math.abs(sinT));
      levelY[i] = y;
      labelX[i] = axis + out * cam.zoom + gapPx();
      const alpha = groupAlpha[level.group];
      if (alpha < 0.5 || y < -20 || y > H + 20) continue;
      if (config.travel && Math.abs(i - view.travel) > 4.5) continue;
      const on = i === lit;
      ctx.font = on ? `600 ${font}` : font;
      // A margin of paper round each name, for where the lattice runs behind.
      ctx.strokeStyle = colors.page;
      ctx.lineWidth = Math.max(3, fontPx * 0.36);
      ctx.lineJoin = 'round';
      ctx.strokeText(level.name, labelX[i], y);
      ctx.fillStyle = on ? colors.ink : colors.soft;
      ctx.fillText(level.name, labelX[i], y);
    }
  }

  /* ── time ────────────────────────────────────────────────────────────── */

  function tick(now) {
    raf = 0;
    if (dead) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    if (!drag || drag.mode !== 'turn') {
      // Let go, it coasts down to the idle turn and keeps that.
      view.spin +=
        ((still ? 0 : IDLE_SPIN) - view.spin) * Math.min(1, dt * 2.2);
      view.yaw += view.spin * dt;
      if (Math.abs(view.spin) > 0.002) dirty = true;
    }
    if (config.travel) {
      const gap = view.travelTo - view.travel;
      if (Math.abs(gap) > 0.0005) {
        view.travel += gap * Math.min(1, dt * (still ? 60 : 7));
        dirty = true;
      }
    }
    if (dirty) {
      dirty = false;
      draw();
    }
    schedule();
  }

  function schedule() {
    if (!raf && !dead && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function invalidate() {
    dirty = true;
    schedule();
  }

  /* ── choosing a level ────────────────────────────────────────────────── */

  function select(level, { quiet = false } = {}) {
    const next = clamp(Math.round(level), -1, levels.length - 1);
    if (config.travel) {
      view.travelTo = Math.max(0, next);
      if (selected === Math.max(0, next)) return invalidate();
      selected = Math.max(0, next);
    } else {
      if (next === selected) return;
      selected = next;
    }
    if (!quiet) onSelect?.(selected);
    invalidate();
  }

  function step(by) {
    if (selected < 0) select(by > 0 ? 0 : levels.length - 1);
    else select(clamp(selected + by, 0, levels.length - 1));
  }

  function levelAt(y) {
    let best = -1;
    let bestGap = config.travel ? Infinity : pitch * 0.6;
    for (let i = 0; i < levels.length; i += 1) {
      const gap = Math.abs(levelY[i] - y);
      if (gap < bestGap) {
        best = i;
        bestGap = gap;
      }
    }
    return best;
  }

  /* ── the pointer ─────────────────────────────────────────────────────── */

  function local(event) {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function onDown(event) {
    if (drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const at = local(event);
    const level = levelAt(at.y);
    drag = {
      id: event.pointerId,
      x0: at.x,
      y0: at.y,
      x: at.x,
      t: event.timeStamp,
      yaw0: view.yaw,
      tilt0: view.tilt,
      travel0: view.travelTo,
      onLabel: !config.travel && level >= 0 && at.x >= labelX[level] - 10,
      mode: null,
    };
    canvas.setPointerCapture?.(event.pointerId);
  }

  function onMove(event) {
    const at = local(event);
    if (!drag) {
      if (event.pointerType !== 'mouse' || config.travel) return;
      const level = levelAt(at.y);
      const over = level >= 0 && at.x >= labelX[level] - 10 ? level : -1;
      canvas.style.cursor = over >= 0 ? 'pointer' : 'grab';
      if (over !== hover) {
        hover = over;
        invalidate();
      }
      return;
    }
    if (event.pointerId !== drag.id) return;
    const dx = at.x - drag.x0;
    const dy = at.y - drag.y0;
    if (!drag.mode) {
      if (Math.hypot(dx, dy) < 6) return;
      if (drag.onLabel) drag.mode = 'scrub';
      else if (config.travel && Math.abs(dy) > Math.abs(dx))
        drag.mode = 'travel';
      else drag.mode = 'turn';
    }
    if (drag.mode === 'scrub') {
      const level = levelAt(at.y);
      if (level >= 0) select(level);
    } else if (drag.mode === 'travel') {
      view.travelTo = clamp(drag.travel0 - dy / 70, 0, levels.length - 1);
      const now = Math.round(view.travelTo);
      if (now !== selected) {
        selected = now;
        onSelect?.(selected);
      }
    } else {
      view.yaw = drag.yaw0 + dx * 0.009;
      if (!config.travel) {
        view.tilt = clamp(drag.tilt0 + dy * 0.006, -MAX_TILT, MAX_TILT);
        fit();
      }
      const dt = Math.max(1, event.timeStamp - drag.t) / 1000;
      view.spin = clamp(((at.x - drag.x) * 0.009) / dt, -6, 6);
    }
    drag.x = at.x;
    drag.t = event.timeStamp;
    invalidate();
  }

  function onUp(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const { mode, t } = drag;
    const at = local(event);
    drag = null;
    if (mode === 'travel') {
      view.travelTo = Math.round(view.travelTo);
    } else if (mode === 'turn') {
      // Held still before letting go: it stays put, then eases into the idle.
      if (event.timeStamp - t > 120 || still) view.spin = 0;
    } else if (!mode && event.type === 'pointerup') {
      const level = levelAt(at.y);
      if (config.travel) {
        if (level >= 0) select(level);
      } else {
        select(level === selected ? -1 : level);
      }
    }
    invalidate();
  }

  function onLeave() {
    if (hover < 0) return;
    hover = -1;
    invalidate();
  }

  function onWheel(event) {
    if (!config.travel) return;
    event.preventDefault();
    view.travelTo = clamp(
      view.travelTo + event.deltaY / 240,
      0,
      levels.length - 1,
    );
    const now = Math.round(view.travelTo);
    if (now !== selected) {
      selected = now;
      onSelect?.(selected);
    }
    invalidate();
  }

  function turn(by) {
    view.yaw += by;
    view.spin = 0;
    invalidate();
  }

  const observer =
    typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  observer?.observe(canvas);
  const onVisible = () => {
    last = performance.now();
    schedule();
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  document.addEventListener('visibilitychange', onVisible);
  // The names are set in a face that may still be on its way.
  document.fonts?.ready?.then(() => !dead && resize());

  resize();
  last = performance.now();
  schedule();

  return {
    levels: LEVELS,
    select,
    step,
    turn,
    get selected() {
      return selected;
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
