// Board Game Sandbox — shared engine.
//
// Plain ES-module JavaScript with no build step and no dependencies. The same
// file runs in three places:
//   - the Node local-dev server (local/server.js)
//   - the Cloudflare Worker / Durable Object (worker/)
//   - the end-to-end test (indirectly, through the local server)
//
// THE MODEL (design corrections, Tyler 14 Dec 2026 — see ../component-scope.md,
// "Generic movements; the agent interprets"):
//
//   - The engine knows ONLY generic components (pieces, supplies, zones/grids,
//     counters, markers, scorecards) and generic movements. There are no per-game
//     definitions, no state machines, no turn enforcement and no win logic
//     anywhere in this file — ever.
//   - A "game" is a table SETUP: a script of generic setup events (add a grid,
//     add two supplies, …) applied when a table is created. The setup says
//     what is on the table, never how a game works.
//   - A stack supply in a setup may declare `shuffle: true` (config data):
//     when a table is CREATED, that stack's contents are randomised before
//     the setup script runs, so the script's own deal (spawns from the
//     stack) deals random cards and the stored snapshot/ledger record what
//     was actually dealt. The setup file itself is never mutated — its
//     baked order stays deterministic for fixtures and validation.
//   - Anyone at the table can move anything (freedom of play). The ledger
//     records who did it. Interpretation — whose turn it effectively is,
//     whether a move won a game, what the bookkeeping should be — belongs to
//     the players and the AI GM, who reads the ledger and records rulings as
//     `annotation` actions in the same ledger.
//   - Identity is just a username, unique per table. Seats are plain table
//     furniture declared by a setup; claiming one gives movements an author.
//     Seating is TABLE ADMIN, not a turn: a claim is recorded as a standalone
//     single-action admin entry in the ledger and never opens or closes a
//     turn entry.
//   - A table may optionally be GM-RUN (chosen at creation, with a named GM
//     username and a free-text game brief — the rules context a GM agent is
//     handed). On a GM table, a non-GM player drafts their turn LOCALLY
//     (in their own client — nothing reaches the server while they draft)
//     and submits it as ONE batch (submitTurnBatch): the batch is folded
//     onto the current public state, and only if the whole batch applies
//     cleanly does it become a PENDING turn entry that only that player
//     and the GM can see; the public state does not change until the GM
//     approves the entry (its actions then fold into the public state as
//     a normal ledger entry) or rejects it (with an explanatory
//     annotation, visible to player + GM only). Only seated players may move pieces on a GM table, and only
//     the player named by the generic `current_turn` marker — which the GM
//     sets to pass play — may submit movements. The GM's own movements and
//     annotations are rulings and land immediately. Two protections keep
//     those rulings durable: while a submitted turn awaits approval, play
//     is with the GM and no other player may move or submit at all; and
//     undo on a GM table is the GM's alone, so a player cannot revert a
//     ruling (or an approved turn) and resurrect an earlier marker. None
//     of this is game logic: approval is a generic entry status, the
//     marker stays opaque, and open (non-GM) tables keep the free
//     behaviour exactly.
//
// PERSISTENCE — "ledger + current state", NOT full event sourcing:
//
//   - The table's CURRENT STATE is a first-class stored object, updated
//     incrementally as each movement is appended, persisted alongside the
//     ledger, and served directly on reads. Reads NEVER fold/replay the log.
//   - The LEDGER is a list of PER-TURN entries (see below). It exists for
//     history, catch-up ("actions since N"), replay-for-humans, per-turn
//     verification by the AI GM, and undo — not as the read path for state.
//
// THE LEDGER — entries are PER TURN, not one flat entry per movement:
//
//   entry = {
//     seq,          // entry index in the ledger
//     actor,        // the username whose turn this entry records (or the GM,
//                   // or "setup" for the setup script's entry)
//     prevState,    // SNAPSHOT of the table state as it was when this entry
//                   // opened — present ONLY on checkpoint entries (every
//                   // LEDGER_CHECKPOINT_EVERY entries; entry 0 always).
//                   // Every other entry stores its actions alone, and its
//                   // before-state is DERIVED server-side by stateAtEntry:
//                   // clone the nearest checkpoint at or before the point,
//                   // then replay the intervening entries' actions through
//                   // the ordinary fold. Actions record their outcomes
//                   // (spawned piece ids, dice faces, drawn cards), so the
//                   // replay is exact — the chain invariant below is what
//                   // the whole design already rested on. Reads that serve
//                   // an entry (the ledger read, via redactEntry) attach
//                   // the reconstructed snapshot, so the wire shape is the
//                   // one it always was; only STORAGE is checkpointed.
//                   // (Pending turn entries are not ledger entries and
//                   // keep their own snapshot: theirs is the state a batch
//                   // folded over, which a later undo can make
//                   // underivable from the ledger — see submitTurnBatch.)
//     actions,      // the generic movements that actor carried out this turn
//     openedAt, closedAt, closedBy, open
//   }
//
//   - During a turn, movements apply to the current state LIVE (others can
//     watch) while being collected into the currently open entry.
//   - An action from a different actor than the open entry's closes that
//     entry and opens a new one for them. `end_turn` (an API control, not a
//     movement) closes the open entry without opening the next — the next
//     action opens it, with prevState = the state at that moment.
//   - GM bookkeeping between rounds is just a GM entry of the same shape.
//   - The current-turn marker (markers.current_turn) is a generic marker set
//     by players/GM; it effectively points at whose entry is open. The engine
//     stores it and NEVER interprets it.
//   - Because a checkpoint entry carries its prevState and every entry's
//     actions fold exactly onto the next state (see replayEntry), an entry
//     is a self-contained unit for the GM to interpret/verify, a per-turn
//     diff for replay, and the natural UNDO unit: reverting an entry =
//     restore the state it opened from (stateAtEntry) and drop the entry.

// ---------------------------------------------------------------------------
// The generic movement vocabulary — the whole language of the sandbox
// ---------------------------------------------------------------------------

export const EVENT_TYPES = new Set([
  'component_added', // { component } — a board, grid, zone, supply, counter or scorecard appears
  'piece_spawned', //   { fromSupply?, piece?, pieceId?, to } — a piece appears.
  //                      When `to` names a SUPPLY, no piece appears at all:
  //                      the drawn item is absorbed straight into that
  //                      supply's stock (its count rises; a stack supply
  //                      gains the prototype on top). That is how a token
  //                      moves pool to pool — out of one supply, into
  //                      another — as ONE movement: the source counts
  //                      down, the destination counts up, and the ledger
  //                      action names both pools, so playback can fly the
  //                      token between them. No pieceId is recorded (there
  //                      is no piece), and spawning from a supply into
  //                      itself is a recorded no-op (drawn and put
  //                      straight back). The destination must be one of
  //                      the drawn item's OWN supplies (see Supply
  //                      membership below): a player's gem pool is the
  //                      same furniture as the bank's, and an Emerald
  //                      pool accepts Emerald tokens from either — but
  //                      never an Onyx. What a pool-to-pool movement
  //                      MEANS (a take, a payment) is for the players
  //                      and the GM.
  'piece_moved', //     { pieceId, to } — engine records "from" into the action
  'piece_removed', //   { pieceId, toSupply? } — the piece leaves the table;
  //                      engine records "from" into the action. Its stock
  //                      returns to the supply it was spawned from — or,
  //                      when `toSupply` names another of the piece's OWN
  //                      supplies (see Supply membership below), the piece
  //                      is absorbed into THAT supply's stock instead and
  //                      the origin keeps the count it lost at spawn: a
  //                      gem token dropped onto its colour's player pool
  //                      joins that pool. A supply that is not the piece's
  //                      own refuses it. `toSupply` naming the piece's own
  //                      origin is exactly the plain return.
  'counter_changed', // { counterId, delta } or { counterId, value }
  'marker_set', //      { key, value } — generic key/value table marker; the
  //                      engine stores it and NEVER interprets it
  'zone_privacy_set', // { zone, private } — a zone's privacy designation,
  //                      changed at runtime: `private` is the new holder
  //                      (a seat id, or any holder string no seat can
  //                      claim, e.g. 'dummy' — only the GM sees past it),
  //                      or null/absent to make the zone PUBLIC. This is
  //                      the same `private` field a setup declares on a
  //                      zone (see the redaction section), set by a
  //                      movement instead of only at setup: the
  //                      designation lives in state, so snapshots,
  //                      checkpoints, replay and undo carry it like any
  //                      other state, and redaction — which always reads
  //                      the CURRENT designation — follows the flip on
  //                      every read path the moment it lands. What a
  //                      flip MEANS (a dummy turned face up after the
  //                      bidding, a player's revelation) is for the
  //                      players and the GM, never the engine.
  'annotation', //      { text } — a free-text ruling/note by a username; this
  //                      is how the AI GM records what movements mean
  'chat_posted', //     { text } — a chat message at the table, from a seated
  //                      player or the GM. Chat lives INLINE in the ledger
  //                      (Tyler, 16 Dec 2026): a message is a standalone
  //                      closed entry of exactly this one action, appended
  //                      only by the postChat operation — never part of a
  //                      turn (appendAction and submitTurnBatch both refuse
  //                      the type), never a pending turn, and it changes NO
  //                      game state: the fold is the universal eventCount
  //                      bump and nothing else, so the long poll wakes on a
  //                      message exactly as it wakes on a move, while
  //                      pendingCount/pendingVersion stay untouched. Undo
  //                      skips chat entries entirely (see undoLastEntry):
  //                      a message is conversation, not a move, and is
  //                      never reverted. The GM listens through the same
  //                      ledger — gmContext carries the latest messages —
  //                      and answers by posting its own chat entry.
  'seat_claimed', //    { seat, username } — identity bookkeeping only
  'dice_rolled', //     { zone, rollsInto?, rolls: [{ pieceId, face }] } — the
  //                      dice in a zone landed on new faces. The results are
  //                      generated by the SERVER at roll time and recorded
  //                      in the action; clients can never append this type
  //                      themselves with results of their own choosing
  //                      (appendAction refuses it outright; submitTurnBatch
  //                      accepts it only by REFERENCE to a sealed roll —
  //                      see sealRoll below), so a recorded roll is a fact
  //                      of the game, never a claim. A zone may declare
  //                      `rollsInto: '<zoneId>'` — where its dice land when
  //                      rolled (the physical flow: dice in the cup, shake,
  //                      dump the cup's contents into the tray); the roll
  //                      operation stamps the target into the action and
  //                      the fold moves the dice as it re-faces them, one
  //                      atomic step. Without rollsInto, a roll changes
  //                      faces in place, as rolls always did. A zone may
  //                      instead declare `roll: false` — it offers NO roll
  //                      at all: the client shows no Roll control for it
  //                      and both roll operations refuse it. That is how a
  //                      setup keeps held dice safe: the keepers sit in a
  //                      no-roll zone and can never be re-rolled in place
  //                      (they can still be moved, like any piece). No
  //                      declaration — or `roll: true` — keeps the ordinary
  //                      behaviour: a zone holding dice may be rolled.
  'scorecard_cell_set', // { scorecardId, row, seat, text } — one cell of a
  //                      scorecard component now holds this free text for
  //                      this seat's column. An ordinary movement: it is
  //                      drafted and approved like any other on GM tables,
  //                      and undoes like any other.
  'piece_oriented', //  { pieceId, facing, flipped } — a piece's orientation
  //                      changed: `facing` is its new quarter-turn count
  //                      (0–3, clockwise) and `flipped` whether it now
  //                      shows its flipped side. Orientation is CAPABILITY
  //                      data: a piece only carries a facing because its
  //                      prototype declared `rotate: true`, and only
  //                      carries a flipped side because its prototype
  //                      declared `flip: true` (with an optional
  //                      `flipImage` asset for that side — absent one, the
  //                      renderer mirrors the base art). The fold refuses
  //                      to change a facing the piece never declared, or
  //                      flip a piece with no flipped side — the same
  //                      declaration-enforced pattern as a zone's
  //                      `roll: false`. What a facing MEANS (a tile's edge
  //                      pattern under rotation) is for the players and
  //                      the GM, who read `facing`/`flipped` straight off
  //                      the piece in state.
]);

const COMPONENT_KINDS = new Set(['board', 'grid', 'zone', 'supply', 'counter', 'scorecard', 'readout', 'frame']);

// The longest chat message the table accepts (postChat enforces it, and
// applyEvent re-checks it so a recorded message always folds).
export const CHAT_TEXT_MAX = 500;

// Movement types that physically change the table. On a GM-run table these
// require the actor to hold a claimed seat (see appendAction and
// submitTurnBatch). Exported so the web client — which folds movements
// locally with this same engine — can mirror the gate in its draft checks
// from the one source, never a copied list.
export const SEAT_GATED_TYPES = new Set([
  'piece_spawned',
  'piece_moved',
  'piece_removed',
  'piece_oriented',
  'counter_changed',
  'zone_privacy_set',
]);

