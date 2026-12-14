// Board Game Sandbox — component gallery.
//
// One page showing every piece of the table UI in its named states, so
// "the ghost piece" or "the rejected turn" means the same thing to
// everyone looking at it. NOTHING here is a copy: every element is built
// by the shared builders in web/render.js (the same code the live table
// in web/app.js renders with), fed fixture data shaped exactly like a
// real table's state, and styled by the app's own style.css. If a
// component changes in the app, it changes here too.
//
// The fixtures are inert: no server calls, no table is touched, and the
// buttons do nothing.

import { computeGhosts } from './ghost.js';
import {
  pieceEl,
  supplyRowEl,
  gridComponentEl,
  zoneComponentEl,
  boardComponentEl,
  ghostLegend,
  statusText,
  seatRowEl,
  markerRowsHtml,
  counterRowEl,
  gmInfoText,
  pendingEntryEl,
  ledgerEntryEl,
} from './render.js';

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------------------
// Fixtures — shaped like the state summary of a real GM-run tic-tac-toe
// table part-way through a game (Tyler ✕ vs Janelle ○, GM: Muse).
// ---------------------------------------------------------------------------

const board = { kind: 'grid', id: 'board', label: 'Board', rows: 3, cols: 3 };
const field = { kind: 'zone', id: 'field', label: 'Field' };
const crossSupply = {
  kind: 'supply', id: 'x-supply', label: 'Crosses supply', count: 5, remaining: 3,
  piece: { kind: 'cross', label: '✕' },
};
const noughtSupply = {
  kind: 'supply', id: 'o-supply', label: 'Noughts supply', count: 5, remaining: 4,
  piece: { kind: 'nought', label: '○' },
};
const emptySupply = { ...crossSupply, remaining: 0 };
const goldCounter = { kind: 'counter', id: 'gold', label: 'Gold', value: 7 };

const crossCentre = {
  id: 'p1', label: '✕', kind: 'cross', fromSupply: 'x-supply',
  location: { component: 'board', cell: 4 },
};
const noughtCorner = {
  id: 'p2', label: '○', kind: 'nought', fromSupply: 'o-supply',
  location: { component: 'board', cell: 0 },
};
const playedPieces = { p1: crossCentre, p2: noughtCorner };

const componentsMap = { board, 'x-supply': crossSupply, 'o-supply': noughtSupply };
const prevState = (pieces, turn) => ({
  pieces,
  components: componentsMap,
  markers: { current_turn: turn },
});

// Tyler's submitted turn: one cross into the bottom-right cell.
const tylerTurn = {
  id: 'pending-1', actor: 'Tyler', status: 'pending', open: false,
  prevState: prevState(playedPieces, 'Tyler'),
  actions: [
    {
      type: 'piece_spawned', actor: 'Tyler',
      payload: { fromSupply: 'x-supply', to: { component: 'board', cell: 8 }, pieceId: 'p3' },
      text: 'Tyler spawned ✕ → Board cell 9',
    },
  ],
};

// Tyler's submitted turn taking the corner nought away instead.
const tylerRemoval = {
  id: 'pending-2', actor: 'Tyler', status: 'pending', open: false,
  prevState: prevState(playedPieces, 'Tyler'),
  actions: [
    {
      type: 'piece_removed', actor: 'Tyler',
      payload: { pieceId: 'p2' },
      text: 'Tyler removed ○ from Board cell 1',
    },
  ],
};

// Janelle's turn, still being written (not submitted yet).
const janelleDraft = {
  id: 'pending-3', actor: 'Janelle', status: 'pending', open: true,
  prevState: prevState(playedPieces, 'Janelle'),
  actions: [
    {
      type: 'piece_spawned', actor: 'Janelle',
      payload: { fromSupply: 'o-supply', to: { component: 'board', cell: 2 }, pieceId: 'p4' },
      text: 'Janelle spawned ○ → Board cell 3',
    },
  ],
};

// A turn the GM sent back, with the reason.
const rejectedTurn = {
  id: 'pending-4', actor: 'Tyler', status: 'rejected', open: false,
  prevState: prevState({}, 'Tyler'),
  actions: [4, 2, 2, 5].map((cell, i) => ({
    type: 'piece_spawned', actor: 'Tyler',
    payload: { fromSupply: 'x-supply', to: { component: 'board', cell: cell - 1 }, pieceId: `px${i}` },
    text: `Tyler spawned ✕ → Board cell ${cell}`,
  })),
  rejection: {
    by: 'Muse',
    text: 'Four crosses in one turn — one piece per turn. Play stays yours: place one cross and End turn.',
  },
};

