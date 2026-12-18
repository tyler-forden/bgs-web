// Board Game Sandbox — the Setup editor page (/editor.html).
//
// Future-features item 3c, chunk 1: the editor shell, the safe draft
// model, and component PRESENTATION editing. Tyler's hard limit: the
// editor is presentation-only — it edits component geometry (at.x/y/
// w/h, the board's width/height), display names, declared colours and
// a zone's internal padding (`pad`), border placement (`border`),
// rendering mode (`contains`) and chrome (`bare`), and nothing else.
// IDs, types, counts and every gameplay property
// render READ-ONLY here, and the save endpoint enforces the same
// allowlist server-side (shared/setup-diff.js — this page imports the
// very module the servers enforce, copied into web/ by the asset
// build), so the lock does not depend on this UI behaving.
// Round 2 (18 Dec 2026) adds four things inside the same limit: a
// zone's title placement/text (`title` — the field the renderer
// paints on the zone itself), guarded DELETION of the purely visual
// kinds (frames and readouts only; the diff guard refuses any other
// removal by name), rectangle multi-select (Shift+drag draws a
// marquee; intersected components join the selection), and nudge
// buttons (the arrow cluster moves the selection 0.05 board units
// per click). Later the same day Tyler extended the deletable set
// to the board as well ("I don't think its functional" — it isn't:
// no movement targets it and setups run without one), so the set
// is frames, readouts and boards. A FRAME's background art (the
// `background` image + frame-relative rect the engine has always
// validated and the renderer always painted — Railroad Ink's
// boards) is editable here too, opened after chunk 1 locked it:
// upload/replace/remove the image and edit the rect numbers, for
// dressing a frame as a special player board. That deletion is also why the
// canvas colour moved OFF the board the same day: the surface
// declaration — Tyler's "mat": a colour and/or an image — now
// lives at the setup level (canvasColor / canvasImage) and is
// edited in the header's surface control, so it survives the
// board's deletion; a board's own `color` is legacy, read as a
// fallback, never written here.
//
// A draft is a working copy of the setup's BASE — the published
// override when one exists, else the bundled setup — saved per
// player name (localStorage 'bgs-username', the push-subscription
// pattern) through /api/setup-drafts/:id. Ordinary table creation
// never reads a draft, so a saved draft changes no game by itself.
// Chunk 2 adds views/panes editing (below): canvas views created,
// renamed, seat-bound and drawn on the board preview, panes grouping
// them with clip + shares, and a split preview through the real
// split-view renderer. Chunk 3 adds PLAY MODE (a disposable preview
// table created from the saved draft, titled "Preview — …" and
// auto-seating the editor) and PUBLISH (the saved draft becomes the
// live setup for new tables, until unpublish restores the bundled
// setup; existing tables never change either way).
//
// The preview is the REAL board renderer (web/render.js) over the
// draft folded by the real engine (web/engine.js createRuntime) —
// what you see is the setup's initial position exactly as a table
// would render it, never a mock renderer.

import { api } from './api.js';
import { wireMenu } from './menu.js';
import { createRuntime, summarize, validateSetup } from './engine.js';
import {
  boardComponentEl, componentEl, componentDisplayLabel, placedOnBoard, BOARD_UNIT, CARD_PAD,
  canvasColorOf, CANVAS_DEFAULT,
} from './render.js';
import { createBoardEnv } from './boardenv.js';
import { checkDraftDiff, validateViewsSplit, DELETABLE_COMPONENT_KINDS } from './setup-diff.js';
import { splitDeclarationOf, createSplitPanes } from './splitview.js';

wireMenu();

const $ = (sel) => document.querySelector(sel);

const username = (() => {
  try {
    return (localStorage.getItem('bgs-username') || '').trim() || null;
  } catch {
    return null;
  }
})();

const boardEnv = createBoardEnv();
const boardEnvFields = {
  boardTransform: boardEnv.boardTransform,
  zoomIn: boardEnv.zoomIn,
  zoomOut: boardEnv.zoomOut,
  zoomFit: boardEnv.zoomFit,
  wireViewport: () => {}, // wired by mountAll after each render, once measurable
};

let setupId = null;
let base = null; // the resolved base setup, untouched (published override or bundled)
let draft = null; // the working copy (a deep clone of base or of the saved draft)
// The component selection: a SET of component ids (multi-select,
// 18 Dec 2026). A plain click selects just the one item; Cmd+click
// (macOS) / Ctrl+click (Windows) toggles an item in or out — on the
// board preview and in the Components list alike. One item selected
// shows its own fields panel; more than one shows the bulk panel
// (renderBulkFields), whose edits land on every selected item that
// supports the field. The selection survives field edits — only a
// plain click (or opening another setup) replaces it.
let selection = new Set();
let hasSavedDraft = false;
let publishedMeta = null; // { byUser, updatedAt } when the base is a published override
let publishArmed = false; // publish is a deliberate two-click action
let deleteArmKey = null; // the selection a Delete click has armed ('single:<id>' or 'bulk'), or null — deletion is two-click too
// Chunk 2: views/panes editing state.
let selectedViewId = null;
let previewMode = 'board'; // 'board' | 'split'
let splitFrameSize = { width: '', height: '' }; // split preview frame shape: both '' = full (landscape); phone = a portrait box, so the shape rule stacks the panes
let splitPanesUi = null; // the live createSplitPanes instance, in split preview
let drawState = null; // { viewId } while a view rect is being drawn on the board
let currentBoardDims = null; // { width, height } in board units, from the last fold

const clone = (v) => JSON.parse(JSON.stringify(v));

// The components a draft declares, in declaration order:
// [{ eventIndex, comp }] over the setup's component_added events.
// Everything the editor edits lives in one of these objects; the
// piece_spawned events and every other part of the setup are locked.
function componentEntries(setup) {
  const out = [];
  (setup.events || []).forEach((ev, i) => {
    if (ev && ev.type === 'component_added' && ev.payload && ev.payload.component) {
      out.push({ eventIndex: i, comp: ev.payload.component });
    }
  });
  return out;
}

function setStatus(text) {
  $('#editor-status').textContent = text || '';
}

// --- Live draft health -------------------------------------------------------
// The same two gates the save endpoint applies, run locally so the
// editor says what the server will say before you press Save.
function draftProblems() {
  if (!draft || !base) return [];
  const problems = validateSetup(draft).map((e) => `invalid setup: ${e}`);
  for (const p of validateViewsSplit(draft)) problems.push(`views/panes: ${p}`);
  const check = checkDraftDiff(base, draft);
  for (const v of check.violations) problems.push(`locked field: ${v.path} (${v.reason})`);
  return problems;
}

function refreshStatus(prefix) {
  const problems = draftProblems();
  const bits = [];
  if (prefix) bits.push(prefix);
  if (!username) bits.push('No player name set on this device — set one (menu → Change name) to save drafts.');
  bits.push(
    problems.length === 0
      ? 'Draft is valid: presentation changes only.'
      : `Draft will not save — ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`
  );
  setStatus(bits.join(' '));
}

// --- Preview -----------------------------------------------------------------
let renderTimer = null;
function schedulePreview() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPreview, 200);
}

function renderPreview() {
  const host = $('#editor-preview');
  host.innerHTML = '';
  if (!draft) return;
  let summary;
  try {
    summary = summarize(createRuntime(clone(draft), 'editor-preview', null));
  } catch (err) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = `The draft does not fold into a table: ${err.message}`;
    host.appendChild(p);
    return;
  }
  const view = {
    piecesAt: (componentId, cell) =>
      Object.values(summary.pieces).filter(
        (p) => p.location && p.location.component === componentId &&
          (cell == null || p.location.cell === cell)
      ),
    ghostsAt: () => [],
    removedAt: () => [],
    seats: summary.seats,
    markers: summary.markers,
    arrivalRank: () => undefined,
  };
  const components = summary.components;
  const boards = components.filter((c) => c.kind === 'board');
  if (boards[0]) currentBoardDims = { width: boards[0].width, height: boards[0].height };
  // The draft's surface declaration rides the preview env: the
  // board builder resolves the setup's colour/image ahead of any
  // legacy board colour (render.js's canvasColorOf/canvasImageOf).
  boardEnvFields.canvasColor = draft.canvasColor;
  boardEnvFields.canvasImage = draft.canvasImage;
  splitPanesUi = null;
  if (previewMode === 'split') {
    renderSplitPreview(host, summary, view, components, boards);
    return;
  }
  const boardById = new Map();
  for (const b of boards) {
    boardById.set(b.id, b);
    host.appendChild(boardComponentEl(b, components, view, boardEnvFields));
  }
  // Components no board places (scorecards, grids, unplaced counters
  // and readouts) render in a stack under the board, as a table's side
  // panel would show them — still the real builders.
  for (const comp of components) {
    if (comp.kind === 'board') continue;
    if (boards.some((b) => placedOnBoard(comp, b))) continue;
    const el = componentEl(comp, view, boardEnvFields);
    if (!el) continue;
    const wrap = document.createElement('div');
    wrap.className = 'editor-unplaced';
    wrap.dataset.componentId = comp.id;
    wrap.appendChild(el);
    host.appendChild(wrap);
  }
  boardEnv.mountAll(host, boardById);
  markSelected();
  renderViewOutlines();
  if (drawState) attachDrawOverlay();
}