// Canvas views + the split layout (18 Dec 2026): a setup may declare
// named rectangular VIEWS of its board ({ id, name, rect, seat? } — a
// view bound to a seat is a PLAYER view) and a SPLIT ({ clip, panes }
// — each pane bound to one canvas view or a list of them). Pure
// rendering data for the client (web/splitview.js): the engine stores
// the declarations and serves them back on state reads, and never
// acts on them. They are snapshotted into the table config at
// creation (createRuntime reads them off the setup), exactly like the
// brief — editing a setup afterwards reaches new tables only. The
// normalisers are lenient (a malformed declaration degrades to no
// split at all, never a broken table); validateSetup is the strict
// pass that refuses a malformed declaration at creation time.
function normaliseViews(views) {
  if (!Array.isArray(views) || views.length === 0) return null;
  const out = [];
  const seen = new Set();
  for (const v of views) {
    if (!v || typeof v.id !== 'string' || !v.id || seen.has(v.id)) return null;
    const r = v.rect;
    if (!r || ![r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
      !(r.w > 0) || !(r.h > 0)) return null;
    seen.add(v.id);
    out.push({
      id: v.id,
      name: typeof v.name === 'string' && v.name ? v.name : v.id,
      rect: { x: r.x, y: r.y, w: r.w, h: r.h },
      ...(typeof v.seat === 'string' && v.seat ? { seat: v.seat } : {}),
    });
  }
  return out;
}

function normaliseSplit(split, views) {
  if (!split || typeof split !== 'object' || !views) return null;
  if (!Array.isArray(split.panes) || split.panes.length === 0) return null;
  const ids = new Set(views.map((v) => v.id));
  const panes = [];
  for (const p of split.panes) {
    if (!p || !Array.isArray(p.views) || p.views.length === 0) return null;
    if (!p.views.every((id) => ids.has(id))) return null;
    // A pane may declare a SHARE — its relative size in the layout
    // (web/splitview.js honours it; undeclared panes keep the
    // stylesheet's default proportions). Rendering data like the
    // rest of the declaration: carried only when a valid positive
    // number, dropped otherwise (validateSetup is the strict pass).
    const share = typeof p.share === 'number' && Number.isFinite(p.share) && p.share > 0
      ? p.share : null;
    panes.push({ views: [...p.views], ...(share != null ? { share } : {}) });
  }
  return { clip: split.clip === 'free' ? 'free' : 'hard', panes };
}

// Table configuration, chosen at creation and held on the runtime — it is
// NOT part of the game state and no movement can change it. `gm` tables are
// GM-run; `gmUsername` names the approver; `brief` is the free-text rules
// context (which game, house rules, GM duties) served back on state reads.
function normaliseConfig(config) {
  const base = !config || !config.gm
    ? { gm: false, gmUsername: null, brief: null }
    : {
        gm: true,
        gmUsername: config.gmUsername || null,
        brief: typeof config.brief === 'string' && config.brief ? config.brief : null,
      };
  // Views/split ride along only when declared and well-formed — a
  // table without them keeps the exact config shape it always had.
  const views = config ? normaliseViews(config.views) : null;
  if (views) {
    base.views = views;
    const split = normaliseSplit(config.split, views);
    if (split) base.split = split;
  }
  // The canvas colour rides the same way: only a declared
  // (non-empty string) colour snapshots into the config, so a table
  // whose setup declares none keeps the exact config shape — and
  // state read — it always had. The renderer resolves it ahead of
  // any legacy board `color` (see render.js's canvasColorOf).
  if (config && typeof config.canvasColor === 'string' && config.canvasColor) {
    base.canvasColor = config.canvasColor;
  }
  // The canvas image rides with the colour, under the same rule
  // (a string within the storage cap; validateSetup is strict).
  if (config && typeof config.canvasImage === 'string' && config.canvasImage &&
    config.canvasImage.length <= 700000) {
    base.canvasImage = config.canvasImage;
  }
  // A PREVIEW table (the setup editor's play mode, item 3c chunk 3):
  // created from an editor draft so its owner can see the draft in
  // action. The flag is config, not state — no movement can set or
  // clear it — and it rides only when true, so an ordinary table
  // keeps the exact config shape it always had.
  if (config && config.preview === true) base.preview = true;
  return base;
}

function holdsSeat(state, username) {
  return Object.values(state.seats).some((s) => s.username === username);
}

// ---------------------------------------------------------------------------
// Setup validation — a setup is data: { id, name, seats?, events: [...] }
// where events are generic movements (the setup script).
// ---------------------------------------------------------------------------

export function validateSetup(setup) {
  const errors = [];
  if (!setup || typeof setup !== 'object') return ['setup must be an object'];
  if (!setup.id) errors.push('missing "id"');
  if (!setup.name) errors.push('missing "name"');
  if (setup.seats != null) {
    if (!Array.isArray(setup.seats)) {
      errors.push('"seats" must be an array of { id, label }');
    } else {
      const seen = new Set();
      for (const s of setup.seats) {
        if (!s.id) errors.push('every seat needs an "id"');
        if (seen.has(s.id)) errors.push(`duplicate seat id "${s.id}"`);
        seen.add(s.id);
      }
    }
  }
  // Canvas views + split (rendering declarations only — see
  // normaliseViews): judged strictly here so a malformed declaration
  // is a creation-time error with a reason, never a silent mis-render.
  if (setup.views != null) {
    if (!Array.isArray(setup.views)) {
      errors.push('"views" must be an array of { id, name, rect, seat? }');
    } else {
      const seen = new Set();
      const seatIds = new Set((Array.isArray(setup.seats) ? setup.seats : []).map((s) => s && s.id));
      for (const v of setup.views) {
        if (!v || !v.id) {
          errors.push('every view needs an "id"');
          continue;
        }
        if (seen.has(v.id)) errors.push(`duplicate view id "${v.id}"`);
        seen.add(v.id);
        const r = v.rect;
        if (!r || ![r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
          !(r.w > 0) || !(r.h > 0)) {
          errors.push(`view "${v.id}" needs a rect { x, y, w, h } of finite numbers with w and h > 0`);
        }
        if (v.seat != null && !seatIds.has(v.seat)) {
          errors.push(`view "${v.id}" is bound to seat "${v.seat}", which the setup does not declare`);
        }
      }
    }
  }
  if (setup.split != null) {
    const viewIds = new Set((Array.isArray(setup.views) ? setup.views : []).map((v) => v && v.id));
    if (typeof setup.split !== 'object' || !Array.isArray(setup.split.panes) || setup.split.panes.length === 0) {
      errors.push('"split" must be { clip?, panes: [{ views: [viewId, ...] }] } with at least one pane');
    } else {
      if (setup.split.clip != null && setup.split.clip !== 'hard' && setup.split.clip !== 'free') {
        errors.push(`split clip ${JSON.stringify(setup.split.clip)} — must be "hard" or "free"`);
      }
      setup.split.panes.forEach((p, i) => {
        if (!p || !Array.isArray(p.views) || p.views.length === 0) {
          errors.push(`split pane ${i + 1} must bind at least one view`);
          return;
        }
        if (p.share != null &&
          !(typeof p.share === 'number' && Number.isFinite(p.share) && p.share > 0)) {
          errors.push(`split pane ${i + 1} share must be a positive number`);
        }
        for (const id of p.views) {
          if (!viewIds.has(id)) {
            errors.push(`split pane ${i + 1} binds view "${id}", which the setup does not declare`);
          }
        }
      });
    }
  }
  // The canvas colour (18 Dec 2026): a SETUP-level declaration,
  // `canvasColor` — a CSS colour string the whole table surface
  // renders in, undeclared = the renderer's cream default. It
  // began the day as `color` on the board component and moved here
  // when the board became deletable in the setup editor: a colour
  // that must survive the board's deletion cannot live on the
  // board. (A board may still carry a legacy `color` from before
  // the move — the renderer reads it as a fallback, and its own
  // validation below still applies; the editor no longer writes
  // it.) Pure presentation like views/split: judged strictly here,
  // snapshotted into the table config at creation.
  if (setup.canvasColor != null) {
    if (typeof setup.canvasColor !== 'string' || setup.canvasColor === '') {
      errors.push(`"canvasColor" ${JSON.stringify(setup.canvasColor)} — it must be a non-empty string (a CSS colour for the canvas; undeclared, the canvas is cream)`);
    }
  }
  // The canvas IMAGE (the "mat", same addition): `canvasImage` —
  // an image painted over the canvas surface itself, ahead of the
  // colour (the colour still paints the area behind/around the
  // canvas). A URL or a data URI: the setup editor's upload stores
  // the file as a data URI inside the setup, so the image persists
  // with drafts, published overrides and table snapshots with no
  // asset store to keep in step. The length cap keeps a setup —
  // which is stored whole in D1 rows — bounded: the editor refuses
  // uploads over 384 KiB (≈524k of data URI); this cap leaves
  // headroom over that and still refuses a runaway string.
  if (setup.canvasImage != null) {
    if (typeof setup.canvasImage !== 'string' || setup.canvasImage === '') {
      errors.push(`"canvasImage" must be a non-empty string (an image URL or data URI painted on the canvas; undeclared, the canvas paints its colour)`);
    } else if (setup.canvasImage.length > 700000) {
      errors.push(`"canvasImage" is ${setup.canvasImage.length} characters — the cap is 700000 (the editor's upload limit keeps an image well under it)`);
    }
  }
  if (!Array.isArray(setup.events)) {
    errors.push('"events" must be an array of generic setup movements');
    return errors;
  }
  // Validate the script by dry-running it against a scratch state.
  const scratch = createEmptyState(setup, 'validate');
  setup.events.forEach((ev, i) => {
    if (!ev || !EVENT_TYPES.has(ev.type)) {
      errors.push(`setup event ${i}: unknown type "${ev && ev.type}"`);
      return;
    }
    const res = applyEvent(scratch, {
      type: ev.type,
      actor: 'setup',
      payload: structuredClone(ev.payload || {}),
    });
    if (!res.ok) errors.push(`setup event ${i} (${ev.type}): ${res.error}`);
  });
  // A zone's dump target (rollsInto) can only be judged once every
  // component exists — a setup may add the cup before the tray — so it
  // is checked over the folded scratch state, not per event. The same
  // pass judges `roll` declarations (a zone may declare roll: false to
  // offer no roll — see the dice_rolled note above).
  for (const comp of Object.values(scratch.components)) {
    if (!comp) continue;
    if (comp.roll != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares roll but is a ${comp.kind} — only a zone can declare whether it offers a roll`);
      } else if (typeof comp.roll !== 'boolean') {
        errors.push(`zone "${comp.id}" declares roll ${JSON.stringify(comp.roll)} — it must be true or false (false offers no roll)`);
      }
    }
    // Display declarations, judged in the same pass: `fan` picks a
    // zone's fan display ("vertical" cascades its cards downward,
    // "horizontal" cascades them sideways), `stack` picks a zone's
    // non-overlapping stack display ("vertical" lays its cards one
    // below another at full size, never overlapping), and
    // `title` places a zone's title: absent/true shows the header
    // title, false hides it, and a STRING is the title text shown ON
    // the zone itself (an in-zone label, no header) — for the one
    // drop zone whose name must stay visible on a table where every
    // other title is suppressed. All pure presentation — the engine
    // stores them verbatim and never acts on them — but a malformed
    // declaration is a setup bug worth refusing here rather than
    // mis-rendering silently.
    if (comp.fan != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares fan but is a ${comp.kind} — only a zone can declare a fan display`);
      } else if (comp.fan !== 'vertical' && comp.fan !== 'horizontal') {
        errors.push(`zone "${comp.id}" declares fan ${JSON.stringify(comp.fan)} — the fan displays are "vertical" and "horizontal"`);
      }
    }
    if (comp.stack != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares stack but is a ${comp.kind} — only a zone can declare a stack display`);
      } else if (comp.stack !== 'vertical') {
        errors.push(`zone "${comp.id}" declares stack ${JSON.stringify(comp.stack)} — the stack display is "vertical"`);
      }
    }
    if (comp.title != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares title but is a ${comp.kind} — only a zone can place its title`);
      } else if (typeof comp.title !== 'boolean' && !(typeof comp.title === 'string' && comp.title.length > 0)) {
        errors.push(`zone "${comp.id}" declares title ${JSON.stringify(comp.title)} — it must be true or false (false hides the title), or a non-empty string (that text shown on the zone itself)`);
      }
    }
    // `bare` strips a zone's own chrome: a bare zone renders with no
    // border and no background of its own and sharp square corners —
    // a single cell of a grid, say, where the dressing belongs to the
    // board around it and the cells must read as one continuous
    // surface. Pure presentation like the declarations above; a
    // declared pool colour still tints a bare zone (the tint is the
    // board's dressing, not the zone's chrome), and the drop-target
    // highlight still lands while a piece is dragged over it.
    if (comp.bare != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares bare but is a ${comp.kind} — only a zone can render bare`);
      } else if (typeof comp.bare !== 'boolean') {
        errors.push(`zone "${comp.id}" declares bare ${JSON.stringify(comp.bare)} — it must be true or false (true renders the zone with no border or background of its own)`);
      }
    }
    // `pad` is a zone's INTERNAL PADDING, in board units: the inset
    // between the zone's edge and the items the renderer lays out
    // inside it — the card fans, the vertical stack, the tight card
    // frame and the flow grid that position-less drops land in.
    // Undeclared, the renderer uses its built-in default inset;
    // declared, the value replaces it. Pieces carrying their own
    // in-zone position are not the padding's business — they keep
    // their spots exactly. Pure presentation like the declarations
    // above (Tyler, 18 Dec 2026: the Splendor shop cards should sit
    // further inside their slots) — the engine stores it verbatim
    // and never acts on it, but a malformed declaration is a setup
    // bug worth refusing here rather than mis-rendering silently.
    if (comp.pad != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares pad but is a ${comp.kind} — only a zone can declare internal padding`);
      } else if (typeof comp.pad !== 'number' || !Number.isFinite(comp.pad) || comp.pad < 0) {
        errors.push(`zone "${comp.id}" declares pad ${JSON.stringify(comp.pad)} — it must be a non-negative number (board units of padding between the zone's edge and the items laid out inside it)`);
      }
    }
    // `border` places a zone's border in the render order: "front"
    // draws the frame line OVER the zone's contents (a piece spilling
    // across the edge passes under the line), "behind" — and
    // undeclared, the way zones have always rendered — draws it
    // under them. Pure presentation like the declarations above; the
    // renderer alone reads it.
    if (comp.border != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares border but is a ${comp.kind} — only a zone can place its border`);
      } else if (comp.border !== 'front' && comp.border !== 'behind') {
        errors.push(`zone "${comp.id}" declares border ${JSON.stringify(comp.border)} — it must be "front" (the border drawn over the contents) or "behind" (under them, the default)`);
      }
    }
    // `contains` is a zone's rendering mode (Tyler, 18 Dec 2026): a
    // zone is a marked space on the table, and by default it is
    // GUIDANCE — it shows where items go, and an item placed in it
    // paints over the zone and may spill past its edge whole, the
    // way a card put down across a printed line shows in full. A
    // zone declaring `contains: true` opts into the other mode: it
    // CONTAINS its items — they cannot render outside its box and
    // are cut at its edge. Pure presentation like the declarations
    // above; the renderer alone reads it.
    if (comp.contains != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares contains but is a ${comp.kind} — only a zone can contain its items`);
      } else if (typeof comp.contains !== 'boolean') {
        errors.push(`zone "${comp.id}" declares contains ${JSON.stringify(comp.contains)} — it must be true or false (true contains the items inside the zone's box; undeclared, the zone is guidance and items may render past its edge)`);
      }
    }
    // `color` on a BOARD is the canvas colour (Tyler, 18 Dec 2026):
    // the colour the board's surface — and everything behind the
    // canvas — is painted in. A CSS colour string; undeclared, the
    // renderer paints its cream default. Pure presentation
    // like the declarations above: the engine stores it verbatim
    // and never acts on it, but a malformed declaration is a setup
    // bug worth refusing here rather than mis-rendering silently.
    // (Other kinds declare `color` for their own dressing — pieces,
    // zones, frames — and those stay unjudged here, as they have
    // always been.)
    if (comp.kind === 'board' && comp.color != null) {
      if (typeof comp.color !== 'string' || comp.color === '') {
        errors.push(`board "${comp.id}" declares color ${JSON.stringify(comp.color)} — it must be a non-empty string (a CSS colour for the canvas; undeclared, the canvas is cream)`);
      }
    }
    // `background` is a FRAME's printed board art: an image drawn
    // inside the frame at a declared rect (`x`/`y`/`w`/`h` in board
    // units, relative to the frame's own `at` origin), with the
    // frame's zones mapped onto it — generate the background, then
    // map drop zones onto it (Tyler, 17 Dec 2026 — the Railroad Ink
    // board: grid lines, exits and the central outline are printed in
    // the art; the cells over them stay bare and invisible). Pure
    // presentation like the declarations above: the engine stores it
    // verbatim and never acts on it, but a malformed declaration is a
    // setup bug worth refusing here. The rect must fit inside the
    // frame's own rect, so the art can never spill past the frame it
    // dresses. Alignment under zoom is the renderer's business and
    // holds by construction: slots and the background alike are laid
    // out as percentages of the same board geometry, so the one board
    // transform scales them together (see render.js's frameBackgroundEl).
    if (comp.background != null) {
      if (comp.kind !== 'frame') {
        errors.push(`component "${comp.id}" declares background but is a ${comp.kind} — only a frame can carry background art`);
      } else if (typeof comp.background !== 'object' || Array.isArray(comp.background)) {
        errors.push(`frame "${comp.id}" declares background ${JSON.stringify(comp.background)} — it must be an object { image, x, y, w, h } (the art and the rect it covers, in board units relative to the frame)`);
      } else {
        const bg = comp.background;
        if (typeof bg.image !== 'string' || bg.image.length === 0) {
          errors.push(`frame "${comp.id}" declares background image ${JSON.stringify(bg.image)} — it must be a non-empty string (the art's URL or data URI)`);
        }
        const nums = ['x', 'y', 'w', 'h'].every((k) => typeof bg[k] === 'number' && Number.isFinite(bg[k]));
        if (!nums || !(bg.x >= 0) || !(bg.y >= 0) || !(bg.w > 0) || !(bg.h > 0)) {
          errors.push(`frame "${comp.id}" declares background rect ${JSON.stringify({ x: bg.x, y: bg.y, w: bg.w, h: bg.h })} — x/y must be finite numbers ≥ 0 and w/h finite numbers > 0 (board units, relative to the frame)`);
        } else if (comp.at && Number.isFinite(comp.at.w) && Number.isFinite(comp.at.h) &&
          (bg.x + bg.w > comp.at.w + 1e-9 || bg.y + bg.h > comp.at.h + 1e-9)) {
          errors.push(`frame "${comp.id}" declares background rect x ${bg.x} y ${bg.y} w ${bg.w} h ${bg.h}, which spills outside the frame's own ${comp.at.w}×${comp.at.h} rect`);
        }
      }
    }
    // `displayName` is the friendly name a component DISPLAYS as, on
    // any kind: the renderer shows it wherever the component's label
    // is shown, while the stored label (and every generated action
    // text) keeps the underlying name. Pure presentation, like the
    // declarations above — but a non-string value is a setup bug.
    if (comp.displayName != null) {
      if (typeof comp.displayName !== 'string' || comp.displayName.length === 0) {
        errors.push(`component "${comp.id}" declares displayName ${JSON.stringify(comp.displayName)} — it must be a non-empty string (the friendly name the component displays as)`);
      }
    }
    // Dice-tray declarations, judged in the same pass: `tray: true`
    // marks a zone as a DICE TRAY — a canvas component holding dice,
    // carrying its own roll button on the tray itself, whose dice offer
    // a per-die reroll through the piece toolbar. `rollBy` tightens WHO
    // may roll a zone's dice at all (the tray's button, an ordinary
    // zone's Roll control and per-die rerolls alike): absent or "any"
    // keeps the sandbox default (anyone), "gm" restricts rolling to
    // the table's GM, "seated" to players holding a claimed seat. Both
    // are capability data — the engine enforces them in the roll
    // operations (rollPermitted) and the client mirrors them for its
    // controls; neither says anything about any game.
    if (comp.tray != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares tray but is a ${comp.kind} — only a zone can be a dice tray`);
      } else if (typeof comp.tray !== 'boolean') {
        errors.push(`zone "${comp.id}" declares tray ${JSON.stringify(comp.tray)} — it must be true or false`);
      }
    }
    if (comp.rollBy != null) {
      if (comp.kind !== 'zone') {
        errors.push(`component "${comp.id}" declares rollBy but is a ${comp.kind} — only a zone can restrict who rolls its dice`);
      } else if (comp.rollBy !== 'any' && comp.rollBy !== 'gm' && comp.rollBy !== 'seated') {
        errors.push(`zone "${comp.id}" declares rollBy ${JSON.stringify(comp.rollBy)} — it must be "any", "gm" or "seated"`);
      }
    }
    if (comp.rollsInto == null) continue;
    if (comp.kind !== 'zone') {
      errors.push(`component "${comp.id}" declares rollsInto but is a ${comp.kind} — only a zone can dump its dice when rolled`);
      continue;
    }
    if (typeof comp.rollsInto !== 'string' || !scratch.components[comp.rollsInto]) {
      errors.push(`zone "${comp.id}" declares rollsInto "${comp.rollsInto}", which is not a component in this setup`);
    } else if (scratch.components[comp.rollsInto].kind !== 'zone') {
      errors.push(`zone "${comp.id}" dumps into "${comp.rollsInto}", which is a ${scratch.components[comp.rollsInto].kind}, not a zone`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// State — the first-class current state of a table
// ---------------------------------------------------------------------------

export function createEmptyState(setup, tableId) {
  const seats = {};
  for (const s of setup.seats || []) {
    seats[s.id] = { id: s.id, label: s.label || s.id, username: null };
  }
  return {
    tableId,
    setupId: setup.id,
    setupName: setup.name,
    seats, //        seatId -> { id, label, username|null }
    components: {}, // componentId -> component (+ runtime: supply.remaining, counter.value)
    pieces: {}, //     pieceId -> { ...prototype fields, id, label, kind, fromSupply, location }
    markers: {}, //    key -> value (opaque to the engine)
    pieceSeq: 0, //    counter for generated piece ids
    eventCount: 0, //  total movements applied (== number of actions in the ledger)
  };
}

const fail = (error) => ({ ok: false, error });

// ---------------------------------------------------------------------------
// Seat-owned components — a component may declare which seat it belongs
// to, as config data: `seat: '<seatId>'` is the general declaration, and
// a private player area's `private: '<seatId>'` (see the redaction
// section below) names its owning seat in exactly the same way, so it
// implies the same ownership. The declaration is data — the engine
// never interprets what belonging to a seat MEANS for any game.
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

// The label a component goes by in generated text: while the seat it
// belongs to is CLAIMED, the claiming username stands in for the seat —
// "Player 1 — gem pool" becomes "Janelle — gem pool", and a label that
// names the seat by id ("P1 Prestige", "P1 Score") becomes "Janelle
// Prestige" / "Janelle Score". An unclaimed seat (or a component with
// no seat) keeps the configured label verbatim. Substitution happens
// where a label is GENERATED (action texts here, at the moment of the
// action; the stored component label itself never changes), so a seat
// claimed mid-game renames the areas from that moment on and history
// keeps the words it was written with.
export function displayComponentLabel(state, comp) {
  const label = comp ? comp.label || comp.id : '';
  const seatId = seatOfComponent(comp);
  if (!seatId || !state || !state.seats) return label;
  const seat = state.seats[seatId];
  if (!seat || !seat.username) return label;
  if (seat.label && label.includes(seat.label)) {
    return label.split(seat.label).join(seat.username);
  }
  return label.replace(new RegExp(`\\b${escapeRegExp(seatId)}\\b`), seat.username);
}

// ---------------------------------------------------------------------------
// Dice — a piece is a DIE when its prototype declares a LIST of faces
// (`faces: [...]`, config data like any other prototype field). A d6 is
// the face list [1, 2, 3, 4, 5, 6]; a custom die declares labels, or
// face objects ({ label, value?, image?, color? }) — the model never
// hardcodes a number of sides. The piece's `face` field is the INDEX
// of the face currently up; rolling replaces it (see the dice_rolled
// movement and rollDiceInZone). The engine deals in indices only —
// what a face MEANS (a pip count, a symbol, a success) is, like
// everything else here, for the players and the GM to interpret.
// ---------------------------------------------------------------------------
export function isDiePiece(piece) {
  return !!piece && Array.isArray(piece.faces) && piece.faces.length > 0;
}

// A face's display label: a primitive face labels itself; a face object
// labels by its `label` (falling back to its `value`).
export function dieFaceLabel(face) {
  if (face == null) return '';
  if (typeof face === 'object') return String(face.label ?? face.value ?? '');
  return String(face);
}

// A prototype's declared faces, validated: when `faces` is present at
// all it must be a non-empty array. A face is either a primitive (it
// labels itself — a d6's numbers, a coin's names) or an object naming
// the face (`label`, falling back to `value`) and optionally declaring
// its art (`image`) and colour (`color`) — a CUSTOM die is exactly
// this: named faces with drawn art instead of numbers. A face may
// appear more than once in the list; duplication IS the weighting (a
// physical die prints the face twice), and the roll operation picks a
// list position uniformly, so no other weighting machinery exists.
// Returns an error string or null.
function facesError(proto) {
  if (!proto || proto.faces == null) return null;
  if (!Array.isArray(proto.faces) || proto.faces.length === 0) {
    return 'a prototype\'s "faces" must be a non-empty array when declared';
  }
  for (const face of proto.faces) {
    if (face == null) return 'a die face cannot be null';
    if (typeof face === 'object') {
      if (face.label == null && face.value == null) {
        return 'a die face object needs a "label" (or a "value") naming the face';
      }
      if (face.image != null && typeof face.image !== 'string') {
        return 'a die face\'s "image" must be a string (its art asset) when declared';
      }
      if (face.color != null && typeof face.color !== 'string') {
        return 'a die face\'s "color" must be a string when declared';
      }
    } else if (typeof face !== 'string' && typeof face !== 'number') {
      return 'a die face must be a string, a number, or a face object';
    }
  }
  return null;
}

// A prototype's declared ORIENTATION capabilities, validated: `rotate`
// and `flip` are booleans when present (the piece toolbar offers what
// they declare — see piece_oriented), `flipImage` is the flipped
// side's asset (a string) when present, and a prototype may also seed
// the starting orientation (`facing` a quarter-turn count 0–3,
// `flipped` a boolean). Returns an error string or null.
function orientationError(proto) {
  if (!proto) return null;
  if (proto.rotate != null && typeof proto.rotate !== 'boolean') {
    return 'a prototype\'s "rotate" must be true or false when declared';
  }
  if (proto.flip != null && typeof proto.flip !== 'boolean') {
    return 'a prototype\'s "flip" must be true or false when declared';
  }
  if (proto.flipImage != null && typeof proto.flipImage !== 'string') {
    return 'a prototype\'s "flipImage" must be a string (the flipped side\'s asset) when declared';
  }
  if (
    proto.facing != null &&
    (!Number.isInteger(proto.facing) || proto.facing < 0 || proto.facing > 3)
  ) {
    return 'a prototype\'s "facing" must be a quarter-turn count (0–3) when declared';
  }
  if (proto.flipped != null && typeof proto.flipped !== 'boolean') {
    return 'a prototype\'s "flipped" must be true or false when declared';
  }
  return null;
}

// A prototype's declared SHAPE, validated: absent, a piece renders as
// the round token pieces have always been; `shape: "square"` declares
// a square tile instead — sharp corners, its declared art filling the
// piece edge to edge, sized to the space it sits in (a grid cell, a
// row's height). Pure presentation, like the orientation declarations
// above — the engine stores it verbatim and never acts on it — but an
// unknown shape is a setup bug worth refusing here rather than
// mis-rendering silently. Returns an error string or null.
function shapeError(proto) {
  if (!proto) return null;
  if (proto.shape != null && proto.shape !== 'square') {
    return 'a prototype\'s "shape" must be "square" when declared (the only shape a piece can declare)';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Scorecards — a component declaring an ordered list of ROWS (`rows:
// [{ id, label }, ..., { id, label, sum: true }]`). A row may also
// declare a `hint`: a short explanation of what the row scores, shown
// quietly beside the label so players know what the row is for while
// filling it in — display text only, never read by the engine. The
// columns are the
// table's seats (no declaration needed — a scorecard is a grid over the
// seats by construction). Cell state is free text per (row, seat),
// stored on the component; a SUM row's displayed value is computed at
// display time from the numeric fillable cells above it in the same
// column and is never stored. What a row MEANS (a Yahtzee category, a
// race split, a victory-point track) is, like everything else here,
// for the players and the GM — the engine only keeps the grid.
// ---------------------------------------------------------------------------

// A scorecard's declared rows, validated. Returns an error string or null.
function scorecardRowsError(id, rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `scorecard "${id}" needs a non-empty "rows" list of { id, label }`;
  }
  const seen = new Set();
  let fillableAbove = 0;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id) {
      return `scorecard "${id}": every row needs an "id"`;
    }
    if (typeof row.label !== 'string' || !row.label) {
      return `scorecard "${id}": row "${row.id}" needs a "label"`;
    }
    if (row.hint !== undefined && typeof row.hint !== 'string') {
      return `scorecard "${id}": row "${row.id}" has a "hint" that is not a string`;
    }
    if (seen.has(row.id)) {
      return `scorecard "${id}": duplicate row id "${row.id}"`;
    }
    seen.add(row.id);
    if (row.sum === true) {
      if (fillableAbove === 0) {
        return `scorecard "${id}": sum row "${row.id}" has no fillable rows above it to sum`;
      }
    } else {
      fillableAbove++;
    }
  }
  return null;
}

// The name a seat goes by in generated text: the claiming username once
// claimed, else the seat's configured label.
function seatDisplayName(state, seatId) {
  const seat = state && state.seats ? state.seats[seatId] : null;
  if (!seat) return seatId;
  return seat.username || seat.label || seatId;
}

function describeLocation(state, loc) {
  const comp = state.components[loc.component];
  const name = comp ? displayComponentLabel(state, comp) : loc.component;
  if (comp && comp.kind === 'grid' && Number.isInteger(loc.cell)) {
    return `${name} cell ${loc.cell + 1}`;
  }
  return name;
}

// Structural check only: the target exists and can physically hold a piece.
// Occupancy, ownership and "is this a legal move" are NOT checked — ever.
function checkLocation(state, loc) {
  if (!loc || typeof loc !== 'object' || !loc.component) {
    return 'location needs a "component"';
  }
  const comp = state.components[loc.component];
  if (!comp) return `unknown component "${loc.component}"`;
  if (comp.kind === 'supply' || comp.kind === 'counter' || comp.kind === 'board' || comp.kind === 'scorecard' || comp.kind === 'readout' || comp.kind === 'frame') {
    return `pieces cannot be placed in a ${comp.kind} ("${comp.id}")`;
  }
  if (comp.kind === 'grid') {
    if (!Number.isInteger(loc.cell) || loc.cell < 0 || loc.cell >= comp.rows * comp.cols) {
      return `cell ${loc.cell} is out of range for grid "${comp.id}"`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Supply membership — a supply holds ONLY its own declared piece kind
// ---------------------------------------------------------------------------
// Declared, never inferred, like every other capability in the engine:
// a plain supply declares ONE prototype (`piece`); a stack supply
// declares its whole stack (`pieces`). An item may enter a supply's
// stock only if it IS one of the supply's own:
//   - plain supply: the item's prototype is the declared one — same
//     fields, same values (an Emerald token is not an Onyx token even
//     though both are "gems": the supply declares the whole prototype,
//     not just the kind word);
//   - stack supply: the item is one of the stack's declared prototypes
//     (by value), or it was dealt from that very stack (its origin —
//     a dealt card coming back is the stack's own by birth).
// What an item is NOT judged by: the play state it picked up along the
// way. A piece's id, origin and location are bookkeeping, and its
// current die face / orientation are where it happens to sit — none of
// them are part of its identity, so the comparison strips them (a die
// showing 5 is still the D6 its supply declares, even though the
// prototype's declared `face` is only the face it STARTS on).
// The fold enforces this on every path that puts an item into a supply
// (a spawn whose destination is a supply; a removal carrying
// `toSupply`), and the client consults the same predicate to refuse
// the drop gesture itself — one rule, read from the same declarations,
// in both places. Returning a piece to the supply it was spawned from
// (a removal with no `toSupply`, or one naming its origin) is the
// plain return path and needs no judgement: it is going home.

const PROTO_PLAY_KEYS = new Set(['id', 'fromSupply', 'location', 'face', 'facing', 'flipped']);

function protoValueEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && protoValueEqual(a[k], b[k]));
}

// A prototype's (or a live piece's) identity: its declared fields with
// the play-state and bookkeeping keys stripped (see the note above).
export function prototypeIdentity(data) {
  if (!data || typeof data !== 'object') return data;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (!PROTO_PLAY_KEYS.has(k)) out[k] = v;
  }
  return out;
}

// Is `candidate` (a prototype, or a live piece carrying its
// prototype's fields) the same piece `declared` names?
export function prototypesMatch(declared, candidate) {
  if (!declared || !candidate) return false;
  return protoValueEqual(prototypeIdentity(declared), prototypeIdentity(candidate));
}

// May the item `proto` (a prototype, or a live piece) enter `supply`'s
// stock? `originId` is the supply the item was drawn/dealt from, when
// known — a stack's own dealt pieces may always come back to it.
export function supplyAccepts(supply, proto, originId = null) {
  if (!supply || supply.kind !== 'supply' || !proto || typeof proto !== 'object') return false;
  if (Array.isArray(supply.pieces)) {
    if (originId && originId === supply.id) return true;
    return supply.pieces.some((p) => prototypesMatch(p, proto));
  }
  if (!supply.piece) return false;
  return prototypesMatch(supply.piece, proto);
}

