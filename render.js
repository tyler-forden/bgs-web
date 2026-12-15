// Board Game Sandbox — shared table-UI builders.
//
// Every visual piece of the table (pieces, supplies, the board, seats,
// markers, counters, pending turns, ledger entries) is built HERE, from
// plain data, so the live table (web/app.js) and the component gallery
// (web/gallery.html) render the exact same elements with the exact same
// classes — the gallery can never drift from the real thing, because it
// IS the real thing, fed fixture data instead of a live table.
//
// Interaction is injected through an `env` object of callbacks; every
// callback is optional and defaults to a no-op, so a read-only page can
// build display copies without wiring a single event to the server.
// app.js passes the real handlers (pick-up toggling, drop targets,
// seat claims, counter changes, GM approve/reject).
//
// Pure DOM building only — no fetch, no state of its own.

const NOOP = () => {};
const DEFAULT_ENV = {
  isPicked: () => false, // (drag) -> bool: is this piece/supply picked up?
  anyPicked: () => false, // () -> bool: is anything picked up right now?
  completeTapDrop: () => false, // (onDrop) -> bool: complete the in-hand
  //                             tap-to-drop through a drop target's handler
  togglePick: NOOP, //      (drag): a piece/supply was clicked
  wireDrop: NOOP, //        (el, onDrop): make el a drop target for drags
  gridDrop: () => null, //  (comp, idx) -> onDrop(drag, event) | null
  zoneDrop: () => null, //  (comp, zoneEl) -> onDrop(drag, event) | null
  supplyDrop: () => null, // (supply) -> onDrop(drag, event) | null
  claimSeat: NOOP, //       (seat)
  counterDelta: NOOP, //    (counter, delta)
  scorecardCellSet: NOOP, // (scorecard, rowId, seatId, text) — a cell's
  //                             text was committed (blur/Enter in the
  //                             input); app.js routes it as a movement
  rollDice: NOOP, //        (zoneComponent) — the Roll control a zone
  //                             shows while it holds dice; app.js wires
  //                             it to the server's roll operation
  approve: NOOP, //         (pendingEntry)
  reject: NOOP, //          (pendingEntry)
  boardTransform: () => null, // (boardId) -> { tx, ty, scale } | null
  zoomIn: NOOP, //          (boardId)
  zoomOut: NOOP, //         (boardId)
  zoomFit: NOOP, //         (boardId) — reset the view to fit the board
  wireViewport: NOOP, //    (viewportEl, surfaceEl, board) — wheel/pan/pinch
};

function envWith(env) {
  return { ...DEFAULT_ENV, ...(env || {}) };
}

