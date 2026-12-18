// Board Game Sandbox — canvas split views (Tyler, 18 Dec 2026).
//
// A setup may declare named rectangular VIEWS of its board ("canvas
// views" — a view bound to a seat is a PLAYER view) and a SPLIT: a
// list of PANES, each bound to one canvas view or a list of them.
// The declarations ride the table's state summary (snapshotted into
// the table's config at creation — shared/engine.js); this module is
// the client's whole rendering of them. Each pane is a CAMERA onto
// the one board scene: the board is rendered once per pane through
// the real board builder, and the pane's camera frames its current
// view's rect in the pane's window, with that view's own zoom on
// top. Nothing here touches game state — views are rendering data
// only, and a table whose setup declares none never reaches this
// module at all.
//
// ONE implementation serves both pages that render split views: the
// live table (web/app.js) and the component gallery (web/gallery.js)
// — the same arrangement as the shared board environment
// (web/boardenv.js), whose gesture feel the pane cameras mirror
// (same zoom steps, background pan, pinch, click suppression after a
// pan).
//
// Panes are FLUSH (Tyler, 18 Dec 2026): they stretch to the extremes
// of their window with no borders, gaps, padding or card framing
// around or between them (web/style.css carries the rules). A pane's
// only chrome is its header — the current view's name, the switcher
// when the pane is bound to a list, the Mine button, and the
// zoom-controls toggle. The header's controls sit in FIXED SLOTS
// (a CSS grid of fixed tracks in web/style.css, each control
// pinned to its column; the name alone flexes between them), so
// switching views — a longer or shorter name, Mine appearing or
// not — never moves a button. The zoom controls themselves stay
// the board's small overlay cluster, hideable per player.
//
// A pane shows EXACTLY its view's rect (Tyler, 18 Dec 2026): the
// pane's box takes the current view's aspect ratio, so at the fit
// zoom the visible window is the rect on both axes — a pane never
// shows canvas outside its view just because the window's shape
// differs from the rect's. relayout() does the sizing with the pure
// arrangement in boardview.js (splitPaneLayout): shares weight the
// division of the stacking axis, each pane's cross-axis size
// follows from its aspect, an arrangement that would overflow the
// cross axis scales down uniformly — and then the enlarge pass
// stretches each pane, uniformly, aspect exact, until a bound
// stops it (the container's width, its height, or the panes
// together filling the stacking axis). A pane is never stretched
// OFF-aspect; whatever space is still left over sits at the end
// of the stacking axis (the arrangement is not centred), showing
// the container's background, painted in the canvas colour (the
// host passes it as surfaceColor — render.js's boardColorOf), so
// panes and surround read as one continuous table surface. A pane
// bound to a list re-shapes when its view switches.
//
// RESIZES (window resize, phone rotation, a form-factor flip): the
// fit scale depends on the pane's pixel size, so a size change
// re-derives the camera against the NEW fit — the zoom multiplier
// relative to fit is preserved (at fit stays at fit, 2× stays 2×)
// and the clip is re-applied at the new size. mountPane is the
// resize path: hosts call mountAll when sizes may have changed
// (the table page wires window resize to it; the gallery and the
// setup editor call it when their previews (re)render or appear).
//
// ARRANGEMENT (Tyler, 18 Dec 2026): which way the panes divide —
// stacked or side by side — follows the container's SHAPE, not
// its width: taller than wide stacks the panes, wider than tall
// sits them side by side. (The width breakpoint it replaces gave
// a portrait tablet the side-by-side row its width asked for and
// left the bottom half of the screen empty; the shape rule gives
// it the stack, and the panes fill the height.) A resize that
// crosses square flips the arrangement through the same resize
// path, so zooms and view selections ride across. On the live
// table the player can override the rule — a Layout control
// (Auto / Stacked / Side by side) over the panes, remembered per
// setup + player; Auto is the shape rule and the default. The
// editor and gallery render without the control: their previews
// follow the shape alone, exercised by their own shape toggles.

import { BOARD_UNIT } from './render.js';
import {
  fitRectTransform, clampWindowToRect, zoomAt, panBy, transformCss, splitPaneLayout,
} from './boardview.js';
import { WHEEL_ZOOM_STEP, BUTTON_ZOOM_STEP, PINCH_ZOOM_EXPONENT } from './boardenv.js';

const closestOf = (el, sel) =>
  el && typeof el.closest === 'function' ? el.closest(sel) : null;

