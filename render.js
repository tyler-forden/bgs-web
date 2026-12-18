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

import { entryTimeLabel } from './timefmt.js';

const NOOP = () => {};
const DEFAULT_ENV = {
  isPicked: () => false, // (drag) -> bool: is this piece/supply picked up?
  anyPicked: () => false, // () -> bool: is anything picked up right now?
  completeTapDrop: () => false, // (onDrop) -> bool: complete the in-hand
  //                             tap-to-drop through a drop target's handler
  togglePick: NOOP, //      (drag): a piece/supply was clicked
  dragStarted: NOOP, //     (drag): an HTML5 drag of this piece/template
  //                             has begun — app.js tracks it so drop
  //                             targets can judge the drag mid-flight
  //                             (the dataTransfer payload itself is
  //                             unreadable until the drop lands)
  dragEnded: NOOP, //       (): the in-flight drag ended (drop or cancel)
  wireDrop: NOOP, //        (el, onDrop): make el a drop target for drags
  gridDrop: () => null, //  (comp, idx) -> onDrop(drag, event) | null
  zoneDrop: () => null, //  (comp, zoneEl) -> onDrop(drag, event) | null
  supplyDrop: () => null, // (supply) -> onDrop(drag, event) | null
  claimSeat: NOOP, //       (seat)
  counterDelta: NOOP, //    (counter, delta)
  scorecardCellSet: NOOP, // (scorecard, rowId, seatId, text) — a cell's
  //                             text was committed (blur/Enter in the
  //                             input); app.js routes it as a movement
  scorecardOpen: () => true, // (scorecard) -> bool: whether the card's
  //                             body starts open under its header. The
  //                             live table owns the viewer's choice
  //                             (app.js); a read-only env gets the
  //                             default — open, as cards have always
  //                             rendered.
  scorecardFoldToggled: NOOP, // (scorecard, open): the card's header
  //                             was tapped and the builder flipped it;
  //                             app.js records the choice so a
  //                             re-render keeps it.
  rollDice: NOOP, //        (zoneComponent) — the Roll control a zone
  //                             shows while it holds dice; app.js wires
  //                             it to the server's roll operation
  rollAllowed: () => true, // (zoneComponent) -> bool: may the VIEWER
  //                             roll this zone's dice? The client mirror
  //                             of the zone's `rollBy` capability (the
  //                             engine enforces it in the roll
  //                             operations); app.js computes it from the
  //                             table's seats/GM, read-only envs leave
  //                             the default — every control drawn.
  pieceActions: () => [], //  (piece) -> [{ id, icon, label }]: the
  //                             contextual actions the piece toolbar
  //                             offers for this piece (rotate/flip from
  //                             its declared capabilities, a tray die's
  //                             reroll) — app.js computes them; an env
  //                             that computes none gets no toolbar.
  selectedPieceId: () => null, // () -> pieceId|null: the piece whose
  //                             toolbar is currently open.
  togglePieceSelection: NOOP, // (piece): a piece WITH toolbar actions
  //                             was tapped — select/deselect it (its
  //                             toolbar opens/closes) instead of the
  //                             pick-up a plain piece gets. A selected
  //                             piece is the tap-move source for a
  //                             tap on a drop target's own surface
  //                             (app.js's addDropTarget).
  runPieceAction: NOOP, //    (piece, actionId): a toolbar button was
  //                             pressed; app.js routes it (orientation
  //                             movements through the draft/optimistic
  //                             path, a reroll through the roll op).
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

// ---------------------------------------------------------------------------
// Pool colour — a supply or zone may DECLARE the colour it stands for
// (`color` on the component itself, and nowhere else). The rendered
// pool then shades itself with a light tint of that colour and
// outlines itself in the full colour, so the pool reads as that
// colour even while it stands EMPTY — an empty pool with no pieces in
// it still has to say which colour it is. The declaration is the ONLY
// input (Tyler, 16 Dec 2026: the colour programming must not try to
// be smart — no inferring a pool's colour from its prototype or its
// contents): a component with no declared colour gets NO tint, and
// this is deliberately NOT the pieceColor hash fallback either — an
// undeclared pool gets no tint, never a guessed one.
// ---------------------------------------------------------------------------
export function poolColorOf(comp) {
  if (!comp) return null;
  if (typeof comp.color === 'string' && comp.color) return comp.color;
  return null;
}

// Stamp the pool tint onto a rendered supply/zone element: the
// `pool-tinted` class plus the two custom properties the CSS reads
// (--pool-color for the outline, --pool-tint for the background wash).
function applyPoolTint(el, comp) {
  const color = poolColorOf(comp);
  if (!color) return;
  const tint = lightTint(color);
  if (!tint) return;
  el.classList.add('pool-tinted');
  el.style.setProperty('--pool-color', color);
  el.style.setProperty('--pool-tint', tint);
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

// The art a piece currently shows: its declared `image` — or, while
// the piece is FLIPPED and its prototype declared a `flipImage`, the
// flipped side's asset (a card's back, a tile's mirror drawing). With
// no flipImage declared, a flipped piece keeps its base art and the
// orientation wrapper mirrors it at render (see applyOrientation).
function imageOf(x) {
  if (x && x.flipped === true && typeof x.flipImage === 'string' && x.flipImage) {
    return x.flipImage;
  }
  return x ? x.image : null;
}

// Fill a piece element's inside from its data: a card face when the data
// is card-shaped, the declared image when there is one, else the label
// glyph as text (the original rendering).
// ---------------------------------------------------------------------------
// Display names — a component may declare a friendly DISPLAY name
// (`displayName`), separate from its underlying label: wherever a
// label is shown, the display name is what shows ("Player 1 — Diamond
// pool" displays as "Diamonds"). The underlying label never changes
// and stays the component's name everywhere internal — ids, generated
// action text, the GM's reading — and the display name is used
// verbatim: it is a complete friendly name, so no seat substitution
// runs inside it. A component with no displayName shows its label,
// with the seat substitution below.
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
  if (comp && typeof comp.displayName === 'string' && comp.displayName) return comp.displayName;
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
  // A declared shape (the engine validates it: "square" is the only
  // one) — a square piece is a TILE: sharp corners, no token border,
  // its art filling it edge to edge, sized by the space it sits in.
  // Undeclared, a piece is the round token it has always been.
  if (x && x.shape === 'square') el.classList.add('square');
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
    // the no-image default. While flipped, the flipped side's asset
    // (imageOf) is the face.
    const cardImg = imageOf(x);
    if (cardImg) {
      const img = document.createElement('img');
      img.className = 'piece-img';
      img.src = cardImg;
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
  const plainImg = imageOf(x);
  if (plainImg) {
    const img = document.createElement('img');
    img.className = 'piece-img';
    img.src = plainImg;
    img.alt = x.label || '';
    img.draggable = false;
    el.appendChild(img);
    return;
  }
  el.textContent = x ? x.label : '';
}

// ---------------------------------------------------------------------------
// Orientation — a piece whose prototype declared `rotate` / `flip`
// carries `facing` (quarter turns, clockwise) and `flipped` in state
// (normalised at spawn by the engine). The render is a pure function
// of those two fields: the piece's filled contents move into an inner
// wrapper turned by the facing, and mirrored when the piece is flipped
// WITHOUT a declared flipImage (a declared flipImage is drawn as the
// art instead — see imageOf — and is never mirrored on top of itself).
// The wrapper keeps the orientation off the piece element itself, so
// the FLIP move animation and playback transforms (which write the
// element's own transform) never fight it. Pieces with no orientation
// in state are not wrapped at all — their DOM is exactly what it was.
// ---------------------------------------------------------------------------
export function applyOrientation(el, x) {
  if (!x) return;
  const facing = Number.isInteger(x.facing) ? x.facing : 0;
  const mirror =
    x.flipped === true && !(typeof x.flipImage === 'string' && x.flipImage);
  if (facing % 4 === 0 && !mirror) return;
  const inner = document.createElement('div');
  inner.className = 'piece-orient';
  while (el.firstChild) inner.appendChild(el.firstChild);
  inner.style.transform =
    `rotate(${facing * 90}deg)` + (mirror ? ' scaleX(-1)' : '');
  el.appendChild(inner);
}

// The piece toolbar: a small floating bar of ICON-ONLY buttons (Tyler,
// 17 Dec 2026) that opens above a tapped piece, offering the actions
// the piece supports — rotate each way, flip, a tray die's reroll.
// Which actions exist is computed by the env (pieceActions) from the
// piece's declared capabilities and the table's capability gates; this
// builder only draws the bar and reports presses. Buttons never start
// a drag and never fall through to the piece's own tap.
function pieceToolbarEl(piece, actions, e) {
  const bar = document.createElement('div');
  bar.className = 'piece-toolbar';
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'piece-toolbar-btn';
    btn.dataset.action = a.id;
    btn.textContent = a.icon;
    btn.title = a.label || a.id;
    btn.draggable = false;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      e.runPieceAction(piece, a.id);
    });
    btn.addEventListener('mousedown', (ev) => ev.stopPropagation());
    bar.appendChild(btn);
  }
  return bar;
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