const PALETTE = ['#b3261e', '#1565c0', '#2e7d32', '#6a1b9a', '#e65100', '#00838f', '#4e342e', '#37474f'];
// A prototype (or a spawned piece, which carries its prototype's fields)
// may DECLARE its colour in data (`color`). That declaration always wins —
// it is keyed to the individual prototype, so two pieces sharing a kind
// can be different colours. Only when nothing is declared do we fall back
// to the old deterministic hash of kind/label.
export function pieceColor(piece) {
  if (piece && typeof piece.color === 'string' && piece.color) return piece.color;
  const s = String((piece && (piece.kind || piece.label)) || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// Card-shaped data: a prototype/piece carrying a `cost` (an array of
// { gem, count, color, image } pips) and/or a numeric `points`, plus an
// optional `bonus` ({ gem, color, image }). These fields are DATA the
// setup declared — the renderer only draws them; nothing here interprets
// what a cost or a bonus means for any game.
export function isCardData(x) {
  return !!x && (x.cost != null || typeof x.points === 'number');
}

// Playing-card data: a prototype declaring a `rank` and a `suitGlyph`
// (plus a `suit` name and a declared colour — red for hearts/diamonds,
// black for spades/clubs, in the classic deck). This is the classic
// deck's asset shape: the face is drawn from the declarations — rank and
// suit glyph in the corners, the glyph large in the centre — the same
// "renderer draws declared data" rule as the development cards above,
// for a different card family. No game is named here; any config may
// deal from the classic deck (see setups/deck.mjs).
export function isPlayingCardData(x) {
  return !!x && typeof x.rank === 'string' && typeof x.suitGlyph === 'string';
}

// Die data: a prototype/piece declaring a LIST of faces (`faces: [...]`)
// is a die; the piece's `face` field is the index of the face currently
// up. A d6 declares [1, 2, 3, 4, 5, 6]; a custom die declares labels or
// face objects ({ label, value?, image? }) — the renderer draws whatever
// the current face declares, generically, with no notion of "sides"
// (these two helpers mirror shared/engine.js's isDiePiece /
// dieFaceLabel — the same parallel-copy arrangement as seatOfComponent).
export function isDieData(x) {
  return !!x && Array.isArray(x.faces) && x.faces.length > 0;
}

export function dieFaceLabel(face) {
  if (face == null) return '';
  if (typeof face === 'object') return String(face.label ?? face.value ?? '');
  return String(face);
}

// The face a die is currently showing (its declared `face` index,
// clamped to the first face when the data carries none — a supply's
// prototype template has no current face yet).
export function dieFaceOf(x) {
  if (!isDieData(x)) return null;
  const idx = Number.isInteger(x.face) && x.face >= 0 && x.face < x.faces.length ? x.face : 0;
  return x.faces[idx];
}

// The colour a card-shaped piece declares for itself, if any: its bonus
// colour (the one the card border already uses) or a top-level declared
// colour. This is the asset-definition rule for card faces: a prototype
// declares a colour, and the renderer derives the face's treatment from
// it — until the prototype declares an `image`, which replaces the
// generated look wholesale (see fillPiece).
export function cardColor(x) {
  if (!isCardData(x)) return null;
  if (x.bonus && typeof x.bonus.color === 'string' && x.bonus.color) return x.bonus.color;
  if (typeof x.color === 'string' && x.color) return x.color;
  return null;
}

// A pale wash of a declared colour: the hue kept at a low ratio against
// white, so a card face tinted with it reads as that colour at a glance
// while the card's dark text stays legible on top. Returns an rgb()
// string, or null for anything that isn't a #rrggbb colour.
export function lightTint(hex, ratio = 0.15) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const mix = (c) => Math.round(c + (255 - c) * (1 - ratio));
  return `rgb(${mix((n >> 16) & 255)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}

function pipEl(entry) {
  const pip = document.createElement('span');
  pip.className = 'pip';
  pip.title = entry.count > 1 ? `${entry.gem} × ${entry.count}` : String(entry.gem || '');
  if (entry.image) {
    const img = document.createElement('img');
    img.src = entry.image;
    img.alt = entry.gem || '';
    img.draggable = false;
    pip.appendChild(img);
    const badge = document.createElement('span');
    badge.className = 'pip-count';
    badge.textContent = entry.count;
    pip.appendChild(badge);
  } else {
    pip.style.background = entry.color || '#999';
    pip.textContent = entry.count;
  }
  return pip;
}

// Fill a piece element's inside from its data: a card face when the data
// is card-shaped, the declared image when there is one, else the label
// glyph as text (the original rendering).
// ---------------------------------------------------------------------------
// Seat-owned components — a component may declare which seat it belongs
// to, as config data: `seat: '<seatId>'` is the general declaration,
// and a private player area's `private: '<seatId>'` names its owning
// seat in exactly the same way (the engine's seatOfComponent is the
// same rule server-side). While that seat is CLAIMED, displays of the
// component's label put the claiming username where the seat's own
// name stood: "Player 1 — gem pool" reads "Janelle — gem pool", and a
// label naming the seat by id ("P1 Prestige") reads "Janelle
// Prestige". The stored label never changes — substitution happens at
// display time from the seats state, so a seat claimed mid-game
// renames its areas on the very next render, and an unclaimed seat
// keeps the generic "Player N" label. `seats` may be the summary's
// array or a seatId-keyed map; with no seats (or no claim) the label
// comes back verbatim.
// ---------------------------------------------------------------------------

export function seatOfComponent(comp) {
  if (!comp) return null;
  if (typeof comp.seat === 'string' && comp.seat) return comp.seat;
  if (typeof comp.private === 'string' && comp.private) return comp.private;
  return null;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function componentDisplayLabel(comp, seats) {
  const label = comp ? comp.label || comp.id : '';
  const seatId = seatOfComponent(comp);
  if (!seatId || !seats) return label;
  const seat = Array.isArray(seats) ? seats.find((s) => s && s.id === seatId) : seats[seatId];
  if (!seat || !seat.username) return label;
  if (seat.label && label.includes(seat.label)) {
    return label.split(seat.label).join(seat.username);
  }
  return label.replace(new RegExp(`\\b${escapeRegExp(seatId)}\\b`), seat.username);
}

// The title for a zone: its label (with the seat-name substitution
// above, when `seats` is given), plus — when the zone holds pieces
// this viewer may not see (hidden stubs, redacted server-side because
// they sit in another player's private area) — the count of what is
// there: "Player 2 — hand (7 cards)". You can always see HOW MANY
// cards are in someone's hand, never what they are.
export function zoneTitleText(comp, piecesHere, seats) {
  const base = componentDisplayLabel(comp, seats);
  const hidden = (piecesHere || []).filter((p) => p && p.hidden).length;
  if (!hidden) return base;
  return `${base} (${hidden} card${hidden === 1 ? '' : 's'})`;
}

export function fillPiece(el, x) {
  if (x && x.hidden) {
    // A face-down placeholder: the server redacted this piece for this
    // viewer (it sits in someone else's private area). Draw the generic
    // card back — the piece's identity is not in the data, by design.
    el.classList.add('card');
    el.classList.add('hidden-card');
    const frame = document.createElement('div');
    frame.className = 'back-frame';
    el.appendChild(frame);
    return;
  }
  if (isDieData(x)) {
    // A die shows the face currently up: its label, centred — or the
    // image the face declares, when it declares one. There is no
    // pip art and no per-die drawing: the face list is the whole
    // asset. A bare prototype (a supply's template) has no current
    // face yet and shows the die's own label instead ("D6").
    el.classList.add('die');
    const face = dieFaceOf(x);
    if (face && typeof face === 'object' && face.image) {
      const img = document.createElement('img');
      img.className = 'piece-img';
      img.src = face.image;
      img.alt = dieFaceLabel(face);
      img.draggable = false;
      el.appendChild(img);
      return;
    }
    const span = document.createElement('span');
    span.className = 'die-face';
    span.textContent = Number.isInteger(x.face) ? dieFaceLabel(face) : (x.label || dieFaceLabel(face));
    el.appendChild(span);
    return;
  }
  if (isPlayingCardData(x)) {
    el.classList.add('card');
    el.classList.add('playing-card');
    // Same precedence as every card face: a declared image is the face.
    if (x.image) {
      const img = document.createElement('img');
      img.className = 'piece-img';
      img.src = x.image;
      img.alt = x.label || '';
      img.draggable = false;
      el.appendChild(img);
      return;
    }
    // The declared-colour tint applies here too: a pale wash of the
    // card's own colour (soft rose for a red suit, soft grey for a
    // black one) behind the face.
    const tint = lightTint(typeof x.color === 'string' ? x.color : null);
    if (tint) el.style.setProperty('--card-tint', tint);
    if (x.color) el.style.color = x.color;
    const corner = (cls) => {
      const c = document.createElement('div');
      c.className = `pc-corner ${cls}`;
      const r = document.createElement('div');
      r.className = 'pc-rank';
      r.textContent = x.rank;
      const g = document.createElement('div');
      g.className = 'pc-suit';
      g.textContent = x.suitGlyph;
      c.append(r, g);
      return c;
    };
    el.appendChild(corner('tl'));
    const centre = document.createElement('div');
    centre.className = 'pc-centre';
    centre.textContent = x.suitGlyph;
    el.appendChild(centre);
    el.appendChild(corner('br'));
    return;
  }
  if (isCardData(x)) {
    el.classList.add('card');
    // A declared image asset is the card's face treatment: it replaces
    // the generated face (and the tint below) wholesale — a game defines
    // its assets by declaring an image, and the drawing here is only
    // the no-image default.
    if (x.image) {
      const img = document.createElement('img');
      img.className = 'piece-img';
      img.src = x.image;
      img.alt = x.label || '';
      img.draggable = false;
      el.appendChild(img);
      return;
    }
    // No image: the generated face, washed with a light tint of the
    // colour the card declares (cardColor — for Splendor, the bonus
    // colour its border already uses), so the colour reads at a glance
    // across the board. The tint rides in a CSS variable: .piece.card
    // paints it as the background, and state styles that restyle the
    // background (the ghost wash) still win the cascade as before.
    const tint = lightTint(cardColor(x));
    if (tint) el.style.setProperty('--card-tint', tint);
    const top = document.createElement('div');
    top.className = 'card-top';
    const points = document.createElement('span');
    points.className = 'card-points';
    points.textContent = typeof x.points === 'number' && x.points > 0 ? String(x.points) : '';
    top.appendChild(points);
    if (x.bonus) {
      if (x.bonus.image) {
        const img = document.createElement('img');
        img.className = 'card-bonus';
        img.src = x.bonus.image;
        img.alt = x.bonus.gem || '';
        img.title = x.bonus.gem ? `bonus: ${x.bonus.gem}` : 'bonus';
        img.draggable = false;
        top.appendChild(img);
      } else {
        const dot = document.createElement('span');
        dot.className = 'card-bonus-dot';
        dot.style.background = x.bonus.color || '#999';
        dot.title = x.bonus.gem ? `bonus: ${x.bonus.gem}` : 'bonus';
        top.appendChild(dot);
      }
    }
    el.appendChild(top);
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = x.label;
    el.appendChild(name);
    if (Array.isArray(x.cost) && x.cost.length) {
      const cost = document.createElement('div');
      cost.className = 'card-cost';
      for (const entry of x.cost) cost.appendChild(pipEl(entry));
      el.appendChild(cost);
    }
    return;
  }
  if (x && x.image) {
    const img = document.createElement('img');
    img.className = 'piece-img';
    img.src = x.image;
    img.alt = x.label || '';
    img.draggable = false;
    el.appendChild(img);
    return;
  }
  el.textContent = x ? x.label : '';
}

// ---------------------------------------------------------------------------
// Tap-to-drop routing. A drop target's own click handler only ever sees
// taps that land on the target element itself — but once a zone or cell
// holds pieces, a tap aimed at it usually lands on a PIECE inside it, and
// the piece's own click handler swallows the tap (it used to just switch
// the pick-up to that piece, so a filled area became almost impossible to
// drop into by tapping). So the builders register every drop target's
// handler here, and a tapped piece looks UP from itself for the nearest
// registered target: while something else is in hand, that tap completes
// the drop into the target — position-less, exactly like a tap on the
// target's empty area, so the piece arranges in the zone grid as usual.
// Tapping the in-hand piece itself never routes (it deselects instead,
// via togglePick), and a tap on a piece inside no drop target keeps the
// old behaviour of switching the pick-up to that piece. Generic: driven
// only by DOM containment, never by component or game.
// ---------------------------------------------------------------------------

const dropTargets = new WeakMap(); // element -> onDrop(drag, event)

export function registerDropTarget(el, onDrop) {
  if (el && typeof onDrop === 'function') dropTargets.set(el, onDrop);
}

// The drop handler of the nearest registered drop target at or above
// `el`, or null when the element sits inside no drop target.
export function dropTargetFor(el) {
  for (let node = el; node; node = node.parentElement) {
    const onDrop = dropTargets.get(node);
    if (onDrop) return onDrop;
  }
  return null;
}

// The click behaviour shared by table pieces and supply templates:
// route to the containing drop target while another piece is in hand,
// otherwise toggle the pick-up (which also deselects the in-hand piece
// when it is the one tapped).
function wirePieceTap(el, drag, e) {
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!e.isPicked(drag) && e.anyPicked()) {
      const onDrop = dropTargetFor(el);
      if (onDrop && e.completeTapDrop(onDrop)) return;
    }
    e.togglePick(drag);
  });
}

// A piece sitting on the table.
export function pieceEl(piece, env) {
  const e = envWith(env);
  const drag = { kind: 'piece', pieceId: piece.id };
  const el = document.createElement('div');
  el.className = 'piece' + (e.isPicked(drag) ? ' picked-up' : '');
  el.dataset.pieceId = piece.id; // turn playback finds pieces by id (web/playback.js)
  fillPiece(el, piece);
  el.style.borderColor =
    isCardData(piece) && piece.bonus && piece.bonus.color ? piece.bonus.color : pieceColor(piece);
  el.style.color = pieceColor(piece);
  el.title = piece.id;
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', JSON.stringify(drag));
    ev.dataTransfer.effectAllowed = 'move';
  });
  wirePieceTap(el, drag, e);
  return el;
}

// The draggable "template" piece shown in a supply: dragging it onto the
// table spawns a fresh piece from that supply. For a STACK supply (a deck)
// the template is the stack's display prototype — its back — drawn as a
// small card-shaped deck rather than a round token.
export function supplyPieceEl(supply, env) {
  const e = envWith(env);
  const drag = { kind: 'spawn', supplyId: supply.id };
  const el = document.createElement('div');
  el.className =
    'piece' + (Array.isArray(supply.pieces) ? ' deck' : '') + (e.isPicked(drag) ? ' picked-up' : '');
  fillPiece(el, supply.piece);
  el.style.borderColor = pieceColor(supply.piece);
  el.style.color = pieceColor(supply.piece);
  el.draggable = supply.remaining > 0;
  el.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', JSON.stringify(drag));
    ev.dataTransfer.effectAllowed = 'copy';
  });
  wirePieceTap(el, drag, e);
  return el;
}

// A ghost piece: a pending (unapproved) GM turn's piece, drawn translucent
// with a dashed outline over the public board. `removed` marks a piece the
// pending turn takes away; a ghost that isn't the viewer's own gets the
// GM tint (ghost-other).
export function ghostPieceEl(ghost, removed = false) {
  const piece = ghost.piece;
  const el = document.createElement('div');
  el.className =
    'piece ghost' +
    (removed ? ' ghost-removed' : '') +
    (ghost.own ? '' : ' ghost-other');
  el.dataset.pieceId = piece.id;
  fillPiece(el, piece);
  el.style.borderColor =
    isCardData(piece) && piece.bonus && piece.bonus.color ? piece.bonus.color : pieceColor(piece);
  el.style.color = pieceColor(piece);
  el.title = removed
    ? ghost.own
      ? 'Your pending turn removes this piece — waiting for the GM'
      : `${ghost.actor}'s pending turn removes this piece — waiting for GM approval`
    : ghost.own
      ? 'Your pending piece — waiting for the GM'
      : `${ghost.actor}'s pending piece — waiting for GM approval`;
  el.draggable = false;
  return el;
}

// The banner text shown when ghosts are on the board: { show, text }.
// Mine (a player looking at their own pending turn) reads differently
// from the GM's version (someone else's turn awaiting their approval).
export function ghostLegend(ghostView) {
  const hasGhosts = ghostView.ghosts.length > 0 || ghostView.removed.length > 0;
  if (!hasGhosts) return { show: false, text: '' };
  const mine = [...ghostView.ghosts, ...ghostView.removed].some((g) => g.own);
  return {
    show: true,
    text: mine
      ? '👻 Faded, dashed pieces are your own pending turn — only you and the GM can see them. They become real pieces if the GM approves your turn.'
      : '👻 Faded, dashed pieces are a player\'s pending turn waiting for your approval — the other players cannot see them.',
  };
}

// A supply row: label with the remaining count, plus the template piece
// while any remain. Dropping a piece that came from this supply onto the
// row returns it (env.supplyDrop decides).
export function supplyRowEl(supply, env) {
  const e = envWith(env);
  const row = document.createElement('div');
  row.className = 'supply';
  const label = document.createElement('span');
  label.className = 'supply-label';
  label.textContent = `${supply.label} — ${supply.remaining} left`;
  row.appendChild(label);
  if (supply.remaining > 0) row.appendChild(supplyPieceEl(supply, e));
  const onDrop = e.supplyDrop(supply);
  if (onDrop) {
    e.wireDrop(row, onDrop);
    registerDropTarget(row, onDrop);
  }
  return row;
}

// A board component (grid or free zone), title included. `view` supplies
// the pieces and ghosts to draw:
//   view.piecesAt(componentId, cell?)  — public pieces
//   view.ghostsAt(componentId, cell?)  — pending pieces to overlay
//   view.removedAt(componentId, cell?) — pending removals to overlay
// (cell omitted = the whole component, for zones.)
export function gridComponentEl(comp, view, env) {
  const e = envWith(env);
  const wrap = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'component-title';
  title.textContent = componentDisplayLabel(comp, view && view.seats);
  wrap.appendChild(title);
  const grid = document.createElement('div');
  grid.className = 'board';
  grid.style.gridTemplateColumns = `repeat(${comp.cols}, 1fr)`;
  for (let idx = 0; idx < comp.rows * comp.cols; idx++) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    for (const piece of view.piecesAt(comp.id, idx)) cell.appendChild(pieceEl(piece, e));
    for (const ghost of view.ghostsAt(comp.id, idx)) cell.appendChild(ghostPieceEl(ghost));
    for (const ghost of view.removedAt(comp.id, idx)) cell.appendChild(ghostPieceEl(ghost, true));
    const onDrop = e.gridDrop(comp, idx);
    if (onDrop) {
      e.wireDrop(cell, onDrop);
      registerDropTarget(cell, onDrop);
    }
    grid.appendChild(cell);
  }
  wrap.appendChild(grid);
  return wrap;
}