// The split preview: the draft's initial position rendered through
// its own draft views/split declaration by the REAL split-view module
// (web/splitview.js) — the same rendering a table uses, in a frame
// whose width switches between phone and desktop like the gallery
// story. Rendering only: no moves are made here (play mode is a
// later chunk). The preview's seats are shown claimed under their
// labels so player views appear — on a table they filter to seated
// players, and an editor needs to see every view the draft declares.
function renderSplitPreview(host, summary, view, components, boards) {
  const decl = splitDeclarationOf(summary);
  if (!decl || boards.length === 0) {
    const p = document.createElement('p');
    p.className = 'hint';
    const problems = validateViewsSplit(draft);
    p.textContent = problems.length
      ? `The draft's split can't render yet: ${problems.join('; ')}`
      : 'This draft declares no split layout yet — create views and panes in the Views and Panes panels, then preview them here.';
    host.appendChild(p);
    return;
  }
  const seats = (summary.seats || []).map((s) => ({ ...s, username: s.username || s.label }));
  splitPanesUi = createSplitPanes({
    views: decl.views,
    split: decl.split,
    getSeats: () => seats,
    username,
    storage: typeof localStorage !== 'undefined' ? localStorage : null,
    setupId,
    surfaceColor: canvasColorOf(draft.canvasColor, boards[0]),
  });
  const frame = document.createElement('div');
  frame.className = 'editor-split-frame';
  if (splitFrameSize.width) frame.style.width = splitFrameSize.width;
  if (splitFrameSize.height) frame.style.height = splitFrameSize.height;
  frame.appendChild(splitPanesUi.build((cameraEnv) =>
    boardComponentEl(boards[0], components, view, { ...boardEnvFields, ...cameraEnv })));
  host.appendChild(frame);
  splitPanesUi.mountAll();
}

function markSelected() {
  for (const el of $('#editor-preview').querySelectorAll('[data-component-id]')) {
    el.classList.toggle('editor-selected', selection.has(el.dataset.componentId));
  }
  for (const el of $('#editor-components').querySelectorAll('[data-component-id]')) {
    el.classList.toggle('editor-selected', selection.has(el.dataset.componentId));
  }
}

// --- Component list ------------------------------------------------------------
function renderComponentList() {
  const host = $('#editor-components');
  host.innerHTML = '';
  if (!draft) return;
  const seats = (draft.seats || []).map((s) => ({ ...s, username: null }));
  for (const { comp } of componentEntries(draft)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'editor-comp';
    btn.dataset.componentId = comp.id;
    const name = document.createElement('span');
    name.textContent = componentDisplayLabel(comp, seats) || comp.id;
    const kind = document.createElement('span');
    kind.className = 'editor-comp-kind';
    kind.textContent = comp.kind;
    btn.append(name, kind);
    btn.addEventListener('click', (ev) => selectComponent(comp.id, ev));
    host.appendChild(btn);
  }
  markSelected();
}

// --- Fields panel ---------------------------------------------------------------
const EDITABLE_KEYS = new Set(['at', 'width', 'height', 'displayName', 'color', 'pad', 'border', 'contains', 'bare', 'title', 'background']);

function fieldRow(labelText) {
  const row = document.createElement('label');
  row.className = 'editor-field';
  const span = document.createElement('span');
  span.textContent = labelText;
  row.appendChild(span);
  return { row, span };
}

function numberField(labelText, get, set) {
  const { row } = fieldRow(labelText);
  const input = document.createElement('input');
  input.type = 'number';
  input.step = 'any';
  input.value = get();
  input.addEventListener('input', () => {
    const n = parseFloat(input.value);
    if (Number.isFinite(n)) {
      set(n);
      refreshStatus();
      schedulePreview();
    }
  });
  row.appendChild(input);
  return row;
}

function lockedRow(key, value) {
  const row = document.createElement('div');
  row.className = 'editor-field editor-locked';
  const span = document.createElement('span');
  span.textContent = key;
  const val = document.createElement('span');
  val.className = 'editor-locked-value';
  const text = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
  val.textContent = text.length > 140 ? `${text.slice(0, 140)}…` : text;
  val.title = text;
  row.append(span, val);
  return row;
}

// --- Nudge (round 2) --------------------------------------------------------------
// The arrow cluster in the Selected panel (single and bulk alike):
// each click moves every selected component that carries an `at`
// position by NUDGE_STEP board units on that axis; components
// without an `at` (a board carries width/height instead) are skipped
// silently. 0.05 matches the setups' own coordinate granularity —
// positions are written to two decimals (Splendor's slots sit at
// 2.15, 12.1, 2.25…) — so a click is a nudge, not a jump, and round2
// keeps repeated clicks on exact two-decimal values. The move is an
// ordinary draft edit: the at.* fields re-render with the new
// values, the preview re-renders, the save flow is unchanged (the
// diff guard already allows geometry).
const NUDGE_STEP = 0.05;

function nudgeRow(comps) {
  const targets = comps.filter((c) => c.at && typeof c.at === 'object');
  if (!targets.length) return null;
  const { row } = fieldRow('nudge');
  const cluster = document.createElement('span');
  cluster.className = 'editor-nudge';
  const mk = (glyph, axis, dir) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'editor-mini-btn';
    b.dataset.nudge = `${axis}${dir > 0 ? '+' : '-'}`;
    b.textContent = glyph;
    b.title = `${axis === 'x' ? 'X' : 'Y'} ${dir > 0 ? '+' : '−'}${NUDGE_STEP} — move the selection`;
    b.addEventListener('click', () => {
      for (const c of targets) {
        if (typeof c.at[axis] === 'number') c.at[axis] = round2(c.at[axis] + NUDGE_STEP * dir);
      }
      refreshStatus();
      renderFields(); // the at.* inputs show the new positions
      schedulePreview();
    });
    cluster.appendChild(b);
  };
  mk('←', 'x', -1);
  mk('→', 'x', 1);
  mk('↑', 'y', -1);
  mk('↓', 'y', 1);
  row.appendChild(cluster);
  return row;
}

// Delete components from the WORKING COPY (round 2): their events
// leave the draft, their ids leave the selection, and the panels and
// preview re-render. Only frames, readouts and boards can reach
// here — the panels offer the action only for the deletable kinds,
// and the diff guard refuses any other removal at save. Pieces are
// never touched: a frame's contents are independent of it
// (containment is spatial only), so deleting a frame leaves
// everything inside its rectangle exactly where it was; deleting a
// board likewise deletes nothing it placed — those components
// become unplaced and render in the stacked list.
function deleteComponents(ids) {
  const gone = new Set(ids);
  draft.events = draft.events.filter((ev) =>
    !(ev && ev.type === 'component_added' && ev.payload && ev.payload.component && gone.has(ev.payload.component.id)));
  for (const id of ids) selection.delete(id);
  deleteArmKey = null;
  renderComponentList();
  renderFields();
  renderPreview();
  refreshStatus(`Deleted ${ids.join(', ')} from the working copy.`);
}

