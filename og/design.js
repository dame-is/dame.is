// The dynamic Open Graph card design, shared by the /api/og serverless
// function and the local sample renderer. Framework-free: builds a satori
// element tree with a tiny hyperscript helper so it works the same in a plain
// Node script and inside @vercel/og.
//
// The look is a "notebook / design-layout" page drawn straight from the site's
// own system (src/styles/theme.css, the ruled home hero in src/styles/app.css):
//   • warm paper ground, Crimson Pro serif throughout, moss accent
//   • a VISIBLE baseline grid — coarse rules for headings, half-pitch rules for
//     body copy — with every line locked so its baseline rests on a rule
//     (descenders dip below, like writing on ruled paper)
//   • "dame.is" leads a spaced breadcrumb; the big text is just the page's
//     gerund (accent italic). No repeated wordmarks.
//   • marginalia instead of a footer: the day-of-life "folio" (a notebook page
//     number) and the page's AT-Protocol NSID
//   • the current sky-avatar rides beside the breadcrumb as a graphic that
//     crosses the top rule, so cards drift through the day like the favicon
//
// The home card is a table-of-contents "index" of the site's surfaces, each
// paired with its lexicon, cascading and fading down the page.

// ── which layout ships ──────────────────────────────────────────────────────
// SUBPAGE: 's4' (day-of-life gutter, content flush to a divider) | 's0' (clean)
// HOME:    'h4' (index of surfaces)                              | 'h1' (hero)
const SUBPAGE_LAYOUT = 's4';
const HOME_LAYOUT = 'h4';
const SHOW_AVATAR = true;

// ── palettes (light + dark, from theme.css) ─────────────────────────────────
// These fixed warm-paper palettes are the fallback / debug themes; the live
// cards derive their palette from the current hour's SKY theme instead (see
// themeFromSky below and api/og.js), so a card drifts through the day in
// lockstep with the site, the favicon, and the baked-in sky-avatar.
export const THEMES = {
  light: { page: '#f1ead4', ink: '#1d2419', inkSoft: '#364034', inkMuted: '#6f6e58', inkFaint: '#9d9784', rule: '#cabf9f', accent: '#5e7a47', tan: '#a88c5f', grid: 'rgba(29,36,25,0.14)', gridStrong: 'rgba(29,36,25,0.24)', gridFine: 'rgba(29,36,25,0.09)' },
  dark: { page: '#1d2419', ink: '#ece4cb', inkSoft: '#d2c9ac', inkMuted: '#9a9377', inkFaint: '#6a6450', rule: '#3a4232', accent: '#a3b486', tan: '#c9a87a', grid: 'rgba(236,228,203,0.12)', gridStrong: 'rgba(236,228,203,0.22)', gridFine: 'rgba(236,228,203,0.09)' },
};

// Map a sky-theme palette (src/lib/skyTheme.js → paletteForHour) onto the card's
// design tokens, so the OG card uses the exact same hour-derived colors the app
// paints with. The sky palette already ships hex tokens for page/ink/accent/…;
// the visible baseline grid is drawn from the ink color at the same alphas the
// fixed themes use (a touch stronger by day, when the page is light).
export function themeFromSky(palette) {
  const v = (palette && palette.vars) || {};
  const ink = v['--sky-ink'] || '#1d2419';
  const [ir, ig, ib] = hexRgb(ink);
  const inkA = (a) => `rgba(${ir},${ig},${ib},${a})`;
  const day = Boolean(palette && palette.day);
  return {
    page: v['--sky-page'] || THEMES.light.page,
    ink,
    inkSoft: v['--sky-ink-soft'] || THEMES.light.inkSoft,
    inkMuted: v['--sky-ink-muted'] || THEMES.light.inkMuted,
    inkFaint: v['--sky-ink-faint'] || THEMES.light.inkFaint,
    rule: v['--sky-rule'] || THEMES.light.rule,
    accent: v['--sky-accent'] || THEMES.light.accent,
    tan: v['--sky-tan'] || THEMES.light.tan,
    grid: inkA(day ? 0.14 : 0.12),
    gridStrong: inkA(day ? 0.24 : 0.22),
    gridFine: inkA(0.09),
  };
}

// ── geometry ────────────────────────────────────────────────────────────────
const W = 1200, H = 630;
const P = 70;    // coarse baseline unit (9 rows)
const HP = 35;   // half-pitch — an exact subdivision, so tighter body rules
                 // always coincide with the coarse grid (nothing drifts)
const PAD = 90;  // page margin (vertical guides live here)
const R = 0.752; // baseline ratio for line-height:1 Crimson Pro (calibrated)
const LE = 6;    // "edge" lift — breadcrumb / folio / nsid sit close to the rule

// satori requires every <div> with >1 child to declare an explicit display —
// default divs to flex and drop nullish children so callers can use `cond &&`.
const h = (type, props = {}, ...children) => {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  const style = { ...(props.style || {}) };
  if (type === 'div' && style.display === undefined) style.display = 'flex';
  return { type, props: { ...props, style, children: kids } };
};