const gmSummary = {
  tableId: 'gallery', setupId: 'tic-tac-toe', setupName: 'Tic-Tac-Toe',
  seats: [
    { id: 'X', label: 'Crosses', username: 'Tyler' },
    { id: 'O', label: 'Noughts', username: 'Janelle' },
  ],
  components: [board, crossSupply, noughtSupply],
  pieces: playedPieces,
  markers: { current_turn: 'Tyler' },
  gmMode: true, gmUsername: 'Muse',
  brief: 'Tic-Tac-Toe. Three in a row wins. GM verifies every turn before it lands.',
  pending: [tylerTurn],
  ledger: { entryCount: 5, actionCount: 9, openEntry: null },
};

// ---------------------------------------------------------------------------
// Page scaffolding — the only markup the gallery itself owns. Everything
// inside the frames comes from render.js.
// ---------------------------------------------------------------------------

function section(name, note, build) {
  const sec = document.createElement('section');
  sec.className = 'gallery-item';
  const h = document.createElement('h3');
  h.textContent = name;
  const p = document.createElement('p');
  p.className = 'gallery-note';
  p.textContent = note;
  sec.append(h, p);
  build(sec);
  $('#gallery').appendChild(sec);
}

function panel(title) {
  const d = document.createElement('div');
  d.className = 'panel-block';
  const h = document.createElement('h2');
  h.textContent = title;
  d.appendChild(h);
  return d;
}

function gmPanel(viewer, pendingEntries) {
  const p = panel('Game master');
  const info = document.createElement('div');
  info.textContent = gmInfoText(gmSummary, viewer);
  p.appendChild(info);
  const brief = document.createElement('div');
  brief.className = 'brief-view';
  brief.textContent = gmSummary.brief;
  p.appendChild(brief);
  for (const entry of pendingEntries) {
    p.appendChild(pendingEntryEl(entry, viewer === gmSummary.gmUsername));
  }
  return p;
}

function ledgerPanel(entry) {
  const p = panel('Ledger');
  const wrap = document.createElement('div');
  wrap.className = 'ledger';
  wrap.appendChild(ledgerEntryEl(entry));
  p.appendChild(wrap);
  return p;
}

// A view over a fixture piece map, exactly as app.js builds one over the
// live state: public pieces plus the ghost overlay for one viewer.
function makeView(pieces, pendingEntries, viewer) {
  const gv = computeGhosts(pieces, pendingEntries, viewer);
  const at = (list) => (componentId, cell) =>
    list.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  return {
    ghostView: gv,
    piecesAt: (componentId, cell) =>
      Object.values(pieces).filter(
        (p) => p.location.component === componentId && (cell == null || p.location.cell === cell)
      ),
    ghostsAt: at(gv.ghosts),
    removedAt: at(gv.removed),
  };
}
const EMPTY_VIEW = makeView({}, [], '');

// ---------------------------------------------------------------------------
// The components, in the order they appear on a table.
// ---------------------------------------------------------------------------

section('Board grid — empty', 'The board before anyone has played.', (sec) => {
  sec.appendChild(gridComponentEl(board, EMPTY_VIEW));
});

section('Board grid — with pieces', 'Pieces that have been played and approved sit solid on the board.', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [], 'Tyler')));
});

section('Piece — cross', "One player's piece: the round token that sits on the board.", (sec) => {
  const cell = document.createElement('div');
  cell.className = 'cell gallery-single';
  cell.appendChild(pieceEl(crossCentre));
  sec.appendChild(cell);
});

section('Piece — nought', "The other player's piece.", (sec) => {
  const cell = document.createElement('div');
  cell.className = 'cell gallery-single';
  cell.appendChild(pieceEl(noughtCorner));
  sec.appendChild(cell);
});