// Applies ONE generic movement to `state` (mutating it). Returns { ok, text? }
// or { ok: false, error }. May enrich `event.payload` (resolved pieceId,
// "from" locations) so the stored ledger action is self-contained for the
// GM's interpretation. This is the only function that changes state.
//
// `opts.replay` marks a fold of RECORDED history (stateAtEntry /
// rebuildFromCheckpoint / replayEntry / foldLog): an action already in a
// ledger landed under the rules of its time and every later recorded
// count assumes its recorded outcome, so replay must reproduce it
// exactly — never refuse it. The supply-membership refusal below is a
// LIVE-fold rule only: it governs movements being made now (appends,
// submissions, approvals, drafts), never the reconstruction of movements
// already made. (17 Dec 2026: the first supply-membership deploy refused
// on replay too, and every table whose history held a foreign-token
// absorption — legal when played — threw on ledger reads: HTTP 500,
// error 1101. See test/supplyreplay.test.js.)
export function applyEvent(state, event, opts = null) {
  const replay = !!(opts && opts.replay);
  const type = event.type;
  const payload = event.payload || (event.payload = {});
  const actor = event.actor || 'someone';

  // --- component_added ------------------------------------------------------
  if (type === 'component_added') {
    const c = payload.component;
    if (!c || !c.id) return fail('component_added needs a component with an "id"');
    if (!COMPONENT_KINDS.has(c.kind)) {
      return fail(`unknown component kind "${c.kind}" (board | grid | zone | supply | counter | scorecard | readout | frame)`);
    }
    if (c.kind === 'frame') {
      // A frame is a visual outline around a rectangular region of a
      // board: pure display furniture, declared with its `at` rect like
      // any placed component. It holds nothing, carries no text, and no
      // movement can target it — the renderer draws it behind the slots
      // it surrounds and lets every pointer event pass through, so play
      // across it is exactly as before. What a frame MEANS (this band is
      // one player's area) is read by the humans, never the engine.
      const at = c.at;
      if (!at || typeof at !== 'object' ||
        !Number.isFinite(at.x) || !Number.isFinite(at.y) ||
        !Number.isFinite(at.w) || !Number.isFinite(at.h) || !(at.w > 0) || !(at.h > 0)) {
        return fail(`frame "${c.id}" needs an "at" rect with finite numeric x/y and positive w/h (in board units)`);
      }
    }
    if (c.kind === 'board') {
      // A board is a display surface other components are placed on (each
      // placed component carries its own `at: { x, y, w, h }`, in board
      // units). The engine records the surface's size and nothing more:
      // placement is presentation data — no movement targets a board and
      // no rule ever reads the geometry back.
      if (
        typeof c.width !== 'number' || typeof c.height !== 'number' ||
        !(c.width > 0) || !(c.height > 0)
      ) {
        return fail(`board "${c.id}" needs positive numeric "width" and "height" (in board units)`);
      }
    }
    if (state.components[c.id]) return fail(`component "${c.id}" already exists`);
    const comp = { ...c, label: c.label || c.id };
    if (c.kind === 'grid') {
      if (!Number.isInteger(c.rows) || !Number.isInteger(c.cols) || c.rows < 1 || c.cols < 1) {
        return fail(`grid "${c.id}" needs positive integer "rows" and "cols"`);
      }
    }
    if (c.kind === 'supply') {
      if (c.pieces != null) {
        // A STACK supply: a pile of DISTINCT prototypes (a deck of cards is
        // the obvious shape). `piece` remains the display prototype — the
        // deck's back, shown in the supply row — while spawning draws the
        // top prototype off `pieces`. The engine never looks inside the
        // prototypes; it just deals them in order.
        if (!Array.isArray(c.pieces) || c.pieces.length === 0) {
          return fail(`supply "${c.id}" has a "pieces" stack that is not a non-empty array`);
        }
        for (const p of c.pieces) {
          if (!p || !p.label) {
            return fail(`supply "${c.id}": every prototype in the "pieces" stack needs a "label"`);
          }
          const ferr = facesError(p) || orientationError(p) || shapeError(p);
          if (ferr) return fail(`supply "${c.id}": ${ferr}`);
        }
        if (!c.piece || !c.piece.label) {
          return fail(`supply "${c.id}" needs a "piece" with a "label" (the stack's display/back prototype)`);
        }
        comp.remaining = c.pieces.length;
      } else {
        if (!c.piece || !c.piece.label) return fail(`supply "${c.id}" needs a "piece" with a "label"`);
        const ferr = facesError(c.piece) || orientationError(c.piece) || shapeError(c.piece);
        if (ferr) return fail(`supply "${c.id}": ${ferr}`);
        // Zero is a legal count: a pool a player fills by play (their
        // own gem pool, say) starts empty and gains stock as items are
        // spawned into it (see piece_spawned).
        if (!Number.isInteger(c.count) || c.count < 0) {
          return fail(`supply "${c.id}" needs a non-negative integer "count"`);
        }
        comp.remaining = c.count;
      }
    }
    if (c.kind === 'counter') {
      comp.value = typeof c.value === 'number' ? c.value : 0;
    }
    if (c.kind === 'readout') {
      // A readout is a display tile bound to a marker: it holds no
      // pieces and keeps no value of its own — the renderer draws its
      // label plus the CURRENT value of the marker it names (markers
      // are ordinary state, written by marker_set), so the tile can
      // never go stale by itself; keeping the marker current is the
      // mover's job (in practice the GM's, per the game's brief).
      if (typeof c.marker !== 'string' || !c.marker) {
        return fail(`readout "${c.id}" needs a "marker" naming the marker it displays`);
      }
    }
    if (c.kind === 'scorecard') {
      const rerr = scorecardRowsError(c.id, c.rows);
      if (rerr) return fail(rerr);
      // The cell state: rowId -> seatId -> text, filled by
      // scorecard_cell_set movements as the game goes. A fresh card is
      // blank — no totals are stored here (sum rows are display-time).
      comp.cells = {};
    }
    state.components[c.id] = comp;
    state.eventCount++;
    return { ok: true, text: `added ${c.kind} "${displayComponentLabel(state, comp)}"` };
  }

  // --- piece_spawned ----------------------------------------------------------
  if (type === 'piece_spawned') {
    let proto;
    let fromSupply = null;
    if (payload.fromSupply) {
      const sup = state.components[payload.fromSupply];
      if (!sup || sup.kind !== 'supply') {
        return fail(`unknown supply "${payload.fromSupply}"`);
      }
      if (sup.remaining <= 0) return fail(`supply "${sup.id}" is empty`);
      if (Array.isArray(sup.pieces)) {
        // Stack supply: deal the top prototype (the stack's last element).
        proto = sup.pieces[sup.pieces.length - 1];
      } else {
        proto = sup.piece;
      }
      fromSupply = sup.id;
    } else if (payload.piece && payload.piece.label) {
      proto = payload.piece;
      // A directly-declared prototype never passed component_added's
      // validation, so its dice faces and orientation capabilities are
      // judged here (supply prototypes were judged when their supply
      // was added, and are not re-judged — a recorded spawn must fold
      // exactly as it did when it landed).
      const perr = facesError(proto) || orientationError(proto) || shapeError(proto);
      if (perr) return fail(perr);
    } else {
      return fail('piece_spawned needs "fromSupply" or a "piece" with a "label"');
    }
    // A spawn whose destination is a SUPPLY creates no piece: the drawn
    // item is absorbed into that supply's stock (pool to pool — see the
    // vocabulary note on piece_spawned). The draw below still happens,
    // so the source counts down exactly as for an ordinary spawn. The
    // destination must be one of the item's own supplies (see Supply
    // membership above): an Emerald pool cannot accept an Onyx token,
    // however the movement was written.
    const destComp = payload.to && payload.to.component
      ? state.components[payload.to.component]
      : null;
    if (destComp && destComp.kind === 'supply') {
      if (!replay && !supplyAccepts(destComp, proto, fromSupply)) {
        return fail(`a ${proto.label} cannot go into supply "${destComp.id}" — it holds ${destComp.piece.label} pieces only`);
      }
      if (fromSupply) {
        const sup = state.components[fromSupply];
        if (Array.isArray(sup.pieces)) {
          sup.pieces.pop();
          sup.remaining = sup.pieces.length;
        } else {
          sup.remaining--;
        }
      }
      if (Array.isArray(destComp.pieces)) {
        destComp.pieces.push(structuredClone(proto));
        destComp.remaining = destComp.pieces.length;
      } else {
        destComp.remaining++;
      }
      state.eventCount++;
      return {
        ok: true,
        text: `${actor} spawned ${proto.label} → ${displayComponentLabel(state, destComp)}`,
      };
    }
    const locErr = checkLocation(state, payload.to);
    if (locErr) return fail(locErr);
    const pieceId = payload.pieceId || `p${state.pieceSeq + 1}`;
    if (state.pieces[pieceId]) return fail(`piece "${pieceId}" already exists`);
    // Keep generated-id numbering monotonic even when ids arrive explicitly
    // (e.g. folding a recorded action), so state folds deterministically.
    const m = /^p(\d+)$/.exec(pieceId);
    if (m) state.pieceSeq = Math.max(state.pieceSeq, Number(m[1]));
    if (fromSupply) {
      const sup = state.components[fromSupply];
      if (Array.isArray(sup.pieces)) {
        sup.pieces.pop();
        sup.remaining = sup.pieces.length;
      } else {
        sup.remaining--;
      }
    }
    // The spawned piece carries the prototype's fields as its own: the
    // prototype is data (label, kind, plus any asset spec — image, colour —
    // and any other fields a setup declared, e.g. a card's bonus/points/
    // cost). The engine copies them opaquely and never interprets them;
    // they exist so the renderer (and the GM) can see what the piece is.
    const piece = {
      ...structuredClone(proto),
      id: pieceId,
      label: proto.label,
      kind: proto.kind || null,
      fromSupply,
      location: payload.to,
    };
    // A die starts on the face its prototype declares (`face`, an
    // index into `faces`), or on the first face when it declares none
    // — the field is normalised here so every die in state always has
    // a valid current face for the renderer to show.
    if (isDiePiece(piece)) {
      piece.face =
        Number.isInteger(proto.face) && proto.face >= 0 && proto.face < piece.faces.length
          ? proto.face
          : 0;
    }
    // Orientation normalisation: a piece whose prototype declares an
    // orientation capability (`rotate` / `flip` — see piece_oriented)
    // always carries its orientation in state, seeded from the
    // prototype's declared start (or upright and unflipped), so the
    // renderer and the GM read it without guessing. A piece declaring
    // neither capability carries no orientation fields at all — its
    // state is exactly what it was before orientation existed.
    if (proto.rotate === true || proto.flip === true) {
      piece.facing =
        Number.isInteger(proto.facing) && proto.facing >= 0 && proto.facing <= 3
          ? proto.facing
          : 0;
      piece.flipped = proto.flipped === true;
    }
    state.pieces[pieceId] = piece;
    payload.pieceId = pieceId; // enrich: the ledger names the piece it created
    state.eventCount++;
    return {
      ok: true,
      text: `${actor} spawned ${proto.label} → ${describeLocation(state, payload.to)}`,
    };
  }

  // --- piece_moved --------------------------------------------------------------
  if (type === 'piece_moved') {
    const piece = state.pieces[payload.pieceId];
    if (!piece) return fail(`unknown piece "${payload.pieceId}"`);
    const locErr = checkLocation(state, payload.to);
    if (locErr) return fail(locErr);
    const from = piece.location;
    payload.from = from; // enrich: the ledger records where it came from
    piece.location = payload.to;
    state.eventCount++;
    return {
      ok: true,
      text: `${actor} moved ${piece.label} from ${describeLocation(state, from)} to ${describeLocation(state, payload.to)}`,
    };
  }

  // --- piece_removed ------------------------------------------------------------
  if (type === 'piece_removed') {
    const piece = state.pieces[payload.pieceId];
    if (!piece) return fail(`unknown piece "${payload.pieceId}"`);
    // `toSupply`: the piece is absorbed into that supply's stock instead
    // of returning to its origin (see the vocabulary note). Naming the
    // piece's own origin is exactly the plain return, so it takes the
    // ordinary path below.
    let dest = null;
    if (typeof payload.toSupply === 'string' && payload.toSupply &&
      payload.toSupply !== piece.fromSupply) {
      dest = state.components[payload.toSupply];
      if (!dest) return fail(`unknown component "${payload.toSupply}"`);
      if (dest.kind !== 'supply') {
        return fail(`a removed piece can only be absorbed into a supply ("${payload.toSupply}" is a ${dest.kind})`);
      }
      // The destination must be one of the piece's own supplies (see
      // Supply membership above): a foreign pool cannot absorb it.
      if (!replay && !supplyAccepts(dest, piece, piece.fromSupply)) {
        return fail(`a ${piece.label} cannot go into supply "${dest.id}" — it holds ${dest.piece.label} pieces only`);
      }
    }
    payload.from = piece.location; // enrich
    if (dest) {
      if (Array.isArray(dest.pieces)) {
        // Stack supply: the piece joins the stack on top. Its own
        // fields (minus the runtime bookkeeping) ARE its prototype.
        const { id, fromSupply, location, ...proto } = piece;
        dest.pieces.push(proto);
        dest.remaining = dest.pieces.length;
      } else {
        dest.remaining++;
      }
    } else if (piece.fromSupply && state.components[piece.fromSupply]) {
      const sup = state.components[piece.fromSupply];
      if (Array.isArray(sup.pieces)) {
        // Stack supply: the piece goes back on top of the stack. Its own
        // fields (minus the runtime bookkeeping) ARE its prototype.
        const { id, fromSupply, location, ...proto } = piece;
        sup.pieces.push(proto);
        sup.remaining = sup.pieces.length;
      } else {
        sup.remaining++;
      }
    }
    delete state.pieces[piece.id];
    state.eventCount++;
    return {
      ok: true,
      text: dest
        ? `${actor} removed ${piece.label} from ${describeLocation(state, payload.from)} into ${displayComponentLabel(state, dest)}`
        : `${actor} removed ${piece.label} from ${describeLocation(state, payload.from)}`,
    };
  }

  // --- piece_oriented ---------------------------------------------------------
  // A piece's orientation changed: the payload names the piece and its
  // NEW orientation in full (`facing` a quarter-turn count 0–3,
  // `flipped` a boolean), so the fold is a plain assignment — drafts,
  // undo and replay need no delta arithmetic. What may change is gated
  // by the piece's declared capabilities (normalised onto the piece at
  // spawn): turning requires `rotate: true`, flipping requires
  // `flip: true`, and a piece declaring neither refuses the movement
  // outright — the same declaration-enforced pattern as a zone's
  // `roll: false`. The generated text derives the gesture from the
  // change itself (a flip, a quarter turn left/right, a half turn), so
  // the ledger reads as the physical act.
  if (type === 'piece_oriented') {
    const piece = state.pieces[payload.pieceId];
    if (!piece) return fail(`unknown piece "${payload.pieceId}"`);
    if (!Number.isInteger(payload.facing) || payload.facing < 0 || payload.facing > 3) {
      return fail('piece_oriented needs a "facing" quarter-turn count (0–3)');
    }
    if (typeof payload.flipped !== 'boolean') {
      return fail('piece_oriented needs a "flipped" boolean');
    }
    const canRotate = piece.rotate === true;
    const canFlip = piece.flip === true;
    if (!canRotate && !canFlip) {
      return fail(
        `${piece.label} declares no orientation actions — its prototype declares neither "rotate" nor "flip", so it cannot be reoriented`
      );
    }
    const oldFacing = Number.isInteger(piece.facing) ? piece.facing : 0;
    const oldFlipped = piece.flipped === true;
    if (payload.facing !== oldFacing && !canRotate) {
      return fail(`${piece.label} cannot be rotated — its prototype does not declare "rotate"`);
    }
    if (payload.flipped !== oldFlipped && !canFlip) {
      return fail(`${piece.label} cannot be flipped — its prototype does not declare "flip"`);
    }
    if (payload.facing === oldFacing && payload.flipped === oldFlipped) {
      return fail(`${piece.label} is already in that orientation — nothing to change`);
    }
    piece.facing = payload.facing;
    piece.flipped = payload.flipped;
    state.eventCount++;
    const where = describeLocation(state, piece.location);
    let verb;
    if (payload.flipped !== oldFlipped && payload.facing !== oldFacing) {
      verb = 'flipped and rotated';
    } else if (payload.flipped !== oldFlipped) {
      verb = 'flipped';
    } else {
      const delta = (payload.facing - oldFacing + 4) % 4;
      verb = delta === 1 ? 'rotated right' : delta === 3 ? 'rotated left' : 'rotated around';
    }
    return {
      ok: true,
      text: `${actor} ${verb} ${piece.label} in ${where}`,
    };
  }

  // --- dice_rolled -----------------------------------------------------------
  // Records the outcome of a roll: each named die (which must be a die
  // sitting in the named zone) is set to the face index the action
  // carries. The action only ever enters a ledger through the server's
  // roll operation (rollDiceInZone), which generated the results with
  // server-side randomness — folding it here is deterministic, like
  // every other movement, so replay, playback and the optimistic fold
  // all land on exactly the recorded faces.
  //
  // The dump: when the action carries rollsInto (stamped by the roll
  // operation from the zone's own config), every rolled die ALSO moves
  // into that zone in the same fold — re-facing and travelling are one
  // atomic step, so the entry's prevState restores both the cup and
  // the old faces when the roll is undone, and playback's fold shows
  // the dice landing in the tray with their new faces showing.
  if (type === 'dice_rolled') {
    const zoneId = payload.zone;
    const comp = state.components[zoneId];
    if (!comp) return fail(`unknown component "${zoneId}"`);
    if (comp.kind !== 'zone') {
      return fail(`dice can only be rolled in a zone — "${zoneId}" is a ${comp.kind}`);
    }
    if (!Array.isArray(payload.rolls) || payload.rolls.length === 0) {
      return fail('dice_rolled needs a non-empty "rolls" list of { pieceId, face }');
    }
    let dumpInto = null;
    if (payload.rollsInto != null) {
      dumpInto = state.components[payload.rollsInto];
      if (!dumpInto) {
        return fail(`the roll dumps into "${payload.rollsInto}", which does not exist`);
      }
      if (dumpInto.kind !== 'zone') {
        return fail(`the roll dumps into "${payload.rollsInto}", which is a ${dumpInto.kind}, not a zone`);
      }
    }
    const seen = new Set();
    const labels = [];
    for (const r of payload.rolls) {
      if (!r || typeof r.pieceId !== 'string') return fail('each roll needs a "pieceId"');
      if (seen.has(r.pieceId)) return fail(`die "${r.pieceId}" is rolled twice in one roll`);
      seen.add(r.pieceId);
      const piece = state.pieces[r.pieceId];
      if (!piece) return fail(`unknown piece "${r.pieceId}"`);
      if (!isDiePiece(piece)) {
        return fail(`piece "${r.pieceId}" is not a die — it declares no faces`);
      }
      if (!piece.location || piece.location.component !== zoneId) {
        return fail(`die "${r.pieceId}" is not in ${displayComponentLabel(state, comp)}`);
      }
      if (!Number.isInteger(r.face) || r.face < 0 || r.face >= piece.faces.length) {
        return fail(`face ${r.face} is out of range for die "${r.pieceId}"`);
      }
      piece.face = r.face;
      if (dumpInto) piece.location = { component: dumpInto.id };
      labels.push(dieFaceLabel(piece.faces[r.face]));
    }
    state.eventCount++;
    const noun = labels.length === 1 ? 'die' : 'dice';
    return {
      ok: true,
      text: dumpInto
        ? `${actor} rolled ${labels.length} ${noun} in ${displayComponentLabel(state, comp)} ` +
          `and dumped ${labels.length === 1 ? 'it' : 'them'} into ${displayComponentLabel(state, dumpInto)}: ${labels.join(', ')}`
        : `${actor} rolled ${labels.length} ${noun} in ${displayComponentLabel(state, comp)}: ${labels.join(', ')}`,
    };
  }

  // --- counter_changed ------------------------------------------------------------
  if (type === 'counter_changed') {
    const comp = state.components[payload.counterId];
    if (!comp || comp.kind !== 'counter') {
      return fail(`unknown counter "${payload.counterId}"`);
    }
    let next;
    if (typeof payload.value === 'number') next = payload.value;
    else if (typeof payload.delta === 'number') next = comp.value + payload.delta;
    else return fail('counter_changed needs a numeric "delta" or "value"');
    // A counter's declared min/max are physical properties of the component
    // (like a score track ending), so the value is clamped into them.
    if (typeof comp.min === 'number') next = Math.max(comp.min, next);
    if (typeof comp.max === 'number') next = Math.min(comp.max, next);
    const was = comp.value;
    comp.value = next;
    state.eventCount++;
    return {
      ok: true,
      text:
        typeof payload.value === 'number'
          ? `${actor} set counter "${displayComponentLabel(state, comp)}" to ${next} (was ${was})`
          : `${actor} changed counter "${displayComponentLabel(state, comp)}" by ${payload.delta > 0 ? '+' : ''}${payload.delta} → ${next}`,
    };
  }

  // --- scorecard_cell_set ---------------------------------------------------------
  // One cell of a scorecard now holds this text for this seat's column.
  // The text is FREE text (a score, a dash, a note) — the engine stores
  // it verbatim and never validates it as a number; sum rows are a
  // display-time computation over these cells and are not editable.
  // Clearing a cell is setting it to the empty string.
  if (type === 'scorecard_cell_set') {
    const comp = state.components[payload.scorecardId];
    if (!comp || comp.kind !== 'scorecard') {
      return fail(`unknown scorecard "${payload.scorecardId}"`);
    }
    const row = (comp.rows || []).find((r) => r.id === payload.row);
    if (!row) {
      return fail(`scorecard "${comp.id}" has no row "${payload.row}"`);
    }
    if (row.sum === true) {
      return fail(`row "${row.label}" of scorecard "${comp.id}" is a sum row — it is computed from the cells above it, not filled in`);
    }
    if (!state.seats[payload.seat]) {
      return fail(`unknown seat "${payload.seat}"`);
    }
    if (typeof payload.text !== 'string') {
      return fail('scorecard_cell_set needs a string "text" (use "" to clear the cell)');
    }
    const cells = comp.cells || (comp.cells = {});
    const was =
      cells[payload.row] && typeof cells[payload.row][payload.seat] === 'string'
        ? cells[payload.row][payload.seat]
        : null;
    payload.was = was; // enrich: the ledger records what the cell held before
    if (payload.text === '') {
      if (cells[payload.row]) {
        delete cells[payload.row][payload.seat];
        if (Object.keys(cells[payload.row]).length === 0) delete cells[payload.row];
      }
    } else {
      (cells[payload.row] = cells[payload.row] || {})[payload.seat] = payload.text;
    }
    state.eventCount++;
    const who = seatDisplayName(state, payload.seat);
    return {
      ok: true,
      text:
        payload.text === ''
          ? `${actor} cleared "${row.label}" for ${who} on ${displayComponentLabel(state, comp)}`
          : `${actor} set "${row.label}" for ${who} on ${displayComponentLabel(state, comp)} to "${payload.text}"` +
            (was ? ` (was "${was}")` : ''),
    };
  }

  // --- marker_set -------------------------------------------------------------------
  if (type === 'marker_set') {
    if (typeof payload.key !== 'string' || !payload.key) {
      return fail('marker_set needs a string "key"');
    }
    if (!('value' in payload)) return fail('marker_set needs a "value"');
    if (payload.key === 'awaiting' && payload.value !== null && payload.value !== undefined) {
      // The awaiting marker declares a simultaneous phase (see
      // awaitingStatus): its value is the set of usernames still to
      // act, so it must be a clean list — a bare string, a duplicated
      // name or an empty list would declare a phase nobody can read.
      // Clearing the phase is value: null.
      if (!Array.isArray(payload.value)) {
        return fail('the "awaiting" marker must be a list of usernames (or null to clear the phase)');
      }
      if (payload.value.length === 0) {
        return fail('the "awaiting" marker cannot be an empty list — set it to null to clear the phase');
      }
      const seenNames = new Set();
      for (const name of payload.value) {
        if (typeof name !== 'string' || !name) {
          return fail('every name in the "awaiting" list must be a non-empty username');
        }
        if (seenNames.has(name)) {
          return fail(`the "awaiting" list names "${name}" twice — each player is awaited once`);
        }
        seenNames.add(name);
      }
    }
    state.markers[payload.key] = payload.value;
    state.eventCount++;
    return {
      ok: true,
      text: `${actor} set marker ${payload.key} = ${JSON.stringify(payload.value)}`,
    };
  }

  // --- zone_privacy_set -----------------------------------------------------------
  // A zone's privacy designation, changed at runtime (see the movement
  // vocabulary note above). Only zones carry a designation — privacy is
  // a property of an area, not of a supply, counter or board. The new
  // holder is validated as a non-empty string or null; whether the
  // holder names a real seat is NOT judged (a holder like 'dummy' names
  // no seat by design — only the GM sees past it, via canSeeIn).
  if (type === 'zone_privacy_set') {
    const comp = state.components[payload.zone];
    if (!comp) return fail(`unknown component "${payload.zone}"`);
    if (comp.kind !== 'zone') {
      return fail(`"${payload.zone}" is a ${comp.kind} — only a zone can be made private or public`);
    }
    const holder = payload.private == null ? null : payload.private;
    if (holder !== null && (typeof holder !== 'string' || !holder)) {
      return fail('zone_privacy_set needs "private" to be a holder string (a seat id, or a name like "dummy"), or null to make the zone public');
    }
    const was = typeof comp.private === 'string' && comp.private ? comp.private : null;
    payload.was = was; // enrich: the ledger records what the designation was
    const label = displayComponentLabel(state, comp);
    if (holder === null) delete comp.private;
    else comp.private = holder;
    state.eventCount++;
    return {
      ok: true,
      text:
        holder === null
          ? `${actor} made "${label}" public${was ? ` (was private to ${seatDisplayName(state, was)})` : ''}`
          : `${actor} made "${label}" private to ${seatDisplayName(state, holder)}${was ? ` (was private to ${seatDisplayName(state, was)})` : ' (was public)'}`,
    };
  }

  // --- annotation ---------------------------------------------------------------------
  if (type === 'annotation') {
    if (typeof payload.text !== 'string' || !payload.text.trim()) {
      return fail('annotation needs a non-empty "text"');
    }
    state.eventCount++;
    // The annotation text IS the log text — a ruling/note in the author's words.
    return { ok: true, text: payload.text };
  }

  // --- chat_posted ---------------------------------------------------------------------
  // A chat message: conversation at the table, recorded in the ledger
  // like everything else but changing NO game state — no pieces,
  // counters, markers or seats move; the fold is the universal
  // eventCount bump alone, which is exactly what makes a message wake
  // the long poll (and the directory's activity clock) while leaving
  // the pending version untouched. The text is the message, capped at
  // CHAT_TEXT_MAX (postChat trims and enforces the same cap before
  // appending, so a recorded message always re-folds cleanly).
  if (type === 'chat_posted') {
    if (typeof payload.text !== 'string' || !payload.text.trim()) {
      return fail('chat_posted needs a non-empty "text"');
    }
    if (payload.text.length > CHAT_TEXT_MAX) {
      return fail(`a chat message is at most ${CHAT_TEXT_MAX} characters`);
    }
    state.eventCount++;
    return { ok: true, text: payload.text };
  }

  // --- seat_claimed ---------------------------------------------------------------------
  if (type === 'seat_claimed') {
    const { seat, username } = payload;
    if (!username) return fail('seat_claimed needs a username');
    if (!state.seats[seat]) return fail(`unknown seat "${seat}"`);
    if (state.seats[seat].username) {
      return fail(`seat ${seat} is already claimed by ${state.seats[seat].username}`);
    }
    const holder = Object.values(state.seats).find((s) => s.username === username);
    if (holder) {
      return fail(`username "${username}" already holds seat ${holder.id} at this table`);
    }
    state.seats[seat].username = username;
    state.eventCount++;
    return { ok: true, text: `${username} claimed seat ${seat} (${state.seats[seat].label})` };
  }

  return fail(`unknown event type "${type}"`);
}

