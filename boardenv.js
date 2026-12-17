// Board Game Sandbox — the shared board environment.
//
// The live zoom/pan state for board viewports, and the pointer wiring
// that drives it: fit on first sight, wheel zoom around the cursor,
// drag-the-background pan, two-finger pinch, and the zoom buttons'
// centre zoom / refit. The transform math is pure (web/boardview.js);
// this module owns the state and the gestures.
//
// ONE implementation serves both pages that render boards: the live
// table (web/app.js) and the component gallery (web/gallery.js). The
// gallery used to render boards with NO environment at all — scale 1,
// top-left, dead zoom controls, the bottom of a tall board simply
// unreachable — while a real table fits the board into its viewport
// and wires every gesture. That made the gallery an unfaithful
// preview of the very layouts it exists to review. Both pages now
// build their render env from a createBoardEnv() instance, so a board
// behaves identically wherever it is drawn.
//
// Usage: the instance's fields go into the render env
// (boardTransform / zoomIn / zoomOut / zoomFit — wireViewport stays a
// no-op there, as in app.js: wiring happens once the element is in the
// document and measurable), and mount(vp, surface, board) is called
// for each rendered viewport — once after it lands in the document,
// and again whenever a hidden container becomes visible (a gallery
// tab switch: an unmeasurable viewport defers its fit until it can
// be measured, and mount is idempotent, so re-mounting is safe).

import { BOARD_UNIT } from './render.js';
import { fitTransform, zoomAt, panBy, transformCss } from './boardview.js';

// Zoom responsiveness (Tyler, 16 Dec 2026 — "the canvas zoom is too
// sensitive, dial it back a fair bit"): every gesture now moves at
// HALF its old logarithmic rate, so zooming feels deliberate rather
// than jumpy. The wheel step is √1.12 ≈ 1.06 per notch (was 1.12),
// the buttons' step is √1.25 ≈ 1.12 per click (was 1.25), and a
// pinch applies the square root of the finger-spread ratio (was the
// ratio itself). The zoom RANGE is unchanged (boardview's MIN_SCALE
// / MAX_SCALE still clamp every step).
export const WHEEL_ZOOM_STEP = 1.06;
export const BUTTON_ZOOM_STEP = 1.12;
export const PINCH_ZOOM_EXPONENT = 0.5;