// The tap for a piece WITH toolbar actions: the drop-completion
// routing is identical (a tap on this piece while another is in hand
// still drops into the zone holding it), but the tap itself SELECTS
// the piece — opening its toolbar — instead of picking it up.
// Selection is a deliberate in-place state (the toolbar's presses
// re-orient the piece where it stands), so the piece is NOT put in
// hand: if it were, the next tap on any other piece would silently
// drop it there. The tap-to-move fallback still reaches these
// pieces, through the other end: a tap landing on a drop target's
// own surface while a piece is selected moves the SELECTED piece
// there (the env's drop-target wiring — app.js's addDropTarget —
// owns that half). Drag moves it like any piece.
function wireActionableTap(el, drag, piece, e) {
  el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!e.isPicked(drag) && e.anyPicked()) {
      const onDrop = dropTargetFor(el);
      if (onDrop && e.completeTapDrop(onDrop)) return;
    }
    e.togglePieceSelection(piece);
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
  applyOrientation(el, piece);
  el.style.borderColor =
    isCardData(piece) && piece.bonus && piece.bonus.color ? piece.bonus.color : pieceColor(piece);
  el.style.color = pieceColor(piece);
  el.title = piece.id;
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', JSON.stringify(drag));
    ev.dataTransfer.effectAllowed = 'move';
    e.dragStarted(drag);
  });
  el.addEventListener('dragend', () => e.dragEnded());
  const actions = e.pieceActions(piece) || [];
  if (actions.length > 0) {
    if (e.selectedPieceId() === piece.id) {
      el.classList.add('selected');
      el.appendChild(pieceToolbarEl(piece, actions, e));
    }
    wireActionableTap(el, drag, piece, e);
  } else {
    wirePieceTap(el, drag, e);
  }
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
    e.dragStarted(drag);
  });
  el.addEventListener('dragend', () => e.dragEnded());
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
  applyOrientation(el, piece);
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