// ---------------------------------------------------------------------------
// Runtime: stored current state + per-turn ledger + idempotency keys
// ---------------------------------------------------------------------------

// Ledger checkpointing (Tyler's decision, 15 Dec 2026): a full prevState
// snapshot is ~45 KB on Splendor, so storing one on EVERY entry made a
// 205-entry game ~9 MB of snapshots preserving ~0.4 MB of moves — and it
// was a stored snapshot's size that burst the single-value storage limit
// behind the SQLITE_TOOBIG incident. Now an entry stores its snapshot
// ONLY at a checkpoint: every LEDGER_CHECKPOINT_EVERY entries, counting
// from entry 0 (the setup entry, always a checkpoint). Every other
// entry's before-state is reconstructed by stateAtEntry (below) from
// the nearest checkpoint plus the recorded actions — server-side only;
// clients keep receiving a snapshot on every served entry, attached at
// read time by redactEntry.
export const LEDGER_CHECKPOINT_EVERY = 20;

function isCheckpointIndex(index) {
  return index % LEDGER_CHECKPOINT_EVERY === 0;
}

// The prevState field for an entry opening at `seq`: the snapshot itself
// at a checkpoint, nothing at all (not even an undefined field) elsewhere.
function openSnapshot(runtime, seq) {
  return isCheckpointIndex(seq)
    ? { prevState: structuredClone(runtime.state) }
    : {};
}

function newEntry(runtime, actor, at) {
  const seq = runtime.entries.length;
  return {
    seq,
    actor,
    ...openSnapshot(runtime, seq), // snapshot at the moment the turn opens (checkpoints only)
    actions: [],
    openedAt: at,
    closedAt: null,
    closedBy: null,
    open: true,
  };
}

function closeEntry(runtime, entry, actor, at) {
  entry.closedAt = at;
  entry.closedBy = actor;
  entry.open = false;
  if (runtime.openEntry === entry) runtime.openEntry = null;
}

// Fisher–Yates shuffle of a copy (the input array is never mutated).
function shuffledCopy(items) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// The setup script as it applies to a NEW table: identical to the file,
// except that a stack supply declaring `shuffle: true` gets its contents
// randomised (on a cloned event — the shared setup object is never
// mutated). Because the deal is the script's own spawns from the stack,
// shuffling the stack before the script runs deals random cards into
// the slots and leaves the rest of the deck in random order, with the
// full set preserved exactly. No declaration → the events pass through
// untouched and creation stays deterministic.
export function shuffledSetupEvents(events) {
  let any = false;
  const out = (events || []).map((ev) => {
    const c = ev && ev.payload && ev.payload.component;
    if (ev.type === 'component_added' && c && c.shuffle === true && Array.isArray(c.pieces)) {
      any = true;
      return {
        ...ev,
        payload: {
          ...ev.payload,
          component: { ...c, pieces: shuffledCopy(c.pieces) },
        },
      };
    }
    return ev;
  });
  return any ? out : events || [];
}

// Creates a runtime for a new table: an empty current state with the setup
// script applied. The setup movements form the ledger's first entry (actor
// "setup"), closed immediately — the script is a completed turn of setup.
export function createRuntime(setup, tableId, config) {
  const runtime = {
    setup,
    // The setup's views/split declarations snapshot into the config
    // here (an explicit config value, which no caller passes today,
    // would win) — later edits to the setup reach new tables only.
    config: normaliseConfig({
      ...(config || {}),
      views: config && config.views !== undefined ? config.views : setup.views,
      split: config && config.split !== undefined ? config.split : setup.split,
      canvasColor: config && config.canvasColor !== undefined ? config.canvasColor : setup.canvasColor,
      canvasImage: config && config.canvasImage !== undefined ? config.canvasImage : setup.canvasImage,
    }),
    state: createEmptyState(setup, tableId),
    entries: [],
    openEntry: null,
    pending: [], // GM tables: pending/rejected turn entries (not public)
    nextPendingSeq: 1,
    pendingVersion: 0, // bumped on any pending mutation (poll change signal)
    sealedRolls: [], // GM tables: server-generated rolls awaiting (or spent
    //                  by) a submitted turn — see sealRoll. NOT ledger
    //                  entries: invisible to everyone but the roller and
    //                  the GM until the turn containing them is approved.
    nextSealedRollSeq: 1,
    idem: {},
    nextActionSeq: 0,
  };
  for (const ev of shuffledSetupEvents(setup.events)) {
    const r = appendAction(runtime, { type: ev.type, actor: 'setup', payload: ev.payload || {} });
    if (!r.ok) throw new Error(`setup "${setup.id}" failed at "${ev.type}": ${r.error}`);
  }
  if (runtime.openEntry) closeEntry(runtime, runtime.openEntry, 'setup', Date.now());
  return runtime;
}

// Restores a runtime from persisted parts. The stored CURRENT STATE is used
// as-is — restoring never replays the ledger.
export function restoreRuntime(setup, saved) {
  const entries = saved.entries || [];
  const runtime = {
    setup,
    // Tables persisted before GM tables existed have no config/pending —
    // they restore as open tables with nothing pending.
    config: normaliseConfig(saved.config),
    state: saved.state,
    entries,
    openEntry: entries.find((e) => e.open) || null,
    pending: saved.pending || [],
    nextPendingSeq: saved.nextPendingSeq || 1,
    pendingVersion: saved.pendingVersion || 0,
    // Tables persisted before sealed rolls existed restore with none.
    sealedRolls: saved.sealedRolls || [],
    nextSealedRollSeq: saved.nextSealedRollSeq || 1,
    idem: saved.idem || {},
    nextActionSeq: saved.nextActionSeq || 0,
  };
  migrateLedgerCheckpoints(runtime);
  return runtime;
}

// Derive-then-drop migration for tables saved before checkpointing, when
// every entry carried a full prevState: rebuild each non-checkpoint
// entry's snapshot from its checkpoint chain and compare it against the
// stored one; only when EVERY comparison holds are the redundant
// snapshots dropped. Any mismatch keeps the stored data untouched (the
// snapshots remain the source of truth — stateAtEntry's fallback scan
// reads them) and the table simply stays in the old shape; nothing is
// ever discarded on a table whose chain does not verify. Gameplay state
// is not touched either way: this is storage shape only, and the caller
// persists the slimmed shape on its next save.
function migrateLedgerCheckpoints(runtime) {
  const entries = runtime.entries;
  let candidates = 0;
  for (let i = 0; i < entries.length; i++) {
    if (!isCheckpointIndex(i) && entries[i].prevState) candidates++;
  }
  if (candidates === 0) return; // already checkpoint-shaped (or nothing stored)
  for (let i = 0; i < entries.length; i++) {
    if (isCheckpointIndex(i) || !entries[i].prevState) continue;
    // Rebuild from the checkpoint at the head of this entry's interval
    // DIRECTLY (not via stateAtEntry, whose fallback would find the very
    // snapshot under test and make the comparison vacuous).
    const rebuilt = rebuildFromCheckpoint(entries, i);
    if (!rebuilt || canonicalJson(rebuilt) !== canonicalJson(entries[i].prevState)) {
      console.warn(
        `bgs: ledger checkpoint migration skipped for table ${runtime.state && runtime.state.tableId}: ` +
        `entry ${i} does not reconstruct from its checkpoint; stored snapshots kept`
      );
      return;
    }
  }
  for (let i = 0; i < entries.length; i++) {
    if (!isCheckpointIndex(i)) delete entries[i].prevState;
  }
}

// Appends a seat claim as a standalone ADMIN entry: a single-action ledger
// entry, opened and closed in the same instant, which never opens or closes
// a turn entry and never disturbs the currently open one. Seating is table
// admin on every table (open or GM-run) — it is how a username becomes a
// player, not a move in a game.
function appendAdminAction(runtime, input, key, at) {
  const actor = input.actor;
  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: runtime.entries.length,
    id: key || `evt-${runtime.nextActionSeq}`,
    key,
    type: input.type,
    actor,
    payload: structuredClone(input.payload || {}),
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  const entry = {
    seq: runtime.entries.length,
    actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions: [action],
    openedAt: at,
    closedAt: at,
    closedBy: actor,
    open: false,
    admin: true,
  };
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq++;
  if (key) runtime.idem[key] = { actionSeq: action.seq, entrySeq: entry.seq };
  return { ok: true, seq: action.seq, entrySeq: entry.seq, admin: true };
}

// Appends a standalone ledger entry holding a single annotation — the
// same entry mechanics as an admin action (opened and closed in the
// same instant; the currently open entry is never opened, closed or
// merged into), but authored as a plain public note rather than table
// bookkeeping. Used for server-generated beats that must be visible to
// the whole table the moment they happen: a player's turn submission
// on a GM table ("<actor> submitted a move", signal 'turn_submitted').
// The annotation's only state effect is the universal eventCount bump
// and it carries no piece data, so the note can never disturb the
// pending turn it announces: approval folds that turn in after it,
// rejection leaves the note standing, and undoing the note (the GM's
// alone on a GM table, like every undo there) restores exactly the
// pre-note state and never touches the pending entry.
export function appendLedgerNote(runtime, { actor, text, signal, at }) {
  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: runtime.entries.length,
    id: `evt-${runtime.nextActionSeq}`,
    key: null,
    type: 'annotation',
    actor,
    payload: signal ? { text, signal } : { text },
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  const entry = {
    seq: runtime.entries.length,
    actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions: [action],
    openedAt: at,
    closedAt: at,
    closedBy: actor,
    open: false,
  };
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq++;
  return { ok: true, entrySeq: entry.seq };
}

// A chat entry: a standalone entry whose actions are all chat_posted.
// postChat only ever creates entries of exactly this shape; undo and
// the client's ledger filter both recognise chat by it.
export function entryIsChat(entry) {
  return (
    !!entry &&
    Array.isArray(entry.actions) &&
    entry.actions.length > 0 &&
    entry.actions.every((a) => a.type === 'chat_posted')
  );
}

// postChat — a player (or the GM) posts a chat message at the table
// (API operation, POST /api/tables/:id/chat). Input:
// { actor, text, idempotencyKey, at? }.
//
// The message lands as a STANDALONE closed ledger entry of one
// chat_posted action — the entry mechanics of a ledger note (the
// currently open entry is never opened, closed or merged into) — so
// it sits inline in the history in the order it was said, wakes the
// long poll through the eventCount bump, and touches nothing else:
// no game state, no pending entry, no pendingVersion change.
//
// Who may post: any named user on an open table (open tables are
// free-play — anyone may move anything, and talking is lighter than
// moving); on a GM-run table the poster must hold a seat or be the
// GM, mirroring who may participate there at all. The text is
// trimmed, must be non-empty, and is capped at CHAT_TEXT_MAX.
// Idempotent per idempotencyKey, like every other append: a retried
// post returns the original entry and never double-posts.
export function postChat(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].chatEntrySeq != null) {
    const entry = runtime.entries[runtime.idem[key].chatEntrySeq];
    if (entry && entry.actions.length) {
      return { ok: true, duplicate: true, seq: entry.actions[0].seq, entrySeq: entry.seq };
    }
    // The record names an entry that is no longer there (it cannot be
    // undone, so this is defensive only): fall through and post fresh.
  }
  if (!input.actor) return fail('a chat message needs an "actor" (a username)');
  const actor = input.actor;
  const cfg = runtime.config || {};
  if (cfg.gm && actor !== cfg.gmUsername && !holdsSeat(runtime.state, actor)) {
    return fail(
      `"${actor}" holds no seat at this table — claim a seat before chatting (the GM may always post)`
    );
  }
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) return fail('a chat message needs a non-empty "text"');
  if (text.length > CHAT_TEXT_MAX) {
    return fail(`a chat message is at most ${CHAT_TEXT_MAX} characters`);
  }
  const at = input.at || Date.now();
  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: runtime.entries.length,
    id: key || `evt-${runtime.nextActionSeq}`,
    key,
    type: 'chat_posted',
    actor,
    payload: { text },
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  const entry = {
    seq: runtime.entries.length,
    actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions: [action],
    openedAt: at,
    closedAt: at,
    closedBy: actor,
    open: false,
  };
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq++;
  if (key) runtime.idem[key] = { chatEntrySeq: entry.seq };
  return { ok: true, seq: action.seq, entrySeq: entry.seq };
}

// ---------------------------------------------------------------------------
// The Start press — an API operation (POST /api/tables/:id/start), the
// front door of the table's declared lifecycle (Tyler, 18 Dec 2026):
// not started → ready-to-start → in play → finished. Readiness used to
// be INFERRED (a GM table "started" when its seats filled), which a
// variable-count game cannot express — a 1–4 player game never knows
// whether more players are coming. Now a seated player DECLARES it:
// one press of the Start button writes the `ready_to_start` marker,
// and the game starts with whoever is seated at that moment — no
// waiting for seats to fill, no agreement from the other seats. The
// press is the GM manager's startable signal (shared/gm-manager.js):
// it replaces the seat-count guess entirely.
//
// The press lands as a STANDALONE closed ledger entry holding one
// marker_set action — the entry mechanics of a ledger note (the open
// entry is never opened, closed or merged into), so the declaration
// sits in the history in the order it happened, wakes the long poll
// through the eventCount bump, and folds/replays like any marker.
// One press is enough, forever: a second press (any seated player)
// is a no-op success reporting alreadyReady, and a press after the
// game has started or finished is refused — the lifecycle only moves
// forward. Idempotent per idempotencyKey, like every other append.
export function pressStart(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].startEntrySeq != null) {
    const entry = runtime.entries[runtime.idem[key].startEntrySeq];
    if (entry && entry.actions.length) {
      return { ok: true, duplicate: true, seq: entry.actions[0].seq, entrySeq: entry.seq };
    }
    // The record names an entry that is no longer there (defensive
    // only — a press entry is ordinary history): fall through fresh.
  }
  if (!input.actor) return fail('pressing Start needs an "actor" (a username)');
  const actor = input.actor;
  if (!holdsSeat(runtime.state, actor)) {
    return fail(`"${actor}" holds no seat at this table — claim a seat before pressing Start`);
  }
  const markers = runtime.state.markers || {};
  if (markers.winner != null) return fail('the game has finished — there is nothing to start');
  if (gameEverStarted(runtime.entries)) return fail('the game has already started');
  if (markers.ready_to_start != null) {
    // Already declared: find the press in the ledger and report it —
    // a second press changes nothing and appends nothing.
    for (const e of runtime.entries) {
      for (const a of e.actions || []) {
        if (a.type === 'marker_set' && a.payload && a.payload.key === 'ready_to_start' && a.payload.value != null) {
          return { ok: true, alreadyReady: true, seq: a.seq, entrySeq: e.seq };
        }
      }
    }
    return { ok: true, alreadyReady: true, seq: null, entrySeq: null };
  }
  const at = input.at || Date.now();
  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: runtime.entries.length,
    id: key || `evt-${runtime.nextActionSeq}`,
    key,
    type: 'marker_set',
    actor,
    payload: { key: 'ready_to_start', value: true },
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = `${actor} pressed Start — the game is ready to begin`;
  const entry = {
    seq: runtime.entries.length,
    actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions: [action],
    openedAt: at,
    closedAt: at,
    closedBy: actor,
    open: false,
  };
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq++;
  if (key) runtime.idem[key] = { startEntrySeq: entry.seq };
  return { ok: true, seq: action.seq, entrySeq: entry.seq };
}