function renderFields() {
  const host = $('#editor-fields');
  host.innerHTML = '';
  const entries = draft
    ? componentEntries(draft).filter((e) => selection.has(e.comp.id))
    : [];
  if (!entries.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Tap a component on the board, or pick one from the list, to edit its presentation. Cmd+click (Ctrl+click on Windows) adds items to the selection to edit several at once; Shift+drag on the board draws a rectangle that adds everything it touches.';
    host.appendChild(p);
    return;
  }
  if (entries.length > 1) {
    renderBulkFields(host, entries);
    return;
  }
  const comp = entries[0].comp;

  const head = document.createElement('p');
  head.className = 'editor-fields-head';
  head.textContent = `${comp.id} · ${comp.kind}`;
  host.appendChild(head);

  // Editable: geometry. A board carries its size as width/height;
  // every placed component carries it as `at`.
  if (comp.at && typeof comp.at === 'object') {
    for (const axis of ['x', 'y', 'w', 'h']) {
      if (typeof comp.at[axis] !== 'number') continue;
      host.appendChild(numberField(`at.${axis}`, () => comp.at[axis], (n) => { comp.at[axis] = n; }));
    }
  }
  for (const key of ['width', 'height']) {
    if (typeof comp[key] !== 'number') continue;
    host.appendChild(numberField(key, () => comp[key], (n) => { comp[key] = n; }));
  }
  const nudge = nudgeRow([comp]);
  if (nudge) host.appendChild(nudge);

  // Editable: friendly text (displayName) — set, change or clear.
  {
    const { row } = fieldRow('displayName');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = comp.displayName || '';
    input.placeholder = comp.label || comp.id;
    input.addEventListener('input', () => {
      const v = input.value;
      if (v.trim() === '') delete comp.displayName;
      else comp.displayName = v;
      refreshStatus();
      schedulePreview();
      renderComponentList();
    });
    row.appendChild(input);
    host.appendChild(row);
  }

  // Editable: display colour, only where the component declares
  // one — and never on a board: a board's `color` is the legacy
  // canvas colour, read by the renderer as a fallback but no longer
  // written here (the canvas colour lives in the setup header's
  // surface control now). It shows in the locked list below.
  if (typeof comp.color === 'string' && comp.kind !== 'board') {
    const { row } = fieldRow('color');
    const text = document.createElement('input');
    text.type = 'text';
    text.value = comp.color;
    const swatch = document.createElement('input');
    swatch.type = 'color';
    swatch.value = /^#[0-9a-fA-F]{6}$/.test(comp.color) ? comp.color : '#000000';
    const apply = (v) => {
      comp.color = v;
      text.value = v;
      if (/^#[0-9a-fA-F]{6}$/.test(v)) swatch.value = v;
      refreshStatus();
      schedulePreview();
    };
    text.addEventListener('input', () => apply(text.value));
    swatch.addEventListener('input', () => apply(swatch.value));
    row.append(text, swatch);
    host.appendChild(row);
  }

  // Editable (frames only): BACKGROUND ART — the printed board
  // image and the rect it covers, in board units relative to the
  // frame (`background: { image, x, y, w, h }` — Railroad Ink's
  // boards declare it; Tyler's use: a frame per player area dressed
  // as a special player board). Locked in chunk 1 and opened now
  // (18 Dec 2026). The upload rides the surface image's mechanism —
  // a data URI stored in the draft, capped at the same 384 KiB —
  // and adding art to a frame that has none defaults the rect to
  // the frame's own `at` rect (the art fills the frame) until the
  // numbers below say otherwise. validateSetup judges the fit (the
  // rect must stay inside the frame) and the save gate's allowlist
  // covers the whole field, frames only.
  if (comp.kind === 'frame') {
    const bg = comp.background && typeof comp.background === 'object' ? comp.background : null;
    {
      const { row } = fieldRow('background');
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/*';
      file.dataset.field = 'background-image';
      file.title = bg
        ? 'Replace the background image'
        : 'Add a background image — it fills the frame until the rect below says otherwise';
      file.addEventListener('change', () => {
        const picked = file.files && file.files[0];
        file.value = ''; // the same file can be picked again after a removal
        if (!picked) return;
        if (picked.size > CANVAS_IMAGE_MAX_BYTES) {
          setStatus(`Background image refused: ${(picked.size / 1024).toFixed(0)} KiB is over the 384 KiB upload limit.`);
          return;
        }
        const reader = new FileReader();
        reader.addEventListener('load', () => {
          if (typeof reader.result !== 'string') return;
          if (comp.background && typeof comp.background === 'object') {
            comp.background.image = reader.result;
          } else {
            const at = comp.at && typeof comp.at === 'object' ? comp.at : {};
            comp.background = {
              image: reader.result,
              x: 0, y: 0,
              w: typeof at.w === 'number' ? at.w : 1,
              h: typeof at.h === 'number' ? at.h : 1,
            };
          }
          refreshStatus();
          renderFields();
          schedulePreview();
        });
        reader.addEventListener('error', () => setStatus('The background image could not be read.'));
        reader.readAsDataURL(picked);
      });
      row.appendChild(file);
      if (bg) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.dataset.action = 'background-remove';
        remove.textContent = 'Remove image';
        remove.title = 'Remove the background art (image and rect) from this frame';
        remove.addEventListener('click', () => {
          delete comp.background;
          refreshStatus();
          renderFields();
          schedulePreview();
        });
        row.appendChild(remove);
      }
      host.appendChild(row);
    }
    if (bg) {
      for (const axis of ['x', 'y', 'w', 'h']) {
        const { row } = fieldRow(`background.${axis}`);
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.dataset.field = `background-${axis}`;
        input.value = typeof bg[axis] === 'number' ? String(bg[axis]) : '';
        input.title = 'The art rect, in board units relative to the frame — it must stay inside the frame';
        input.addEventListener('input', () => {
          const n = parseFloat(input.value);
          if (!Number.isFinite(n)) return;
          bg[axis] = n;
          refreshStatus();
          schedulePreview();
        });
        row.appendChild(input);
        host.appendChild(row);
      }
    }
  }

  // Editable (zones only): internal padding, border placement, the
  // rendering mode and the chrome — the zone declarations the
  // renderer alone reads. Any may be set, changed or cleared (most
  // zones declare none of them; the inputs show empty/unticked for
  // undeclared, with the built-in default as the hint).
  if (comp.kind === 'zone') {
    {
      const { row } = fieldRow('pad');
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.min = '0';
      input.dataset.field = 'pad';
      input.value = typeof comp.pad === 'number' ? String(comp.pad) : '';
      input.placeholder = `default ${CARD_PAD / BOARD_UNIT} — board units inside the zone`;
      input.title = 'Internal padding, in board units: the inset between the zone\'s edge and the items laid out inside it';
      input.addEventListener('input', () => {
        const v = input.value.trim();
        if (v === '') delete comp.pad;
        else {
          const n = parseFloat(v);
          if (!Number.isFinite(n) || n < 0) return;
          comp.pad = n;
        }
        refreshStatus();
        schedulePreview();
      });
      row.appendChild(input);
      host.appendChild(row);
    }
    {
      const { row } = fieldRow('border');
      const select = document.createElement('select');
      select.dataset.field = 'border';
      select.title = 'Where the zone\'s border draws: over its contents, or under them (the default)';
      for (const [value, label] of [
        ['', 'default (behind)'],
        ['front', 'front — over the contents'],
        ['behind', 'behind — under the contents'],
      ]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        select.appendChild(opt);
      }
      select.value = typeof comp.border === 'string' ? comp.border : '';
      select.addEventListener('change', () => {
        if (select.value === '') delete comp.border;
        else comp.border = select.value;
        refreshStatus();
        schedulePreview();
      });
      row.appendChild(select);
      host.appendChild(row);
    }
    // The zone's rendering mode: undeclared, the zone is GUIDANCE —
    // its items paint over it and may spill past its edge whole.
    // Ticked, the zone CONTAINS its items: they are cut at its edge.
    {
      const { row } = fieldRow('contains');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.field = 'contains';
      box.checked = comp.contains === true;
      box.title = 'Contains: the zone\'s items are cut at its edge. Unticked, the zone is guidance — items paint over it and may render past its edge whole';
      box.addEventListener('change', () => {
        if (box.checked) comp.contains = true;
        else delete comp.contains;
        refreshStatus();
        schedulePreview();
      });
      row.appendChild(box);
      host.appendChild(row);
    }
    // The zone's chrome: ticked, the zone renders BARE — invisible
    // at rest (no border or background of its own, square corners,
    // no slot padding), and a drop onto it lands position-less so
    // the piece fills the space. That is the one declaration the
    // Railroad Ink cells use, bundled whole: this toggle sets and
    // clears exactly it, nothing more.
    {
      const { row } = fieldRow('bare');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.field = 'bare';
      box.checked = comp.bare === true;
      box.title = 'Bare: no border or background of its own (invisible at rest), no slot padding, and drops land position-less so a piece fills the space — the Railroad Ink cells\' declaration';
      box.addEventListener('change', () => {
        if (box.checked) comp.bare = true;
        else delete comp.bare;
        refreshStatus();
        schedulePreview();
      });
      row.appendChild(box);
      host.appendChild(row);
    }
    // The zone's TITLE placement — the `title` declaration, the one
    // field the renderer reads for the text painted ON the zone
    // itself: absent/true shows the HEADER title (which is the
    // displayName above, or the label), a string is that on-zone
    // text (Splendor's reserved columns read "Reserved" this way),
    // and false hides the title entirely. Renaming the on-board
    // title is editing the string; the mode select moves between
    // the three placements.
    {
      const { row } = fieldRow('title');
      const mode = document.createElement('select');
      mode.dataset.field = 'title-mode';
      mode.title = 'Where this zone\'s title shows: as a header above the zone (the display name), as text on the zone itself, or nowhere';
      for (const [value, label] of [
        ['header', 'header — the display name above the zone'],
        ['zone', 'on the zone — the text beside'],
        ['none', 'none — no title'],
      ]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        mode.appendChild(opt);
      }
      mode.value = typeof comp.title === 'string' ? 'zone' : comp.title === false ? 'none' : 'header';
      mode.addEventListener('change', () => {
        if (mode.value === 'header') delete comp.title;
        else if (mode.value === 'none') comp.title = false;
        else if (typeof comp.title !== 'string') comp.title = comp.label || comp.id;
        refreshStatus();
        renderFields(); // the text field appears/disappears with the mode
        schedulePreview();
      });
      row.appendChild(mode);
      if (typeof comp.title === 'string') {
        const input = document.createElement('input');
        input.type = 'text';
        input.dataset.field = 'title';
        input.value = comp.title;
        input.title = 'The title text painted on the zone itself';
        input.addEventListener('input', () => {
          // An empty string is not a valid title declaration (the
          // renderer would fall back to the header) — ignore it;
          // the mode select is how a title is removed.
          if (input.value === '') return;
          comp.title = input.value;
          refreshStatus();
          schedulePreview();
        });
        row.appendChild(input);
      }
      host.appendChild(row);
    }
  }

  // Delete (round 2): offered only for the purely visual kinds —
  // frames, readouts and boards hold nothing of their own that a
  // movement can reference, so removing one from the draft cannot
  // strand a piece or break a rule. Two clicks, like Publish: the
  // first arms, the second removes.
  if (DELETABLE_COMPONENT_KINDS.has(comp.kind)) {
    const actions = document.createElement('div');
    actions.className = 'editor-actions';
    const del = document.createElement('button');
    del.type = 'button';
    del.dataset.action = 'delete-component';
    const armed = deleteArmKey === `single:${comp.id}`;
    del.textContent = armed
      ? `Confirm delete — remove ${comp.id} from the draft`
      : 'Delete from the draft';
    del.addEventListener('click', () => {
      if (deleteArmKey !== `single:${comp.id}`) {
        deleteArmKey = `single:${comp.id}`;
        renderFields();
        return;
      }
      deleteComponents([comp.id]);
    });
    actions.appendChild(del);
    host.appendChild(actions);
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = comp.kind === 'board'
      ? 'A board is the surface the other components are placed on — deleting removes it from your draft only. Nothing placed on it is deleted: those components render in the stacked list instead. The canvas colour and image belong to the setup, not the board, and stay exactly as set.'
      : 'A frame or readout is pure display furniture — deleting removes it from your draft only. Anything drawn inside a frame stays exactly where it is.';
    host.appendChild(hint);
  }

  // Locked: everything else the component declares, read-only.
  // (`title` is editable only on zones — the field above — so on any
  // other kind it stays in the locked list; a board's `color` stays
  // here too — the legacy canvas colour, read-only since the
  // declaration moved to the setup's surface control.)
  const lockedKeys = Object.keys(comp).filter((k) =>
    !EDITABLE_KEYS.has(k) || (k === 'title' && comp.kind !== 'zone') ||
    (k === 'background' && comp.kind !== 'frame') ||
    (k === 'color' && comp.kind === 'board'));
  if (lockedKeys.length) {
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = 'Locked — gameplay properties the editor never changes:';
    host.appendChild(note);
    for (const key of lockedKeys) host.appendChild(lockedRow(key, comp[key]));
  }
}

// --- Bulk fields (multi-select) -------------------------------------------------
// With several components selected, the panel edits them as a group:
// each field applies to the selected items that SUPPORT it — the
// zone declarations (pad, border, contains, bare) to the zones among
// them, width/height to the items carrying them, colour to the items
// declaring one (and to boards, whose canvas colour may be gained)
// — and silently skips the rest, never an error. A
// field whose values differ across its targets shows blank with a
// "mixed" placeholder (a checkbox shows indeterminate); setting it
// writes the one value to every target, unifying them. Edits never
// touch the selection itself, so several fields can be set on the
// same group in a row before saving.
function renderBulkFields(host, entries) {
  const comps = entries.map((e) => e.comp);
  const zones = comps.filter((c) => c.kind === 'zone');
  const after = () => { refreshStatus(); schedulePreview(); };

  const head = document.createElement('p');
  head.className = 'editor-fields-head';
  head.textContent = `${comps.length} selected`;
  host.appendChild(head);
  const names = document.createElement('p');
  names.className = 'hint';
  names.textContent = comps.map((c) => c.id).join(', ');
  host.appendChild(names);

  // A numeric field over the targets carrying it.
  const multiNumber = (label, targets, get, set) => {
    if (!targets.length) return;
    const { row } = fieldRow(label);
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.dataset.field = label;
    const values = targets.map(get);
    const uniform = values.every((v) => v === values[0]);
    input.value = uniform ? String(values[0]) : '';
    if (!uniform) input.placeholder = 'mixed';
    input.addEventListener('input', () => {
      const n = parseFloat(input.value);
      if (!Number.isFinite(n)) return;
      targets.forEach((c) => set(c, n));
      after();
    });
    row.appendChild(input);
    host.appendChild(row);
  };
  for (const axis of ['x', 'y', 'w', 'h']) {
    multiNumber(`at.${axis}`,
      comps.filter((c) => c.at && typeof c.at === 'object' && typeof c.at[axis] === 'number'),
      (c) => c.at[axis], (c, n) => { c.at[axis] = n; });
  }
  for (const key of ['width', 'height']) {
    multiNumber(key,
      comps.filter((c) => typeof c[key] === 'number'),
      (c) => c[key], (c, n) => { c[key] = n; });
  }
  const nudge = nudgeRow(comps);
  if (nudge) host.appendChild(nudge);

  // Friendly text: one name written to every selected item.
  {
    const { row } = fieldRow('displayName');
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.field = 'displayName';
    const values = comps.map((c) => c.displayName || '');
    const uniform = values.every((v) => v === values[0]);
    input.value = uniform ? values[0] : '';
    input.placeholder = uniform ? 'friendly name for all selected' : 'mixed';
    input.addEventListener('input', () => {
      const v = input.value;
      for (const c of comps) {
        if (v.trim() === '') delete c.displayName;
        else c.displayName = v;
      }
      after();
      renderComponentList();
    });
    row.appendChild(input);
    host.appendChild(row);
  }

  // Declared colour: the items declaring one are targets. Boards
  // are never targets — a board's colour is the legacy canvas
  // colour, not written here (the setup header's surface control
  // owns the canvas colour now).
  const coloured = comps.filter((c) => typeof c.color === 'string' && c.kind !== 'board');
  if (coloured.length) {
    const { row } = fieldRow('color');
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.field = 'color';
    const values = coloured.map((c) => c.color);
    const uniform = values.every((v) => v === values[0]);
    input.value = uniform ? values[0] : '';
    if (!uniform) input.placeholder = 'mixed';
    input.addEventListener('input', () => {
      for (const c of coloured) c.color = input.value;
      after();
    });
    row.appendChild(input);
    host.appendChild(row);
  }

  if (zones.length) {
    // Internal padding over the zones: undeclared counts as a value
    // (all-undeclared is uniform-blank, like a single zone); emptying
    // the field clears the declaration on every zone.
    {
      const { row } = fieldRow('pad');
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.min = '0';
      input.dataset.field = 'pad';
      const values = zones.map((c) => c.pad);
      const uniform = values.every((v) => v === values[0]);
      input.value = uniform && typeof values[0] === 'number' ? String(values[0]) : '';
      input.placeholder = !uniform
        ? 'mixed'
        : `default ${CARD_PAD / BOARD_UNIT} — board units inside the zone`;
      input.title = 'Internal padding, in board units, applied to every selected zone';
      input.addEventListener('input', () => {
        const v = input.value.trim();
        if (v === '') {
          zones.forEach((c) => delete c.pad);
          after();
          return;
        }
        const n = parseFloat(v);
        if (!Number.isFinite(n) || n < 0) return;
        zones.forEach((c) => { c.pad = n; });
        after();
      });
      row.appendChild(input);
      host.appendChild(row);
    }
    // Border placement over the zones.
    {
      const { row } = fieldRow('border');
      const select = document.createElement('select');
      select.dataset.field = 'border';
      select.title = 'Where the selected zones\' borders draw: over their contents, or under them (the default)';
      const values = zones.map((c) => (typeof c.border === 'string' ? c.border : ''));
      const uniform = values.every((v) => v === values[0]);
      for (const [value, label] of [
        ['', uniform ? 'default (behind)' : 'mixed — choose to set all'],
        ['front', 'front — over the contents'],
        ['behind', 'behind — under the contents'],
      ]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        select.appendChild(opt);
      }
      select.value = uniform ? values[0] : '';
      select.addEventListener('change', () => {
        for (const c of zones) {
          if (select.value === '') delete c.border;
          else c.border = select.value;
        }
        after();
      });
      row.appendChild(select);
      host.appendChild(row);
    }
    // The two zone switches, tri-state over the zones: ticked when
    // every zone carries the declaration, unticked when none does,
    // indeterminate when they differ — setting it unifies them.
    for (const key of ['contains', 'bare']) {
      const { row } = fieldRow(key);
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.field = key;
      const states = zones.map((c) => c[key] === true);
      box.checked = states.every(Boolean);
      box.indeterminate = !box.checked && states.some(Boolean);
      box.title = key === 'contains'
        ? 'Contains: the selected zones\' items are cut at their edges. Unticked, a zone is guidance — items paint over it and past its edge whole'
        : 'Bare: the selected zones render with no border or background of their own, and drops onto them land position-less';
      box.addEventListener('change', () => {
        for (const c of zones) {
          if (box.checked) c[key] = true;
          else delete c[key];
        }
        after();
      });
      row.appendChild(box);
      host.appendChild(row);
    }
    // The on-zone title text over the zones: typing a title writes
    // it as the `title` string on every selected zone — the text
    // the renderer paints on the zone itself. Zones showing a header
    // title or none count as no value here; emptying the field does
    // nothing (the single-zone panel's mode select is how a title
    // is removed or hidden).
    {
      const { row } = fieldRow('title');
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.field = 'title';
      const values = zones.map((c) => (typeof c.title === 'string' ? c.title : ''));
      const uniform = values.every((v) => v === values[0]);
      input.value = uniform ? values[0] : '';
      input.placeholder = uniform ? 'title text on the zone itself' : 'mixed';
      input.title = 'The title text painted on each selected zone itself';
      input.addEventListener('input', () => {
        if (input.value === '') return;
        zones.forEach((c) => { c.title = input.value; });
        after();
      });
      row.appendChild(input);
      host.appendChild(row);
    }
  }

  // Bulk delete (round 2): offered when EVERY selected component is
  // a deletable kind (frame / readout / board), with the same two-click
  // arm/confirm as the single panel. If any selected item is
  // load-bearing there is no button — the panel names the blocker
  // instead (and the save gate would refuse the removal anyway).
  const blockers = comps.filter((c) => !DELETABLE_COMPONENT_KINDS.has(c.kind));
  if (blockers.length) {
    const warn = document.createElement('p');
    warn.className = 'hint';
    warn.dataset.role = 'delete-blocked';
    warn.textContent = `Delete is unavailable: ${blockers.map((c) => `${c.id} is a ${c.kind}`).join('; ')} — only frames, readouts and boards can be deleted.`;
    host.appendChild(warn);
  } else {
    const actions = document.createElement('div');
    actions.className = 'editor-actions';
    const del = document.createElement('button');
    del.type = 'button';
    del.dataset.action = 'delete-selection';
    const armed = deleteArmKey === 'bulk';
    del.textContent = armed
      ? `Confirm delete — remove all ${comps.length} from the draft`
      : `Delete all ${comps.length} from the draft`;
    del.addEventListener('click', () => {
      if (deleteArmKey !== 'bulk') {
        deleteArmKey = 'bulk';
        renderFields();
        return;
      }
      deleteComponents(comps.map((c) => c.id));
    });
    actions.appendChild(del);
    host.appendChild(actions);
  }

  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = 'Fields apply to the selected items that support them; the rest are skipped. Locked fields are shown for a single selection only.';
  host.appendChild(note);
}

function selectComponent(id, ev) {
  // Cmd+click (macOS) / Ctrl+click (Windows) toggles the item in or
  // out of the selection; a plain click selects just that item.
  deleteArmKey = null; // an armed delete belongs to the selection it was armed on
  if (ev && (ev.metaKey || ev.ctrlKey)) {
    if (selection.has(id)) selection.delete(id);
    else selection.add(id);
  } else {
    selection = new Set([id]);
  }
  markSelected();
  renderFields();
}

// --- Views and panes (chunk 2) -------------------------------------------------
// A setup's canvas VIEWS (named rects of the board; a view bound to a
// seat is a PLAYER view) and its SPLIT (panes grouping views, a clip
// mode, per-pane shares) are presentation data by design — the engine
// never acts on them — so the editor may create, rename, move, resize,
// regroup and delete them freely. Their consistency is guarded by
// validateViewsSplit (shared/setup-diff.js), run live in the status
// line and again on the server at save. View IDs are generated here
// and shown read-only, like every other id in the editor.

const round2 = (n) => Math.round(n * 100) / 100;

function viewEntries() {
  return draft && Array.isArray(draft.views) ? draft.views : [];
}

function viewById(id) {
  return viewEntries().find((v) => v.id === id) || null;
}

function afterViewsChange() {
  refreshStatus();
  renderViewsList();
  renderViewFields();
  renderPanes();
  renderPreview();
}

function selectView(id) {
  selectedViewId = id;
  renderViewsList();
  renderViewFields();
  renderViewOutlines();
}

// --- View outlines on the board preview -----------------------------------------
// Each declared view is drawn on the board surface itself (a child of
// .board-surface, in surface pixels), so it pans and zooms with the
// board for free. The outline's name tag drags the view; its corner
// handle resizes it; the numeric fields in the panel stay in sync.
function renderViewOutlines() {
  const host = $('#editor-preview');
  if (!host) return;
  for (const el of host.querySelectorAll('.editor-view-rect')) el.remove();
  if (previewMode !== 'board' || !draft) return;
  const surface = host.querySelector('.board-surface');
  if (!surface) return;
  for (const v of viewEntries()) {
    if (!v.rect) continue;
    const el = document.createElement('div');
    el.className = 'editor-view-rect' + (v.id === selectedViewId ? ' editor-view-rect-selected' : '');
    el.dataset.viewId = v.id;
    positionOutlineEl(el, v);
    const tag = document.createElement('span');
    tag.className = 'editor-view-tag';
    tag.textContent = v.name || v.id;
    tag.title = 'Drag to move this view';
    tag.addEventListener('pointerdown', (ev) => startViewDrag(ev, v.id, 'move'));
    tag.addEventListener('click', (ev) => ev.stopPropagation());
    const handle = document.createElement('span');
    handle.className = 'editor-view-resize';
    handle.title = 'Drag to resize this view';
    handle.addEventListener('pointerdown', (ev) => startViewDrag(ev, v.id, 'resize'));
    handle.addEventListener('click', (ev) => ev.stopPropagation());
    el.append(tag, handle);
    surface.appendChild(el);
  }
}

function positionOutlineEl(el, v) {
  el.style.left = `${v.rect.x * BOARD_UNIT}px`;
  el.style.top = `${v.rect.y * BOARD_UNIT}px`;
  el.style.width = `${v.rect.w * BOARD_UNIT}px`;
  el.style.height = `${v.rect.h * BOARD_UNIT}px`;
}

function positionOutline(v) {
  const el = $('#editor-preview').querySelector(`.editor-view-rect[data-view-id="${v.id}"]`);
  if (el) positionOutlineEl(el, v);
}

function syncViewFieldInputs(v) {
  if (v.id !== selectedViewId) return;
  for (const input of $('#editor-view-fields').querySelectorAll('[data-rect-key]')) {
    input.value = v.rect[input.dataset.rectKey];
  }
}

// Pointer position → board units, through the board surface's own
// rendered box (which already carries the camera transform).
function clientToUnits(clientX, clientY) {
  const surface = $('#editor-preview').querySelector('.board-surface');
  if (!surface || !currentBoardDims) return null;
  const r = surface.getBoundingClientRect();
  if (!(r.width > 0) || !(r.height > 0)) return null;
  return {
    x: (clientX - r.left) * (currentBoardDims.width / r.width),
    y: (clientY - r.top) * (currentBoardDims.height / r.height),
  };
}

function startViewDrag(ev, viewId, mode) {
  const v = viewById(viewId);
  if (!v || !v.rect || typeof ev.clientX !== 'number') return;
  ev.preventDefault();
  ev.stopPropagation();
  selectView(viewId);
  const surface = $('#editor-preview').querySelector('.board-surface');
  if (!surface) return;
  const start = { x: ev.clientX, y: ev.clientY, rect: { ...v.rect } };
  const move = (e2) => {
    const r = surface.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0) || !currentBoardDims) return;
    const dux = (e2.clientX - start.x) * (currentBoardDims.width / r.width);
    const duy = (e2.clientY - start.y) * (currentBoardDims.height / r.height);
    if (mode === 'move') {
      v.rect.x = round2(start.rect.x + dux);
      v.rect.y = round2(start.rect.y + duy);
    } else {
      v.rect.w = Math.max(0.25, round2(start.rect.w + dux));
      v.rect.h = Math.max(0.25, round2(start.rect.h + duy));
    }
    positionOutline(v);
    syncViewFieldInputs(v);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    refreshStatus();
    renderViewsList();
    renderPreview();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// --- Drawing a view rect on the board --------------------------------------------
function beginDraw(viewId) {
  if (previewMode !== 'board') {
    previewMode = 'board';
    refreshModeButtons();
  }
  drawState = { viewId };
  $('#editor-draw-note').hidden = false;
  renderPreview(); // rebuilds the board, then re-attaches the overlay
}

function endDraw() {
  drawState = null;
  const note = $('#editor-draw-note');
  if (note) note.hidden = true;
  renderPreview();
}

function attachDrawOverlay() {
  const vp = $('#editor-preview').querySelector('.board-viewport');
  if (!vp || vp.querySelector('.editor-draw-overlay')) return;
  const overlay = document.createElement('div');
  overlay.className = 'editor-draw-overlay';
  let startUnits = null;
  let startPx = null;
  let band = null;
  overlay.addEventListener('pointerdown', (ev) => {
    const u = clientToUnits(ev.clientX, ev.clientY);
    if (!u) return;
    startUnits = u;
    const or = overlay.getBoundingClientRect();
    startPx = { x: ev.clientX - or.left, y: ev.clientY - or.top };
    band = document.createElement('div');
    band.className = 'editor-draw-band';
    band.style.left = `${startPx.x}px`;
    band.style.top = `${startPx.y}px`;
    overlay.appendChild(band);
    ev.preventDefault();
  });
  overlay.addEventListener('pointermove', (ev) => {
    if (!band || !startPx) return;
    const or = overlay.getBoundingClientRect();
    const x = ev.clientX - or.left;
    const y = ev.clientY - or.top;
    band.style.left = `${Math.min(x, startPx.x)}px`;
    band.style.top = `${Math.min(y, startPx.y)}px`;
    band.style.width = `${Math.abs(x - startPx.x)}px`;
    band.style.height = `${Math.abs(y - startPx.y)}px`;
  });
  overlay.addEventListener('pointerup', (ev) => {
    if (!startUnits || !drawState) return;
    const end = clientToUnits(ev.clientX, ev.clientY);
    const target = viewById(drawState.viewId);
    const from = startUnits;
    startUnits = null;
    if (band) band.remove();
    band = null;
    if (!end || !target || !target.rect) {
      endDraw();
      return;
    }
    const rect = {
      x: round2(Math.min(from.x, end.x)),
      y: round2(Math.min(from.y, end.y)),
      w: round2(Math.abs(end.x - from.x)),
      h: round2(Math.abs(end.y - from.y)),
    };
    if (rect.w >= 0.25 && rect.h >= 0.25) target.rect = rect;
    endDraw();
    afterViewsChange();
  });
  vp.appendChild(overlay);
}

// --- Views list + fields -----------------------------------------------------------
function renderViewsList() {
  const host = $('#editor-views');
  if (!host) return;
  host.innerHTML = '';
  if (!draft) return;
  const views = viewEntries();
  if (views.length === 0) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No canvas views yet. Create one, then draw its rectangle on the board (or type the numbers).';
    host.appendChild(p);
  }
  for (const v of views) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'editor-comp' + (v.id === selectedViewId ? ' editor-selected' : '');
    btn.dataset.viewId = v.id;
    const name = document.createElement('span');
    name.textContent = v.name || v.id;
    const meta = document.createElement('span');
    meta.className = 'editor-comp-kind';
    meta.textContent = v.seat ? `player view · ${v.seat}` : 'shared view';
    btn.append(name, meta);
    btn.addEventListener('click', () => selectView(v.id));
    host.appendChild(btn);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'editor-add-btn';
  add.textContent = '+ New view';
  add.addEventListener('click', createView);
  host.appendChild(add);
}

function createView() {
  if (!draft) return;
  if (!Array.isArray(draft.views)) draft.views = [];
  let n = 1;
  while (draft.views.some((v) => v.id === `view-${n}`)) n++;
  const bw = currentBoardDims ? currentBoardDims.width : 10;
  const bh = currentBoardDims ? currentBoardDims.height : 10;
  const v = {
    id: `view-${n}`,
    name: `View ${n}`,
    rect: { x: round2(bw / 4), y: round2(bh / 4), w: round2(bw / 2), h: round2(bh / 2) },
  };
  draft.views.push(v);
  selectedViewId = v.id;
  refreshStatus();
  renderViewsList();
  renderViewFields();
  renderPanes();
  beginDraw(v.id); // draw its real rectangle straight away
}

function deleteView(id) {
  if (!draft) return;
  draft.views = viewEntries().filter((v) => v.id !== id);
  // A deleted view leaves every pane in the same pass — a pane never
  // keeps a reference to a view that no longer exists.
  if (draft.split && Array.isArray(draft.split.panes)) {
    for (const pane of draft.split.panes) {
      if (pane && Array.isArray(pane.views)) {
        pane.views = pane.views.filter((x) => x !== id);
      }
    }
  }
  if (draft.views.length === 0) {
    // No views left: the split has nothing to show, so both blocks go.
    delete draft.views;
    delete draft.split;
  }
  if (selectedViewId === id) selectedViewId = null;
  afterViewsChange();
}

function renderViewFields() {
  const host = $('#editor-view-fields');
  if (!host) return;
  host.innerHTML = '';
  const v = viewById(selectedViewId);
  if (!v) {
    if (viewEntries().length) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'Pick a view above to rename it, move it, or bind it to a seat.';
      host.appendChild(p);
    }
    return;
  }
  const head = document.createElement('p');
  head.className = 'editor-fields-head';
  head.textContent = `${v.id} · ${v.seat ? 'player view' : 'canvas view'}`;
  host.appendChild(head);

  // Friendly name (the rename).
  {
    const { row } = fieldRow('name');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = v.name || '';
    input.placeholder = v.id;
    input.addEventListener('input', () => {
      if (input.value.trim() === '') delete v.name;
      else v.name = input.value;
      refreshStatus();
      renderViewsList();
      renderPanes();
      renderViewOutlines();
    });
    row.appendChild(input);
    host.appendChild(row);
  }
  host.appendChild(lockedRow('id', v.id));

  // Rectangle: numeric inputs, kept in sync with the board outline.
  if (!v.rect || typeof v.rect !== 'object') v.rect = { x: 0, y: 0, w: 1, h: 1 };
  for (const axis of ['x', 'y', 'w', 'h']) {
    const { row } = fieldRow(`rect.${axis}`);
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.dataset.rectKey = axis;
    input.value = typeof v.rect[axis] === 'number' ? v.rect[axis] : 0;
    input.addEventListener('input', () => {
      const num = parseFloat(input.value);
      if (Number.isFinite(num)) {
        v.rect[axis] = num;
        refreshStatus();
        positionOutline(v);
      }
    });
    row.appendChild(input);
    host.appendChild(row);
  }

  // Seat binding: a player view is a canvas view bound to a seat the
  // setup declares — the choices are exactly the draft's seats.
  {
    const { row } = fieldRow('seat');
    const select = document.createElement('select');
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No seat (shared view)';
    select.appendChild(none);
    for (const s of draft.seats || []) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.id} — ${s.label || s.id}`;
      select.appendChild(opt);
    }
    select.value = v.seat || '';
    select.addEventListener('change', () => {
      if (select.value === '') delete v.seat;
      else v.seat = select.value;
      afterViewsChange();
    });
    row.appendChild(select);
    host.appendChild(row);
  }

  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const draw = document.createElement('button');
  draw.type = 'button';
  draw.textContent = 'Draw rect on the board';
  draw.addEventListener('click', () => beginDraw(v.id));
  const del = document.createElement('button');
  del.type = 'button';
  del.textContent = 'Delete view';
  del.addEventListener('click', () => deleteView(v.id));
  actions.append(draw, del);
  host.appendChild(actions);
}

// --- Panes ---------------------------------------------------------------------------
function renderPanes() {
  const host = $('#editor-panes');
  if (!host) return;
  host.innerHTML = '';
  if (!draft) return;
  const views = viewEntries();
  const split = draft.split && typeof draft.split === 'object' ? draft.split : null;
  if (!split) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = views.length
      ? 'No split layout yet — the table renders as one canvas. Start one to group the views into panes.'
      : 'Panes group canvas views into the split layout. Create views first.';
    host.appendChild(p);
    if (views.length) {
      const start = document.createElement('button');
      start.type = 'button';
      start.className = 'editor-add-btn';
      start.textContent = 'Start a split layout';
      start.addEventListener('click', () => {
        draft.split = { clip: 'hard', panes: [{ views: [views[0].id] }] };
        afterViewsChange();
      });
      host.appendChild(start);
    }
    return;
  }
  if (!Array.isArray(split.panes)) split.panes = [];

  // Clip: hard keeps a pane's window inside its view's rect; free
  // treats the rect as a home framing the player can pan beyond.
  {
    const { row } = fieldRow('clip');
    const select = document.createElement('select');
    for (const [value, label] of [['hard', 'Hard — window stays in the rect'], ['free', 'Free — rect is a home framing']]) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    }
    select.value = split.clip === 'free' ? 'free' : 'hard';
    select.addEventListener('change', () => {
      split.clip = select.value;
      refreshStatus();
      schedulePreview();
    });
    row.appendChild(select);
    host.appendChild(row);
  }

  split.panes.forEach((pane, i) => {
    if (!pane || typeof pane !== 'object') return;
    if (!Array.isArray(pane.views)) pane.views = [];
    const card = document.createElement('div');
    card.className = 'editor-pane';
    card.dataset.paneIndex = String(i);

    const headRow = document.createElement('div');
    headRow.className = 'editor-pane-head';
    const title = document.createElement('span');
    title.className = 'editor-pane-title';
    title.textContent = `Pane ${i + 1}`;
    headRow.appendChild(title);
    const shareLabel = document.createElement('label');
    shareLabel.className = 'editor-pane-share';
    shareLabel.textContent = 'share ';
    const share = document.createElement('input');
    share.type = 'number';
    share.step = 'any';
    share.min = '0';
    share.placeholder = 'auto';
    share.value = typeof pane.share === 'number' ? pane.share : '';
    share.title = 'This pane\'s relative size in the layout. Blank = the default proportions.';
    share.addEventListener('input', () => {
      const num = parseFloat(share.value);
      if (share.value.trim() === '') delete pane.share;
      else if (Number.isFinite(num)) pane.share = num;
      refreshStatus();
      schedulePreview();
    });
    shareLabel.appendChild(share);
    headRow.appendChild(shareLabel);
    headRow.append(
      miniButton('↑', 'Move pane up', () => movePane(i, -1), i === 0),
      miniButton('↓', 'Move pane down', () => movePane(i, 1), i === split.panes.length - 1),
      miniButton('✕', 'Delete pane', () => deletePane(i), false),
    );
    card.appendChild(headRow);

    pane.views.forEach((viewId, j) => {
      const row = document.createElement('div');
      row.className = 'editor-pane-view';
      row.dataset.viewId = viewId;
      const name = document.createElement('span');
      const view = viewById(viewId);
      name.textContent = view ? (view.name || view.id) : `${viewId} (missing)`;
      row.appendChild(name);
      row.append(
        miniButton('↑', 'Move view up (switcher order)', () => movePaneView(i, j, -1), j === 0),
        miniButton('↓', 'Move view down (switcher order)', () => movePaneView(i, j, 1), j === pane.views.length - 1),
        miniButton('✕', 'Remove view from pane', () => removePaneView(i, j), false),
      );
      card.appendChild(row);
    });
    if (pane.views.length === 0) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'No views in this pane yet — it needs at least one before the draft will save.';
      card.appendChild(p);
    }

    const addable = views.filter((v) => !pane.views.includes(v.id));
    if (addable.length) {
      const addRow = document.createElement('div');
      addRow.className = 'editor-pane-add';
      const select = document.createElement('select');
      for (const v of addable) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.name || v.id;
        select.appendChild(opt);
      }
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = 'Add view';
      add.addEventListener('click', () => {
        pane.views.push(select.value);
        afterViewsChange();
      });
      addRow.append(select, add);
      card.appendChild(addRow);
    }
    host.appendChild(card);
  });

  const addPane = document.createElement('button');
  addPane.type = 'button';
  addPane.className = 'editor-add-btn';
  addPane.textContent = '+ Add pane';
  addPane.addEventListener('click', () => {
    split.panes.push({ views: [] });
    afterViewsChange();
  });
  host.appendChild(addPane);

  const removeSplit = document.createElement('button');
  removeSplit.type = 'button';
  removeSplit.className = 'editor-add-btn';
  removeSplit.textContent = 'Remove the split layout';
  removeSplit.addEventListener('click', () => {
    delete draft.split;
    afterViewsChange();
  });
  host.appendChild(removeSplit);
}

function miniButton(text, title, onClick, disabled) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'editor-mini-btn';
  b.textContent = text;
  b.title = title;
  b.disabled = !!disabled;
  b.addEventListener('click', onClick);
  return b;
}

function movePane(i, dir) {
  const panes = draft.split.panes;
  const j = i + dir;
  if (j < 0 || j >= panes.length) return;
  [panes[i], panes[j]] = [panes[j], panes[i]];
  afterViewsChange();
}

function deletePane(i) {
  draft.split.panes.splice(i, 1);
  if (draft.split.panes.length === 0) delete draft.split;
  afterViewsChange();
}

function movePaneView(paneIndex, viewIndex, dir) {
  const list = draft.split.panes[paneIndex].views;
  const j = viewIndex + dir;
  if (j < 0 || j >= list.length) return;
  [list[viewIndex], list[j]] = [list[j], list[viewIndex]];
  afterViewsChange();
}

function removePaneView(paneIndex, viewIndex) {
  draft.split.panes[paneIndex].views.splice(viewIndex, 1);
  afterViewsChange();
}

// --- The published banner ---------------------------------------------------------
// When the base is a published override, say so plainly — whose
// version is live, and since when — and offer the way back.
function renderPublished() {
  const el = $('#editor-published');
  const unpub = $('#editor-unpublish');
  if (publishedMeta) {
    el.hidden = false;
    el.textContent =
      `This setup is running a published version — published by ${publishedMeta.byUser}, ` +
      `${new Date(publishedMeta.updatedAt).toLocaleString()}. New tables use it; the bundled ` +
      'setup is underneath, and unpublishing brings it back.';
    unpub.hidden = false;
  } else {
    el.hidden = true;
    el.textContent = '';
    unpub.hidden = true;
  }
}

function disarmPublish() {
  publishArmed = false;
  $('#editor-publish').textContent = 'Publish draft as the live setup';
}

// --- Opening a setup -------------------------------------------------------------
async function openSetup(id) {
  setupId = id;
  selection = new Set();
  selectedViewId = null;
  previewMode = 'board';
  drawState = null;
  disarmPublish();
  const drawNote = $('#editor-draw-note');
  if (drawNote) drawNote.hidden = true;
  refreshModeButtons();
  boardEnv.reset();
  setStatus('Loading…');
  const { setup, published } = await api('GET', `/api/setups/${id}`);
  base = setup;
  publishedMeta = published || null;
  renderPublished();
  draft = clone(setup);
  hasSavedDraft = false;
  if (username) {
    try {
      const saved = await api('GET', `/api/setup-drafts/${id}?username=${encodeURIComponent(username)}`);
      draft = saved.draft;
      hasSavedDraft = true;
    } catch {
      /* no saved draft — the working copy starts from the bundled setup */
    }
  }
  $('#editor-work').hidden = false;
  $('#editor-title').textContent = setup.name;
  renderCanvasSurface();
  for (const el of $('#editor-setups').querySelectorAll('[data-setup-id]')) {
    el.classList.toggle('editor-setup-open', el.dataset.setupId === id);
  }
  renderComponentList();
  renderFields();
  renderViewsList();
  renderViewFields();
  renderPanes();
  renderPreview();
  refreshStatus(
    hasSavedDraft
      ? 'Loaded your saved draft — the base setup is unchanged underneath it.'
      : publishedMeta
        ? 'Working on a copy of the published version.'
        : 'Working on a copy of the bundled setup.'
  );
}

async function loadSetupList() {
  const host = $('#editor-setups');
  host.innerHTML = '';
  const { setups } = await api('GET', '/api/setups');
  for (const s of setups) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'editor-setup';
    btn.dataset.setupId = s.id;
    btn.textContent = s.name;
    btn.addEventListener('click', () => openSetup(s.id).catch((err) => setStatus(err.message)));
    host.appendChild(btn);
    if (username) {
      api('GET', `/api/setup-drafts/${s.id}?username=${encodeURIComponent(username)}`)
        .then(() => { btn.textContent = `${s.name} · draft saved`; })
        .catch(() => {});
    }
  }
}

