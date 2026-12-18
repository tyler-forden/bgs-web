// Board Game Sandbox — board viewport transform math (pure, testable).
//
// A board surface (see the `board` component in render.js) is shown inside
// a viewport through a transform { tx, ty, scale }: the surface's top-left
// corner sits at (tx, ty) in viewport pixels and is scaled by `scale`.
// Zooming, panning and fitting are just arithmetic on that triple — kept
// here, free of DOM, so test/boardview.test.js can pin the behaviour and
// web/app.js only has to apply the result to an element's style.
//
// Pure functions only — no DOM, no state.

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 3;

export function clampScale(scale) {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

// The transform that fits a board of (boardW × boardH) pixels inside a
// viewport of (viewW × viewH) pixels, centred, never upscaling past 1.
export function fitTransform(viewW, viewH, boardW, boardH) {
  if (!(viewW > 0) || !(viewH > 0) || !(boardW > 0) || !(boardH > 0)) {
    return { tx: 0, ty: 0, scale: 1 };
  }
  const scale = Math.min(1, viewW / boardW, viewH / boardH);
  return {
    tx: (viewW - boardW * scale) / 2,
    ty: (viewH - boardH * scale) / 2,
    scale,
  };
}

// The transform that fits a RECT of the board (surface pixels) inside
// a viewport, centred — a split-view pane's home framing for one
// canvas view (web/splitview.js). Unlike fitTransform this MAY
// upscale: a pane exists to fill its window with its rect, however
// large the window is. The scale still respects MAX_SCALE.
export function fitRectTransform(viewW, viewH, rect) {
  if (!(viewW > 0) || !(viewH > 0) || !rect || !(rect.w > 0) || !(rect.h > 0)) {
    return { tx: 0, ty: 0, scale: 1 };
  }
  const scale = clampScale(Math.min(viewW / rect.w, viewH / rect.h));
  return {
    tx: (viewW - rect.w * scale) / 2 - rect.x * scale,
    ty: (viewH - rect.h * scale) / 2 - rect.y * scale,
    scale,
  };
}

// Hard clip: pull a transform back so the visible window never leaves
// `rect` (surface pixels). On any axis where the window is LARGER
// than the rect, the rect is centred instead (there is nowhere to
// pan). Returns a new transform; the input is untouched.
export function clampWindowToRect(t, viewW, viewH, rect) {
  if (!rect || !t || !(t.scale > 0)) return t;
  const clampAxis = (tPos, viewSize, rectPos, rectSize) => {
    const win = viewSize / t.scale;
    if (win >= rectSize) return viewSize / 2 - (rectPos + rectSize / 2) * t.scale;
    const lo = viewSize - (rectPos + rectSize) * t.scale;
    const hi = -rectPos * t.scale;
    return Math.min(hi, Math.max(lo, tPos));
  };
  return {
    tx: clampAxis(t.tx, viewW, rect.x, rect.w),
    ty: clampAxis(t.ty, viewH, rect.y, rect.h),
    scale: t.scale,
  };
}

// The split-view arrangement (web/splitview.js): size each pane's
// VIEWPORT so its box takes its canvas view's aspect exactly — at
// the fit zoom the visible window is then the view's rect on both
// axes, never more. The panes stack along one axis ('column':
// vertical stacking, 'row': side by side); `header` is the pixel
// height of each pane's header, which rides on top of its viewport
// inside the pane's box.
//
// Shares weight the division of the STACKING axis: in column mode
// pane i's viewport height is u·share_i and its width follows from
// its aspect (u·share_i·aspect_i); in row mode its width is
// u·share_i and its height u·share_i/aspect_i. The unit u is the
// LARGEST the arrangement allows: capped by the stacking axis
// (the panes plus their headers must fit the container's length)
// and by the cross axis (no pane may stick out of the container's
// other dimension) — hitting the cross cap scales every pane down
// uniformly.
//
// Then the ENLARGE pass (Tyler, 18 Dec 2026 — one rule for both
// orientations): each pane enlarges, uniformly, its aspect exact,
// until a bound stops it — the container's width, the container's
// height, or the panes together filling the stacking axis. The
// panes enlarge together at one rate; a pane that meets its
// cross-axis bound stops there while the rest keep enlarging, so
// no pane is privileged and the cases fall out of the geometry: a
// pane the share-weighted solve left a sliver under the width
// stretches to the width; a pane beside a height-bound pane grows
// until the pair fills the width; panes already at a bound do not
// move. Whatever room is still left over after every pane has met
// a bound stays at the end of the stacking axis, unfilled.
// Returns one { w, h } per pane, or null when there is nothing
// sensible to lay out.
export function splitPaneLayout({ width, height, header = 0, orientation, panes }) {
  if (!(width > 0) || !(height > 0) || !Array.isArray(panes) || panes.length === 0) return null;
  const hdr = Number.isFinite(header) && header > 0 ? header : 0;
  const items = panes.map((p) => ({
    aspect: p && Number.isFinite(p.aspect) && p.aspect > 0 ? p.aspect : 1,
    share: p && Number.isFinite(p.share) && p.share > 0 ? p.share : 1,
  }));
  const sumShares = items.reduce((a, p) => a + p.share, 0);
  let u;
  if (orientation === 'row') {
    u = width / sumShares;
    for (const p of items) u = Math.min(u, ((height - hdr) * p.aspect) / p.share);
  } else {
    u = (height - items.length * hdr) / sumShares;
    for (const p of items) u = Math.min(u, width / (p.share * p.aspect));
  }
  if (!(u > 0) || !Number.isFinite(u)) return null;
  const boxes = items.map((p) => (orientation === 'row'
    ? { w: u * p.share, h: (u * p.share) / p.aspect }
    : { w: u * p.share * p.aspect, h: u * p.share }));

  // The enlarge pass, in stacking/cross terms so both orientations
  // run the one rule. The stacking axis is shared room (the panes
  // together may not exceed it); the cross axis is each pane's own
  // bound. The limits are the viewport boxes' own, matching how
  // the unit was solved: in a row the header rides inside the
  // cross axis (each box's height is the container's height less
  // one header), in a column inside the stacking axis (the boxes'
  // heights together get the container's height less every
  // header).
  const row = orientation === 'row';
  const stackOf = (b) => (row ? b.w : b.h);
  const crossOf = (b) => (row ? b.h : b.w);
  const stackLimit = row ? width : height - items.length * hdr;
  const crossLimit = row ? height - hdr : width;
  const EPS = 1e-9;
  for (let round = 0; round <= boxes.length + 1; round++) {
    // A round enlarges every pane not yet at its cross bound, all
    // at one rate, up to the nearest bound: the closest cross
    // bound among them, or the stacking axis filling up.
    const active = boxes.filter((b) => crossLimit / crossOf(b) > 1 + EPS);
    if (!active.length) break;
    let total = 0;
    let activeStack = 0;
    for (const b of boxes) total += stackOf(b);
    for (const b of active) activeStack += stackOf(b);
    if (!(activeStack > 0)) break;
    let f = Infinity;
    for (const b of active) f = Math.min(f, crossLimit / crossOf(b));
    f = Math.min(f, (stackLimit - (total - activeStack)) / activeStack);
    if (!(f > 1 + EPS)) break; // the stacking bound stops everyone left
    for (const b of active) { b.w *= f; b.h *= f; }
    // Panes that met their cross bound drop out next round; if the
    // stacking axis filled, the next round's factor is 1 and the
    // loop ends there.
  }
  return boxes;
}

// Zoom by `factor` around the viewport point (px, py): the board point
// under the cursor stays under the cursor.
export function zoomAt(t, factor, px, py) {
  const scale = clampScale(t.scale * factor);
  const boardX = (px - t.tx) / t.scale;
  const boardY = (py - t.ty) / t.scale;
  return { tx: px - boardX * scale, ty: py - boardY * scale, scale };
}

// Pan by a pixel delta.
export function panBy(t, dx, dy) {
  return { tx: t.tx + dx, ty: t.ty + dy, scale: t.scale };
}

// The CSS transform string for a surface element (transform-origin 0 0).
export function transformCss(t) {
  return `translate(${t.tx}px, ${t.ty}px) scale(${t.scale})`;
}