// Whether a game start has EVER been recorded in a ledger: a
// marker_set of current_turn or awaiting to a non-null value. This is
// the "in play" half of the declared lifecycle — once true it stays
// true, even when the game-ending ruling clears current_turn again
// (the exact regression the stamp backfill once caused by reading
// "started" as "a turn marker is set right now"). The GM manager
// holds the same derivation for its own inputs
// (gameStartedFromEntries in shared/gm-manager.js); the engine keeps
// its own copy because this module is served to browsers verbatim and
// imports nothing.
export function gameEverStarted(entries) {
  for (const e of entries || []) {
    for (const a of (e && e.actions) || []) {
      if (a.type !== 'marker_set' || !a.payload) continue;
      if ((a.payload.key === 'current_turn' || a.payload.key === 'awaiting') && a.payload.value != null) {
        return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Rolling the dice — an API operation (like endTurn), not a movement a
// client appends. There are two roll operations, and which one a
// request gets depends on the table (rollIsSealed below — the one
// decision, shared by both servers' /roll routes):
//
//   - PUBLIC rolls (rollDiceInZone): every table that is not GM-run,
//     and the GM's own rolls anywhere. The server finds every die in
//     the named zone, generates each die's new face with server-side
//     randomness, and appends the outcome as a STANDALONE ledger entry
//     (the entry mechanics of a ledger note: opened and closed in the
//     same instant; the currently open entry is never opened, closed
//     or merged into). The entry is deliberately NOT flagged admin —
//     a roll is a public fact of the game that other players watch
//     land (playback included), not table bookkeeping.
//
//   - SEALED rolls (sealRoll): a PLAYER's roll on a GM-run table.
//     Tyler's turn-privacy rule (15 Dec 2026): "The other player
//     shouldn't see everything until the turn submitted. It's the
//     animations that should do the job of showing what happened."
//     A player's whole turn — dice included — is private until they
//     submit it, so a mid-draft roll cannot land publicly the moment
//     it happens (an earlier build did exactly that, with instant die
//     moves alongside; Tyler reversed it the same day). But the faces
//     still cannot be client-generated or quietly discarded, so the
//     server generates them at roll time and keeps a SEALED RECORD on
//     the runtime: visible at once to the roller and to the GM (state
//     reads carry it to exactly those two), invisible to everyone
//     else — no faces, no positions, no count. The record is
//     permanent: discarding the draft does not delete it, so fishing
//     for a better roll is always visible to the GM. The roll enters
//     the public ledger only when the turn containing it is submitted
//     (by reference — see submitTurnBatch) and approved: it then
//     materialises as an ordinary dice_rolled action in its sequence
//     position, carrying exactly the faces recorded here, and the
//     other players' clients play the turn back — dump, holds, score
//     — which is how they learn what happened.
//
// When the named zone declares rollsInto, a roll is also the dump:
// the same step moves every rolled die into the target zone as it
// re-faces them (see the dice_rolled fold). A zone without rollsInto
// keeps faces changing in place. For a sealed roll the dump is
// resolved from the cup's config at seal time and recorded on the
// record; it takes effect (in the roller's draft first, publicly on
// approval) when the materialised action folds.
//
// A zone declaring `roll: false` offers no roll at all: BOTH
// operations refuse it, however many dice it holds (the client half
// of the same declaration simply never renders its Roll control).
// ---------------------------------------------------------------------------

// Does a roll by `actor` at this table seal instead of landing
// publicly? A player's roll on a GM-run table seals; the GM's own
// rolls, and every roll on an open table, are public. This is the
// one place the decision lives — both servers' /roll routes ask it.
export function rollIsSealed(runtime, actor) {
  const cfg = runtime.config || {};
  return !!(cfg.gm && actor && actor !== cfg.gmUsername);
}

// Records an already-decided roll as a standalone entry. This helper
// generates NO randomness — its callers decide the results:
// rollDiceInZone (server-side, at the moment of the roll) and foldLog
// (replaying the recorded results when rebuilding a table).
//
// The dump target is read from the rolled zone's own config at this
// moment and stamped into the action: component config never changes
// after setup, so the live roll, foldLog's replay and every later
// re-read of the recorded action all agree on where the dice landed.
function appendRoll(runtime, { actor, zone, rolls, key, at }) {
  const zoneComp = runtime.state.components[zone];
  const rollsInto =
    zoneComp && typeof zoneComp.rollsInto === 'string' && zoneComp.rollsInto
      ? zoneComp.rollsInto
      : null;
  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: runtime.entries.length,
    id: key || `evt-${runtime.nextActionSeq}`,
    key: key || null,
    type: 'dice_rolled',
    actor,
    payload: {
      zone,
      ...(rollsInto ? { rollsInto } : {}),
      rolls: rolls.map((r) => ({ pieceId: r.pieceId, face: r.face })),
    },
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  const entry = {
    seq: runtime.entries.length,
    actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions: [action],
    openedAt: at,
    closedAt: at,
    closedBy: actor,
    open: false,
  };
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq++;
  if (key) runtime.idem[key] = { rollEntrySeq: entry.seq, actionSeq: action.seq, entrySeq: entry.seq };
  return {
    ok: true,
    seq: action.seq,
    entrySeq: entry.seq,
    rolls: action.payload.rolls.map((r) => {
      const piece = runtime.state.pieces[r.pieceId];
      return { pieceId: r.pieceId, face: r.face, label: dieFaceLabel(piece.faces[r.face]) };
    }),
  };
}

// May `actor` roll the dice in zone `comp` at all? A zone may declare
// `rollBy` to tighten the sandbox default: "any" (or no declaration)
// lets anyone roll; "gm" restricts rolling to the table's GM (on an
// open table there is no GM, so nobody qualifies — the declaration
// only makes sense on a GM-run table); "seated" restricts rolling to
// players holding a claimed seat. Returns an error string, or null
// when the roll may proceed. Both roll operations enforce it, and the
// client mirrors it to decide whose controls to draw.
export function rollPermittedError(runtime, comp, actor) {
  if (!comp || comp.rollBy == null || comp.rollBy === 'any') return null;
  if (comp.rollBy === 'gm') {
    const gm = runtime.config && runtime.config.gm ? runtime.config.gmUsername : null;
    if (!gm || actor !== gm) {
      return `dice in ${displayComponentLabel(runtime.state, comp)} may only be rolled by the GM — the zone declares rollBy: "gm"`;
    }
    return null;
  }
  if (comp.rollBy === 'seated') {
    if (!holdsSeat(runtime.state, actor)) {
      return `dice in ${displayComponentLabel(runtime.state, comp)} may only be rolled by a seated player — the zone declares rollBy: "seated"`;
    }
    return null;
  }
  return null;
}

// POST /api/tables/:id/roll — body { actor, zone, pieceIds?, idempotencyKey }.
// Rolls every die currently in the named zone, PUBLICLY: the outcome
// lands in the ledger at once. When `pieceIds` names a subset, only
// those dice roll (the per-die reroll from a dice tray's toolbar —
// the named dice must be dice standing in the zone). This is the roll
// for open tables and for the GM's own rolls; a PLAYER's roll on a
// GM-run table seals instead (sealRoll) — the routes branch on
// rollIsSealed, and this operation refuses that case outright so no
// caller can make a player's GM-table roll public by mistake. A zone
// with no dice is refused cleanly; dice outside the zone are never
// touched.
export function rollDiceInZone(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key]) {
    // A retried request returns the original roll — never a re-roll.
    const rec = runtime.idem[key];
    const entrySeq = rec.rollEntrySeq != null ? rec.rollEntrySeq : rec.entrySeq;
    const entry = entrySeq != null ? runtime.entries[entrySeq] : null;
    const action = entry && entry.actions.find((a) => a.type === 'dice_rolled');
    if (action) {
      return {
        ok: true,
        duplicate: true,
        seq: action.seq,
        entrySeq: entry.seq,
        rolls: action.payload.rolls.map((r) => {
          const piece = runtime.state.pieces[r.pieceId];
          return {
            pieceId: r.pieceId,
            face: r.face,
            label: piece && isDiePiece(piece) ? dieFaceLabel(piece.faces[r.face]) : String(r.face),
          };
        }),
      };
    }
    // The key names something that is not a roll (a reused key — a
    // client bug): fall through and treat the request as new.
  }
  if (!input.actor) return fail('a dice roll needs an "actor" (a username)');
  if (rollIsSealed(runtime, input.actor)) {
    return fail(
      'at a GM-run table a player\'s roll is sealed — it is recorded by the sealed roll ' +
        'operation and enters the turn by reference at submission, so the other players ' +
        'see nothing of it until the turn is approved'
    );
  }
  const comp = runtime.state.components[input.zone];
  if (!comp) return fail(`unknown component "${input.zone}"`);
  if (comp.kind !== 'zone') {
    return fail(`dice can only be rolled in a zone — "${input.zone}" is a ${comp.kind}`);
  }
  if (comp.roll === false) {
    return fail(`dice cannot be rolled in ${displayComponentLabel(runtime.state, comp)} — the zone declares roll: false, so it offers no roll`);
  }
  const byErr = rollPermittedError(runtime, comp, input.actor);
  if (byErr) return fail(byErr);
  let dice = Object.values(runtime.state.pieces).filter(
    (p) => p.location && p.location.component === input.zone && isDiePiece(p)
  );
  if (input.pieceIds != null) {
    // A subset roll (a tray die's reroll): the named dice, each once,
    // each a die standing in the zone — the same naming discipline as
    // a sealed roll, judged against the CURRENT state because a
    // public roll has no draft to name dice from.
    if (!Array.isArray(input.pieceIds) || input.pieceIds.length === 0) {
      return fail('a subset roll needs a non-empty "pieceIds" list naming the dice to roll');
    }
    const inZone = new Map(dice.map((p) => [p.id, p]));
    const seen = new Set();
    const named = [];
    for (const id of input.pieceIds) {
      if (typeof id !== 'string' || seen.has(id)) {
        return fail('a subset roll names each die once — the dice ids must be distinct strings');
      }
      seen.add(id);
      const piece = inZone.get(id);
      if (!piece) {
        return fail(
          runtime.state.pieces[id]
            ? `die "${id}" is not in ${displayComponentLabel(runtime.state, comp)} — a subset roll only rolls the dice standing in the zone`
            : `unknown piece "${id}"`
        );
      }
      named.push(piece);
    }
    dice = named;
  }
  if (dice.length === 0) {
    return fail(`no dice in ${displayComponentLabel(runtime.state, comp)} to roll`);
  }
  const rolls = dice.map((p) => ({
    pieceId: p.id,
    face: Math.floor(Math.random() * p.faces.length),
  }));
  return appendRoll(runtime, {
    actor: input.actor,
    zone: input.zone,
    rolls,
    key,
    at: input.at || Date.now(),
  });
}

// A sealed roll — a PLAYER's roll on a GM-run table, made mid-draft.
// Input: { actor, zone, pieceIds?, idempotencyKey, at? }.
//
// The request names the zone and the dice currently in it PER THE
// PLAYER'S LOCAL DRAFT (pieceIds) — the server cannot see the draft,
// and the dice may still sit elsewhere in the public state (the tray
// from the last approved turn, say, with the move into the cup itself
// part of the draft). When pieceIds is omitted, the dice in the zone
// in the CURRENT state are rolled (the two agree whenever no draft
// movement precedes the roll). The server generates each face NOW,
// resolves the zone's rollsInto dump target from the setup config, and
// stores the record on the runtime — NOTHING in the public state
// changes and NOTHING is appended to the public ledger. The faces go
// back to the roller only; state reads surface the record to the
// roller and the GM and to no one else (see visibleSealedRolls).
//
// The record is permanent: it survives the draft being discarded or
// the turn being rejected, and it is spent exactly once — when a
// submitted turn referencing it is accepted (submitTurnBatch marks
// it consumed). Idempotent per idempotencyKey: a retried request
// returns the original record, never a re-roll.
export function sealRoll(runtime, input = {}) {
  const cfg = runtime.config || {};
  if (!cfg.gm) {
    return fail('sealed rolls belong to GM-run tables — on an open table a roll is public the moment it happens');
  }
  if (!input.actor) return fail('a sealed roll needs an "actor" (a username)');
  if (input.actor === cfg.gmUsername) {
    return fail('the GM does not draft turns — the GM\'s rolls are public, made with the roll operation');
  }
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].sealedRollId) {
    const rec = (runtime.sealedRolls || []).find((r) => r.rollId === runtime.idem[key].sealedRollId);
    if (rec) {
      return {
        ok: true,
        duplicate: true,
        sealed: true,
        rollId: rec.rollId,
        zone: rec.zone,
        rollsInto: rec.rollsInto,
        rolls: rec.results.map((r) => sealedRollResult(runtime, r)),
      };
    }
    // The key names something that is not a sealed roll (a reused
    // key — a client bug): fall through and treat the request as new.
  }
  // PHASE LOCK (see awaitingStatus): once every expected submission
  // of a simultaneous phase is in, the table accepts only the GM's
  // writes until the ruling lands — a sealed roll is a player write
  // (it feeds a draft), so it is refused here exactly as a submission
  // is. While the phase is still collecting, set members roll for
  // their drafts as usual.
  const phase = awaitingStatus(runtime);
  if (phase && phase.locked) {
    return fail(
      'the phase is complete — every expected submission is in and the table is waiting on the GM\'s ruling; no rolls until the GM rules'
    );
  }
  const comp = runtime.state.components[input.zone];
  if (!comp) return fail(`unknown component "${input.zone}"`);
  if (comp.kind !== 'zone') {
    return fail(`dice can only be rolled in a zone — "${input.zone}" is a ${comp.kind}`);
  }
  if (comp.roll === false) {
    return fail(`dice cannot be rolled in ${displayComponentLabel(runtime.state, comp)} — the zone declares roll: false, so it offers no roll`);
  }
  const byErr = rollPermittedError(runtime, comp, input.actor);
  if (byErr) return fail(byErr);
  let ids = input.pieceIds;
  if (ids == null) {
    ids = Object.values(runtime.state.pieces)
      .filter((p) => p.location && p.location.component === input.zone && isDiePiece(p))
      .map((p) => p.id);
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return fail(`no dice in ${displayComponentLabel(runtime.state, comp)} to roll`);
  }
  const seen = new Set();
  const results = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id)) {
      return fail('a sealed roll names each die once — the dice ids must be distinct strings');
    }
    seen.add(id);
    const piece = runtime.state.pieces[id];
    if (!piece) return fail(`unknown piece "${id}"`);
    if (!isDiePiece(piece)) {
      return fail(`piece "${id}" is not a die — it declares no faces`);
    }
    results.push({ pieceId: id, face: Math.floor(Math.random() * piece.faces.length) });
  }
  const record = {
    rollId: `roll-${runtime.nextSealedRollSeq++}`,
    actor: input.actor,
    zone: input.zone,
    rollsInto:
      typeof comp.rollsInto === 'string' && comp.rollsInto ? comp.rollsInto : null,
    results,
    createdAt: input.at || Date.now(),
    consumed: false,
    consumedBy: null,
    key,
  };
  runtime.sealedRolls.push(record);
  if (key) runtime.idem[key] = { sealedRollId: record.rollId };
  return {
    ok: true,
    sealed: true,
    rollId: record.rollId,
    zone: record.zone,
    rollsInto: record.rollsInto,
    rolls: record.results.map((r) => sealedRollResult(runtime, r)),
  };
}

// One sealed result as the roller (or GM) reads it back: the recorded
// face index plus its label, resolved from the die's own face list.
function sealedRollResult(runtime, r) {
  const piece = runtime.state.pieces[r.pieceId];
  return {
    pieceId: r.pieceId,
    face: r.face,
    label: piece && isDiePiece(piece) ? dieFaceLabel(piece.faces[r.face]) : String(r.face),
  };
}

// RETIRED (14 Dec 2026): appends a movement to the actor's PENDING turn
// entry on a GM-run table, one movement at a time. Player turns are now
// drafted client-side and submitted as one batch (submitTurnBatch), and
// appendAction refuses one-at-a-time player movements, so nothing calls
// this any more. It is kept because the pending-entry shape it produced
// is the same shape submitTurnBatch creates and endTurn/approve/reject
// still operate on — and tables persisted with an open pending entry
// from the old flow still submit through endTurn exactly as before.
function appendPendingAction(runtime, input, key, at) {
  const actor = input.actor;
  let pending = runtime.pending.find((p) => p.actor === actor && p.status === 'pending');
  if (pending && !pending.open) {
    return fail(
      'your previous turn is still waiting for GM approval — you cannot add movements until the GM approves or rejects it'
    );
  }
  let created = false;
  if (!pending) {
    pending = {
      id: `pending-${runtime.nextPendingSeq++}`,
      actor,
      // Pending entries ALWAYS carry their snapshot (checkpointing does
      // not apply): it is the state the batch folded over, which a GM
      // undo can make underivable from the ledger chain.
      prevState: structuredClone(runtime.state),
      actions: [],
      openedAt: at,
      closedAt: null,
      closedBy: null,
      open: true,
      status: 'pending',
    };
    runtime.pending.push(pending);
    created = true;
  }
  const draft = replayEntry(pending);
  const action = {
    seq: null,
    entrySeq: null,
    pendingId: pending.id,
    id: key || `evt-${pending.id}-${pending.actions.length}`,
    key,
    type: input.type,
    actor,
    payload: structuredClone(input.payload || {}),
    at,
  };
  const res = applyEvent(draft, action);
  if (!res.ok) {
    if (created) {
      runtime.pending.splice(runtime.pending.indexOf(pending), 1);
      runtime.nextPendingSeq--;
    }
    return { ok: false, error: res.error };
  }
  action.text = res.text;
  pending.actions.push(action);
  runtime.pendingVersion++;
  if (key) runtime.idem[key] = { pendingId: pending.id, actionIndex: pending.actions.length - 1 };
  return { ok: true, pending: true, pendingId: pending.id, seq: null, entrySeq: null };
}

// Appends one generic movement. Input: { type, actor, payload, idempotencyKey, at? }.
//
// On an open table (and for the GM on a GM table) the movement is applied to
// the current state live, and collected into the open ledger entry: if no
// entry is open, or the open entry belongs to a different actor, the open
// entry is closed and a new entry opens for this actor (its prevState is the
// state before this movement). Seat claims are admin entries (above).
// Non-GM movements on a GM table are REFUSED here: a player's turn is
// drafted locally and submitted as one batch via submitTurnBatch (below).
// Returns { ok, seq (global action seq), entrySeq, duplicate } — or
// { ok:false, error }. A repeated idempotencyKey returns the original
// result without re-applying.
// Appends one action to the runtime's open entry (opening one if
// needed), folding it onto a clone of the current state first so a
// refused action leaves the runtime untouched. `opts` forwards to
// applyEvent — only foldLog passes { replay: true }, when it re-appends
// a RECORDED ledger being imported/verified; every live caller omits it
// and gets the live rules, supply membership included.
export function appendAction(runtime, input, opts = null) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key]) {
    const rec = runtime.idem[key];
    if (rec.actionSeq != null) {
      return { ok: true, duplicate: true, seq: rec.actionSeq, entrySeq: rec.entrySeq };
    }
    if (rec.pendingId) {
      return { ok: true, duplicate: true, pending: true, pendingId: rec.pendingId, seq: null, entrySeq: null };
    }
  }
  if (!EVENT_TYPES.has(input.type)) {
    return fail(`unknown event type "${input.type}"`);
  }
  if (input.type === 'dice_rolled') {
    // A roll's results are generated by the server at roll time
    // (rollDiceInZone). Accepting a client-posted dice_rolled would let
    // the client choose the faces — the one thing the dice model
    // exists to prevent.
    return fail('dice rolls are made with the roll operation (POST /api/tables/:id/roll) — the server generates the results');
  }
  if (input.type === 'chat_posted') {
    // Chat is a standalone entry appended by the chat operation alone.
    // Letting it ride the ordinary append path would fold it into the
    // actor's open turn entry — a message is not part of a turn, on
    // any table.
    return fail('chat is posted with the chat operation (POST /api/tables/:id/chat) — a message is a standalone entry, never part of a turn');
  }
  if (!input.actor) return fail('an action needs an "actor" (a username)');
  const actor = input.actor;
  const at = input.at || Date.now();

  // Seating is table admin, never a turn — on every table.
  if (input.type === 'seat_claimed') {
    return appendAdminAction(runtime, input, key, at);
  }

  // GM-run table, non-GM actor: RETIRED PATH. A player's movements used
  // to dribble in here one at a time and collect into a server-side
  // pending draft. They no longer do (Tyler, 14 Dec 2026): a turn is
  // drafted locally in the player's client and submitted as one batch
  // via submitTurnBatch, so a one-at-a-time movement from a player is
  // refused outright — no client can assemble a server-side draft. The
  // GM's own movements and rulings (actor === gmUsername) are unaffected
  // and land immediately below, exactly as before.
  const cfg = runtime.config;
  if (cfg && cfg.gm && actor !== cfg.gmUsername && actor !== 'setup') {
    return fail(
      'movements from a player at a GM-run table are not accepted one at a time — ' +
        'draft the turn locally and submit it whole (POST /api/tables/:id/submit-turn)'
    );
  }

  // Entry bookkeeping — rolled back if the movement itself is rejected, so a
  // failed movement never opens or closes a turn.
  const prevOpen = runtime.openEntry;
  const prevOpenFields = prevOpen
    ? { closedAt: prevOpen.closedAt, closedBy: prevOpen.closedBy, open: prevOpen.open }
    : null;
  let entry = prevOpen;
  let openedNew = false;
  if (!entry || entry.actor !== actor) {
    if (entry) closeEntry(runtime, entry, actor, at);
    entry = newEntry(runtime, actor, at);
    runtime.entries.push(entry);
    runtime.openEntry = entry;
    openedNew = true;
  }

  const action = {
    seq: runtime.nextActionSeq,
    entrySeq: entry.seq,
    id: key || `evt-${runtime.nextActionSeq}`,
    key,
    type: input.type,
    actor,
    payload: structuredClone(input.payload || {}),
    at,
  };
  const draft = structuredClone(runtime.state);
  const res = applyEvent(draft, action, opts);
  if (!res.ok) {
    if (openedNew) {
      runtime.entries.pop();
      runtime.openEntry = prevOpen;
    }
    if (prevOpen && prevOpenFields) Object.assign(prevOpen, prevOpenFields);
    return { ok: false, error: res.error };
  }
  action.text = res.text;
  entry.actions.push(action);
  runtime.state = draft;
  runtime.nextActionSeq++;
  if (key) runtime.idem[key] = { actionSeq: action.seq, entrySeq: entry.seq };
  return { ok: true, seq: action.seq, entrySeq: entry.seq };
}

// end_turn — an API control, not a movement: closes the open entry (if any).
// The next action opens the next entry. Idempotent per idempotencyKey.
// On a GM-run table, a non-GM player's end_turn instead SUBMITS their
// pending turn: the pending entry closes to further movements and waits for
// the GM's approval or rejection.
export function endTurn(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key]) {
    const rec = runtime.idem[key];
    if (rec.endTurn != null) {
      return { ok: true, duplicate: true, closedEntrySeq: rec.endTurn, closedPendingId: null };
    }
    if (rec.endTurnPending) {
      return { ok: true, duplicate: true, closedEntrySeq: null, closedPendingId: rec.endTurnPending };
    }
  }
  const cfg = runtime.config;
  if (cfg && cfg.gm && input.actor && input.actor !== cfg.gmUsername) {
    const pending = runtime.pending.find(
      (p) => p.actor === input.actor && p.status === 'pending' && p.open
    );
    if (!pending) return { ok: true, closedEntrySeq: null, closedPendingId: null };
    // Submitting is a movement of play too, and takes the same gates
    // as submitTurnBatch: with a simultaneous phase declared, only a
    // set member may submit (and a fellow member's waiting turn does
    // not block — submitting alongside them is the point); without
    // one, while another player's turn is waiting for the GM, this
    // draft cannot be submitted either (it could only have been
    // drafted before that turn landed — e.g. play was passed on
    // mid-draft). The draft itself is kept, untouched, either way.
    const phase = awaitingStatus(runtime);
    if (phase && !phase.declared.includes(input.actor)) {
      return fail(
        `a simultaneous phase is running and you are not in it — the GM is waiting on ` +
          `${phase.remaining.length ? phase.remaining.join(', ') : phase.declared.join(', ')} ` +
          `(the phase: ${phase.declared.join(', ')})`
      );
    }
    const awaiting = runtime.pending.find(
      (p) =>
        p.status === 'pending' &&
        !p.open &&
        p.actor !== input.actor &&
        !(phase && phase.declared.includes(p.actor))
    );
    if (awaiting) {
      return fail(
        `${awaiting.actor}'s turn is waiting for GM approval — your turn cannot be submitted until the GM approves or rejects it`
      );
    }
    pending.open = false;
    pending.closedAt = input.at || Date.now();
    pending.closedBy = input.actor;
    runtime.pendingVersion++;
    if (key) runtime.idem[key] = { endTurnPending: pending.id };
    // Closing a pending draft IS a submission (the legacy path to the
    // same fact submitTurnBatch announces): the table gets the same
    // public note, so no submission is ever silent.
    appendLedgerNote(runtime, {
      actor: input.actor,
      text: `${input.actor} submitted a move`,
      signal: 'turn_submitted',
      at: pending.closedAt,
    });
    return { ok: true, closedEntrySeq: null, closedPendingId: pending.id };
  }
  const entry = runtime.openEntry;
  if (!entry) return { ok: true, closedEntrySeq: null, closedPendingId: null };
  closeEntry(runtime, entry, input.actor || null, input.at || Date.now());
  if (key) runtime.idem[key] = { endTurn: entry.seq };
  return { ok: true, closedEntrySeq: entry.seq, closedPendingId: null };
}