// ---------------------------------------------------------------------------
// Tight card zones — on a board, a zone that holds cards should not sprawl
// across its whole declared slot: the visible frame hugs the cards. The
// declared `at` rect stays the MAXIMUM the zone may occupy; the frame
// shrinks to fit the contents and never grows past it.
//
// "Holds cards" is generic and data-driven, never game-specific: a zone
// qualifies when the setup designates it (`holds: 'card'` in the config —
// how an empty card slot still knows what it is for) or when everything
// currently in it is card-shaped data (see isCardData). A zone holding
// anything else, and every zone off a board, renders exactly as before.
// ---------------------------------------------------------------------------

// Card geometry in px — mirrors .piece.card in style.css.
export const CARD_W = 86;
export const CARD_H = 116;
export const CARD_GAP = 6; // gap between cards at full spread
export const CARD_PAD = 6; // frame padding inside a tight zone
export const CARD_MIN_STEP = 14; // narrowest fan step before cards clip

export function isCardZone(comp, items) {
  if (comp && comp.holds === 'card') return true;
  return items.length > 0 && items.every((x) => isCardData(x));
}

// The tight frame for `count` cards within `maxW` px (Infinity = unbounded):
// one row, cards side by side while they fit; when they don't, the row
// fans — each card offset by a shrinking step so the whole row stays
// inside the frame, down to CARD_MIN_STEP (past that, cards clip inside a
// max-width frame). An empty zone frames exactly one card: the drop
// target. Height is always one card plus padding.
export function tightCardLayout(count, maxW) {
  const n = Math.max(1, count);
  const limit = Number.isFinite(maxW) && maxW > 0 ? maxW : Infinity;
  const inner = Math.max(CARD_W, limit - CARD_PAD * 2);
  let step = CARD_W + CARD_GAP;
  if (n > 1 && CARD_W + (n - 1) * step > inner) {
    step = Math.max(CARD_MIN_STEP, Math.floor((inner - CARD_W) / (n - 1)));
  }
  const width = Math.min(limit, CARD_PAD * 2 + CARD_W + (n - 1) * step);
  return { count: n, step, width, height: CARD_PAD * 2 + CARD_H };
}

