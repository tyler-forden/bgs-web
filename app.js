// Board Game Sandbox — front end (vanilla JS, no framework).
//
// A GENERIC table. The page renders whatever components the table's setup
// put on it (grids, zones, supplies, counters) and turns gestures into
// generic movements: spawn / move / remove a piece, change a counter, set a
// marker, annotate. It contains no game logic at all — anyone can move
// anything, the ledger records who did it, and interpretation (turns, wins)
// belongs to the players and the GM reading the ledger.
//
// State comes from the server's stored current state; the ledger is shown
// grouped per turn (per entry). Polling is "actions since N" every ~3s.

import { computeGhosts } from './ghost.js';
import { usernameFromSearch } from './url-params.js';
import {
  ghostLegend,
  supplyRowEl,
  gridComponentEl,
  zoneComponentEl,
  boardComponentEl,
  placedOnBoard,
  BOARD_UNIT,
  statusText,
  seatRowEl,
  markerRowsHtml,
  counterRowEl,
  gmInfoText,
  pendingEntryEl,
  ledgerEntryEl,
} from './render.js';
import { fitTransform, zoomAt, panBy, transformCss } from './boardview.js';

const $ = (sel) => document.querySelector(sel);

let username = localStorage.getItem('bgs-username') || '';
let tableId = new URLSearchParams(location.search).get('table') || null;
let summary = null; // latest state summary from the server
let entries = []; // latest ledger entries from the server
let pendingEntries = []; // pending/rejected entries visible to me (GM tables)
let lastSeq = -1; // last action seq seen
let lastPendingVersion = 0; // server counter for pending changes (GM tables)
let pickedUp = null; // { kind:'piece', pieceId } | { kind:'spawn', supplyId }
let pollTimer = null;
// Board viewport state, per board component id: the live transform plus
// whether the initial fit-to-view has happened. Kept outside the DOM
// because render() rebuilds the board on every poll — the transform must
// survive that. The live elements are re-registered on each render.
const boardViews = new Map(); // boardId -> { t: {tx,ty,scale}, fitted }
const liveBoards = new Map(); // boardId -> { vp, surface }

$('#username').value = username;

// Committing a username — the one path, used by the field's change event
// (typing alone commits nothing until Enter/blur) and by a shared link's
// ?user= parameter: adopt the name, persist it in localStorage exactly
// like a manual entry (so it survives reloads), refresh the shareable
// address-bar link, and re-render.
function commitUsername(name) {
  username = name;
  localStorage.setItem('bgs-username', username);
  $('#username').value = username;
  syncShareUrl();
  render();
}

$('#username').addEventListener('change', (e) => commitUsername(e.target.value.trim()));

// A shared link can name the reader (?user=<name>, ?as= also accepted):
// adopt it exactly as if it had been typed and committed in the field.
const linkUsername = usernameFromSearch(location.search);
if (linkUsername !== null) commitUsername(linkUsername);