// submit_turn batch — a player's whole turn, submitted at once (API
// operation, POST /submit-turn). The player drafted the turn LOCALLY, in
// their own client; nothing reached the server while they drafted. This
// is the only way a non-GM player's movements enter a GM-run table now.
//
// Input: { actor, actions: [{ type, payload, key?, at? }], idempotencyKey }.
//
// The batch is validated by folding it onto the CURRENT public state in
// a throwaway draft: only if EVERY action applies cleanly does the turn
// become a pending entry — atomically, with the same shape the retired
// incremental path produced (prevState = the public state the batch
// folded over, actions enriched by the fold, open: false, status
// 'pending'), so approve/reject and every reader of pending entries see
// no difference. If any action fails, NOTHING is created and the error
// names the offending action — the player's local draft is untouched
// (it never left their client) and they can fix it and resubmit.
//
// Gates (the same ones the incremental path applied per movement, now
// applied to the batch as a whole): the actor is not the GM (the GM's
// movements land immediately — there is nothing for the GM to submit);
// a batch containing seat-gated movements needs the actor to hold a
// seat; and then the table's shape decides — with a simultaneous
// phase declared, set membership is the gate (see awaitingStatus);
// without one, no OTHER player's submitted turn may be waiting on the
// GM, the actor may not already have one waiting, and play must have
// been passed to the actor (the current_turn marker). Idempotent per
// idempotencyKey: a repeated submission returns the original pendingId.
// A successful submission also appends a public ledger note —
// "<actor> submitted a move" (signal 'turn_submitted') — so the rest
// of the table sees the beat immediately; the note survives the
// pending turn's approval or rejection unchanged.
//
// SEALED ROLLS IN A BATCH: a dice_rolled action enters a turn ONLY by
// reference — its payload is { rollRef: '<rollId>' }, naming a sealed
// roll the server recorded for this actor during their draft (see
// sealRoll). The reference is validated (the record exists, belongs
// to the submitter, is unspent, and is not spent twice by the same
// batch) and EXPANDED at fold time into the full recorded action
// (zone, dump target, the exact faces generated at roll time), so
// the pending entry — and, on approval, the public ledger — carries
// an ordinary dice_rolled action in its sequence position. A
// dice_rolled carrying its own results, or a reference to another
// player's roll, is a forgery and refuses the batch whole. The
// records are marked consumed only once the whole batch has applied
// and the pending entry exists; a refused batch spends nothing, and
// the player's draft (roll references included) stays intact. A
// turn the GM later REJECTS leaves its rolls consumed — the GM saw
// them; the player rolls afresh for the resubmission, and the new
// sealed records are equally visible to the GM.
export function submitTurnBatch(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].submitBatch) {
    return { ok: true, duplicate: true, pendingId: runtime.idem[key].submitBatch };
  }
  const cfg = runtime.config;
  if (!cfg || !cfg.gm) {
    return fail('this table is not GM-run — movements land immediately, there is no turn to submit');
  }
  if (!input.actor) return fail('a submitted turn needs the player\'s username as "actor"');
  const actor = input.actor;
  if (actor === cfg.gmUsername) {
    return fail('the GM\'s movements land immediately — the GM does not submit turns');
  }
  const actions = input.actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    return fail('a submitted turn needs at least one action');
  }
  // Sealed-roll references are validated up front, before any gate or
  // fold: a batch may spend each of the ACTOR'S OWN unspent records
  // at most once, and a dice_rolled may carry nothing but the
  // reference — results of the submitter's own choosing are a
  // forgery, exactly as they are everywhere else in the dice model.
  const rollRefs = new Map(); // rollId -> sealed record
  for (const a of actions) {
    if (!a || !EVENT_TYPES.has(a.type)) {
      return fail(`unknown event type "${a && a.type}"`);
    }
    if (a.type === 'seat_claimed') {
      return fail('seat claims are table admin, not part of a turn — claim the seat directly');
    }
    if (a.type === 'chat_posted') {
      return fail('chat messages are not part of a turn — post them with the chat operation (POST /api/tables/:id/chat), where they land as their own entry at once');
    }
    if (a.type === 'dice_rolled') {
      const payload = a.payload || {};
      if (typeof payload.rollRef !== 'string' || !payload.rollRef || 'rolls' in payload) {
        return fail(
          'a roll enters a submitted turn only by reference — { rollRef: "<sealed roll id>" } ' +
            'naming a roll the server recorded for you; results are never submitted directly'
        );
      }
      const rec = (runtime.sealedRolls || []).find((r) => r.rollId === payload.rollRef);
      if (!rec) {
        return fail(`sealed roll "${payload.rollRef}" does not exist — rolls are recorded by the roll operation during your draft`);
      }
      if (rec.actor !== actor) {
        return fail(`sealed roll "${payload.rollRef}" belongs to ${rec.actor} — a turn can only spend its own player's rolls`);
      }
      if (rec.consumed) {
        return fail(`sealed roll "${payload.rollRef}" was already spent by ${rec.consumedBy} — it cannot enter a second turn`);
      }
      if (rollRefs.has(rec.rollId)) {
        return fail(`sealed roll "${payload.rollRef}" is referenced twice in this turn — a roll can only be spent once`);
      }
      rollRefs.set(rec.rollId, rec);
    }
  }
  if (actions.some((a) => SEAT_GATED_TYPES.has(a.type)) && !holdsSeat(runtime.state, actor)) {
    return fail(`"${actor}" holds no seat at this table — claim a seat before moving pieces`);
  }
  // THE SUBMISSION GATES. Two shapes, one per table situation:
  //
  // A SIMULTANEOUS PHASE is declared (markers.awaiting names the set
  // — see awaitingStatus): only a declared player who has not yet
  // submitted may submit. Other phase members' waiting turns do NOT
  // block — submitting alongside them is the phase's whole point —
  // and the current_turn marker is not consulted. A waiting turn from
  // OUTSIDE the set (a leftover from before the phase, say) still
  // blocks everyone: one ruling front at a time. When every declared
  // player has submitted, the phase is LOCKED and this gate refuses
  // the rest by construction: set members have a turn in already
  // (the own-turn refusal below, in its phase wording) and everyone
  // else was never in the set (the membership refusal).
  //
  // NO phase declared: the one-at-a-time gates, unchanged — while a
  // submitted turn is waiting for the GM, play is WITH the GM: no
  // other player may submit, and the waiting player may not stack a
  // second turn on top of their own; and play must have been passed
  // to the actor (the current_turn marker). (The marker alone is not
  // a sufficient gate — it is data, and a stale or reverted marker
  // must not open a second front while a ruling is outstanding.)
  const phase = awaitingStatus(runtime);
  if (phase) {
    if (!phase.declared.includes(actor)) {
      return fail(
        `a simultaneous phase is running and you are not in it — the GM is waiting on ` +
          `${phase.remaining.length ? phase.remaining.join(', ') : phase.declared.join(', ')} ` +
          `(the phase: ${phase.declared.join(', ')})`
      );
    }
    const ownPhase = runtime.pending.find(
      (p) => p.status === 'pending' && !p.open && p.actor === actor
    );
    if (ownPhase) {
      return fail(
        'you have already submitted this phase — your turn is waiting for the GM\'s ruling along with the others'
      );
    }
    const outside = runtime.pending.find(
      (p) =>
        p.status === 'pending' &&
        !p.open &&
        p.actor !== actor &&
        !phase.declared.includes(p.actor)
    );
    if (outside) {
      return fail(
        `${outside.actor}'s turn is waiting for GM approval — no submissions until the GM approves or rejects it`
      );
    }
  } else {
    const awaiting = runtime.pending.find(
      (p) => p.status === 'pending' && !p.open && p.actor !== actor
    );
    if (awaiting) {
      return fail(
        `${awaiting.actor}'s turn is waiting for GM approval — no submissions until the GM approves or rejects it`
      );
    }
    const own = runtime.pending.find(
      (p) => p.status === 'pending' && !p.open && p.actor === actor
    );
    if (own) {
      return fail(
        'your previous turn is still waiting for GM approval — you cannot submit another until the GM approves or rejects it'
      );
    }
    const current = runtime.state.markers.current_turn;
    if (!current) {
      return fail('the GM has not passed play to anyone yet — no submissions until the GM sets whose turn it is');
    }
    if (current !== actor) {
      return fail(`not your turn — the GM has passed play to ${current}`);
    }
  }

  const at = input.at || Date.now();
  const pendingId = `pending-${runtime.nextPendingSeq}`;
  const draft = structuredClone(runtime.state);
  const applied = [];
  for (let i = 0; i < actions.length; i++) {
    const src = actions[i];
    // A roll reference expands HERE, at its sequence position, into
    // the full recorded action: the fold then checks it like any roll
    // (the dice must be in the cup at this point of the turn — the
    // batch's own earlier movements put them there) and the pending
    // entry carries the real action, faces and all.
    const srcPayload =
      src.type === 'dice_rolled'
        ? (() => {
            const rec = rollRefs.get(src.payload.rollRef);
            return {
              zone: rec.zone,
              ...(rec.rollsInto ? { rollsInto: rec.rollsInto } : {}),
              rolls: structuredClone(rec.results),
              rollRef: rec.rollId,
            };
          })()
        : src.payload || {};
    const action = {
      seq: null,
      entrySeq: null,
      pendingId,
      id: src.key || `evt-${pendingId}-${i}`,
      key: src.key || null,
      type: src.type,
      actor,
      payload: structuredClone(srcPayload),
      at: src.at || at,
    };
    const res = applyEvent(draft, action);
    if (!res.ok) {
      return fail(
        `this turn no longer applies — action ${i + 1} (${src.type}): ${res.error}. ` +
          'Your draft is unchanged; fix it and submit again.'
      );
    }
    action.text = res.text;
    applied.push(action);
  }
  const pending = {
    id: pendingId,
    actor,
    // Pending entries always carry their snapshot — see appendPendingAction.
    prevState: structuredClone(runtime.state),
    actions: applied,
    openedAt: applied[0].at,
    closedAt: at,
    closedBy: actor,
    open: false,
    status: 'pending',
  };
  runtime.pending.push(pending);
  runtime.nextPendingSeq++;
  runtime.pendingVersion++;
  // The batch applied whole: its rolls are spent. (A refused batch
  // returned earlier and spent nothing; a duplicate submission
  // returned earlier still.)
  for (const rec of rollRefs.values()) {
    rec.consumed = true;
    rec.consumedBy = pendingId;
  }
  if (key) runtime.idem[key] = { submitBatch: pendingId };
  // The submission itself is a public fact, announced the moment it
  // lands: a standalone ledger note ("<actor> submitted a move",
  // signal 'turn_submitted') so the table isn't staring at silence
  // while the turn waits on the GM. The note names only the submitter
  // — none of the turn's actions — and it records that a submission
  // happened: approval and rejection both leave it standing. (A
  // duplicate submission returns earlier and never re-announces.)
  appendLedgerNote(runtime, {
    actor,
    text: `${actor} submitted a move`,
    signal: 'turn_submitted',
    at,
  });
  return { ok: true, pendingId };
}

// approve_turn — a GM control (API operation, not a movement): the named
// pending entry becomes public. Its actions are re-applied onto the CURRENT
// public state (GM rulings may have landed since the turn was submitted;
// if an action no longer applies, approval fails and the entry stays
// pending) and stamped with global seqs, and the entry joins the public
// ledger as a normal closed entry — the per-turn unit everyone can see,
// verify and replay. Only the table's GM may approve.
//
// One re-application subtlety belongs to simultaneous phases: a spawn's
// generated piece id is assigned when a batch is folded, and two phase
// submissions are folded against the SAME base state, so both stored
// batches can claim the same generated id (both "p1"). Approving the
// first takes the id; approving the second would collide. So the fold
// below remaps: a spawn whose stored id is already taken (by anything
// now on the table, including an earlier spawn in this same fold) is
// folded without its stored id — the fold assigns a fresh one from the
// live sequence — and the batch's own later references to the old id
// (piece_moved / piece_removed) are rewritten to follow the piece. In
// the one-at-a-time flow ids never collide, so nothing is ever
// rewritten and approvals land exactly as they always have.
export function approveTurn(runtime, input = {}) {
  const idemKey = input.idempotencyKey || null;
  if (idemKey && runtime.idem[idemKey] && runtime.idem[idemKey].approveTurn != null) {
    return {
      ok: true,
      duplicate: true,
      approvedEntrySeq: runtime.idem[idemKey].approveTurn,
      approvedPendingId: runtime.idem[idemKey].approvedPendingId,
    };
  }
  const cfg = runtime.config;
  if (!cfg || !cfg.gm) return fail('this table is not GM-run — there are no pending turns to approve');
  if (!input.actor) return fail('approve_turn needs the GM\'s username as "actor"');
  if (input.actor !== cfg.gmUsername) {
    return fail(`only the GM (${cfg.gmUsername}) can approve turns at this table`);
  }
  const idx = runtime.pending.findIndex((p) => p.id === input.pendingId && p.status === 'pending');
  if (idx < 0) return fail(`no pending turn "${input.pendingId}" awaiting approval`);
  const pending = runtime.pending[idx];
  const at = input.at || Date.now();

  const draft = structuredClone(runtime.state);
  const actions = [];
  const spawnRemap = new Map(); // stored spawn id -> the id it received in this fold
  for (const pa of pending.actions) {
    const action = structuredClone(pa);
    delete action.pendingId;
    action.seq = runtime.nextActionSeq + actions.length;
    if (
      action.type === 'piece_spawned' &&
      action.payload &&
      action.payload.pieceId &&
      draft.pieces[action.payload.pieceId]
    ) {
      // The stored id is taken on the current table — fold the spawn
      // without it so the fold assigns a fresh id, and remember the
      // mapping for this batch's own references below.
      const storedId = action.payload.pieceId;
      delete action.payload.pieceId;
      const res = applyEvent(draft, action);
      if (!res.ok) {
        return fail(`cannot approve ${pending.id}: "${pa.type}" no longer applies — ${res.error}`);
      }
      action.text = res.text;
      spawnRemap.set(storedId, action.payload.pieceId);
      actions.push(action);
      continue;
    }
    if (
      (action.type === 'piece_moved' || action.type === 'piece_removed') &&
      action.payload &&
      spawnRemap.has(action.payload.pieceId)
    ) {
      action.payload.pieceId = spawnRemap.get(action.payload.pieceId);
    }
    const res = applyEvent(draft, action);
    if (!res.ok) {
      return fail(`cannot approve ${pending.id}: "${pa.type}" no longer applies — ${res.error}`);
    }
    action.text = res.text;
    actions.push(action);
  }
  // The only public entry that can be open on a GM table is the GM's own;
  // close it first so the approved entry lands as the next clean segment.
  if (runtime.openEntry) closeEntry(runtime, runtime.openEntry, input.actor, at);
  const entry = {
    seq: runtime.entries.length,
    actor: pending.actor,
    ...openSnapshot(runtime, runtime.entries.length),
    actions,
    openedAt: pending.openedAt,
    closedAt: at,
    closedBy: input.actor,
    open: false,
    approvedFrom: pending.id,
  };
  for (const a of actions) a.entrySeq = entry.seq;
  runtime.entries.push(entry);
  runtime.state = draft;
  runtime.nextActionSeq += actions.length;
  for (const a of actions) {
    if (a.key != null) runtime.idem[a.key] = { actionSeq: a.seq, entrySeq: entry.seq };
  }
  runtime.pending.splice(idx, 1);
  runtime.pendingVersion++;
  if (idemKey) runtime.idem[idemKey] = { approveTurn: entry.seq, approvedPendingId: pending.id };
  return { ok: true, approvedEntrySeq: entry.seq, approvedPendingId: pending.id };
}

// reject_turn — a GM control: the named pending entry is marked rejected
// and stays visible to its actor and the GM only; it never enters the
// public ledger or state. A reason is required, recorded as an annotation
// action inside the rejected entry itself (the existing annotation
// mechanism) so the player can see what to fix exactly where they see the
// rejected turn.
export function rejectTurn(runtime, input = {}) {
  const idemKey = input.idempotencyKey || null;
  if (idemKey && runtime.idem[idemKey] && runtime.idem[idemKey].rejectTurn) {
    return { ok: true, duplicate: true, rejectedPendingId: runtime.idem[idemKey].rejectTurn };
  }
  const cfg = runtime.config;
  if (!cfg || !cfg.gm) return fail('this table is not GM-run — there are no pending turns to reject');
  if (!input.actor) return fail('reject_turn needs the GM\'s username as "actor"');
  if (input.actor !== cfg.gmUsername) {
    return fail(`only the GM (${cfg.gmUsername}) can reject turns at this table`);
  }
  if (typeof input.text !== 'string' || !input.text.trim()) {
    return fail('reject_turn needs a "text" explaining why — the player needs to know what to fix');
  }
  const pending = runtime.pending.find((p) => p.id === input.pendingId && p.status === 'pending');
  if (!pending) return fail(`no pending turn "${input.pendingId}" awaiting approval`);
  const at = input.at || Date.now();
  pending.status = 'rejected';
  pending.open = false;
  pending.closedAt = at;
  pending.closedBy = input.actor;
  pending.rejection = { by: input.actor, text: input.text, at };
  pending.actions.push({
    seq: null,
    entrySeq: null,
    pendingId: pending.id,
    id: `evt-${pending.id}-rejection`,
    key: null,
    type: 'annotation',
    actor: input.actor,
    payload: { text: input.text },
    at,
    text: input.text,
  });
  runtime.pendingVersion++;
  if (idemKey) runtime.idem[idemKey] = { rejectTurn: pending.id };
  return { ok: true, rejectedPendingId: pending.id };
}

// ---------------------------------------------------------------------------
// The single-trip GM ruling (Tyler, 15 Dec 2026): gmContext + gmRule
// ---------------------------------------------------------------------------
// A ruling used to be a chain of ~10 helper calls — get the open turn,
// annotate "thinking", read the state, approve, one call per bookkeeping
// movement, re-read to verify, set the marker, post the final say, end
// the turn — each separated by a full agent turn of the woken GM. The
// flow is now four steps:
//
//   1. the "GM thinking" annotation (unchanged: a small, early write
//      through the ordinary events route, before any read),
//   2. ONE read — gmContext (below): the table's state summary AND the
//      pending turn awaiting ruling in a single response, carrying the
//      state version (eventCount) the ruling must be planned against,
//   3. the GM forms a plan (no tooling — the GM's judgement),
//   4. ONE write — gmRule (below): the plan, applied server-side in one
//      request, in order: the verdict, the GM's bookkeeping movements,
//      the final-say annotation, and the end of the GM's turn.
//
// gmContext is a read like any other: the state summary and the
// pending turns pass through the ordinary per-reader redaction, so
// a non-GM reader's context never names another player's unapproved
// turn (visiblePending decides, exactly as on the state read).
//
// `pendingTurn` remains THE singled-out turn — the earliest submitted
// one — for the one-at-a-time flow. `pendingTurns` carries EVERY
// submitted turn awaiting a ruling: in a simultaneous phase several
// players' turns wait at once, and the GM rules them together (see
// gmRule's verdicts list). `awaiting` is the phase shape
// (awaitingStatus): null when no phase is active.
// The table's chat, summarised for a GM read: the action seq of the
// newest message (null when nobody has spoken) and the last few
// messages themselves, oldest first. A ruling agent compares
// latestSeq against the newest message it has already seen to tell
// "a question is waiting" apart from "nothing happened" — a message
// can be what woke it (chat advances eventCount, so the long poll
// fires on it) with no turn pending at all.
function chatSummary(runtime) {
  let latestSeq = null;
  const recent = [];
  for (const e of runtime.entries) {
    for (const a of e.actions) {
      if (a.type !== 'chat_posted') continue;
      latestSeq = a.seq;
      recent.push({
        seq: a.seq,
        entrySeq: e.seq,
        actor: a.actor,
        text: a.payload ? a.payload.text : a.text,
        at: a.at,
      });
    }
  }
  return { latestSeq, recent: recent.slice(-5) };
}

export function gmContext(runtime, asUser = null) {
  const submitted = (runtime.pending || []).filter(
    (p) => p.status === 'pending' && !p.open
  );
  const visible = visiblePending(runtime, asUser);
  const visibleSubmitted = submitted.filter((p) => visible.some((v) => v.id === p.id));
  const pendingTurns = redactPending(runtime, visibleSubmitted, asUser);
  return {
    state: summarize(runtime, asUser),
    pendingTurn: pendingTurns[0] || null,
    pendingTurns,
    awaiting: awaitingStatus(runtime),
    // The version a ruling plan is written against: gmRule refuses any
    // plan whose baseEventCount is not the table's CURRENT eventCount.
    baseEventCount: runtime.state.eventCount,
    pendingVersion: runtime.pendingVersion,
    // Recent table chat (see chatSummary): the GM listens here, and
    // answers a rules question by posting its own chat message
    // (postChat as the GM user).
    chat: chatSummary(runtime),
  };
}

// A full copy of everything a ruling can mutate, taken before a plan is
// applied; restoring it is the plan's rollback. openEntry is not copied
// as a reference — it is re-derived from the restored entries, exactly
// as restoreRuntime derives it.
function snapshotRuntime(runtime) {
  return structuredClone({
    state: runtime.state,
    entries: runtime.entries,
    pending: runtime.pending,
    sealedRolls: runtime.sealedRolls,
    idem: runtime.idem,
    nextActionSeq: runtime.nextActionSeq,
    nextPendingSeq: runtime.nextPendingSeq,
    pendingVersion: runtime.pendingVersion,
    nextSealedRollSeq: runtime.nextSealedRollSeq,
  });
}

function restoreRuntimeSnapshot(runtime, snap) {
  runtime.state = snap.state;
  runtime.entries = snap.entries;
  runtime.pending = snap.pending;
  runtime.sealedRolls = snap.sealedRolls;
  runtime.idem = snap.idem;
  runtime.nextActionSeq = snap.nextActionSeq;
  runtime.nextPendingSeq = snap.nextPendingSeq;
  runtime.pendingVersion = snap.pendingVersion;
  runtime.nextSealedRollSeq = snap.nextSealedRollSeq;
  runtime.openEntry = runtime.entries.find((e) => e.open) || null;
}

