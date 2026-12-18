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
// The page is tabbed: one tab for the generic components, and one per
// bundled game showing that game in a few states — fresh, mid-game,
// late/finished — with the board states rendered from fixtures that
// mirror the real setups' components and placements.
//
// The fixtures are inert: no server calls, no table is touched, and the
// buttons do nothing. Two exceptions, labelled where they sit: the dice
// cup's Roll button genuinely rolls — it drives the shared engine in
// the page (the same roll operation the server runs), so the dice
// behave here exactly as they do on a live table — and the Railroad
// Ink scenes are live in the page (tap a tile for its real toolbar,
// drag tiles between zones; the state is the scene's own and resets
// when the page reloads).

import { computeGhosts } from './ghost.js';
import { createBoardEnv } from './boardenv.js';
import { createSplitPanes } from './splitview.js';
import { wireMenu } from './menu.js';
import { createRuntime, appendAction, summarize, rollDiceInZone } from './engine.js';
import {
  pieceEl,
  supplyRowEl,
  gridComponentEl,
  zoneComponentEl,
  scorecardEl,
  scorecardSum,
  scorecardSumText,
  boardComponentEl,
  boardColorOf,
  CANVAS_DEFAULT,
  ghostLegend,
  statusText,
  seatRowEl,
  markerRowsHtml,
  counterRowEl,
  counterTileEl,
  readoutEl,
  gmInfoText,
  pendingEntryEl,
  ledgerEntryEl,
  isDieData,
} from './render.js';

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------------------
// Fixtures — shaped like the state summary of a real GM-run tic-tac-toe
// table part-way through a game (Tyler ✕ vs Janelle ○, GM: Muse).
// ---------------------------------------------------------------------------

const board = { kind: 'grid', id: 'board', label: 'Board', rows: 3, cols: 3 };
const field = { kind: 'zone', id: 'field', label: 'Field' };
const crossSupply = {
  kind: 'supply', id: 'x-supply', label: 'Crosses supply', count: 5, remaining: 3, seat: 'X',
  piece: { kind: 'cross', label: '✕' },
};
const noughtSupply = {
  kind: 'supply', id: 'o-supply', label: 'Noughts supply', count: 5, remaining: 4, seat: 'O',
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
// The board environment — the SAME shared module the live table
// renders through (web/boardenv.js): fit-to-view on mount, wheel
// zoom, background pan, pinch, working zoom controls. The gallery
// used to pass no env at all, so its boards rendered at scale 1 with
// dead controls and their lower halves unreachable — a preview that
// did not behave like the table it previews. Every board below is
// built through boardEl(), which registers the board and renders it
// with this env; mountBoards() then mounts every viewport (and runs
// again on each tab switch, when a hidden panel becomes measurable).
// ---------------------------------------------------------------------------

wireMenu();

const boardEnv = createBoardEnv();
const boardEnvFields = {
  boardTransform: boardEnv.boardTransform,
  zoomIn: boardEnv.zoomIn,
  zoomOut: boardEnv.zoomOut,
  zoomFit: boardEnv.zoomFit,
  wireViewport: () => {}, // wired by mountBoards, once measurable
};
const galleryBoards = new Map(); // board instance id -> board component
let boardSeq = 0;
function boardEl(board, components, view, extraEnv) {
  // Every RENDERED board is its own instance. The board environment
  // (web/boardenv.js) keeps one view state and one live viewport per
  // board id — the contract the live table honours by having exactly
  // one board on its page. The gallery renders the same fixture
  // board several times over (the four Splendor stories share the
  // fixture board 'table-board', and Ninety-nine's board carries the
  // same id), so under the bare fixture id all those viewports fought
  // over a single live entry: each mount overwrote the last until the
  // entry pointed at a hidden panel's board, and every zoom, pan and
  // button press transformed THAT surface — the Splendor stories'
  // canvases sat dead while the Components boards (unique fixture
  // ids) worked. A per-instance id (the fixture id plus a sequence
  // suffix) gives each rendered board its own state, fit and wiring,
  // exactly like a table's. Nothing else keys off the board's id:
  // placed components reference their zones/supplies, never the
  // board, and no fixture declares at.board.
  const inst = { ...board, id: `${board.id}~${++boardSeq}` };
  galleryBoards.set(inst.id, inst);
  // extraEnv lets ONE board carry local interaction wiring (the
  // Railroad Ink scenes' toolbar and drags) without changing the
  // shared, inert env every other gallery board renders with.
  return boardComponentEl(inst, components, view,
    extraEnv ? { ...boardEnvFields, ...extraEnv } : boardEnvFields);
}
function mountBoards() {
  boardEnv.mountAll(document, galleryBoards);
}

// Split-view stories (the Splendor draft) register their pane sets'
// mount here: a pane camera defers its fit until its viewport can be
// measured, exactly like a board, so a tab switch re-mounts them
// alongside the boards.
const splitMountFns = [];
function mountSplitPanes() {
  for (const fn of splitMountFns) fn();
}

// ---------------------------------------------------------------------------
// Page scaffolding — the only markup the gallery itself owns. Everything
// inside the frames comes from render.js.
// ---------------------------------------------------------------------------

// Tabs: one for the generic components, one per bundled game. Each tab
// is a panel inside #gallery; the nav in #gallery-tabs switches which
// panel is visible. Sections file themselves under a tab as they build.
const TABS = [
  { id: 'components', label: 'Components' },
  { id: 'tic-tac-toe', label: 'Tic-tac-toe' },
  { id: 'splendor', label: 'Splendor' },
  { id: 'ninety-nine', label: 'Ninety-nine' },
  { id: 'railroad-ink', label: 'Railroad Ink' },
];
const tabPanels = {};
const tabButtons = {};
function showTab(id) {
  for (const tab of TABS) {
    tabPanels[tab.id].hidden = tab.id !== id;
    tabButtons[tab.id].classList.toggle('active', tab.id === id);
  }
  // A panel that was hidden while its boards rendered could not be
  // measured, so its boards deferred their fit; now it is visible,
  // mount again (idempotent) so they fit and wire like a live table's.
  mountBoards();
  mountSplitPanes();
}
for (const tab of TABS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = tab.label;
  btn.addEventListener('click', () => showTab(tab.id));
  $('#gallery-tabs').appendChild(btn);
  tabButtons[tab.id] = btn;
  const panelEl = document.createElement('div');
  panelEl.id = `tab-${tab.id}`;
  panelEl.className = 'gallery-panel';
  $('#gallery').appendChild(panelEl);
  tabPanels[tab.id] = panelEl;
}
showTab('components');

function section(tab, name, note, build) {
  const sec = document.createElement('section');
  sec.className = 'gallery-item';
  const h = document.createElement('h3');
  h.textContent = name;
  const p = document.createElement('p');
  p.className = 'gallery-note';
  p.textContent = note;
  sec.append(h, p);
  build(sec);
  tabPanels[tab].appendChild(sec);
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
// live state: public pieces plus the ghost overlay for one viewer. The
// optional seats ride along for the builders' seat-name label
// substitution (a seat-owned component shows its holder's name), and
// the markers ride along for the readout tiles. piecesAt mirrors
// app.js's viewPiecesAt EXACTLY: a public piece a pending turn takes
// away from its public location (removed outright, or moved
// elsewhere) is hidden wherever its crossed origin marker sits, so
// the piece renders exactly once — ghosted, at its origin — never
// solid with a second ghost beside it.
function makeView(pieces, pendingEntries, viewer, seats, markers) {
  const gv = computeGhosts(pieces, pendingEntries, viewer);
  const at = (list) => (componentId, cell) =>
    list.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  const piecesAt = (componentId, cell) => {
    const marked = new Set(
      gv.removed
        .filter(
          (g) =>
            g.piece.location &&
            g.piece.location.component === componentId &&
            (cell == null || g.piece.location.cell === cell)
        )
        .map((g) => g.piece.id)
    );
    const all = Object.values(pieces).filter(
      (p) => p.location.component === componentId && (cell == null || p.location.cell === cell)
    );
    return marked.size === 0 ? all : all.filter((p) => !marked.has(p.id));
  };
  return {
    ghostView: gv,
    seats,
    markers: markers || {},
    piecesAt,
    ghostsAt: at(gv.ghosts),
    removedAt: at(gv.removed),
  };
}
const EMPTY_VIEW = makeView({}, [], '');

// ---------------------------------------------------------------------------
// The components, in the order they appear on a table.
// ---------------------------------------------------------------------------

section('components', 'Board grid — empty', 'The board before anyone has played.', (sec) => {
  sec.appendChild(gridComponentEl(board, EMPTY_VIEW));
});

section('components', 'Board grid — with pieces', 'Pieces that have been played and approved sit solid on the board.', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [], 'Tyler')));
});

section('components', 'Piece — cross', "One player's piece: the round token that sits on the board.", (sec) => {
  const cell = document.createElement('div');
  cell.className = 'cell gallery-single';
  cell.appendChild(pieceEl(crossCentre));
  sec.appendChild(cell);
});

section('components', 'Piece — nought', "The other player's piece.", (sec) => {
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

section('components', 'Piece — image (gem token)', 'A piece whose prototype declares an image: the token draws the hosted gem icon instead of a glyph.', (sec) => {
  const cell = document.createElement('div');
  cell.className = 'cell gallery-single';
  cell.appendChild(pieceEl(emeraldToken));
  sec.appendChild(cell);
});

section('components', 'Pieces — declared colour per prototype', 'Two pieces of the SAME kind ("gem") declaring different colours in their data. Each renders its own colour — colours are keyed to the prototype, never hashed from the kind.', (sec) => {
  sec.appendChild(stage(pieceEl(rubyGlyph), pieceEl(sapphireGlyph)));
});

section('components', 'Card — development card', 'A card-shaped piece: prestige points top-left, the bonus gem top-right, and the cost as gem pips along the bottom. All of it is data the setup declared — drawn, not interpreted.', (sec) => {
  sec.appendChild(stage(pieceEl(devCard)));
});

section('components', 'Tile — noble', "A noble tile: 3 prestige, and the pips are the card bonuses it requires. Same card rendering, no bonus of its own.", (sec) => {
  sec.appendChild(stage(pieceEl(nobleTile)));
});

section('components', 'Ghost piece — yours, waiting for the GM', 'Faded and dashed: your piece, placed but not approved yet. Only you and the GM can see it — here it is the cross in the bottom-right cell.', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerTurn], 'Tyler')));
});

section('components', "Ghost piece — the GM's view", "The same pending piece as the GM sees it: purple tint, still faded and dashed.", (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerTurn], 'Muse')));
});

section('components', 'Ghost piece — a piece being taken away', 'Struck through with a dotted outline: a pending turn that removes this piece (the corner nought).', (sec) => {
  sec.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerRemoval], 'Tyler')));
});

section('components', 'Waiting-for-GM banner — your view', 'The banner that appears over the board while your own turn waits for approval.', (sec) => {
  const view = makeView(playedPieces, [tylerTurn], 'Tyler');
  const legend = ghostLegend(view.ghostView);
  const d = document.createElement('div');
  d.className = 'ghost-legend';
  d.textContent = legend.text;
  sec.appendChild(d);
});

section('components', "Waiting-for-GM banner — the GM's view", 'The same banner as the GM sees it, when a player\'s turn is waiting on them.', (sec) => {
  const view = makeView(playedPieces, [tylerTurn], 'Muse');
  const legend = ghostLegend(view.ghostView);
  const d = document.createElement('div');
  d.className = 'ghost-legend';
  d.textContent = legend.text;
  sec.appendChild(d);
});

section('components', 'Free zone', 'A board area with no cells: pieces sit wherever they are put.', (sec) => {
  const zonePieces = {
    p9: {
      id: 'p9', label: '✕', kind: 'cross', fromSupply: 'x-supply',
      location: { component: 'field', x: 0.3, y: 0.35 },
    },
  };
  sec.appendChild(zoneComponentEl(field, makeView(zonePieces, [], 'Tyler')));
});

section('components', 'Supply — stock', 'Where new pieces come from. The row shows the supply\'s name — its declared display name when it has one — and its stock as a bold count beside the template piece: "3x" here.', (sec) => {
  sec.appendChild(supplyRowEl(crossSupply));
});

section('components', 'Supply — empty', 'Nothing left to take: the stock reads "Empty" and the row offers no piece.', (sec) => {
  sec.appendChild(supplyRowEl(emptySupply));
});

section('components', 'Supply — a deck (stack supply)', "A stack supply holds distinct prototypes (a shuffled deck). It presents the same way: its name, a bold count, and its template — the stack's display prototype, the card back — and each spawn deals the top prototype.", (sec) => {
  sec.appendChild(supplyRowEl(deckSupply));
});

// Dice — a real runtime fixture, like the private-hand pair on the
// Ninety-nine tab: the engine itself builds a dice supply, a cup zone
// and a tray zone and deals five dice into the cup, and the section
// renders the summary through the real zone builder. The Roll button
// is wired to the engine's own roll operation (rollDiceInZone — the
// function the server's roll route calls), so this cup genuinely
// rolls. The cup declares rollsInto — its dump target — so a roll
// re-faces the dice AND lands them in the tray in the same ledger
// entry: the physical flow (dice in the cup, shake, dump). The line
// under the zones shows the entry the roll recorded. On a live table
// the same control appears on any zone holding dice, and the results
// come from the server — UNLESS the zone declares `roll: false`, like
// the held zone here (one keeper already sits in it): it never offers
// a Roll control, and the roll operation refuses it, so held dice can
// never be re-rolled in place.
const diceRuntime = createRuntime({
  id: 'gallery-dice',
  name: 'Dice fixture',
  seats: [{ id: 'P1', label: 'Player 1' }, { id: 'P2', label: 'Player 2' }],
  events: [
    {
      type: 'component_added',
      payload: {
        component: {
          id: 'dice-supply', kind: 'supply', label: 'Dice', count: 5,
          piece: { kind: 'die', label: 'D6', faces: [1, 2, 3, 4, 5, 6] },
        },
      },
    },
    { type: 'component_added', payload: { component: { id: 'cup', kind: 'zone', label: 'Dice cup', rollsInto: 'tray' } } },
    { type: 'component_added', payload: { component: { id: 'tray', kind: 'zone', label: 'Dice tray' } } },
    { type: 'component_added', payload: { component: { id: 'held', kind: 'zone', label: 'Held dice', roll: false } } },
    ...Array.from({ length: 5 }, () => ({
      type: 'piece_spawned',
      payload: { fromSupply: 'dice-supply', to: { component: 'cup' } },
    })),
  ],
}, 'gallery-dice-table', { gm: false, gmUsername: null, brief: null });
// One keeper already sits in the held zone — that is what the zone is
// for, and it is why the fixture can show the roll: false declaration
// doing its job (a die present, no Roll control offered).
{
  const aDie = Object.values(diceRuntime.state.pieces)[0];
  appendAction(diceRuntime, {
    type: 'piece_moved', actor: 'Gallery',
    payload: { pieceId: aDie.id, to: { component: 'held' } },
  });
}
const diceSummary = summarize(diceRuntime, 'Gallery');
const diceCup = diceSummary.components.find((c) => c.id === 'cup');
const diceTray = diceSummary.components.find((c) => c.id === 'tray');
const diceHeld = diceSummary.components.find((c) => c.id === 'held');

section('components', 'Dice — the cup', 'A die is a piece whose prototype declares a LIST of faces — this D6 declares [1, 2, 3, 4, 5, 6] — and the piece shows the face currently up, its label centred (no pip art; a custom die would declare label or image faces instead). Any zone holding dice offers a Roll control: rolling is a server-side table action, never a client choice, and lands in the ledger as its own entry. This fixture cup declares a dump target (rollsInto: the tray) — press Roll and the dice are re-faced and dumped into the tray in the one entry, the physical flow: dice in the cup, shake, dump. The tray keeps its own Roll control — rerolls happen there, on the dice remaining in it. The held zone declares roll: false instead: a keeper already sits in it, and it offers no Roll control at all, so held dice can never be re-rolled in place. The line beneath is the entry the roll recorded.', (sec) => {
  const status = document.createElement('p');
  status.className = 'gallery-note';
  status.textContent = 'Not rolled yet — every die shows its first face: four wait in the cup, one keeper already sits in the held zone.';
  const view = makeView(diceSummary.pieces, [], 'Gallery', diceSummary.seats);
  const doRoll = (zoneId) => {
    const res = rollDiceInZone(diceRuntime, { actor: 'Gallery', zone: zoneId });
    if (!res.ok) {
      status.textContent = res.error;
      return;
    }
    // The built elements are updated in place: each die's face span
    // takes the recorded label, and a dumped die's element moves into
    // the tray's grid — the fixture shows the landing, not just the
    // numbers.
    for (const r of res.rolls) {
      const faceEl = faceEls.get(r.pieceId);
      if (faceEl) faceEl.textContent = r.label;
      const pieceEl = pieceEls.get(r.pieceId);
      const nowIn = diceRuntime.state.pieces[r.pieceId].location.component;
      if (pieceEl && elZone.get(r.pieceId) !== nowIn) {
        gridOf(nowIn).appendChild(pieceEl);
        elZone.set(r.pieceId, nowIn);
      }
    }
    refreshRollButtons();
    const entry = diceRuntime.entries[diceRuntime.entries.length - 1];
    status.textContent = `Ledger: ${entry.actions[0].text}`;
  };
  const cupWrap = zoneComponentEl(diceCup, view, { rollDice: (comp) => doRoll(comp.id) });
  const trayWrap = zoneComponentEl(diceTray, view, { rollDice: (comp) => doRoll(comp.id) });
  const heldWrap = zoneComponentEl(diceHeld, view, { rollDice: (comp) => doRoll(comp.id) });
  // The tray starts empty, so the real zone builder gave it no Roll
  // control; the fixture adds one with the same shape, hidden until
  // the tray actually holds dice (a live table's re-render does this
  // by construction — the fixture updates in place instead).
  const rollButton = (zoneId) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'roll-dice-btn';
    btn.title = 'Roll every die in this zone — the server generates the results';
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      doRoll(zoneId);
    });
    return btn;
  };
  const findIn = (el, cls) => {
    if (el.classList && el.classList.contains(cls)) return el;
    for (const child of el.children || []) {
      const hit = child && typeof child === 'object' ? findIn(child, cls) : null;
      if (hit) return hit;
    }
    return null;
  };
  const wraps = { cup: cupWrap, tray: trayWrap };
  const rollBtns = {};
  for (const [zoneId, wrap] of Object.entries(wraps)) {
    let btn = findIn(wrap, 'roll-dice-btn');
    if (!btn) {
      btn = rollButton(zoneId);
      wrap.appendChild(btn);
    }
    rollBtns[zoneId] = btn;
  }
  // Each zone's Roll control names the dice currently in it and hides
  // when it holds none.
  const refreshRollButtons = () => {
    for (const [zoneId, btn] of Object.entries(rollBtns)) {
      const n = Object.values(diceRuntime.state.pieces).filter(
        (p) => p.location && p.location.component === zoneId
      ).length;
      btn.textContent = `Roll ${n} ${n === 1 ? 'die' : 'dice'}`;
      btn.hidden = n === 0;
    }
  };
  const zoneInner = {};
  const gridOf = (zoneId) => {
    const zoneEl = zoneInner[zoneId];
    let grid = findIn(zoneEl, 'zone-grid');
    if (!grid) {
      grid = document.createElement('div');
      grid.className = 'zone-grid';
      zoneEl.appendChild(grid);
    }
    return grid;
  };
  for (const [zoneId, wrap] of Object.entries(wraps)) zoneInner[zoneId] = findIn(wrap, 'zone');
  const faceEls = new Map();
  const pieceEls = new Map();
  const elZone = new Map();
  const findFace = (el) => findIn(el, 'die-face');
  const collect = (el, zoneId) => {
    if (el.dataset && el.dataset.pieceId) {
      pieceEls.set(el.dataset.pieceId, el);
      elZone.set(el.dataset.pieceId, zoneId);
      const face = findFace(el);
      if (face) faceEls.set(el.dataset.pieceId, face);
    }
    for (const child of el.children || []) {
      if (child && typeof child === 'object') collect(child, zoneId);
    }
  };
  collect(cupWrap, 'cup');
  collect(trayWrap, 'tray');
  collect(heldWrap, 'held');
  refreshRollButtons();
  sec.append(cupWrap, trayWrap, heldWrap, status);
});