// --- Actions ----------------------------------------------------------------------
// --- The surface control (the setup's mat) -----------------------------------
// The canvas colour and image are SETUP-level declarations
// (canvasColor / canvasImage — Tyler's "mat": the surface the game
// plays on), edited here in the header rather than on any
// component: they must survive deleting the board, so they cannot
// live on it. (They began the day as `color` on the board; a board
// carrying one keeps it as a legacy fallback the renderer reads,
// but nothing here writes it.) The colour is a text field plus a
// swatch — empty means the cream default. The image is an
// upload: the file is stored as a data URI inside the draft, so it
// persists with the draft and any published override, and renders
// on tables created from them, with no asset store to keep in
// step. Uploads are capped at 384 KiB; validateSetup's string cap
// keeps the whole setup bounded in its D1 row.
const CANVAS_IMAGE_MAX_BYTES = 384 * 1024;

function renderCanvasSurface() {
  const colorInput = $('#editor-canvas-color');
  if (!colorInput || !draft) return;
  const declared = typeof draft.canvasColor === 'string' ? draft.canvasColor : '';
  colorInput.value = declared;
  colorInput.placeholder = `default ${CANVAS_DEFAULT} — cream`;
  colorInput.title = 'The canvas colour: the canvas surface, and the area behind the canvas, paint in this colour';
  $('#editor-canvas-swatch').value =
    /^#[0-9a-fA-F]{6}$/.test(declared) ? declared : CANVAS_DEFAULT;
  const hasImage = typeof draft.canvasImage === 'string' && draft.canvasImage !== '';
  $('#editor-canvas-image-clear').hidden = !hasImage;
  $('#editor-canvas-note').textContent = hasImage
    ? 'Image set — it paints the canvas itself; the colour frames it.'
    : '';
}