// gmRule — the plan write (API operation, POST /gm-rule). Two shapes:
//
// SINGLE (the original): one verdict on one turn —
//   { actor, pendingId, baseEventCount,
//     verdict: 'approve' | 'reject' | 'hold',
//     reason?,            reject: required — recorded in the rejected
//                         entry, as rejectTurn's text always has been
//     say?,               the final-say annotation: required for approve
//                         (the "GM: Approved — …" line) and for hold
//                         (the note telling the player what to fix);
//                         for reject it defaults to "GM: Rejected —
//                         <reason>"
//     actions?,           if any verdict approves: the GM's bookkeeping
//                         movements (generic movements, the ordinary
//                         vocabulary — refills, corrections, counter
//                         updates, the current_turn marker_set that
//                         passes play, end-of-turn resets, an awaiting
//                         marker_set that opens the next phase),
//                         applied in order after the approvals
//     idempotencyKey?, at? }
//
// PHASE (simultaneous rounds): a "verdicts" list instead of
// pendingId/verdict — one entry per submitted turn, each
// { pendingId, verdict, reason? } — ruled together in ONE plan: the
// verdicts apply in list order, then the bookkeeping, the ONE final
// say (which covers the whole phase), and the end of the GM turn.
// A plan carries one shape or the other, never both. The result
// carries a per-turn `verdicts` list either way, plus — for a
// single-verdict plan — the original top-level fields unchanged.
//
// ATOMIC, in the same spirit as submitTurnBatch: the shape is fully
// validated before anything moves, then the steps run over a full
// runtime snapshot — if any step fails, the snapshot is restored
// wholesale and the error returned, so a part-failed plan leaves the
// table EXACTLY as it was (no half-approved turn, no orphan
// bookkeeping). STALE-GUARDED: baseEventCount must equal the table's
// current eventCount — a plan written against a context the table has
// since moved past is refused untouched, and the GM re-reads and
// re-plans. IDEMPOTENT per idempotencyKey, like every GM control: a
// retried plan returns the original result and never double-applies.
//
// The ledger a plan produces is built from the SAME operations the
// step-by-step flow used — approveTurn / rejectTurn, appendAction for
// the bookkeeping and the final say, endTurn — in the same order, so
// the entries read exactly as a ruling always has (the thinking entry,
// closed by the first approval; each approved player entry in verdict
// order; the GM's entry of bookkeeping + final say, closed by the end
// of the GM turn). Nothing is consolidated; playback and every client
// see no difference.
//
// The result carries the post-ruling state summary (as the GM reads
// it), so the GM verifies end-of-turn resets from the RESPONSE — all
// five dice back in the cup, say — with no extra read.
export function gmRule(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].gmRule) {
    const rec = runtime.idem[key].gmRule;
    return { ok: true, duplicate: true, ...rec, state: summarize(runtime, input.actor || null) };
  }
  const cfg = runtime.config;
  if (!cfg || !cfg.gm) return fail('this table is not GM-run — there are no pending turns to rule on');
  if (!input.actor) return fail('a ruling plan needs the GM\'s username as "actor"');
  if (input.actor !== cfg.gmUsername) {
    return fail(`only the GM (${cfg.gmUsername}) can rule on turns at this table`);
  }
  // Normalise the two plan shapes into one verdicts list.
  let verdicts;
  if (input.verdicts != null) {
    if (input.pendingId != null || input.verdict != null || input.reason != null) {
      return fail(
        'a ruling plan carries either a single verdict ("pendingId" + "verdict") or a "verdicts" list — not both'
      );
    }
    if (!Array.isArray(input.verdicts) || input.verdicts.length === 0) {
      return fail('a ruling plan\'s "verdicts" must be a non-empty list of { pendingId, verdict, reason? }');
    }
    verdicts = input.verdicts;
  } else {
    if (typeof input.pendingId !== 'string' || !input.pendingId) {
      return fail('a ruling plan needs a "pendingId" — or a "verdicts" list to rule a whole phase at once');
    }
    verdicts = [{ pendingId: input.pendingId, verdict: input.verdict, reason: input.reason }];
  }
  const seenIds = new Set();
  for (const v of verdicts) {
    if (!v || typeof v.pendingId !== 'string' || !v.pendingId) {
      return fail('every verdict in a ruling plan needs a "pendingId"');
    }
    if (seenIds.has(v.pendingId)) {
      return fail(`the plan rules on turn "${v.pendingId}" twice — one verdict per turn`);
    }
    seenIds.add(v.pendingId);
    if (v.verdict !== 'approve' && v.verdict !== 'reject' && v.verdict !== 'hold') {
      return fail('every verdict in a ruling plan must be "approve", "reject" or "hold"');
    }
    if (v.verdict === 'reject' && (typeof v.reason !== 'string' || !v.reason.trim())) {
      return fail(
        `a rejection needs a "reason" — the player needs to know what to fix (turn "${v.pendingId}")`
      );
    }
  }
  if (!Number.isInteger(input.baseEventCount)) {
    return fail('a ruling plan needs "baseEventCount" — the eventCount from the GM context read it was planned against');
  }
  if (input.baseEventCount !== runtime.state.eventCount) {
    return fail(
      `the table has moved on since the context this plan was based on ` +
        `(eventCount ${input.baseEventCount} → ${runtime.state.eventCount}) — re-read the GM context and re-plan`
    );
  }
  const pendings = [];
  for (const v of verdicts) {
    const pending = (runtime.pending || []).find(
      (p) => p.id === v.pendingId && p.status === 'pending'
    );
    if (!pending) return fail(`no pending turn "${v.pendingId}" awaiting a ruling`);
    if (pending.open) {
      return fail(`pending turn "${v.pendingId}" has not been submitted yet — there is nothing to rule on`);
    }
    pendings.push(pending);
  }
  const actions = input.actions == null ? [] : input.actions;
  if (!Array.isArray(actions)) return fail('a ruling plan\'s "actions" must be a list of movements');
  const anyApprove = verdicts.some((v) => v.verdict === 'approve');
  if (!anyApprove && actions.length) {
    return fail('a ruling plan only carries bookkeeping movements with an approval — a rejection or a hold changes nothing on the board');
  }
  for (const a of actions) {
    if (!a || !EVENT_TYPES.has(a.type)) {
      return fail(`unknown event type "${a && a.type}" in the plan's bookkeeping movements`);
    }
    if (a.type === 'dice_rolled') {
      return fail('dice rolls are made with the roll operation — a ruling plan cannot carry a roll');
    }
  }
  let say = typeof input.say === 'string' ? input.say.trim() : '';
  if (!say && verdicts.every((v) => v.verdict === 'reject')) {
    // The single-rejection default is the historical one, word for
    // word; a phase of rejections names each player and their reason.
    say =
      verdicts.length === 1
        ? `GM: Rejected — ${verdicts[0].reason.trim()}`
        : 'GM: Rejected — ' +
          verdicts
            .map((v, i) => `${pendings[i].actor}: ${v.reason.trim()}`)
            .join('; ');
  }
  if (!say) {
    return fail(
      verdicts.every((v) => v.verdict === 'hold')
        ? 'a hold needs a "say" — the annotation telling the player what to fix'
        : 'an approval needs a "say" — the GM\'s final-say annotation'
    );
  }

  const at = input.at || Date.now();
  const snap = snapshotRuntime(runtime);
  const rollback = (error) => {
    restoreRuntimeSnapshot(runtime, snap);
    return fail(error);
  };

  const results = [];
  for (let i = 0; i < verdicts.length; i++) {
    const v = verdicts[i];
    const pending = pendings[i];
    if (v.verdict === 'approve') {
      const ap = approveTurn(runtime, { actor: input.actor, pendingId: pending.id, at });
      if (!ap.ok) {
        return rollback(
          `the ruling was NOT applied — approving ${pending.actor}'s turn ("${pending.id}") failed: ${ap.error}`
        );
      }
      results.push({
        pendingId: pending.id,
        actor: pending.actor,
        verdict: 'approve',
        approvedEntrySeq: ap.approvedEntrySeq,
        rejectedPendingId: null,
      });
    } else if (v.verdict === 'reject') {
      const rj = rejectTurn(runtime, {
        actor: input.actor,
        pendingId: pending.id,
        text: v.reason.trim(),
        at,
      });
      if (!rj.ok) {
        return rollback(
          `the ruling was NOT applied — rejecting ${pending.actor}'s turn ("${pending.id}") failed: ${rj.error}`
        );
      }
      results.push({
        pendingId: pending.id,
        actor: pending.actor,
        verdict: 'reject',
        approvedEntrySeq: null,
        rejectedPendingId: rj.rejectedPendingId,
      });
    } else {
      // hold: the pending entry itself is untouched — the say below is
      // the whole ruling for it (the player reads what to fix; the
      // turn stays pending).
      results.push({
        pendingId: pending.id,
        actor: pending.actor,
        verdict: 'hold',
        approvedEntrySeq: null,
        rejectedPendingId: null,
      });
    }
  }
  if (anyApprove) {
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      const r = appendAction(runtime, {
        type: a.type,
        actor: input.actor,
        payload: a.payload || {},
        idempotencyKey: a.key || null,
        at,
      });
      if (!r.ok) {
        return rollback(
          `the ruling was NOT applied — bookkeeping movement ${i + 1} (${a.type}) failed: ${r.error}`
        );
      }
    }
  }
  const sayRes = appendAction(runtime, {
    type: 'annotation',
    actor: input.actor,
    payload: { text: say },
    at,
  });
  if (!sayRes.ok) return rollback(`the ruling was NOT applied — the final-say annotation failed: ${sayRes.error}`);
  const et = endTurn(runtime, { actor: input.actor, at });
  if (!et.ok) return rollback(`the ruling was NOT applied — ending the GM turn failed: ${et.error}`);

  const single = verdicts.length === 1;
  const rec = {
    verdict: single ? verdicts[0].verdict : 'multi',
    pendingId: single ? verdicts[0].pendingId : null,
    verdicts: results,
    approvedEntrySeq: single ? results[0].approvedEntrySeq : null,
    rejectedPendingId: single ? results[0].rejectedPendingId : null,
    closedEntrySeq: et.closedEntrySeq,
    eventCount: runtime.state.eventCount,
  };
  if (key) runtime.idem[key] = { gmRule: rec };
  return { ok: true, duplicate: false, ...rec, state: summarize(runtime, input.actor) };
}

// gmBatch — the GM's INITIATIVE write (API operation, POST /gm-batch).
// gmRule rules on pending turns; this is its sibling for the actions a
// GM takes on its own initiative when no ruling is being made —
// opening a phase, dealing a round, a reset done outside a ruling.
// Before this operation the only verb for those was one `act`
// (POST /events) per action, so a sixteen-piece deal was sixteen
// round-trips landing seconds apart while the players watched the
// table change one piece at a time (measured live, 18 Dec 2026: ~5s
// per piece on a four-player Railroad Ink deal — the GM's prompt said
// to batch, but no batch path existed for initiative actions).
// One batch applies the whole list atomically, in the same spirit as
// gmRule: validated up front, run over a full runtime snapshot (any
// failure restores the table EXACTLY and the error says which action
// failed), STALE-GUARDED by baseEventCount, IDEMPOTENT per
// idempotencyKey. The ledger it produces is built from the same
// operations the step-by-step flow used — appendAction for each
// movement, the optional closing say, endTurn — so the entry reads
// exactly as the GM's acts always have, only folded in one instant.
// Rolls stay with the roll operation and chat with the chat operation
// (appendAction refuses both types), as everywhere else.
export function gmBatch(runtime, input = {}) {
  const key = input.idempotencyKey || null;
  if (key && runtime.idem[key] && runtime.idem[key].gmBatch) {
    const rec = runtime.idem[key].gmBatch;
    return { ok: true, duplicate: true, ...rec, state: summarize(runtime, input.actor || null) };
  }
  const cfg = runtime.config;
  if (!cfg || !cfg.gm) return fail('this table is not GM-run — initiative batches are a GM operation');
  if (!input.actor) return fail('an initiative batch needs the GM\'s username as "actor"');
  if (input.actor !== cfg.gmUsername) {
    return fail(`only the GM (${cfg.gmUsername}) can write initiative batches at this table`);
  }
  if (!Number.isInteger(input.baseEventCount)) {
    return fail('an initiative batch needs "baseEventCount" — the eventCount from the GM context read it was planned against');
  }
  if (input.baseEventCount !== runtime.state.eventCount) {
    return fail(
      `the table has moved on since the context this batch was based on ` +
        `(eventCount ${input.baseEventCount} → ${runtime.state.eventCount}) — re-read the GM context and re-plan`
    );
  }
  const actions = input.actions == null ? [] : input.actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    return fail('an initiative batch needs a non-empty "actions" list of movements');
  }
  for (const a of actions) {
    if (!a || !EVENT_TYPES.has(a.type)) {
      return fail(`unknown event type "${a && a.type}" in the batch's movements`);
    }
    if (a.type === 'dice_rolled') {
      return fail('dice rolls are made with the roll operation — a batch cannot carry a roll');
    }
    if (a.type === 'chat_posted') {
      return fail('chat is posted with the chat operation — a batch cannot carry a chat message');
    }
  }
  const say = typeof input.say === 'string' ? input.say.trim() : '';

  const at = input.at || Date.now();
  const snap = snapshotRuntime(runtime);
  const rollback = (error) => {
    restoreRuntimeSnapshot(runtime, snap);
    return fail(error);
  };

  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const r = appendAction(runtime, {
      type: a.type,
      actor: input.actor,
      payload: a.payload || {},
      idempotencyKey: a.key || null,
      at,
    });
    if (!r.ok) {
      return rollback(
        `the batch was NOT applied — movement ${i + 1} (${a.type}) failed: ${r.error}`
      );
    }
  }
  if (say) {
    const sayRes = appendAction(runtime, {
      type: 'annotation',
      actor: input.actor,
      payload: { text: say },
      at,
    });
    if (!sayRes.ok) return rollback(`the batch was NOT applied — the closing annotation failed: ${sayRes.error}`);
  }
  const et = endTurn(runtime, { actor: input.actor, at });
  if (!et.ok) return rollback(`the batch was NOT applied — ending the GM turn failed: ${et.error}`);

  const rec = {
    actionCount: actions.length + (say ? 1 : 0),
    closedEntrySeq: et.closedEntrySeq,
    eventCount: runtime.state.eventCount,
  };
  if (key) runtime.idem[key] = { gmBatch: rec };
  return { ok: true, duplicate: false, ...rec, state: summarize(runtime, input.actor) };
}

// ---------------------------------------------------------------------------
// Ledger checkpoints: deriving a before-state that is not stored
// ---------------------------------------------------------------------------

// Canonical JSON (keys sorted at every depth) — the deep-equality the
// checkpoint migration and the determinism tests compare states with.
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}

// Rebuilds the state at `index` STRICTLY from the checkpoint at the head
// of its interval (index rounded down to a multiple of
// LEDGER_CHECKPOINT_EVERY): clone that checkpoint's snapshot, then fold
// the intervening entries' actions through the ordinary apply path.
// Returns null when the checkpoint snapshot itself is absent (a table
// whose storage predates entry 0 being a checkpoint — not expected).
// The migration uses this directly so its verification cannot be
// satisfied by the very snapshot it is checking.
function rebuildFromCheckpoint(entries, index) {
  const base = index - (index % LEDGER_CHECKPOINT_EVERY);
  const snap = entries[base] && entries[base].prevState;
  if (!snap) return null;
  const state = structuredClone(snap);
  for (let i = base; i < index; i++) {
    for (const action of entries[i].actions) {
      const res = applyEvent(state, structuredClone(action), { replay: true });
      if (!res.ok) {
        throw new Error(`checkpoint rebuild failed at entry ${i} action ${action.seq}: ${res.error}`);
      }
    }
  }
  return state;
}

// The state the ledger entry at `index` opened from — what every entry's
// prevState used to store. Served from the stored snapshot when there is
// one (a checkpoint, or any entry on a table whose migration has not
// verified); otherwise rebuilt from the nearest checkpoint at or before
// the point. `index` may equal entries.length, yielding the current
// state (the state after the last entry). Reconstruction is exact
// because actions record their outcomes: spawned piece ids are enriched
// into the payload at append time, dice faces are recorded in the roll
// action, drawn cards are the recorded stack pops — replaying a recorded
// action through applyEvent lands on the recorded result, never a fresh
// random one. Server-side only: clients never call this — reads attach
// the result to the entries they serve (redactEntry).
export function stateAtEntry(runtime, index) {
  const entries = runtime.entries;
  if (!Number.isInteger(index) || index < 0 || index > entries.length) {
    throw new Error(`stateAtEntry: index ${index} out of range (ledger has ${entries.length} entries)`);
  }
  const stored = index < entries.length ? entries[index].prevState : null;
  if (stored) return structuredClone(stored);
  const rebuilt = rebuildFromCheckpoint(entries, index);
  if (rebuilt) return rebuilt;
  // Fallback for partial/legacy data: the nearest entry at or before the
  // point that still carries a snapshot, replayed forward from there.
  for (let j = Math.min(index, entries.length - 1); j >= 0; j--) {
    if (!entries[j].prevState) continue;
    const state = structuredClone(entries[j].prevState);
    for (let i = j; i < index; i++) {
      for (const action of entries[i].actions) {
        const res = applyEvent(state, structuredClone(action), { replay: true });
        if (!res.ok) {
          throw new Error(`stateAtEntry fallback failed at entry ${i} action ${action.seq}: ${res.error}`);
        }
      }
    }
    return state;
  }
  throw new Error(`stateAtEntry: no checkpoint or snapshot at or before entry ${index}`);
}

// Reverts the most recent ledger entry (the open one if there is one, else
// the last closed one): the current state becomes the state that entry
// opened from (stateAtEntry — stored on checkpoint entries, rebuilt from
// the checkpoint chain elsewhere) and the entry is dropped. This is the
// per-turn undo the before-states exist for. The table setup entry
// cannot be undone.
//
// On a GM-run table undo is the GM's alone. A GM's entries are rulings —
// approvals, annotations, pass-play markers — and an approved turn is a
// published fact of the game; if any player could revert the latest entry,
// a player could silently un-publish a ruling and resurrect the previous
// turn marker (state, ledger and marker all restore from the entry's
// prevState). Open tables keep the free behaviour: anyone may undo, as
// with every other movement there.
//
// DICE TRANSPARENCY: a roll CAN be undone like any other entry — a
// player who made a genuine mistake is not stuck with it (the faces
// revert with the entry's prevState, as for any movement). But a chance
// event must never vanish silently: undoing an entry that contains a
// dice_rolled action appends a permanent ledger note (signal
// 'roll_undone') naming the results that were reverted, so a
// roll → undo → re-roll pattern is obvious to anyone reading the log,
// GM included. On an open table a roll is a standalone entry, so
// undoing a whole turn never touches it. On a GM table a roll that
// materialised INSIDE an approved turn is part of that turn's entry
// and reverts with it — the trace note is what keeps that honest —
// while the SEALED RECORD behind it is never deleted or un-spent by
// an undo: it stays on the runtime, marked consumed, for the GM to
// see (sealRoll).
export function undoLastEntry(runtime, input = {}) {
  const cfg = runtime.config;
  if (cfg && cfg.gm) {
    if (!input.actor) {
      return fail('undo at a GM-run table needs the GM\'s username as "actor"');
    }
    if (input.actor !== cfg.gmUsername) {
      return fail(
        `only the GM (${cfg.gmUsername}) can undo at this table — GM rulings and approved turns stand unless the GM reverts them`
      );
    }
  }
  // The target is the last GAME entry — the open entry when one is
  // open, otherwise the newest closed entry that is not a chat entry.
  // Chat is never the target and never blocks undo: a message is
  // conversation, not a move, so undo steps over any chat entries
  // sitting on top of the last move and reverts that move, leaving
  // the messages in the ledger where they were said.
  let target = runtime.openEntry || null;
  if (!target) {
    for (let i = runtime.entries.length - 1; i >= 0; i--) {
      if (!entryIsChat(runtime.entries[i])) {
        target = runtime.entries[i];
        break;
      }
    }
  }
  if (!target) return fail('nothing to undo — the ledger holds nothing but chat');
  if (target === runtime.entries[0]) {
    return fail('the table setup cannot be undone');
  }
  // If the entry being reverted contains a roll, capture the trace
  // BEFORE the splice: the note's wording needs the zone's display
  // label and each die's face labels, both read from the pre-undo
  // state (the pieces and their face lists as the roll left them).
  const undoActor = input.actor || target.actor;
  const rollNotes = [];
  for (const a of target.actions) {
    if (a.type !== 'dice_rolled') continue;
    const zoneComp = runtime.state.components[a.payload.zone];
    const zoneLabel = zoneComp ? displayComponentLabel(runtime.state, zoneComp) : a.payload.zone;
    const labels = (a.payload.rolls || []).map((r) => {
      const piece = runtime.state.pieces[r.pieceId];
      return piece && isDiePiece(piece) ? dieFaceLabel(piece.faces[r.face]) : String(r.face);
    });
    rollNotes.push({
      actor: undoActor,
      text:
        `${undoActor} undid ${a.actor === undoActor ? 'their' : `${a.actor}'s`} roll ` +
        `in ${zoneLabel} — the dice had shown ${labels.join(', ')}`,
      signal: 'roll_undone',
      at: input.at || Date.now(),
    });
  }
  // The state the undone entry opened from, derived BEFORE the splice
  // (a non-checkpoint entry stores no snapshot of its own — stateAtEntry
  // rebuilds it from the nearest checkpoint).
  const targetIndex = runtime.entries.indexOf(target);
  const restored = stateAtEntry(runtime, targetIndex);
  // Chat entries trailing the target survive the undo (chat is never
  // undone). `restored` is the state the target opened from — it
  // predates those messages — and each chat fold is only the
  // eventCount bump, so the trailing messages' folds are re-applied
  // here to keep state == the fold of the surviving entries exactly.
  const trailingChat = runtime.entries.slice(targetIndex + 1).filter(entryIsChat);
  runtime.entries.splice(targetIndex, 1);
  runtime.state = restored;
  for (const e of trailingChat) {
    for (const a of e.actions) applyEvent(runtime.state, structuredClone(a));
  }
  // An entry's seq IS its index in the ledger (redactEntry rebuilds a
  // non-checkpoint entry's before-state by it, and the history numbers
  // turns by it), so the survivors past the splice point renumber to
  // their new positions, their actions' entrySeq following. (Undoing
  // the last entry — the common case — renumbers nothing.)
  for (let i = targetIndex; i < runtime.entries.length; i++) {
    const e = runtime.entries[i];
    if (e.seq !== i) {
      e.seq = i;
      for (const a of e.actions) a.entrySeq = i;
    }
  }
  runtime.openEntry = null;
  runtime.nextActionSeq = runtime.entries.reduce((n, e) => n + e.actions.length, 0);
  // Rebuild the idempotency map from the surviving actions (end_turn records
  // are dropped — re-ending a turn after an undo is a fresh operation).
  // Pending entries (GM tables) are not undoable and keep their records.
  runtime.idem = {};
  for (const e of runtime.entries) {
    for (const a of e.actions) {
      if (a.key != null) runtime.idem[a.key] = { actionSeq: a.seq, entrySeq: e.seq };
    }
  }
  for (const p of runtime.pending || []) {
    p.actions.forEach((a, i) => {
      if (a.key != null) runtime.idem[a.key] = { pendingId: p.id, actionIndex: i };
    });
  }
  // Sealed rolls are not ledger entries — undo never reverts or
  // deletes them — so their idempotency records survive the rebuild:
  // a retried seal request still returns its original record.
  for (const r of runtime.sealedRolls || []) {
    if (r.key != null) runtime.idem[r.key] = { sealedRollId: r.rollId };
  }
  // The transparency trace: one permanent note per reverted roll,
  // appended AFTER the undo lands (it opens from the post-undo state, so
  // the replay chain stays exact). The note is an ordinary
  // annotation entry — visible in every ledger read, the GM
  // connector's included — and annotation-only, so playback skips it.
  for (const note of rollNotes) appendLedgerNote(runtime, note);
  return { ok: true, revertedEntrySeq: target.seq };
}

// Folds one entry's actions over its before-state, returning the state
// that entry produced. The GM/verifier's basic check: for the final entry
// this must reproduce the table's stored current state exactly, and for
// any other entry it must reproduce the state the NEXT entry opened from
// (stateAtEntry of the next index). The base defaults to the entry's own
// stored prevState — present on checkpoint entries and on entries the
// server served (redactEntry attaches the reconstruction) — and a caller
// holding a bare stored entry passes stateAtEntry(runtime, entry.seq)
// explicitly.
export function replayEntry(entry, baseState) {
  const state = structuredClone(baseState !== undefined ? baseState : entry.prevState);
  for (const action of entry.actions) {
    const res = applyEvent(state, structuredClone(action), { replay: true });
    if (!res.ok) {
      throw new Error(`replay of entry ${entry.seq} failed at action ${action.seq}: ${res.error}`);
    }
  }
  return state;
}

