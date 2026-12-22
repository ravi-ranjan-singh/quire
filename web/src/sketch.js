// Hand-drawn drawings in Excalidraw's style, rendered with Rough.js.
// Sources: ```excalidraw fenced blocks (JSON: { caption?, elements } or an array, in Excalidraw's element-skeleton
// shape: shapes with `label`, arrows bound with `start: {id}` / `end: {id}`), and Obsidian `.excalidraw.md` files
// (```json or ```compressed-json "## Drawing" block). Full exported Excalidraw elements work too.
// The contract for authors lives in career-copilot/docs/note-visuals.md.
import rough from 'roughjs';
import LZString from 'lz-string';

const NS = 'http://www.w3.org/2000/svg';
const STROKE = '#1e1e1e';
const PAD = 16;
const LINE = 1.25;      // line height, in font sizes
const CHAR = 0.55;      // average glyph width, in font sizes (estimate before measuring)

/** Pull the scene out of an Obsidian .excalidraw.md file. */
export function sceneFromExcalidrawMd(src) {
  const c = /```compressed-json\s*\n([\s\S]*?)```/.exec(src);
  if (c) {
    const json = LZString.decompressFromBase64(c[1].replace(/\s+/g, ''));
    if (!json) throw new Error('could not decompress the drawing');
    return JSON.parse(json);
  }
  const j = /```json\s*\n([\s\S]*?)```/.exec(src);
  if (j) return JSON.parse(j[1]);
  throw new Error('no drawing data in this file');
}

/** Parse a ```excalidraw block. */
export function sceneFromBlock(code) {
  const data = JSON.parse(code);
  return Array.isArray(data) ? { elements: data } : data;
}

// ---------- geometry ----------

const hashSeed = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) % 2147483647 || 1; };
const isShape = (el) => el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond';
const labelText = (l) => (l == null ? '' : typeof l === 'string' ? l : l.text || '');
const isFull = (el) => 'version' in el || 'versionNonce' in el || 'containerId' in el || 'originalText' in el;