// The address bar is the shareable link: keep it carrying the table id
// and, once a username is committed, the user parameter too — copying the
// URL then shares a link that opens the table already named as this user.
function syncShareUrl() {
  if (!tableId) return;
  const params = new URLSearchParams({ table: tableId });
  if (username) params.set('user', username);
  history.replaceState(null, '', `?${params}`);
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function idemKey() {
  return crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`;
}

async function sendAction(type, payload = {}) {
  if (!username) throw new Error('pick a username first');
  return api('POST', `/api/tables/${tableId}/events`, {
    type,
    actor: username,
    payload,
    idempotencyKey: idemKey(),
  });
}

function showMessage(msg) {
  $('#message').textContent = msg || '';
}

async function act(fn) {
  try {
    showMessage('');
    await fn();
    await poll(); // refresh immediately rather than waiting for the timer
  } catch (err) {
    showMessage(err.message);
  }
}

// ---------------------------------------------------------------------------
// Table lifecycle
// ---------------------------------------------------------------------------

$('#gm-checkbox').addEventListener('change', (e) => {
  $('#gm-fields').hidden = !e.target.checked;
  if (e.target.checked) applyDefaultBrief();
});

// --- Setup picker ------------------------------------------------------------
// The registry comes from the server (GET /api/setups): bundled game
// configs are data files, so the picker lists whatever is registered —
// no setup is named in this code.
let setups = [];
let lastDefaultBrief = '';

function selectedSetup() {
  return setups.find((s) => s.id === $('#setup-picker').value) || null;
}

// Pre-fill the brief box with the selected setup's bundled default brief,
// unless the user has typed their own (anything that isn't empty and
// isn't the previous default counts as their own).
function applyDefaultBrief() {
  const setup = selectedSetup();
  const def = (setup && setup.brief) || '';
  const box = $('#gm-brief');
  if (box.value === '' || box.value === lastDefaultBrief) box.value = def;
  lastDefaultBrief = def;
}

async function loadSetups() {
  const data = await api('GET', '/api/setups');
  setups = data.setups || [];
  const picker = $('#setup-picker');
  picker.innerHTML = '';
  for (const s of setups) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    picker.appendChild(opt);
  }
  applyDefaultBrief();
}
$('#setup-picker').addEventListener('change', applyDefaultBrief);
loadSetups().catch((err) => showMessage(err.message));

$('#create-table').addEventListener('click', () =>
  act(async () => {
    const setupId = $('#setup-picker').value;
    if (!setupId) throw new Error('no setup selected');
    const body = { setupId };
    if ($('#gm-checkbox').checked) {
      const gmUsername = $('#gm-username').value.trim();
      if (!gmUsername) throw new Error('a GM-run table needs the GM\'s username');
      body.gm = true;
      body.gmUsername = gmUsername;
      body.brief = $('#gm-brief').value.trim() || null;
    }
    const { tableId: id } = await api('POST', '/api/tables', body);
    openTable(id);
  })
);

$('#join-table').addEventListener('click', () =>
  act(async () => {
    const id = $('#join-id').value.trim();
    if (!id) throw new Error('enter a table id');
    openTable(id);
    await poll();
  })
);

function openTable(id) {
  tableId = id;
  lastSeq = -1;
  lastPendingVersion = 0;
  summary = null;
  entries = [];
  pendingEntries = [];
  pickedUp = null;
  boardViews.clear();
  liveBoards.clear();
  syncShareUrl();
  $('#table-id-label').textContent = `Table: ${id} — share this id with the other players`;
  $('#table-area').hidden = false;
  $('#no-table').hidden = true;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => poll().catch(() => {}), 3000);
  poll().catch((err) => showMessage(err.message));
}

// ---------------------------------------------------------------------------
// Polling — "actions since N"; on any change, re-read state + ledger
// ---------------------------------------------------------------------------

async function poll() {
  if (!tableId) return;
  // Reads name the reader (?as=): on a GM table that decides which pending
  // entries I can see (my own, or all of them if I am the GM). Pending
  // changes bump pendingVersion without touching the public action feed, so
  // watch for that too.
  const as = username ? `&as=${encodeURIComponent(username)}` : '';
  const asOnly = username ? `?as=${encodeURIComponent(username)}` : '';
  const { events, latest, pendingVersion } = await api(
    'GET',
    `/api/tables/${tableId}/events?since=${lastSeq}${as}`
  );
  if (events.length > 0 || !summary || pendingVersion !== lastPendingVersion) {
    lastSeq = latest;
    lastPendingVersion = pendingVersion;
    summary = await api('GET', `/api/tables/${tableId}${asOnly}`);
    const ledger = await api('GET', `/api/tables/${tableId}/ledger${asOnly}`);
    entries = ledger.entries;
    pendingEntries = ledger.pending || [];
  }
  render();
}

// ---------------------------------------------------------------------------
// Actions — generic movements only
// ---------------------------------------------------------------------------

$('#end-turn').addEventListener('click', () =>
  act(async () => {
    if (!username) throw new Error('pick a username first');
    await api('POST', `/api/tables/${tableId}/end-turn`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

// "Pass turn" is UI sugar over two generic operations: set the current_turn
// marker to the next claimed player, then close my ledger entry.
$('#pass-turn').addEventListener('click', () =>
  act(async () => {
    const claimed = summary.seats.filter((s) => s.username).map((s) => s.username);
    if (claimed.length === 0) throw new Error('no seats claimed yet');
    const current = summary.markers.current_turn;
    const idx = claimed.indexOf(current);
    const next = claimed[(idx + 1) % claimed.length];
    await sendAction('marker_set', { key: 'current_turn', value: next });
    await api('POST', `/api/tables/${tableId}/end-turn`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

$('#undo-turn').addEventListener('click', () =>
  act(() => api('POST', `/api/tables/${tableId}/undo`, { actor: username }))
);

$('#add-annotation').addEventListener('click', () =>
  act(async () => {
    const text = $('#annotation-text').value.trim();
    if (!text) throw new Error('write the annotation first');
    await sendAction('annotation', { text });
    $('#annotation-text').value = '';
  })
);

// --- GM controls (GM-run tables) ---------------------------------------------
// Approve: the pending turn folds into the public state and ledger.
// Reject: it goes back to the player with the GM's reason attached.
async function approvePending(pendingId) {
  await api('POST', `/api/tables/${tableId}/approve-turn`, { actor: username, pendingId });
}

async function rejectPending(pendingId) {
  const text = prompt('Why is this turn rejected? The player will see this note.');
  if (!text || !text.trim()) throw new Error('a rejection needs a reason');
  await api('POST', `/api/tables/${tableId}/reject-turn`, {
    actor: username,
    pendingId,
    text: text.trim(),
  });
}

// Pass play: the GM sets the generic current_turn marker to a seated player
// (and closes their own ledger entry, like the ordinary Pass turn sugar).
$('#pass-play-btn').addEventListener('click', () =>
  act(async () => {
    const target = $('#pass-target').value;
    if (!target) throw new Error('no seated player to pass to yet');
    await sendAction('marker_set', { key: 'current_turn', value: target });
    await api('POST', `/api/tables/${tableId}/end-turn`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

async function completeMove(drag, to) {
  if (drag.kind === 'spawn') {
    await sendAction('piece_spawned', { fromSupply: drag.supplyId, to });
  } else {
    await sendAction('piece_moved', { pieceId: drag.pieceId, to });
  }
}

// ---------------------------------------------------------------------------
// Board viewports — zoom & pan over a board surface
// ---------------------------------------------------------------------------
// The transform math is pure (web/boardview.js); this section owns the
// live state and the pointer wiring. Gestures: wheel zooms around the
// cursor, the buttons zoom around the centre / refit, dragging EMPTY
// board background pans, and two-finger pinch zooms on touch. Pieces
// keep their own gestures — a pointer that starts on a piece never pans,
// and HTML5 drags are untouched (they don't surface as pointer moves).

function boardState(id) {
  if (!boardViews.has(id)) boardViews.set(id, { t: { tx: 0, ty: 0, scale: 1 }, fitted: false });
  return boardViews.get(id);
}

function applyBoardTransform(id) {
  const live = liveBoards.get(id);
  if (!live) return;
  const st = boardState(id);
  live.surface.style.transform = transformCss(st.t);
  const level = live.vp.querySelector('.board-zoom-level');
  if (level) level.textContent = `${Math.round(st.t.scale * 100)}%`;
}

function zoomBoardBy(id, factor) {
  const live = liveBoards.get(id);
  if (!live) return;
  const st = boardState(id);
  st.t = zoomAt(st.t, factor, live.vp.clientWidth / 2, live.vp.clientHeight / 2);
  applyBoardTransform(id);
}

// Wire one freshly-rendered viewport: fit on first sight, then wheel,
// pan and pinch. Called from render()'s mount pass, once the element is
// in the document and can be measured.
function wireBoardViewport(vp, surface, board) {
  const id = board.id;
  const st = boardState(id);
  liveBoards.set(id, { vp, surface });
  if (!st.fitted) {
    st.t = fitTransform(
      vp.clientWidth, vp.clientHeight,
      board.width * BOARD_UNIT, board.height * BOARD_UNIT
    );
    st.fitted = true;
  }
  applyBoardTransform(id);

  vp.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const rect = vp.getBoundingClientRect();
    st.t = zoomAt(st.t, ev.deltaY < 0 ? 1.12 : 1 / 1.12, ev.clientX - rect.left, ev.clientY - rect.top);
    applyBoardTransform(id);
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
          pinch.t, dist / pinch.dist,
          pinch.midX - rect.left, pinch.midY - rect.top
        );
        st.t = panBy(zoomed, midX - pinch.midX, midY - pinch.midY);
        applyBoardTransform(id);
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
        applyBoardTransform(id);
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

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function isPicked(drag) {
  if (!pickedUp || !drag) return false;
  return pickedUp.kind === drag.kind && pickedUp.pieceId === drag.pieceId && pickedUp.supplyId === drag.supplyId;
}

function readDrag(e) {
  try {
    return JSON.parse(e.dataTransfer.getData('text/plain'));
  } catch {
    return null;
  }
}

function addDropTarget(el, onDrop) {
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop-target');
    const drag = readDrag(e);
    if (drag) act(() => onDrop(drag, e));
  });
  el.addEventListener('click', () => {
    if (pickedUp) {
      const drag = pickedUp;
      pickedUp = null;
      act(() => onDrop(drag, null));
    }
  });
}

function piecesAt(componentId, cell) {
  return Object.values(summary.pieces).filter(
    (p) => p.location.component === componentId && (cell == null || p.location.cell === cell)
  );
}

// --- Ghost pieces (pending GM turns) ----------------------------------------
// A pending turn's pieces are NOT in the public state, so without this the
// player who made the moves sees an unchanged board and taps again. The
// ghost fold (web/ghost.js) works out what my visible pending turn(s) would
// add/move/remove, and those pieces are drawn translucent with a dashed
// outline — visible only here, because the server only ever sends a viewer
// their own pending entries (plus, for the GM, everyone else's). The
// element builders themselves live in web/render.js, shared with the
// component gallery.

function render() {
  if (!summary) return;
  const components = summary.components;
  const byKind = (kind) => components.filter((c) => c.kind === kind);

  // Ghosts from the pending entries visible to me (mine, or — as GM —
  // other players'). Public rendering below is untouched; ghosts are an
  // overlay computed purely from pending prevState + actions vs public.
  const ghostView = computeGhosts(summary.pieces, pendingEntries, username);
  const ghostsAt = (componentId, cell) =>
    ghostView.ghosts.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  const removedAt = (componentId, cell) =>
    ghostView.removed.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  const legend = $('#ghost-legend');
  const gl = ghostLegend(ghostView);
  legend.hidden = !gl.show;
  if (gl.show) legend.textContent = gl.text;

  // The builders in web/render.js draw everything below; this env wires
  // them to the live table (pick-up state, drop targets, server actions).
  const view = { piecesAt, ghostsAt, removedAt };
  const env = {
    isPicked,
    togglePick: (drag) => {
      pickedUp = isPicked(drag) ? null : drag;
      render();
    },
    wireDrop: addDropTarget,
    // Dropping a piece that came from a supply returns it (piece_removed).
    supplyDrop: (supply) => async (drag) => {
      if (drag.kind !== 'piece') return;
      const piece = summary.pieces[drag.pieceId];
      if (piece && piece.fromSupply === supply.id) {
        await sendAction('piece_removed', { pieceId: piece.id });
      } else {
        throw new Error('only pieces from this supply can be returned to it');
      }
    },
    gridDrop: (comp, idx) => (drag) => completeMove(drag, { component: comp.id, cell: idx }),
    zoneDrop: (comp, zone) => (drag, e) => {
      let to = { component: comp.id };
      if (e) {
        const rect = zone.getBoundingClientRect();
        to = {
          component: comp.id,
          x: Math.round(((e.clientX - rect.left) / rect.width) * 100) / 100,
          y: Math.round(((e.clientY - rect.top) / rect.height) * 100) / 100,
        };
      }
      return completeMove(drag, to);
    },
    claimSeat: (seat) => act(() => sendAction('seat_claimed', { seat: seat.id, username })),
    counterDelta: (counter, delta) =>
      act(() => sendAction('counter_changed', { counterId: counter.id, delta })),
    approve: (p) => act(() => approvePending(p.id)),
    reject: (p) => act(() => rejectPending(p.id)),
    // Board viewports: render.js draws the surface and controls from this
    // state; the pointer wiring happens in the mount pass below.
    boardTransform: (id) => boardState(id).t,
    zoomIn: (id) => zoomBoardBy(id, 1.25),
    zoomOut: (id) => zoomBoardBy(id, 1 / 1.25),
    zoomFit: (id) => {
      boardState(id).fitted = false;
      render();
    },
    wireViewport: () => {}, // wired in the mount pass, once measurable
  };

  // --- Board placement --------------------------------------------------------
  // Components a board claims (their `at` names it, or the only board)
  // render on its surface; everything else renders stacked, as before.
  const boards = byKind('board');
  const onBoard = new Set();
  for (const b of boards) {
    for (const comp of components) {
      if (placedOnBoard(comp, b)) onBoard.add(comp.id);
    }
  }

  // --- Supplies -------------------------------------------------------------
  const suppliesEl = $('#supplies');
  suppliesEl.innerHTML = '';
  for (const supply of byKind('supply')) {
    if (onBoard.has(supply.id)) continue; // placed supplies live on the board
    suppliesEl.appendChild(supplyRowEl(supply, env));
  }

  // --- Board components (boards, then unplaced grids and free zones) --------
  const compEl = $('#components');
  compEl.innerHTML = '';
  for (const b of boards) {
    compEl.appendChild(boardComponentEl(b, components, view, env));
  }
  for (const comp of components) {
    if (comp.kind === 'board' || onBoard.has(comp.id)) continue;
    if (comp.kind === 'grid') {
      compEl.appendChild(gridComponentEl(comp, view, env));
    } else if (comp.kind === 'zone') {
      compEl.appendChild(zoneComponentEl(comp, view, env));
    }
  }
  // Mount pass: now the viewports are in the document and measurable —
  // fit each board on first sight and wire its zoom/pan gestures.
  for (const vp of compEl.querySelectorAll('.board-viewport')) {
    const board = boards.find((b) => b.id === vp.dataset.boardId);
    const surface = vp.querySelector('.board-surface');
    if (board && surface) wireBoardViewport(vp, surface, board);
  }

  // --- Status ---------------------------------------------------------------
  $('#status').textContent = statusText(summary, username);

  // Passing the turn by hand is the GM's job on a GM table.
  $('#pass-turn').hidden = summary.gmMode && username !== summary.gmUsername;

  // Undo is the GM's alone on a GM table (the server refuses anyone else):
  // a player undoing would revert the GM's latest ruling — approval,
  // annotation, pass-play — and silently resurrect the previous marker.
  $('#undo-turn').hidden = summary.gmMode && username !== summary.gmUsername;

  // --- Seats ------------------------------------------------------------------
  const seatsEl = $('#seats');
  seatsEl.innerHTML = '';
  for (const seat of summary.seats) {
    seatsEl.appendChild(seatRowEl(seat, env));
  }

  // --- Markers ------------------------------------------------------------------
  $('#markers').innerHTML = markerRowsHtml(summary.markers);

  // --- Counters -------------------------------------------------------------------
  const counters = byKind('counter');
  $('#counters-block').hidden = counters.length === 0;
  const countersEl = $('#counters');
  countersEl.innerHTML = '';
  for (const counter of counters) {
    countersEl.appendChild(counterRowEl(counter, env));
  }

  // --- Game master block (GM-run tables only) -------------------------------------
  const gmBlock = $('#gm-block');
  gmBlock.hidden = !summary.gmMode;
  if (summary.gmMode) {
    const iAmGm = username === summary.gmUsername;
    $('#gm-info').textContent = gmInfoText(summary, username);
    $('#gm-brief-view').textContent = summary.brief || '';
    $('#gm-brief-view').hidden = !summary.brief;

    const list = $('#pending-list');
    list.innerHTML = '';
    if (pendingEntries.length === 0) {
      list.innerHTML = '<div class="hint">No turns waiting on the GM.</div>';
    }
    for (const p of pendingEntries) {
      list.appendChild(pendingEntryEl(p, iAmGm, env));
    }

    // Pass play: GM only, targets are the seated players.
    const passPlay = $('#pass-play');
    passPlay.hidden = !iAmGm;
    if (iAmGm) {
      const select = $('#pass-target');
      const previous = select.value;
      select.innerHTML = '';
      for (const seat of summary.seats) {
        if (!seat.username) continue;
        const opt = document.createElement('option');
        opt.value = seat.username;
        opt.textContent = `${seat.username} (seat ${seat.id})`;
        select.appendChild(opt);
      }
      if (previous && [...select.options].some((o) => o.value === previous)) {
        select.value = previous;
      }
    }
  }

  // --- Ledger (actions grouped under their turn entry) -----------------------------
  const ledgerEl = $('#ledger');
  ledgerEl.innerHTML = '';
  for (const entry of entries) {
    ledgerEl.appendChild(ledgerEntryEl(entry));
  }
  ledgerEl.scrollTop = ledgerEl.scrollHeight;
}

// Join automatically if the URL already names a table (shared link / refresh).
if (tableId) openTable(tableId);