// A piece sits at a placed spot in a zone only when its location carries
// BOTH in-zone fractions. A location naming just the component (or a lone
// fraction) is a piece that arrived without a spot — a tap-to-place drop,
// or a token taken into a pool.
export function hasZonePosition(piece) {
  const loc = (piece && piece.location) || {};
  return typeof loc.x === 'number' && typeof loc.y === 'number';
}

// ---------------------------------------------------------------------------
// Zone sort order — a zone may DECLARE how its pieces line up, as config
// data: `sort: [keySpec, ...]`, an ordered list of keys read from each
// piece's own data. A keySpec is either a field path ('points',
// 'bonus.gem', 'suitOrder' — dotted paths read nested data) whose values
// compare naturally (numbers numerically, strings lexically), or
// { key, order: [...] } declaring the canonical order of that key's
// values when the raw values carry none (a colour's place among colours,
// say). Where a value's canonical order is numeric it can ride on the
// piece itself instead — the classic deck's prototypes declare
// `suitOrder` / `rankOrder` for exactly this. Both forms are plain data;
// the comparator below is the only machinery, and it knows no game.
//
// Sorting is DISPLAY arrangement only: it never rewrites stored state and
// never generates a movement. It applies where a zone arranges pieces —
// the auto-arrangement grid and the tight-card fan — and a piece with an
// explicit in-zone position is exempt in the grid, exactly as it is from
// auto-arrangement itself. Pieces missing a key settle AFTER pieces that
// carry it; equal keys keep their arrival order (the sort is stable), so
// an unsorted-by-that-key pile stays as it landed.
// ---------------------------------------------------------------------------