const hexRgb = (x) => { x = x.replace('#', ''); return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)); };
// blend two hex colors; used for the home index's cascade-fade toward paper.
const mix = (a, b, tt) => { const A = hexRgb(a), B = hexRgb(b); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * tt)).join(',')})`; };

// The visible grid: coarse rules across the whole card + optional half-pitch
// rules within given y-bands (only where they don't already fall on a coarse
// rule) + vertical guides.
function gridLayer(t, { halfBands = [], verticals = [PAD, W - PAD] } = {}) {
  const kids = [];
  for (let y = P; y < H; y += P) kids.push(h('div', { style: { position: 'absolute', left: 0, top: y, width: W, height: 1, background: t.grid } }));
  for (const b of halfBands) for (let y = b.from; y < b.to + 0.5; y += HP) if (y % P !== 0) kids.push(h('div', { style: { position: 'absolute', left: 0, top: y, width: W, height: 1, background: t.gridFine } }));
  for (const v of verticals) {
    const x = typeof v === 'object' ? v.x : v;
    kids.push(h('div', { style: { position: 'absolute', left: x, top: 0, width: 1, height: H, background: (typeof v === 'object' && v.strong) ? t.gridStrong : t.grid } }));
  }
  return h('div', { style: { position: 'absolute', left: 0, top: 0, width: W, height: H, display: 'flex' } }, ...kids);
}

// A single line of text whose BASELINE sits at `by` (line-height:1, so the
// baseline is `R*size` below the box top — we back that out here).
function at(text, { size, by, left = PAD, right, weight = 600, italic = false, color, ls }) {
  const style = { position: 'absolute', top: by - R * size, fontSize: size, lineHeight: 1, fontWeight: weight, fontStyle: italic ? 'italic' : 'normal', color, fontFamily: 'Crimson Pro' };
  if (ls) style.letterSpacing = ls;
  if (right !== undefined) style.right = right; else style.left = left;
  return h('div', { style }, text);
}

// A baseline-aligned flex row (mixed colors, e.g. the breadcrumb). Same size
// throughout so all children share one baseline at `by`.
//
// `align: 'center'` is for the one row whose children are deliberately not the
// same size: a word set beside a much bigger one shares its baseline and so
// sits at the bottom of it, which reads as having fallen off. Centering the
// boxes puts it against the middle of the big word instead.
function rowAt(children, { size, by, left = PAD, gap = 16, align = 'baseline' }) {
  return h('div', { style: { position: 'absolute', left, top: by - R * size, height: size, display: 'flex', alignItems: align, gap, fontSize: size, lineHeight: 1, fontFamily: 'Crimson Pro' } }, ...children);
}

// The sky-avatar as a graphic: vertically centered on the breadcrumb text so
// it crosses the top rule rather than sitting on it.
function avatarMark(t, avatarUri, { textBaseline, size = 28, left = PAD, box = 46 }) {
  if (!avatarUri) return null;
  const capCenter = textBaseline - 0.36 * size;
  return h('img', { src: avatarUri, width: box, height: box, style: { position: 'absolute', left, top: capCenter - box / 2, border: `1px solid ${t.rule}` } });
}

// dame.is / {gerund} / {leaf} — the breadcrumb a RECORD card wears, where the
// section term echoes the site's own .gerund treatment (accent italic) and
// anything past it is the leaf's own name in plain ink. Distinct from
// breadcrumbParts below, which is the page-card form: there the last segment is
// the subject, here the gerund is.
function recordCrumb(t, gerund, leaf) {
  const parts = [
    h('div', { style: { color: t.inkFaint } }, 'dame.is'),
    h('div', { style: { color: t.inkFaint } }, '/'),
    h('div', { style: { color: t.accent, fontStyle: 'italic', fontWeight: 600 } }, gerund),
  ];
  if (leaf) {
    parts.push(h('div', { style: { color: t.inkFaint } }, '/'));
    parts.push(h('div', { style: { color: t.inkSoft, fontWeight: 600 } }, leaf));
  }
  return parts;
}

// dame.is / seg / seg — spaced breadcrumb, last segment emphasized.
function breadcrumbParts(t, segs) {
  const parts = [h('div', { style: { color: t.inkFaint } }, 'dame.is')];
  segs.forEach((s, i) => {
    parts.push(h('div', { style: { color: t.inkFaint } }, '/'));
    parts.push(h('div', { style: { color: i === segs.length - 1 ? t.inkSoft : t.inkMuted, fontWeight: i === segs.length - 1 ? 600 : 400 } }, s));
  });
  return parts;
}

// Rough word-wrap to a pixel width (Crimson Pro avg advance ≈ 0.49·size). Good
// enough for the short, known page descriptions; each resulting line is then
// placed on its own half-rule so the body copy sits on ruled paper.
function wrapText(text, size, maxWidth) {
  const per = size * 0.49;
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (next.length * per > maxWidth && line) { lines.push(line); line = w; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// Crimson Pro 400's advance widths in thousandths of an em: printable ASCII
// from the space to the tilde, then the punctuation the page typesets.
// Measured once in Chromium from the woff in og/assets/fonts.js. The quote
// card breaks lines with these rather than wrapText's average, because it
// sets prose a reader chose at up to headline size: the average runs a fifth
// wide on ordinary prose (0.40em a character, not 0.49) and still too narrow
// for a line of capitals or m's, which ran off the edge of the card.
const ADVANCE = [188,260,409,515,468,738,696,229,352,352,430,527,229,364,229,357,565,332,477,475,511,472,508,461,538,508,229,229,527,527,527,350,884,568,547,590,666,543,494,633,656,303,303,574,499,830,658,670,502,670,554,468,544,648,571,919,568,528,521,317,357,316,527,395,586,463,514,415,526,439,296,483,537,262,247,478,263,804,537,496,524,512,355,393,331,530,461,735,470,461,424,360,268,360,527];
const ADVANCE_MORE = { '“': 418, '”': 418, '‘': 238, '’': 238, '—': 977, '–': 488, '…': 639 };
// Anything else (an accented capital, a CJK character, an emoji) is counted
// as wide as the widest lowercase letter, so it can only break a line early.
const ADVANCE_OTHER = 810;

/** How wide `text` sets at `size`px in Crimson Pro 400, kerning aside. */
export function textWidth(text, size) {
  let units = 0;
  for (const ch of String(text || '')) {
    const c = ch.charCodeAt(0);
    units += c >= 32 && c <= 126 ? ADVANCE[c - 32] : ADVANCE_MORE[ch] ?? ADVANCE_OTHER;
  }
  return (units * size) / 1000;
}

/** wrapText, broken on measured widths. 2% is left for kerning. */
function wrapMeasured(text, size, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const room = maxWidth * 0.98;
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(next, size) > room && line) { lines.push(line); line = w; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// The big gerund shrinks for longer labels so it never runs past the column.
function titleSize(label, base, maxChars) {
  const n = (label || '').length;
  return n <= maxChars ? base : Math.max(70, Math.round(base * (maxChars / n)));
}

// A record card's title is a real headline (a full sentence, not a one-word
// gerund), so it wraps across lines. Shrink the size until it fits within
// `maxLines`, then hard-truncate with an ellipsis if it still overflows.
function fitHeadline(text, maxWidth, maxLines, base = 58, min = 40) {
  let size = base;
  let lines = wrapText(text, size, maxWidth);
  while (lines.length > maxLines && size > min) {
    size -= 2;
    lines = wrapText(text, size, maxWidth);
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    const last = lines[maxLines - 1].replace(/\s+\S*$/, '');
    lines[maxLines - 1] = `${last}…`;
  }
  return { size, lines };
}

function shell(t, children, opts) {
  return h('div', { style: { position: 'relative', display: 'flex', width: W, height: H, background: t.page, fontFamily: 'Crimson Pro' } },
    gridLayer(t, opts), ...children.flat().filter(Boolean));
}

// ── SUB-PAGE: S0 (clean) ────────────────────────────────────────────────────
function subCardS0(t, { segs, label, subtitle, nsid, avatarUri, folio }) {
  const bcBy = P - LE;
  const size = titleSize(label, 116, 11);
  const descLines = wrapText(subtitle, 26, 620).slice(0, 4);
  const bandTo = 5 * P + descLines.length * HP;
  return shell(t, [
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: PAD }),
    rowAt(breadcrumbParts(t, segs), { size: 28, by: bcBy, left: avatarUri ? PAD + 46 + 18 : PAD }),
    at(label, { size, by: 4 * P - 10, italic: true, color: t.accent }),
    ...descLines.map((l, i) => at(l, { size: 26, by: 5 * P + i * HP - 8, color: t.inkSoft, weight: 400 })),
    at(folio, { size: 22, by: 8 * P - LE, left: PAD, color: t.inkFaint, ls: '0.04em' }),
    at(nsid, { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
  ], { halfBands: [{ from: 4 * P + HP, to: bandTo }] });
}

// ── SUB-PAGE: S4 (day-of-life gutter, content flush to a divider) ───────────
function subCardS4(t, { segs, label, subtitle, nsid, avatarUri, folio }) {
  const DIV = 320, CX = DIV, bcBy = P - LE;
  const size = titleSize(label, 106, 11);
  const descLines = wrapText(subtitle, 25, 560).slice(0, 4);
  const bandTo = 5 * P + descLines.length * HP;
  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(breadcrumbParts(t, segs), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    at(label, { size, by: 4 * P - 10, left: CX, italic: true, color: t.accent }),
    ...descLines.map((l, i) => at(l, { size: 25, by: 5 * P + i * HP - 8, left: CX, color: t.inkSoft, weight: 400 })),
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], { verticals: [PAD, { x: DIV, strong: true }, W - PAD], halfBands: [{ from: 4 * P + HP, to: bandTo }] });
}

// ── RECORD: a single blog post / creative work / channel ────────────────────
// Same gutter+divider frame as S4, but the big accent gerund is replaced by
// the record's own title as a wrapped serif headline (mirroring the site's
// .page-title: serif 600, roman ink, with only the section term accent-italic
// in the breadcrumb — the .gerund treatment). The description sits below on the
// half-pitch rules, exactly like a section card.
function recordCard(t, { segs, title, subtitle, nsid, avatarUri, folio, body }) {
  const DIV = 320, CX = DIV, bcBy = P - LE;
  const colW = W - PAD - CX; // content column width
  const crumb = recordCrumb(t, segs[segs.length - 1] || '');

  let content;
  let bandTo;
  if (body) {
    // A post / status: no title of its own, so `title` IS the text. Render it
    // as wrapped body copy — more lines, smaller, all on the fine rules, like
    // writing on ruled paper — rather than a giant headline.
    const size = 30;
    const all = wrapText(title || '', size, colW);
    const lines = all.slice(0, 7);
    if (all.length > lines.length && lines.length) {
      const last = lines[lines.length - 1].replace(/\s+\S*$/, '');
      lines[lines.length - 1] = `${last}…`;
    }
    const top = 3 * P - 8;
    bandTo = top + lines.length * HP;
    content = lines.map((l, i) => at(l, { size, by: top + i * HP, left: CX, weight: 400, color: t.ink }));
  } else {
    // A titled record: big serif headline (rows 3+, coarse pitch), then a short
    // description a coarse row below, on the half-pitch rules.
    const { size, lines } = fitHeadline(title || '', colW, 3);
    const descAll = wrapText(subtitle || '', 24, colW);
    const descLines = descAll.slice(0, 3);
    if (descAll.length > descLines.length && descLines.length) {
      const last = descLines[descLines.length - 1].replace(/\s+\S*$/, '');
      descLines[descLines.length - 1] = `${last}…`;
    }
    const headBase = 3 * P - 8;
    const descBase = (3 + lines.length) * P - 8;
    bandTo = descBase + descLines.length * HP;
    content = [
      ...lines.map((l, i) => at(l, { size, by: headBase + i * P, left: CX, weight: 600, color: t.ink, ls: '-0.01em' })),
      ...descLines.map((l, i) => at(l, { size: 24, by: descBase + i * HP, left: CX, color: t.inkSoft, weight: 400 })),
    ];
  }

  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(crumb, { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    ...content,
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], { verticals: [PAD, { x: DIV, strong: true }, W - PAD], halfBands: [{ from: 3 * P + HP, to: bandTo }] });
}

// ── RECORD: a post with photos, or somebody else's post ─────────────────────
// A photo is the best material a post has, and the body-copy card above set the
// words and threw the picture away. This card draws the photos as a plate on
// the right, ruled into the page the way a night's moths and an album's cover
// are, with the words in the column beside it.
//
// The same card carries a repost or a like, because what Dame passed on IS a
// post, only somebody else's. Their avatar, name and handle head the column and
// their text is set in quotation marks, so nobody reads it as Dame's words.

// The plate's box: top and bottom on rules (2½P → 7P), right edge on the page
// guide. A single photo keeps something of its own shape inside that box (a
// landscape plate is wider than a portrait one) but never so wide that the
// words lose their column, or so narrow that a phone screenshot is a sliver.
const PLATE_TOP = 2 * P + HP;
const PLATE_BOTTOM = 7 * P;
const PLATE_H = PLATE_BOTTOM - PLATE_TOP;
const PLATE_MIN_W = 3 * P;
const PLATE_MAX_W = 6 * P;
const PLATE_GAP = 8;
// Clearance between the words and the plate, the gap the listening cards keep.
const PLATE_CLEAR = 40;

/** One photo in a box of its own: cropped to fill, hairline edge, square
 *  corners. `src` is a data: URI, as every image a card draws is. */
function imagePlate(t, src, { left, top, width, height }) {
  return h(
    'div',
    {
      style: {
        position: 'absolute',
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
        overflow: 'hidden',
        border: `1px solid ${t.rule}`,
      },
    },
    h('img', { src, width: Math.round(width), height: Math.round(height), style: { objectFit: 'cover' } }),
  );
}

/** How wide the plate is for these photos, or 0 for none. */
function plateWidth(photos) {
  if (!photos.length) return 0;
  if (photos.length > 1) return PLATE_MAX_W;
  const aspect = photos[0].aspect || 1;
  return Math.max(PLATE_MIN_W, Math.min(PLATE_MAX_W, Math.round(PLATE_H * aspect)));
}

/**
 * Up to four photos laid out in the plate's box the way Bluesky lays out a
 * post's: one fills it, two sit side by side, three put the first beside a
 * stacked pair, four make a grid. A reader who has seen the post in an app
 * sees the same picture here.
 */
function photoPlates(t, photos, { left, width }) {
  const n = Math.min(photos.length, 4);
  if (!n) return [];
  // Whole pixels, with any odd one going to the second cell, so the outer
  // edges stay exactly on the guide and the rule (2½P → 7P is 315, which
  // doesn't halve evenly).
  const leftW = Math.floor((width - PLATE_GAP) / 2);
  const rightW = width - leftW - PLATE_GAP;
  const topH = Math.floor((PLATE_H - PLATE_GAP) / 2);
  const lowH = PLATE_H - topH - PLATE_GAP;
  const right = leftW + PLATE_GAP;
  const lower = topH + PLATE_GAP;
  const cells =
    n === 1
      ? [[0, 0, width, PLATE_H]]
      : n === 2
        ? [[0, 0, leftW, PLATE_H], [right, 0, rightW, PLATE_H]]
        : n === 3
          ? [[0, 0, leftW, PLATE_H], [right, 0, rightW, topH], [right, lower, rightW, lowH]]
          : [[0, 0, leftW, topH], [right, 0, rightW, topH], [0, lower, leftW, lowH], [right, lower, rightW, lowH]];
  return cells.map(([x, y, w, hh], i) =>
    imagePlate(t, photos[i].src, { left: left + x, top: PLATE_TOP + y, width: w, height: hh }),
  );
}

/**
 * Set a run of words in the column between two baselines, as large as they
 * will go. Short words (three lines or fewer) take the coarse rules at a size
 * that holds its own beside a photograph; "gm from cooper" in body copy next
 * to a 300px plate read as a footnote to it. Anything longer drops to body
 * copy on the half-pitch rules, shrinking a step or two before it is cut.
 *
 * `quote` sets the words in quotation marks and keeps the closing one when the
 * text has to be cut.
 */
function setWords(t, text, { top, bottom, left, width, italic = false, color, quote = false }) {
  const words = quote ? `“${text}”` : text;
  // The first coarse rule at or below `top`, for the large size.
  const bigTop = Math.ceil((top + 8) / P) * P - 8;
  const bigRows = Math.floor((bottom - bigTop) / P) + 1;
  const big = wrapText(words, 44, width);
  if (big.length <= Math.min(3, bigRows)) {
    return big.map((l, i) =>
      at(l, { size: 44, by: bigTop + i * P, left, weight: 400, italic, color, ls: '-0.005em' }),
    );
  }
  const rows = Math.floor((bottom - top) / HP) + 1;
  let size = 30;
  let lines = wrapText(words, size, width);
  while (lines.length > rows && size > 26) {
    size -= 2;
    lines = wrapText(words, size, width);
  }
  if (lines.length > rows) {
    lines = lines.slice(0, rows);
    const last = lines[rows - 1].replace(/\s+\S*$/, '');
    lines[rows - 1] = `${last}…${quote ? '”' : ''}`;
  }
  return lines.map((l, i) => at(l, { size, by: top + i * HP, left, weight: 400, italic, color }));
}

/**
 * Letters from Unicode's Mathematical Alphanumeric block folded back to plain
 * ones: "𝕮𝖍𝖆𝖗𝖑𝖎𝖊" → "Charlie". People set display names in them as a
 * typeface, which is what they are, and Crimson Pro has none of them, so on a
 * card they drew as a row of empty boxes. Folded, the name is set in the
 * card's own face like every other word on it. Only that block is touched:
 * normalising a whole string would also turn an ellipsis into three dots.
 */
const plainLetters = (s) =>
  String(s || '').replace(/[\u{1D400}-\u{1D7FF}]/gu, (c) => c.normalize('NFKC'));

function postCard(t, { post: raw, verb, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const post = {
    ...raw,
    text: plainLetters(raw.text),
    caption: plainLetters(raw.caption),
    alt: plainLetters(raw.alt),
  };
  const photos = (post.photos || []).filter((p) => p && p.src).slice(0, 4);
  const plateW = plateWidth(photos);
  const plateL = W - PAD - plateW;
  const colW = (plateW ? plateL - PLATE_CLEAR : W - PAD) - CX;
  const author = raw.author ? { ...raw.author, name: plainLetters(raw.author.name) } : null;

  // The author, when the post isn't Dame's: a square avatar on the half rules
  // (2½P → 3½P) with the name and the handle beside it, one line each.
  const AV = 2 * HP;
  const nameLeft = author && author.avatar ? CX + AV + 18 : CX;
  const nameW = CX + colW - nameLeft;
  const byline = author
    ? [
        author.avatar
          ? h(
              'div',
              {
                style: {
                  position: 'absolute',
                  left: CX,
                  top: PLATE_TOP,
                  width: AV,
                  height: AV,
                  overflow: 'hidden',
                  border: `1px solid ${t.rule}`,
                },
              },
              h('img', { src: author.avatar, width: AV, height: AV, style: { objectFit: 'cover' } }),
            )
          : null,
        at(fitLine(author.name || (author.handle ? `@${author.handle}` : ''), 34, nameW), {
          size: 34,
          by: 3 * P - 8,
          left: nameLeft,
          weight: 600,
          color: t.ink,
          ls: '-0.01em',
        }),
        author.name && author.handle
          ? at(fitLine(`@${author.handle}`, 24, nameW), {
              size: 24,
              by: 3 * P + HP - 8,
              left: nameLeft,
              weight: 400,
              color: t.inkMuted,
            })
          : null,
      ]
    : [];

  // The words: the post's own, else its photo's alt text in italic (it
  // describes the picture rather than saying anything), else a plain stand-in.
  // Somebody else's words are quoted; Dame's never were.
  const top = author ? 4 * P + HP - 8 : 3 * P - 8;
  const bottom = 7 * P - 8;
  const words = post.text
    ? setWords(t, post.text, { top, bottom, left: CX, width: colW, color: t.ink, quote: Boolean(author) })
    : post.caption || post.standIn
      ? setWords(t, post.caption || post.standIn, {
          top,
          // Six lines at most. Alt text is often a full transcript of a
          // screenshot, and nine lines of italic beside the picture it
          // describes read as a wall rather than a caption.
          bottom: Math.min(bottom, top + 5 * HP),
          left: CX,
          width: colW,
          italic: true,
          color: t.inkSoft,
        })
      : [];

  // A post with words of its own has said what it has to say; the alt text
  // under its plate is the picture's caption, one line, like a figure's. It
  // may run wider than a portrait plate, back under the empty foot of the
  // column, or a phone-shaped photo would get a caption of three words.
  const figCaption =
    post.text && photos.length && post.alt
      ? at(fitLine(post.alt, 20, Math.max(plateW, PLATE_MAX_W)), {
          size: 20,
          by: 7 * P + HP - 8,
          right: PAD,
          italic: true,
          weight: 400,
          color: t.inkMuted,
        })
      : null;

  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, verb || 'posting'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    ...byline,
    ...words,
    ...photoPlates(t, photos, { left: plateL, width: plateW }),
    figCaption,
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    // Fine rules from the plate's top edge down, so the plate starts ON one,
    // and one more under it when a caption sits there.
    halfBands: [{ from: PLATE_TOP, to: figCaption ? 7 * P + HP : 7 * P }],
  });
}

// ── RECORD: a passage quoted from a blog post or a work ─────────────────────
// A link to one passage of an essay (`?quote=…`) unfurled as the essay's title
// card, which said nothing about why somebody shared it. This card sets the
// passage itself, as large as its length allows, with the essay named under
// it the way a quotation is credited.
//
// The words are the record's (src/lib/quote.js finds them; the query only
// says where), so the card quotes exactly what the essay says, typeset the
// way the page sets it.

// Largest first. A line or three holds the coarse rules at nearly headline
// size; a paragraph steps down to body copy on the half-pitch rules, like the
// post card's longer texts. Seven body lines at most, so the credit under
// them always gets a whole row; QUOTE_MAX_CHARS (360) fits the last tier.
const QUOTE_TIERS = [
  { size: 54, pitch: P, rows: 3 },
  { size: 42, pitch: P, rows: 4 },
  { size: 30, pitch: HP, rows: 7 },
  { size: 27, pitch: HP, rows: 7 },
];

/** The passage in quotation marks, broken into lines at the largest tier it
 *  fits, and cut with the closing mark kept if it fits none. `marks: false`
 *  sets the words bare (a curated text block, which may be anybody's). */
export function quoteLines(text, width, { marks = true } = {}) {
  const words = marks ? `“${text}”` : String(text);
  for (const tier of QUOTE_TIERS) {
    const lines = wrapMeasured(words, tier.size, width);
    if (lines.length <= tier.rows) return { ...tier, lines };
  }
  const last = QUOTE_TIERS[QUOTE_TIERS.length - 1];
  const lines = wrapMeasured(words, last.size, width).slice(0, last.rows);
  lines[last.rows - 1] = `${lines[last.rows - 1].replace(/\s+\S*$/, '')}…${marks ? '”' : ''}`;
  return { ...last, lines };
}

function quoteCard(t, { quote, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX;
  const top = 3 * P - 8;
  const { size, pitch, lines } = quoteLines(quote.text || '', colW);
  const lastBy = top + (lines.length - 1) * pitch;
  // The credit sits one coarse row under the last line, so a short quote
  // keeps it close rather than stranding it at the foot of the card.
  const creditBy = Math.min(7 * P - 8, lastBy + P);
  const RULE = 34;
  const credit = quote.title
    ? rowAt(
        [
          h('div', { style: { width: RULE, height: 2, background: t.accent } }),
          h('div', { style: { color: t.inkSoft, fontStyle: 'italic', fontWeight: 400 } },
            fitLine(quote.title, 28, colW - RULE - 14)),
        ],
        { size: 28, by: creditBy, left: CX, gap: 14, align: 'center' },
      )
    : null;
  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, quote.section || 'blogging'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    ...lines.map((l, i) =>
      at(l, { size, by: top + i * pitch, left: CX, weight: 400, color: t.ink, ls: size > 40 ? '-0.01em' : undefined }),
    ),
    credit,
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    // Half-pitch rules under body-size words, so each line sits on one.
    halfBands: pitch === HP ? [{ from: 3 * P + HP, to: lastBy + 8 }] : [],
  });
}

// ── RECORD: one Ratioed piece ───────────────────────────────────────────────
// A piece has a shape, and a title-plus-blurb card throws it away. What it is,
// is a line with a cut in it: the seconds a post stood, every record that
// landed on it while it did, and the threadgate that ended it.
//
// So the card draws the line, and draws it ON the notebook rule the rest of the
// layout is ruled by, rather than floating a chart above the paper. Left of the
// cut is linear time, at the scale the piece actually ran at. Right of it is
// log-scaled, because the afterlife runs to years and pieces keep accruing it.
//
// The gutter carries "take 13" where every other card carries the day-of-life
// folio, which is the same joke: a notebook page number for a numbered work.

/** Where a post-seal second sits in the log-scaled tail, as a 0–1 fraction. */
const tailPos = (sec, maxSec) =>
  Math.log10(Math.max(sec, 1) + 1) / Math.log10(Math.max(maxSec, 1) + 1);

/**
 * Every record pointing at a piece, placed on the card's 0–2 track: the first
 * unit is the piece's life, the second its afterlife.
 *
 * Two event shapes, because a piece carries its log two ways. A record measured
 * by the admin panel has its own `events`, in milliseconds. The first eleven
 * predate that field and are drawn from the bundled harvest, which stores
 * seconds. The artist's own records are dropped, as they are in every count.
 */
export function pieceMarks(value, bundled) {
  const life = Math.max((value?.lifespanMs || 0) / 1000, 0.001);
  const raw = value?.events?.length ? value.events : bundled || [];
  const events = raw
    .filter((e) => e && !e.self)
    .map((e) => ({ k: e.k, pre: Boolean(e.pre), sec: typeof e.offMs === 'number' ? e.offMs / 1000 : e.off }))
    .filter((e) => typeof e.sec === 'number');
  if (!events.length) return [];
  let maxTail = 1;
  for (const e of events) if (!e.pre) maxTail = Math.max(maxTail, e.sec - life);
  return events.map((e) => ({
    k: e.k,
    at: e.pre ? Math.min(1, Math.max(0, e.sec / life)) : 1 + tailPos(e.sec - life, maxTail),
  }));
}

/** `48832` → `49s`; `1763900` → `29m24s`. Sized for the gutter figure. */
function shortDuration(ms) {
  const s = Math.round((ms || 0) / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/**
 * `2026-08-13T18:21:16Z` → `August 13, 2026`, in the artist's own clock.
 *
 * Eastern rather than UTC for the reason the week grid is: the pieces were made
 * at a particular time of day in a particular place, and four of them cross a
 * date boundary when read in UTC.
 */
function longDate(iso) {
  const d = new Date(iso || '');
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(d);
  } catch {
    return String(iso).slice(0, 10);
  }
}


// The block under the line: label over figure, the same marginalia pattern the
// gutter uses, rather than a sentence. Four facts, and none of them a repeat of
// what the marks already say.
//
// `ratio` is the project's own figure and its own name — non-like engagement
// against likes — set the way the essay's summary sets it: the count big, the
// `:likes` small beside it. It reads `56 :0` for a piece whose breaking like
// was deleted, which is not a division error but the finding.
function factBlock(t, { b, measured, piece, CX }) {
  const who = `@${b.currentHandle || b.handle}`;
  const pre = piece.preSeal || {};
  const nonLike = (pre.threadPosts || 0) + (pre.reposts || 0) + (pre.quotes || 0);
  // Columns are unequal because a handle is not a number: dame has recorded
  // breakers as long as @bolsonarosex.myatproto.social.
  const X = [CX, CX + 330, CX + 500, CX + 660];
  const label = (text, i) =>
    at(text, { size: 19, by: 6 * P + HP - 8, left: X[i], color: t.inkFaint, weight: 400, ls: '0.1em' });
  const value = (text, i, size = 30) =>
    at(text, { size, by: 7 * P - 8, left: X[i], color: t.ink, weight: 600 });

  return [
    label('ended by', 0),
    // Shrink rather than truncate: the name is the one thing on this card that
    // belongs to somebody else.
    value(who, 0, Math.max(19, Math.min(30, Math.floor(310 / (who.length * 0.49))))),
    label('reaction', 1),
    value(measured ? `${(b.reactionMs / 1000).toFixed(1)}s` : 'deleted', 1),
    label('ratio', 2),
    value(String(nonLike), 2),
    at(`:${pre.likes || 0}`, {
      size: 20,
      by: 7 * P - 8,
      left: X[2] + String(nonLike).length * 17 + 6,
      color: t.inkMuted,
      weight: 400,
    }),
    label('people', 3),
    value(String(pre.participants || 0), 3),
  ];
}

function ratioedCard(t, { piece, marks, scale, avatarUri }) {
  const CX = 320, bcBy = P - LE;
  const trackL = CX;
  const trackR = W - PAD;
  const trackW = trackR - trackL;
  // The alive window gets the larger share: it's the part with a story in it.
  const aliveW = Math.round(trackW * 0.6);
  const gap = 10; // clearance either side of the seal rule
  const afterL = trackL + aliveW + gap;
  const afterW = trackR - afterL;
  const y = 5 * P; // the coarse rule the line is drawn on

  const b = piece.breaker || {};
  const measured = typeof b.reactionMs === 'number';

  const dot = (m) => {
    const alive = m.at <= 1;
    const size = 13;
    const x = alive ? trackL + m.at * aliveW : afterL + (m.at - 1) * afterW;
    return h('div', {
      style: {
        position: 'absolute',
        left: Math.round(x - size / 2),
        top: y - Math.round(size / 2),
        width: size,
        height: size,
        // The like keeps the square the charts give it: it's the one mark that
        // ends something.
        borderRadius: m.k === 'like' ? 0 : size / 2,
        background: scale[m.k] || t.inkMuted,
        opacity: alive ? 1 : 0.5,
      },
    });
  };

  return shell(
    t,
    [
      // The gutter carries how long it stood, where every other card carries
      // the day-of-life folio. It's the piece's one number.
      at('alive', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
      at(shortDuration(piece.lifespanMs), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
      avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
      // The real path, since a piece genuinely sits two levels down.
      rowAt(breadcrumbParts(t, ['creating', 'ratioed']), {
        size: 28,
        by: bcBy,
        left: avatarUri ? CX + 46 + 18 : CX,
      }),

      // The project's name at the size every other card gives its section. A
      // card that only named it in the breadcrumb made the work anonymous at a
      // glance, which is the one thing a share card cannot be. Roman rather
      // than the gerund's italic: this is a title, not a verb.
      at('Ratioed', { size: 104, by: 3 * P - 10, left: CX, color: t.accent }),

      // Which one of them, under the name.
      at(`take ${String(piece.take).padStart(2, '0')}`, {
        size: 46,
        by: 4 * P - 8,
        left: CX,
        weight: 600,
        color: t.ink,
        ls: '-0.01em',
      }),

      // The line itself, laid over the rule.
      h('div', { style: { position: 'absolute', left: trackL, top: y - 1, width: aliveW, height: 3, background: t.inkSoft } }),
      // Mixed toward the page rather than taken from t.rule, which at some
      // hours of the sky palette is close enough to the paper to vanish.
      h('div', { style: { position: 'absolute', left: afterL, top: y, width: afterW, height: 2, background: mix(t.inkSoft, t.page, 0.62) } }),
      // The threadgate. The heaviest mark on the card, as it is on the page.
      h('div', { style: { position: 'absolute', left: trackL + aliveW + gap / 2 - 1, top: y - 17, width: 3, height: 34, background: scale.like } }),
      ...marks.map(dot),

      // Not "alive" — the gutter says that. What this end of the line is, is
      // the moment the post went up.
      at('posted', { size: 21, by: 5 * P + HP - 6, left: CX, color: t.inkMuted, weight: 400 }),
      at('after the seal', { size: 21, by: 5 * P + HP - 6, right: PAD, color: t.inkFaint, weight: 400 }),

      ...factBlock(t, { b, measured, piece, CX }),

      // Where the other cards put their NSID. The lexicon name is on the page
      // itself and in the head; what a card wants at the bottom of a work that
      // ran across more than a year is when it happened.
      at(longDate(piece.postedAt), { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
    ],
    { verticals: [PAD, { x: 320, strong: true }, W - PAD], halfBands: [{ from: 6 * P, to: 7 * P }] },
  );
}

// ── RATIOED: one participant ────────────────────────────────────────────────
// A person, read along the axis a piece page cannot: which of the takes were
// theirs. The strip is the card's whole argument — twenty-one marks, the ones
// they were there for solid, the ones they ended in the colour the charts give
// a like. Somebody who turned up once and somebody who turned up six times are
// two different pictures before a word is read.
//
// The gutter carries the count, where a piece card carries how long it stood.
function participantStrip(t, { participant, scale, left, right, y }) {
  const total = Math.max(participant.total || 1, 1);
  const mine = new Set(participant.takes || []);
  const broke = new Set(participant.broke || []);
  const pitch = (right - left) / total;
  const wide = Math.min(12, Math.max(5, Math.round(pitch * 0.34)));
  const marks = [];
  for (let i = 0; i < total; i += 1) {
    const take = i + 1;
    const here = mine.has(take);
    const ended = broke.has(take);
    const height = here ? 34 : 16;
    marks.push(
      h('div', {
        style: {
          position: 'absolute',
          left: Math.round(left + i * pitch + (pitch - wide) / 2),
          top: y - Math.round(height / 2),
          width: wide,
          height,
          // The one they ended keeps the square the charts give a like; the
          // takes they were merely in are the same mark at the same weight,
          // because being there is the thing this card counts.
          background: ended ? scale.like || t.accent : here ? t.inkSoft : t.rule,
          opacity: here || ended ? 1 : 0.7,
        },
      }),
    );
  }
  return marks;
}

function participantCard(t, { participant, scale, avatarUri }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX;
  const handle = `@${participant.handle}`;
  // Shrink rather than truncate. The name is the one thing on this card that
  // belongs to somebody else, and dame has had participants as long as
  // @catblanketflower.yuwakisa.com.
  //
  // Smaller than a headline on purpose: the handle is the subject of the card
  // but it is not its title, and at sixty it competed with the work's own name
  // directly above it.
  const hSize = Math.max(24, Math.min(46, Math.floor(colW / (handle.length * 0.5))));
  const takes = (participant.takes || []).map((n) => String(n).padStart(2, '0'));
  const strip = takes.length
    ? `${takes.slice(0, 12).join(' ')}${takes.length > 12 ? ' …' : ''}`
    : '';

  // No follower count. It is a figure about an account rather than about what
  // somebody did here, it is the one number on the card that was read on a
  // different day from everything else, and on a card that names a person it is
  // the line that reads as a ranking of them.
  //
  // Never a placeholder either: a dash in a big figure on a share card reads as
  // a broken render rather than as a finding.
  const broke = participant.broke || [];
  // The first take is worth naming unless the "ended" fact beside it already
  // does: ponder.ooo's first piece is take 15 and they ended takes 15 and 16,
  // so the two columns read "#15" and "#15 #16" and one of them is furniture.
  const firstNamed = broke.length > 0 && broke[0] === (participant.takes || [])[0];
  const facts = [
    ['records', String(participant.acts || 0)],
    takes[0] && !firstNamed ? ['first take', `#${takes[0]}`] : null,
    broke.length ? ['ended', broke.map((n) => `#${String(n).padStart(2, '0')}`).join(' ')] : null,
  ].filter(Boolean);
  const X = [CX, CX + 270, CX + 540];

  return shell(
    t,
    [
      at('pieces', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
      at(String(participant.live || 0), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
      at(`of ${participant.total}`, { size: 22, by: 4 * P + HP - 10, left: PAD, color: t.inkFaint, weight: 400 }),

      avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
      rowAt(breadcrumbParts(t, ['creating', 'ratioed']), {
        size: 28,
        by: bcBy,
        left: avatarUri ? CX + 46 + 18 : CX,
      }),

      // The project first, at the size every card gives its section, and what
      // kind of page this is beside it at the size of a subtitle: a card that
      // named only the person would be a card about a stranger, and one that
      // said only "Ratioed" would look like a piece's. Set as a baseline row so
      // the two sizes are measured rather than estimated.
      rowAt(
        [
          h('div', { style: { color: t.accent, fontSize: 104, fontWeight: 600 } }, 'Ratioed'),
          h('div', { style: { color: t.inkMuted, fontSize: 42, fontWeight: 400 } }, 'participant'),
        ],
        { size: 104, by: 3 * P - 10, left: CX, gap: 20, align: 'center' },
      ),
      // The handle alone. A display name under it is a second name for the same
      // person, chosen by them and changeable by them, and on a card whose
      // whole subject is one account the handle is the one that identifies.
      at(handle, { size: hSize, by: 4 * P - 8, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),

      // The axis flanks the marks rather than sitting under them. Underneath,
      // at half a pitch, the numbers were inside the strip's own descender
      // space and read as a caption on top of it.
      ...participantStrip(t, { participant, scale, left: CX + 46, right: W - PAD - 46, y: 5 * P + HP }),
      at('01', { size: 20, by: 5 * P + HP + 7, left: CX, color: t.inkFaint, weight: 400 }),
      at(String(participant.total).padStart(2, '0'), {
        size: 20,
        by: 5 * P + HP + 7,
        right: PAD,
        color: t.inkFaint,
        weight: 400,
      }),

      ...facts.flatMap(([label, value], i) => [
        at(label, { size: 19, by: 6 * P + HP - 8, left: X[i], color: t.inkFaint, weight: 400, ls: '0.1em' }),
        at(value, { size: 30, by: 7 * P - 8, left: X[i], color: t.ink, weight: 600 }),
      ]),

      strip
        ? at(`takes ${strip}`, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted })
        : null,
      // Where a piece card puts the day it went up: the day this person first
      // turned up to one, which is the only date a participant has.
      participant.debut
        ? at(longDate(participant.debut), { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted })
        : null,
    ],
    { verticals: [PAD, { x: 320, strong: true }, W - PAD], halfBands: [{ from: 6 * P, to: 7 * P }] },
  );
}

// ── RATIOED: the participants leaderboard ───────────────────────────────────
// The roster ranked, which is what the page is. Five rows, because past that
// the handles stop being readable at the size a card gets looked at, and a left
// rail of the figures the ranking itself cannot show: how many came back, how
// many ended a piece, how large an audience the whole thing happened in front
// of.
function boardCard(t, { board, scale, avatarUri }) {
  const CX = 320, bcBy = P - LE;
  const rows = board.top || [];
  const max = Math.max(board.max || 1, 1);
  const barL = CX + 470;
  const barW = W - PAD - 90 - barL;

  const rail = [
    ['came back', String(board.returned)],
    ['ended one', String(board.breakers)],
    ['between them', board.audience],
  ];

  return shell(
    t,
    [
      at('people', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
      at(String(board.people), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
      ...rail.flatMap(([label, value], i) => [
        at(label, { size: 19, by: 4 * P + HP + i * (2 * HP) - 8, left: PAD, color: t.inkFaint, weight: 400, ls: '0.08em' }),
        at(value, { size: 28, by: 5 * P + i * (2 * HP) - 8, left: PAD, color: t.inkSoft, weight: 600 }),
      ]),

      avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
      rowAt(breadcrumbParts(t, ['creating', 'ratioed']), {
        size: 28,
        by: bcBy,
        left: avatarUri ? CX + 46 + 18 : CX,
      }),

      at('Participants', { size: 96, by: 3 * P - 10, left: CX, color: t.accent }),
      at(`everyone who was there while a piece was still standing`, {
        size: 26,
        by: 4 * P - 8,
        left: CX,
        color: t.inkMuted,
        weight: 400,
      }),

      ...rows.flatMap((r, i) => {
        const by = 5 * P - 8 + i * HP;
        const width = Math.max(6, Math.round((r.live / max) * barW));
        const handle = `@${r.handle}`;
        const size = Math.max(18, Math.min(28, Math.floor(410 / (handle.length * 0.5))));
        return [
          at(String(r.rank), { size: 20, by, left: CX, color: t.inkFaint, weight: 400 }),
          at(handle, { size, by, left: CX + 42, color: t.ink, weight: 600 }),
          h('div', {
            style: {
              position: 'absolute',
              left: barL,
              top: by - 13,
              width,
              height: 12,
              // A breaker's bar takes the colour of the act the project is
              // named for, so the two rankings are legible in one picture.
              background: r.broke ? scale.like || t.accent : t.inkSoft,
              opacity: r.broke ? 1 : 0.75,
            },
          }),
          at(String(r.live), { size: 26, by, right: PAD, color: t.ink, weight: 600 }),
        ];
      }),

      at(`of ${board.takes} takes`, { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
      at('ranked by pieces they were there for', { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
    ],
    { verticals: [PAD, { x: 320, strong: true }, W - PAD], halfBands: [{ from: 4 * P + HP, to: 7 * P }] },
  );
}

// ── RECORD: one mothing night ───────────────────────────────────────────────
// A night at the light is a set of photographs, so the card is the
// photographs: the first few of them ruled into the page as a strip — top and
// bottom edges landing on coarse rules, so they sit ON the paper rather than
// floating over it.
//
// The gutter keeps the day-of-life folio every other card carries, stamped
// with the night's OWN day rather than the day the card was rendered (see
// api/og.js) — so a notebook page number dates the night.
function nightCard(t, { night, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX; // content column
  const BOX = 2 * P; // a square exactly two coarse rules tall
  const SLOTS = 5; // five of them span the column with even gaps
  const GAP = (colW - SLOTS * BOX) / (SLOTS - 1);
  const photos = (night.photos || []).slice(0, SLOTS);
  const stripTop = 5 * P;

  // One line, always: the date is short and the card has one thing to say.
  const { size, lines } = fitHeadline(night.title || '', colW, 1, 72, 44);

  // The three facts the page's own session header carries, set as marginalia
  // columns rather than a sentence. Columns are unequal because a clock span
  // is much wider than a count.
  const FX = [CX, CX + 180, CX + 340];
  const facts = [
    ['moths', night.moths == null ? '' : String(night.moths)],
    ['species', night.species ? String(night.species) : ''],
    ['time', night.span || ''],
  ];

  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'mothing'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    at(lines[0] || '', { size, by: 3 * P - 8, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),

    ...facts.flatMap(([label, value], i) =>
      value
        ? [
            at(label, { size: 19, by: 4 * P - 8, left: FX[i], color: t.inkFaint, weight: 400, ls: '0.1em' }),
            at(value, { size: 30, by: 4 * P + HP - 8, left: FX[i], color: t.ink, weight: 600 }),
          ]
        : [],
    ),

    ...photos.map((p, i) =>
      h(
        'div',
        {
          style: {
            position: 'absolute',
            left: CX + i * (BOX + GAP),
            top: stripTop,
            width: BOX,
            height: BOX,
            overflow: 'hidden',
            border: `1px solid ${t.rule}`,
          },
        },
        h('img', { src: p.src, width: BOX, height: BOX, style: { objectFit: 'cover' } }),
      ),
    ),

    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    halfBands: [{ from: 4 * P, to: 4 * P + HP }],
  });
}

// ── THE NEWSLETTER: /blogging/subscribe, drawn as the email ────────────────
// The page is the email the newsletter sends, with the reader's address to
// fill in on its To line, so the card is too: the page's title as the
// headline, then a ruled From / To / Subject frame whose rows sit between
// coarse rules. The To line is an empty field beside a Subscribe button, and
// the Subject is the latest post's title, which is what the next reader would
// have been sent. The frame is opaque, a sheet laid on the ruled paper.
const LETTER_ROW = P;
const LETTER_TOP = 4 * P;
const LETTER_LABEL_W = 120;

function letterCard(t, { letter, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX;
  const { size, lines } = fitHeadline(letter.title || '', colW, 1, 64, 44);
  const inner = CX + 28;
  const valueX = inner + LETTER_LABEL_W;
  const valueW = W - PAD - 28 - valueX;
  // A row's text sits on the middle of its band, which is a half-pitch rule.
  const rowBy = (i, sz) => LETTER_TOP + i * LETTER_ROW + LETTER_ROW / 2 + 0.34 * sz;
  const label = (text, i, color = t.inkFaint) =>
    at(text, { size: 19, by: rowBy(i, 19), left: inner, color, weight: 400, ls: '0.12em' });

  const BTN_W = 170;
  const FIELD_H = 44;
  const fieldTop = LETTER_TOP + LETTER_ROW + (LETTER_ROW - FIELD_H) / 2;
  const fieldW = valueW - BTN_W - 12;

  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'blogging', 'subscribe'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    at(lines[0] || '', { size, by: 3 * P - 8, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),

    // The sheet, and the wash on its To line.
    h('div', {
      style: {
        position: 'absolute',
        left: CX,
        top: LETTER_TOP,
        width: colW,
        height: 3 * LETTER_ROW,
        background: t.page,
        border: `1px solid ${t.rule}`,
      },
    }),
    h('div', {
      style: {
        position: 'absolute',
        left: CX + 1,
        top: LETTER_TOP + LETTER_ROW,
        width: colW - 2,
        height: LETTER_ROW,
        background: mix(t.page, t.accent, 0.14),
        borderTop: `1px solid ${t.rule}`,
        borderBottom: `1px solid ${t.rule}`,
      },
    }),

    label('from', 0),
    rowAt(
      [
        h('div', { style: { color: t.ink } }, 'dame.is blogging'),
        h('div', { style: { color: t.inkMuted, fontWeight: 400 } }, 'via Leaflet'),
      ],
      { size: 26, by: rowBy(0, 26), left: valueX, gap: 8 },
    ),

    label('to', 1, t.accent),
    h(
      'div',
      {
        style: {
          position: 'absolute',
          left: valueX,
          top: fieldTop,
          width: fieldW,
          height: FIELD_H,
          paddingLeft: 16,
          alignItems: 'center',
          background: t.page,
          border: `1px solid ${t.rule}`,
          fontSize: 24,
          color: t.inkFaint,
        },
      },
      'you@example.com',
    ),
    h(
      'div',
      {
        style: {
          position: 'absolute',
          left: valueX + fieldW + 12,
          top: fieldTop,
          width: BTN_W,
          height: FIELD_H,
          alignItems: 'center',
          justifyContent: 'center',
          background: t.accent,
          fontSize: 24,
          fontWeight: 600,
          color: t.page,
        },
      },
      'Subscribe',
    ),

    label('subject', 2),
    at(fitLine(letter.subject, 26, valueW), { size: 26, by: rowBy(2, 26), left: valueX, color: t.ink, weight: 600 }),

    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
  });
}

// ── THE GUESTBOOK: /welcoming, as its signers and where they signed from ────
// The sign sheet asks where a note is written from and takes any answer: a
// city, "LAX terminal 3", "the space in between the monitor glow and the
// darkness". Those answers are what makes the book this book, so the card
// lists its newest signers, each with the place they gave, set to the right
// the way the home index sets each surface's lexicon. The rows cascade toward
// the paper like that index does, so the list reads as continuing below.
const BOOK_ROWS = 8; // og/records.js lists as many (GUESTBOOK_CARD_ROWS)
const BOOK_ROW_SIZE = 30;
const BOOK_PLACE_SIZE = 24;
// Clearance between a name and the place beside it.
const BOOK_ROW_GAP = 32;

/** One line, cut on measured widths with an ellipsis rather than wrapped. A
 *  place is free text, so a single word too long for the room (a URL, say) is
 *  cut by the letter. */
function fitMeasured(text, size, maxWidth) {
  const s = String(text || '');
  if (textWidth(s, size) <= maxWidth) return s;
  const words = s.split(/\s+/);
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(`${next}…`, size) > maxWidth) break;
    line = next;
  }
  if (!line) {
    for (const ch of s) {
      if (textWidth(`${line}${ch}…`, size) > maxWidth) break;
      line += ch;
    }
  }
  return line ? `${line.replace(/[\s,.;:–—-]+$/, '')}…` : '';
}

function signedFromCard(t, { guestbook, avatarUri, nsid }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX;
  const signers = (guestbook.signers || []).slice(0, BOOK_ROWS);
  const top0 = 3 * P + HP - 8;
  const rows = signers.flatMap((s, i) => {
    const by = top0 + i * HP;
    const tt = signers.length > 1 ? 0.04 + (i / (signers.length - 1)) * 0.7 : 0.04;
    // The name leads and is never cut short of the column: a handle is how a
    // reader finds somebody. The place takes whatever room is left.
    const name = fitMeasured(plainLetters(s.name), BOOK_ROW_SIZE, colW);
    const room = colW - textWidth(name, BOOK_ROW_SIZE) - BOOK_ROW_GAP;
    const place = s.place && room > 60 ? fitMeasured(plainLetters(s.place), BOOK_PLACE_SIZE, room) : '';
    return [
      at(name, { size: BOOK_ROW_SIZE, by, left: CX, weight: 400, color: mix(t.ink, t.page, tt) }),
      place
        ? at(place, { size: BOOK_PLACE_SIZE, by, right: PAD, italic: true, weight: 400, color: mix(t.inkMuted, t.page, tt) })
        : null,
    ];
  });
  return shell(t, [
    at('signatures', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at((guestbook.count || 0).toLocaleString('en-US'), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'welcoming'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    at('Guestbook', { size: 60, by: 2 * P + HP - 6, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),
    // An empty book says so the way the page does, on the line a first
    // signature would take.
    ...(rows.length
      ? rows
      : [at('The first line is yours.', { size: BOOK_ROW_SIZE, by: top0, left: CX, italic: true, weight: 400, color: t.inkMuted })]),
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    // Fine rules down to the one under the last row, so every row sits on one.
    halfBands: [{ from: 3 * P, to: top0 + 8 + (Math.max(1, signers.length) - 1) * HP }],
  });
}

// ── LISTENING: a play, an album, the shelf they sit on ──────────────────────
// A song is its cover before it is any of its text. The generic record card
// set a track title in serif and an artist under it and threw the one image
// away that makes a share preview recognisable at a glance, so the three cards
// below all draw the artwork and let the type sit beside it.
//
// The cover is ruled into the page exactly as a night's photographs are: a
// square whose top and bottom edges land on coarse rules, so it sits ON the
// paper rather than floating over it.

/** Square artwork, edges on the grid. `src` is a data: URI (api/og.js inlines
 *  the bytes so one dead cover can't take the whole card down with it). */
function coverPlate(t, src, { left, top, size }) {
  return h(
    'div',
    {
      style: {
        position: 'absolute',
        left,
        top,
        width: size,
        height: size,
        overflow: 'hidden',
        border: `1px solid ${t.rule}`,
      },
    },
    h('img', { src, width: size, height: size, style: { objectFit: 'cover' } }),
  );
}

/** One line of text, cut with an ellipsis rather than wrapped. For the lines a
 *  card gives exactly one rule to: an artist credit, an album name. */
function fitLine(text, size, maxWidth) {
  const lines = wrapText(text || '', size, maxWidth);
  if (lines.length <= 1) return lines[0] || '';
  return `${lines[0]}…`;
}

/** A label above a value, both on rules — the marginalia column shape the
 *  piece and night cards use, minus their bespoke spacing. */
function factColumn(t, label, value, { left, by, size = 30 }) {
  if (!value) return [];
  return [
    at(label, { size: 19, by, left, color: t.inkFaint, weight: 400, ls: '0.1em' }),
    at(value, { size, by: by + HP, left, color: t.ink, weight: 600 }),
  ];
}

// A geometry the three listening cards share: the gutter and its divider, and
// a cover square on the right whose edges land on rules (2P → 6P).
const LISTEN_CX = 320;
const COVER = 4 * P;
const COVER_X = W - PAD - COVER;

// ── RECORD: one play ────────────────────────────────────────────────────────
// The cover, the track, who made it, and which record it is off — which is the
// question a bare track title always leaves open.
function playCard(t, { play, avatarUri, nsid, folio }) {
  const CX = LISTEN_CX, bcBy = P - LE;
  // Without artwork the type simply takes the whole page rather than leaving a
  // hole where the square was.
  const colW = (play.cover ? COVER_X - 40 : W - PAD) - CX;
  const { size, lines } = fitHeadline(play.track || '', colW, 2, 62, 38);
  const artistBy = (3 + lines.length) * P - 8;
  // With a cover, the album names itself on the rules the cover's bottom edge
  // lands on, so the two read as one block. Without one there is no edge to
  // answer to, and leaving it stranded at the foot of an empty card reads as a
  // gap — so it follows the artist instead. Either way it lands on a rule.
  const albumBy = play.cover ? 6 * P + HP - 8 : artistBy + P + HP;

  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'listening'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),

    ...lines.map((l, i) =>
      at(l, { size, by: 3 * P - 8 + i * P, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),
    ),
    play.artist
      ? at(fitLine(play.artist, 30, colW), {
          size: 30,
          by: artistBy,
          left: CX,
          color: t.inkSoft,
          weight: 400,
        })
      : null,

    // The album, named rather than implied — the one thing a bare track title
    // always leaves open, and the text half of the cover beside it.
    ...factColumn(t, 'album', fitLine(play.album || '', 32, colW), {
      left: CX,
      by: albumBy,
      size: 32,
    }),

    play.cover ? coverPlate(t, play.cover, { left: COVER_X, top: 2 * P, size: COVER }) : null,

    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    halfBands: [{ from: albumBy + 8 - HP, to: albumBy + 8 + HP }],
  });
}

// ── RECORD: one album ───────────────────────────────────────────────────────
// An album is not a record anywhere — teal.fm scrobbles tracks — so what this
// card has to carry is the arithmetic: how many times the thing has been
// played, across how many of its tracks, for how long. Not since when: the
// album index only reaches back over the newest plays, so the first play it
// holds is not the first play there was.
function albumCard(t, { album, avatarUri, nsid }) {
  const CX = LISTEN_CX, bcBy = P - LE;
  const colW = (album.cover ? COVER_X - 40 : W - PAD) - CX;
  const { size, lines } = fitHeadline(album.title || '', colW, 2, 62, 38);

  return shell(t, [
    // The gutter carries the play count where a record card carries the
    // day-of-life folio: it is the album's one number, and the folio would only
    // date the last time a song off it came round again.
    at('plays', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(String(album.plays || 0), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    album.tracks
      ? at(`of ${album.tracks} track${album.tracks === 1 ? '' : 's'}`, {
          size: 22,
          by: 4 * P + HP - 10,
          left: PAD,
          color: t.inkFaint,
          weight: 400,
        })
      : null,

    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'listening', 'albums'), {
      size: 28,
      by: bcBy,
      left: avatarUri ? CX + 46 + 18 : CX,
    }),

    ...lines.map((l, i) =>
      at(l, { size, by: 3 * P - 8 + i * P, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),
    ),
    album.artist
      ? at(fitLine(album.artist, 30, colW), {
          size: 30,
          by: (3 + lines.length) * P - 8,
          left: CX,
          color: t.inkSoft,
          weight: 400,
        })
      : null,

    ...factColumn(t, 'listening', album.listened, { left: CX, by: 6 * P + HP - 8 }),

    album.cover ? coverPlate(t, album.cover, { left: COVER_X, top: 2 * P, size: COVER }) : null,

    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    halfBands: [{ from: 6 * P, to: 7 * P }],
  });
}

// ── INDEX: the albums shelf ─────────────────────────────────────────────────
// What the index has to show is the covers, so it shows them — the same
// argument the night card makes about photographs, and the same strip.
function albumsCard(t, { shelf, avatarUri, nsid }) {
  const CX = LISTEN_CX, bcBy = P - LE;
  const colW = W - PAD - CX;
  const BOX = 2 * P;
  const SLOTS = 5;
  const GAP = (colW - SLOTS * BOX) / (SLOTS - 1);
  const covers = (shelf.covers || []).slice(0, SLOTS);
  // "Lately", not "every": the shelf is built from a window of the newest
  // plays, the same reason the page's own intro says "recent".
  const { size, lines } = fitHeadline('Albums played lately', colW, 1, 72, 44);

  const FX = [CX, CX + 200, CX + 400];
  const facts = [
    ['artists', shelf.artists ? String(shelf.artists) : ''],
    ['plays', shelf.plays ? shelf.plays.toLocaleString('en-US') : ''],
    ['listening', shelf.listened || ''],
  ];

  return shell(t, [
    at('albums', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(String(shelf.total || 0), { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),

    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'listening', 'albums'), {
      size: 28,
      by: bcBy,
      left: avatarUri ? CX + 46 + 18 : CX,
    }),
    at(lines[0] || '', { size, by: 3 * P - 8, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),

    ...facts.flatMap(([label, value], i) =>
      factColumn(t, label, value, { left: FX[i], by: 4 * P - 8 }),
    ),

    ...covers.map((src, i) =>
      coverPlate(t, src, { left: CX + i * (BOX + GAP), top: 5 * P, size: BOX }),
    ),

    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    halfBands: [{ from: 4 * P, to: 4 * P + HP }],
  });
}

// ── RECORD: one curating board ──────────────────────────────────────────────
// A channel is its blocks before it is its name, so the card draws them: the
// cover first, then the channel's first blocks, image blocks as plates and
// text blocks as their words in a box, the way are.na tiles them.

/** One block in a box: an image cropped to fill, or a text block's words set
 *  inside a hairline frame, cut where the box ends. */
function blockTile(t, block, { left, top, width, height }) {
  if (block.type === 'image') return imagePlate(t, block.src, { left, top, width, height });
  const pad = 12;
  const size = 18;
  const lead = 21;
  const rows = Math.max(1, Math.floor((height - 2 * pad) / lead));
  let lines = wrapMeasured(block.text || '', size, width - 2 * pad);
  if (lines.length > rows) {
    lines = lines.slice(0, rows);
    lines[rows - 1] = `${lines[rows - 1].replace(/\s+\S*$/, '')}…`;
  }
  return h(
    'div',
    {
      style: {
        position: 'absolute',
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
        overflow: 'hidden',
        border: `1px solid ${t.rule}`,
        background: t.page,
        flexDirection: 'column',
        padding: pad,
      },
    },
    ...lines.map((l) =>
      h('div', { style: { fontSize: size, lineHeight: `${lead}px`, height: lead, color: t.ink, fontWeight: 400, fontFamily: 'Crimson Pro' } }, l),
    ),
  );
}

// No gutter: the name across the top with the block count and age at the end
// of its line, and two rows of seven blocks filling the page between the third
// and seventh rules, the way the channel itself opens on are.na. A long name
// is cut to one line; the blocks are what the card is for.
function channelCard(t, { channel, avatarUri, nsid, folio }) {
  const bcBy = P - LE;
  const COLS = 7;
  const rowsTop = 3 * P;
  const vGap = 8;
  const box = (4 * P - vGap) / 2;
  const hGap = (W - 2 * PAD - COLS * box) / (COLS - 1);
  const blocks = (channel.blocks || []).slice(0, COLS * 2);
  const facts = [
    channel.blockCount != null
      ? `${channel.blockCount.toLocaleString('en-US')} ${channel.blockCount === 1 ? 'block' : 'blocks'}`
      : '',
    channel.age,
  ].filter(Boolean).join(' · ');
  const factsW = facts ? textWidth(facts, 24) + 40 : 0;
  const { size, lines } = fitHeadline(channel.title || '', W - 2 * PAD - factsW, 1, 60, 36);
  return shell(t, [
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: PAD }),
    rowAt(recordCrumb(t, 'curating'), { size: 28, by: bcBy, left: avatarUri ? PAD + 46 + 18 : PAD }),
    at(lines[0] || '', { size, by: 2 * P + HP - 10, left: PAD, weight: 600, color: t.ink, ls: '-0.01em' }),
    facts ? at(facts, { size: 24, by: 2 * P + HP - 10, right: PAD, color: t.inkMuted, weight: 400 }) : null,
    ...blocks.map((b, i) =>
      blockTile(t, b, {
        left: PAD + (i % COLS) * (box + hGap),
        top: rowsTop + Math.floor(i / COLS) * (box + vGap),
        width: box,
        height: box,
      }),
    ),
    at(`day ${folio}`, { size: 22, by: 8 * P - LE, left: PAD, color: t.inkFaint, ls: '0.04em' }),
    at(nsid, { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
  ], {});
}

// ── RECORD: one block of a curating board ───────────────────────────────────
// A block is shared for what it shows, so its card is the picture (or a text
// block's words) before it is anything said about it. Three layouts are in for
// comparison, picked with a temporary ?layout= (a plate, b whole, c bleed; a
// by default). One will stay.

/** The largest box of this shape that fits inside maxW × maxH. */
function fitBox(aspect, maxW, maxH) {
  const a = aspect > 0 ? aspect : 1;
  let w = maxW;
  let hh = w / a;
  if (hh > maxH) {
    hh = maxH;
    w = hh * a;
  }
  return { width: Math.round(w), height: Math.round(hh) };
}

/** A text block: its words as large as their length allows, credited with
 *  the board they are in, in the quote card's frame. Not in quotation marks:
 *  a board's words are often its own. */
function blockWordsCard(t, { block, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const colW = W - PAD - CX;
  const top = 3 * P - 8;
  const { size, pitch, lines } = quoteLines(block.text || '', colW, { marks: false });
  const lastBy = top + (lines.length - 1) * pitch;
  const creditBy = Math.min(7 * P - 8, lastBy + P);
  const RULE = 34;
  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'curating'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    ...lines.map((l, i) =>
      at(l, { size, by: top + i * pitch, left: CX, weight: 400, color: t.ink, ls: size > 40 ? '-0.01em' : undefined }),
    ),
    rowAt(
      [
        h('div', { style: { width: RULE, height: 2, background: t.accent } }),
        h('div', { style: { color: t.inkSoft, fontStyle: 'italic', fontWeight: 400 } },
          fitLine(block.gallery || '', 28, colW - RULE - 14)),
      ],
      { size: 28, by: creditBy, left: CX, gap: 14, align: 'center' },
    ),
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
    halfBands: pitch === HP ? [{ from: 3 * P + HP, to: lastBy + 8 }] : [],
  });
}

// a — plate: the frame every record card shares (the day in the gutter, the
// words in the column), with the picture as a plate on the right whose top
// and bottom land on rules, shaped like the picture so nothing is cropped.
function blockPlateCard(t, { block, avatarUri, nsid, folio }) {
  const CX = 320, bcBy = P - LE;
  const box = block.image ? fitBox(block.image.aspect, 6 * P, 5 * P) : null;
  const plateL = box ? W - PAD - box.width : W - PAD;
  const colW = (box ? plateL - PLATE_CLEAR : W - PAD) - CX;
  const head = block.name || block.gallery || '';
  const { size, lines } = fitHeadline(head, colW, 3, 52, 34);
  const underBy = 3 * P - 8 + lines.length * P;
  return shell(t, [
    at('day', { size: 23, by: 3 * P - LE, left: PAD, color: t.inkFaint, ls: '0.12em' }),
    at(folio, { size: 44, by: 4 * P - 10, left: PAD, color: t.inkSoft }),
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: CX }),
    rowAt(recordCrumb(t, 'curating'), { size: 28, by: bcBy, left: avatarUri ? CX + 46 + 18 : CX }),
    ...lines.map((l, i) =>
      at(l, { size, by: 3 * P - 8 + i * P, left: CX, weight: 600, color: t.ink, ls: '-0.01em' }),
    ),
    // Named after itself, the block says which board it is from; unnamed, the
    // board is already the headline.
    block.name && block.gallery
      ? at(fitMeasured(block.gallery, 28, colW), { size: 28, by: underBy, left: CX, italic: true, weight: 400, color: t.inkSoft })
      : null,
    block.connected
      ? at(fitMeasured(`connected ${block.connected}`, 22, colW), { size: 22, by: 7 * P - 8, left: CX, weight: 400, color: t.inkMuted })
      : null,
    box ? imagePlate(t, block.image.src, { left: plateL, top: 2 * P, width: box.width, height: box.height }) : null,
    at(nsid, { size: 22, by: 8 * P - LE, left: CX, color: t.inkMuted }),
  ], {
    verticals: [PAD, { x: CX, strong: true }, W - PAD],
  });
}

// b — whole: the picture the way the lightbox shows it, whole and as large as
// the page allows between the top rule's band and the foot, centred; the
// breadcrumb names the board, and the block's own name takes the foot.
function blockWholeCard(t, { block, avatarUri, nsid, folio }) {
  const bcBy = P - LE;
  const top = P + HP;
  const box = block.image ? fitBox(block.image.aspect, W - 2 * PAD, 7 * P + HP - top) : null;
  const crumbLeft = avatarUri ? PAD + 46 + 18 : PAD;
  // The crumb's leaf is set at 600, a little wider than the 400 it's measured at.
  const leaf = block.gallery ? fitMeasured(block.gallery, 30, W - PAD - crumbLeft - 240) : '';
  const nsidW = textWidth(nsid, 22) + 40;
  return shell(t, [
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: PAD }),
    rowAt(recordCrumb(t, 'curating', leaf), { size: 28, by: bcBy, left: crumbLeft }),
    box
      ? imagePlate(t, block.image.src, { left: (W - box.width) / 2, top, width: box.width, height: box.height })
      : null,
    at(block.name ? fitMeasured(block.name, 24, W - 2 * PAD - nsidW) : `day ${folio}`, {
      size: block.name ? 24 : 22,
      by: 8 * P - LE,
      left: PAD,
      italic: Boolean(block.name),
      weight: 400,
      color: block.name ? t.inkSoft : t.inkFaint,
    }),
    at(nsid, { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
  ], {});
}

// c — bleed: the picture to every edge, cropped to fill, with a strip of the
// page across the foot carrying the breadcrumb and the block's name. The
// photograph is the card; the notebook is only its label.
function blockBleedCard(t, { block, avatarUri, nsid }) {
  const BAND = 7 * P;
  const crumbLeft = avatarUri ? PAD + 46 + 18 : PAD;
  const head = block.name || block.gallery || '';
  const nsidW = textWidth(nsid, 22) + 40;
  const leaf = block.name && block.gallery ? fitMeasured(block.gallery, 26, W - PAD - crumbLeft - 220 - nsidW) : '';
  return h('div', { style: { position: 'relative', display: 'flex', width: W, height: H, background: t.page, fontFamily: 'Crimson Pro' } },
    block.image
      ? h('img', { src: block.image.src, width: W, height: BAND, style: { position: 'absolute', left: 0, top: 0, objectFit: 'cover' } })
      : null,
    h('div', { style: { position: 'absolute', left: 0, top: BAND, width: W, height: 1, background: t.rule } }),
    at(fitMeasured(head, 40, (W - 2 * PAD) * 0.94), { size: 40, by: BAND + P - 12, left: PAD, weight: 600, color: t.ink, ls: '-0.01em' }),
    avatarMark(t, avatarUri, { textBaseline: H - 22, size: 24, left: PAD, box: 34 }),
    rowAt(recordCrumb(t, 'curating', leaf), { size: 24, by: H - 22, left: avatarUri ? PAD + 34 + 14 : PAD, gap: 12 }),
    at(nsid, { size: 22, by: H - 22, right: PAD, color: t.inkMuted }),
  );
}

function blockCard(t, { block, avatarUri, nsid, folio, layout }) {
  const args = { block, avatarUri, nsid, folio };
  if (block.type === 'text') return blockWordsCard(t, args);
  // A picture that didn't load leaves the plate card's words, which hold the
  // page on their own; the other two would be an empty frame.
  if (block.image && layout === 'b') return blockWholeCard(t, args);
  if (block.image && layout === 'c') return blockBleedCard(t, args);
  return blockPlateCard(t, args);
}

// ── HOME: H4 (index of surfaces, cascade-fade, tighter half-pitch rows) ─────
function homeCardH4(t, { avatarUri, folio, homeIndex, nsid }) {
  const bcBy = P - LE, top0 = 2 * P + HP, sz = 32;
  const rows = homeIndex && homeIndex.length ? homeIndex : [];
  const items = [];
  rows.forEach((r, i) => {
    const by = top0 + i * HP - 8;
    const tt = rows.length > 1 ? 0.08 + (i / (rows.length - 1)) * 0.72 : 0.08;
    items.push(h('div', { style: { position: 'absolute', left: PAD, top: by - R * sz, height: sz, display: 'flex', alignItems: 'baseline', gap: 11, fontSize: sz, lineHeight: 1 } },
      h('div', { style: { color: mix(t.tan, t.page, tt), fontWeight: 600 } }, 'dame.is'),
      h('div', { style: { color: mix(t.ink, t.page, tt), fontStyle: 'italic', fontWeight: 600 } }, r.label),
    ));
    items.push(at(r.nsid, { size: 20, by, right: PAD, color: mix(t.inkMuted, t.page, tt) }));
  });
  return shell(t, [
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: PAD }),
    rowAt([h('div', { style: { color: t.inkFaint } }, 'dame.is')], { size: 28, by: bcBy, left: avatarUri ? PAD + 46 + 18 : PAD }),
    ...items,
    at(`day ${folio}`, { size: 21, by: 8 * P - LE, left: PAD, color: t.inkFaint }),
    at(nsid, { size: 21, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
  ], { halfBands: [{ from: 2 * P, to: top0 + rows.length * HP }] });
}

// ── HOME: H1 (the live three-tone hero sentence, on the grid) ───────────────
function homeCardH1(t, { avatarUri, folio, nsid, hero }) {
  const bcBy = P - LE;
  const lines = hero && hero.length ? hero : [
    { text: 'dame.is', color: t.inkFaint },
    { text: 'a design engineer', color: t.ink },
    { text: 'who makes social software', color: t.accent },
    { text: 'with open protocols', color: t.accent },
  ];
  return shell(t, [
    avatarMark(t, avatarUri, { textBaseline: bcBy, left: PAD }),
    ...lines.map((l, i) => at(l.text, { size: 76, by: (3 + i) * P - 18, color: l.color, weight: 600, ls: '-0.015em' })),
    at(folio, { size: 22, by: 8 * P - LE, left: PAD, color: t.inkFaint, ls: '0.04em' }),
    at(nsid, { size: 22, by: 8 * P - LE, right: PAD, color: t.inkMuted }),
  ]);
}

/**
 * Build the OG card element.
 * @param {object} o
 * @param {string}  o.pathname   request path ('/blogging', '/'); drives home vs sub + breadcrumb
 * @param {string}  o.label      gerund shown big (''=home)
 * @param {string}  o.subtitle   one-line description
 * @param {string}  o.nsid       AT-Protocol lexicon for the margin
 * @param {string[]} [o.segs]    breadcrumb segments (derived from pathname if omitted)
 * @param {string|null} [o.avatarUri] data: URI for the current sky-avatar tile
 * @param {string}  o.folio      day-of-life string ('12,115')
 * @param {'light'|'dark'|object} [o.theme] palette key, or a resolved token map (e.g. themeFromSky)
 * @param {boolean} [o.record]   render the per-record card (title = o.label as a wrapped headline)
 * @param {object}  [o.night]    render the mothing-night card
 *                               ({title,moths,species,span,photos:[{src}]})
 * @param {object}  [o.play]     render one teal.fm play's card
 *                               ({track,artist,album,cover})
 * @param {object}  [o.album]    render one album's card
 *                               ({title,artist,plays,tracks,listened,cover})
 * @param {object}  [o.shelf]    render the albums index card
 *                               ({total,artists,plays,listened,covers:[src]})
 * @param {object}  [o.post]     render a post's card: Dame's with photos, or
 *                               somebody else's under a repost or a like
 *                               ({text,caption,standIn,alt,photos:[{src,aspect}],
 *                               author:{name,handle,avatar}|null})
 * @param {string}  [o.verb]     the post card's breadcrumb gerund
 * @param {object}  [o.participant] render one Ratioed participant's card
 * @param {object}  [o.board]    render the Ratioed participants leaderboard
 * @param {object}  [o.letter]   render the newsletter page's card: {title, subject}
 * @param {object}  [o.guestbook] render the guestbook's card:
 *                               {count, signers:[{name, place}]}
 * @param {object}  [o.block]    render one block of a board:
 *                               {type, name, text, gallery, connected,
 *                               image:{src, aspect}|null}
 * @param {string}  [o.layout]   which block layout, while they're compared
 * @param {object}  [o.channel]  render a curating board's card:
 *                               {title, blockCount, age,
 *                               blocks:[{type:'image',src}|{type:'text',text}]}
 * @param {Array}   [o.homeIndex] [{label,nsid}] for the home index card
 * @param {Array}   [o.hero]      [{text,color}] for the home hero card
 */
export function ogElement(o = {}) {
  const t = (o.theme && typeof o.theme === 'object') ? o.theme : (THEMES[o.theme] || THEMES.light);
  const pathname = (o.pathname || '/').replace(/\/+$/, '') || '/';
  const segs = o.segs || pathname.split('/').filter(Boolean);
  const avatarUri = SHOW_AVATAR ? (o.avatarUri || null) : null;
  const folio = o.folio || '';
  // A piece card carries no label of its own — its headline is a duration —
  // so it has to be picked before the "no label means home" fallback.
  if (o.piece) {
    return ratioedCard(t, { piece: o.piece, marks: o.marks || [], scale: o.scale || {}, avatarUri });
  }
  // A night names itself in its headline rather than in a gerund label, so it
  // has none either — same reason it is picked before the fallback.
  if (o.night) {
    return nightCard(t, { night: o.night, avatarUri, nsid: o.nsid || '', folio });
  }
  // The listening cards name their own subject too — a song title, an album, a
  // shelf — so like the night they carry no gerund label to fall back on and
  // have to be picked before "no label means home".
  if (o.play) {
    return playCard(t, { play: o.play, avatarUri, nsid: o.nsid || '', folio });
  }
  if (o.album) {
    return albumCard(t, { album: o.album, avatarUri, nsid: o.nsid || '' });
  }
  if (o.shelf) {
    return albumsCard(t, { shelf: o.shelf, avatarUri, nsid: o.nsid || '' });
  }
  // Both Ratioed roster cards name their own subject too: a handle and a
  // ranking are not gerunds, so neither carries a label to fall back on.
  if (o.participant) {
    return participantCard(t, { participant: o.participant, scale: o.scale || {}, avatarUri });
  }
  if (o.board) {
    return boardCard(t, { board: o.board, scale: o.scale || {}, avatarUri });
  }
  // A post with photos, or the post a repost or a like points at: its subject
  // is read off the record, so it has no gerund label to fall back on either.
  if (o.post) {
    return postCard(t, { post: o.post, verb: o.verb || segs[0] || 'posting', avatarUri, nsid: o.nsid || '', folio });
  }
  // The newsletter's page draws the email it sends, under its own title.
  if (o.letter) {
    return letterCard(t, { letter: o.letter, avatarUri, nsid: o.nsid || '', folio });
  }
  // One block of a board draws itself.
  if (o.block) {
    return blockCard(t, { block: o.block, avatarUri, nsid: o.nsid || '', folio, layout: o.layout });
  }
  // A curating board draws its blocks.
  if (o.channel) {
    return channelCard(t, { channel: o.channel, avatarUri, nsid: o.nsid || '', folio });
  }
  // The guestbook draws its signers and where they signed from.
  if (o.guestbook) {
    return signedFromCard(t, { guestbook: o.guestbook, avatarUri, nsid: o.nsid || '' });
  }
  // A quoted passage names its essay in its credit, not in a gerund label.
  if (o.quote) {
    return quoteCard(t, { quote: o.quote, avatarUri, nsid: o.nsid || '', folio });
  }

  const isHome = pathname === '/' || !o.label;

  if (isHome) {
    if (HOME_LAYOUT === 'h1') return homeCardH1(t, { avatarUri, folio, nsid: o.nsid || 'is.dame.page', hero: o.hero });
    return homeCardH4(t, { avatarUri, folio, nsid: o.nsid || 'is.dame.page', homeIndex: o.homeIndex || [] });
  }
  if (o.record) {
    return recordCard(t, { segs, title: o.label, subtitle: o.subtitle || '', nsid: o.nsid || '', avatarUri, folio, body: o.body });
  }
  const args = { segs, label: o.label, subtitle: o.subtitle || '', nsid: o.nsid || '', avatarUri, folio };
  return SUBPAGE_LAYOUT === 's0' ? subCardS0(t, args) : subCardS4(t, args);
}