// Rebuilds current state by folding every entry in a ledger from empty
// state. Provided for importing/verifying a table from its ledger alone —
// it is NOT how state is read in normal operation (the stored current state
// is), and entry boundaries after end_turn calls may regroup, though the
// resulting state is identical.
export function foldLog(setup, tableId, entries) {
  const runtime = {
    setup,
    config: normaliseConfig({ views: setup.views, split: setup.split, canvasColor: setup.canvasColor, canvasImage: setup.canvasImage }),
    state: createEmptyState(setup, tableId),
    entries: [],
    openEntry: null,
    pending: [],
    nextPendingSeq: 1,
    pendingVersion: 0,
    sealedRolls: [],
    nextSealedRollSeq: 1,
    idem: {},
    nextActionSeq: 0,
  };
  for (const entry of entries) {
    for (const action of entry.actions) {
      if (action.type === 'chat_posted') {
        // Chat rebuilds through the chat operation, exactly like a
        // roll rebuilds through the roll operation: appendAction
        // refuses the type (a message is never part of a turn), and
        // postChat reproduces the standalone entry the message was
        // recorded as, entry boundary intact.
        const cr = postChat(runtime, {
          actor: action.actor,
          text: action.payload && action.payload.text,
          idempotencyKey: action.key,
          at: action.at,
        });
        if (!cr.ok) {
          throw new Error(`fold failed at action ${action.seq}: ${cr.error}`);
        }
        continue;
      }
      if (action.type === 'dice_rolled') {
        // A roll was a standalone entry with server-generated results;
        // appendAction refuses the type (by design — clients must
        // never post one), so the fold records it through the roll
        // helper with its RECORDED results — no new randomness.
        const rr = appendRoll(runtime, {
          actor: action.actor,
          zone: action.payload.zone,
          rolls: action.payload.rolls,
          key: action.key,
          at: action.at,
        });
        if (!rr.ok) throw new Error(`fold failed at action ${action.seq}: ${rr.error}`);
        continue;
      }
      const r = appendAction(runtime, {
        type: action.type,
        actor: action.actor,
        payload: action.payload,
        at: action.at,
        idempotencyKey: action.key,
      }, { replay: true });
      if (!r.ok) throw new Error(`fold failed at action ${action.seq}: ${r.error}`);
    }
    if (runtime.openEntry && !entry.open) {
      closeEntry(runtime, runtime.openEntry, entry.closedBy, entry.closedAt || Date.now());
    }
  }
  return runtime;
}

// ---------------------------------------------------------------------------
// Read models — light reshapings of stored data, never folds of the ledger
// ---------------------------------------------------------------------------

// The pending entries a given reader may see: their own, plus every
// pending/rejected entry if the reader is the table's GM. Everyone else —
// including anonymous reads — sees none: pending turns and their effects
// are not part of the public table until approved.
export function visiblePending(runtime, asUser = null) {
  if (!asUser) return [];
  const cfg = runtime.config || {};
  return (runtime.pending || []).filter(
    (p) => p.actor === asUser || (cfg.gm && asUser === cfg.gmUsername)
  );
}

// The sealed rolls a given reader may see (see sealRoll): the roller
// sees their OWN records; the table's GM sees them ALL (counting
// rolls toward a game's limit and ruling consistently depends on it);
// everyone else — the other players, anonymous readers — sees
// NOTHING, and the summary omits the field entirely for them, so not
// even a count leaks. Open tables have no sealed rolls and never
// carry the field. The records are the server's own objects; reads
// clone nothing because no read path mutates them (consumption is
// submitTurnBatch's write, not a read's).
export function visibleSealedRolls(runtime, asUser = null) {
  const cfg = runtime.config || {};
  if (!cfg.gm || !asUser) return undefined;
  const all = runtime.sealedRolls || [];
  if (asUser === cfg.gmUsername) return all;
  return all.filter((r) => r.actor === asUser);
}

// How many submitted turns are waiting on the GM's ruling right now —
// a bare count over ALL pending entries, independent of who is asking.
// The pending LIST in a summary is filtered per viewer (visiblePending
// above: a player must never see another player's unapproved turn),
// but the COUNT is public table bookkeeping — it is what the tables
// directory reports ("N waiting on the GM"). Deriving the count from
// the filtered list read 0 for everyone but the GM while a turn
// genuinely waited (found live 15 Dec 2026: t-e430e4a2's directory row
// said 0 with a submitted turn awaiting approval). Awaiting means the
// same thing the submission gates mean: status 'pending' and closed
// (submitted whole, not still being drafted).
export function pendingTurnCount(runtime) {
  return (runtime.pending || []).filter((p) => p.status === 'pending' && !p.open).length;
}

// ---------------------------------------------------------------------------
// Simultaneous phases — the awaiting set (Tyler, 15 Dec 2026)
// ---------------------------------------------------------------------------
// Rounds don't always alternate one player then the other: in a
// simultaneous phase (Ninety-nine's bidding is the motivating case)
// EVERY player in a set acts at the same time, in secret, in any
// order. The generalisation is small and the engine learns NOTHING
// game-specific:
//
//   - The GM DECLARES the phase with an ordinary marker_set movement:
//     markers.awaiting = ["Tyler", "Matt"] — the usernames still to
//     act. The marker is data, set and cleared by the GM exactly like
//     current_turn (in a ruling plan's bookkeeping, typically), and
//     what a phase MEANS is the brief's business, never the engine's.
//   - Who still owes a submission is DERIVED, never stored: the
//     declared set minus the players holding a submitted (closed,
//     still-pending) turn. A submission "crosses its player off" by
//     existing; an approval or rejection un-crosses them the same
//     derived way (a rejected phase turn can simply be resubmitted),
//     and the GM manages the set itself from there — approve the
//     phase and clear or re-set the marker in the same plan, exactly
//     as the GM manages current_turn today.
//   - While a phase is declared, the submission gates change (see
//     submitTurnBatch): ONLY a declared player who has not yet
//     submitted may submit — other phase members' waiting turns do
//     NOT block them (that is the whole point), and the current_turn
//     marker is not consulted.
//   - PHASE LOCK: when the derived remainder is empty — every
//     expected submission is in — the ONLY writes that can land are
//     the GM's (the ruling plan above all). Player submissions are
//     refused (everyone in the set has one in; everyone else was
//     never in it) and even a player's sealed rolls are refused, so
//     nothing can move in the gap between "everyone has submitted"
//     and "the GM has ruled".
//
// A declared set is an array of usernames; anything else in the
// marker (absent, null, a non-array, an empty array) means NO phase
// is active and every flow behaves exactly as it did before phases
// existed. Duplicate names collapse; order is the declaration's.

// The declared awaiting set for a state: an array of usernames, or
// null when no phase is active.
export function declaredAwaiting(state) {
  const raw = state && state.markers ? state.markers.awaiting : null;
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const name of raw) {
    if (typeof name === 'string' && name && !out.includes(name)) out.push(name);
  }
  return out.length ? out : null;
}

// The phase's live shape: who was declared, who has submitted, who
// is still to act, and whether the phase is complete (locked). Null
// when no phase is active.
export function awaitingStatus(runtime) {
  const declared = declaredAwaiting(runtime.state);
  if (!declared) return null;
  const submitted = [];
  for (const p of runtime.pending || []) {
    if (
      p.status === 'pending' &&
      !p.open &&
      declared.includes(p.actor) &&
      !submitted.includes(p.actor)
    ) {
      submitted.push(p.actor);
    }
  }
  const remaining = declared.filter((n) => !submitted.includes(n));
  return { declared, submitted, remaining, locked: remaining.length === 0 };
}

// The state summary the front end renders from: the stored current state,
// plus ledger bookkeeping (entry count, which entry is open). `asUser` is
// the requesting username: on a GM table the summary also carries the table
// config (GM mode, GM username, the game brief) and the pending entries
// visible to that reader (see visiblePending). Pending effects are never
// in the public state. When the table declares private areas, the pieces
// and pending entries are redacted for this reader (see above) — every
// other part of the summary is the same for everyone.
// ---------------------------------------------------------------------------
// Private player areas — per-viewer redaction of the read models
// ---------------------------------------------------------------------------
// A zone component may declare `private: '<seatId>'` (config data, like
// `holds`): the area belongs to that seat, and what sits in it is hidden
// information. The designation is not fixed at setup: the
// zone_privacy_set movement changes it at runtime (a dummy's hand dealt
// face down and flipped face up after the bidding; a player's hand
// flipped public as a revelation). THE RULE, on every read: redaction
// follows the zone's CURRENT designation — for the live state and for
// historical ledger/pending entries alike. The helpers below have
// always read the designations from the current state (privateAreas is
// never read from a snapshot), so a flip applies to history the moment
// it lands: flipping a zone public makes its recorded past readable
// too (the cards are known now — a reveal means a reveal), and
// flipping one private re-hides that past. Snapshots still carry the
// designation as it stood when they were taken — that field is part of
// the recorded state — but it never governs what a reader may see;
// only the current designation does. Every read personalised by reader (?as=) redacts through
// the helpers below: pieces inside a private area are returned IN FULL
// only to (a) the player holding that seat and (b) the table's GM.
// Every other reader — including anonymous — receives a stub carrying
// only the piece's id, kind, origin supply and location, flagged
// `hidden`, with NO prototype data (no label, rank, bonus, cost, ...).
// The count is preserved: you can see how many cards are in a hand,
// never what they are. The stored state is never touched — redaction
// builds per-reader copies at read time, here in the engine, so every
// read path (state, ledger, events feed, pending turns; both servers
// and the GM connector) redacts identically.

// The private areas declared in a state: zoneId -> owning seatId.
export function privateAreas(state) {
  const areas = new Map();
  for (const comp of Object.values((state && state.components) || {})) {
    if (comp.kind === 'zone' && typeof comp.private === 'string' && comp.private) {
      areas.set(comp.id, comp.private);
    }
  }
  return areas;
}

// May this reader see the contents of the area owned by `seatId`?
// (Seat holders are read from `state` — the current state by default,
// or the snapshot a historical read belongs to.)
function canSeeIn(runtime, asUser, seatId, state) {
  if (!asUser) return false;
  const cfg = runtime.config || {};
  if (cfg.gm && asUser === cfg.gmUsername) return true;
  const seat = (state.seats || {})[seatId];
  return !!seat && seat.username === asUser;
}
export function canSeePrivateArea(runtime, asUser, seatId) {
  return canSeeIn(runtime, asUser, seatId, runtime.state);
}

function pieceHiddenFrom(runtime, asUser, piece, areas, state) {
  if (!piece || !piece.location) return false;
  const seatId = areas.get(piece.location.component);
  if (seatId == null) return false;
  return !canSeeIn(runtime, asUser, seatId, state);
}

// The face-down placeholder a hidden piece is replaced by. It carries
// NO prototype data — nothing about what the piece is.
export function hiddenStub(piece) {
  return {
    id: piece.id,
    kind: piece.kind || null,
    label: 'Face-down card',
    hidden: true,
    fromSupply: piece.fromSupply || null,
    location: piece.location,
  };
}

// A pieces map with every piece hidden from this reader stubbed. Which
// zones are private is read from the CURRENT state — the designation
// rule above: a zone_privacy_set flip re-governs even a history
// snapshot taken before the components existed (the setup entry's
// prevState) — while piece locations and seat holders are read from
// `state`, the snapshot the pieces belong to. Returns the input
// unchanged when nothing needs hiding.
export function redactPieces(runtime, pieces, asUser, state = runtime.state) {
  const areas = privateAreas(runtime.state);
  if (!areas.size) return pieces;
  let out = null;
  for (const [id, piece] of Object.entries(pieces || {})) {
    if (pieceHiddenFrom(runtime, asUser, piece, areas, state)) {
      if (!out) out = { ...pieces };
      out[id] = hiddenStub(piece);
    }
  }
  return out || pieces;
}

const HIDDEN_ACTION_TEXT = {
  piece_spawned: (a) => `${a.actor} spawned a face-down card`,
  piece_moved: (a) => `${a.actor} moved a face-down card`,
  piece_removed: (a) => `${a.actor} removed a face-down card`,
};

function readerIsGM(runtime, asUser) {
  const cfg = runtime.config || {};
  return !!asUser && !!cfg.gm && asUser === cfg.gmUsername;
}

// A stack supply's `pieces` are undealt prototypes — secret in any game
// where the stack feeds private areas (the setup entry's deck payload
// plus the known deal order would otherwise reveal every hand). In
// HISTORICAL payloads (ledger/pending actions and snapshots) the stack
// is stubbed for everyone but the GM: count and kinds survive, faces
// do not. The LIVE state's stack is not redacted — the client's local
// fold deals from it, and on a dealt-out table (Ninety-nine) it is
// empty anyway.
function redactStackProtos(protos) {
  return protos.map((p) => ({ kind: (p && p.kind) || null, label: 'Face-down card' }));
}
function redactComponentStacks(components, runtime, asUser) {
  if (readerIsGM(runtime, asUser)) return components;
  let out = null;
  for (const [id, comp] of Object.entries(components || {})) {
    if (comp && comp.kind === 'supply' && Array.isArray(comp.pieces) && comp.pieces.length) {
      if (!out) out = { ...components };
      out[id] = { ...comp, pieces: redactStackProtos(comp.pieces) };
    }
  }
  return out || components;
}

// One ledger/feed action, scrubbed if it identifies a piece this reader
// may not see: a piece sitting in a private area (located via `state`),
// a movement INTO a private area, or a direct-prototype spawn into one.
// The scrubbed action keeps its structure (seq, type, actor, locations)
// but its text is generic and any inline prototype is stubbed. Actions
// that touch only public information pass through untouched. (A card
// moved OUT of a private area into the open is scrubbed too — the card
// itself is visible where it landed, but the log does not name which
// hidden card it was. Conservative by design.)
export function redactAction(runtime, action, asUser, state = runtime.state) {
  if (!action) return action;
  // A stack supply's setup payload carries its whole stack (see
  // redactComponentStacks) — stub it for non-GM readers regardless of
  // whether the table has private areas.
  if (action.type === 'component_added' && !readerIsGM(runtime, asUser)) {
    const comp = (action.payload || {}).component;
    if (comp && comp.kind === 'supply' && Array.isArray(comp.pieces) && comp.pieces.length) {
      return {
        ...action,
        payload: { ...action.payload, component: { ...comp, pieces: redactStackProtos(comp.pieces) } },
      };
    }
  }
  const areas = privateAreas(runtime.state);
  if (!areas.size) return action;
  const payload = action.payload || {};
  if (action.type === 'dice_rolled') {
    // A roll names its zone and every result — for dice sitting in a
    // private area the reader may not see, the results are exactly the
    // hidden information, so the whole outcome is scrubbed (the fact
    // that a roll happened, and in which area, is all that survives).
    // A dump roll is scrubbed the same way when the dice LAND in a
    // private area the reader may not see: the faces showing there
    // are hidden information too.
    const zoneSeat = payload.zone ? areas.get(payload.zone) : null;
    const destSeat = payload.rollsInto ? areas.get(payload.rollsInto) : null;
    if (
      (zoneSeat != null && !canSeeIn(runtime, asUser, zoneSeat, state)) ||
      (destSeat != null && !canSeeIn(runtime, asUser, destSeat, state))
    ) {
      return {
        ...action,
        payload: {
          zone: payload.zone,
          ...(payload.rollsInto ? { rollsInto: payload.rollsInto } : {}),
        },
        text: `${action.actor} rolled dice in a private area`,
      };
    }
    return action;
  }
  const destSeat = payload.to ? areas.get(payload.to.component) : null;
  const destHidden = destSeat != null && !canSeeIn(runtime, asUser, destSeat, state);
  const piece = payload.pieceId ? (state.pieces || {})[payload.pieceId] : null;
  const pieceHidden = piece ? pieceHiddenFrom(runtime, asUser, piece, areas, state) : false;
  const protoHidden = !!payload.piece && destHidden;
  if (!destHidden && !pieceHidden && !protoHidden) return action;
  const out = { ...action, payload: { ...payload } };
  if (out.payload.piece) {
    out.payload.piece = { label: 'Face-down card', kind: out.payload.piece.kind || null };
  }
  const makeText = HIDDEN_ACTION_TEXT[action.type];
  if (makeText) out.text = makeText(action);
  return out;
}

// One ledger or pending entry, redacted for a reader: its prevState
// snapshot's pieces stubbed, its actions scrubbed. A ledger entry that
// stores no snapshot (a non-checkpoint entry) is first served with its
// reconstructed before-state attached. Returns the input unchanged when
// nothing needs hiding or attaching; never mutates the stored entry.
export function redactEntry(runtime, entry, asUser) {
  if (!entry) return entry;
  let served = entry;
  if (!entry.prevState && Number.isInteger(entry.seq)) {
    // Checkpointing: a non-checkpoint entry stores no snapshot of its
    // own — attach the reconstruction (stateAtEntry) so the served shape
    // is the one readers have always had: every served entry carries its
    // before-state (playback frames, the GM connector, API clients).
    // The stored entry is never mutated; the copy is what gets served.
    served = { ...entry, prevState: stateAtEntry(runtime, entry.seq) };
  }
  if (!served.prevState) return entry;
  const pieces = redactPieces(runtime, served.prevState.pieces, asUser, served.prevState);
  const components = redactComponentStacks(served.prevState.components, runtime, asUser);
  const actions = (served.actions || []).map((a) => redactAction(runtime, a, asUser, served.prevState));
  if (pieces === served.prevState.pieces && components === served.prevState.components &&
    actions.every((a, i) => a === served.actions[i])) {
    return served;
  }
  return { ...served, prevState: { ...served.prevState, pieces, components }, actions };
}

export function redactEntries(runtime, entries, asUser) {
  return (entries || []).map((e) => redactEntry(runtime, e, asUser));
}

// Pending entries redact exactly like ledger entries (same shape); the
// caller filters visibility first (visiblePending) — this hides the
// CONTENTS of other players' areas inside a visible entry's snapshot
// and actions.
export function redactPending(runtime, pending, asUser) {
  return (pending || []).map((p) => redactEntry(runtime, p, asUser));
}

export function summarize(runtime, asUser = null) {
  const state = runtime.state;
  const open = runtime.openEntry;
  const cfg = runtime.config || { gm: false, gmUsername: null, brief: null };
  // The table's most recent activity (latest ledger or pending action
  // time) — the directory sorts tables by it, so "in progress" reads as
  // most-recent-first.
  let lastActivityAt = null;
  const lastEntry = runtime.entries[runtime.entries.length - 1];
  if (lastEntry) {
    const a = lastEntry.actions[lastEntry.actions.length - 1];
    lastActivityAt = a ? a.at : lastEntry.openedAt;
  }
  for (const p of runtime.pending || []) {
    for (const a of p.actions) {
      if (lastActivityAt == null || a.at > lastActivityAt) lastActivityAt = a.at;
    }
  }
  const sealed = visibleSealedRolls(runtime, asUser);
  return {
    tableId: state.tableId,
    setupId: state.setupId,
    setupName: state.setupName,
    seats: Object.values(state.seats),
    components: Object.values(state.components),
    pieces: redactPieces(runtime, state.pieces, asUser),
    markers: state.markers,
    // The declared table lifecycle (18 Dec 2026): readyToStart is the
    // Start press's marker; started is EVER started — derived from
    // the ledger, so a game whose ending ruling cleared current_turn
    // still reads as started, never as a fresh table; finished is
    // the winner marker being set. Public facts like the pending
    // count: the stamp (and through it the GM manager's backfill)
    // reads them from here.
    readyToStart: state.markers != null && state.markers.ready_to_start != null,
    started: gameEverStarted(runtime.entries),
    finished: state.markers != null && state.markers.winner != null,
    eventCount: state.eventCount,
    pieceSeq: state.pieceSeq,
    gmMode: !!cfg.gm,
    gmUsername: cfg.gm ? cfg.gmUsername : null,
    brief: cfg.gm ? cfg.brief : null,
    // Canvas views + the split layout, when the table's setup declared
    // them (snapshotted into the config at creation): rendering data
    // for the client only. Absent entirely when undeclared, so an
    // existing table's state read is byte-identical to before.
    ...(cfg.views ? { views: cfg.views } : {}),
    ...(cfg.split ? { split: cfg.split } : {}),
    // The setup's declared canvas colour, snapshotted at creation;
    // absent entirely when undeclared, like views/split above.
    ...(cfg.canvasColor ? { canvasColor: cfg.canvasColor } : {}),
    // The setup's declared canvas image (the mat), same rule.
    ...(cfg.canvasImage ? { canvasImage: cfg.canvasImage } : {}),
    // Editor play-mode previews carry the mark (see normaliseConfig);
    // absent on every ordinary table.
    ...(cfg.preview ? { preview: true } : {}),
    lastActivityAt,
    pending: redactPending(runtime, visiblePending(runtime, asUser), asUser),
    pendingCount: pendingTurnCount(runtime),
    // The simultaneous-phase shape (see awaitingStatus): who the GM
    // declared, who has submitted, who is still to act, and whether
    // the phase is complete. Null when no phase is active. Public
    // bookkeeping like the pending count — usernames only, never the
    // contents of anyone's turn.
    awaiting: awaitingStatus(runtime),
    // Present ONLY for a reader entitled to see them (the roller, the
    // GM) — see visibleSealedRolls. Absent otherwise, by design.
    ...(sealed !== undefined ? { sealedRolls: sealed } : {}),
    ledger: {
      entryCount: runtime.entries.length,
      actionCount: runtime.nextActionSeq,
      openEntry: open
        ? { seq: open.seq, actor: open.actor, actionCount: open.actions.length }
        : null,
    },
  };
}

// All actions in the ledger, flattened in seq order (each carries its
// entrySeq). Backs the "actions since N" polling feed.
export function allActions(runtime) {
  return runtime.entries.flatMap((e) => e.actions);
}

// The table STAMP: the public-metadata projection of a summary that the
// Worker keeps in D1 (table_stamps) so the hot read paths — the tables
// directory and the client's no-change poll — can be answered without
// waking the table's Durable Object. It carries ONLY what the directory
// already publishes (setup, GM facts, seated usernames, whose turn it
// is, the open entry's shape, counts, activity time) plus the two
// version counters a poll compares against (eventCount, pendingVersion).
// NO state, NO pieces: a stamp is safe to serve to anyone, and
// per-viewer redaction stays in the object, which remains the only
// source of state. Built from a summary so every writer (the object
// itself after a mutation, the Worker repairing from a read) produces
// the identical shape.
export function stampFromSummary(summary, pendingVersion) {
  const players = (summary.seats || []).filter((x) => x.username).map((x) => x.username);
  return {
    tableId: summary.tableId,
    setupId: summary.setupId,
    setupName: summary.setupName,
    gmMode: !!summary.gmMode,
    gmUsername: summary.gmUsername || null,
    players,
    playerCount: players.length,
    currentTurn: summary.markers ? (summary.markers.current_turn ?? null) : null,
    // The declared lifecycle, carried so a stamp-derived reader (the
    // GM manager's backfill above all) judges a table by the same
    // ever-started / finished / ready facts the object itself uses —
    // never by whether a turn marker happens to be set right now.
    started: !!summary.started,
    finished: !!summary.finished,
    readyToStart: !!summary.readyToStart,
    // The phase's still-to-act list (public usernames, like
    // currentTurn) — an empty list means a declared phase whose
    // submissions are all in; null means no phase is active.
    awaiting: summary.awaiting ? [...summary.awaiting.remaining] : null,
    openEntry: summary.ledger ? summary.ledger.openEntry : null,
    pendingCount: summary.pendingCount || 0,
    pendingVersion: pendingVersion || 0,
    eventCount: summary.eventCount || 0,
    lastActivityAt: summary.lastActivityAt ?? null,
  };
}

// The incremental ledger read behind GET /ledger?since=<actionSeq>: only
// the entries that changed since the reader's action watermark — those
// holding an action with seq > since — plus ALWAYS the final entry. The
// final entry is the only one that can change without gaining an action:
// end_turn closes it in place, and while it is open it is the entry still
// growing. Every earlier entry is immutable once closed (undo rewrites
// history wholesale, which readers detect as an action-seq regression and
// answer with a full fetch). A null since means "no watermark": the full
// ledger, exactly as the plain read has always returned.
export function ledgerEntriesSince(runtime, since) {
  const all = runtime.entries;
  if (since == null || !all.length) return all;
  const out = all.filter((e) => e.actions.some((a) => a.seq > since));
  const last = all[all.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}