// A supply row: the supply's display name (its declared `displayName`,
// or its label with the seat substitution — componentDisplayLabel),
// then its STOCK, presented where the template piece renders: a bold
// "Nx" beside the template while any remain, a bold "Empty" when none
// do. (The "— N left" wording is gone: the count rides with the
// entity's own image, so the row reads "Diamonds · 2x ◆" — or
// "Diamonds · Empty" — at a glance, in the supplies panel and in board
// slots alike. Stack supplies — decks — take the same presentation:
// their friendly label, the count, and the deck's back as the
// template.) Dropping a piece that came from this supply onto the row
// returns it (env.supplyDrop decides).
export function supplyRowEl(supply, env, seats) {
  const e = envWith(env);
  const row = document.createElement('div');
  row.className = 'supply';
  row.dataset.supplyId = supply.id; // turn playback locates the pool by id (web/app.js)
  applyPoolTint(row, supply);
  const label = document.createElement('span');
  label.className = 'supply-label';
  label.textContent = componentDisplayLabel(supply, seats);
  row.appendChild(label);
  const stock = document.createElement('span');
  stock.className = 'supply-stock';
  const count = document.createElement('strong');
  count.className = 'supply-count';
  count.textContent = supply.remaining > 0 ? `${supply.remaining}x` : 'Empty';
  stock.appendChild(count);
  if (supply.remaining > 0) stock.appendChild(supplyPieceEl(supply, e));
  row.appendChild(stock);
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
// Tight card zones — on a board, a zone that holds cards lines them up
// in one neat row inside its declared slot instead of spreading them by
// their stored fractions across the whole rect. The frame is the slot,
// at all times: a zone's rendered size comes from its own declaration
// alone, never from what sits in it — no authority either way, the zone
// and its contents are independent (Tyler, 18 Dec 2026: the frame used
// to hug the cards, so an accumulating zone grew card by card and the
// Splendor nobles row shrank the moment a noble left it). The layout
// functions below still work out the row's step from the count; only
// the ARRANGEMENT reads the contents, never the box.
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
export const CARD_MIN_STEP = 14; // narrowest fan step before cards spill past the edge

// A zone may declare `pad` — its INTERNAL PADDING, in board units:
// the inset between the zone's edge and the items laid out inside it
// (the fans, the stack, the tight card frame and the flow grid below).
// Declared, it replaces the built-in default inset (CARD_PAD px for
// the card layouts, the .zone-grid CSS padding for the flow grid);
// undeclared, every layout below runs with the default and renders
// exactly as it always has. Pieces carrying their own in-zone
// position are exempt — padding governs laid-out items only, never
// freeform spots. (Tyler, 18 Dec 2026: the Splendor shop cards should
// sit further inside their slots.)
export function zonePadPx(comp) {
  const pad = comp && comp.pad;
  return typeof pad === 'number' && Number.isFinite(pad) && pad >= 0
    ? pad * BOARD_UNIT
    : CARD_PAD;
}

// Whether the zone declares padding at all (a declared 0 is a real
// declaration: items hug the zone's edge). The flow grid's CSS
// padding is only overridden inline for a declared pad, so an
// undeclared zone's DOM is untouched.
export function zoneDeclaresPad(comp) {
  const pad = comp && comp.pad;
  return typeof pad === 'number' && Number.isFinite(pad) && pad >= 0;
}

export function isCardZone(comp, items) {
  if (comp && comp.holds === 'card') return true;
  return items.length > 0 && items.every((x) => isCardData(x));
}

// The tight row for `count` cards within `maxW` px (Infinity = unbounded):
// one row, cards side by side while they fit; when they don't, the row
// fans — each card offset by a shrinking step so the whole row stays
// inside the frame, down to CARD_MIN_STEP (past that, the row runs
// past the frame's edge and the last cards show whole beyond it —
// guidance; only a zone declaring `contains` cuts them at the edge).
// The width/height reported are the ROW's extent —
// arrangement math only: since 18 Dec 2026 the frame itself is always
// the zone's declared slot (see zoneComponentEl), and only the step is
// read from this. Height is always one card plus padding. The padding
// is the zone's declared `pad` (zonePadPx), CARD_PAD when undeclared.
export function tightCardLayout(count, maxW, pad = CARD_PAD) {
  const n = Math.max(1, count);
  const limit = Number.isFinite(maxW) && maxW > 0 ? maxW : Infinity;
  const inner = Math.max(CARD_W, limit - pad * 2);
  let step = CARD_W + CARD_GAP;
  if (n > 1 && CARD_W + (n - 1) * step > inner) {
    step = Math.max(CARD_MIN_STEP, Math.floor((inner - CARD_W) / (n - 1)));
  }
  const width = Math.min(limit, pad * 2 + CARD_W + (n - 1) * step);
  return { count: n, step, width, height: pad * 2 + CARD_H };
}

// The vertical fan — the column counterpart of tightCardLayout, for a
// zone that declares `fan: 'vertical'`: its cards cascade DOWNWARD,
// each overlapping the one above it, with the lower (later) card
// stacked on top of the higher one, so every card's top strip — its
// colour and its points, which live in the card face's top row — stays
// visible. At full spread the step shows the whole top strip with room
// to spare; when the column would outgrow its declared maximum height
// the step shrinks toward FAN_MIN_STEP, and past that the frame holds
// the slot's height and the lowest cards spill past its bottom edge
// whole (guidance; a `contains` zone cuts them at the edge instead).
// The cascade itself is
// always one card plus padding wide; the frame a board slot renders
// around it fills the slot in both dimensions instead (see
// zoneComponentEl), with the cascade centred inside it, so a fan
// zone's box always matches its slot — and the column above/below it.
export const FAN_STEP_FULL = 40; // shows a card's full top strip (24px) + its padding
export const FAN_MIN_STEP = 24; // narrowest cascade step before cards spill past the edge
export function tightCardColumnLayout(count, maxH, pad = CARD_PAD) {
  const width = pad * 2 + CARD_W;
  if (count <= 0) return { count: 0, step: FAN_STEP_FULL, width, height: pad * 2 + CARD_H };
  const full = pad * 2 + CARD_H + (count - 1) * FAN_STEP_FULL;
  const limit = Number.isFinite(maxH) && maxH > 0 ? maxH : Infinity;
  if (full <= limit) return { count, step: FAN_STEP_FULL, width, height: full };
  const step = Math.max(FAN_MIN_STEP,
    Math.floor((limit - pad * 2 - CARD_H) / Math.max(1, count - 1)));
  return { count, step, width, height: Math.min(full, limit) };
}

// The vertical stack — the non-overlapping counterpart of the fans,
// for a zone that declares `stack: 'vertical'`: its cards sit one
// below another at FULL card size with a card gap between them, so
// every card is wholly visible — nothing overlaps, ever. The step
// therefore never shrinks (a fan trades visibility for fit; a stack
// refuses the trade): a stack taller than its frame simply runs past
// the frame's bottom edge, its lower cards showing whole beyond it
// (guidance; a `contains` zone cuts them at the edge instead), the
// frame being the slot's full size like the fans'. The layout
// reports the stack's own full height so a caller can judge whether
// a given count fits a given frame.
export const STACK_STEP = CARD_H + CARD_GAP; // one full card + the gap below it
export function cardStackLayout(count, pad = CARD_PAD) {
  const width = pad * 2 + CARD_W;
  if (count <= 0) return { count: 0, step: STACK_STEP, width, height: pad * 2 + CARD_H };
  return {
    count, step: STACK_STEP, width,
    height: pad * 2 + count * CARD_H + (count - 1) * CARD_GAP,
  };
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
//
// A zone may instead declare `sort: 'arrival'` — the word in place of the
// key list. Its pieces then line up in the order they ARRIVED in the
// zone, oldest first, so the newest arrival takes the last place: in a
// fan that is the fan's front — the end the cascade leaves fully visible
// and stacked on top (the bottom of a vertical fan, the right of a
// horizontal one). Arrival order is not piece data; the view supplies it
// (`view.arrivalRank`, a piece → sequence lookup the live page derives
// from the ledger: the sequence of the last action that placed the piece
// where it now sits). A piece the view has no rank for — one a local
// draft fold has only just placed, ahead of any ledger entry — settles
// AFTER every ranked piece, keeping its given order among its fellow
// unranked: it is, as far as anyone can tell, the newest thing there. A
// view with no arrival ranks at all (the component gallery) leaves an
// 'arrival' zone in its given order, which is the order its fixtures
// were written in.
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
// pieces come back in their given order. With the 'arrival' declaration
// the pieces come back in arrival order (see the note above): ranked by
// the view's arrivalRank lookup, oldest first, unranked pieces last in
// their given order; with no lookup at all, the given order stands.
export function sortedPieces(pieces, spec, rankOf) {
  if (spec === 'arrival') {
    if (typeof rankOf !== 'function') return [...pieces];
    return pieces
      .map((piece, i) => ({ piece, i, r: rankOf(piece) }))
      .sort((x, y) => {
        const xr = typeof x.r === 'number';
        const yr = typeof y.r === 'number';
        if (xr && yr) return x.r - y.r || x.i - y.i;
        if (xr) return -1; // a ranked piece precedes an unranked one
        if (yr) return 1;
        return x.i - y.i;
      })
      .map(({ piece }) => piece);
  }
  if (!Array.isArray(spec) || spec.length === 0) return [...pieces];
  return pieces
    .map((piece, i) => ({ piece, i }))
    .sort((x, y) => compareBySort(x.piece, y.piece, spec) || x.i - y.i)
    .map(({ piece }) => piece);
}

// ---------------------------------------------------------------------------
// The stacked playing-card fan — off a board, a zone whose flowing
// pieces are ALL playing cards (a hand, in Ninety-nine terms) used to
// lay them out at full card size in the wrapping grid: a 12-card hand
// is four rows of 86×116 cards, and because a stacked zone's frame is
// a fixed 220px tall, the lower rows spilled out of the frame over
// the NEXT zone's title (Tyler's phone screenshot, 15 Dec 2026: the
// "Dummy — hand" and "Player 2 — hand" labels sat across card rows,
// and the cards were simply too big on mobile). Such a zone now fans
// its cards instead — overlapping rows in the spirit of the tight
// on-board fan — and the frame grows with its rows, so a label can
// never sit across cards again. The fan's geometry lives in style.css
// (.card-fan): full-size cards overlapping on desktop, smaller cards
// under the mobile breakpoint.
//
// "Playing card" here means the rendered look, nothing more: a piece
// qualifies when fillPiece would draw it as a playing-card face
// (isPlayingCardData) or as a face-down card back (a hidden stub —
// the server redacts identity, but the stub's drawn form IS a card
// back, at card size). Splendor's development cards (isCardData) do
// NOT qualify — their text must stay readable at full size — and
// neither does any other piece; a zone holding anything else, or any
// piece carrying its own in-zone position, keeps the grid rendering
// exactly as before.
// ---------------------------------------------------------------------------

export function isPlayingCardLook(x) {
  return !!x && (x.hidden === true || isPlayingCardData(x));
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
  if (comp.tray === true) return; // a dice tray carries its button on the tray itself (addTrayButton)
  if (!e.rollAllowed(comp)) return; // the zone's rollBy capability excludes this viewer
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

// The dice tray's own button: a zone declaring `tray: true` is a DICE
// TRAY — a canvas component holding the game's dice — and its roll
// control lives ON the tray (Tyler, 17 Dec 2026: a button on the tray
// for rerolling its contents), not in a header above it. This is the
// deliberate exception to the header rule above: the tray is declared
// furniture whose whole purpose is the dice, the button sits in the
// tray's own corner, and single-die handling goes through the piece
// toolbar, not stray taps near the dice. Same gates as the header
// control — `roll: false` offers no roll, `rollBy` restricts whose
// button it is — and the same report: env.rollDice(zone), with the
// server generating every face.
function addTrayButton(zone, comp, pieces, e) {
  if (comp.tray !== true) return;
  if (comp.roll === false) return;
  if (!e.rollAllowed(comp)) return;
  const dice = pieces.filter(isDieData);
  if (!dice.length) return;
  zone.classList.add('has-tray-button');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tray-roll-btn';
  btn.textContent = '↻';
  btn.title = `Roll every die in ${comp.label || 'the tray'} — the server generates the results`;
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    e.rollDice(comp);
  });
  zone.appendChild(btn);
}

// A zone may declare `border: 'front'` — its border drawn OVER its
// contents instead of under them. An element's own border always
// paints below its children, so the front placement cannot be the
// element's border: the renderer appends a border-only overlay ring
// (.zone-border-overlay, style.css) as the zone's LAST child, where
// it paints above every piece; the element's own border stays
// underneath, geometrically identical, fully covered by the ring.
// Undeclared — and `border: 'behind'` — appends nothing: the
// element's border below the contents, exactly as zones have always
// rendered. The ring is pointer-transparent, so drops and taps cross
// it as if it weren't there.
function addBorderOverlay(zone, comp) {
  if (!comp || comp.border !== 'front') return;
  zone.classList.add('zone-border-front');
  const ring = document.createElement('div');
  ring.className = 'zone-border-overlay';
  zone.appendChild(ring);
}

export function zoneComponentEl(comp, view, env, opts) {
  const e = envWith(env);
  const wrap = document.createElement('div');
  wrap.className = 'zone-wrap';
  const pieces = view.piecesAt(comp.id);
  // A zone declares where its title goes (pure display data): absent
  // or true — the header row above the zone; `title: false` — nowhere,
  // the header doesn't render at all; a STRING — that text ON the zone
  // itself, as an in-zone label with still no header, for the drop
  // zone whose name must stay visible on a table where every other
  // title is suppressed. The dice exception: a zone holding dice keeps
  // a header carrying only its Roll control, the button's home (see
  // addRollControl) — but never a TRAY: a tray's control rides on the
  // tray itself (addTrayButton), so its header would sit empty, and in
  // a board slot even an empty header costs the zone its strip of the
  // slot's height — the zone's box would shrink the moment a die
  // landed in it, and a zone's size is its declaration's alone.
  const titleOnZone = typeof comp.title === 'string' && comp.title ? comp.title : null;
  const titleHidden = comp.title === false || !!titleOnZone;
  const title = document.createElement('div');
  title.className = 'component-title';
  if (!titleHidden) title.textContent = zoneTitleText(comp, pieces, view && view.seats);
  if (!titleHidden || (comp.tray !== true && comp.roll !== false && pieces.some(isDieData))) wrap.appendChild(title);
  const zone = document.createElement('div');
  zone.className = 'zone' + (comp.tray === true ? ' tray' : '');
  // A zone declaring `bare: true` renders with no chrome of its own
  // (the .zone-bare rules in style.css): one cell of a grid reads as
  // board surface, not as a box sitting on it. Declared only — every
  // other zone keeps its dashed frame exactly as before.
  if (comp.bare === true) zone.classList.add('zone-bare');
  // A zone's rendering mode (Tyler, 18 Dec 2026): by default a zone
  // is GUIDANCE — a marked space showing where items go; its items
  // paint over it and may spill past its edge whole, never cut (a
  // marked space on a real table doesn't slice a card put down
  // across its line). A zone declaring `contains: true` opts into
  // the other mode: it CONTAINS its items, and the .zone-contains
  // rule (style.css) clips them at the zone's edge. The class is
  // stamped here, once, so every render path below — tight frame,
  // fans, stack, flow grid, bare — honours the same switch.
  if (comp.contains === true) zone.classList.add('zone-contains');
  applyPoolTint(zone, comp);
  // The in-zone label: a small tag inside the zone's own border at its
  // top. The layout branches below reserve INLABEL_H of vertical room
  // for it (the flow grid via the .has-inlabel CSS), so it never sits
  // on top of the zone's pieces.
  const INLABEL_H = 20;
  const inlabelH = titleOnZone ? INLABEL_H : 0;
  if (titleOnZone) {
    zone.classList.add('has-inlabel');
    const lab = document.createElement('div');
    lab.className = 'zone-inlabel';
    lab.textContent = titleOnZone;
    zone.appendChild(lab);
  }
  const ghosts = view.ghostsAt(comp.id);
  const removed = view.removedAt(comp.id);
  const allItems = [...pieces, ...ghosts.map((g) => g.piece), ...removed.map((g) => g.piece)];
  // The zone's declared internal padding in px (CARD_PAD when
  // undeclared): the inset every laid-out arrangement below starts
  // from — the fans, the stack, the tight frame, the flow grid.
  const padPx = zonePadPx(comp);
  if (opts && opts.slot && comp.fan === 'vertical' &&
    !(pieces.length > 0 && pieces.every((p) => hasZonePosition(p)))) {
    // Vertical fan (board only, declared with `fan: 'vertical'`): the
    // column counterpart of the tight frame below — the zone's cards
    // cascade downward at one-card width, each lower (later) card
    // stacked over the one above it, so every card's top strip (its
    // colour and points) stays visible. The frame fills its slot in
    // BOTH dimensions at all times — empty, partly filled or full —
    // so the zone's box always matches its slot exactly (a supply in
    // the slot above fills it too, and a column's pool and drop zone
    // must read as one width); the one-card-wide cascade centres
    // itself inside the frame and lays out with the column layout's
    // step math, its step capped at the slot's height.
    // The declaration ALONE drives this branch: it is the setup's
    // configuration for the zone, never re-inferred from the zone's
    // `holds` or its current contents — a fan declared on a zone that
    // doesn't read as a card zone still fans (an earlier gate also
    // required isCardZone, which silently dropped the fan — and
    // piled the cards sideways — whenever the contents didn't match).
    // Pieces carrying their own in-zone position are exempt (the guard
    // above hands the zone to the generic path, which keeps their
    // spots exactly); a fan zone's pieces arrive spotless in practice.
    // Ghosts follow the horizontal fan's rule: pending pieces extend
    // the cascade, removed ghosts overlay the card they take away.
    zone.classList.add('zone-tight');
    zone.classList.add('zone-fan-vertical');
    const layout = tightCardColumnLayout(pieces.length + ghosts.length, opts.slot.h, padPx);
    zone.style.width = `${opts.slot.w}px`;
    zone.style.height = `${opts.slot.h}px`;
    const cardLeft = Math.max(padPx, Math.round((opts.slot.w - CARD_W) / 2));
    const place = (el, idx) => {
      el.style.left = `${cardLeft}px`;
      el.style.top = `${padPx + inlabelH + idx * layout.step}px`;
      zone.appendChild(el);
    };
    const fanned = sortedPieces(pieces, comp.sort, view.arrivalRank);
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
    addTrayButton(zone, comp, pieces, e);
    addBorderOverlay(zone, comp);
    return wrap;
  }
  if (opts && opts.slot && comp.fan === 'horizontal' &&
    !(pieces.length > 0 && pieces.every((p) => hasZonePosition(p)))) {
    // Horizontal fan (board only, declared with `fan: 'horizontal'`):
    // the row counterpart of the vertical fan above — the zone's cards
    // cascade SIDEWAYS from the top of the frame, each later card
    // stacked over the one before it, so every card's left strip — its
    // points, which live in the card face's top-left — stays visible.
    // The frame fills its slot in BOTH dimensions at all times, the
    // same rule as the vertical fan: a zone can therefore hold a tall
    // strip's full height with its cards resting at the top (a wide
    // reserved strip, say), instead of collapsing to the tight frame's
    // content height. The step math is the tight frame's
    // (tightCardLayout): cards sit side by side at full spread while
    // they fit the slot's width, then the step shrinks toward
    // CARD_MIN_STEP, then cards run past the slot's edge whole. The
    // declaration ALONE drives this branch, exactly like the vertical
    // fan — `holds`/contents are never re-checked — and pieces
    // carrying their own in-zone position are exempt (the guard
    // above). Ghosts follow the tight fan's rule: pending pieces
    // extend the row, removed ghosts overlay the card they take away.
    zone.classList.add('zone-tight');
    zone.classList.add('zone-fan-horizontal');
    const layout = tightCardLayout(pieces.length + ghosts.length, opts.slot.w, padPx);
    zone.style.width = `${opts.slot.w}px`;
    zone.style.height = `${opts.slot.h}px`;
    const place = (el, idx) => {
      el.style.left = `${padPx + idx * layout.step}px`;
      el.style.top = `${padPx + inlabelH}px`;
      zone.appendChild(el);
    };
    const fanned = sortedPieces(pieces, comp.sort, view.arrivalRank);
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
    addTrayButton(zone, comp, pieces, e);
    addBorderOverlay(zone, comp);
    return wrap;
  }
  if (opts && opts.slot && comp.stack === 'vertical' &&
    !(pieces.length > 0 && pieces.every((p) => hasZonePosition(p)))) {
    // Vertical stack (board only, declared with `stack: 'vertical'`):
    // the non-overlapping counterpart of the fans — the zone's cards
    // sit one below another at FULL card size in the declared sort
    // order, each wholly visible, starting below the on-zone title's
    // strip when one is declared. The frame fills its slot in BOTH
    // dimensions at all times, the same rule as the fans, and the
    // one-card-wide column centres itself inside it. The step is the
    // stack layout's constant — it NEVER shrinks, so a stack taller
    // than its frame runs past the frame's bottom edge, its lower
    // cards showing whole beyond it, rather than overlapping. The
    // declaration ALONE drives this branch, exactly like the fans —
    // `holds`/contents are never re-checked — and pieces carrying
    // their own in-zone position are exempt (the guard above).
    // Ghosts follow the fans' rule: pending pieces extend the stack,
    // removed ghosts overlay the card they take away.
    zone.classList.add('zone-tight');
    zone.classList.add('zone-stack-vertical');
    const layout = cardStackLayout(pieces.length + ghosts.length, padPx);
    zone.style.width = `${opts.slot.w}px`;
    zone.style.height = `${opts.slot.h}px`;
    const cardLeft = Math.max(padPx, Math.round((opts.slot.w - CARD_W) / 2));
    const place = (el, idx) => {
      el.style.left = `${cardLeft}px`;
      el.style.top = `${padPx + inlabelH + idx * layout.step}px`;
      zone.appendChild(el);
    };
    const stacked = sortedPieces(pieces, comp.sort);
    const indexById = new Map(stacked.map((p, i) => [p.id, i]));
    stacked.forEach((piece, i) => place(pieceEl(piece, e), i));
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
    addTrayButton(zone, comp, pieces, e);
    addBorderOverlay(zone, comp);
    return wrap;
  }
  if (opts && opts.slot && isCardZone(comp, allItems)) {
    // Tight card frame (board only): cards line up in one neat row/fan at
    // card size inside the declared slot, instead of spreading by their
    // stored fractions across the whole rect. Removed ghosts overlay the
    // piece they take away; other ghosts extend the row. The frame is
    // the slot in both dimensions at all times — the layout's step math
    // arranges the cards within it, but its width/height outputs size
    // nothing: the box is the declaration's, empty or full.
    zone.classList.add('zone-tight');
    const layout = tightCardLayout(pieces.length + ghosts.length, opts.slot.w, padPx);
    zone.style.width = `${opts.slot.w}px`;
    zone.style.height = `${opts.slot.h}px`;
    const place = (el, idx) => {
      el.style.left = `${padPx + idx * layout.step}px`;
      el.style.top = `${padPx + inlabelH}px`;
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
    addTrayButton(zone, comp, pieces, e);
    addBorderOverlay(zone, comp);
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
  const flowData = [];
  let positionedCount = 0;
  const placeAbsolute = (el, piece) => {
    positionedCount++;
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
  for (const piece of sortedPieces(unpositioned, comp.sort)) {
    flow.push(pieceEl(piece, e));
    flowData.push(piece);
  }
  const zoneGhosts = [
    ...ghosts.map((g) => ({ ghost: g, removed: false })),
    ...removed.map((g) => ({ ghost: g, removed: true })),
  ];
  zoneGhosts.forEach(({ ghost, removed: wasRemoved }) => {
    const el = ghostPieceEl(ghost, wasRemoved);
    if (hasZonePosition(ghost.piece)) placeAbsolute(el, ghost.piece);
    else {
      flow.push(el);
      flowData.push(ghost.piece);
    }
  });
  if (flow.length) {
    // A stacked zone of nothing but playing cards (faces or backs)
    // with no positioned pieces fans its cards — see isPlayingCardLook
    // above; everything else keeps the auto-arrangement grid. Board
    // slots are excluded: inside a slot the tight frame (or the grid,
    // for non-card zones) already owns the layout.
    const fan = !(opts && opts.slot) && positionedCount === 0 && flowData.every(isPlayingCardLook);
    const container = document.createElement('div');
    container.className = fan ? 'card-fan' : 'zone-grid';
    if (fan) zone.classList.add('zone-cardfan');
    // A declared `pad` insets the flow grid from the zone's edge
    // (inline, replacing the .zone-grid CSS padding); undeclared,
    // no inline padding is set and the CSS default stands. The
    // card-fan container keeps its CSS geometry — its asymmetric
    // padding is part of the fan's overlap math, not an inset.
    if (!fan && zoneDeclaresPad(comp)) container.style.padding = `${padPx}px`;
    for (const el of flow) container.appendChild(el);
    zone.appendChild(container);
  }
  const onDrop = e.zoneDrop(comp, zone);
  if (onDrop) {
    e.wireDrop(zone, onDrop);
    registerDropTarget(zone, onDrop);
  }
  wrap.appendChild(zone);
  addRollControl(title, comp, pieces, e);
  addTrayButton(zone, comp, pieces, e);
  addBorderOverlay(zone, comp);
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

// The canvas colour: the surface a table plays on — Tyler's "mat"
// (18 Dec 2026). The declaration lives at the SETUP level
// (`canvasColor`, with an optional `canvasImage` beside it): it
// began the day as `color` on the board component and moved to the
// setup when the board became deletable in the editor — a colour
// that must survive the board's deletion cannot live on the board.
// Undeclared, the canvas is CREAM — the colour the boards rendered
// in before the colour was customisable at all. (Felt green
// #35654d held the default for a few hours on 18 Dec 2026 before
// Tyler reverted it — "was nicer" — the same day; it survives
// only as a colour someone can choose, never as the default.)
// The colour is the whole table surface: the board surface paints
// in it, and everything behind the canvas — the viewport around
// the surface, the split panes' container, the page area around
// the board — matches it, so the screen reads as one continuous
// table. An image, when one is set, paints the canvas SURFACE
// itself (stretched to fill it, like frame art); the colour still
// paints everything behind/around it, so the match rule survives.
export const CANVAS_DEFAULT = '#f3eddc';

// The colour a board's canvas renders in: its declared `color`,
// or the cream default when it declares none (or an empty one).
// Since the move to the setup level this is the LEGACY step of the
// resolution — a board `color` written before the move (a saved
// editor draft is the realistic carrier; no bundled setup declares
// one) is still honoured under the setup-level colour, so nothing
// already set is silently lost.
export function boardColorOf(board) {
  return board && typeof board.color === 'string' && board.color
    ? board.color
    : CANVAS_DEFAULT;
}

// The canvas COLOUR resolution, in order: the setup-level
// `canvasColor` → the board's legacy `color` (boardColorOf) →
// the cream default. Hosts pass the setup's declared colour (the
// table summary's / draft's canvasColor) as the first argument.
export function canvasColorOf(setupColor, board) {
  return typeof setupColor === 'string' && setupColor
    ? setupColor
    : boardColorOf(board);
}

// The canvas IMAGE: the setup-level `canvasImage` (a URL or data
// URI), or null when none is set. An image has no per-board legacy
// form — it only ever lived at the setup level.
export function canvasImageOf(setupImage) {
  return typeof setupImage === 'string' && setupImage ? setupImage : null;
}

// Is this component placed on this board? A component with no usable
// `at` is unplaced — it renders in the stacked list exactly as before.
// A COUNTER with a usable `at` IS placed (Tyler, 16 Dec 2026 — the
// canvas evolution: counters and readouts move onto the canvas as
// tiles when the setup declares them there); a counter without one
// stays in the side panel / table sheet, exactly as counters always
// have. Placement remains pure declaration — nothing is inferred.
export function placedOnBoard(comp, board) {
  if (!comp || !board || comp.id === board.id) return false;
  if (comp.kind === 'board') return false;
  const at = comp.at;
  if (!at || typeof at !== 'object') return false;
  if (at.board != null && at.board !== board.id) return false;
  return [at.x, at.y, at.w, at.h].every((n) => typeof n === 'number' && Number.isFinite(n));
}

// The title a frame carries, or null when it carries none. A frame
// names its area ONLY by declaring a seat (the same `seat` / `private`
// declaration seatOfComponent reads for any component): the title is
// that seat's identity — the claiming player's username, falling back
// to the seat's label, falling back to the seat id itself when the
// seats aren't to hand. A frame declaring no seat renders NO title:
// the outline alone, exactly as frames have always rendered — so
// existing setups (whose frames declare no seat) are untouched.
export function frameTitleText(comp, seats) {
  const seatId = seatOfComponent(comp);
  if (!seatId) return null;
  if (!seats) return seatId;
  const seat = Array.isArray(seats) ? seats.find((s) => s && s.id === seatId) : seats[seatId];
  if (!seat) return seatId;
  return seat.username || seat.label || seatId;
}

// A frame: a bordered outline around a rectangular region of the
// board (a player's personal area, say). Pure display — it renders an
// empty bordered box, and NO text of its own — with ONE exception: a
// frame that declares a seat (see frameTitleText) carries that seat's
// identity as a single title sitting on its top border, so a player's
// area names its player. That title is the only text a frame ever
// shows. Its slot is pointer-transparent (boardComponentEl stamps the
// class), so drags and taps cross it exactly as if it weren't there.
// A declared `color` outlines it in that colour; undeclared, the
// neutral frame border — declared only, like every colour here.
//
// A frame may also declare BACKGROUND ART (`background: { image, x,
// y, w, h }`, validated in the engine): a printed board — grid lines,
// exits, tracks — drawn inside the frame at the declared rect (board
// units relative to the frame's origin), with the frame's zones
// mapped onto it (Tyler, 17 Dec 2026: "generate background and then
// map drop zones onto it"). The art is NOT rendered here, as a child
// of the frame element: boardComponentEl stamps it as a surface-level
// element instead (frameBackgroundEl, below) — as a child, its
// percentages resolved against the frame's PADDING box, which the
// slot's padding and the frame's own border inset and squeeze, and
// the printed grid drifted off the zones it maps onto.
export function frameEl(comp, view) {
  const el = document.createElement('div');
  el.className = 'board-frame';
  el.dataset.componentId = comp.id;
  if (typeof comp.color === 'string' && comp.color) {
    el.style.borderColor = comp.color;
  }
  const title = frameTitleText(comp, view && view.seats);
  if (title) {
    const span = document.createElement('span');
    span.className = 'board-frame-title';
    span.textContent = title;
    el.appendChild(span);
  }
  return el;
}

// A frame's declared background art, stamped by boardComponentEl as
// a SURFACE-level element — deliberately NOT a child of the frame
// element. As a child, its percentages resolved against the frame's
// PADDING box: the slot's 2px padding and the frame's own 2px border
// inset the art by a fixed 4px a side and squeezed it to the padding
// box's size — anisotropically, since a frame's width and height
// differ — while the zones over it are stamped as exact percentages
// of the board. The printed grid therefore drifted from the cell
// edges by several pixels at scale 1, worse under zoom, and the
// centre outline landed off the central cells (Tyler, 17 Dec 2026:
// the grid "doesn't align perfectly" and the red line "disappears").
// Stamped here with the SAME board-percentage math as every slot —
// left/top/width/height straight from the board-unit geometry (the
// frame's `at` plus the declaration's frame-relative rect) — the
// art's rendered rect IS the declared rect: a grid line printed at
// any fraction of the art lands on the zone edge at the same board
// coordinate, at any zoom, by construction. The art is stretched to
// the rect (background-size: 100% 100%), never tiled or cropped, so
// the mapping the setup declares is the mapping that renders.
// boardComponentEl appends it immediately after its frame's slot:
// above the frame's outline, below every zone — and the zones over
// a printed grid are bare and transparent at rest, so nothing in the
// resting render covers or clips the art.
export function frameBackgroundEl(comp, board) {
  const bg = comp.background;
  if (!bg || typeof bg !== 'object' || typeof bg.image !== 'string' || !bg.image ||
    !comp.at || ![bg.x, bg.y, bg.w, bg.h].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  const art = document.createElement('div');
  art.className = 'board-frame-bg';
  art.dataset.frameId = comp.id;
  art.style.left = `${((comp.at.x + bg.x) / board.width) * 100}%`;
  art.style.top = `${((comp.at.y + bg.y) / board.height) * 100}%`;
  art.style.width = `${(bg.w / board.width) * 100}%`;
  art.style.height = `${(bg.h / board.height) * 100}%`;
  art.style.backgroundImage = `url("${bg.image}")`;
  return art;
}

// The builder for one board-placeable component, by kind. (Boards are
// never children of a board; counters are children when the setup
// places them — see placedOnBoard.) `opts` carries board context
// (the slot's pixel size) for builders that adapt to their slot.
export function componentEl(comp, view, env, opts) {
  if (comp.kind === 'grid') return gridComponentEl(comp, view, env);
  if (comp.kind === 'zone') return zoneComponentEl(comp, view, env, opts);
  if (comp.kind === 'supply') return supplyRowEl(comp, env, view && view.seats);
  if (comp.kind === 'scorecard') return scorecardEl(comp, view, env);
  if (comp.kind === 'readout') return readoutEl(comp, view, env);
  if (comp.kind === 'counter') return counterTileEl(comp, view, env);
  if (comp.kind === 'frame') return frameEl(comp, view, env);
  return null;
}

// A board surface inside its zoom/pan viewport: the placed components as
// absolutely-positioned slots over a surface of width×height board units,
// plus the zoom controls. The transform comes from env.boardTransform
// (the shared board environment in web/boardenv.js owns the zoom/pan
// state and the pointer wiring, for the live table and the gallery
// alike); with no env the board renders at scale 1, top-left.
export function boardComponentEl(board, components, view, env) {
  const e = envWith(env);
  const viewport = document.createElement('div');
  viewport.className = 'board-viewport';
  viewport.dataset.boardId = board.id;
  // The canvas colour (canvasColorOf: the setup's declaration,
  // the board's legacy colour under it, the cream default last): the
  // surface paints in it, and the viewport — the area around the
  // surface the camera can show when panned or zoomed out —
  // matches it, so board and surround read as one continuous
  // table surface. The setup's canvas IMAGE, when one is set
  // (env.canvasImage), paints the surface itself over the colour;
  // the colour still frames it in the viewport. Hosts that know
  // the setup (the table page, the editor) pass both through env;
  // hosts that don't (older fixtures) simply get the board's own
  // resolution, exactly as before the move.
  const canvasColor = canvasColorOf(e.canvasColor, board);
  const canvasImage = canvasImageOf(e.canvasImage);
  viewport.style.background = canvasColor;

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
  surface.style.backgroundColor = canvasColor;
  if (canvasImage) {
    // The mat's image covers the canvas itself (stretched to fill
    // the surface exactly, the frame-art rule); the colour stays
    // underneath it and all around it in the viewport.
    surface.style.backgroundImage = `url("${canvasImage}")`;
    surface.style.backgroundSize = '100% 100%';
  }
  const t = e.boardTransform(board.id);
  if (t) {
    surface.style.transform = `translate(${t.tx}px, ${t.ty}px) scale(${t.scale})`;
    level.textContent = `${Math.round(t.scale * 100)}%`;
  } else {
    level.textContent = '100%';
  }
  // Frames render FIRST, so their outlines sit behind every slot they
  // surround (later siblings paint above earlier ones); the sort is
  // stable, so all other components keep their declared order.
  const placed = components.filter((comp) => placedOnBoard(comp, board));
  const ordered = [
    ...placed.filter((comp) => comp.kind === 'frame'),
    ...placed.filter((comp) => comp.kind !== 'frame'),
  ];
  for (const comp of ordered) {
    // The slot's inner pixel size (the slot element pads by 2px a side) —
    // the maximum a slot-hugging frame (tight card zones) may occupy.
    const child = componentEl(comp, view, e, {
      slot: { w: comp.at.w * BOARD_UNIT - 4, h: comp.at.h * BOARD_UNIT - 4 },
    });
    if (!child) continue;
    const slot = document.createElement('div');
    // A bare zone's slot carries no padding either, so bare cells
    // placed at full pitch butt exactly edge to edge — one continuous
    // grid surface instead of a field of padded boxes.
    slot.className =
      (comp.kind === 'frame' ? 'board-slot board-slot-frame' : 'board-slot') +
      (comp.bare === true ? ' board-slot-bare' : '');
    slot.dataset.componentId = comp.id;
    slot.style.left = `${(comp.at.x / board.width) * 100}%`;
    slot.style.top = `${(comp.at.y / board.height) * 100}%`;
    slot.style.width = `${(comp.at.w / board.width) * 100}%`;
    slot.style.height = `${(comp.at.h / board.height) * 100}%`;
    slot.appendChild(child);
    surface.appendChild(slot);
    // A frame's declared background art rides as its own surface
    // element, right after the frame's slot (see frameBackgroundEl
    // for why it is not a child of the frame): above the frame's
    // outline, below every zone stamped later.
    if (comp.kind === 'frame') {
      const art = frameBackgroundEl(comp, board);
      if (art) surface.appendChild(art);
    }
  }
  viewport.appendChild(surface);
  e.wireViewport(viewport, surface, board);
  return viewport;
}

// The one-line table status: setup, action/turn counts, open turn, turn
// marker, the simultaneous-phase shape when one is declared, GM mode,
// and the viewer's own pending-turn state.
export function statusText(summary, username) {
  const open = summary.ledger.openEntry;
  const turnMarker = summary.markers.current_turn;
  const winner = summary.markers.winner;
  const awaiting = summary.awaiting;
  const myPending = summary.pending.find((p) => p.actor === username && p.status === 'pending');
  return (
    `${summary.setupName} · ${summary.ledger.actionCount} actions in ${summary.ledger.entryCount} turns` +
    (open ? ` · open turn: ${open.actor}` : ' · no open turn') +
    (turnMarker ? ` · turn marker: ${turnMarker}` : '') +
    (winner ? ` · 🏆 Game over — ${winner} wins` : '') +
    (awaiting
      ? awaiting.locked
        ? ' · phase complete — waiting for the GM'
        : ` · waiting on: ${awaiting.remaining.join(', ')}`
      : '') +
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

// The display text for a readout tile: the CURRENT value of the marker
// the tile is bound to, read from the view's markers (the same state
// the markers panel below lists). An unset marker shows a neutral
// dash — the tile never vanishes. A string value that names a seat is
// shown as that seat's player once the seat is claimed (the seat-name
// substitution, display-time only, exactly as for labels); anything
// else is shown as stored (JSON for non-strings, like the panel).
export function readoutValueText(comp, view) {
  const markers = (view && view.markers) || {};
  const raw = markers[comp.marker];
  if (raw == null || raw === '') return '—';
  if (typeof raw === 'string') {
    const seats = (view && view.seats) || [];
    const seat = Array.isArray(seats) ? seats.find((s) => s && s.id === raw) : null;
    return seat && seat.username ? seat.username : raw;
  }
  return JSON.stringify(raw);
}

// A readout tile: a board display bound to a marker — the declared
// label over the marker's current value. It holds nothing and takes
// no interaction; it is built from the same summary as everything
// else, so sync, playback and replay show it with no special cases.
export function readoutEl(comp, view, env) {
  const el = document.createElement('div');
  el.className = 'readout';
  el.dataset.componentId = comp.id;
  const label = document.createElement('span');
  label.className = 'readout-label';
  label.textContent = componentDisplayLabel(comp, view && view.seats);
  const value = document.createElement('strong');
  value.className = 'readout-value';
  value.textContent = readoutValueText(comp, view);
  el.append(label, value);
  return el;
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

// A counter as an on-canvas TILE: the same counter the panel row
// shows (label with the seat-name rule, the value, −/+ steppers wired
// to the same env.counterDelta), drawn as a board tile for a setup
// that places the counter on its board (see placedOnBoard). It
// carries the same data-counter-id + .counter-value hooks as the
// panel row, so turn playback ticks the tile's value in place — a
// counter renders in exactly ONE home (tile when placed, panel row
// otherwise), never both.
export function counterTileEl(counter, view, env) {
  const e = envWith(env);
  const tile = document.createElement('div');
  tile.className = 'counter-tile';
  tile.dataset.counterId = counter.id; // turn playback ticks this tile's value
  tile.dataset.componentId = counter.id;
  const label = document.createElement('span');
  label.className = 'counter-tile-label';
  label.textContent = componentDisplayLabel(counter, view && view.seats);
  const value = document.createElement('strong');
  value.className = 'counter-value';
  value.textContent = counter.value;
  const btns = document.createElement('span');
  btns.className = 'counter-tile-btns';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.textContent = '−';
  minus.setAttribute('aria-label', `Decrease ${label.textContent}`);
  minus.addEventListener('click', () => e.counterDelta(counter, -1));
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.textContent = '+';
  plus.setAttribute('aria-label', `Increase ${label.textContent}`);
  plus.addEventListener('click', () => e.counterDelta(counter, 1));
  btns.append(minus, plus);
  tile.append(label, value, btns);
  return tile;
}

// ---------------------------------------------------------------------------
// Canvas legend + header turn pill — small generic derivations from
// the summary, shared by the table page's chrome (Tyler, 16 Dec
// 2026). Neither interprets a game: both read only what the state
// declares — seats, the supplies' seat declarations, the turn marker,
// the phase shape.
// ---------------------------------------------------------------------------

// The symbol each seat plays with, where the setup declares one: a
// SUPPLY that declares the seat (the same `seat` declaration
// seatOfComponent reads) whose piece prototype's label is a short
// glyph (1–2 characters — a mark like ✕ or ○, never a word). Returns
// a Map seatId -> glyph; seats with no declared glyph are absent.
export function seatSymbols(components) {
  const out = new Map();
  for (const comp of components || []) {
    if (!comp || comp.kind !== 'supply') continue;
    const seatId = seatOfComponent(comp);
    if (!seatId || out.has(seatId)) continue;
    const glyph = comp.piece && typeof comp.piece.label === 'string' ? comp.piece.label : '';
    if (glyph && [...glyph].length <= 2) out.set(seatId, glyph);
  }
  return out;
}

// The legend strip's items: one per seat, in seat order — the seat's
// display name (the claiming player's username, else the seat's
// label) and its declared symbol, if any. The strip only earns its
// place when at least one seat carries a symbol (the strip exists to
// say who plays which mark); a table whose seats declare no symbols
// gets no strip — its frames and labels already say who is who.
export function legendItems(summary) {
  if (!summary || !Array.isArray(summary.seats)) return [];
  const symbols = seatSymbols(summary.components);
  if (summary.seats.every((s) => !symbols.has(s.id))) return [];
  return summary.seats.map((seat) => ({
    seatId: seat.id,
    name: seat.username || seat.label || seat.id,
    symbol: symbols.get(seat.id) || null,
    isCurrent: !!seat.username && seat.username === (summary.markers || {}).current_turn,
  }));
}

// The header turn pill's text, mirroring what the status line derives
// (statusText above): the simultaneous-phase shape first, then the
// turn marker, then the viewer's own turn waiting on the GM. Returns
// null when the state carries no turn information worth a pill.
export function turnPillText(summary, username) {
  if (!summary) return null;
  // A declared winner outranks every turn shape: the game is over.
  // The winner is a table fact the GM sets through their own path
  // (the `winner` marker, alongside current_turn) when the game
  // ends; every client renders it the same way.
  const winner = summary.markers ? summary.markers.winner : null;
  if (winner) return `🏆 ${winner} wins`;
  const symbols = seatSymbols(summary.components);
  const symbolFor = (name) => {
    const seat = (summary.seats || []).find((s) => s.username === name);
    return seat && symbols.has(seat.id) ? `${symbols.get(seat.id)} ` : '';
  };
  const awaiting = summary.awaiting;
  if (awaiting) {
    if (awaiting.locked) return 'Waiting for the GM';
    if (Array.isArray(awaiting.remaining) && awaiting.remaining.length > 0) {
      return awaiting.remaining.map((n) => `${symbolFor(n)}${n}`).join(' · ') + ' to move';
    }
    return 'Waiting for the GM';
  }
  // A submitted turn waiting on the GM outranks the marker: the
  // marker still names the submitter (play passes only when the GM
  // rules), but what the table is actually waiting on is the ruling.
  // The wait is SHARED bookkeeping, derived the same way for every
  // viewer (Tyler, 16 Dec 2026 — the pill used to read only the
  // viewer's own pending list, so the opponent's pill kept saying
  // "X to move" while a ruling was awaited): a viewer entitled to
  // see the pending list (the submitter, the GM) names the actor
  // straight from it; everyone else — whose list is filtered empty
  // by design — names the player the marker still points at,
  // cross-checked against the public pending count. Both inputs ride
  // the sync payload every client receives (a submission moves the
  // pending version, so the opponent's next poll carries them).
  const visible = (summary.pending || []).find(
    (p) => p.status === 'pending' && !p.open
  );
  const turn = summary.markers ? summary.markers.current_turn : null;
  const waitingOn = visible ? visible.actor : (summary.pendingCount > 0 ? turn : null);
  if (waitingOn) return `${symbolFor(waitingOn)}${waitingOn} — waiting for the GM`;
  if (turn) return `${symbolFor(turn)}${turn} to move`;
  return null;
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
// The card's header is a fold toggle (the accordion pattern of
// web/accordion.js, drawn with its classes): tapping it folds the
// whole body away under the bar, so a card costs one line until
// opened. The STARTING state is env's call (scorecardOpen) and a tap
// is reported back (scorecardFoldToggled) — the builder owns no
// choice of its own, so the gallery can draft a starting default the
// live table has not adopted.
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
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'accordion-toggle scorecard-head';
  const chevron = document.createElement('span');
  chevron.className = 'accordion-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '▸';
  head.appendChild(chevron);
  const headLabel = document.createElement('span');
  headLabel.className = 'scorecard-head-label';
  headLabel.textContent = componentDisplayLabel(comp, seats);
  head.appendChild(headLabel);
  wrap.appendChild(head);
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
  // Fold state: starts where env.scorecardOpen says; a header tap
  // flips it in place and reports the new state, so the owner can
  // keep the choice across re-renders (the live table's render cycle
  // rebuilds this element on every poll).
  let open = !!e.scorecardOpen(comp);
  const paintFold = () => {
    table.hidden = !open;
    head.setAttribute('aria-expanded', String(open));
    head.className = 'accordion-toggle scorecard-head' + (open ? ' open' : '');
  };
  head.addEventListener('click', () => {
    open = !open;
    paintFold();
    e.scorecardFoldToggled(comp, open);
  });
  paintFold();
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

// A chat entry: a standalone entry whose actions are all chat_posted
// (the engine's entryIsChat, mirrored here for the client — chat is
// recognised by its actions, never by a flag on the entry).
export function isChatEntry(entry) {
  return (
    !!entry &&
    Array.isArray(entry.actions) &&
    entry.actions.length > 0 &&
    entry.actions.every((a) => a.type === 'chat_posted')
  );
}

// The ledger view filter (Tyler, 16 Dec 2026): chat sits inline in the
// ledger, and the reader chooses what to look at — 'all' (everything,
// in order), 'chat' (messages only), 'ledger' (game entries only).
// Filtering is a VIEW choice over the entries as served: entry and
// action numbering come from the entries themselves, so a filtered
// view keeps the true numbers (a chat line still shows its real #seq,
// a turn still shows its real turn number).
export const LEDGER_VIEWS = ['all', 'chat', 'ledger'];
export function filterLedgerEntries(entries, view) {
  if (view === 'chat') return entries.filter(isChatEntry);
  if (view === 'ledger') return entries.filter((e) => !isChatEntry(e));
  return entries;
}

// The viewer's ledger-view choice persists across visits, the same
// localStorage pattern as the GM accordion (web/accordion.js): a
// storage failure (private mode, quota) just means the choice is not
// remembered — the default 'all' applies.
export const LEDGER_VIEW_KEY = 'bgs-ledger-view';
export function loadLedgerView(storage) {
  try {
    const v = storage && storage.getItem(LEDGER_VIEW_KEY);
    return LEDGER_VIEWS.includes(v) ? v : 'all';
  } catch {
    return 'all';
  }
}
export function saveLedgerView(storage, view) {
  if (!LEDGER_VIEWS.includes(view)) return;
  try {
    if (storage) storage.setItem(LEDGER_VIEW_KEY, view);
  } catch {
    /* persistence is best-effort */
  }
}

// One ledger entry: a turn's header (turn number, player, GM-approved
// stamp, action count — or "Table admin" for seat-claim entries), the
// entry's timestamp as a quiet trailing label (time of day under 18
// hours old, "x days ago" beyond that — web/timefmt.js), and its
// actions, annotations in italic purple. A CHAT entry renders as a
// chat block instead: a "Chat — <name>" header (same timestamp label)
// and each message as a line with the speaker's name in bold —
// visually distinct from game actions, so conversation reads as
// conversation in the middle of the history.
export function ledgerEntryEl(entry) {
  const chat = isChatEntry(entry);
  const block = document.createElement('div');
  block.className =
    'entry' + (entry.open ? ' open' : '') + (entry.admin ? ' admin' : '') + (chat ? ' chat-entry' : '');
  const head = document.createElement('div');
  head.className = 'entry-head';
  head.textContent = entry.admin
    ? `Table admin — ${entry.actor}`
    : chat
      ? `Chat — ${entry.actor}`
      : `Turn ${entry.seq + 1} — ${entry.actor}` +
        (entry.open ? ' · open' : '') +
        (entry.approvedFrom ? ' · GM-approved' : '') +
        ` · ${entry.actions.length} action${entry.actions.length === 1 ? '' : 's'}`;
  const when = entryTimeLabel(entry);
  if (when) {
    const span = document.createElement('span');
    span.className = 'entry-time';
    span.textContent = ` · ${when}`;
    head.appendChild(span);
  }
  block.appendChild(head);
  const ul = document.createElement('ul');
  ul.className = 'log';
  for (const a of entry.actions) {
    const li = document.createElement('li');
    if (a.type === 'annotation') li.className = 'annotation';
    li.innerHTML = `<span class="seq">#${a.seq}</span>`;
    if (a.type === 'chat_posted') {
      li.className = 'chat';
      const who = document.createElement('span');
      who.className = 'chat-who';
      who.textContent = `${a.actor}: `;
      li.appendChild(who);
      li.appendChild(document.createTextNode((a.payload && a.payload.text) || a.text || ''));
    } else {
      li.appendChild(document.createTextNode(a.text || a.type));
    }
    ul.appendChild(li);
  }
  block.appendChild(ul);
  return block;
}