$('#editor-canvas-color').addEventListener('input', (ev) => {
  if (!draft) return;
  const v = ev.target.value;
  if (v.trim() !== '') draft.canvasColor = v;
  else delete draft.canvasColor;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) $('#editor-canvas-swatch').value = v;
  refreshStatus();
  schedulePreview();
});
$('#editor-canvas-swatch').addEventListener('input', (ev) => {
  if (!draft) return;
  draft.canvasColor = ev.target.value;
  $('#editor-canvas-color').value = ev.target.value;
  refreshStatus();
  schedulePreview();
});
$('#editor-canvas-image').addEventListener('change', (ev) => {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = ''; // the same file can be picked again after a removal
  if (!file || !draft) return;
  if (file.size > CANVAS_IMAGE_MAX_BYTES) {
    setStatus(`Canvas image refused: ${(file.size / 1024).toFixed(0)} KiB is over the 384 KiB upload limit.`);
    return;
  }
  const reader = new FileReader();
  reader.addEventListener('load', () => {
    if (typeof reader.result === 'string') {
      draft.canvasImage = reader.result;
      renderCanvasSurface();
      refreshStatus();
      schedulePreview();
    }
  });
  reader.addEventListener('error', () => setStatus('The canvas image could not be read.'));
  reader.readAsDataURL(file);
});
$('#editor-canvas-image-clear').addEventListener('click', () => {
  if (!draft) return;
  delete draft.canvasImage;
  renderCanvasSurface();
  refreshStatus();
  schedulePreview();
});

