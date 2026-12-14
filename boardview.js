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