// Splendor-shaped fixtures: prototypes that declare an image and a colour
// in data (the asset spec), and card-shaped prototypes carrying their
// bonus / points / cost as data for the renderer to draw.
const emeraldToken = {
  id: 'g1', label: 'Emerald', kind: 'gem', color: '#1a9e54',
  image: '/assets/splendor/gems/emerald.svg', fromSupply: 'gem-emerald',
  location: { component: 'field', x: 0.1, y: 0.3 },
};
const rubyGlyph = {
  id: 'g2', label: '◆', kind: 'gem', color: '#cf2e35', fromSupply: null,
  location: { component: 'field', x: 0.1, y: 0.3 },
};
const sapphireGlyph = {
  id: 'g3', label: '◆', kind: 'gem', color: '#2569c4', fromSupply: null,
  location: { component: 'field', x: 0.3, y: 0.3 },
};
const devCard = {
  id: 'c1', label: 'Tier II · Sapphire', kind: 'card', tier: 2, fromSupply: 'deck-2',
  bonus: { gem: 'sapphire', color: '#2569c4', image: '/assets/splendor/gems/sapphire.svg' },
  points: 1,
  cost: [
    { gem: 'sapphire', count: 2, color: '#2569c4', image: '/assets/splendor/gems/sapphire.svg' },
    { gem: 'emerald', count: 2, color: '#1a9e54', image: '/assets/splendor/gems/emerald.svg' },
    { gem: 'ruby', count: 3, color: '#cf2e35', image: '/assets/splendor/gems/ruby.svg' },
  ],
  location: { component: 'field', x: 0.1, y: 0.1 },
};
const nobleTile = {
  id: 'n1', label: 'Noble 1', kind: 'noble', fromSupply: 'noble-deck', points: 3,
  cost: [
    { gem: 'emerald', count: 4, color: '#1a9e54', image: '/assets/splendor/gems/emerald.svg' },
    { gem: 'ruby', count: 4, color: '#cf2e35', image: '/assets/splendor/gems/ruby.svg' },
  ],
  location: { component: 'field', x: 0.35, y: 0.1 },
};
const deckSupply = {
  kind: 'supply', id: 'deck-1', label: 'Tier I deck', remaining: 36,
  piece: { kind: 'card-back', label: 'Tier I', color: '#2e7d46', image: '/assets/splendor/backs/card-back-1.svg' },
  pieces: [devCard],
};

function stage(...els) {
  const d = document.createElement('div');
  d.style.display = 'flex';
  d.style.gap = '1rem';
  d.style.alignItems = 'flex-start';
  d.append(...els);
  return d;
}

section('Piece — image (gem token)', 'A piece whose prototype declares an image: the token draws the hosted gem icon instead of a glyph.', (sec) => {
  const cell = document.createElement('div');
  cell.className = 'cell gallery-single';
  cell.appendChild(pieceEl(emeraldToken));
  sec.appendChild(cell);
});

section('Pieces — declared colour per prototype', 'Two pieces of the SAME kind ("gem") declaring different colours in their data. Each renders its own colour — colours are keyed to the prototype, never hashed from the kind.', (sec) => {
  sec.appendChild(stage(pieceEl(rubyGlyph), pieceEl(sapphireGlyph)));
});

section('Card — development card', 'A card-shaped piece: prestige points top-left, the bonus gem top-right, and the cost as gem pips along the bottom. All of it is data the setup declared — drawn, not interpreted.', (sec) => {
  sec.appendChild(stage(pieceEl(devCard)));
});

section('Tile — noble', "A noble tile: 3 prestige, and the pips are the card bonuses it requires. Same card rendering, no bonus of its own.", (sec) => {
  sec.appendChild(stage(pieceEl(nobleTile)));
});

section('Ghost piece — yours, waiting for the GM', 'Faded and dashed: your piece, placed but not approved yet. Only you and the GM can see it — here it is the cross in the bottom-right cell.', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerTurn], 'Tyler')));
});

section("Ghost piece — the GM's view", "The same pending piece as the GM sees it: purple tint, still faded and dashed.", (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerTurn], 'Muse')));
});

section('Ghost piece — a piece being taken away', 'Struck through with a dotted outline: a pending turn that removes this piece (the corner nought).', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerRemoval], 'Tyler')));
});

section('Waiting-for-GM banner — your view', 'The banner that appears over the board while your own turn waits for approval.', (sec) => {
  const view = makeView(playedPieces, [tylerTurn], 'Tyler');
  const legend = ghostLegend(view.ghostView);
  const d = document.createElement('div');
  d.className = 'ghost-legend';
  d.textContent = legend.text;
  sec.appendChild(d);
});

section("Waiting-for-GM banner — the GM's view", 'The same banner as the GM sees it, when a player\'s turn is waiting on them.', (sec) => {
  const view = makeView(playedPieces, [tylerTurn], 'Muse');
  const legend = ghostLegend(view.ghostView);
  const d = document.createElement('div');
  d.className = 'ghost-legend';
  d.textContent = legend.text;
  sec.appendChild(d);
});

