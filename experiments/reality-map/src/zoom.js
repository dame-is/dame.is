// The Simulation view: one track from the multiverse down to the question
// marks, with a camera that zooms along it. Not React; RealityMap.jsx mounts this on
// the canvas in place of the diagram (stage.js) and listens the same way.
//
// Each level is a line drawing of one thing (scenes.js). Seen from outside
// it is its outline; close enough, what it is made of shows inside it, and
// one of those parts is the next level. The camera only ever does one
// thing: head for that part until it fills the view, or back out again.
//
// It is the same pen as the diagram, on the same 2D canvas. Nothing is
// filled in, so nothing has to be sorted: every stroke is thrown into one
// of a dozen shades of ink and each shade is stroked once.

import { LEVELS } from './levels.js';
import { buildScenes } from './scenes.js';
import { TAU, clamp, mix, parseColor, smooth } from './ink.js';

const SHADES = 12;
const IDLE_SPIN = 0.1; // radians a second, when nobody is holding it
const TOP_SPEED = 5; // levels a second, on a long ride
// Where it opens: a planet, with somewhere to go both ways.
const HOME = LEVELS.findIndex((l) => l.name === 'Planet');

export function createZoom({ canvas, level = -1, onSelect } = {}) {
  const scenes = buildScenes();
  const last = scenes.length - 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas here.');

  const still =
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  const start = level >= 0 ? Math.min(level, last) : HOME;
  const view = {
    yaw: 0.5,
    spin: still ? 0 : IDLE_SPIN,
    travel: start,
    travelTo: start,
  };
  let selected = start;

  // What is to be drawn this frame, by shade.
  const lines = Array.from({ length: SHADES }, () => []);
  const rounds = Array.from({ length: SHADES }, () => []);
  const spots = Array.from({ length: SHADES }, () => []);
  const count = {
    lines: new Int32Array(SHADES),
    rounds: new Int32Array(SHADES),
    spots: new Int32Array(SHADES),
  };
  const marks = [];
  const railY = new Float32Array(scenes.length);

  let W = 0;
  let H = 0;
  let dpr = 1;
  let cx = 0;
  let cy = 0;
  let fit = 100; // pixels to a scene's radius, when it fills the view
  let railX = 0;
  let colors = null;
  let drag = null;
  let pinch = null;
  const fingers = new Map();
  let raf = 0;
  let then = 0;
  let clock = 0; // seconds of motion so far; it stands still for reduced motion
  let moving = false; // whether anything in view moves by itself
  let dirty = true;
  let dead = false;

  /* ── measure ─────────────────────────────────────────────────────────── */

  function resize() {
    const box = canvas.getBoundingClientRect();
    W = Math.max(1, box.width);
    H = Math.max(1, box.height);
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const style = getComputedStyle(canvas);
    const page = parseColor(style.backgroundColor);
    const ink = parseColor(style.color);
    const top = parseFloat(style.getPropertyValue('--map-top')) || 0;
    const bottom = parseFloat(style.getPropertyValue('--map-bottom')) || 0;
    colors = {
      page: mix(page, ink, 0),
      ink: mix(page, ink, 1),
      soft: mix(page, ink, 0.45),
      shade: Array.from({ length: SHADES }, (_, i) =>
        mix(page, ink, 0.1 + (0.9 * i) / (SHADES - 1)),
      ),
      family: style.fontFamily,
    };
    // The rail of levels runs down the right-hand edge, and the drawing
    // has what is left.
    const rail = 40;
    const roomW = W - rail - 12;
    const roomH = H - top - bottom - 16;
    cx = 12 + roomW / 2;
    cy = top + 8 + roomH / 2;
    fit = Math.min(roomW, roomH) * 0.47;
    railX = W - rail / 2 - 2;
    const pitch = Math.min(16, (roomH - 24) / (scenes.length + 1));
    const tall = pitch * (scenes.length - 1) + pitch;
    let y = cy - tall / 2;
    scenes.forEach((_, i) => {
      // A wider step between the diagram's three triangles.
      if (i && LEVELS[i].group !== LEVELS[i - 1].group) y += pitch * 0.5;
      railY[i] = y;
      y += pitch;
    });
    dirty = true;
  }

  /* ── draw ────────────────────────────────────────────────────────────── */

  // The camera for this frame, set once by draw() and read by everything
  // below it.
  const cam = { cosY: 1, sinY: 0, cosT: 1, sinT: 0, px: 100, zk: 0 };
  const at = { x: 0, y: 0, d: 0, p: 1 };

  // A point given relative to what the camera looks at, to the screen.
  function project(x, y, z) {
    const xr = x * cam.cosY + z * cam.sinY;
    const zr = -x * cam.sinY + z * cam.cosY;
    const yt = y * cam.cosT - zr * cam.sinT;
    const d = y * cam.sinT + zr * cam.cosT;
    const p = 1 + clamp(d * cam.zk, -0.28, 0.28);
    at.x = cx + xr * cam.px * p;
    at.y = cy - yt * cam.px * p;
    at.d = d;
    at.p = p;
  }

  // One drawing, placed at (fx, fy, fz) at size fs and turned by m, into
  // the shades. `alpha` is how much of it there is; (zc, zs) is the ball
  // whose near side is dark and far side light.
  function emit(sk, fx, fy, fz, fs, m, alpha, zc, zs, dotScale) {
    const top = SHADES - 1;
    const { segs, rings, dots } = sk;
    for (let n = 0; n < segs.length; n += 6) {
      let ax = segs[n];
      let ay = segs[n + 1];
      let az = segs[n + 2];
      let bx = segs[n + 3];
      let by = segs[n + 4];
      let bz = segs[n + 5];
      if (m) {
        const x1 = m[0] * ax + m[1] * ay + m[2] * az;
        const y1 = m[3] * ax + m[4] * ay + m[5] * az;
        az = m[6] * ax + m[7] * ay + m[8] * az;
        ax = x1;
        ay = y1;
        const x2 = m[0] * bx + m[1] * by + m[2] * bz;
        const y2 = m[3] * bx + m[4] * by + m[5] * bz;
        bz = m[6] * bx + m[7] * by + m[8] * bz;
        bx = x2;
        by = y2;
      }
      project(fx + fs * ax, fy + fs * ay, fz + fs * az);
      const x1 = at.x;
      const y1 = at.y;
      const d1 = at.d;
      project(fx + fs * bx, fy + fs * by, fz + fs * bz);
      const x2 = at.x;
      const y2 = at.y;
      if ((x1 < 0 && x2 < 0) || (x1 > W && x2 > W)) continue;
      if ((y1 < 0 && y2 < 0) || (y1 > H && y2 > H)) continue;
      const near = clamp(0.5 + ((d1 + at.d) / 2 - zc) / (2 * zs), 0, 1);
      const b = Math.round(alpha * (0.4 + 0.6 * near) * top);
      if (b < 1) continue;
      const out = lines[b];
      const k = count.lines[b];
      out[k] = x1;
      out[k + 1] = y1;
      out[k + 2] = x2;
      out[k + 3] = y2;
      count.lines[b] = k + 4;
    }
    for (let n = 0; n < rings.length; n += 4) {
      let x = rings[n];
      let y = rings[n + 1];
      let z = rings[n + 2];
      if (m) {
        const x1 = m[0] * x + m[1] * y + m[2] * z;
        const y1 = m[3] * x + m[4] * y + m[5] * z;
        z = m[6] * x + m[7] * y + m[8] * z;
        x = x1;
        y = y1;
      }
      project(fx + fs * x, fy + fs * y, fz + fs * z);
      const r = rings[n + 3] * fs * cam.px * at.p;
      if (r > 6 * (W + H)) continue;
      if (at.x + r < 0 || at.x - r > W || at.y + r < 0 || at.y - r > H)
        continue;
      const near = clamp(0.5 + (at.d - zc) / (2 * zs), 0, 1);
      const b = Math.round(alpha * (0.4 + 0.6 * near) * top);
      if (b < 1) continue;
      const out = rounds[b];
      const k = count.rounds[b];
      out[k] = at.x;
      out[k + 1] = at.y;
      out[k + 2] = r;
      count.rounds[b] = k + 3;
    }
    for (let n = 0; n < dots.length; n += 4) {
      let x = dots[n];
      let y = dots[n + 1];
      let z = dots[n + 2];
      if (m) {
        const x1 = m[0] * x + m[1] * y + m[2] * z;
        const y1 = m[3] * x + m[4] * y + m[5] * z;
        z = m[6] * x + m[7] * y + m[8] * z;
        x = x1;
        y = y1;
      }
      project(fx + fs * x, fy + fs * y, fz + fs * z);
      if (at.x < 0 || at.x > W || at.y < 0 || at.y > H) continue;
      const near = clamp(0.5 + (at.d - zc) / (2 * zs), 0, 1);
      spot(
        at.x,
        at.y,
        dots[n + 3] * dotScale * (0.75 + 0.5 * near),
        alpha * (0.4 + 0.6 * near),
      );
    }
  }

  // One turn after another, as one.
  function times(a, b) {
    const out = new Array(9);
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        out[r * 3 + c] =
          a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
      }
    }
    return out;
  }

  function spot(x, y, size, alpha) {
    const b = Math.round(alpha * (SHADES - 1));
    if (b < 1) return;
    const out = spots[b];
    const k = count.spots[b];
    out[k] = x;
    out[k + 1] = y;
    out[k + 2] = size;
    count.spots[b] = k + 3;
  }

  // A scene's own turn about its upright, as it stands now.
  function turnOf(scene) {
    if (!scene.spin) return null;
    const c = Math.cos(scene.spin * clock);
    const s = Math.sin(scene.spin * clock);
    return [c, 0, s, 0, 1, 0, -s, 0, c];
  }

  // Where a part of a scene is, once the scene has turned.
  const place = [0, 0, 0];
  function placeOf(part, m) {
    place[0] = m ? m[0] * part.x + m[2] * part.z : part.x;
    place[1] = part.y;
    place[2] = m ? m[6] * part.x + m[8] * part.z : part.z;
    return place;
  }

  function draw() {
    const t = clamp(view.travel, 0, last);
    const i = Math.min(Math.floor(t), last - 1);
    const f = t - i;

    // Move what moves by itself, in the three scenes that can be in view.
    moving = false;
    const turns = [];
    for (let k = 0; k < 3 && i + k <= last; k += 1) {
      const scene = scenes[i + k];
      scene.live?.(clock);
      turns.push(turnOf(scene));
      if (scene.live || scene.spin) moving = true;
    }

    // Heading into a part: the zoom grows evenly, and the camera slides to
    // the part at the pace that keeps it steady on screen.
    const into = scenes[i].kids[0];
    const [ix, iy, iz] = placeOf(into, turns[0]);
    const z = Math.pow(into.r, -f);
    const w = (1 / z - into.r) / (1 - into.r);
    const tx = ix * (1 - w);
    const ty = iy * (1 - w);
    const tz = iz * (1 - w);
    const tilt =
      scenes[i].tilt + (scenes[i + 1].tilt - scenes[i].tilt) * smooth(f);

    cam.cosY = Math.cos(view.yaw);
    cam.sinY = Math.sin(view.yaw);
    cam.cosT = Math.cos(tilt);
    cam.sinT = Math.sin(tilt);
    cam.px = fit * z;
    cam.zk = 0.2 * z;

    // Where this level, the next and the one after sit, measured from what
    // the camera looks at, in this level's units. frames[3] is only there
    // to say how big the one after that has got.
    const frames = [{ x: -tx, y: -ty, z: -tz, s: 1 }];
    for (let k = 1; k <= 3; k += 1) {
      const parent = frames[k - 1];
      const part = scenes[i + k - 1]?.kids[0];
      if (!part || i + k > last) break;
      const [x, y, zz] = placeOf(part, turns[k - 1]);
      frames.push({
        x: parent.x + parent.s * x,
        y: parent.y + parent.s * y,
        z: parent.z + parent.s * zz,
        s: parent.s * part.r,
      });
    }
    // How big each is on screen, against the view: 1 fills it.
    const size = (k) => (frames[k] ? z * frames[k].s : 0);
    const appear = (k) => smooth(clamp((size(k) - 0.14) / 0.46, 0, 1));
    const vanish = (k) => smooth(clamp((size(k + 1) - 0.5) / 0.5, 0, 1));

    count.lines.fill(0);
    count.rounds.fill(0);
    count.spots.fill(0);
    marks.length = 0;

    let above = 0;
    for (let k = 0; k < 3 && frames[k]; k += 1) {
      const j = i + k;
      const scene = scenes[j];
      const fr = frames[k];
      const turn = turns[k];
      const inside = appear(k) * (1 - vanish(k));
      const outline = (1 - vanish(k)) * Math.max(above, appear(k));
      above = inside;
      if (outline < 0.03) continue;

      project(fr.x, fr.y, fr.z);
      const zc = at.d;
      const dotScale = clamp(Math.sqrt(size(k)), 0.6, 2.4);
      emit(
        scene.out,
        fr.x,
        fr.y,
        fr.z,
        fr.s,
        turn,
        outline,
        zc,
        fr.s,
        dotScale,
      );
      if (scene.mark) {
        // The question mark stands for what is inside, and gives way to it.
        const open = scene.kids.length ? 1 - appear(k) : 1;
        project(fr.x, fr.y, fr.z);
        marks.push([
          scene.mark,
          at.x,
          at.y,
          fr.s * cam.px * 1.1,
          outline * open,
        ]);
      }
      if (inside < 0.03) continue;
      emit(scene.in, fr.x, fr.y, fr.z, fr.s, turn, inside, zc, fr.s, dotScale);

      const next = scenes[j + 1];
      if (!next) continue;
      // The part the track goes into is drawn as a scene of its own, by the
      // next turn of this loop; the last scene drawn has to draw its own.
      const from = k < 2 && frames[k + 1] ? 1 : 0;
      for (let n = from; n < scene.kids.length; n += 1) {
        const part = scene.kids[n];
        const [x, y, zz] = placeOf(part, turn);
        const px = fr.x + fr.s * x;
        const py = fr.y + fr.s * y;
        const pz = fr.z + fr.s * zz;
        const ps = fr.s * part.r;
        const r = ps * cam.px;
        if (r < 0.4) continue;
        if (r < 3.2) {
          // Too small to be more than a speck.
          project(px, py, pz);
          if (at.x < 0 || at.x > W || at.y < 0 || at.y > H) continue;
          const near = clamp(0.5 + (at.d - zc) / (2 * fr.s), 0, 1);
          spot(at.x, at.y, Math.max(1.1, r * 0.9), inside * (0.4 + 0.6 * near));
          continue;
        }
        // A part turns with the scene it is part of, as well as its own way.
        const m = turn && part.m ? times(turn, part.m) : turn || part.m;
        emit(next.out, px, py, pz, ps, m, inside, zc, fr.s, 1);
        if (next.mark && r > 7) {
          project(px, py, pz);
          marks.push([next.mark, at.x, at.y, r * at.p * 1.1, inside]);
        }
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colors.page;
    ctx.fillRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let b = 1; b < SHADES; b += 1) {
      const nl = count.lines[b];
      const nr = count.rounds[b];
      const ns = count.spots[b];
      if (nl || nr) {
        const l = lines[b];
        const c = rounds[b];
        ctx.beginPath();
        for (let k = 0; k < nl; k += 4) {
          ctx.moveTo(l[k], l[k + 1]);
          ctx.lineTo(l[k + 2], l[k + 3]);
        }
        for (let k = 0; k < nr; k += 3) {
          ctx.moveTo(c[k] + c[k + 2], c[k + 1]);
          ctx.arc(c[k], c[k + 1], c[k + 2], 0, TAU);
        }
        ctx.strokeStyle = colors.shade[b];
        ctx.lineWidth = 0.9 + (0.5 * b) / (SHADES - 1);
        ctx.stroke();
      }
      if (ns) {
        const s = spots[b];
        ctx.beginPath();
        for (let k = 0; k < ns; k += 3) {
          const r = s[k + 2];
          if (r < 1.3) {
            ctx.rect(s[k] - r, s[k + 1] - r, r * 2, r * 2);
          } else {
            ctx.moveTo(s[k] + r, s[k + 1]);
            ctx.arc(s[k], s[k + 1], r, 0, TAU);
          }
        }
        ctx.fillStyle = colors.shade[b];
        ctx.fill();
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [text, x, y, px, alpha] of marks) {
      const b = Math.round(alpha * (SHADES - 1));
      if (b < 1 || px < 6 || px > 4000) continue;
      ctx.font = `${px}px ${colors.family}`;
      ctx.fillStyle = colors.shade[b];
      ctx.fillText(text, x, y + px * 0.04);
    }
    drawRail();
  }

  // The track itself: a mark a level down the right-hand edge, the one the
  // camera is nearest filled in.
  function drawRail() {
    const here = clamp(view.travel, 0, last);
    for (let i = 0; i < scenes.length; i += 1) {
      const on = i === selected;
      ctx.beginPath();
      ctx.arc(railX, railY[i], on ? 5 : 2.6, 0, TAU);
      if (on) {
        ctx.fillStyle = colors.ink;
        ctx.fill();
      } else {
        ctx.strokeStyle = colors.soft;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    // And where the camera actually is, between marks, while it rides.
    const a = Math.min(Math.floor(here), last - 1);
    const y = railY[a] + (railY[a + 1] - railY[a]) * (here - a);
    if (Math.abs(here - selected) > 0.02) {
      ctx.beginPath();
      ctx.moveTo(railX - 9, y);
      ctx.lineTo(railX + 9, y);
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /* ── time ────────────────────────────────────────────────────────────── */

  function tick(now) {
    raf = 0;
    if (dead) return;
    const dt = Math.min(0.05, (now - then) / 1000 || 0);
    then = now;
    if (!still) {
      clock += dt;
      if (moving) dirty = true;
    }
    if (!drag || drag.mode !== 'turn') {
      view.spin +=
        ((still ? 0 : IDLE_SPIN) - view.spin) * Math.min(1, dt * 2.2);
      view.yaw += view.spin * dt;
      if (Math.abs(view.spin) > 0.002) dirty = true;
    }
    const left = view.travelTo - view.travel;
    if (Math.abs(left) > 0.0004) {
      // Eased when it is close, and held to a steady pace on a long ride so
      // the levels between can be seen going by.
      const pace = still ? 1e3 : TOP_SPEED * dt;
      view.travel += clamp(left * Math.min(1, dt * 7), -pace, pace);
      if (still) view.travel = view.travelTo;
      dirty = true;
    } else if (left) {
      view.travel = view.travelTo;
      dirty = true;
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

  /* ── moving along the track ──────────────────────────────────────────── */

  function settle() {
    const now = clamp(Math.round(view.travelTo), 0, last);
    if (now === selected) return;
    selected = now;
    onSelect?.(selected);
  }

  function travel(to) {
    view.travelTo = clamp(to, 0, last);
    settle();
    invalidate();
  }

  function select(to) {
    // There is always a level in view here, so "none" is not on offer.
    if (to < 0) return;
    travel(Math.round(to));
  }

  const step = (by) => select(clamp(selected + by, 0, last));

  function railLevel(y) {
    let best = 0;
    for (let i = 1; i < scenes.length; i += 1) {
      if (Math.abs(railY[i] - y) < Math.abs(railY[best] - y)) best = i;
    }
    return best;
  }

  /* ── the pointer ─────────────────────────────────────────────────────── */

  function local(event) {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  const spread = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };

  function onDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const p = local(event);
    fingers.set(event.pointerId, p);
    canvas.setPointerCapture?.(event.pointerId);
    if (fingers.size === 2) {
      // Two fingers: spreading them goes in, pinching comes out.
      pinch = { spread: spread(), from: view.travelTo };
      drag = null;
      return;
    }
    if (fingers.size > 2) return;
    drag = {
      id: event.pointerId,
      x0: p.x,
      y0: p.y,
      x: p.x,
      t: event.timeStamp,
      yaw0: view.yaw,
      from: view.travelTo,
      mode: p.x > railX - 24 ? 'rail' : null,
    };
    if (drag.mode === 'rail') select(railLevel(p.y));
  }

  function onMove(event) {
    const p = local(event);
    if (fingers.has(event.pointerId)) fingers.set(event.pointerId, p);
    if (pinch && fingers.size >= 2) {
      travel(pinch.from + Math.log2(spread() / pinch.spread) * 1.5);
      return;
    }
    if (!drag) {
      if (event.pointerType === 'mouse') {
        canvas.style.cursor = p.x > railX - 24 ? 'pointer' : 'grab';
      }
      return;
    }
    if (event.pointerId !== drag.id) return;
    const dx = p.x - drag.x0;
    const dy = p.y - drag.y0;
    if (!drag.mode) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.mode = Math.abs(dy) > Math.abs(dx) ? 'travel' : 'turn';
    }
    if (drag.mode === 'rail') {
      select(railLevel(p.y));
    } else if (drag.mode === 'travel') {
      // Dragging down goes down a level and dragging up goes up one: the
      // same way as the two arrows, and as the marks on the rail.
      travel(drag.from + dy / 90);
    } else {
      view.yaw = drag.yaw0 + dx * 0.009;
      const dt = Math.max(1, event.timeStamp - drag.t) / 1000;
      view.spin = clamp(((p.x - drag.x) * 0.009) / dt, -6, 6);
    }
    drag.x = p.x;
    drag.t = event.timeStamp;
    invalidate();
  }

  function onUp(event) {
    fingers.delete(event.pointerId);
    if (pinch) {
      if (fingers.size < 2) {
        pinch = null;
        travel(Math.round(view.travelTo));
      }
      return;
    }
    if (!drag || event.pointerId !== drag.id) return;
    const { mode, t } = drag;
    drag = null;
    if (mode === 'travel') travel(Math.round(view.travelTo));
    else if (mode === 'turn' && (event.timeStamp - t > 120 || still))
      view.spin = 0;
    invalidate();
  }

  let wheelRest = 0;
  function onWheel(event) {
    event.preventDefault();
    // Scrolling down goes down a level, the same way as a drag. A
    // trackpad's pinch arrives here too, as a wheel with ctrl held, and
    // that one is a zoom: spreading the fingers goes in.
    const by = event.ctrlKey ? -event.deltaY / 60 : event.deltaY / 260;
    travel(view.travelTo + by);
    clearTimeout(wheelRest);
    wheelRest = setTimeout(() => travel(Math.round(view.travelTo)), 260);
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
    then = performance.now();
    schedule();
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  document.addEventListener('visibilitychange', onVisible);
  document.fonts?.ready?.then(() => !dead && resize());

  resize();
  then = performance.now();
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
      clearTimeout(wheelRest);
      observer?.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVisible);
      canvas.style.cursor = '';
    },
  };
}