export function sortValueAt(piece, path) {
  let v = piece;
  for (const part of String(path).split('.')) {
    if (v == null || typeof v !== 'object') return undefined;
    v = v[part];
  }
  return v;
}

function compareSortValues(a, b, order) {
  if (order) {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1; // unlisted values settle after listed ones
      if (ib === -1) return -1;
      if (ia !== ib) return ia - ib;
      return 0;
    }
    // Neither value is listed: fall through to the natural compare.
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function compareBySort(a, b, spec) {
  for (const keySpec of spec || []) {
    const key = typeof keySpec === 'string' ? keySpec : keySpec && keySpec.key;
    if (!key) continue;
    const order = typeof keySpec === 'object' && keySpec ? keySpec.order : null;
    const va = sortValueAt(a, key);
    const vb = sortValueAt(b, key);
    if (va == null && vb == null) continue;
    if (va == null) return 1; // a piece missing the key settles last
    if (vb == null) return -1;
    const c = compareSortValues(va, vb, order);
    if (c !== 0) return c;
  }
  return 0;
}

// The pieces in their zone's declared sort order — a NEW array; the
// input (live state order) is never mutated. With no declaration the
// pieces come back in their given order.
export function sortedPieces(pieces, spec) {
  if (!Array.isArray(spec) || spec.length === 0) return [...pieces];
  return pieces
    .map((piece, i) => ({ piece, i }))
    .sort((x, y) => compareBySort(x.piece, y.piece, spec) || x.i - y.i)
    .map(({ piece }) => piece);
}

// The Roll control: any zone that currently holds at least one die
// offers to roll them all (the dice-cup pattern — a cup is an ordinary
// zone; setups declare the zone, this control is what rolling means) —
// UNLESS the zone declares `roll: false`: it offers no roll at all,
// however many dice it holds (a held-dice zone: the keepers sit there
// and must never be re-rollable in place). The servers refuse such a
// roll too; this is the control's half of the same declaration.
// The control itself only reports the zone through env.rollDice; the
// roll is the server's (app.js posts it, the engine generates the
// results), so the button can never influence a face. Ghost pieces do
// not count — only real dice standing in the zone are rolled.
//
// The button lives in the zone's HEADER (the title row), in the
// layout flow — never as a floating overlay over the zone. It used to
// be pinned, position:absolute, to the wrap's top-right corner, right
// where a player's taps land when they handle the dice; on Tyler's
// table (15 Dec 2026) two of his three rolls in a turn were accidental
// presses of it while he was trying to MOVE dice. In the header flow
// the button occupies its own space above the play area, so a tap
// aimed at a piece can never land on it.
function addRollControl(header, comp, pieces, e) {
  if (comp.roll === false) return; // the zone declares it offers no roll
  const dice = pieces.filter(isDieData);
  if (!dice.length) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'roll-dice-btn';
  btn.textContent = `Roll ${dice.length} ${dice.length === 1 ? 'die' : 'dice'}`;
  btn.title = 'Roll every die in this zone — the server generates the results';
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    e.rollDice(comp);
  });
  header.appendChild(btn);
}