section('components', 'Status line', "The one-line summary at the top of the side panel — here, a table where your turn is waiting for GM approval.", (sec) => {
  const p = panel('Table');
  const d = document.createElement('div');
  d.id = 'status';
  d.textContent = statusText(gmSummary, 'Tyler');
  p.appendChild(d);
  sec.appendChild(p);
});

section('components', 'Turn marker', 'Whose go it is, held as a marker on the table. On a GM table only the GM moves it on.', (sec) => {
  const p = panel('Table');
  const d = document.createElement('div');
  d.innerHTML = markerRowsHtml({ current_turn: 'Tyler' });
  p.appendChild(d);
  sec.appendChild(p);
});

section('components', 'Seat — empty', 'A seat nobody has taken yet, with its Claim button.', (sec) => {
  const p = panel('Table');
  p.appendChild(seatRowEl({ id: 'X', label: 'Crosses', username: null }));
  sec.appendChild(p);
});

section('components', 'Seat — taken', 'A seat with its player in it.', (sec) => {
  const p = panel('Table');
  p.appendChild(seatRowEl({ id: 'O', label: 'Noughts', username: 'Janelle' }));
  sec.appendChild(p);
});

section('components', 'Counter', 'A resource tracker (this one is Gold). Plus and minus change the number, and every change is recorded.', (sec) => {
  const p = panel('Counters');
  p.appendChild(counterRowEl(goldCounter));
  sec.appendChild(p);
});

// DRAFT — scorecard fold (Tyler reviewing, 18 Dec 2026): the proposed
// STARTING state for a card's fold — folded on narrow screens (the
// stylesheet's phone breakpoint, 640px), expanded on wider ones. The
// gallery passes it to the real builder as env.scorecardOpen; the
// live table does NOT — its cards start expanded — until Tyler
// approves this draft.
const scorecardDraftOpen = () =>
  !(typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 640);

// Scorecard — a plain fixture (not a runtime like the dice cup): the
// grid is built by the real scorecardEl over fixture data shaped like
// a live summary's component, and edits stay LOCAL to this page —
// typing in a cell updates the fixture's cells and the Total re-sums
// in place, exactly the display-time computation a live table renders.
// On a live table the same edit is a scorecard_cell_set MOVEMENT: it
// lands in the ledger, and on a GM table it is part of the turn the
// player submits for approval.
section('components', 'Scorecard', 'A grid of fillable text cells: the declared rows run down the left and each seat gets a column — a claimed seat shows its username (Tyler), an unclaimed one its label (Player 2). Cells hold free text (the dash in Chance is just text; it counts as 0). A row may declare a hint — a short explanation of what the row scores, shown quietly under its label, as Chance does here. The Total row is a SUM row: not editable, computed at display time from the numeric cells above it in each column — the state stores no totals. On a live table, committing a cell is a recorded movement; here, edits are local to this fixture and the Total re-sums as you type. DRAFT (under review): the card\u2019s header is a fold toggle — tap it and the whole body folds away under the bar, leaving just the header; this draft starts the card folded on narrow screens and expanded on wide ones.', (sec) => {
  const card = {
    kind: 'scorecard', id: 'fixture-scores', label: 'Scores',
    rows: [
      { id: 'ones', label: 'Ones' },
      { id: 'twos', label: 'Twos' },
      { id: 'chance', label: 'Chance', hint: 'Any dice — add them all up' },
      { id: 'total', label: 'Total', sum: true },
    ],
    cells: { ones: { P1: '3' }, chance: { P1: '17', P2: '—' } },
  };
  const seats = [
    { id: 'P1', label: 'Player 1', username: 'Tyler' },
    { id: 'P2', label: 'Player 2', username: null },
  ];
  const el = scorecardEl(card, { seats }, {
    scorecardOpen: () => scorecardDraftOpen(),
    scorecardCellSet: (c, row, seat, text) => {
      if (text === '') {
        if (card.cells[row]) delete card.cells[row][seat];
      } else {
        (card.cells[row] = card.cells[row] || {})[seat] = text;
      }
      // Like the dice cup above, the built elements update in place:
      // each sum cell's text is recomputed from the fixture's cells.
      const walk = (node) => {
        if (node.dataset && typeof node.dataset.cellKey === 'string') {
          const [, rowId, seatId] = node.dataset.cellKey.split(':');
          const rowDef = card.rows.find((r) => r.id === rowId);
          if (rowDef && rowDef.sum === true) {
            node.textContent = scorecardSumText(scorecardSum(card, rowId, seatId));
          }
        }
        for (const child of node.children || []) {
          if (child && typeof child === 'object') walk(child);
        }
      };
      walk(el);
    },
  });
  sec.appendChild(el);
});

section('components', "Pending turn — the player's view", 'A submitted turn waiting on the GM, as the player who sent it sees it: no buttons.', (sec) => {
  sec.appendChild(gmPanel('Tyler', [tylerTurn]));
});

section('components', "Pending turn — the GM's view", 'The same turn as the GM sees it, with Approve and Reject buttons.', (sec) => {
  sec.appendChild(gmPanel('Muse', [tylerTurn]));
});

section('components', 'Pending turn — still being written', "A turn a player has started but not submitted yet, as the GM sees it in the panel.", (sec) => {
  sec.appendChild(gmPanel('Muse', [janelleDraft]));
});

section('components', 'Rejected turn — sent back with a reason', "A turn the GM refused. The pink note under it is the GM's reason, which the player sees.", (sec) => {
  sec.appendChild(gmPanel('Tyler', [rejectedTurn]));
});

section('components', "Ledger entry — a player's turn", "One finished turn in the table's history, with what was done in it.", (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 1, actor: 'Janelle', open: false, admin: false,
    actions: [
      { seq: 5, type: 'piece_spawned', text: 'Janelle spawned ○ → Board cell 1' },
    ],
  }));
});

section('components', 'Ledger entry — GM-approved turn', "A turn the GM approved into the history — note the “GM-approved” stamp in the header.", (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 2, actor: 'Tyler', open: false, admin: false, approvedFrom: 'pending-1',
    actions: [
      { seq: 6, type: 'piece_spawned', text: 'Tyler spawned ✕ → Board cell 5' },
    ],
  }));
});

section('components', 'Annotation — a note in the ledger', 'A written note recorded in the history (here, a GM ruling and the pass of play), shown in italic purple.', (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 3, actor: 'Muse', open: false, admin: false,
    actions: [
      { seq: 7, type: 'annotation', text: 'Approved: Tyler takes the centre. Janelle to play.' },
      { seq: 8, type: 'marker_set', text: 'Muse set marker current_turn = "Janelle"' },
    ],
  }));
});

section('components', 'Chat — a message in the ledger', 'Table chat lives inline in the history: a message is its own entry, rendered as a chat block with the speaker named — conversation, not a move. On the table page the ledger view can also be filtered to chat only, or to game entries only.', (sec) => {
  sec.appendChild(ledgerPanel({
    seq: 4, actor: 'Janelle', open: false, admin: false,
    actions: [
      { seq: 9, type: 'chat_posted', actor: 'Janelle', payload: { text: 'Can I take two of the same gem colour?' }, text: 'Can I take two of the same gem colour?' },
    ],
  }));
});

section('components', 'Ledger entry — table admin', 'Housekeeping entries, like claiming a seat, sit in the history apart from turns.', (sec) => {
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

section('components', 'Board canvas — components placed on a board', 'A board surface with drop zones across it: zones and supplies sit in the slots the setup declared (their `at`), inside a viewport you can zoom and pan. Card zones frame themselves tight around their cards — the nobles zone and the face-up slot below are exactly as big as the tiles in them, not as big as their slots. A counter the setup places on the board renders as a tile in its slot (the Splendor tab\'s prestige tiles are exactly that); a counter with no placement stays in the side panel.', (sec) => {
  sec.appendChild(boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [], 'Tyler')));
});

section('components', 'Board canvas — tight card zones', 'A card zone on a board hugs its contents: an empty slot (left) is a single card-sized outline — the drop target — and a zone accumulating cards (right) frames the row it holds, fanning the cards closer together rather than sprawling when the row would outgrow its declared maximum width.', (sec) => {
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
  sec.appendChild(boardEl(tightBoard, [tightBoard, emptyCardSlot, fanZone],
    makeView(fanCards, [], 'Tyler')));
});

section('components', 'Board canvas — a card in a board zone, with a ghost', "The face-up slot holds a real card; the faded card beside it is a pending GM turn's ghost, drawn on the board exactly as elsewhere — here, Tyler has drawn a card into the slot and it waits for the GM.", (sec) => {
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
  sec.appendChild(boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [drawTurn], 'Tyler')));
});

section('components', 'Board canvas — a player gem pool', 'Splendor held gems are physical tokens, not counters: a player takes them from the bank into their pool zone on the board. Tokens carry no placed position of their own, so the renderer arranges them in a neat grid inside the zone — rows wrapping within it — while pieces dealt to a spot (the nobles and cards above) keep the exact position they were given.', (sec) => {
  const poolBoard = { kind: 'board', id: 'canvas-pool', label: 'Canvas', width: 10, height: 4 };
  const poolZone = { kind: 'zone', id: 'g-pool', label: 'Player 1 — gem pool', at: { x: 0, y: 0, w: 7.5, h: 3.5 } };
  const poolBank = { ...canvasGems, at: { x: 8, y: 0, w: 2, h: 3.5 } };
  const GEM_PROTOS = [
    ['emerald', 'Emerald', '#1a9e54'], ['sapphire', 'Sapphire', '#2569c4'],
    ['ruby', 'Ruby', '#cf2e35'], ['diamond', 'Diamond', '#7d94a8'],
    ['onyx', 'Onyx', '#2b2b30'], ['gold', 'Gold', '#d9a41c'],
  ];
  const poolPieces = {};
  ['emerald', 'emerald', 'sapphire', 'ruby', 'ruby', 'diamond', 'onyx', 'gold'].forEach((key, i) => {
    const [, label, color] = GEM_PROTOS.find(([k]) => k === key);
    poolPieces[`gp${i}`] = {
      id: `gp${i}`, label, kind: 'gem', color,
      image: `/assets/splendor/gems/${key}.svg`, fromSupply: `gem-${key}`,
      location: { component: 'g-pool' },
    };
  });
  sec.appendChild(boardEl(poolBoard, [poolBoard, poolZone, poolBank],
    makeView(poolPieces, [], 'Tyler')));
});