export function createBoardEnv() {
  const views = new Map(); // boardId -> { t: {tx,ty,scale}, fitted }
  const live = new Map(); //  boardId -> { vp, surface, board }
  const wired = new WeakSet(); // viewport elements already gesture-wired

  function state(id) {
    if (!views.has(id)) views.set(id, { t: { tx: 0, ty: 0, scale: 1 }, fitted: false });
    return views.get(id);
  }

  function apply(id) {
    const entry = live.get(id);
    if (!entry) return;
    const st = state(id);
    entry.surface.style.transform = transformCss(st.t);
    const level = typeof entry.vp.querySelector === 'function'
      ? entry.vp.querySelector('.board-zoom-level') : null;
    if (level) level.textContent = `${Math.round(st.t.scale * 100)}%`;
  }

  function fit(id) {
    const entry = live.get(id);
    if (!entry) return false;
    const { vp, board } = entry;
    if (!(vp.clientWidth > 0) || !(vp.clientHeight > 0)) return false;
    const st = state(id);
    st.t = fitTransform(
      vp.clientWidth, vp.clientHeight,
      board.width * BOARD_UNIT, board.height * BOARD_UNIT
    );
    st.fitted = true;
    apply(id);
    return true;
  }

  function zoomBy(id, factor) {
    const entry = live.get(id);
    if (!entry) return;
    const st = state(id);
    st.t = zoomAt(st.t, factor, entry.vp.clientWidth / 2, entry.vp.clientHeight / 2);
    apply(id);
  }

  // Wire one viewport's gestures (once per element — a re-render
  // builds a fresh element, a re-mount of the same element must not
  // double-wire it). The handlers read the board's state fresh on
  // every event, so a fitted/reset state is picked up live.
  function wire(vp, id) {
    if (wired.has(vp) || typeof vp.addEventListener !== 'function') return;
    wired.add(vp);
    const st = state(id);

    vp.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = vp.getBoundingClientRect();
      st.t = zoomAt(st.t, ev.deltaY < 0 ? WHEEL_ZOOM_STEP : 1 / WHEEL_ZOOM_STEP, ev.clientX - rect.left, ev.clientY - rect.top);
      apply(id);
    }, { passive: false });

    const pointers = new Map(); // pointerId -> { x, y }
    let pan = null; // { id, startX, startY, tx, ty, active }
    let pinch = null; // { dist, midX, midY, t } — snapshot at pinch start
    let suppressClickUntil = 0;

    vp.addEventListener('click', (ev) => {
      if (Date.now() < suppressClickUntil) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);

    vp.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.board-controls')) return;
      // The floating action cluster (app.js) is chrome too: a press on
      // Submit / a draft button is a button press, never a board pan.
      if (ev.target.closest('.board-actions')) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          dist: Math.hypot(a.x - b.x, a.y - b.y),
          midX: (a.x + b.x) / 2,
          midY: (a.y + b.y) / 2,
          t: { ...st.t },
        };
        pan = null;
        vp.setPointerCapture(ev.pointerId);
      } else if (pointers.size === 1) {
        // A pointer starting on a piece belongs to the piece (drag / tap).
        if (ev.target.closest('.piece')) return;
        pan = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY, tx: st.t.tx, ty: st.t.ty, active: false };
      }
    });

    vp.addEventListener('pointermove', (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        if (pinch.dist > 0) {
          // Zoom around the pinch's starting midpoint (in viewport coords),
          // then follow the midpoint's own movement as a pan.
          const rect = vp.getBoundingClientRect();
          const zoomed = zoomAt(
            pinch.t, Math.pow(dist / pinch.dist, PINCH_ZOOM_EXPONENT),
            pinch.midX - rect.left, pinch.midY - rect.top
          );
          st.t = panBy(zoomed, midX - pinch.midX, midY - pinch.midY);
          apply(id);
        }
      } else if (pan && ev.pointerId === pan.id) {
        const dx = ev.clientX - pan.startX;
        const dy = ev.clientY - pan.startY;
        if (!pan.active && Math.hypot(dx, dy) > 5) {
          pan.active = true;
          vp.setPointerCapture(ev.pointerId);
        }
        if (pan.active) {
          st.t = { tx: pan.tx + dx, ty: pan.ty + dy, scale: st.t.scale };
          apply(id);
        }
      }
    });

    const endPointer = (ev) => {
      const wasActive = (pan && pan.active && ev.pointerId === pan.id) || (pinch && pointers.size === 2);
      pointers.delete(ev.pointerId);
      if (pan && ev.pointerId === pan.id) pan = null;
      if (pointers.size < 2) pinch = null;
      if (wasActive) suppressClickUntil = Date.now() + 250;
    };
    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);
  }

  // Mount one rendered viewport: remember it as the board's live
  // element, fit it if it has never been fitted and can be measured,
  // apply the current transform, and wire its gestures (once).
  function mount(vp, surface, board) {
    if (!vp || !surface || !board) return;
    live.set(board.id, { vp, surface, board });
    const st = state(board.id);
    if (!st.fitted) fit(board.id);
    else apply(board.id);
    wire(vp, board.id);
  }

  // Mount every board viewport under a root element, resolving each
  // viewport's board from the registry the caller built while
  // rendering (board id -> board component).
  function mountAll(root, boardById) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const vp of root.querySelectorAll('.board-viewport')) {
      const board = boardById && boardById.get(vp.dataset.boardId);
      const surface = typeof vp.querySelector === 'function'
        ? vp.querySelector('.board-surface') : null;
      if (board && surface) mount(vp, surface, board);
    }
  }

  return {
    // The render-env fields.
    boardTransform: (id) => state(id).t,
    zoomIn: (id) => zoomBy(id, BUTTON_ZOOM_STEP),
    zoomOut: (id) => zoomBy(id, 1 / BUTTON_ZOOM_STEP),
    zoomFit: (id) => { fit(id); },
    // Direct access for the pages' mount passes.
    mount,
    mountAll,
    reset() {
      views.clear();
      live.clear();
    },
  };
}