function storageGet(storage, key) {
  try {
    return storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(storage, key, value) {
  try {
    if (storage && typeof storage.setItem === 'function') storage.setItem(key, value);
  } catch {
    /* storage is a nicety (private mode, quotas) — never the feature */
  }
}

// The split declaration a state summary carries, or null when the
// table's setup declared none — the caller then renders the single
// canvas exactly as it always has.
export function splitDeclarationOf(summary) {
  if (!summary || !Array.isArray(summary.views) || summary.views.length === 0) return null;
  const split = summary.split;
  if (!split || !Array.isArray(split.panes) || split.panes.length === 0) return null;
  return { views: summary.views, split };
}

// A canvas view's display name: a player view shows its seat's
// username (display-time substitution, exactly as frame titles do),
// falling back to the seat's label, then the declared name. The
// viewer's OWN player view reads "<name> — your area".
export function viewDisplayName(view, seats, username) {
  if (!view) return '';
  if (view.seat) {
    const seat = (seats || []).find((s) => s && s.id === view.seat);
    const name = (seat && (seat.username || seat.label)) || view.name || view.id;
    return seat && username && seat.username === username ? `${name} — your area` : name;
  }
  return view.name || view.id;
}

// The views of one pane that can actually be shown at this table:
// the declared ones, in declared order, with player views filtered
// to seats that are SEATED (claimed) — an unclaimed seat's area is
// not a place anyone needs to look at yet.
export function paneViews(paneDef, views, seats) {
  const byId = new Map((views || []).map((v) => [v.id, v]));
  const out = [];
  for (const id of (paneDef && paneDef.views) || []) {
    const v = byId.get(id);
    if (!v) continue;
    if (v.seat) {
      const seat = (seats || []).find((s) => s && s.id === v.seat);
      if (!seat || !seat.username) continue;
    }
    out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The pane set: one object per (table, declaration). Its pane STATES
// (current view, per-view camera transforms) live here, outside the
// DOM, because the host page rebuilds the pane elements on every
// render — build(makeViewport) stamps fresh DOM from the states,
// mountAll() wires the fresh elements' cameras. makeViewport is the
// host's board builder: it receives the pane's camera env (the five
// board-camera fields of the render env) and returns the pane's
// .board-viewport element.
// ---------------------------------------------------------------------------
export function createSplitPanes({ views, split, getSeats, username, storage, setupId, surfaceColor, arrangementControl }) {
  const clip = split && split.clip === 'free' ? 'free' : 'hard';
  const zoomKey = (viewId) => `bgs-view-zoom:${setupId}:${viewId}`;
  const controlsKey = `bgs-pane-controls:${setupId}`;
  let controlsHidden = storageGet(storage, controlsKey) === 'hidden';

  // The arrangement override — live table only (the host passes
  // arrangementControl): 'auto' follows the container's shape,
  // 'stacked' / 'side' force an arrangement. Remembered per setup
  // + player, the way the per-view zooms are remembered per setup
  // + view. Hosts that don't pass the flag (the editor preview,
  // the gallery) never read or write it: their previews follow
  // the shape rule alone.
  const arrangementKey = `bgs-split-arrangement:${setupId}:${username || ''}`;
  let arrangement = 'auto';
  if (arrangementControl) {
    const raw = storageGet(storage, arrangementKey);
    if (raw === 'stacked' || raw === 'side') arrangement = raw;
  }

  const panesEl = () => state.el;
  const state = { el: null, panes: [], headerH: 0, arrangeBtns: [] };

  function makePane(def) {
    const pane = {
      def,
      // The pane's declared SHARE — its relative size in the layout.
      // Null when undeclared: the stylesheet's default proportions
      // (55/45 stacked, 3:2 side by side) then rule, exactly as
      // before shares existed.
      share: def && typeof def.share === 'number' && Number.isFinite(def.share) && def.share > 0
        ? def.share : null,
      viewId: null, // resolved lazily (seats can still be filling)
      t: null, // the live transform for the current view
      vpSize: null, // { w, h } the live transform was composed at — a
      // different size on a later mount is a resize to re-derive from
      tByView: new Map(), // viewId -> transform, kept across switches
      live: null, // { vp, surface } of the latest build
      wired: new WeakSet(),
      wrapEl: null, // the .split-pane element of the latest build
      headEl: null, // its header (relayout measures its height)
      nameEl: null,
      mineEl: null,
      env: null,
    };
    pane.env = {
      boardTransform: () => pane.t || { tx: 0, ty: 0, scale: 1 },
      zoomIn: () => zoomButton(pane, BUTTON_ZOOM_STEP),
      zoomOut: () => zoomButton(pane, 1 / BUTTON_ZOOM_STEP),
      zoomFit: () => refit(pane),
      wireViewport: () => {}, // wired by mountAll, once measurable
    };
    return pane;
  }

  const availableNow = (pane) => paneViews(pane.def, views, getSeats ? getSeats() : []);

  function currentView(pane) {
    const avail = availableNow(pane);
    if (avail.length === 0) return null;
    if (!pane.viewId || !avail.some((v) => v.id === pane.viewId)) {
      // Default: the viewer's own player view when this pane can
      // show it (a player pane opens on YOUR area), else the first.
      const own = avail.find(
        (v) => v.seat && (getSeats ? getSeats() : [])
          .some((s) => s && s.id === v.seat && s.username === username)
      );
      pane.viewId = (own || avail[0]).id;
    }
    return avail.find((v) => v.id === pane.viewId) || avail[0];
  }

  const rectPxOf = (view) => ({
    x: view.rect.x * BOARD_UNIT, y: view.rect.y * BOARD_UNIT,
    w: view.rect.w * BOARD_UNIT, h: view.rect.h * BOARD_UNIT,
  });

  function zoomOf(viewId) {
    const raw = parseFloat(storageGet(storage, zoomKey(viewId)));
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  }

  // Hard clip, in full: the window never leaves the view's rect AND
  // the zoom never goes below the rect's home framing. The scale
  // floor is the half clampWindowToRect cannot do — it only
  // repositions tx/ty, so with the scale under the fit scale it
  // would centre the rect and still show canvas beyond it. Floor
  // first (zoom back up to the fit scale around the pane's centre —
  // this also sanitises a persisted zoom multiplier below 1), then
  // let the window clamp position what remains.
  function applyHardClip(pane, t) {
    const view = currentView(pane);
    if (!view || !pane.live || !t || !(t.scale > 0)) return t;
    const { vp } = pane.live;
    if (!(vp.clientWidth > 0) || !(vp.clientHeight > 0)) return t;
    const rect = rectPxOf(view);
    const fit = fitRectTransform(vp.clientWidth, vp.clientHeight, rect);
    let out = t;
    if (fit.scale > 0 && t.scale < fit.scale) {
      out = zoomAt(t, fit.scale / t.scale, vp.clientWidth / 2, vp.clientHeight / 2);
    }
    return clampWindowToRect(out, vp.clientWidth, vp.clientHeight, rect);
  }

  // The home framing for the pane's current view at its remembered
  // zoom: fit the rect, apply the zoom around the pane's centre,
  // then (hard clip) apply the clip — scale floor and window clamp.
  function composeT(pane) {
    const view = currentView(pane);
    if (!view || !pane.live) return { tx: 0, ty: 0, scale: 1 };
    const { vp } = pane.live;
    const base = fitRectTransform(vp.clientWidth, vp.clientHeight, rectPxOf(view));
    let t = zoomAt(base, zoomOf(view.id), vp.clientWidth / 2, vp.clientHeight / 2);
    if (clip === 'hard') t = applyHardClip(pane, t);
    if (vp.clientWidth > 0 && vp.clientHeight > 0) {
      pane.vpSize = { w: vp.clientWidth, h: vp.clientHeight };
    }
    return t;
  }

  // The pane's window changed size since its camera was composed:
  // re-derive the transform against the NEW fit scale, preserving
  // the zoom multiplier the live transform carries relative to the
  // OLD fit (a pane at fit stays exactly at fit; a pane zoomed 2×
  // stays 2×), then re-apply the clip at the new size — a shrink
  // never leaves the window larger than the rect, a grow never
  // leaves it under-filled. The framing re-centres (the pan offset
  // is not carried over), as a Fit would.
  function refitOnResize(pane) {
    const view = currentView(pane);
    if (!view || !pane.live || !pane.t || !pane.vpSize) return;
    const { vp } = pane.live;
    const w = vp.clientWidth;
    const h = vp.clientHeight;
    if (!(w > 0) || !(h > 0)) return;
    if (pane.vpSize.w === w && pane.vpSize.h === h) return;
    const rect = rectPxOf(view);
    const oldFit = fitRectTransform(pane.vpSize.w, pane.vpSize.h, rect);
    const mult = oldFit.scale > 0 && pane.t.scale > 0 ? pane.t.scale / oldFit.scale : 1;
    const base = fitRectTransform(w, h, rect);
    let t = zoomAt(base, mult, w / 2, h / 2);
    if (clip === 'hard') t = applyHardClip(pane, t);
    pane.t = t;
    pane.vpSize = { w, h };
    // Cached transforms for the pane's other views were composed at
    // the old size — drop them; those views recompose from their
    // remembered zoom multipliers at the new size when next shown.
    pane.tByView.clear();
    applyT(pane);
  }

  function applyT(pane) {
    if (!pane.live || !pane.t) return;
    pane.live.surface.style.transform = transformCss(pane.t);
    const level = typeof pane.live.vp.querySelector === 'function'
      ? pane.live.vp.querySelector('.board-zoom-level') : null;
    if (level) level.textContent = `${Math.round(pane.t.scale * 100)}%`;
  }

  function setT(pane, t) {
    const view = currentView(pane);
    if (!view || !pane.live) return;
    if (clip === 'hard') t = applyHardClip(pane, t);
    pane.t = t;
    // Remember the view's zoom (the multiplier over its home fit) —
    // only when it actually changed, so a pan never churns storage.
    const base = fitRectTransform(pane.live.vp.clientWidth, pane.live.vp.clientHeight, rectPxOf(view));
    if (base.scale > 0) {
      const mult = Math.round((t.scale / base.scale) * 1000) / 1000;
      if (Math.abs(mult - zoomOf(view.id)) > 0.001) {
        storageSet(storage, zoomKey(view.id), String(mult));
      }
    }
    applyT(pane);
  }

  function zoomButton(pane, factor) {
    if (!pane.live || !pane.t) return;
    setT(pane, zoomAt(pane.t, factor, pane.live.vp.clientWidth / 2, pane.live.vp.clientHeight / 2));
  }

  // The Fit button: back to the view's home framing (zoom 1, centred).
  function refit(pane) {
    const view = currentView(pane);
    if (!view) return;
    storageSet(storage, zoomKey(view.id), '1');
    pane.tByView.delete(view.id);
    pane.t = pane.live ? composeT(pane) : null;
    applyT(pane);
  }

  function goView(pane, viewId) {
    if (pane.viewId && pane.t) pane.tByView.set(pane.viewId, pane.t);
    pane.viewId = viewId;
    pane.t = pane.tByView.get(viewId) || null;
    if (pane.live) {
      if (!pane.t) pane.t = composeT(pane);
      else if (clip === 'hard') pane.t = applyHardClip(pane, pane.t);
      applyT(pane);
    }
    refreshHeader(pane);
    // The new view's aspect may differ from the old one's: the pane
    // re-shapes to it, and the camera re-fits the new box (the
    // mount's resize path preserves the zoom multiplier).
    relayout();
    if (pane.live) mountPane(pane);
  }

  function cycle(pane, dir) {
    const avail = availableNow(pane);
    if (avail.length < 2) return;
    const view = currentView(pane);
    const i = avail.findIndex((v) => v.id === (view && view.id));
    const next = avail[(i + dir + avail.length) % avail.length];
    if (next) goView(pane, next.id);
  }

  function ownView(pane) {
    if (!username) return null;
    return availableNow(pane).find(
      (v) => v.seat && (getSeats ? getSeats() : [])
        .some((s) => s && s.id === v.seat && s.username === username)
    ) || null;
  }

  function refreshHeader(pane) {
    if (pane.nameEl) {
      pane.nameEl.textContent = viewDisplayName(currentView(pane), getSeats ? getSeats() : [], username);
    }
    if (pane.mineEl) {
      const own = ownView(pane);
      pane.mineEl.hidden = !own;
      pane.mineEl.classList.toggle('active', !!own && pane.viewId === own.id);
    }
  }

  function buildHeader(pane) {
    const head = document.createElement('div');
    head.className = 'split-pane-head';
    pane.headEl = head;
    const avail = availableNow(pane);
    if (avail.length > 1) {
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'split-switch split-switch-prev';
      prev.textContent = '‹';
      prev.title = 'Previous view';
      prev.setAttribute('aria-label', 'Previous view');
      prev.addEventListener('click', () => cycle(pane, -1));
      head.appendChild(prev);
    }
    const name = document.createElement('span');
    name.className = 'split-pane-name';
    pane.nameEl = name;
    head.appendChild(name);
    if (avail.length > 1) {
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'split-switch split-switch-next';
      next.textContent = '›';
      next.title = 'Next view';
      next.setAttribute('aria-label', 'Next view');
      next.addEventListener('click', () => cycle(pane, 1));
      head.appendChild(next);
    }
    const own = ownView(pane);
    if (own) {
      const mine = document.createElement('button');
      mine.type = 'button';
      mine.className = 'split-mine';
      mine.textContent = '⌂ Mine';
      mine.title = 'Go to my area';
      mine.addEventListener('click', () => {
        const o = ownView(pane);
        if (o) goView(pane, o.id);
      });
      pane.mineEl = mine;
      head.appendChild(mine);
    }
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'split-controls-toggle' + (controlsHidden ? ' off' : '');
    toggle.textContent = '🔍';
    toggle.title = controlsHidden ? 'Show zoom controls' : 'Hide zoom controls';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.addEventListener('click', () => {
      controlsHidden = !controlsHidden;
      storageSet(storage, controlsKey, controlsHidden ? 'hidden' : 'shown');
      const el = panesEl();
      if (el) el.classList.toggle('controls-hidden', controlsHidden);
      for (const p of state.panes) {
        if (p.toggleEl) {
          p.toggleEl.classList.toggle('off', controlsHidden);
          p.toggleEl.title = controlsHidden ? 'Show zoom controls' : 'Hide zoom controls';
        }
      }
    });
    pane.toggleEl = toggle;
    head.appendChild(toggle);
    refreshHeader(pane);
    return head;
  }

  // Wire one pane viewport's gestures (once per element): wheel zoom
  // around the cursor, drag-the-background pan, two-finger pinch —
  // the board environment's gestures, through the pane camera.
  function wirePane(pane, vp) {
    if (pane.wired.has(vp) || typeof vp.addEventListener !== 'function') return;
    pane.wired.add(vp);
    vp.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      if (!pane.t) return;
      const rect = vp.getBoundingClientRect();
      setT(pane, zoomAt(pane.t, ev.deltaY < 0 ? WHEEL_ZOOM_STEP : 1 / WHEEL_ZOOM_STEP,
        ev.clientX - rect.left, ev.clientY - rect.top));
    }, { passive: false });

    const pointers = new Map();
    let pan = null;
    let pinch = null;
    let suppressClickUntil = 0;

    vp.addEventListener('click', (ev) => {
      if (Date.now() < suppressClickUntil) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);

    vp.addEventListener('pointerdown', (ev) => {
      if (closestOf(ev.target, '.board-controls')) return;
      if (closestOf(ev.target, '.board-actions')) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          dist: Math.hypot(a.x - b.x, a.y - b.y),
          midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2,
          t: pane.t ? { ...pane.t } : null,
        };
        pan = null;
        if (typeof vp.setPointerCapture === 'function') vp.setPointerCapture(ev.pointerId);
      } else if (pointers.size === 1) {
        if (closestOf(ev.target, '.piece')) return;
        pan = {
          id: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
          tx: pane.t ? pane.t.tx : 0, ty: pane.t ? pane.t.ty : 0, active: false,
        };
      }
    });

    vp.addEventListener('pointermove', (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinch && pointers.size === 2 && pinch.t) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        if (pinch.dist > 0) {
          const rect = vp.getBoundingClientRect();
          const zoomed = zoomAt(
            pinch.t, Math.pow(dist / pinch.dist, PINCH_ZOOM_EXPONENT),
            pinch.midX - rect.left, pinch.midY - rect.top
          );
          setT(pane, panBy(zoomed, midX - pinch.midX, midY - pinch.midY));
        }
      } else if (pan && ev.pointerId === pan.id && pane.t) {
        const dx = ev.clientX - pan.startX;
        const dy = ev.clientY - pan.startY;
        if (!pan.active && Math.hypot(dx, dy) > 5) {
          pan.active = true;
          if (typeof vp.setPointerCapture === 'function') vp.setPointerCapture(ev.pointerId);
        }
        if (pan.active) {
          setT(pane, { tx: pan.tx + dx, ty: pan.ty + dy, scale: pane.t.scale });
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

  function mountPane(pane) {
    const vp = pane.vpEl;
    if (!vp) return;
    const surface = typeof vp.querySelector === 'function' ? vp.querySelector('.board-surface') : null;
    if (!surface) return;
    pane.live = { vp, surface };
    const measurable = vp.clientWidth > 0 && vp.clientHeight > 0;
    if (!pane.t && measurable) pane.t = composeT(pane);
    if (pane.t) {
      const resized = measurable && pane.vpSize &&
        (pane.vpSize.w !== vp.clientWidth || pane.vpSize.h !== vp.clientHeight);
      if (resized) refitOnResize(pane);
      else {
        if (measurable && clip === 'hard') pane.t = applyHardClip(pane, pane.t);
        applyT(pane);
      }
    }
    wirePane(pane, vp);
  }

  // The aspect a pane's box takes: its current view's rect. Before
  // seats resolve (a player pane with nobody home yet) the pane's
  // first declared view stands in; a pane with no view at all is
  // square until it has one.
  function aspectOf(pane) {
    const view = currentView(pane)
      || (views || []).find((v) => v && v.id === ((pane.def && pane.def.views) || [])[0])
      || null;
    if (!view || !(view.rect.w > 0) || !(view.rect.h > 0)) return 1;
    return view.rect.w / view.rect.h;
  }

  // The shares the layout divides by. Once ANY pane declares one,
  // shares rule and an undeclared pane counts as 1 (the editor
  // chunk's rule). With none declared anywhere, the historical
  // defaults weight the first pane over the rest — 55:45 stacked,
  // 3:2 side by side.
  function effectiveShares(sideBySide) {
    const anyDeclared = state.panes.some((p) => p.share != null);
    return state.panes.map((pane, i) => {
      if (pane.share != null) return pane.share;
      if (anyDeclared) return 1;
      if (i > 0) return sideBySide ? 2 : 45;
      return sideBySide ? 3 : 55;
    });
  }

  // The pane headers' pixel height, measured off the live DOM when
  // it can be (a detached or unlaid-out header reports nothing; the
  // last measured value then stands, and hosts re-run relayout via
  // mountAll once the panes are in the document and measurable).
  function measureHeaderH() {
    let h = 0;
    for (const pane of state.panes) {
      const v = pane.headEl && typeof pane.headEl.offsetHeight === 'number'
        ? pane.headEl.offsetHeight : 0;
      if (v > h) h = v;
    }
    if (h > 0) state.headerH = h;
    return state.headerH;
  }

  // Which way the panes divide. The player's override wins when
  // one is in force; otherwise the container's SHAPE decides —
  // taller than wide stacks, wider than tall sits side by side,
  // and a square (or still-unmeasurable) container takes the
  // side-by-side default. The shape is the panes element's own —
  // the area the panes must fill — with the window's dimensions
  // standing in for whichever of them can't be measured yet.
  function resolveSideBySide(W, H) {
    if (arrangement === 'side') return true;
    if (arrangement === 'stacked') return false;
    if (W > 0 && H > 0) return H <= W;
    return true;
  }

  function setArrangement(value) {
    arrangement = value === 'stacked' || value === 'side' ? value : 'auto';
    if (arrangementControl) storageSet(storage, arrangementKey, arrangement);
    refreshArrangementBar();
    relayout();
  }

  function refreshArrangementBar() {
    for (const b of state.arrangeBtns || []) {
      const on = !!(b.dataset && b.dataset.arrangement === arrangement);
      b.classList.toggle('on', on);
      if (typeof b.setAttribute === 'function') {
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
  }

  // The arrangement control (live table only): a slim bar over
  // the panes — Layout: [Auto] [Stacked] [Side by side] — the
  // player's own call about how the panes divide their screen,
  // one tap away on the table itself. Auto is the shape rule.
  function buildArrangementBar() {
    const bar = document.createElement('div');
    bar.className = 'split-arrange';
    const label = document.createElement('span');
    label.className = 'split-arrange-label';
    label.textContent = 'Layout';
    bar.appendChild(label);
    state.arrangeBtns = [];
    const options = [
      ['auto', 'Auto', "Arrange by the screen's shape"],
      ['stacked', 'Stacked', 'Always stack the panes'],
      ['side', 'Side by side', 'Always side by side'],
    ];
    for (const [value, text, title] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'split-arrange-btn';
      b.dataset.arrangement = value;
      b.textContent = text;
      b.title = title;
      b.addEventListener('click', () => setArrangement(value));
      state.arrangeBtns.push(b);
      bar.appendChild(b);
    }
    refreshArrangementBar();
    return bar;
  }

  // Lay the panes out in their container: pick the stacking
  // direction from the player's override or the container's
  // shape, then size every pane's box to its current view's
  // aspect at the largest scale the aspects and shares allow
  // (splitPaneLayout). The sizes land as inline styles on the
  // pane wraps — the viewport inside fills what the header
  // leaves — and the cameras pick the new boxes up through
  // mountPane's resize path. When the container cannot be
  // measured yet, only the direction class is set and the
  // stylesheet's proportions carry the first paint.
  function relayout() {
    const el = state.el;
    if (!el) return;
    const W = typeof el.clientWidth === 'number' ? el.clientWidth : 0;
    const H = typeof el.clientHeight === 'number' ? el.clientHeight : 0;
    let oW = W;
    let oH = H;
    if (!(oW > 0) || !(oH > 0)) {
      if (typeof window !== 'undefined') {
        if (!(oW > 0) && typeof window.innerWidth === 'number') oW = window.innerWidth;
        if (!(oH > 0) && typeof window.innerHeight === 'number') oH = window.innerHeight;
      }
    }
    const sideBySide = resolveSideBySide(oW, oH);
    el.classList.toggle('split-side', sideBySide);
    if (!(W > 0) || !(H > 0) || state.panes.length === 0) return;
    const header = measureHeaderH();
    const shares = effectiveShares(sideBySide);
    const sizes = splitPaneLayout({
      width: W, height: H, header,
      orientation: sideBySide ? 'row' : 'column',
      panes: state.panes.map((pane, i) => ({ aspect: aspectOf(pane), share: shares[i] })),
    });
    if (!sizes) return;
    state.panes.forEach((pane, i) => {
      const wrap = pane.wrapEl;
      if (!wrap) return;
      wrap.style.flex = '0 0 auto';
      wrap.style.width = `${sizes[i].w}px`;
      wrap.style.height = `${sizes[i].h + header}px`;
    });
  }

  state.panes = (split.panes || []).map((def) => makePane(def));

  return {
    panes: state.panes,
    // Stamp fresh pane DOM from the pane states. makeViewport is the
    // host's board builder, called once per pane with the pane's
    // camera env; it returns the pane's .board-viewport element.
    build(makeViewport) {
      const el = document.createElement('div');
      el.className = 'split-panes' + (controlsHidden ? ' controls-hidden' : '');
      // The container's background is the canvas colour (the host
      // resolves it from its board — render.js's boardColorOf): the
      // leftover around the panes then reads as more table, not as
      // page showing through.
      if (typeof surfaceColor === 'string' && surfaceColor) {
        el.style.backgroundColor = surfaceColor;
      }
      state.el = el;
      // The panes' sizes are relayout()'s business (aspect-true
      // boxes, shares weighting the stacking axis) — build only
      // stamps the DOM; relayout runs below and again on mountAll.
      for (const pane of state.panes) {
        const wrap = document.createElement('div');
        wrap.className = 'split-pane';
        pane.wrapEl = wrap;
        wrap.appendChild(buildHeader(pane));
        const vp = makeViewport(pane.env, pane);
        pane.vpEl = vp;
        if (vp) wrap.appendChild(vp);
        el.appendChild(wrap);
      }
      relayout();
      if (!arrangementControl) return el;
      // The live table's pane set carries its Layout control in a
      // slim bar over the panes; the wrap keeps the panes element
      // itself (and everything that measures it) exactly as the
      // control-less hosts render it.
      const wrapEl = document.createElement('div');
      wrapEl.className = 'split-wrap';
      wrapEl.appendChild(buildArrangementBar());
      wrapEl.appendChild(el);
      return wrapEl;
    },
    // The arrangement in force ('auto' | 'stacked' | 'side') and
    // its setter — the control's own clicks run the setter; hosts
    // and tests may read the getter.
    arrangement: () => arrangement,
    setArrangement,
    // Mount the latest build's viewports: fit each camera on first
    // sight, re-apply its transform, wire its gestures. Idempotent —
    // call it whenever the panes may have become measurable (a tab
    // switch in the gallery, a resize on the table page).
    mountAll() {
      relayout();
      for (const pane of state.panes) mountPane(pane);
    },
    relayout,
  };
}