section('components', 'Board canvas — the canvas colour', 'The surface is the setup\'s mat: a setup declares its canvas colour as `canvasColor` — and may add a `canvasImage`, an image painted over the canvas itself — and the surface, and everything behind the canvas, paints in the colour, so the whole screen reads as one continuous table surface. Undeclared, the canvas is cream — the colour the boards have always rendered in. Left: the same small board with no colour declared. Right: the same board under a setup declaring a deep red canvas. A game sets its mat in the setup editor\'s header — the declaration is the setup\'s, not the board\'s, so it survives deleting the board. (A board `color` written before the move is still read as a fallback under the setup colour.)', (sec) => {
  const colourBoard = { kind: 'board', id: 'canvas-colour', label: 'Canvas', width: 8, height: 4 };
  const colourZone = { kind: 'zone', id: 'g-colour-zone', label: 'Cards', holds: 'card', at: { x: 0.5, y: 0.25, w: 2.5, h: 3.5 } };
  const colourPieces = {
    cc1: { ...devCard, id: 'cc1', location: { component: 'g-colour-zone', x: 0.28, y: 0.1 } },
  };
  const rowEl = document.createElement('div');
  rowEl.className = 'story-pair';
  const cell = (caption, board, extraEnv) => {
    const c = document.createElement('div');
    c.className = 'pair-cell';
    const cap = document.createElement('p');
    cap.className = 'pair-caption';
    cap.textContent = caption;
    c.appendChild(cap);
    c.appendChild(boardEl(board, [board, colourZone], makeView(colourPieces, [], 'Tyler'), extraEnv));
    return c;
  };
  rowEl.appendChild(cell(`No colour declared — cream (${CANVAS_DEFAULT})`, colourBoard));
  rowEl.appendChild(cell('Setup colour declared — #7a2233', colourBoard, { canvasColor: '#7a2233' }));
  rowEl.appendChild(cell('Setup image over the cream default', colourBoard,
    { canvasImage: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='8' height='4'><rect width='8' height='4' fill='%237a4a21'/></svg>" }));
  sec.appendChild(rowEl);
});

// ---------------------------------------------------------------------------
// Tic-tac-toe tab — the bundled game in three states. The fixtures mirror
// setups/tic-tac-toe.json: the 3×3 grid 'board', x-supply / o-supply of
// five each, seats X "Crosses" and O "Noughts".
// ---------------------------------------------------------------------------

const tttSeats = [
  { id: 'X', label: 'Crosses', username: 'Tyler' },
  { id: 'O', label: 'Noughts', username: 'Janelle' },
];
function tttPiece(id, kind, label, supplyId, cell) {
  return { id, label, kind, fromSupply: supplyId, location: { component: 'board', cell } };
}

section('tic-tac-toe', 'Fresh table — empty board', 'A new tic-tac-toe table: empty grid, both supplies full, seats waiting to be claimed.', (sec) => {
  sec.appendChild(gridComponentEl(board, EMPTY_VIEW));
  const p = panel('Table');
  p.appendChild(supplyRowEl({ ...crossSupply, remaining: 5 }));
  p.appendChild(supplyRowEl({ ...noughtSupply, remaining: 5 }));
  p.appendChild(seatRowEl({ id: 'X', label: 'Crosses', username: null }));
  p.appendChild(seatRowEl({ id: 'O', label: 'Noughts', username: null }));
  sec.appendChild(p);
});

section('tic-tac-toe', 'Mid-game', 'Four moves in: Tyler holds the centre and a corner, Janelle the other two corners. Three pieces left in each supply, and the turn marker is with Tyler.', (sec) => {
  const pieces = {
    m1: tttPiece('m1', 'cross', '✕', 'x-supply', 4),
    m2: tttPiece('m2', 'cross', '✕', 'x-supply', 0),
    m3: tttPiece('m3', 'nought', '○', 'o-supply', 8),
    m4: tttPiece('m4', 'nought', '○', 'o-supply', 2),
  };
  sec.appendChild(gridComponentEl(board, makeView(pieces, [], 'Tyler')));
  const p = panel('Table');
  const status = document.createElement('div');
  status.textContent = statusText({
    setupName: 'Tic-Tac-Toe', gmMode: false, gmUsername: null,
    markers: { current_turn: 'Tyler' }, pending: [],
    ledger: { entryCount: 4, actionCount: 4, openEntry: null },
  }, 'Tyler');
  p.appendChild(status);
  const markers = document.createElement('div');
  markers.innerHTML = markerRowsHtml({ current_turn: 'Tyler' });
  p.appendChild(markers);
  for (const seat of tttSeats) p.appendChild(seatRowEl(seat));
  p.appendChild(supplyRowEl({ ...crossSupply, remaining: 3 }));
  p.appendChild(supplyRowEl({ ...noughtSupply, remaining: 3 }));
  sec.appendChild(p);
});

section('tic-tac-toe', 'Finished game', 'Tyler takes the top row — three in a row. The board is full of the story, and the ledger entry underneath is how the GM recorded the end of the game.', (sec) => {
  const pieces = {
    f1: tttPiece('f1', 'cross', '✕', 'x-supply', 0),
    f2: tttPiece('f2', 'cross', '✕', 'x-supply', 1),
    f3: tttPiece('f3', 'cross', '✕', 'x-supply', 2),
    f4: tttPiece('f4', 'cross', '✕', 'x-supply', 4),
    f5: tttPiece('f5', 'nought', '○', 'o-supply', 3),
    f6: tttPiece('f6', 'nought', '○', 'o-supply', 6),
  };
  sec.appendChild(gridComponentEl(board, makeView(pieces, [], 'Tyler')));
  sec.appendChild(ledgerPanel({
    seq: 7, actor: 'Muse', open: false, admin: false,
    actions: [
      { seq: 21, type: 'annotation', text: 'Tyler takes the top row — three in a row. Game over.' },
    ],
  }));
});

// ---------------------------------------------------------------------------
// Splendor tab — the bundled game in four states. The component fixtures
// mirror setups/splendor.json: same ids, labels, kinds, `holds`
// designations and placements — the player areas included (Tyler's
// layout, drafted here through the day on 16 Dec 2026 and saved into
// the config once he approved it): the gem pools at the height their
// content needs, the band components inset inside their frames with a
// clean margin (no pool touching the frame border), each frame
// declaring its seat so it carries the player's name as a title on
// its top border, and the band's left edge given to two columns
// behind the divider: the gold column, where the gold pool stays at
// the top with the player's nobles zone beneath it (won nobles
// cascade downward there, overlapping, each tile's score showing on
// its top strip), and beside it the reserved column, which spans the
// band's full height and stacks its reserved cards one below another
// at full size — no overlap, each card wholly visible. The gallery
// test pins the fixtures' placements against the config's, so the two
// cannot drift silently. Card faces are illustrative prototypes in
// the same declared-data style.
// ---------------------------------------------------------------------------

const SP_GEMS = {
  emerald: ['Emerald', '#1a9e54'], sapphire: ['Sapphire', '#2569c4'],
  ruby: ['Ruby', '#cf2e35'], diamond: ['Diamond', '#7d94a8'],
  onyx: ['Onyx', '#2b2b30'], gold: ['Gold', '#d9a41c'],
};
// The pools' declared display names, as in setups/splendor.json: the
// friendly name a pool displays as (its label stays the internal name).
const SP_DISPLAY = {
  emerald: 'Emeralds', sapphire: 'Sapphires', ruby: 'Rubies',
  diamond: 'Diamonds', onyx: 'Onyx', gold: 'Gold',
};
const SP_ROMAN = { 1: 'I', 2: 'II', 3: 'III' };
const SP_TIER_BACK = { 1: '#2e7d46', 2: '#c99612', 3: '#2456a8' };
// The fixture seats: Tyler at P1 (bottom band), Janelle at P2 (top
// band) — the names the frame titles and the prestige counters show.
const SP_SEATS = [
  { id: 'P1', label: 'Player 1', username: 'Tyler' },
  { id: 'P2', label: 'Player 2', username: 'Janelle' },
];
const spBoardComp = { kind: 'board', id: 'table-board', label: 'Splendor table', width: 19, height: 30.25 };

function spCost(spec) {
  return spec.map(([gem, count]) => {
    const [, color] = SP_GEMS[gem];
    return { gem, count, color, image: `/assets/splendor/gems/${gem}.svg` };
  });
}
function spCard(id, tier, gem, points, costSpec, component, positioned = true) {
  const [label, color] = SP_GEMS[gem];
  const piece = {
    id, kind: 'card', label: `Tier ${SP_ROMAN[tier]} · ${label}`, tier, fromSupply: `deck-${tier}`,
    bonus: { gem, color, image: `/assets/splendor/gems/${gem}.svg` },
    points, cost: spCost(costSpec),
    location: { component },
  };
  if (positioned) piece.location = { component, x: 0.28, y: 0.1 };
  return piece;
}
function spNoble(id, n, costSpec, component, x) {
  const piece = {
    id, kind: 'noble', label: `Noble ${n}`, fromSupply: 'noble-deck', points: 3,
    cost: spCost(costSpec), location: { component },
  };
  // A noble dealt to a spread (the nobles row) carries its spot; a won
  // noble resting in a player's nobles zone arrives spotless, like a
  // bought card, so the zone's vertical fan lays it out.
  if (x != null) piece.location = { component, x, y: 0.05 };
  return piece;
}
// The full component set for one Splendor state: the board, the bank as a
// 2×3 block beside the tiers, the decks, the noble deck, and every zone —
// at the real config's placements, the player bands included, exactly
// as described in the tab header above. Each
// player's band is the config's five colour columns (pool above
// bought-cards zone, the zone declaring the vertical fan) plus, at the
// band's left edge behind the divider frame, two columns: the gold
// column — the gold pool at its top, exactly where the live layout
// keeps it, with the player's nobles zone beneath it (won nobles
// cascade downward there, overlapping, each tile's score showing on
// its top strip) — and the reserved column, whose zone spans the
// band's full height and stacks its reserved cards one below another
// at full size, no overlap, each wholly visible (the `stack`
// display). The reserved column is exactly as tall as it needs to be:
// the on-zone title's strip plus three full cards and their padding
// is 392px, precisely the band's inner height — the band and the
// board did not have to grow to hold it. The pools — bank and players'
// alike — are supplies: a player's holdings are their pools' `remaining`
// counts, passed in as `pools` ({ 1: {gem: n, ...}, 2: {...} }). Every
// zone declares title: false, as in the config — except the reserved
// zones, which declare title: 'Reserved' (shown on the zone itself) —
// and every pool declares its gem's colour and its friendly display
// name on the component itself, as every bought-cards zone declares
// its colour (the reserved and nobles zones declare no colour).
function spComponents(bank, decks, nobleDeckLeft, pools, prestige) {
  const comps = [spBoardComp];
  // Player areas, as in the config: every band component sits 0.2
  // units inside its frame on every side — nothing touches the border
  // (an earlier layout had the top player's pools ON the frame's top
  // and left edges, the gold pool clipping the corner). The top frame
  // starts 0.3 below the board's top edge so its title, which
  // straddles the border, is not clipped by the surface edge. Each
  // frame declares its seat: the title it renders is that seat's
  // player.
  const frameAt = {
    2: { x: 0, y: 0.3, w: 18.7, h: 8.65 }, 1: { x: 0, y: 21.5, w: 18.7, h: 8.65 },
  };
  const dividerAt = {
    2: { x: 5.485, y: 0.5, w: 0.08, h: 8.25 }, 1: { x: 5.485, y: 21.7, w: 0.08, h: 8.25 },
  };
  for (const p of [1, 2]) {
    comps.push({ kind: 'frame', id: `p${p}-frame`, label: `Player ${p} area`, seat: `P${p}`, at: frameAt[p] });
    comps.push({ kind: 'frame', id: `p${p}-divider`, label: `Player ${p} reserved divider`, at: dividerAt[p] });
  }
  const bankAt = {
    emerald: { x: 11.75, y: 12.1 }, sapphire: { x: 14.5, y: 12.1 },
    ruby: { x: 11.75, y: 14.5 }, diamond: { x: 14.5, y: 14.5 },
    onyx: { x: 11.75, y: 16.9 }, gold: { x: 14.5, y: 16.9 },
  };
  for (const [key, at] of Object.entries(bankAt)) {
    const [label, color] = SP_GEMS[key];
    comps.push({
      kind: 'supply', id: `gem-${key}`,
      label: key === 'gold' ? 'Gold gems (wild)' : `${label} gems`,
      displayName: SP_DISPLAY[key],
      count: key === 'gold' ? 5 : 4, remaining: bank[key], color,
      piece: { kind: 'gem', label, color, image: `/assets/splendor/gems/${key}.svg` },
      at: { ...at, w: 2.6, h: 2.25 },
    });
  }
  const tierY = { 3: 12.1, 2: 15.15, 1: 18.2 };
  for (const tier of [1, 2, 3]) {
    comps.push({
      kind: 'supply', id: `deck-${tier}`, label: `Tier ${SP_ROMAN[tier]} deck`,
      remaining: decks[tier], pieces: [],
      piece: { kind: 'card-back', label: `Tier ${SP_ROMAN[tier]}`, color: SP_TIER_BACK[tier], image: `/assets/splendor/backs/card-back-${tier}.svg` },
      at: { x: 0, y: tierY[tier], w: 2, h: 2.9 },
    });
    for (let slot = 1; slot <= 4; slot++) {
      comps.push({
        kind: 'zone', id: `tier-${tier}-slot-${slot}`, label: `Tier ${SP_ROMAN[tier]} — slot ${slot}`,
        holds: 'card', title: false, at: { x: 2.15 + (slot - 1) * 2.4, y: tierY[tier], w: 2.25, h: 2.9 },
      });
    }
  }
  comps.push({
    kind: 'supply', id: 'noble-deck', label: 'Nobles deck', remaining: nobleDeckLeft, pieces: [],
    piece: { kind: 'noble-back', label: 'Noble', color: '#4a2d6e', image: '/assets/splendor/backs/noble-back.svg' },
    at: { x: 0, y: 9.05, w: 2, h: 2.9 },
  });
  comps.push({
    kind: 'zone', id: 'nobles', label: 'Nobles', holds: 'card', title: false,
    at: { x: 2.15, y: 9.05, w: 6, h: 2.9 },
  });
  // The bought-cards zones carry the config's declared order, as in
  // setups/splendor.json: 'arrival' — cards line up in the order they
  // were bought, the latest purchase at the front of the fan (the
  // bottom of the cascade, fully visible, cost and all). The fixtures
  // below insert each column's cards in purchase order, which is the
  // order an 'arrival' zone renders when the view carries no ledger
  // ranks, as here.
  const columnOrder = ['diamond', 'sapphire', 'emerald', 'ruby', 'onyx'];
  const bandY = { 2: { pool: 0.5, cards: 2.75 }, 1: { pool: 21.7, cards: 23.95 } };
  for (const p of [1, 2]) {
    const band = bandY[p];
    const held = (pools && pools[p]) || {};
    comps.push({
      kind: 'supply', id: `p${p}-gems-gold`, label: `Player ${p} — Gold pool`,
      displayName: SP_DISPLAY.gold,
      count: 0, remaining: held.gold || 0, color: SP_GEMS.gold[1],
      piece: { kind: 'gem', label: 'Gold', color: SP_GEMS.gold[1], image: '/assets/splendor/gems/gold.svg' },
      at: { x: 0.2, y: band.pool, w: 2.4, h: 2 },
    });
    // Beneath the gold pool, in the same column: the player's nobles
    // zone — the home for nobles they have won, declaring the
    // vertical fan so the tiles cascade downward, overlapping, each
    // tile's top strip (its score) staying visible however many pile
    // up. It takes the rest of the column's height, the bought-cards
    // row's span. Its sort keeps the cascade's order deterministic:
    // points, then the tile's name. It declares no title and no
    // colour — it reads by its place in the column and by the tiles
    // themselves.
    comps.push({
      kind: 'zone', id: `p${p}-nobles`, label: `Player ${p} — Nobles`,
      holds: 'card', fan: 'vertical', sort: ['points', 'label'],
      title: false, at: { x: 0.2, y: band.cards, w: 2.4, h: 6 },
    });
    // Beside the gold column: the reserved column. Its zone spans
    // the band's full height and declares the stack display — its
    // cards (at most three, as Splendor allows) sit one below
    // another at full size under the on-zone "Reserved" title, no
    // overlap, each wholly visible, in the config's reserved sort
    // order. Title strip + three full cards + padding is exactly the
    // band's inner height, so the column fits without the band
    // growing.
    comps.push({
      kind: 'zone', id: `p${p}-reserved`, label: `Player ${p} — reserved cards`,
      holds: 'card', stack: 'vertical',
      sort: ['points', 'tier', { key: 'bonus.gem', order: ['emerald', 'sapphire', 'ruby', 'diamond', 'onyx'] }],
      title: 'Reserved', at: { x: 2.75, y: band.pool, w: 2.4, h: 8.25 },
    });
    columnOrder.forEach((key, i) => {
      const x = Math.round((5.9 + 2.55 * i) * 100) / 100;
      const [label, color] = SP_GEMS[key];
      comps.push({
        kind: 'supply', id: `p${p}-gems-${key}`, label: `Player ${p} — ${label} pool`,
        displayName: SP_DISPLAY[key],
        count: 0, remaining: held[key] || 0, color,
        piece: { kind: 'gem', label, color, image: `/assets/splendor/gems/${key}.svg` },
        at: { x, y: band.pool, w: 2.4, h: 2 },
      });
      comps.push({
        kind: 'zone', id: `p${p}-cards-${key}`, label: `Player ${p} — ${label} cards`,
        holds: 'card', fan: 'vertical', sort: 'arrival', title: false, color,
        at: { x, y: band.cards, w: 2.4, h: 6 },
      });
    });
  }
  // The prestige counters, placed on the board as tiles in the empty
  // strip right of the nobles row — P1's left, P2's right — exactly
  // as setups/splendor.json declares them (the anti-drift pin in the
  // test suite holds these placements to the config's).
  const prestigeAt = {
    1: { x: 8.45, y: 9.2, w: 4.9, h: 2.6 }, 2: { x: 13.55, y: 9.2, w: 4.9, h: 2.6 },
  };
  for (const p of [1, 2]) {
    comps.push({
      kind: 'counter', id: `p${p}-prestige`, label: `P${p} Prestige`, seat: `P${p}`,
      value: (prestige && prestige[p - 1]) || 0, at: prestigeAt[p],
    });
  }
  return comps;
}

function spStateSection(name, note, { bank, decks, nobleDeckLeft, pieces, prestige, pools }) {
  section('splendor', name, note, (sec) => {
    sec.appendChild(boardEl(spBoardComp, spComponents(bank, decks, nobleDeckLeft, pools, prestige),
      makeView(pieces, [], 'Tyler', SP_SEATS)));
  });
}

// Fresh deal: twelve face-up cards, three nobles, full bank, empty pools.
{
  const pieces = {};
  const deal = [
    [3, 'sapphire', 3, [['sapphire', 3], ['emerald', 3], ['ruby', 3]]],
    [3, 'ruby', 3, [['ruby', 3], ['diamond', 3], ['onyx', 3]]],
    [3, 'emerald', 4, [['diamond', 3], ['sapphire', 3], ['ruby', 3], ['onyx', 1]]],
    [3, 'onyx', 5, [['diamond', 7]]],
    [2, 'diamond', 2, [['sapphire', 1], ['emerald', 4], ['onyx', 2]]],
    [2, 'onyx', 2, [['diamond', 3], ['ruby', 2], ['emerald', 2]]],
    [2, 'sapphire', 1, [['sapphire', 2], ['emerald', 2], ['ruby', 3]]],
    [2, 'ruby', 2, [['emerald', 3], ['onyx', 3]]],
    [1, 'emerald', 0, [['sapphire', 1], ['ruby', 1], ['onyx', 1]]],
    [1, 'sapphire', 0, [['emerald', 1], ['diamond', 1], ['onyx', 1]]],
    [1, 'ruby', 0, [['emerald', 2], ['diamond', 1]]],
    [1, 'diamond', 0, [['ruby', 2], ['onyx', 1]]],
  ];
  deal.forEach(([tier, gem, points, cost], i) => {
    const slot = (i % 4) + 1;
    pieces[`fd${i}`] = spCard(`fd${i}`, tier, gem, points, cost, `tier-${tier}-slot-${slot}`);
  });
  pieces.fn1 = spNoble('fn1', 1, [['emerald', 4], ['ruby', 4]], 'nobles', 0.02);
  pieces.fn2 = spNoble('fn2', 2, [['sapphire', 4], ['diamond', 4]], 'nobles', 0.35);
  pieces.fn3 = spNoble('fn3', 3, [['onyx', 3], ['ruby', 3], ['emerald', 3]], 'nobles', 0.68);
  spStateSection('Fresh deal', 'The player areas as the setup deals them: the pools are the height their content needs, every band component sits inside its frame with a clean margin (nothing touches the border), and each frame carries its player\'s name on its top border: Janelle above, Tyler below. A new two-player game as the setup deals it: twelve face-up cards across the three tiers, three nobles, the bank full (four of each colour, five gold), and every player pool empty. The prestige counters ride on the board as tiles in the strip beside the nobles row — P1\'s left, P2\'s right, each named for its player. Note the pools: they are supplies, like the bank\'s — a player\'s holdings are the counts in their six pools — and empty or not, each is shaded and outlined in its gem\'s colour, so its colour reads at a glance. Each pool goes by its friendly name — "Diamonds", "Rubies", "Gold" — with its stock shown as a bold count beside the gem, or "Empty"; the bought-card zones are shaded in their colour too, so an empty column still says which colour belongs there. At the band\'s left, behind its divider, stand two columns: the gold column — the gold pool at its top, where it has always sat, with the player\'s nobles zone beneath it, where each noble they win will cascade downward, overlapping, its score showing on its top strip — and the reserved column: the one titled zone on the table, "Reserved" written on the zone itself, spanning the band\'s full height, its reserved cards stacked one below another at full size — no overlap, each wholly visible. Note the card faces too: each is washed with a light tint of the colour it declares — the same colour as its border — so the bonus reads at a glance.',
    { bank: { emerald: 4, sapphire: 4, ruby: 4, diamond: 4, onyx: 4, gold: 5 },
      decks: { 1: 36, 2: 26, 3: 16 }, nobleDeckLeft: 7, pieces, prestige: [0, 0],
      pools: { 1: {}, 2: {} } });
}

// Mid-game: gems in both pools, cards bought and reserved, one noble gone.
// Factored as a state builder because the split-view draft story below
// renders this same position through the pane cameras.
function spMidGameState() {
  const pieces = {};
  const slots = [
    [3, 'diamond', 4, [['sapphire', 3], ['emerald', 3], ['onyx', 3]]],
    [3, 'sapphire', 3, [['sapphire', 3], ['emerald', 3], ['ruby', 3]]],
    [3, 'emerald', 3, [['emerald', 3], ['ruby', 3], ['diamond', 3]]],
    [3, 'ruby', 4, [['onyx', 7]]],
    [2, 'emerald', 2, [['ruby', 1], ['diamond', 4], ['sapphire', 2]]],
    [2, 'ruby', 1, [['emerald', 3], ['diamond', 2]]],
    [2, 'diamond', 2, [['sapphire', 1], ['emerald', 4], ['onyx', 2]]],
    [2, 'onyx', 1, [['sapphire', 3], ['ruby', 2]]],
    [1, 'diamond', 0, [['emerald', 1], ['sapphire', 1], ['ruby', 1]]],
    [1, 'emerald', 0, [['sapphire', 1], ['ruby', 1], ['onyx', 1]]],
    [1, 'onyx', 0, [['emerald', 2], ['sapphire', 1]]],
    [1, 'sapphire', 0, [['diamond', 2], ['ruby', 1]]],
  ];
  slots.forEach(([tier, gem, points, cost], i) => {
    const slot = (i % 4) + 1;
    pieces[`md${i}`] = spCard(`md${i}`, tier, gem, points, cost, `tier-${tier}-slot-${slot}`);
  });
  pieces.mn1 = spNoble('mn1', 4, [['diamond', 4], ['onyx', 4]], 'nobles', 0.02);
  pieces.mn2 = spNoble('mn2', 5, [['emerald', 3], ['sapphire', 3], ['ruby', 3]], 'nobles', 0.35);
  // Player 1: two bought cards (1 + 2 = 3 prestige), one reserved, four tokens.
  pieces.mb1 = spCard('mb1', 2, 'sapphire', 1, [['sapphire', 2], ['emerald', 2], ['ruby', 3]], 'p1-cards-sapphire', false);
  pieces.mb2 = spCard('mb2', 2, 'emerald', 2, [['ruby', 1], ['diamond', 4], ['sapphire', 2]], 'p1-cards-emerald', false);
  pieces.mr1 = spCard('mr1', 1, 'ruby', 0, [['emerald', 2], ['diamond', 1]], 'p1-reserved', false);
  // Player 2: one bought card (2) and a noble (3) = 5 prestige, three tokens.
  pieces.mu1 = spCard('mu1', 3, 'diamond', 2, [['emerald', 5], ['sapphire', 3]], 'p2-cards-diamond', false);
  pieces.mu2 = spNoble('mu2', 1, [['emerald', 4], ['ruby', 4]], 'p2-nobles');
  return {
    bank: { emerald: 2, sapphire: 2, ruby: 3, diamond: 3, onyx: 4, gold: 4 },
    decks: { 1: 33, 2: 24, 3: 15 }, nobleDeckLeft: 7, pieces, prestige: [3, 5],
    pools: { 1: { emerald: 2, ruby: 1, gold: 1 }, 2: { sapphire: 2, diamond: 1 } },
  };
}
{
  const s = spMidGameState();
  spStateSection('Mid-game', 'A game under way: Player 1\'s pools hold four tokens (two emerald, a ruby, a gold) and they have bought two cards (3 prestige) with a third reserved; Player 2 has bought one card and taken a noble (5 prestige) — the noble rests in their nobles zone, beneath their gold pool — with three tokens in their pools. The bank shows what has been taken, the face-up slots have refilled with new cards, and one noble has left the row.', s);
}

// Late game: full bought rows, a noble each, thin decks, low bank.
{
  const pieces = {};
  const slots = [
    [3, 'ruby', 5, [['ruby', 7]]],
    [3, 'emerald', 4, [['diamond', 3], ['sapphire', 3], ['ruby', 3], ['onyx', 1]]],
    [3, 'sapphire', 3, [['sapphire', 3], ['emerald', 3], ['ruby', 3]]],
    [3, 'diamond', 4, [['emerald', 3], ['ruby', 3], ['onyx', 3]]],
    [2, 'onyx', 2, [['diamond', 3], ['ruby', 2], ['emerald', 2]]],
    [2, 'diamond', 1, [['onyx', 3], ['sapphire', 2]]],
    [2, 'ruby', 2, [['emerald', 3], ['onyx', 3]]],
    [2, 'emerald', 1, [['diamond', 2], ['sapphire', 3]]],
    [1, 'sapphire', 0, [['emerald', 1], ['diamond', 1], ['onyx', 1]]],
    [1, 'ruby', 0, [['emerald', 2], ['diamond', 1]]],
    [1, 'diamond', 0, [['ruby', 2], ['onyx', 1]]],
    [1, 'emerald', 0, [['sapphire', 1], ['ruby', 1], ['onyx', 1]]],
  ];
  slots.forEach(([tier, gem, points, cost], i) => {
    const slot = (i % 4) + 1;
    pieces[`ld${i}`] = spCard(`ld${i}`, tier, gem, points, cost, `tier-${tier}-slot-${slot}`);
  });
  pieces.ln1 = spNoble('ln1', 6, [['sapphire', 3], ['diamond', 3], ['onyx', 3]], 'nobles', 0.02);
  // Player 1: seven bought cards (13 prestige) plus a noble (3) = 16.
  [[3, 'sapphire', 3], [2, 'emerald', 2], [2, 'ruby', 2], [2, 'diamond', 2],
   [1, 'onyx', 2], [1, 'sapphire', 1], [1, 'emerald', 1]].forEach(([tier, gem, points], i) => {
    pieces[`lb${i}`] = spCard(`lb${i}`, tier, gem, points, [['emerald', 1]], `p1-cards-${gem}`, false);
  });
  pieces.lb7 = spNoble('lb7', 2, [['sapphire', 4], ['diamond', 4]], 'p1-nobles');
  // Player 2: six bought cards (10 prestige) plus a noble (3) = 13.
  [[3, 'onyx', 3], [2, 'sapphire', 2], [2, 'emerald', 2], [1, 'ruby', 1],
   [1, 'diamond', 1], [1, 'sapphire', 1]].forEach(([tier, gem, points], i) => {
    pieces[`lu${i}`] = spCard(`lu${i}`, tier, gem, points, [['ruby', 1]], `p2-cards-${gem}`, false);
  });
  pieces.lu6 = spNoble('lu6', 3, [['onyx', 3], ['ruby', 3], ['emerald', 3]], 'p2-nobles');
  spStateSection('Late game', 'Near the end: Player 1 has crossed 15 (16 prestige — seven bought cards and a noble) so the final round is triggered; Player 2 sits on 13. The bought cards stand in their colour columns, fanned downward so each card\'s colour and points stay visible at its top; within a column they sit in the order they were bought, the latest purchase at the front of the fan — the bottom of the cascade, fully visible, cost and all — and each won noble rests in its owner\'s nobles zone, beneath the gold pool. The decks are thin, the bank is low, and one noble remains unclaimed.',
    { bank: { emerald: 1, sapphire: 0, ruby: 2, diamond: 1, onyx: 2, gold: 1 },
      decks: { 1: 30, 2: 18, 3: 9 }, nobleDeckLeft: 7, pieces, prestige: [16, 13],
      pools: { 1: { emerald: 1, ruby: 1, gold: 1 }, 2: { sapphire: 1, onyx: 1 } } });
}

// End game: the worst case — a deliberately over-full board, past the
// winning score, so crowding can be judged at its extreme. Both
// players' fans are packed (Player 1's emerald column holds eight
// cards, enough to push the cascade to its tightest step), the
// reserved zones are occupied, Player 1 has taken two nobles (stacked
// in their nobles zone) and Player 2 one, the bank is nearly dry and
// the decks are almost gone.
{
  const pieces = {};
  const slots = [
    [3, 'onyx', 5, [['diamond', 7]]],
    [3, 'diamond', 4, [['emerald', 3], ['ruby', 3], ['onyx', 3]]],
    [3, 'emerald', 4, [['diamond', 3], ['sapphire', 3], ['ruby', 3], ['onyx', 1]]],
    [3, 'sapphire', 3, [['sapphire', 3], ['emerald', 3], ['ruby', 3]]],
    [2, 'ruby', 2, [['emerald', 3], ['onyx', 3]]],
    [2, 'diamond', 1, [['onyx', 3], ['sapphire', 2]]],
    [2, 'onyx', 2, [['diamond', 3], ['ruby', 2], ['emerald', 2]]],
    [2, 'sapphire', 1, [['sapphire', 2], ['emerald', 2], ['ruby', 3]]],
    [1, 'emerald', 0, [['sapphire', 1], ['ruby', 1], ['onyx', 1]]],
    [1, 'ruby', 0, [['emerald', 2], ['diamond', 1]]],
    [1, 'sapphire', 0, [['emerald', 1], ['diamond', 1], ['onyx', 1]]],
    [1, 'diamond', 0, [['ruby', 2], ['onyx', 1]]],
  ];
  slots.forEach(([tier, gem, points, cost], i) => {
    const slot = (i % 4) + 1;
    pieces[`ed${i}`] = spCard(`ed${i}`, tier, gem, points, cost, `tier-${tier}-slot-${slot}`);
  });
  pieces.en1 = spNoble('en1', 7, [['emerald', 3], ['sapphire', 3], ['diamond', 3]], 'nobles', 0.02);
  // Player 1: 19 bought cards (19 prestige) plus two nobles (6) = 25.
  const p1Bought = {
    emerald: [[1, 0], [1, 0], [1, 0], [2, 1], [2, 1], [2, 1], [3, 2], [3, 2]],
    sapphire: [[1, 0], [1, 0], [2, 1], [2, 1], [3, 2]],
    ruby: [[1, 0], [2, 1], [2, 1], [3, 2]],
    diamond: [[1, 0], [2, 1], [3, 2]],
    onyx: [[1, 0], [2, 1]],
  };
  let eb = 0;
  for (const [gem, cards] of Object.entries(p1Bought)) {
    for (const [tier, points] of cards) {
      pieces[`eb${eb}`] = spCard(`eb${eb}`, tier, gem, points, [['emerald', 1]], `p1-cards-${gem}`, false);
      eb++;
    }
  }
  pieces.ebN = spNoble('ebN', 2, [['sapphire', 4], ['diamond', 4]], 'p1-nobles');
  pieces.ebN2 = spNoble('ebN2', 8, [['emerald', 4], ['sapphire', 4]], 'p1-nobles');
  pieces.er0 = spCard('er0', 2, 'ruby', 1, [['emerald', 3], ['diamond', 2]], 'p1-reserved', false);
  pieces.er1 = spCard('er1', 1, 'sapphire', 0, [['diamond', 2], ['ruby', 1]], 'p1-reserved', false);
  pieces.er2 = spCard('er2', 3, 'onyx', 3, [['diamond', 3], ['ruby', 2], ['emerald', 2]], 'p1-reserved', false);
  // Player 2: 20 bought cards (20 prestige) plus a noble (3) = 23.
  const p2Bought = {
    ruby: [[1, 0], [1, 0], [1, 1], [2, 1], [2, 1], [3, 2], [3, 3]],
    onyx: [[1, 0], [1, 0], [2, 1], [2, 1], [3, 2]],
    diamond: [[1, 0], [2, 1], [2, 1], [3, 2]],
    emerald: [[1, 0], [2, 1], [3, 2]],
    sapphire: [[1, 0], [2, 1]],
  };
  let eu = 0;
  for (const [gem, cards] of Object.entries(p2Bought)) {
    for (const [tier, points] of cards) {
      pieces[`eu${eu}`] = spCard(`eu${eu}`, tier, gem, points, [['ruby', 1]], `p2-cards-${gem}`, false);
      eu++;
    }
  }
  pieces.euN = spNoble('euN', 3, [['onyx', 3], ['ruby', 3], ['emerald', 3]], 'p2-nobles');
  pieces.eur0 = spCard('eur0', 1, 'diamond', 0, [['emerald', 1], ['sapphire', 1], ['ruby', 1]], 'p2-reserved', false);
  pieces.eur1 = spCard('eur1', 2, 'emerald', 2, [['ruby', 1], ['diamond', 4], ['sapphire', 2]], 'p2-reserved', false);
  spStateSection('End game', 'The worst case, on purpose: a board played past the winning score so the crowding can be judged at its extreme. Player 1 (25 prestige) has nineteen bought cards — eight of them emerald, a column full enough to squeeze the fan\'s cascade to its tightest step — plus two nobles overlapping in their nobles zone beneath the gold pool, both scores showing on their top strips, and a full set of three reserved cards stacked in their reserved column, each wholly visible; Player 2 (23) has twenty cards, a noble in their nobles zone and two reserved. Some pools are stocked, others sit empty (still shaded in their colour), the bank is nearly dry — two colours and the gold are gone — the decks are almost exhausted, and one noble is still unclaimed.',
    { bank: { emerald: 0, sapphire: 1, ruby: 0, diamond: 2, onyx: 1, gold: 0 },
      decks: { 1: 9, 2: 5, 3: 1 }, nobleDeckLeft: 5, pieces, prestige: [25, 23],
      pools: { 1: { emerald: 3, sapphire: 2, onyx: 1, gold: 1 }, 2: { ruby: 2, diamond: 2, sapphire: 1 } } });
}

// ---------------------------------------------------------------------------
// DRAFT — canvas split views (Tyler reviewing, 18 Dec 2026): the
// proposed split rendering of this same table. The declaration below
// is the one the live Splendor setup would carry — canvas views
// derived from the setup's own geometry (the main view is the shared
// strip between the two player frames: nobles, decks, the three tier
// rows, the bank, the prestige tiles; each player view is exactly
// its frame's rect) — but it lives ONLY in this story: no live setup
// declares views yet, so no live table renders this way. The panes
// are built by the shared split-view module (web/splitview.js) — the
// same code the live table renders through — over the mid-game
// position above, so what is judged here is the real rendering:
// panes flush edge to edge, the main board pane over a player pane
// bound to both player views (the switcher cycles them; Mine returns
// to Tyler's area, the viewer here), each pane with its own zoom —
// the 🔍 in a pane's header hides the zoom clusters — and the frame
// toggle below switches the demo between a phone shape and a
// desktop shape (portrait stacks the panes, landscape sits them
// side by side — the arrangement follows the frame's shape, not
// its width). Like the other Splendor stories the
// fixture is inert; on a live table the same panes take drags and
// taps across panes.
// ---------------------------------------------------------------------------
const SP_VIEWS = [
  { id: 'main', name: 'Main board', rect: { x: 0, y: 8.95, w: 19, h: 12.55 } },
  { id: 'p1', name: 'Player 1', seat: 'P1', rect: { x: 0, y: 21.5, w: 18.7, h: 8.65 } },
  { id: 'p2', name: 'Player 2', seat: 'P2', rect: { x: 0, y: 0.3, w: 18.7, h: 8.65 } },
];
const SP_SPLIT = { clip: 'hard', panes: [{ views: ['main'] }, { views: ['p1', 'p2'] }] };
{
  const s = spMidGameState();
  section('splendor', 'Split view — mid-game (draft)', 'DRAFT (under review): the mid-game position above, rendered as split views — the proposed way a Splendor table would divide its canvas. The whole board is still there; each pane is a camera onto it. The top pane shows the Main board view (the shared strip: nobles, decks, tiers, bank, prestige tiles); the bottom pane is bound to the two player views and opens on Tyler\'s area — cycle it with the ‹ › switcher to Janelle\'s, and ⌂ Mine brings it back. The panes sit flush, edge to edge, with no framing between them; a pane\'s header is its only chrome, and each view keeps its own zoom (the − / + cluster in the pane\'s corner, Fit to return; the 🔍 in the header hides the clusters). Hard clip: a pane\'s window never leaves its view\'s rect. Each pane\'s box takes its view\'s own shape, so at the Fit zoom the window is exactly the rect — nothing outside the view shows. The toggle switches the frame between a phone shape (portrait — panes stacked) and a desktop shape (landscape — side by side): the arrangement follows the frame\'s shape, not its width. Space the views\' shapes cannot use is filled by the panes enlarging — each pane stretches, aspect exact, until a bound stops it: the frame\'s width, its height, or the panes together filling the axis — and whatever is still left sits at the end over the canvas colour, so the whole frame reads as one table surface. Nothing here is a mock: the panes are the shared split-view module rendering the real board builder, and the declaration above is the exact one proposed for the setup — it is simply not in the setup yet.', (sec) => {
    const panes = createSplitPanes({
      views: SP_VIEWS,
      split: SP_SPLIT,
      getSeats: () => SP_SEATS,
      username: 'Tyler',
      storage: typeof localStorage !== 'undefined' ? localStorage : null,
      setupId: 'splendor',
      surfaceColor: boardColorOf(spBoardComp),
    });
    const frame = document.createElement('div');
    frame.className = 'split-story-frame';
    frame.style.width = '760px';
    frame.appendChild(panes.build((cameraEnv) => boardEl(spBoardComp,
      spComponents(s.bank, s.decks, s.nobleDeckLeft, s.pools, s.prestige),
      makeView(s.pieces, [], 'Tyler', SP_SEATS), cameraEnv)));
    const controls = document.createElement('div');
    controls.className = 'split-story-controls';
    const mkBtn = (label, width) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        frame.style.width = width;
        panes.mountAll();
      });
      return b;
    };
    controls.append(mkBtn('Phone shape', '375px'), mkBtn('Desktop shape', '760px'));
    sec.append(controls, frame);
    splitMountFns.push(() => panes.mountAll());
    panes.mountAll();
  });
}