export function zoneComponentEl(comp, view, env, opts) {
  const e = envWith(env);
  const wrap = document.createElement('div');
  wrap.className = 'zone-wrap';
  const title = document.createElement('div');
  title.className = 'component-title';
  wrap.appendChild(title);
  const zone = document.createElement('div');
  zone.className = 'zone';
  const pieces = view.piecesAt(comp.id);
  title.textContent = zoneTitleText(comp, pieces, view && view.seats);
  const ghosts = view.ghostsAt(comp.id);
  const removed = view.removedAt(comp.id);
  const allItems = [...pieces, ...ghosts.map((g) => g.piece), ...removed.map((g) => g.piece)];
  if (opts && opts.slot && isCardZone(comp, allItems)) {
    // Tight card frame (board only): cards line up in one neat row/fan at
    // card size inside the declared slot, instead of spreading by their
    // stored fractions across the whole rect. Removed ghosts overlay the
    // piece they take away; other ghosts extend the row.
    zone.classList.add('zone-tight');
    const layout = tightCardLayout(pieces.length + ghosts.length, opts.slot.w);
    zone.style.width = `${layout.width}px`;
    zone.style.height = `${layout.height}px`;
    const place = (el, idx) => {
      el.style.left = `${CARD_PAD + idx * layout.step}px`;
      el.style.top = `${CARD_PAD}px`;
      zone.appendChild(el);
    };
    // A zone declaring a sort order fans its cards in that order (the
    // fan already re-lays every card by index — positions are not read
    // here); ghosts still extend the row after the real cards.
    const fanned = sortedPieces(pieces, comp.sort);
    const indexById = new Map(fanned.map((p, i) => [p.id, i]));
    fanned.forEach((piece, i) => place(pieceEl(piece, e), i));
    let next = pieces.length;
    for (const ghost of ghosts) place(ghostPieceEl(ghost), next++);
    for (const ghost of removed) {
      place(ghostPieceEl(ghost, true), indexById.has(ghost.piece.id) ? indexById.get(ghost.piece.id) : next++);
    }
    const onDrop = e.zoneDrop(comp, zone);
    if (onDrop) {
      e.wireDrop(zone, onDrop);
      registerDropTarget(zone, onDrop);
    }
    wrap.appendChild(zone);
    addRollControl(title, comp, pieces, e);
    return wrap;
  }
  // Pieces carrying their own in-zone position keep it exactly — dealt
  // cards and nobles are spread this way, and a piece dropped at a chosen
  // spot stays there. Everything else — pieces that arrived without a
  // spot — flows into a wrapping grid inside the zone (the .zone-grid
  // element; style.css gives it flex rows that wrap within the zone), so
  // a handful of pieces reads as a neat arrangement instead of a pile on
  // one fallback spot. Ghosts of pending GM turns follow the same rule,
  // so a pending take into a pool previews in the grid where approval
  // would leave it. Generic: driven only by whether a position is
  // present, never by component or game.
  const flow = [];
  const placeAbsolute = (el, piece) => {
    el.style.left = `${Math.min(0.92, piece.location.x) * 100}%`;
    el.style.top = `${Math.min(0.8, piece.location.y) * 100}%`;
    zone.appendChild(el);
  };
  // Positioned pieces keep their spots (exempt from sorting, as from
  // auto-arrangement); the pieces that flow into the grid line up in the
  // zone's declared sort order when it declares one.
  const unpositioned = [];
  pieces.forEach((piece) => {
    if (hasZonePosition(piece)) placeAbsolute(pieceEl(piece, e), piece);
    else unpositioned.push(piece);
  });
  for (const piece of sortedPieces(unpositioned, comp.sort)) flow.push(pieceEl(piece, e));
  const zoneGhosts = [
    ...ghosts.map((g) => ({ ghost: g, removed: false })),
    ...removed.map((g) => ({ ghost: g, removed: true })),
  ];
  zoneGhosts.forEach(({ ghost, removed: wasRemoved }) => {
    const el = ghostPieceEl(ghost, wasRemoved);
    if (hasZonePosition(ghost.piece)) placeAbsolute(el, ghost.piece);
    else flow.push(el);
  });
  if (flow.length) {
    const grid = document.createElement('div');
    grid.className = 'zone-grid';
    for (const el of flow) grid.appendChild(el);
    zone.appendChild(grid);
  }
  const onDrop = e.zoneDrop(comp, zone);
  if (onDrop) {
    e.wireDrop(zone, onDrop);
    registerDropTarget(zone, onDrop);
  }
  wrap.appendChild(zone);
  addRollControl(title, comp, pieces, e);
  return wrap;
}

// ---------------------------------------------------------------------------
// Board canvas — a `board` component is a surface other components are
// PLACED on. Placement is pure config data: a placed component carries
// `at: { x, y, w, h }` in board units (plus an optional `at.board` naming
// the board when a setup has more than one). Nothing here interprets the
// geometry for any game — the board only decides where the existing
// component elements are drawn, inside a viewport the reader can zoom
// and pan (the interaction itself is wired through env by app.js).
// ---------------------------------------------------------------------------

// Pixels per board unit at scale 1.
export const BOARD_UNIT = 48;

// Is this component placed on this board? Counters never sit on a board
// (they belong to the side panel), and a component with no usable `at`
// is unplaced — it renders in the stacked list exactly as before.
export function placedOnBoard(comp, board) {
  if (!comp || !board || comp.id === board.id) return false;
  if (comp.kind === 'board' || comp.kind === 'counter') return false;
  const at = comp.at;
  if (!at || typeof at !== 'object') return false;
  if (at.board != null && at.board !== board.id) return false;
  return [at.x, at.y, at.w, at.h].every((n) => typeof n === 'number' && Number.isFinite(n));
}

// The builder for one board-placeable component, by kind. (Boards and
// counters are never children of a board.) `opts` carries board context
// (the slot's pixel size) for builders that adapt to their slot.
export function componentEl(comp, view, env, opts) {
  if (comp.kind === 'grid') return gridComponentEl(comp, view, env);
  if (comp.kind === 'zone') return zoneComponentEl(comp, view, env, opts);
  if (comp.kind === 'supply') return supplyRowEl(comp, env);
  if (comp.kind === 'scorecard') return scorecardEl(comp, view, env);
  return null;
}