/** Point where the ray from the shape's centre towards (tx, ty) leaves the shape, pushed out by `gap`. */
function edgePoint(s, tx, ty, gap = 6) {
  const cx = s.x + s.width / 2, cy = s.y + s.height / 2;
  const dx = tx - cx, dy = ty - cy;
  const hw = Math.abs(s.width) / 2, hh = Math.abs(s.height) / 2;
  if (!dx && !dy) return [cx, cy];
  let t;
  if (s.type === 'ellipse') t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
  else if (s.type === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  const len = Math.hypot(dx, dy);
  return [cx + dx * t + (dx / len) * gap, cy + dy * t + (dy / len) * gap];
}

// Text is measured with the real font (canvas), so wrapping and bounds match what's drawn.
let mctx = null;
const familyCache = new Map();
function cssFamily(family) {
  const v = fontFor(family).slice(4, -1); // var(--hand) → --hand
  if (!familyCache.has(v)) familyCache.set(v, getComputedStyle(document.documentElement).getPropertyValue(v).trim() || 'sans-serif');
  return familyCache.get(v);
}
function textWidth(text, fontSize, family) {
  mctx ||= document.createElement('canvas').getContext('2d');
  mctx.font = `${fontSize}px ${cssFamily(family)}`;
  return mctx.measureText(text).width || text.length * fontSize * CHAR;
}

/** Wrap a label to fit `maxW`, keeping authored line breaks. */
function wrap(text, fontSize, maxW, family) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (textWidth(line, fontSize, family) <= maxW) { out.push(line); continue; }
    let cur = '';
    for (const word of line.split(/\s+/)) {
      if (cur && textWidth(cur + ' ' + word, fontSize, family) > maxW) { out.push(cur); cur = word; }
      else cur = cur ? cur + ' ' + word : word;
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** Turn skeleton + full elements into one list of drawables with absolute geometry. */
function layout(elements) {
  const els = (elements || []).filter((e) => e && !e.isDeleted && e.type);
  const byId = new Map(els.filter((e) => e.id).map((e) => [e.id, e]));
  const out = [];
  els.forEach((el, i) => {
    const seed = el.seed || hashSeed(el.id || i);
    const base = { ...el, seed };
    if (isShape(el)) {
      out.push({ kind: 'shape', ...base });
      const text = labelText(el.label);
      if (text) {
        const fontSize = el.label?.fontSize || el.fontSize || 20;
        const lines = wrap(text, fontSize, Math.abs(el.width) - 20, el.fontFamily);
        // Diamonds and ellipses have less room inside than their box: allow ~70% of the height.
        const room = Math.abs(el.height) * (el.type === 'rectangle' ? 1 : 0.7) - 8;
        out.push({ kind: 'text', lines, fontSize, anchor: 'middle', ax: el.x + el.width / 2, cy: el.y + el.height / 2,
          maxW: Math.abs(el.width) - 12, overflow: lines.length * fontSize * LINE > room,
          color: el.label?.strokeColor || el.strokeColor || STROKE, fontFamily: el.fontFamily, opacity: el.opacity });
      }
    } else if (el.type === 'text') {
      const fontSize = el.fontSize || 20;
      const lines = String(el.text ?? el.originalText ?? '').split('\n');
      const align = el.textAlign || 'left';
      let ax = el.x;
      if (isFull(el) && el.width) ax = align === 'center' ? el.x + el.width / 2 : align === 'right' ? el.x + el.width : el.x;
      out.push({ kind: 'text', lines, fontSize, anchor: align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start',
        ax, top: el.y, maxW: isFull(el) && el.width ? el.width + 4 : 0, color: el.strokeColor || STROKE, fontFamily: el.fontFamily, opacity: el.opacity });
    } else if (el.type === 'arrow' || el.type === 'line') {
      let pts;
      const sId = el.start?.id || (typeof el.start === 'string' ? el.start : null);
      const eId = el.end?.id || (typeof el.end === 'string' ? el.end : null);
      const s = sId && byId.get(sId), e = eId && byId.get(eId);
      if (s && e) {
        const sc = [s.x + s.width / 2, s.y + s.height / 2], ec = [e.x + e.width / 2, e.y + e.height / 2];
        pts = [edgePoint(s, ec[0], ec[1]), edgePoint(e, sc[0], sc[1])];
      } else if (el.points?.length >= 2) {
        pts = el.points.map(([px, py]) => [el.x + px, el.y + py]);
      } else if (el.width != null || el.height != null) {
        pts = [[el.x, el.y], [el.x + (el.width || 0), el.y + (el.height || 0)]];
      } else if (sId || eId) {
        throw new Error(`${el.type} ${el.id || '#' + i}: start/end id "${sId && !s ? sId : eId}" not found`);
      } else {
        throw new Error(`${el.type} ${el.id || '#' + i} has no points and no start/end`);
      }
      const isArrow = el.type === 'arrow';
      out.push({ kind: 'path', ...base, pts,
        startHead: el.startArrowhead ?? null,
        endHead: el.endArrowhead !== undefined ? el.endArrowhead : isArrow ? 'arrow' : null });
      const text = labelText(el.label);
      if (text) {
        const [mx, my] = midpoint(pts);
        const fontSize = el.label?.fontSize || 16;
        out.push({ kind: 'text', lines: text.split('\n'), fontSize, anchor: 'middle', ax: mx, cy: my, bg: true, maxW: 0,
          color: el.label?.strokeColor || el.strokeColor || STROKE, fontFamily: el.fontFamily });
      }
    } else if (el.type === 'freedraw' && el.points?.length) {
      out.push({ kind: 'free', ...base, pts: el.points.map(([px, py]) => [el.x + px, el.y + py]) });
    } else if (el.type === 'frame') {
      out.push({ kind: 'shape', ...base, type: 'rectangle', strokeStyle: 'dashed', backgroundColor: 'transparent', roundness: null });
    } else if (el.type === 'image') {
      out.push({ kind: 'shape', ...base, type: 'rectangle', strokeStyle: 'dashed', backgroundColor: 'transparent' });
    }
  });
  return out;
}

function midpoint(pts) {
  let total = 0;
  const segs = [];
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push(l); total += l; }
  let half = total / 2;
  for (let i = 0; i < segs.length; i++) {
    if (half <= segs[i]) { const t = segs[i] ? half / segs[i] : 0; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]; }
    half -= segs[i];
  }
  return pts[0];
}