// ---------------------------------------------------------------------------
// Ninety-nine tab — the bundled card game in two states. The fixtures
// mirror setups/ninety-nine.json (the 3-player game): same board, ids,
// labels, `holds` designations and placements (the gallery test pins
// them against the real config). Cards are classic-deck prototypes —
// rank, suit, glyph and colour declared as data, faces drawn by the
// renderer.
// ---------------------------------------------------------------------------

const NN_SUITS = {
  '♠': ['spades', '#23232a'], '♥': ['hearts', '#c0272d'],
  '♦': ['diamonds', '#c0272d'], '♣': ['clubs', '#23232a'],
};
// The deck's declared canonical orders (setups/deck.mjs): suits by the
// Ninety-nine suit code, highest first; ranks at face value, ace high.
const NN_SUIT_ORDER = { clubs: 0, hearts: 1, spades: 2, diamonds: 3 };
const NN_RANK_ORDER = {
  '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, J: 11, Q: 12, K: 13, A: 14,
};
const nnBoardComp = { kind: 'board', id: 'table-board', label: 'Ninety-nine table', width: 17.5, height: 15.5 };
function nnCard(id, label, component) {
  const glyph = label.slice(-1);
  const [suit, color] = NN_SUITS[glyph];
  const rank = label.slice(0, -1);
  return {
    id, kind: 'playing-card', label, rank, suit, suitGlyph: glyph,
    color, suitOrder: NN_SUIT_ORDER[suit], rankOrder: NN_RANK_ORDER[rank],
    fromSupply: 'deck', location: { component },
  };
}
function nnComponents(deckRemaining) {
  const comps = [nnBoardComp, {
    kind: 'supply', id: 'deck', label: 'Deck', remaining: deckRemaining, pieces: [],
    piece: { kind: 'card-back', label: 'Deck', color: '#7a1f2b', image: '/assets/cards/card-back.svg' },
    at: { x: 0, y: 8, w: 2, h: 3.25 },
  }, {
    kind: 'zone', id: 'trick', label: 'Trick', holds: 'card', at: { x: 3, y: 8, w: 12, h: 3.25 },
  }, {
    kind: 'readout', id: 'trump-readout', label: 'Trump', marker: 'trump', at: { x: 15, y: 8, w: 2.5, h: 1.55 },
  }, {
    kind: 'readout', id: 'lead-readout', label: 'To lead', marker: 'lead', at: { x: 15, y: 9.7, w: 2.5, h: 1.55 },
  }];
  const rows = [['p2', 'Player 2', 0], ['p3', 'Player 3', 4], ['p1', 'Player 1', 12]];
  for (const [key, label, y] of rows) {
    comps.push({ kind: 'zone', id: `${key}-bid`, label: `${label} — bid cards`, holds: 'card', at: { x: 0, y, w: 6, h: 3.25 } });
    comps.push({ kind: 'zone', id: `${key}-hand`, label: `${label} — hand`, holds: 'card', sort: ['suitOrder', 'rankOrder'], at: { x: 2.5, y, w: 12, h: 3.25 } });
  }
  return comps;
}
// The fixture seats — the same names as the private-hand pair below:
// Tyler at P1, Janelle at P2, Sam at P3. The view carries them (and
// the markers) exactly as a live table's state read does, so the
// readout tiles show their markers' values and the seat-owned score
// counters show their players' names, as on a real table.
const NN_SEATS = [
  { id: 'P1', label: 'Player 1', username: 'Tyler' },
  { id: 'P2', label: 'Player 2', username: 'Janelle' },
  { id: 'P3', label: 'Player 3', username: 'Sam' },
];
function nnStateSection(name, note, { deckRemaining, pieces, scores, markers }) {
  section('ninety-nine', name, note, (sec) => {
    sec.appendChild(boardEl(nnBoardComp, nnComponents(deckRemaining),
      makeView(pieces, [], 'Tyler', NN_SEATS, markers)));
    const p = panel('Counters');
    ['p1', 'p2', 'p3'].forEach((key, i) => {
      p.appendChild(counterRowEl({
        kind: 'counter', id: `${key}-score`, seat: key.toUpperCase(),
        label: `${key.toUpperCase()} Score`, value: scores[i],
      }, undefined, NN_SEATS));
    });
    sec.appendChild(p);
  });
}

{
  const hands = {
    p1: ['A♠', 'K♠', '9♠', 'A♥', 'Q♥', '8♥', 'K♦', 'J♦', '7♦', 'A♣', '10♣', '6♣'],
    p2: ['Q♠', 'J♠', '7♠', 'K♥', 'J♥', '6♥', 'A♦', 'Q♦', '9♦', 'K♣', 'Q♣', '8♣'],
    p3: ['10♠', '8♠', '6♠', '10♥', '9♥', '7♥', '10♦', '8♦', '6♦', 'J♣', '9♣', '7♣'],
  };
  const pieces = {};
  for (const [key, labels] of Object.entries(hands)) {
    labels.forEach((label, i) => {
      pieces[`nh-${key}-${i}`] = nnCard(`nh-${key}-${i}`, label, `${key}-hand`);
    });
  }
  nnStateSection('Fresh deal', 'A new game dealt from the classic deck\'s 36-card pack (ranks 6 to ace): twelve cards in each hand, the deck empty, bid zones waiting. Each face is drawn from the card\'s declared rank, suit and colour — red suits over a pale rose tint, black suits over pale grey. The readout tiles show dashes: the first deal is played at no trump and nobody has led yet — the tiles show their markers, and neither marker is set.',
    { deckRemaining: 0, pieces, scores: [0, 0, 0], markers: {} });
}

{
  const pieces = {};
  const put = (prefix, labels, component) => {
    labels.forEach((label, i) => {
      pieces[`${prefix}${i}`] = nnCard(`${prefix}${i}`, label, component);
    });
  };
  // Bids are set aside (three each — their suits are the secret bids).
  put('nb1-', ['K♠', '7♦', '6♣'], 'p1-bid');
  put('nb2-', ['Q♥', '9♦', '8♣'], 'p2-bid');
  put('nb3-', ['10♥', 'A♦', '7♣'], 'p3-bid');
  // Two tricks played: Player 1 took the first, Player 3 the second —
  // the played cards went back into the deck (six cards are in it
  // again); on a live table each player's tricks counter counts them.
  // A third trick is in the centre: Player 2 led, Player 1 followed,
  // Player 3 is to play.
  put('nt-', ['J♦', 'K♦'], 'trick');
  put('nh1-', ['9♠', 'A♥', '8♥', 'J♠', 'Q♣', '6♠'], 'p1-hand');
  put('nh2-', ['7♠', '6♥', 'A♣', '10♣', 'Q♦', '8♦'], 'p2-hand');
  put('nh3-', ['8♠', '7♥', '10♦', '6♦', 'J♣', '9♣', 'K♣'], 'p3-hand');
  nnStateSection('Mid-game — a trick in the centre', 'Two tricks down: each player has set their three bid-cards aside (their suits encode the bids — a club is 3 tricks, a heart 2, a spade 1, a diamond 0), Player 1 and Player 3 have taken a trick each — the played cards went back into the deck — and a third trick sits in the centre waiting on Player 3. The hands line up in their declared sort order — grouped by suit (clubs, hearts, spades, diamonds), ascending rank within a suit — however the cards were dealt or played. The score counters carry the totals from earlier deals.',
    { deckRemaining: 6, pieces, scores: [24, 17, 31], markers: { trump: 'Hearts', lead: 'P2' } });
}

// Private hands — the same hand through the real per-viewer read path.
// The fixture builds a tiny runtime with the engine itself (a hand zone
// declaring `private: 'P1'`, five cards dealt in, Tyler claiming the
// seat), then reads it back with summarize() — the exact function the
// server's state read returns — once as the owner and once as an
// opponent. The two sections below render those two reads: nothing is
// faked for either view.
const nnPrivateRuntime = createRuntime({
  id: 'gallery-private-hand',
  name: 'Private hand fixture',
  seats: [{ id: 'P1', label: 'Player 1' }, { id: 'P2', label: 'Player 2' }],
  events: [
    {
      type: 'component_added',
      payload: {
        component: {
          id: 'p1-hand', kind: 'zone', label: 'Player 1 — hand', holds: 'card', private: 'P1',
        },
      },
    },
    ...['A♠', 'K♥', 'Q♦', '9♣', '7♥'].map((label) => {
      const glyph = label.slice(-1);
      const [suit, color] = NN_SUITS[glyph];
      return {
        type: 'piece_spawned',
        payload: {
          piece: {
            kind: 'playing-card', label, rank: label.slice(0, -1), suit, suitGlyph: glyph, color,
          },
          to: { component: 'p1-hand' },
        },
      };
    }),
  ],
}, 'gallery-private-hand', { gm: false, gmUsername: null, brief: null });
appendAction(nnPrivateRuntime, {
  type: 'seat_claimed', actor: 'Tyler', payload: { seat: 'P1', username: 'Tyler' },
});
const nnOwnerSummary = summarize(nnPrivateRuntime, 'Tyler');
const nnOpponentSummary = summarize(nnPrivateRuntime, 'Janelle');
const nnHandComp = nnOwnerSummary.components.find((c) => c.id === 'p1-hand');

section('ninety-nine', 'Private hand — the owner\'s view', 'A hand zone can be declared a private player area (the zone names its owning seat in the config). Read back as the seat\'s holder, the cards are simply there — faces, colours and all. This is the same summarize() read the live server returns; the fixture table was built and dealt by the engine itself. The zone belongs to Tyler\'s seat, so its title carries his name in place of "Player 1" — a claimed seat renames its areas.', (sec) => {
  sec.appendChild(zoneComponentEl(nnHandComp, makeView(nnOwnerSummary.pieces, [], 'Tyler', nnOwnerSummary.seats)));
});

section('ninety-nine', 'Private hand — an opponent\'s view', 'The SAME hand, read back as another player: the server returns face-down placeholders and the count — the cards\' identities are not in the payload at all, so no client could show them. The table\'s GM is the one other reader who sees the faces.', (sec) => {
  sec.appendChild(zoneComponentEl(nnHandComp, makeView(nnOpponentSummary.pieces, [], 'Janelle', nnOpponentSummary.seats)));
});