section('Free zone', 'A board area with no cells: pieces sit wherever they are put.', (sec) => {
  const zonePieces = {
    p9: {
      id: 'p9', label: '✕', kind: 'cross', fromSupply: 'x-supply',
      location: { component: 'field', x: 0.3, y: 0.35 },
    },
  };
  sec.appendChild(zoneComponentEl(field, makeView(zonePieces, [], 'Tyler')));
});

section('Supply — pieces left', 'Where new pieces come from. The number is how many are left to take.', (sec) => {
  sec.appendChild(supplyRowEl(crossSupply));
});

section('Supply — empty', 'Nothing left to take: the row offers no piece.', (sec) => {
  sec.appendChild(supplyRowEl(emptySupply));
});

section('Supply — a deck (stack supply)', "A stack supply holds distinct prototypes (a shuffled deck). Its template is the stack's display prototype — the card back — and each spawn deals the top prototype.", (sec) => {
  sec.appendChild(supplyRowEl(deckSupply));
});

section('Status line', "The one-line summary at the top of the side panel — here, a table where your turn is waiting for GM approval.", (sec) => {
  const p = panel('Table');
  const d = document.createElement('div');
  d.id = 'status';
  d.textContent = statusText(gmSummary, 'Tyler');
  p.appendChild(d);
  sec.appendChild(p);
});

section('Turn marker', 'Whose go it is, held as a marker on the table. On a GM table only the GM moves it on.', (sec) => {
  const p = panel('Table');
  const d = document.createElement('div');
  d.innerHTML = markerRowsHtml({ current_turn: 'Tyler' });
  p.appendChild(d);
  sec.appendChild(p);
});

section('Seat — empty', 'A seat nobody has taken yet, with its Claim button.', (sec) => {
  const p = panel('Table');
  p.appendChild(seatRowEl({ id: 'X', label: 'Crosses', username: null }));
  sec.appendChild(p);
});

section('Seat — taken', 'A seat with its player in it.', (sec) => {
  const p = panel('Table');
  p.appendChild(seatRowEl({ id: 'O', label: 'Noughts', username: 'Janelle' }));
  sec.appendChild(p);
});

section('Counter', 'A resource tracker (this one is Gold). Plus and minus change the number, and every change is recorded.', (sec) => {
  const p = panel('Counters');
  p.appendChild(counterRowEl(goldCounter));
  sec.appendChild(p);
});

section("Pending turn — the player's view", 'A submitted turn waiting on the GM, as the player who sent it sees it: no buttons.', (sec) => {
  sec.appendChild(gmPanel('Tyler', [tylerTurn]));
});

section("Pending turn — the GM's view", 'The same turn as the GM sees it, with Approve and Reject buttons.', (sec) => {
  sec.appendChild(gmPanel('Muse', [tylerTurn]));
});

section('Pending turn — still being written', "A turn a player has started but not submitted yet, as the GM sees it in the panel.", (sec) => {
  sec.appendChild(gmPanel('Muse', [janelleDraft]));
});

section('Rejected turn — sent back with a reason', "A turn the GM refused. The pink note under it is the GM's reason, which the player sees.", (sec) => {
  sec.appendChild(gmPanel('Tyler', [rejectedTurn]));
});

section("Ledger entry — a player's turn", "One finished turn in the table's history, with what was done in it.", (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 1, actor: 'Janelle', open: false, admin: false,
    actions: [
      { seq: 5, type: 'piece_spawned', text: 'Janelle spawned ○ → Board cell 1' },
    ],
  }));
});

section('Ledger entry — GM-approved turn', "A turn the GM approved into the history — note the “GM-approved” stamp in the header.", (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 2, actor: 'Tyler', open: false, admin: false, approvedFrom: 'pending-1',
    actions: [
      { seq: 6, type: 'piece_spawned', text: 'Tyler spawned ✕ → Board cell 5' },
    ],
  }));
});

section('Annotation — a note in the ledger', 'A written note recorded in the history (here, a GM ruling and the pass of play), shown in italic purple.', (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 3, actor: 'Muse', open: false, admin: false,
    actions: [
      { seq: 7, type: 'annotation', text: 'Approved: Tyler takes the centre. Janelle to play.' },
      { seq: 8, type: 'marker_set', text: 'Muse set marker current_turn = "Janelle"' },
    ],
  }));
});

section('Ledger entry — table admin', 'Housekeeping entries, like claiming a seat, sit in the history apart from turns.', (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 0, actor: 'Tyler', open: false, admin: true,
    actions: [
      { seq: 3, type: 'seat_claimed', text: 'Tyler claimed seat X (Crosses)' },
    ],
  }));
});