function bounds(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const it of items) {
    if (it.kind === 'shape') { add(it.x, it.y); add(it.x + it.width, it.y + it.height); }
    else if (it.kind === 'path' || it.kind === 'free') it.pts.forEach(([x, y]) => add(x, y));
    else if (it.kind === 'text') {
      const w = Math.min(it.maxW || Infinity, Math.max(...it.lines.map((l) => textWidth(l, it.fontSize, it.fontFamily))));
      const h = it.lines.length * it.fontSize * LINE;
      const left = it.anchor === 'middle' ? it.ax - w / 2 : it.anchor === 'end' ? it.ax - w : it.ax;
      const top = it.top ?? it.cy - h / 2;
      add(left, top); add(left + w, top + h);
    }
  }
  return isFinite(x0) ? { x: x0 - PAD, y: y0 - PAD, w: x1 - x0 + 2 * PAD, h: y1 - y0 + 2 * PAD } : { x: 0, y: 0, w: 10, h: 10 };
}

// ---------- drawing ----------

function roughOpts(el) {
  const sw = el.strokeWidth || 2;
  const fill = el.backgroundColor && el.backgroundColor !== 'transparent' ? el.backgroundColor : undefined;
  const o = {
    seed: el.seed, roughness: el.roughness ?? 1, stroke: el.strokeColor || STROKE, strokeWidth: sw,
    bowing: 1, preserveVertices: true,
  };
  if (fill) {
    o.fill = fill;
    o.fillStyle = el.fillStyle || 'solid';
    o.hachureGap = sw * 4; o.fillWeight = sw / 2;
  }
  if (el.strokeStyle === 'dashed') { o.strokeLineDash = [8, 8 + sw]; o.disableMultiStroke = true; }
  if (el.strokeStyle === 'dotted') { o.strokeLineDash = [1.5, 6 + sw]; o.disableMultiStroke = true; }
  return o;
}

function roundedRectPath(x, y, w, h, r) {
  return `M${x + r} ${y} L${x + w - r} ${y} Q${x + w} ${y} ${x + w} ${y + r} L${x + w} ${y + h - r} Q${x + w} ${y + h} ${x + w - r} ${y + h} ` +
    `L${x + r} ${y + h} Q${x} ${y + h} ${x} ${y + h - r} L${x} ${y + r} Q${x} ${y} ${x + r} ${y}`;
}

function drawShape(rc, el) {
  const o = roughOpts(el);
  let { x, y, width: w, height: h } = el;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  if (el.type === 'ellipse') return rc.ellipse(x + w / 2, y + h / 2, w, h, o);
  if (el.type === 'diamond') return rc.polygon([[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]], o);
  // Skeleton shapes are rounded unless `roundness: null`; exported shapes carry roundness explicitly.
  const rounded = 'roundness' in el ? !!el.roundness : true;
  if (!rounded) return rc.rectangle(x, y, w, h, o);
  const r = Math.min(32, Math.min(w, h) * 0.25);
  return rc.path(roundedRectPath(x, y, w, h, r), o);
}

function arrowhead(rc, kind, tip, from, el) {
  if (!kind) return [];
  const sw = el.strokeWidth || 2;
  const o = { ...roughOpts(el), strokeLineDash: undefined, fill: undefined };
  const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const segLen = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
  const len = Math.min(kind === 'arrow' ? 20 + sw * 2 : 15 + sw * 2, segLen * 0.6);
  const at = (a, l) => [tip[0] - l * Math.cos(ang + a), tip[1] - l * Math.sin(ang + a)];
  const spread = Math.PI / 9;
  if (kind === 'arrow') return [rc.linearPath([at(spread, len), tip, at(-spread, len)], o)];
  if (kind === 'triangle') return [rc.polygon([at(spread, len), tip, at(-spread, len)], { ...o, fill: o.stroke, fillStyle: 'solid' })];
  if (kind === 'dot' || kind === 'circle') return [rc.circle(tip[0], tip[1], 6 + sw * 2, { ...o, fill: o.stroke, fillStyle: 'solid' })];
  if (kind === 'bar') { const p = Math.PI / 2; return [rc.line(...at(p, 10), ...at(-p, 10), o)]; }
  return [];
}

function drawPath(rc, el) {
  const o = roughOpts(el);
  const nodes = [];
  const curved = el.roundness && el.pts.length > 2;
  if (el.type === 'line' && el.backgroundColor && el.backgroundColor !== 'transparent' && el.pts.length > 2) nodes.push(rc.polygon(el.pts, o));
  else nodes.push(curved ? rc.curve(el.pts, { ...o, fill: undefined }) : rc.linearPath(el.pts, { ...o, fill: undefined }));
  const n = el.pts.length;
  nodes.push(...arrowhead(rc, el.endHead, el.pts[n - 1], el.pts[n - 2], el));
  nodes.push(...arrowhead(rc, el.startHead, el.pts[0], el.pts[1], el));
  return nodes;
}