// ---------------------------------------------------------------------------
// Railroad Ink tab — the layout Tyler approved from this draft
// (gallery-first: he reviewed these scenes, the art was corrected
// against his physical board, and the live setup —
// setups/railroad-ink.json, generated by setups/build-railroad-ink.mjs
// from this tab's own art generator — was built once against it and
// launched for playtesting on 17 Dec 2026). The arrangement
// follows games/railroad-ink/design.md: a shared strip across the top
// — the dice tray on the left, the Round counter beside it — and the
// four player boards in a 2×2 grid below. Each board is a seat-titled
// frame holding, top to bottom, the player's six Special Route tiles,
// the 7×7 grid of cell zones, and the hand space. The frame declares
// BACKGROUND ART (the platform's board-background capability, Tyler
// 17 Dec 2026: "generate background and then map drop zones onto
// it"): one generated asset per board, in the physical board's
// spirit — the pale board, the 7×7 grid lines, the 12 Exits drawn
// OUTSIDE the grid's border, in the half-cell margin the asset leaves
// around the grid, in their track drawings (Highway amber, Railway
// steel blue, alternating clockwise from the top-leftmost = Highway,
// exactly as the brief lists them — Tyler, 17 Dec 2026: the exits sit
// outside the perimeter, like the physical board's, so a tile placed
// in an edge cell can never cover one) and the central 3×3 outlined
// in red. The cell zones are BARE (they declare `bare: true`: no border
// or background of their own, sharp corners, full-pitch slots with
// no padding) and map onto that art invisibly — the printed board
// shows through them, so the 49 cells read as one continuous board,
// not 49 boxes. The exits and the centre live in the background now:
// there are no exit stub pieces and no zone tints. (The specials row
// and the hand are live zones and are NOT part of the background.)
// The tiles
// declare `shape: 'square'`: sharp-cornered squares that fill their
// cell (or stand at their row's height in the specials row and the
// hand), never round tokens. The tile art is GENERATED here from each
// pattern's edge definition (Highway a broad amber line with a dashed
// centre, Railway a steel-blue line with sleeper ticks, a station a
// solid black square where the routes join; the art is transparent —
// no tile fill — and every curve is a quarter arc centred on its
// corner) — one base drawing per pattern; a
// placed tile's facing / flipped state turns or mirrors it at render,
// via the piece toolbar, exactly as on a live table. The dice faces
// carry the same drawings, so what lands in the tray is the tile you
// will place. The scenes are INTERACTIVE (Tyler, 17 Dec 2026 — he
// wanted to test the toolbar for real): each scene renders with a
// gallery-local env, so tapping a tile floats the real piece toolbar
// and its ⟲ ⟳ ⇋ genuinely re-orient the tile, tiles drag between the
// hand, the specials row and the grid, and the tray rolls — all in
// the scene's own state, which starts as the story's fixture and
// resets when the page reloads. Draft calls Tyler may strike out: a
// used Special is the tile ON the grid (the specials row keeps the
// unspent ones), and the tray declares rollBy: 'gm' — its ↻ is the
// GM's round-start roll and no player ever sees it (the gallery env
// draws every control; on a live table the gate applies). Three
// states: fresh, mid-game (round 4), end.
// ---------------------------------------------------------------------------

const RI_HW = '#e0a458'; // highway amber
const RI_HW_EDGE = '#8a5a1d';
const RI_RW = '#6fa8dc'; // railway steel blue
const RI_RW_EDGE = '#33506e';
const RI_TILE_BG = '#f4f1e8'; // the pale board colour — the board background's
// base and the highways' dashed-centreline ink. (Tile art itself no longer
// paints it as a fill: the tiles are transparent, Tyler 17 Dec 2026.)
const RI_PT = { N: [50, 2], E: [98, 50], S: [50, 98], W: [2, 50], C: [50, 50] };
const RI_CORNER = { NE: [100, 0], ES: [100, 100], SW: [0, 100], WN: [0, 0] };

// The geometry of a curve between two adjacent edges: a true
// quarter circle CENTRED ON THE SHARED CORNER (Tyler, 17 Dec 2026 —
// an earlier quadratic approximation swept diagonally across the
// tile and read as turning the wrong way; a corner-centred arc is
// a quarter-annulus hugging the corner, concave to it). Returns
// null for non-curve runs (through runs, runs to the centre).
function riCurveGeom(a, b) {
  const cornerName = { EN: 'NE', ES: 'ES', SW: 'SW', NW: 'WN' }[[a, b].sort().join('')];
  if (!cornerName) return null;
  const [cx, cy] = RI_CORNER[cornerName];
  const [ax, ay] = RI_PT[a];
  const [bx, by] = RI_PT[b];
  return {
    cx, cy,
    r: Math.hypot(ax - cx, ay - cy),
    t1: Math.atan2(ay - cy, ax - cx),
    t2: Math.atan2(by - cy, bx - cx),
  };
}

function riPathFor(a, b) {
  const [ax, ay] = RI_PT[a];
  const [bx, by] = RI_PT[b];
  if (b === 'C' || a === b) return `M ${ax} ${ay} L ${bx} ${by}`;
  const opp = (a === 'N' && b === 'S') || (a === 'S' && b === 'N') ||
    (a === 'E' && b === 'W') || (a === 'W' && b === 'E');
  if (opp) return `M ${ax} ${ay} L ${bx} ${by}`;
  // Adjacent edges: the corner-centred quarter arc.
  const curve = riCurveGeom(a, b);
  const cross = (ax - curve.cx) * (by - curve.cy) - (ay - curve.cy) * (bx - curve.cx);
  return `M ${ax} ${ay} A ${curve.r} ${curve.r} 0 0 ${cross < 0 ? 0 : 1} ${bx} ${by}`;
}

// Sleeper ticks for one railway run: across straight runs at fixed
// fractions of the run; along a curve, radial ticks that follow the
// corner-centred arc (each tick points at the corner the curve
// turns around, like the sleepers on the physical tile).
function riRailTicks(a, b) {
  let out = '';
  const curve = riCurveGeom(a, b);
  if (curve) {
    let dt = curve.t2 - curve.t1;
    while (dt > Math.PI) dt -= 2 * Math.PI;
    while (dt < -Math.PI) dt += 2 * Math.PI;
    for (const f of [0.3, 0.5, 0.7]) {
      const t = curve.t1 + dt * f;
      const c = Math.cos(t);
      const s = Math.sin(t);
      out += `<line x1="${curve.cx + (curve.r - 8) * c}" y1="${curve.cy + (curve.r - 8) * s}" x2="${curve.cx + (curve.r + 8) * c}" y2="${curve.cy + (curve.r + 8) * s}" stroke="${RI_RW_EDGE}" stroke-width="3"/>`;
    }
    return out;
  }
  const [ax, ay] = RI_PT[a];
  const [bx, by] = RI_PT[b];
  if (ax === bx || ay === by) {
    for (const t of [0.28, 0.5, 0.72]) {
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      out += ax === bx
        ? `<line x1="${x - 8}" y1="${y}" x2="${x + 8}" y2="${y}" stroke="${RI_RW_EDGE}" stroke-width="3"/>`
        : `<line x1="${x}" y1="${y - 8}" x2="${x}" y2="${y + 8}" stroke="${RI_RW_EDGE}" stroke-width="3"/>`;
    }
  }
  return out;
}

// One pass of one run's drawing. A pattern's runs are drawn in
// passes — every run's dark outline, then every run's fill, then
// every run's detail (dashed centreline / sleeper ticks) — so
// where two runs of a pattern meet or cross, the fills merge and
// the routes read as JOINED (Tyler, 17 Dec 2026: a junction must
// look like a junction, not one road laid over another).
function riConnPass(a, b, type, pass) {
  const d = riPathFor(a, b);
  if (type === 'H') {
    if (pass === 'edge') return `<path d="${d}" stroke="${RI_HW_EDGE}" stroke-width="30" fill="none" stroke-linecap="round"/>`;
    if (pass === 'fill') return `<path d="${d}" stroke="${RI_HW}" stroke-width="24" fill="none" stroke-linecap="round"/>`;
    return `<path d="${d}" stroke="${RI_TILE_BG}" stroke-width="2.5" fill="none" stroke-dasharray="8 7"/>`;
  }
  if (pass === 'edge') return `<path d="${d}" stroke="${RI_RW_EDGE}" stroke-width="13" fill="none" stroke-linecap="round"/>`;
  if (pass === 'fill') return `<path d="${d}" stroke="${RI_RW}" stroke-width="9" fill="none" stroke-linecap="round"/>`;
  return riRailTicks(a, b);
}

function riDrawConn(a, b, type) {
  return riConnPass(a, b, type, 'edge') + riConnPass(a, b, type, 'fill') + riConnPass(a, b, type, 'detail');
}

// A pattern whose runs all join (everything except the Overpass):
// drawn pass by pass so the junctions merge.
function riDrawJoined(conns) {
  let out = '';
  for (const pass of ['edge', 'fill', 'detail']) {
    for (const [a, b, t] of conns) out += riConnPass(a, b, t, pass);
  }
  return out;
}

// The Highway Crossroads is an INTERSECTION, not an overpass
// (Tyler, 17 Dec 2026): the two highway bands merge into one
// junction — both bands' dark outlines first, then both amber
// fills, a centre disc filleting the junction's inner corners, and
// both dashed centrelines running unbroken across it, as printed
// on the physical tile. (Drawing one band over the other made the
// top road look unconnected — the overpass read, which is reserved
// for the Overpass tile.)
function riDrawHighwayCross() {
  const conns = [['N', 'S', 'H'], ['E', 'W', 'H']];
  let out = '';
  for (const [a, b, t] of conns) out += riConnPass(a, b, t, 'edge');
  out += `<circle cx="50" cy="50" r="24" fill="${RI_HW_EDGE}"/>`;
  for (const [a, b, t] of conns) out += riConnPass(a, b, t, 'fill');
  out += `<circle cx="50" cy="50" r="20" fill="${RI_HW}"/>`;
  for (const [a, b, t] of conns) out += riConnPass(a, b, t, 'detail');
  return out;
}

// The Overpass: the railway runs CONTINUOUSLY UNDER the highway
// (Tyler's correction, 17 Dec 2026). The rail is drawn first, at
// full length through the tile; the highway band is drawn over it,
// so the rail is hidden only where the band itself covers it and
// emerges the other side — the over/under read, routes NOT joined,
// with no halo and no extra gap. (An earlier drawing stopped the
// rail short of the band with a real gap on both sides; a gap in
// the line reads as two dead ends, which is a different route
// entirely — for the rules, the train goes under the road.)
function riDrawOverpass(conns) {
  const rail = conns.find((c) => c[2] === 'R');
  const road = conns.find((c) => c[2] === 'H');
  return riDrawConn(rail[0], rail[1], rail[2]) + riDrawConn(road[0], road[1], road[2]);
}