// Board canvas fixtures: a small board (10 × 8 units) with a nobles zone
// and a face-up slot across the middle, a deck and a gem supply placed on
// it — the Splendor table's arrangement in miniature. Placement (`at`) is
// data in the setup; the board draws the same zone/supply builders inside
// positioned slots, in a viewport with zoom controls. The card zones
// declare `holds: 'card'`, so their frames render tight around their
// cards at card size instead of filling their slots.
const canvasBoard = { kind: 'board', id: 'canvas', label: 'Canvas', width: 10, height: 8 };
const canvasNobles = { kind: 'zone', id: 'g-nobles', label: 'Nobles', holds: 'card', at: { x: 2.5, y: 0, w: 4.5, h: 3.5 } };
const canvasSlot = { kind: 'zone', id: 'g-slot', label: 'Tier II — slot 1', holds: 'card', at: { x: 2.5, y: 4, w: 2.5, h: 3.5 } };
const canvasDeck = { ...deckSupply, at: { x: 0, y: 4, w: 2, h: 3.5 } };
const canvasGems = {
  kind: 'supply', id: 'gem-emerald', label: 'Emerald gems', count: 4, remaining: 4,
  piece: { kind: 'gem', label: 'Emerald', color: '#1a9e54', image: '/assets/splendor/gems/emerald.svg' },
  at: { x: 8, y: 0, w: 2, h: 3 },
};
const canvasComps = [canvasBoard, canvasNobles, canvasSlot, canvasDeck, canvasGems];
const canvasPieces = {
  n1: { ...nobleTile, location: { component: 'g-nobles', x: 0.3, y: 0.08 } },
  c1: { ...devCard, location: { component: 'g-slot', x: 0.28, y: 0.1 } },
};

section('Board canvas — components placed on a board', 'A board surface with drop zones across it: zones and supplies sit in the slots the setup declared (their `at`), inside a viewport you can zoom and pan. Card zones frame themselves tight around their cards — the nobles zone and the face-up slot below are exactly as big as the tiles in them, not as big as their slots. The counters never come onto the board — they stay in the side panel.', (sec) => {
  sec.appendChild(boardComponentEl(canvasBoard, canvasComps, makeView(canvasPieces, [], 'Tyler')));
});

section('Board canvas — tight card zones', 'A card zone on a board hugs its contents: an empty slot (left) is a single card-sized outline — the drop target — and a zone accumulating cards (right) frames the row it holds, fanning the cards closer together rather than sprawling when the row would outgrow its declared maximum width.', (sec) => {
  const tightBoard = { kind: 'board', id: 'canvas-tight', label: 'Canvas', width: 14, height: 4 };
  const emptyCardSlot = { kind: 'zone', id: 'g-empty-slot', label: 'Tier I — slot 2', holds: 'card', at: { x: 0, y: 0, w: 2.5, h: 3.5 } };
  const fanZone = { kind: 'zone', id: 'g-fan', label: 'Player 1 — bought cards', holds: 'card', at: { x: 3, y: 0, w: 10.5, h: 3.5 } };
  const fanCards = {};
  ['Sapphire', 'Emerald', 'Ruby', 'Onyx', 'Diamond', 'Sapphire'].forEach((gem, i) => {
    fanCards[`f${i}`] = {
      ...devCard, id: `f${i}`, label: `Tier II · ${gem}`, points: i % 3,
      location: { component: 'g-fan' },
    };
  });
  sec.appendChild(boardComponentEl(tightBoard, [tightBoard, emptyCardSlot, fanZone],
    makeView(fanCards, [], 'Tyler')));
});

section('Board canvas — a card in a board zone, with a ghost', "The face-up slot holds a real card; the faded card beside it is a pending GM turn's ghost, drawn on the board exactly as elsewhere — here, Tyler has drawn a card into the slot and it waits for the GM.", (sec) => {
  const drawTurn = {
    id: 'pending-9', actor: 'Tyler', status: 'pending', open: false,
    prevState: {
      pieces: canvasPieces,
      components: { 'deck-1': deckSupply, 'g-slot': canvasSlot, 'g-nobles': canvasNobles },
      markers: {},
    },
    actions: [
      {
        type: 'piece_spawned', actor: 'Tyler',
        payload: { fromSupply: 'deck-1', to: { component: 'g-slot', x: 0.58, y: 0.1 }, pieceId: 'c9' },
        text: 'Tyler spawned Tier II · Sapphire → Tier II — slot 1',
      },
    ],
  };
  sec.appendChild(boardComponentEl(canvasBoard, canvasComps, makeView(canvasPieces, [drawTurn], 'Tyler')));
});