function fontFor(family) {
  if (family === 2 || family === 6) return 'var(--font-ui)';
  if (family === 3 || family === 8) return 'var(--font-mono)';
  return 'var(--hand)';
}

function drawText(svg, it) {
  const g = document.createElementNS(NS, 'g');
  if (it.overflow) g.dataset.overflow = it.lines.join(' ');
  const lh = it.fontSize * LINE;
  const h = it.lines.length * lh;
  const top = it.top ?? it.cy - h / 2;
  const text = document.createElementNS(NS, 'text');
  text.setAttribute('text-anchor', it.anchor);
  text.setAttribute('font-size', it.fontSize);
  text.setAttribute('fill', it.color);
  text.style.fontFamily = fontFor(it.fontFamily);
  if (it.opacity != null && it.opacity < 100) text.setAttribute('opacity', it.opacity / 100);
  it.lines.forEach((line, i) => {
    const t = document.createElementNS(NS, 'tspan');
    t.setAttribute('x', it.ax);
    t.setAttribute('y', top + i * lh + it.fontSize * 0.95);
    t.textContent = line || ' ';
    if (it.maxW) t.dataset.maxw = it.maxW;
    text.appendChild(t);
  });
  if (it.bg) {
    const w = Math.max(...it.lines.map((l) => textWidth(l, it.fontSize, it.fontFamily))) + 12;
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', it.ax - w / 2); r.setAttribute('y', top - 2);
    r.setAttribute('width', w); r.setAttribute('height', h + 4);
    r.setAttribute('rx', 4); r.setAttribute('fill', '#ffffff'); r.setAttribute('class', 'label-bg');
    g.appendChild(r);
  }
  g.appendChild(text);
  svg.appendChild(g);
}

/** Render a scene into an <svg>. Throws on bad data (the caller shows the error). */
export function sceneToSvg(scene) {
  const items = layout(scene.elements);
  const svg = document.createElementNS(NS, 'svg');
  const b = bounds(items);
  svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
  svg.setAttribute('width', Math.round(b.w));
  svg.setAttribute('height', Math.round(b.h));
  svg.style.setProperty('--sketch-w', Math.round(b.w));
  svg.setAttribute('role', 'img');
  const rc = rough.svg(svg);
  for (const it of items) {
    let nodes = [];
    if (it.kind === 'shape') nodes = [drawShape(rc, it)];
    else if (it.kind === 'path') nodes = drawPath(rc, it);
    else if (it.kind === 'free') {
      const p = document.createElementNS(NS, 'polyline');
      p.setAttribute('points', it.pts.map((q) => q.join(',')).join(' '));
      p.setAttribute('fill', 'none'); p.setAttribute('stroke', it.strokeColor || STROKE);
      p.setAttribute('stroke-width', it.strokeWidth || 2); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
      nodes = [p];
    } else if (it.kind === 'text') { drawText(svg, it); continue; }
    for (const n of nodes) {
      if (it.opacity != null && it.opacity < 100) n.setAttribute('opacity', it.opacity / 100);
      svg.appendChild(n);
    }
  }
  return svg;
}

/** After the svg is in the document: squeeze any line that came out wider than its box. */
export function fitText(svg) {
  for (const t of svg.querySelectorAll('tspan[data-maxw]')) {
    const max = +t.dataset.maxw;
    try {
      if (t.getComputedTextLength() > max) { t.setAttribute('textLength', max); t.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    } catch { /* not rendered (hidden); leave it */ }
  }
}

/** Build the <figure> for a scene, or an error card. */
export function sketchFigure(getScene, fallbackCaption = '') {
  const fig = document.createElement('figure');
  fig.className = 'sketch';
  try {
    const scene = getScene();
    const svg = sceneToSvg(scene);
    fig.appendChild(svg);
    const cap = scene.caption || fallbackCaption;
    if (cap) {
      const c = document.createElement('figcaption');
      c.className = 'caption';
      c.textContent = cap;
      fig.appendChild(c);
    }
  } catch (e) {
    fig.className = 'sketch sketch-error';
    fig.textContent = `Drawing couldn't be rendered: ${e.message}`;
  }
  return fig;
}