// One base drawing per pattern, from its edge definition. `conns` are
// [edgeA, edgeB, 'H'|'R'] runs ('C' = the centre); a station pattern
// joins its runs at the black station square; an overpass crosses
// without joining (the railway runs continuously under the highway
// band — riDrawOverpass); a same-type crossroads (pattern.cross)
// merges into one junction.
function riArt(pattern) {
  let body = '';
  const conns = pattern.conns;
  if (pattern.cross) {
    body += riDrawHighwayCross();
  } else if (pattern.overpass) {
    body += riDrawOverpass(conns);
  } else {
    body += riDrawJoined(conns);
  }
  if (pattern.station) {
    // A station is a solid black square at the tile's centre, as
    // printed on the physical board (Tyler, 17 Dec 2026). It used
    // to be a pale disc carrying a house-like glyph, which read as
    // an arrow — arrows are for exits and direction, not stations.
    body += `<rect x="35" y="35" width="30" height="30" fill="#1a1a1a"/>`;
  }
  // No tile background fill: the art is TRANSPARENT (Tyler, 17 Dec
  // 2026) — just the track drawing. On the board the printed board
  // background shows through a placed tile; on a die, the die's
  // white body does (the faces read white with the track drawn on).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// The 15 route patterns (games/railroad-ink/brief.md, via design.md):
// the 9 dice routes, then the 6 Special Routes — the STANDARD
// edition's six, verified against Tyler's physical board on
// 17 Dec 2026 (brief D7), in the board's own left-to-right order.
// (An earlier draft carried a different edition's specials — Double
// Curves, Dead Ends, three-end T-Stations; those patterns are not
// part of this game and are gone.) Each special's conns state its
// arms in the orientation printed on the board; a placed tile's
// facing / flipped turns or mirrors the drawing at render.
const RI_PATTERNS = {
  'straight-highway': { label: 'Straight Highway', conns: [['N', 'S', 'H']] },
  'curved-highway': { label: 'Curved Highway', conns: [['N', 'E', 'H']] },
  't-highway': { label: 'T-Junction Highway', conns: [['N', 'S', 'H'], ['E', 'C', 'H']] },
  'straight-railway': { label: 'Straight Railway', conns: [['N', 'S', 'R']] },
  'curved-railway': { label: 'Curved Railway', conns: [['N', 'E', 'R']] },
  't-railway': { label: 'T-Junction Railway', conns: [['N', 'S', 'R'], ['E', 'C', 'R']] },
  'straight-station': { label: 'Straight Station', conns: [['N', 'C', 'H'], ['S', 'C', 'R']], station: true },
  'curved-station': { label: 'Curved Station', conns: [['N', 'C', 'H'], ['E', 'C', 'R']], station: true },
  'overpass': { label: 'Overpass', conns: [['N', 'S', 'H'], ['E', 'W', 'R']], overpass: true },
  't-station-rail-arm': { label: 'T-Station (Railway arm)', conns: [['N', 'C', 'H'], ['E', 'C', 'H'], ['W', 'C', 'H'], ['S', 'C', 'R']], station: true },
  't-station-road-arm': { label: 'T-Station (Highway arm)', conns: [['N', 'C', 'H'], ['E', 'C', 'R'], ['S', 'C', 'R'], ['W', 'C', 'R']], station: true },
  'crossroads-highway': { label: 'Highway Crossroads', conns: [['N', 'S', 'H'], ['E', 'W', 'H']], cross: true },
  'crossroads-railway': { label: 'Railway Crossroads', conns: [['N', 'S', 'R'], ['E', 'W', 'R']] },
  'station-cross-mixed': { label: 'Station Cross (mixed)', conns: [['N', 'C', 'H'], ['W', 'C', 'H'], ['E', 'C', 'R'], ['S', 'C', 'R']], station: true },
  'station-cross': { label: 'Station Cross', conns: [['N', 'C', 'H'], ['S', 'C', 'H'], ['E', 'C', 'R'], ['W', 'C', 'R']], station: true },
};
const RI_ART = {};
for (const [key, pattern] of Object.entries(RI_PATTERNS)) RI_ART[key] = riArt(pattern);
const RI_ROUTE_FACE_KEYS = ['straight-highway', 'curved-highway', 't-highway', 'straight-railway', 'curved-railway', 't-railway'];
const RI_STATION_FACE_KEYS = ['overpass', 'straight-station', 'curved-station', 'overpass', 'straight-station', 'curved-station'];
const RI_SPECIALS = ['t-station-rail-arm', 't-station-road-arm', 'crossroads-highway', 'crossroads-railway', 'station-cross-mixed', 'station-cross'];
const riFaces = (keys) => keys.map((k) => ({ label: RI_PATTERNS[k].label, image: RI_ART[k] }));

const RI_SEATS = [
  { id: 'P1', label: 'Player 1', username: 'Tyler' },
  { id: 'P2', label: 'Player 2', username: 'Janelle' },
  { id: 'P3', label: 'Player 3', username: 'Sam' },
  { id: 'P4', label: 'Player 4', username: 'Alex' },
];
const riBoardComp = { kind: 'board', id: 'table-board', label: 'Railroad Ink table', width: 17, height: 26 };
const RI_COLS = 'ABCDEFG';
// The 12 exits, clockwise from the top-leftmost: [cell, edge, type].
const RI_EXITS = [
  ['B1', 'N', 'H'], ['D1', 'N', 'R'], ['F1', 'N', 'H'],
  ['G2', 'E', 'R'], ['G4', 'E', 'H'], ['G6', 'E', 'R'],
  ['F7', 'S', 'H'], ['D7', 'S', 'R'], ['B7', 'S', 'H'],
  ['A6', 'W', 'R'], ['A4', 'W', 'H'], ['A2', 'W', 'R'],
];
// One exit in the board background, drawn OUTSIDE the grid's border
// (Tyler, 17 Dec 2026 — on the physical board the exits sit outside
// the perimeter): the exit's track runs from the border line outward
// through the background's margin, typed by its drawing — a broad
// amber band with a dashed centre for a Highway, a steel-blue line
// with sleeper ticks for a Railway — and ends in an arrowhead
// pointing outward, in the track's own dark tone. (ox, oy) is the
// exit cell's top-left in the background's 800×800 space, where the
// grid occupies 50..750 and the margin is the 50 units around it.
// Every point of the drawing lies outside the border rect, so a tile
// placed in the edge cell — which fills the cell exactly — can never
// touch it.
function riBgExit(ox, oy, edge, type) {
  const cx = ox + 50;
  const cy = oy + 50;
  const seg = {
    N: [cx, 50, cx, 18],
    S: [cx, 750, cx, 782],
    E: [750, cy, 782, cy],
    W: [50, cy, 18, cy],
  }[edge];
  const [x1, y1, x2, y2] = seg;
  const line = (stroke, width, extra = '') =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;
  let out = '';
  if (type === 'H') {
    out += line(RI_HW_EDGE, 30);
    out += line(RI_HW, 24);
    out += line(RI_TILE_BG, 2.5, 'stroke-dasharray="8 7"');
  } else {
    out += line(RI_RW_EDGE, 13);
    out += line(RI_RW, 9);
    for (const t of [0.35, 0.7]) {
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      out += x1 === x2
        ? `<line x1="${x - 8}" y1="${y}" x2="${x + 8}" y2="${y}" stroke="${RI_RW_EDGE}" stroke-width="3"/>`
        : `<line x1="${x}" y1="${y - 8}" x2="${x}" y2="${y + 8}" stroke="${RI_RW_EDGE}" stroke-width="3"/>`;
    }
  }
  const head = {
    N: `${cx},4 ${cx - 13},20 ${cx + 13},20`,
    S: `${cx},796 ${cx - 13},780 ${cx + 13},780`,
    E: `${796},${cy} ${780},${cy - 13} ${780},${cy + 13}`,
    W: `${4},${cy} ${20},${cy - 13} ${20},${cy + 13}`,
  }[edge];
  out += `<polygon points="${head}" fill="${type === 'H' ? RI_HW_EDGE : RI_RW_EDGE}"/>`;
  return out;
}

// THE BOARD BACKGROUND — one generated asset per player board, in
// the physical board's spirit (Tyler's photo, 17 Dec 2026): an
// 800×800 canvas whose inner 700×700 (offset 50 on every side) is
// the 7×7 grid — the pale board, the grid lines in dark ink, the
// border line at the grid's edge and the central 3×3 outlined in
// red — while the 50-unit margin around the grid carries the 12
// Exits, drawn outside the border in their track drawings
// (alternating Highway / Railway clockwise from Highway at the
// top-leftmost, exactly as the brief lists them), aligned with their
// rows and columns. The frame declares it as its `background`,
// covering the grid rect plus that half-cell margin, and the 49 bare
// cell zones map onto the grid — the exits and the centre live HERE,
// not in stub pieces or zone tints. The specials row and the hand
// are live zones, not part of this art.
function riBoardBgArt() {
  let body = `<rect width="800" height="800" fill="${RI_TILE_BG}"/>`;
  for (let i = 1; i < 7; i++) {
    body += `<line x1="${50 + i * 100}" y1="50" x2="${50 + i * 100}" y2="750" stroke="#454a50" stroke-width="2.5"/>`;
    body += `<line x1="50" y1="${50 + i * 100}" x2="750" y2="${50 + i * 100}" stroke="#454a50" stroke-width="2.5"/>`;
  }
  for (const [cell, edge, type] of RI_EXITS) {
    body += riBgExit(50 + RI_COLS.indexOf(cell[0]) * 100, 50 + (Number(cell[1]) - 1) * 100, edge, type);
  }
  body += `<rect x="50" y="50" width="700" height="700" fill="none" stroke="#2f3338" stroke-width="8"/>`;
  // The central outline is painted LAST in the pass (Tyler, 17 Dec
  // 2026 — it used to break and disappear in segments): nothing
  // drawn after it can knock a segment out, and in the DOM the art
  // now sits directly under the bare, transparent cell zones, so
  // nothing in the resting render covers or clips it either. (A
  // tile placed over it in play still covers it, as it should.)
  body += `<rect x="250" y="250" width="300" height="300" fill="none" stroke="#cf3527" stroke-width="6"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800">${body}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
const RI_BOARD_BG = riBoardBgArt();
// Player block origins (the frame's top-left), 2×2 under the strip.
const RI_BLOCKS = { 1: { x: 0.3, y: 14.7 }, 2: { x: 0.3, y: 3.4 }, 3: { x: 8.6, y: 3.4 }, 4: { x: 8.6, y: 14.7 } };

function riComponents(round) {
  const comps = [riBoardComp];
  comps.push({
    kind: 'zone', id: 'dice-tray', label: 'Dice tray', tray: true, rollBy: 'gm', title: false,
    at: { x: 0.3, y: 0.3, w: 10.5, h: 2.6 },
  });
  comps.push({
    kind: 'counter', id: 'round', label: 'Round', value: round,
    at: { x: 11.3, y: 0.3, w: 2.2, h: 2.2 },
  });
  for (const p of [1, 2, 3, 4]) {
    const b = RI_BLOCKS[p];
    comps.push({
      kind: 'frame', id: `p${p}-frame`, label: `Player ${p} area`, seat: `P${p}`,
      // The printed board: the generated background art covers the
      // grid rect inside the frame PLUS the half-cell margin the
      // exits live in (x 0.05, y 1.35, 8×8 — the grid itself starts
      // half a unit in, at the x 0.55, y 1.85 the cell zones below
      // are placed from, and runs at the same 1-unit pitch), and the
      // bare cells map onto it.
      background: { image: RI_BOARD_BG, x: 0.05, y: 1.35, w: 8, h: 8 },
      at: { x: b.x, y: b.y, w: 8.1, h: 10.9 },
    });
    comps.push({
      kind: 'zone', id: `p${p}-specials`, label: `Player ${p} — Special Routes`, title: false,
      at: { x: b.x + 0.5, y: b.y + 0.3, w: 7.1, h: 1.0 },
    });
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const name = `${RI_COLS[c]}${r + 1}`;
        comps.push({
          kind: 'zone', id: `p${p}-${name.toLowerCase()}`, label: `Player ${p} cell ${name}`,
          title: false, bare: true,
          at: { x: b.x + 0.55 + c, y: b.y + 1.85 + r, w: 1, h: 1 },
        });
      }
    }
    comps.push({
      kind: 'zone', id: `p${p}-hand`, label: `Player ${p} — hand`, title: false,
      at: { x: b.x + 0.5, y: b.y + 9.45, w: 7.1, h: 1.0 },
    });
  }
  return comps;
}

function riTile(id, key, component, facing = 0, flipped = false) {
  return {
    id, label: RI_PATTERNS[key].label, image: RI_ART[key], shape: 'square',
    rotate: true, flip: true, facing, flipped,
    location: { component },
  };
}
function riSpecials(p, usedKeys) {
  const out = {};
  for (const key of RI_SPECIALS) {
    if (usedKeys.includes(key)) continue;
    out[`p${p}-sp-${key}`] = riTile(`p${p}-sp-${key}`, key, `p${p}-specials`);
  }
  return out;
}
function riPlaced(p, spec) {
  const out = {};
  spec.forEach(([cell, key, facing, flipped], i) => {
    out[`p${p}-t${i}`] = riTile(`p${p}-t${i}`, key, `p${p}-${cell.toLowerCase()}`, facing || 0, !!flipped);
  });
  return out;
}
function riHand(p, keys) {
  const out = {};
  keys.forEach((key, i) => {
    out[`p${p}-h${i}`] = riTile(`p${p}-h${i}`, key, `p${p}-hand`);
  });
  return out;
}
function riDice(facesIdx) {
  const out = {};
  const defs = [
    ['die-1', riFaces(RI_ROUTE_FACE_KEYS)], ['die-2', riFaces(RI_ROUTE_FACE_KEYS)],
    ['die-3', riFaces(RI_ROUTE_FACE_KEYS)], ['die-4', riFaces(RI_STATION_FACE_KEYS)],
  ];
  defs.forEach(([id, faces], i) => {
    out[id] = { id, label: i === 3 ? 'Station die' : 'Route die', faces, face: facesIdx[i], location: { component: 'dice-tray' } };
  });
  return out;
}
function riStateSection(name, note, { round, pieces, scores }) {
  section('railroad-ink', name, note, (sec) => {
    // The scene is LIVE in the page (Tyler, 17 Dec 2026 — he wanted
    // to test the toolbar for real): it renders through the real
    // board builder with a gallery-local env — the same callbacks
    // app.js supplies on a live table, answered locally — so a tile
    // can be tapped for its real toolbar and re-oriented with it,
    // tiles drag between the hand, the specials row and the grid, and
    // the tray rolls. The state is the scene's own deep copy of the
    // fixture: interactions never touch the fixture itself, and a
    // page reload restores the story exactly as written.
    const state = {
      pieces: JSON.parse(JSON.stringify(pieces)),
      selected: null,
    };
    const components = riComponents(round);
    const holder = document.createElement('div');
    sec.appendChild(holder);
    const renderScene = () => {
      clearEl(holder);
      holder.appendChild(boardEl(riBoardComp, components,
        makeView(state.pieces, [], 'Tyler', RI_SEATS), sceneEnv));
      // The fresh viewport has never been mounted; mount again
      // (idempotent) so it fits and wires at once, like the
      // storybook playgrounds do.
      mountBoards();
    };
    const sceneEnv = {
      // The toolbar a piece offers, computed exactly as the live
      // table computes it (app.js's pieceActionsFor): rotate/flip
      // from the piece's declared capabilities, plus a reroll for a
      // die standing in the tray. (The gallery env draws every
      // control: the tray's rollBy: 'gm' gate is a live-table rule,
      // disclosed in this tab's header comment.)
      pieceActions: (piece) => {
        const actions = [];
        if (!piece) return actions;
        if (piece.rotate === true) {
          actions.push({ id: 'rotate-left', icon: '⟲', label: 'Rotate left' });
          actions.push({ id: 'rotate-right', icon: '⟳', label: 'Rotate right' });
        }
        if (piece.flip === true) actions.push({ id: 'flip', icon: '⇋', label: 'Flip' });
        if (isDieData(piece) && piece.location && piece.location.component === 'dice-tray') {
          actions.push({ id: 'reroll', icon: '↻', label: 'Reroll this die' });
        }
        return actions;
      },
      selectedPieceId: () => state.selected,
      togglePieceSelection: (piece) => {
        state.selected = state.selected === piece.id ? null : piece.id;
        renderScene();
      },
      runPieceAction: (piece, actionId) => {
        const cur = state.pieces[piece.id];
        if (!cur) return;
        const facing = Number.isInteger(cur.facing) ? cur.facing : 0;
        if (actionId === 'rotate-left') cur.facing = (facing + 3) % 4;
        else if (actionId === 'rotate-right') cur.facing = (facing + 1) % 4;
        else if (actionId === 'flip') cur.flipped = cur.flipped !== true;
        else if (actionId === 'reroll' && isDieData(cur)) {
          cur.face = Math.floor(Math.random() * cur.faces.length);
        } else return;
        renderScene();
      },
      // The tray's own roll button (and any zone Roll control):
      // re-face the dice standing in the zone — locally, at random;
      // the gallery's dice are the scene's, never a server's.
      rollDice: (comp) => {
        for (const p of Object.values(state.pieces)) {
          if (isDieData(p) && p.location && p.location.component === comp.id) {
            p.face = Math.floor(Math.random() * p.faces.length);
          }
        }
        renderScene();
      },
      // A drop moves the piece into the zone, positionless, so it
      // flows into the zone's grid and fills its new space exactly as
      // a dealt tile does. Tap-to-move works the same here as on the
      // live table: a tile's tap SELECTS it (its toolbar opens), and
      // a tap on a zone's own surface moves the selected tile there
      // (the wireDrop click below) — app.js's addDropTarget rule.
      zoneDrop: (comp) => {
        const onDrop = (drag) => {
          if (!drag || drag.kind !== 'piece') return;
          const p = state.pieces[drag.pieceId];
          if (!p) return;
          p.location = { component: comp.id };
          renderScene();
        };
        onDrop.target = { component: comp.id };
        return onDrop;
      },
      wireDrop: (el, onDrop) => {
        el.addEventListener('dragover', (ev) => {
          ev.preventDefault();
          el.classList.add('drop-target');
        });
        el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
        el.addEventListener('drop', (ev) => {
          ev.preventDefault();
          el.classList.remove('drop-target');
          let drag = null;
          try { drag = JSON.parse(ev.dataTransfer.getData('text/plain')); } catch { drag = null; }
          if (drag) onDrop(drag, ev);
        });
        el.addEventListener('click', () => {
          if (!state.selected) return;
          const cur = (state.pieces[state.selected] || {}).location;
          if (cur && onDrop.target && cur.component === onDrop.target.component) {
            return; // already standing in this zone
          }
          onDrop({ kind: 'piece', pieceId: state.selected }, null);
        });
      },
    };
    renderScene();
    if (scores) {
      const p = panel('Scores — the GM\u2019s card');
      p.appendChild(scorecardEl(scores, { seats: RI_SEATS }, {
        scorecardOpen: () => scorecardDraftOpen(),
      }));
      sec.appendChild(p);
    }
  });
}

// The scorecard's rows for this tab's scenes, declared in the same
// shape the live setup declares them — and, in this draft, carrying
// the scoring reference as row `hint`s: the same declared property
// Yahtzee's card uses (a short explanation of what the row scores),
// which scorecardEl renders as a quiet line under each row's label,
// always in view — there is no separate bubble to open. The values
// are the brief's Scoring section: the Networks points table;
// longest route = 1 point per space on the longest single
// non-branching path; Central spaces +1 per route tile in the
// central 3×3 (rows 3–5, columns C–E); Errors −1 per unconnected
// route end. A hint is ONE string, set as text, so the Networks
// table is written as a single compact line of pairs that wraps
// inside the hint's capped width rather than as drawn table rows.
// The Total sum row declares no hint, as Yahtzee's doesn't.
// DRAFT ONLY: the live setup's rows keep their current declarations
// (Errors: 'Subtracted', the rest none) until Tyler approves this.
const RI_SCORE_ROWS = [
  { id: 'networks', label: 'Networks', hint: 'Exits joined in one network: 2 → 4, 3 → 8, 4 → 12, 5 → 16, 6 → 20, 7 → 24, 8 → 28, 9 → 32, 10 → 36, 11 → 40, 12 → 45 — 0–1 Exits scores 0' },
  { id: 'longest-highway', label: 'Longest Highway', hint: '1 point per space on the longest single non-branching path' },
  { id: 'longest-railway', label: 'Longest Railway', hint: '1 point per space on the longest single non-branching path' },
  { id: 'central', label: 'Central spaces', hint: '+1 per route tile in the central 3×3 (rows 3–5, columns C–E)' },
  { id: 'errors', label: 'Errors', hint: '−1 per unconnected route end' },
  { id: 'total', label: 'Total', sum: true },
];
const riScorecard = (cells) => ({
  kind: 'scorecard', id: 'ri-scores', label: 'Scores', rows: RI_SCORE_ROWS,
  ...(cells ? { cells } : {}),
});

// Fresh: the game before the GM's first roll — boards empty, every
// special unspent, the tray empty, Round 1.
{
  const pieces = {};
  for (const p of [1, 2, 3, 4]) Object.assign(pieces, riSpecials(p, []));
  riStateSection('Fresh game',
    'The table as the setup deals it: the shared strip across the top — the dice tray (empty until the GM opens round 1 with its roll) and the Round counter at 1 — and the four boards in their 2×2 grid, Janelle and Sam above, Tyler and Alex below. Each board is a seat-titled frame: the player\u2019s six Special Route tiles in a row at the top, the 7×7 grid beneath — printed as background art inside the frame, in the physical board\u2019s spirit: the grid lines, its 12 Exits drawn outside the grid\u2019s border in the margin around it, in their track drawings (amber for Highway, steel blue for Railway, alternating clockwise from Highway at the top-leftmost) — outside the perimeter, like the physical board\u2019s, so a tile placed in an edge cell never covers one — and its nine central spaces inside a red outline, with the invisible cell zones mapped onto the art — and the empty hand space under the grid, where each round\u2019s four rolled tiles will be dealt. Nothing on the canvas carries text but the frame titles and the counter: the specials rows and hands declare no titles, and the tiles and dice speak in drawings. The scene is live, like every scene on this tab: tap a tile for its toolbar, drag tiles between the specials row and the grid — it all resets when the page reloads. Below the board sits the scorecard, empty until the GM fills it at game end; in this draft every row carries its scoring rule as a quiet hint under its label — the Networks points table on the Networks row, the longest-route rule, the central-spaces rule, the error penalty — the same declared hint Yahtzee’s card uses, so the scoring reference lives on the card itself.',
    { round: 1, pieces, scores: riScorecard() });
}

// Mid-game: round 4 has been rolled; everyone is drafting. Tyler has
// built out from his top exits and his west Highway exit, and has
// spent his Station Cross at D2 (turned a quarter, so its railway
// runs north–south under the D1 railway); Janelle is running a
// railway down her west side.
{
  const pieces = {};
  const rolled = ['straight-highway', 'curved-railway', 't-highway', 'straight-station'];
  for (const p of [1, 2, 3, 4]) {
    Object.assign(pieces, riHand(p, rolled));
  }
  Object.assign(pieces, riDice([0, 4, 2, 1]));
  Object.assign(pieces, riSpecials(1, ['station-cross']));
  Object.assign(pieces, riPlaced(1, [
    ['B1', 'straight-highway', 0], ['B2', 't-highway', 0], ['C2', 'curved-highway', 2],
    ['B3', 'straight-highway', 0], ['D1', 'straight-railway', 0], ['D2', 'station-cross', 1],
    ['A4', 'straight-highway', 1], ['E2', 'curved-highway', 1],
  ]));
  // Tyler's spent special sits on his grid at D2 (in the placements
  // above); the flipped tile at E2 shows the mirror rendering.
  pieces['p1-t7'] = riTile('p1-t7', 'curved-highway', 'p1-e2', 1, true);
  Object.assign(pieces, riSpecials(2, []));
  Object.assign(pieces, riPlaced(2, [
    ['A2', 'straight-railway', 1], ['B2', 'curved-railway', 1], ['B3', 'straight-railway', 0],
    ['B7', 'straight-highway', 0], ['B6', 'straight-highway', 0], ['B5', 'curved-highway', 2],
  ]));
  Object.assign(pieces, riSpecials(3, []));
  Object.assign(pieces, riPlaced(3, [
    ['F1', 'straight-highway', 0], ['F2', 'straight-highway', 0], ['D7', 'straight-railway', 0],
    ['D6', 'curved-railway', 3],
  ]));
  Object.assign(pieces, riSpecials(4, []));
  Object.assign(pieces, riPlaced(4, [
    ['G4', 'straight-highway', 1], ['F4', 'curved-highway', 3], ['B1', 'straight-highway', 0],
  ]));
  riStateSection('Mid-game — round 4, drafting',
    'Round 4: the GM has rolled the tray — Straight Highway, Curved Railway, T-Junction Highway, Straight Station, drawn on the dice faces exactly as the tiles are drawn — and the same four tiles sit in every player\u2019s hand, ready to drag onto their own grid. The placements from rounds 1–3 sit solid: Tyler has run a highway down from his B1 exit with a branch east at B2, a railway down from D1 through the Station Cross special he spent at D2, and a highway in from his west A4 exit; one of his tiles (E2) is flipped, its drawing mirrored — the state the piece toolbar\u2019s ⇋ leaves behind, and the pattern the GM will rule on. Janelle is building a railway down her west side and a highway up from B7. Hands, specials and grids are all on the one canvas: a round is drafted in private and submitted whole, and nothing from a closed round can be touched again. Try it here: tap any tile and its toolbar (⟲ ⟳ ⇋) really turns and flips it, and tiles drag between the hand, the specials row and the grid — the scene is the gallery\u2019s own and resets on reload. The scorecard below is still empty — the GM fills it only at game end — with each row’s scoring rule showing as its hint, ready to read while drafting.',
    { round: 4, pieces, scores: riScorecard() });
}

// End game: round 7 closed, the GM has scored every board and filled
// the card; Tyler takes it on the longest highway.
{
  const pieces = {};
  Object.assign(pieces, riDice([3, 1, 5, 4]));
  Object.assign(pieces, riSpecials(1, ['station-cross', 't-station-rail-arm', 'crossroads-railway']));
  Object.assign(pieces, riPlaced(1, [
    ['B1', 'straight-highway', 0], ['B2', 't-highway', 0], ['C2', 'curved-highway', 2],
    ['B3', 'straight-highway', 0], ['D1', 'straight-railway', 0], ['D2', 'station-cross', 1],
    ['A4', 'straight-highway', 1], ['E2', 'curved-highway', 1, true], ['B4', 'straight-highway', 0],
    ['B5', 't-highway', 3], ['A5', 't-station-rail-arm', 0], ['C4', 'crossroads-railway', 0],
    ['D3', 'curved-railway', 2], ['E4', 'straight-railway', 1], ['C5', 'curved-station', 0],
    ['F7', 'straight-highway', 0],
  ]));
  Object.assign(pieces, riSpecials(2, ['t-station-road-arm']));
  Object.assign(pieces, riPlaced(2, [
    ['A2', 'straight-railway', 1], ['B2', 'curved-railway', 1], ['B3', 'straight-railway', 0],
    ['B7', 'straight-highway', 0], ['B6', 'straight-highway', 0], ['B5', 'curved-highway', 2],
    ['A4', 'straight-railway', 1], ['A5', 't-station-road-arm', 1], ['C3', 'straight-station', 0],
    ['D1', 'straight-railway', 0], ['F1', 'curved-highway', 2], ['E2', 'straight-highway', 1],
  ]));
  Object.assign(pieces, riSpecials(3, []));
  Object.assign(pieces, riPlaced(3, [
    ['F1', 'straight-highway', 0], ['F2', 'straight-highway', 0], ['D7', 'straight-railway', 0],
    ['D6', 'curved-railway', 3], ['E2', 'curved-station', 1], ['G4', 'straight-highway', 1],
    ['C4', 'overpass', 0], ['B7', 'straight-highway', 0],
  ]));
  Object.assign(pieces, riSpecials(4, ['crossroads-railway']));
  Object.assign(pieces, riPlaced(4, [
    ['G4', 'straight-highway', 1], ['F4', 'curved-highway', 3], ['B1', 'straight-highway', 0],
    ['A2', 'straight-railway', 1], ['G6', 'curved-railway', 2], ['D7', 'crossroads-railway', 0],
    ['E5', 'straight-station', 2],
  ]));
  const scores = riScorecard({
    networks: { P1: '24', P2: '20', P3: '12', P4: '16' },
    'longest-highway': { P1: '7', P2: '5', P3: '4', P4: '3' },
    'longest-railway': { P1: '5', P2: '6', P3: '3', P4: '4' },
    central: { P1: '6', P2: '4', P3: '3', P4: '2' },
    errors: { P1: '-2', P2: '-3', P3: '-4', P4: '-3' },
  });
  riStateSection('End game — scored',
    'After round 7 the boards are full and the hands are empty: every tile on a grid is a closed round\u2019s placement and can never move again. Tyler has spent all three of his allowed Special Routes (his specials row holds the three he never used); the tray shows the final roll where it landed. The GM scores each board from the final state — never from a player\u2019s claimed score — and fills the card below: Networks, Longest Highway, Longest Railway, Central spaces, less Errors, the Total summed at display time — and every row of the card carries its scoring rule as a hint under its label, the Networks points table included, so the filled card explains its own numbers. Tyler takes it 40 to Janelle\u2019s 32 on the strength of the network he built from B1; the winner marker on the live table would read \u201c\ud83c\udfc6 Tyler wins\u201d. (The scene is live like the others — tap a tile for its toolbar, drag things around; reload restores the scored boards.)',
    { round: 7, pieces, scores });
}

// ---------------------------------------------------------------------------
// Component stories — the Components tab as a storybook (Tyler,
// 16 Dec 2026: "its why storybook seemed good"). One section per
// component KIND the engine has (board, grid, zone, supply, counter,
// readout, scorecard, frame — and dice, which are a piece prototype
// rather than a kind, told through the zones that hold them). Each
// section shows NAMED STORIES: one per state combination the kind can
// be in, enumerated from its actual declaration vocabulary (the
// attributes validateSetup and the renderer know — displayName,
// color, seat, title, fan, stack, sort, private, roll, holds, at,
// pad, border) — and a
// PLAYGROUND: dropdowns for that kind's attributes over a featured
// instance, re-rendering it live through the same builders as
// everything else on this page. Nothing here is a mock: every story
// and every playground render goes through web/render.js, the code a
// live table renders with.
// ---------------------------------------------------------------------------

function clearEl(el) {
  if (typeof el.replaceChildren === 'function') { el.replaceChildren(); return; }
  el.children.length = 0; // DOM-shim fallback (the gallery tests)
}

const storybookSections = [];
function storySection(name, note, build) {
  section('components', name, note, build);
  const sec = tabPanels.components.children[tabPanels.components.children.length - 1];
  sec.classList.add('storybook-group');
  storybookSections.push(sec);
}
function story(parent, name, build) {
  const wrap = document.createElement('div');
  wrap.className = 'story';
  const h = document.createElement('h4');
  h.className = 'story-name';
  h.textContent = name;
  wrap.appendChild(h);
  build(wrap);
  parent.appendChild(wrap);
}
// The controls panel: one labelled dropdown per attribute; changing
// any of them re-renders the featured instance in the stage below.
function playground(parent, controls, render) {
  const wrap = document.createElement('div');
  wrap.className = 'playground';
  const h = document.createElement('h4');
  h.className = 'story-name';
  h.textContent = 'Playground — change the controls and the instance re-renders';
  const panelEl = document.createElement('div');
  panelEl.className = 'controls-panel';
  const stage = document.createElement('div');
  stage.className = 'playground-stage';
  const state = {};
  const rerender = () => {
    clearEl(stage);
    stage.appendChild(render({ ...state }));
    // A board playground's re-render builds a FRESH viewport element
    // that has never been mounted; mount again (idempotent) so it
    // fits and wires at once instead of sitting dead until the next
    // tab switch runs the mount pass.
    mountBoards();
  };
  for (const c of controls) {
    state[c.key] = c.options[0][0];
    const lab = document.createElement('label');
    lab.className = 'control';
    const span = document.createElement('span');
    span.textContent = c.label;
    const sel = document.createElement('select');
    sel.dataset.control = c.key;
    for (const [value, label] of c.options) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = state[c.key];
    sel.addEventListener('change', () => { state[c.key] = sel.value; rerender(); });
    lab.append(span, sel);
    panelEl.appendChild(lab);
  }
  wrap.append(h, panelEl, stage);
  parent.appendChild(wrap);
  rerender();
}

const PG_SEATS = [
  { id: 'P1', label: 'Player 1', username: 'Tyler' },
  { id: 'P2', label: 'Player 2', username: 'Sam' },
];
const pgGemProto = { kind: 'gem', label: 'Sapphire', color: '#2569c4', image: '/assets/splendor/gems/sapphire.svg' };
const pgSupplyBase = { kind: 'supply', id: 'pg-supply', label: 'Sapphire gems', count: 12, piece: pgGemProto };

// --- Supply ---------------------------------------------------------------
storySection('Stories — Supply', 'A supply is where new pieces come from: a name (its label, or its declared displayName when it has one), a stock shown as a bold count beside the template piece — or "Empty" — and an optional declared colour that shades and outlines the row. A stack supply (a deck) holds distinct prototypes and presents the same way, its back as the template. Supplies render in the side panel, or placed on a board in a slot.', (sec) => {
  story(sec, 'Panel row — plain label, stock 3x', (w) => {
    w.appendChild(supplyRowEl({ ...pgSupplyBase, remaining: 3 }));
  });
  story(sec, 'Panel row — display name + declared colour (the "Sapphires" pool)', (w) => {
    w.appendChild(supplyRowEl({ ...pgSupplyBase, remaining: 3, displayName: 'Sapphires', color: '#2569c4' }));
  });
  story(sec, 'Panel row — stock 1x', (w) => {
    w.appendChild(supplyRowEl({ ...pgSupplyBase, remaining: 1 }));
  });
  story(sec, 'Panel row — Empty', (w) => {
    w.appendChild(supplyRowEl({ ...pgSupplyBase, remaining: 0, displayName: 'Sapphires', color: '#2569c4' }));
  });
  story(sec, 'Panel row — seat-owned (the label takes the holder\'s name)', (w) => {
    w.appendChild(supplyRowEl(
      { kind: 'supply', id: 'pg-supply-seat', label: 'Player 1 — gems', count: 4, remaining: 2, seat: 'P1', piece: pgGemProto },
      undefined, PG_SEATS));
  });
  story(sec, 'Stack supply — a deck (distinct prototypes, the back as template)', (w) => {
    w.appendChild(supplyRowEl(deckSupply));
  });
  story(sec, 'On the board — a placed supply fills its slot', (w) => {
    const b = { kind: 'board', id: 'pg-board-supply', label: 'Supply board', width: 5, height: 2.6 };
    const s = { ...pgSupplyBase, id: 'pg-supply-board', remaining: 4, displayName: 'Sapphires', color: '#2569c4', at: { x: 0, y: 0, w: 2.6, h: 2.25 } };
    w.appendChild(boardEl(b, [b, s], makeView({}, [], 'Tyler')));
  });
  playground(sec, [
    { key: 'displayName', label: 'displayName', options: [['', '— none (label shows)'], ['Sapphires', '"Sapphires"']] },
    { key: 'color', label: 'color', options: [['', '— undeclared'], ['#2569c4', 'sapphire blue'], ['#1a9e54', 'emerald green'], ['#cf2e35', 'ruby red']] },
    { key: 'stock', label: 'stock', options: [['3', '3x'], ['0', 'Empty (0)'], ['1', '1x'], ['12', '12x']] },
  ], (state) => supplyRowEl({
    ...pgSupplyBase, id: 'pg-supply-live', remaining: Number(state.stock),
    ...(state.displayName ? { displayName: state.displayName } : {}),
    ...(state.color ? { color: state.color } : {}),
  }));
});

// --- Zone -------------------------------------------------------------------
storySection('Stories — Zone', 'A zone is a drop area. Its declarations: a title (header by default; title: false hides it; a string puts that text ON the zone), a declared colour (shade + outline), a sort order for its contents, a fan for cards on a board (vertical cascades them downward, horizontal sideways), a stack for cards on a board (vertical lays them one below another at full size, never overlapping), a private holder whose contents are redacted for everyone else, and — for dice — whether it offers a roll (roll: false never does). It may also declare `pad` — internal padding in board units, the inset between its edge and the items laid out inside it — and `border` — "front" draws its frame line over its contents instead of under them. And it has a rendering mode: undeclared, a zone is GUIDANCE — it shows where items go, and they paint over it and may spill past its edge whole; contains: true makes it CONTAIN its items instead, cut at its edge. bare: true strips the chrome entirely — no border or background of its own, no slot padding, drops landing position-less — the declaration the Railroad Ink cells use.', (sec) => {
  const gemIn = (id, zoneId, i) => ({
    id, kind: 'gem', label: 'Sapphire', color: '#2569c4',
    image: '/assets/splendor/gems/sapphire.svg', fromSupply: 'pg-supply',
    location: { component: zoneId },
  });
  // A paired story: the same contents rendered twice, side by side,
  // under captions — for before/after declarations (pad, border).
  const pair = (w, captionA, buildA, captionB, buildB) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'story-pair';
    for (const [caption, build] of [[captionA, buildA], [captionB, buildB]]) {
      const cell = document.createElement('div');
      cell.className = 'pair-cell';
      const cap = document.createElement('p');
      cap.className = 'pair-caption';
      cap.textContent = caption;
      cell.appendChild(cap);
      build(cell);
      rowEl.appendChild(cell);
    }
    w.appendChild(rowEl);
  };
  story(sec, 'Header title — empty', (w) => {
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-z-empty', label: 'Open field' }, makeView({}, [], 'Tyler')));
  });
  story(sec, 'Header title — occupied (pieces flow into the grid)', (w) => {
    const pieces = { a: gemIn('za', 'pg-z-full', 0), b: gemIn('zb', 'pg-z-full', 1), c: gemIn('zc', 'pg-z-full', 2) };
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-z-full', label: 'Open field' }, makeView(pieces, [], 'Tyler')));
  });
  story(sec, 'Title suppressed — title: false', (w) => {
    const pieces = { a: gemIn('zd', 'pg-z-notitle', 0) };
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-z-notitle', label: 'Hidden name', title: false }, makeView(pieces, [], 'Tyler')));
  });
  story(sec, 'Title on the zone — title: "Reserved"', (w) => {
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-z-onzone', label: 'Reserved cards', title: 'Reserved' }, makeView({}, [], 'Tyler')));
  });
  story(sec, 'Stacked, no overlap — stack: "vertical" (cards at full size, one below another)', (w) => {
    const b = { kind: 'board', id: 'pg-board-stack', label: 'Stack board', width: 2.8, height: 8.65 };
    const zone = {
      kind: 'zone', id: 'pg-z-stack', label: 'Reserved cards', holds: 'card', stack: 'vertical',
      title: 'Reserved', sort: ['points'],
      at: { x: 0.2, y: 0.2, w: 2.4, h: 8.25 },
    };
    const pieces = {};
    [[2, 'sapphire', 2], [1, 'ruby', 0], [3, 'onyx', 3]].forEach(([tier, gem, points], i) => {
      pieces[`ps${i}`] = spCard(`ps${i}`, tier, gem, points, [['emerald', 1]], 'pg-z-stack', false);
    });
    w.appendChild(boardEl(b, [b, zone], makeView(pieces, [], 'Tyler')));
  });
  story(sec, 'Declared colour — shaded and outlined, empty or not', (w) => {
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-z-color', label: 'Emerald cards', color: '#1a9e54' }, makeView({}, [], 'Tyler')));
  });
  story(sec, 'Sorted contents — playing cards line up in the declared sort order', (w) => {
    const pieces = {};
    ['9♠', 'A♥', '6♣', 'K♦'].forEach((label, i) => {
      pieces[`zs${i}`] = nnCard(`zs${i}`, label, 'pg-z-sort');
    });
    w.appendChild(zoneComponentEl(
      { kind: 'zone', id: 'pg-z-sort', label: 'Hand', holds: 'card', sort: ['suitOrder', 'rankOrder'] },
      makeView(pieces, [], 'Tyler')));
  });
  story(sec, 'Private — the owner\'s view (faces show)', (w) => {
    w.appendChild(zoneComponentEl(nnHandComp, makeView(nnOwnerSummary.pieces, [], 'Tyler', nnOwnerSummary.seats)));
  });
  story(sec, 'Private — an opponent\'s view (backs and the count only)', (w) => {
    w.appendChild(zoneComponentEl(nnHandComp, makeView(nnOpponentSummary.pieces, [], 'Janelle', nnOpponentSummary.seats)));
  });
  story(sec, 'Internal padding — pad insets the laid-out cards (default vs pad: 0.5)', (w) => {
    const mk = (zoneId, extra) => {
      const b = { kind: 'board', id: `pg-board-${zoneId}`, label: 'Pad board', width: 8, height: 3.1 };
      const zone = {
        kind: 'zone', id: zoneId, label: 'Shop row', holds: 'card', title: false,
        at: { x: 0.2, y: 0.2, w: 7.6, h: 2.9 }, ...extra,
      };
      const pieces = {};
      ['sapphire', 'emerald', 'ruby'].forEach((gem, i) => {
        pieces[`pp-${zoneId}-${i}`] = spCard(`pp-${zoneId}-${i}`, 2, gem, i, [['sapphire', 2]], zoneId, false);
      });
      return boardEl(b, [b, zone], makeView(pieces, [], 'Tyler'));
    };
    pair(w,
      'default — the built-in inset', (cell) => cell.appendChild(mk('pg-z-pad-default', {})),
      'pad: 0.5 — the cards sit half a board unit inside the zone', (cell) => cell.appendChild(mk('pg-z-pad-big', { pad: 0.5 })));
  });
  story(sec, 'Border placement — contents over the frame line by default, under it with border: "front"', (w) => {
    const mk = (zoneId, extra) => {
      const pieces = {
        a: gemIn(`bg-a-${zoneId}`, zoneId, 0),
        b: {
          ...gemIn(`bg-b-${zoneId}`, zoneId, 1),
          location: { component: zoneId, x: 0.92, y: 0.04 },
        },
      };
      return zoneComponentEl(
        { kind: 'zone', id: zoneId, label: 'Treasure', ...extra },
        makeView(pieces, [], 'Tyler'));
    };
    pair(w,
      'default — the border sits behind the contents (the edge gem covers the line)', (cell) => cell.appendChild(mk('pg-z-border-default', {})),
      'border: "front" — the frame line draws over the contents', (cell) => cell.appendChild(mk('pg-z-border-front', { border: 'front' })));
  });
  story(sec, 'Guidance vs contains — an overhanging card paints whole past the edge, or is cut at it', (w) => {
    const mk = (zoneId, extra) => {
      const b = { kind: 'board', id: `pg-board-${zoneId}`, label: 'Mode board', width: 3.2, height: 8.4 };
      const zone = {
        kind: 'zone', id: zoneId, label: 'Bought cards', holds: 'card', fan: 'vertical', title: false,
        at: { x: 0.4, y: 0.4, w: 2.4, h: 6 }, ...extra,
      };
      const pieces = {};
      const gems = ['sapphire', 'emerald', 'ruby', 'onyx', 'diamond'];
      for (let i = 0; i < 9; i++) {
        pieces[`pm-${zoneId}-${i}`] = spCard(`pm-${zoneId}-${i}`, 2, gems[i % gems.length], i % 3, [['sapphire', 2]], zoneId, false);
      }
      return boardEl(b, [b, zone], makeView(pieces, [], 'Tyler'));
    };
    pair(w,
      'guidance (default) — the lowest cards paint whole past the frame\'s bottom edge', (cell) => cell.appendChild(mk('pg-z-mode-guidance', {})),
      'contains: true — the zone contains its items; they are cut at its edge', (cell) => cell.appendChild(mk('pg-z-mode-contains', { contains: true })));
  });
  playground(sec, [
    { key: 'fan', label: 'fan', options: [['', '— none'], ['vertical', 'vertical'], ['horizontal', 'horizontal']] },
    { key: 'stack', label: 'stack', options: [['', '— none'], ['vertical', 'vertical — no overlap']] },
    { key: 'title', label: 'title', options: [['header', 'header (default)'], ['false', 'false — hidden'], ['Reserved', '"Reserved" — on the zone']] },
    { key: 'color', label: 'color', options: [['', '— undeclared'], ['#cf2e35', 'ruby red'], ['#1a9e54', 'emerald green']] },
    { key: 'pad', label: 'pad', options: [['', '— default inset'], ['0.25', '0.25 board units'], ['0.5', '0.5 board units']] },
    { key: 'border', label: 'border', options: [['', '— default (behind)'], ['front', 'front — over the contents'], ['behind', 'behind — under the contents']] },
    { key: 'contains', label: 'contains', options: [['', '— guidance (default)'], ['true', 'true — items cut at the edge']] },
    { key: 'bare', label: 'bare', options: [['', '— chrome shown'], ['true', 'true — invisible at rest']] },
    { key: 'contents', label: 'contents', options: [['0', 'empty'], ['2', '2 cards'], ['5', '5 cards']] },
  ], (state) => {
    const b = { kind: 'board', id: 'pg-board-zone', label: 'Zone board', width: 2.8, height: 6.6 };
    const zone = {
      kind: 'zone', id: 'pg-zone-live', label: 'Cards', holds: 'card',
      at: { x: 0.2, y: 0.2, w: 2.4, h: 6 },
      ...(state.fan ? { fan: state.fan } : {}),
      ...(state.stack ? { stack: state.stack } : {}),
      ...(state.title === 'false' ? { title: false } : state.title !== 'header' ? { title: state.title } : {}),
      ...(state.color ? { color: state.color } : {}),
      ...(state.pad ? { pad: Number(state.pad) } : {}),
      ...(state.border ? { border: state.border } : {}),
      ...(state.contains ? { contains: true } : {}),
      ...(state.bare ? { bare: true } : {}),
    };
    const pieces = {};
    const gems = ['sapphire', 'emerald', 'ruby', 'onyx', 'diamond'];
    for (let i = 0; i < Number(state.contents); i++) {
      pieces[`pz${i}`] = spCard(`pz${i}`, 2, gems[i % gems.length], i % 3, [['sapphire', 2]], 'pg-zone-live', false);
    }
    return boardEl(b, [b, zone], makeView(pieces, [], 'Tyler'));
  });
});

// --- Grid -------------------------------------------------------------------
storySection('Stories — Grid (board)', 'A grid is the celled board (tic-tac-toe\'s): rows × cols of cells, pieces sitting in cells by number. Its states are about occupancy and the ghost overlay — a pending turn\'s piece shows faded, and a piece a pending turn takes away renders exactly once, crossed, at its origin (never solid as well).', (sec) => {
  story(sec, 'Empty 3×3', (w) => {
    w.appendChild(gridComponentEl(board, EMPTY_VIEW));
  });
  story(sec, 'Pieces on the grid', (w) => {
    w.appendChild(gridComponentEl(board, makeView(playedPieces, [], 'Tyler')));
  });
  story(sec, 'A pending piece — the ghost', (w) => {
    w.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerTurn], 'Tyler')));
  });
  story(sec, 'A pending removal — the piece renders once, crossed', (w) => {
    w.appendChild(gridComponentEl(board, makeView(playedPieces, [tylerRemoval], 'Tyler')));
  });
  playground(sec, [
    { key: 'size', label: 'size', options: [['3', '3 × 3'], ['4', '4 × 4']] },
    { key: 'state', label: 'state', options: [['empty', 'empty'], ['pieces', 'pieces'], ['ghost', 'pending ghost']] },
  ], (state) => {
    const n = Number(state.size);
    const g = { kind: 'grid', id: 'pg-grid', label: 'Grid', rows: n, cols: n };
    const pieces = {};
    if (state.state !== 'empty') {
      pieces.g1 = { id: 'g1', label: '✕', kind: 'cross', fromSupply: 'x-supply', location: { component: 'pg-grid', cell: 0 } };
      pieces.g2 = { id: 'g2', label: '○', kind: 'nought', fromSupply: 'o-supply', location: { component: 'pg-grid', cell: n * n - 1 } };
    }
    if (state.state === 'ghost') {
      const pending = {
        id: 'pg-pending', actor: 'Tyler', status: 'pending', open: false,
        prevState: { pieces, components: { 'pg-grid': g, 'x-supply': crossSupply }, markers: {} },
        actions: [{
          type: 'piece_spawned', actor: 'Tyler',
          payload: { fromSupply: 'x-supply', to: { component: 'pg-grid', cell: n + 1 }, pieceId: 'g3' },
          text: 'Tyler spawned ✕',
        }],
      };
      return gridComponentEl(g, makeView(pieces, [pending], 'Tyler'));
    }
    return gridComponentEl(g, makeView(pieces, [], 'Tyler'));
  });
});

// --- Board ------------------------------------------------------------------
storySection('Stories — Board (canvas)', 'A board is the surface other components are placed on, in declared slots (at), inside a zoom/pan viewport. The viewport is the shared board environment — the same fit, wheel zoom, pan and pinch a live table has (try the controls, the wheel, or dragging the background: they work here exactly as there). Frames render behind the slots they surround; card zones hug their cards instead of filling their slots.', (sec) => {
  story(sec, 'Placed components — zones and supplies in their slots', (w) => {
    w.appendChild(boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [], 'Tyler')));
  });
  story(sec, 'Empty — the surface and its slots, nothing played yet', (w) => {
    w.appendChild(boardEl(canvasBoard, canvasComps, makeView({}, [], 'Tyler')));
  });
  story(sec, 'A ghost on the board — a pending draw waits for the GM', (w) => {
    const drawTurn = {
      id: 'pg-draw', actor: 'Tyler', status: 'pending', open: false,
      prevState: { pieces: canvasPieces, components: { 'deck-1': deckSupply, 'g-slot': canvasSlot, 'g-nobles': canvasNobles }, markers: {} },
      actions: [{
        type: 'piece_spawned', actor: 'Tyler',
        payload: { fromSupply: 'deck-1', to: { component: 'g-slot', x: 0.58, y: 0.1 }, pieceId: 'pg-c9' },
        text: 'Tyler spawned Tier II · Sapphire → Tier II — slot 1',
      }],
    };
    w.appendChild(boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [drawTurn], 'Tyler')));
  });
  playground(sec, [
    { key: 'contents', label: 'contents', options: [['placed', 'placed components'], ['empty', 'empty'], ['ghost', 'pending ghost']] },
  ], (state) => {
    if (state.contents === 'empty') return boardEl(canvasBoard, canvasComps, makeView({}, [], 'Tyler'));
    if (state.contents === 'ghost') {
      const drawTurn = {
        id: 'pg-draw-2', actor: 'Tyler', status: 'pending', open: false,
        prevState: { pieces: canvasPieces, components: { 'deck-1': deckSupply, 'g-slot': canvasSlot, 'g-nobles': canvasNobles }, markers: {} },
        actions: [{
          type: 'piece_spawned', actor: 'Tyler',
          payload: { fromSupply: 'deck-1', to: { component: 'g-slot', x: 0.58, y: 0.1 }, pieceId: 'pg-c10' },
          text: 'Tyler spawned Tier II · Sapphire → Tier II — slot 1',
        }],
      };
      return boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [drawTurn], 'Tyler'));
    }
    return boardEl(canvasBoard, canvasComps, makeView(canvasPieces, [], 'Tyler'));
  });
});

// --- Counter ----------------------------------------------------------------
storySection('Stories — Counter', 'A counter is a number: label, − button, value, + button. In the side panel it renders as a row; placed on a board (a declared `at`), it renders as a tile in its slot — the same counter in its other home, exactly like the prestige counters on a real Splendor table. It may declare a seat — then its label takes the seat-name rule: the claiming player\'s name in place of the seat\'s.', (sec) => {
  story(sec, 'Plain counter', (w) => {
    const p = panel('Counters');
    p.appendChild(counterRowEl(goldCounter));
    w.appendChild(p);
  });
  story(sec, 'Seat-owned — unclaimed (the seat label shows)', (w) => {
    const p = panel('Counters');
    p.appendChild(counterRowEl(
      { kind: 'counter', id: 'pg-c1', label: 'P1 Prestige', seat: 'P1', value: 4 },
      undefined, [{ id: 'P1', label: 'Player 1', username: null }]));
    w.appendChild(p);
  });
  story(sec, 'Seat-owned — claimed (the player\'s name shows)', (w) => {
    const p = panel('Counters');
    p.appendChild(counterRowEl(
      { kind: 'counter', id: 'pg-c2', label: 'P1 Prestige', seat: 'P1', value: 4 },
      undefined, PG_SEATS));
    w.appendChild(p);
  });
  story(sec, 'Zero and large values', (w) => {
    const p = panel('Counters');
    p.appendChild(counterRowEl({ kind: 'counter', id: 'pg-c3', label: 'Tricks', value: 0 }));
    p.appendChild(counterRowEl({ kind: 'counter', id: 'pg-c4', label: 'Score', value: 97 }));
    w.appendChild(p);
  });
  story(sec, 'Placed on a board — the tile form', (w) => {
    const tileBoard = { kind: 'board', id: 'canvas-counter', label: 'Canvas', width: 10, height: 3 };
    const tile = {
      kind: 'counter', id: 'pg-c5', label: 'P1 Prestige', seat: 'P1', value: 7,
      at: { x: 0, y: 0, w: 4.5, h: 2.6 },
    };
    w.appendChild(boardEl(tileBoard, [tileBoard, tile],
      makeView({}, [], 'Tyler', PG_SEATS)));
  });
  playground(sec, [
    { key: 'seat', label: 'seat', options: [['', '— none'], ['P1', 'P1']] },
    { key: 'claimed', label: 'holder', options: [['yes', 'claimed (Tyler)'], ['no', 'unclaimed']] },
    { key: 'value', label: 'value', options: [['7', '7'], ['0', '0'], ['42', '42']] },
  ], (state) => {
    const p = panel('Counters');
    const seats = [{ id: 'P1', label: 'Player 1', username: state.claimed === 'yes' ? 'Tyler' : null }];
    p.appendChild(counterRowEl({
      kind: 'counter', id: 'pg-counter-live', label: 'P1 Prestige', value: Number(state.value),
      ...(state.seat ? { seat: state.seat } : {}),
    }, undefined, seats));
    return p;
  });
});

// --- Readout ----------------------------------------------------------------
storySection('Stories — Readout', 'A readout is a display tile bound to a marker: its declared label over the marker\'s current value. An unset marker shows a dash — the tile never vanishes. A value naming a seat takes the seat-name rule (the claiming player\'s name); anything else shows as stored.', (sec) => {
  const ro = { kind: 'readout', id: 'pg-ro', label: 'Trump', marker: 'trump' };
  story(sec, 'Marker unset — the dash', (w) => {
    w.appendChild(readoutEl(ro, makeView({}, [], 'Tyler', PG_SEATS, {})));
  });
  story(sec, 'Marker set — a text value', (w) => {
    w.appendChild(readoutEl(ro, makeView({}, [], 'Tyler', PG_SEATS, { trump: 'Hearts' })));
  });
  story(sec, 'Marker naming a claimed seat — the player\'s name', (w) => {
    w.appendChild(readoutEl({ ...ro, id: 'pg-ro-2', label: 'To lead', marker: 'lead' },
      makeView({}, [], 'Tyler', PG_SEATS, { lead: 'P1' })));
  });
  story(sec, 'Marker naming an unclaimed seat — the seat id as stored', (w) => {
    w.appendChild(readoutEl({ ...ro, id: 'pg-ro-3', label: 'To lead', marker: 'lead' },
      makeView({}, [], 'Tyler', [{ id: 'P1', label: 'Player 1', username: null }], { lead: 'P1' })));
  });
  playground(sec, [
    { key: 'value', label: 'marker value', options: [['', '— unset'], ['Hearts', '"Hearts"'], ['P2', '"P2" (a seat)']] },
    { key: 'claimed', label: 'P2 holder', options: [['yes', 'claimed (Sam)'], ['no', 'unclaimed']] },
  ], (state) => {
    const seats = [
      { id: 'P1', label: 'Player 1', username: 'Tyler' },
      { id: 'P2', label: 'Player 2', username: state.claimed === 'yes' ? 'Sam' : null },
    ];
    const markers = state.value ? { lead: state.value } : {};
    return readoutEl({ kind: 'readout', id: 'pg-ro-live', label: 'To lead', marker: 'lead' },
      makeView({}, [], 'Tyler', seats, markers));
  });
});

// --- Scorecard --------------------------------------------------------------
storySection('Stories — Scorecard', 'A scorecard is a grid of fillable text cells: the declared rows down the left, one column per seat across the top (claimed seats show their username, unclaimed their label). A row may declare a hint under its label, and a sum row is computed at display time — the state stores no totals. Edits here are local to the fixture, like the Scorecard section above; on a live table a committed cell is a recorded movement. DRAFT (under review): the card\u2019s header is a fold toggle — the last two stories show the Railroad Ink card folded and expanded; the other stories here start folded on narrow screens and expanded on wide ones, the proposed default.', (sec) => {
  const rows = [
    { id: 'ones', label: 'Ones' },
    { id: 'twos', label: 'Twos' },
    { id: 'chance', label: 'Chance', hint: 'Any dice — add them all up' },
    { id: 'total', label: 'Total', sum: true },
  ];
  story(sec, 'Blank card — no cells filled', (w) => {
    w.appendChild(scorecardEl(
      { kind: 'scorecard', id: 'pg-sc-blank', label: 'Scores', rows, cells: {} },
      { seats: PG_SEATS }, { scorecardOpen: () => scorecardDraftOpen() }));
  });
  story(sec, 'Filled card — hint showing, the Total summed at display time', (w) => {
    w.appendChild(scorecardEl(
      { kind: 'scorecard', id: 'pg-sc-filled', label: 'Scores', rows, cells: { ones: { P1: '3' }, chance: { P1: '17', P2: '—' } } },
      { seats: PG_SEATS }, { scorecardOpen: () => scorecardDraftOpen() }));
  });
  // The fold draft in both states, on the Railroad Ink card's shape:
  // six rows with their hints, four player columns, end-game values.
  const riFoldCard = (id) => ({
    kind: 'scorecard', id, label: 'Scores', rows: RI_SCORE_ROWS,
    cells: {
      networks: { P1: '24', P2: '20' },
      'longest-highway': { P1: '10' },
      'longest-railway': { P1: '7' },
      central: { P1: '7' },
      errors: { P1: '-14' },
    },
  });
  story(sec, 'Railroad Ink card, folded — the whole card under its Scores header (tap the header to open it)', (w) => {
    w.appendChild(scorecardEl(riFoldCard('pg-sc-ri-folded'), { seats: RI_SEATS }, {
      scorecardOpen: () => false,
    }));
  });
  story(sec, 'Railroad Ink card, expanded — the same card, opened', (w) => {
    w.appendChild(scorecardEl(riFoldCard('pg-sc-ri-open'), { seats: RI_SEATS }, {
      scorecardOpen: () => true,
    }));
  });
  playground(sec, [
    { key: 'claimed', label: 'seats claimed', options: [['both', 'Tyler + Sam'], ['none', 'none']] },
    { key: 'hint', label: 'row hint', options: [['on', 'declared'], ['off', 'none']] },
    { key: 'cells', label: 'cells', options: [['filled', 'filled'], ['blank', 'blank']] },
  ], (state) => {
    const seats = state.claimed === 'both' ? PG_SEATS
      : PG_SEATS.map((s) => ({ ...s, username: null }));
    const cardRows = rows.map((r) => (state.hint === 'off' && r.id === 'chance' ? { id: r.id, label: r.label } : r));
    const card = {
      kind: 'scorecard', id: 'pg-sc-live', label: 'Scores', rows: cardRows,
      cells: state.cells === 'filled' ? { ones: { P1: '3' }, chance: { P1: '17', P2: '—' } } : {},
    };
    const el = scorecardEl(card, { seats }, {
      scorecardOpen: () => scorecardDraftOpen(),
      scorecardCellSet: (c, row, seat, text) => {
        if (text === '') { if (card.cells[row]) delete card.cells[row][seat]; }
        else { (card.cells[row] = card.cells[row] || {})[seat] = text; }
        const walk = (node) => {
          if (node.dataset && typeof node.dataset.cellKey === 'string') {
            const [, rowId, seatId] = node.dataset.cellKey.split(':');
            const rowDef = card.rows.find((r) => r.id === rowId);
            if (rowDef && rowDef.sum === true) {
              node.textContent = scorecardSumText(scorecardSum(card, rowId, seatId));
            }
          }
          for (const child of node.children || []) {
            if (child && typeof child === 'object') walk(child);
          }
        };
        walk(el);
      },
    });
    return el;
  });
});

// --- Frame ------------------------------------------------------------------
storySection('Stories — Frame', 'A frame is a bordered outline around a region of a board — pure display furniture, pointer-transparent, rendered behind the slots it surrounds. Its one optional text: a frame declaring a seat carries that seat\'s identity as a single title on its top border — the claiming player\'s name, falling back to the seat label. No seat declared, no title: the outline alone, exactly as frames have always rendered. A frame may also declare BACKGROUND ART (`background: { image, x, y, w, h }`): a printed board image drawn inside the frame at the declared frame-relative rect, with zones mapped onto it — Railroad Ink\'s boards are exactly this (their full treatment is on the Railroad Ink tab), and the setup editor now edits it: upload, replace or remove the image, and set the rect it covers — the way a frame per player area is dressed as a special player board.', (sec) => {
  const frameStage = (frame, seats) => {
    const b = { kind: 'board', id: `pg-board-${frame.id}`, label: 'Frame board', width: 6.4, height: 4.4 };
    const inner = { kind: 'zone', id: `${frame.id}-inner`, label: 'Inside', title: false, at: { x: 1.2, y: 1.2, w: 4, h: 2 } };
    return boardEl(b, [b, frame, inner], makeView({}, [], 'Tyler', seats));
  };
  // A small printed board for the demos below: a pale field, a grid
  // and a ring — drawn as an SVG data URI like Railroad Ink's asset.
  const FRAME_ART = (() => {
    let body = '<rect x="0" y="0" width="400" height="300" fill="#e8e2cc"/>';
    for (let i = 1; i < 4; i++) body += `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="300" stroke="#8a8268" stroke-width="3"/>`;
    for (let i = 1; i < 3; i++) body += `<line x1="0" y1="${i * 100}" x2="400" y2="${i * 100}" stroke="#8a8268" stroke-width="3"/>`;
    body += '<circle cx="200" cy="150" r="52" fill="none" stroke="#20507a" stroke-width="8"/>';
    body += '<rect x="6" y="6" width="388" height="288" fill="none" stroke="#2f3338" stroke-width="6"/>';
    return `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${body}</svg>`)}`;
  })();
  story(sec, 'No seat declared — the border alone, no text', (w) => {
    w.appendChild(frameStage({ kind: 'frame', id: 'pg-f1', label: 'Area', at: { x: 0.2, y: 0.2, w: 6, h: 4 } }, PG_SEATS));
  });
  story(sec, 'Seat declared, claimed — the title is the player\'s name', (w) => {
    w.appendChild(frameStage({ kind: 'frame', id: 'pg-f2', label: 'Area', seat: 'P1', at: { x: 0.2, y: 0.2, w: 6, h: 4 } }, PG_SEATS));
  });
  story(sec, 'Seat declared, unclaimed — the title is the seat label', (w) => {
    w.appendChild(frameStage({ kind: 'frame', id: 'pg-f3', label: 'Area', seat: 'P2', at: { x: 0.2, y: 0.2, w: 6, h: 4 } },
      [{ id: 'P2', label: 'Player 2', username: null }]));
  });
  story(sec, 'Declared colour — the border in that colour', (w) => {
    w.appendChild(frameStage({ kind: 'frame', id: 'pg-f4', label: 'Area', color: '#2569c4', at: { x: 0.2, y: 0.2, w: 6, h: 4 } }, PG_SEATS));
  });
  story(sec, 'Seat + colour — a named, coloured area', (w) => {
    w.appendChild(frameStage({ kind: 'frame', id: 'pg-f5', label: 'Area', seat: 'P1', color: '#cf2e35', at: { x: 0.2, y: 0.2, w: 6, h: 4 } }, PG_SEATS));
  });
  story(sec, 'Background art — a printed board inside the frame, the zone mapped onto it', (w) => {
    w.appendChild(frameStage({
      kind: 'frame', id: 'pg-f6', label: 'Player board', seat: 'P1',
      at: { x: 0.2, y: 0.2, w: 6, h: 4 },
      background: { image: FRAME_ART, x: 0.4, y: 0.4, w: 5.2, h: 3.2 },
    }, PG_SEATS));
  });
  playground(sec, [
    { key: 'seat', label: 'seat', options: [['', '— none'], ['P1', 'P1'], ['P2', 'P2']] },
    { key: 'claimed', label: 'holder', options: [['yes', 'claimed'], ['no', 'unclaimed']] },
    { key: 'color', label: 'color', options: [['', '— undeclared (neutral)'], ['#2569c4', 'sapphire blue'], ['#cf2e35', 'ruby red']] },
    { key: 'background', label: 'background art', options: [['', '— none'], ['art', 'printed board (inset rect)'], ['full', 'printed board (fills the frame)']] },
  ], (state) => {
    const seats = [
      { id: 'P1', label: 'Player 1', username: state.claimed === 'yes' ? 'Tyler' : null },
      { id: 'P2', label: 'Player 2', username: state.claimed === 'yes' ? 'Sam' : null },
    ];
    const b = { kind: 'board', id: 'pg-board-frame-live', label: 'Frame board', width: 6.4, height: 4.4 };
    const frame = {
      kind: 'frame', id: 'pg-frame-live', label: 'Area', at: { x: 0.2, y: 0.2, w: 6, h: 4 },
      ...(state.seat ? { seat: state.seat } : {}),
      ...(state.color ? { color: state.color } : {}),
      ...(state.background === 'art' ? { background: { image: FRAME_ART, x: 0.4, y: 0.4, w: 5.2, h: 3.2 } } : {}),
      ...(state.background === 'full' ? { background: { image: FRAME_ART, x: 0, y: 0, w: 6, h: 4 } } : {}),
    };
    const inner = { kind: 'zone', id: 'pg-frame-live-inner', label: 'Inside', title: false, at: { x: 1.2, y: 1.2, w: 4, h: 2 } };
    return boardEl(b, [b, frame, inner], makeView({}, [], 'Tyler', seats));
  });
});