// A board surface inside its zoom/pan viewport: the placed components as
// absolutely-positioned slots over a surface of width×height board units,
// plus the zoom controls. The transform comes from env.boardTransform
// (app.js owns the live zoom/pan state and the pointer wiring); with no
// env the board renders at scale 1, top-left — the gallery's view.
export function boardComponentEl(board, components, view, env) {
  const e = envWith(env);
  const viewport = document.createElement('div');
  viewport.className = 'board-viewport';
  viewport.dataset.boardId = board.id;

  const controls = document.createElement('div');
  controls.className = 'board-controls';
  const out = document.createElement('button');
  out.className = 'board-zoom-out';
  out.textContent = '−';
  out.title = 'Zoom out';
  out.addEventListener('click', () => e.zoomOut(board.id));
  const level = document.createElement('span');
  level.className = 'board-zoom-level';
  const fit = document.createElement('button');
  fit.className = 'board-zoom-fit';
  fit.textContent = 'Fit';
  fit.title = 'Fit the whole board in view';
  fit.addEventListener('click', () => e.zoomFit(board.id));
  const into = document.createElement('button');
  into.className = 'board-zoom-in';
  into.textContent = '+';
  into.title = 'Zoom in';
  into.addEventListener('click', () => e.zoomIn(board.id));
  controls.append(out, level, fit, into);
  viewport.appendChild(controls);

  const surface = document.createElement('div');
  surface.className = 'board-surface';
  surface.style.width = `${board.width * BOARD_UNIT}px`;
  surface.style.height = `${board.height * BOARD_UNIT}px`;
  const t = e.boardTransform(board.id);
  if (t) {
    surface.style.transform = `translate(${t.tx}px, ${t.ty}px) scale(${t.scale})`;
    level.textContent = `${Math.round(t.scale * 100)}%`;
  } else {
    level.textContent = '100%';
  }
  for (const comp of components) {
    if (!placedOnBoard(comp, board)) continue;
    // The slot's inner pixel size (the slot element pads by 3px a side) —
    // the maximum a slot-hugging frame (tight card zones) may occupy.
    const child = componentEl(comp, view, e, {
      slot: { w: comp.at.w * BOARD_UNIT - 6, h: comp.at.h * BOARD_UNIT - 6 },
    });
    if (!child) continue;
    const slot = document.createElement('div');
    slot.className = 'board-slot';
    slot.dataset.componentId = comp.id;
    slot.style.left = `${(comp.at.x / board.width) * 100}%`;
    slot.style.top = `${(comp.at.y / board.height) * 100}%`;
    slot.style.width = `${(comp.at.w / board.width) * 100}%`;
    slot.style.height = `${(comp.at.h / board.height) * 100}%`;
    slot.appendChild(child);
    surface.appendChild(slot);
  }
  viewport.appendChild(surface);
  e.wireViewport(viewport, surface, board);
  return viewport;
}

// The one-line table status: setup, action/turn counts, open turn, turn
// marker, GM mode, and the viewer's own pending-turn state.
export function statusText(summary, username) {
  const open = summary.ledger.openEntry;
  const turnMarker = summary.markers.current_turn;
  const myPending = summary.pending.find((p) => p.actor === username && p.status === 'pending');
  return (
    `${summary.setupName} · ${summary.ledger.actionCount} actions in ${summary.ledger.entryCount} turns` +
    (open ? ` · open turn: ${open.actor}` : ' · no open turn') +
    (turnMarker ? ` · turn marker: ${turnMarker}` : '') +
    (summary.gmMode ? ` · GM-run table (GM: ${summary.gmUsername})` : '') +
    (myPending
      ? myPending.open
        ? ' · your turn is with you — End turn submits it to the GM'
        : ' · your turn is waiting for GM approval'
      : '')
  );
}

// A seat row: the seat, who holds it (or "empty"), and the claim button
// while it is unclaimed.
export function seatRowEl(seat, env) {
  const e = envWith(env);
  const row = document.createElement('div');
  row.className = 'seat-row';
  const left = document.createElement('span');
  left.innerHTML =
    `<strong>${seat.id}</strong> ${seat.label} — ` +
    (seat.username ? seat.username : '<em>empty</em>');
  row.appendChild(left);
  if (!seat.username) {
    const btn = document.createElement('button');
    btn.textContent = `Claim seat ${seat.id}`;
    btn.addEventListener('click', () => e.claimSeat(seat));
    row.appendChild(btn);
  }
  return row;
}

// The markers block as an HTML string (the panel sets it via innerHTML):
// one row per marker, or the "No markers set" placeholder.
export function markerRowsHtml(markers) {
  const markerKeys = Object.keys(markers);
  return markerKeys.length
    ? markerKeys
        .map((k) => `<div class="marker-row"><span>${k}</span><strong>${JSON.stringify(markers[k])}</strong></div>`)
        .join('')
    : '<div class="marker-row"><em>No markers set</em></div>';
}

// A resource counter row: label, − button, value, + button. The label
// takes the seat-name substitution when the caller passes the seats
// (a seat-owned counter reads "Janelle Prestige" once Janelle sits).
export function counterRowEl(counter, env, seats) {
  const e = envWith(env);
  const row = document.createElement('div');
  row.className = 'counter-row';
  row.dataset.counterId = counter.id; // turn playback ticks this row's value (web/playback.js)
  const label = document.createElement('span');
  label.textContent = componentDisplayLabel(counter, seats);
  const minus = document.createElement('button');
  minus.textContent = '−';
  minus.addEventListener('click', () => e.counterDelta(counter, -1));
  const value = document.createElement('strong');
  value.className = 'counter-value';
  value.textContent = counter.value;
  const plus = document.createElement('button');
  plus.textContent = '+';
  plus.addEventListener('click', () => e.counterDelta(counter, 1));
  row.append(label, minus, value, plus);
  return row;
}

// ---------------------------------------------------------------------------
// Scorecard — a grid of fillable text cells: rows down the left (the
// component's declared `rows`), one column per SEAT across the top
// (headers take the seat-name rule: a claimed seat shows its username,
// an unclaimed one its "Player N" label). Cells hold free text, edited
// in place and committed on blur/Enter through env.scorecardCellSet —
// which the live table routes as a scorecard_cell_set movement, so an
// edit is a ledger fact like any other movement, never a local-only
// display tweak. A row may declare a `hint` — a short explanation of
// what the row scores — rendered quietly under its label; a row
// without one renders exactly as it always has. A SUM row is not editable: its value is computed here,
// at display time, from the numeric fillable cells above it in the
// same column — the state stores no totals, ever.
// ---------------------------------------------------------------------------

// The number a cell's text names, for summing: the parsed number, or 0
// for blank / non-numeric text ("—", "used", a note).
export function scorecardCellNumber(text) {
  if (typeof text !== 'string') return 0;
  const t = text.trim();
  if (!t) return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
}

// The value a sum row shows for one seat's column: the numeric fillable
// cells ABOVE that row in the same column, added up. (Fillable rows
// below the sum row never count toward it, and other sum rows are not
// fillable — they contribute nothing.)
export function scorecardSum(comp, sumRowId, seatId) {
  let total = 0;
  for (const row of (comp && comp.rows) || []) {
    if (row.id === sumRowId) break;
    if (row.sum === true) continue;
    const cell = comp.cells && comp.cells[row.id] ? comp.cells[row.id][seatId] : undefined;
    total += scorecardCellNumber(cell);
  }
  return total;
}