$('#editor-save').addEventListener('click', async () => {
  if (!setupId || !draft) return;
  if (!username) {
    setStatus('Set your player name first (menu → Change name) — drafts are saved under it.');
    return;
  }
  try {
    const res = await api('PUT', `/api/setup-drafts/${setupId}`, { username, draft });
    hasSavedDraft = true;
    refreshStatus(`Draft saved ${new Date(res.updatedAt).toLocaleTimeString()}. It changes nothing about new tables or live games.`);
    loadSetupList().catch(() => {});
  } catch (err) {
    setStatus(`Save refused: ${err.message}`);
  }
});

$('#editor-revert').addEventListener('click', () => {
  if (!base) return;
  draft = clone(base);
  renderCanvasSurface();
  selectedViewId = null;
  drawState = null;
  const drawNote = $('#editor-draw-note');
  if (drawNote) drawNote.hidden = true;
  renderComponentList();
  renderFields();
  renderViewsList();
  renderViewFields();
  renderPanes();
  renderPreview();
  refreshStatus('Working copy reverted to the base setup. (Your saved draft, if any, is still saved — Delete removes it.)');
});

// --- Play mode (chunk 3) -----------------------------------------------------------
// Runs the SAVED draft as a disposable preview table: the server
// re-gates the draft, creates the table (titled "Preview — …",
// auto-seating you at the first seat) and this page opens your
// player link in a new tab. The preview is an ordinary table —
// delete it from the Games list when done.
$('#editor-play').addEventListener('click', async () => {
  if (!setupId) return;
  if (!username) {
    setStatus('Set your player name first (menu → Change name) — play mode seats you at the preview table.');
    return;
  }
  if (!hasSavedDraft) {
    setStatus('Save the draft first — play mode runs your SAVED draft.');
    return;
  }
  try {
    const res = await api('POST', `/api/setup-drafts/${setupId}/play`, { username });
    setStatus('Preview table created from your saved draft — opening it in a new tab. Delete it from the Games list when you are done with it.');
    window.open(`/?table=${encodeURIComponent(res.tableId)}&user=${encodeURIComponent(username)}`, '_blank');
  } catch (err) {
    setStatus(`Play refused: ${err.message}`);
  }
});