// --- Dice -------------------------------------------------------------------
storySection('Stories — Dice', 'A die is a piece whose prototype declares a LIST of faces; the piece shows the face currently up (its face index). Dice live in zones: a zone holding dice offers a Roll control — unless it declares roll: false, when it never does. The live, genuinely-rolling cup is the "Dice — the cup" section above; these are the still states.', (sec) => {
  const die = (id, face, faces) => ({ id, kind: 'die', label: 'D6', faces: faces || [1, 2, 3, 4, 5, 6], face, fromSupply: 'pg-dice', location: { component: 'pg-dz' } });
  story(sec, 'Die — first face up', (w) => {
    w.appendChild(stage(pieceEl(die('pd1', 0))));
  });
  story(sec, 'Die — sixth face up', (w) => {
    w.appendChild(stage(pieceEl(die('pd2', 5))));
  });
  story(sec, 'Die — word faces (a custom die declares its own)', (w) => {
    w.appendChild(stage(pieceEl(die('pd3', 1, ['one', 'two', 'three']))));
  });
  story(sec, 'A zone holding dice — the Roll control is offered', (w) => {
    const pieces = { a: die('pd4', 0), b: die('pd5', 3) };
    for (const p of Object.values(pieces)) p.location = { component: 'pg-dz-cup' };
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-dz-cup', label: 'Dice cup' },
      makeView(pieces, [], 'Tyler'), { rollDice: () => {} }));
  });
  story(sec, 'A held zone (roll: false) — dice present, no Roll control', (w) => {
    const pieces = { a: die('pd6', 2) };
    pieces.a.location = { component: 'pg-dz-held' };
    w.appendChild(zoneComponentEl({ kind: 'zone', id: 'pg-dz-held', label: 'Held dice', roll: false },
      makeView(pieces, [], 'Tyler'), { rollDice: () => {} }));
  });
  playground(sec, [
    { key: 'count', label: 'dice in the zone', options: [['3', '3'], ['0', '0'], ['1', '1'], ['5', '5']] },
    { key: 'roll', label: 'roll', options: [['yes', 'offered (default)'], ['no', 'roll: false']] },
  ], (state) => {
    const pieces = {};
    for (let i = 0; i < Number(state.count); i++) {
      pieces[`pdl${i}`] = { ...die(`pdl${i}`, i % 6), location: { component: 'pg-dz-live' } };
    }
    return zoneComponentEl(
      { kind: 'zone', id: 'pg-dz-live', label: 'Dice zone', ...(state.roll === 'no' ? { roll: false } : {}) },
      makeView(pieces, [], 'Tyler'), { rollDice: () => {} });
  });
});

// The storybook groups lead the Components tab (in a real browser;
// the DOM shim in the tests has no insertBefore, and there the groups
// simply stand where they were built — the catalogue below them).
{
  const panelEl = tabPanels.components;
  if (typeof panelEl.insertBefore === 'function' && panelEl.firstChild) {
    for (let i = storybookSections.length - 1; i >= 0; i--) {
      panelEl.insertBefore(storybookSections[i], panelEl.firstChild);
    }
  }
}

// Every section is built: mount the boards so they fit their
// viewports and wire their gestures, exactly as a live table's
// render does. Hidden tabs' boards defer their fit until shown
// (showTab re-mounts).
mountBoards();
mountSplitPanes();