// A sum's display text: whole numbers plain, fractions trimmed to at
// most two decimals (scores are integers in practice; the text is free,
// so a "2.5" cell can exist and the sum should still read cleanly).
export function scorecardSumText(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export function scorecardEl(comp, view, env) {
  const e = envWith(env);
  const seats = (view && view.seats) || [];
  const wrap = document.createElement('div');
  wrap.className = 'scorecard-wrap';
  const title = document.createElement('div');
  title.className = 'component-title';
  title.textContent = componentDisplayLabel(comp, seats);
  wrap.appendChild(title);
  const table = document.createElement('table');
  table.className = 'scorecard';
  table.dataset.scorecardId = comp.id; // turn playback finds the card by id
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'scorecard-corner';
  headRow.appendChild(corner);
  for (const seat of seats) {
    const th = document.createElement('th');
    th.className = 'scorecard-seat';
    th.textContent = seat.username || seat.label || seat.id;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const row of comp.rows || []) {
    const tr = document.createElement('tr');
    if (row.sum === true) tr.className = 'scorecard-sum-row';
    const th = document.createElement('th');
    th.className = 'scorecard-row-label';
    if (typeof row.hint === 'string' && row.hint) {
      const name = document.createElement('span');
      name.className = 'scorecard-row-name';
      name.textContent = row.label;
      th.appendChild(name);
      const hint = document.createElement('div');
      hint.className = 'scorecard-row-hint';
      hint.textContent = row.hint;
      th.appendChild(hint);
    } else {
      th.textContent = row.label;
    }
    tr.appendChild(th);
    for (const seat of seats) {
      const td = document.createElement('td');
      td.dataset.cellKey = `${comp.id}:${row.id}:${seat.id}`;
      if (row.sum === true) {
        td.className = 'scorecard-sum';
        td.textContent = scorecardSumText(scorecardSum(comp, row.id, seat.id));
      } else {
        const value =
          comp.cells && comp.cells[row.id] && typeof comp.cells[row.id][seat.id] === 'string'
            ? comp.cells[row.id][seat.id]
            : '';
        const input = document.createElement('input');
        input.className = 'scorecard-cell';
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = 'off';
        input.value = value;
        input.dataset.scorecardId = comp.id;
        input.dataset.row = row.id;
        input.dataset.seat = seat.id;
        input.setAttribute('aria-label', `${row.label} — ${seat.username || seat.label || seat.id}`);
        // Commit on change (blur, or Enter which blurs): only a real
        // change becomes a movement — tabbing through the card is free.
        input.addEventListener('change', () => {
          if (input.value !== value) e.scorecardCellSet(comp, row.id, seat.id, input.value);
        });
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && input.blur) input.blur();
        });
        td.appendChild(input);
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

// The GM panel's first line: who the GM is, from the viewer's side.
export function gmInfoText(summary, username) {
  return username === summary.gmUsername
    ? 'You are the GM of this table.'
    : `GM: ${summary.gmUsername} — your turns wait for the GM's approval before other players see them.`;
}

// One pending (or rejected) turn in the GM panel: whose turn, its state,
// its movements, the GM's rejection reason when rejected, and — for the
// GM only — the Approve / Reject buttons on a turn still waiting.
export function pendingEntryEl(p, iAmGm, env) {
  const e = envWith(env);
  const block = document.createElement('div');
  block.className = 'entry pending-entry' + (p.status === 'rejected' ? ' rejected' : '');
  const head = document.createElement('div');
  head.className = 'entry-head';
  head.textContent =
    `${p.actor}'s turn — ` +
    (p.status === 'rejected'
      ? 'rejected by the GM'
      : p.open
        ? 'being written…'
        : 'waiting for GM approval');
  block.appendChild(head);
  const ul = document.createElement('ul');
  ul.className = 'log';
  for (const a of p.actions) {
    const li = document.createElement('li');
    if (a.type === 'annotation') li.className = 'annotation';
    li.textContent = a.text || a.type;
    ul.appendChild(li);
  }
  block.appendChild(ul);
  if (p.status === 'rejected' && p.rejection) {
    const note = document.createElement('div');
    note.className = 'rejection-note';
    note.textContent = `GM: ${p.rejection.text}`;
    block.appendChild(note);
  }
  if (iAmGm && p.status === 'pending') {
    const row = document.createElement('div');
    row.className = 'actions';
    const approveBtn = document.createElement('button');
    approveBtn.textContent = 'Approve';
    approveBtn.addEventListener('click', () => e.approve(p));
    const rejectBtn = document.createElement('button');
    rejectBtn.textContent = 'Reject';
    rejectBtn.addEventListener('click', () => e.reject(p));
    row.append(approveBtn, rejectBtn);
    block.appendChild(row);
  }
  return block;
}

// One ledger entry: a turn's header (turn number, player, GM-approved
// stamp, action count — or "Table admin" for seat-claim entries) and its
// actions, annotations in italic purple.
export function ledgerEntryEl(entry) {
  const block = document.createElement('div');
  block.className = 'entry' + (entry.open ? ' open' : '') + (entry.admin ? ' admin' : '');
  const head = document.createElement('div');
  head.className = 'entry-head';
  head.textContent = entry.admin
    ? `Table admin — ${entry.actor}`
    : `Turn ${entry.seq + 1} — ${entry.actor}` +
      (entry.open ? ' · open' : '') +
      (entry.approvedFrom ? ' · GM-approved' : '') +
      ` · ${entry.actions.length} action${entry.actions.length === 1 ? '' : 's'}`;
  block.appendChild(head);
  const ul = document.createElement('ul');
  ul.className = 'log';
  for (const a of entry.actions) {
    const li = document.createElement('li');
    if (a.type === 'annotation') li.className = 'annotation';
    li.innerHTML = `<span class="seq">#${a.seq}</span>`;
    li.appendChild(document.createTextNode(a.text || a.type));
    ul.appendChild(li);
  }
  block.appendChild(ul);
  return block;
}