// --- Publish / unpublish (chunk 3) ---------------------------------------------------
// Publish is deliberate: the first click arms the button, the second
// promotes the SAVED draft to the live setup for NEW tables. The
// page then reloads the setup, so the base you edit against becomes
// the version you just published.
$('#editor-publish').addEventListener('click', async () => {
  if (!setupId) return;
  if (!username) {
    setStatus('Set your player name first (menu → Change name) — drafts and publishes are under it.');
    return;
  }
  if (!hasSavedDraft) {
    setStatus('Save the draft first — publish promotes your SAVED draft.');
    return;
  }
  if (!publishArmed) {
    publishArmed = true;
    $('#editor-publish').textContent = 'Confirm publish — new tables will use this draft';
    setStatus('Publishing makes your saved draft the live setup for NEW tables. Existing tables never change. Click Confirm publish to go ahead; opening anything else cancels.');
    return;
  }
  disarmPublish();
  try {
    const res = await api('POST', `/api/setup-overrides/${setupId}`, { username });
    await openSetup(setupId);
    refreshStatus(`Published by ${res.byUser} — new tables now use your version. Existing tables are unchanged.`);
    loadSetupList().catch(() => {});
  } catch (err) {
    setStatus(`Publish refused: ${err.message}`);
  }
});

$('#editor-unpublish').addEventListener('click', async () => {
  if (!setupId || !username) return;
  try {
    await api('DELETE', `/api/setup-overrides/${setupId}`, { username });
    await openSetup(setupId);
    refreshStatus('Unpublished — new tables use the bundled setup again. Your saved draft is untouched.');
    loadSetupList().catch(() => {});
  } catch (err) {
    setStatus(err.message);
  }
});

// --- Preview modes -------------------------------------------------------------------
function refreshModeButtons() {
  $('#editor-mode-board').classList.toggle('editor-mode-on', previewMode === 'board');
  $('#editor-mode-split').classList.toggle('editor-mode-on', previewMode === 'split');
  $('#editor-split-widths').hidden = previewMode !== 'split';
}

$('#editor-mode-board').addEventListener('click', () => {
  previewMode = 'board';
  refreshModeButtons();
  renderPreview();
});
$('#editor-mode-split').addEventListener('click', () => {
  previewMode = 'split';
  refreshModeButtons();
  renderPreview();
});
$('#editor-width-phone').addEventListener('click', () => {
  splitFrameSize = { width: '375px', height: '640px' };
  renderPreview();
});
$('#editor-width-desktop').addEventListener('click', () => {
  splitFrameSize = { width: '', height: '' };
  renderPreview();
});
$('#editor-draw-cancel').addEventListener('click', () => endDraw());

$('#editor-delete-draft').addEventListener('click', async () => {
  if (!setupId || !username) return;
  try {
    await api('DELETE', `/api/setup-drafts/${setupId}`, { username });
    hasSavedDraft = false;
    refreshStatus('Your saved draft is deleted. The working copy above is unchanged.');
    loadSetupList().catch(() => {});
  } catch (err) {
    setStatus(err.message);
  }
});

$('#editor-preview').addEventListener('click', (ev) => {
  if (drawState) return; // clicks belong to the rect being drawn
  if (Date.now() < marqueeSuppressClickUntil) return; // the click that ends a marquee drag
  const t = ev.target && typeof ev.target.closest === 'function'
    ? ev.target.closest('[data-component-id]')
    : null;
  if (t) selectComponent(t.dataset.componentId, ev);
});

// --- Rectangle multi-select (Shift+drag, round 2) --------------------------------
// Shift+drag on the board preview draws a marquee; on release, every
// component whose rendered element INTERSECTS the rectangle joins
// the selection (any overlap counts — the standard marquee rule;
// Shift is the additive modifier, consistent with Cmd/Ctrl+click
// toggling). The press is claimed in the CAPTURE phase on the
// preview host, before the board environment's own pointer wiring
// sees it, so Shift+drag is the marquee INSTEAD of a pan; an
// unmodified drag still pans exactly as before. The marquee stands
// down while a view rect is being drawn (the draw overlay owns the
// pointer), in the split preview (panes carry their own cameras),
// and for presses on a view outline (its tag/handle drags win) or
// the zoom controls.
let marqueeState = null; // { startX, startY, el } while a marquee drag runs
let marqueeSuppressClickUntil = 0;

function marqueeRect(ax, ay, bx, by) {
  return {
    left: Math.min(ax, bx), right: Math.max(ax, bx),
    top: Math.min(ay, by), bottom: Math.max(ay, by),
  };
}

$('#editor-preview').addEventListener('pointerdown', (ev) => {
  if (!ev.shiftKey || drawState || previewMode !== 'board') return;
  if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
  const t = ev.target;
  if (!t || typeof t.closest !== 'function') return;
  if (!t.closest('.board-viewport')) return;
  if (t.closest('.board-controls') || t.closest('.editor-view-rect')) return;
  ev.preventDefault();
  ev.stopPropagation();
  const el = document.createElement('div');
  el.className = 'editor-marquee';
  el.style.left = `${ev.clientX}px`;
  el.style.top = `${ev.clientY}px`;
  document.body.appendChild(el);
  marqueeState = { startX: ev.clientX, startY: ev.clientY, el };
}, true);

window.addEventListener('pointermove', (ev) => {
  if (!marqueeState || typeof ev.clientX !== 'number') return;
  const r = marqueeRect(marqueeState.startX, marqueeState.startY, ev.clientX, ev.clientY);
  marqueeState.el.style.left = `${r.left}px`;
  marqueeState.el.style.top = `${r.top}px`;
  marqueeState.el.style.width = `${r.right - r.left}px`;
  marqueeState.el.style.height = `${r.bottom - r.top}px`;
});

function endMarquee(ev, commit) {
  if (!marqueeState) return;
  const { startX, startY, el } = marqueeState;
  marqueeState = null;
  el.remove();
  if (!commit || !ev || typeof ev.clientX !== 'number') return;
  const r = marqueeRect(startX, startY, ev.clientX, ev.clientY);
  if (r.right - r.left < 3 && r.bottom - r.top < 3) return; // a press, not a drag — the click selects
  const hits = new Set();
  for (const node of $('#editor-preview').querySelectorAll('[data-component-id]')) {
    const b = node.getBoundingClientRect();
    if (b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom) {
      hits.add(node.dataset.componentId);
    }
  }
  if (!hits.size) return;
  deleteArmKey = null;
  for (const id of hits) selection.add(id);
  marqueeSuppressClickUntil = Date.now() + 300;
  markSelected();
  renderFields();
  refreshStatus();
}
window.addEventListener('pointerup', (ev) => endMarquee(ev, true));
window.addEventListener('pointercancel', () => endMarquee(null, false));

loadSetupList().catch((err) => setStatus(err.message));
