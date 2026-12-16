// Board Game Sandbox — ghost pieces for pending GM turns (pure, testable).
//
// On a GM-run table a player's movements collect into a PENDING turn that
// does not touch the public state until the GM approves it. That made the
// player's own moves invisible on the board — including to the player who
// made them, who then tapped repeatedly thinking nothing had registered.
//
// This module computes what the board WOULD look like for the viewer if
// their visible pending turn(s) landed: it folds ONLY the generic piece
// actions (piece_spawned / piece_moved / piece_removed) of each pending
// entry over that entry's own prevState snapshot (the same fold the engine
// performs in shared/engine.js replayEntry/appendPendingAction — the
// browser cannot import the shared engine, so the piece-only fold is
// mirrored here), then diffs the result against the CURRENT public pieces.
//
// It is deliberately generic: no game logic, no component/game specifics —
// any piece action in any pending entry produces ghosts. Non-piece actions
// (counters, markers, annotations, seat claims) have no board piece to
// ghost and are ignored.
//
// Pure functions only — no DOM, no fetch — so test/ghost.test.js can
// exercise them under Node.
//
// One caller note (16 Dec 2026): the table page no longer sends the
// viewer's OWN submitted turns here — app.js folds those into the
// rendered state itself (optimistic.js foldOwnPendingTurns, at Tyler's
// request: own submitted moves show as final state, not ghosts). This
// module still serves open entries, own entries that no longer fold
// cleanly, and the GM's view of other players' pending turns.

// Fold one pending entry's piece actions over its prevState pieces.
// Returns a NEW pieces map (pieceId -> piece); inputs are not mutated.
// Unknown pieces / malformed actions are skipped, never thrown — a ghost
// preview must never break board rendering.
export function foldPendingPieces(prevState, actions) {
  const pieces = {};
  for (const [id, p] of Object.entries((prevState && prevState.pieces) || {})) {
    pieces[id] = { ...p, location: p.location ? { ...p.location } : p.location };
  }
  const components = (prevState && prevState.components) || {};
  // Stack supplies (decks) deal distinct prototypes in order; simulate the
  // stack locally so a pending draw ghosts the card it would actually deal.
  const stacks = {};
  for (const [id, c] of Object.entries(components)) {
    if (c && Array.isArray(c.pieces)) stacks[id] = [...c.pieces];
  }
  for (const action of actions || []) {
    const payload = action.payload || {};
    if (action.type === 'piece_spawned') {
      // The engine enriches a spawn with the resolved pieceId; the piece
      // prototype comes from the supply (in prevState) or the payload.
      let proto = null;
      let fromSupply = null;
      if (payload.fromSupply) {
        const sup = components[payload.fromSupply];
        if (sup && stacks[payload.fromSupply] && stacks[payload.fromSupply].length > 0) {
          proto = stacks[payload.fromSupply][stacks[payload.fromSupply].length - 1];
          stacks[payload.fromSupply].pop();
          fromSupply = sup.id || payload.fromSupply;
        } else if (sup && sup.piece) {
          proto = sup.piece;
          fromSupply = sup.id || payload.fromSupply;
        }
      } else if (payload.piece && payload.piece.label) {
        proto = payload.piece;
      }
      // A spawn INTO a supply is absorbed as stock — the engine creates
      // no piece, so there is nothing to ghost (the pool's stock is
      // component state, not a piece). The stack pop above still stands:
      // the engine drew the prototype too.
      const destComp = payload.to && payload.to.component ? components[payload.to.component] : null;
      if (destComp && destComp.kind === 'supply') continue;
      if (!proto || !payload.pieceId || !payload.to) continue;
      pieces[payload.pieceId] = {
        ...proto,
        id: payload.pieceId,
        label: proto.label,
        kind: proto.kind || null,
        fromSupply,
        location: { ...payload.to },
      };
    } else if (action.type === 'piece_moved') {
      const piece = pieces[payload.pieceId];
      if (piece && payload.to) piece.location = { ...payload.to };
    } else if (action.type === 'piece_removed') {
      const piece = pieces[payload.pieceId];
      if (piece) {
        // The piece joins a stack as stock: its named destination when
        // the removal carries one, else the supply it came from.
        const stackId = payload.toSupply && stacks[payload.toSupply]
          ? payload.toSupply
          : piece.fromSupply && stacks[piece.fromSupply] ? piece.fromSupply : null;
        if (stackId) {
          const { id, fromSupply, location, ...proto } = piece;
          stacks[stackId].push(proto);
        }
      }
      delete pieces[payload.pieceId];
    }
    // Every other generic action type has no piece to ghost.
  }
  return pieces;
}

function sameLocation(a, b) {
  if (!a || !b) return a === b;
  return a.component === b.component && a.cell === b.cell && a.x === b.x && a.y === b.y;
}

// Compute the ghost pieces a viewer should see.
//
//   publicPieces   — summary.pieces (the public state's piece map)
//   pendingEntries — the pending entries VISIBLE to this viewer (the server
//                    already filters these: own entries, or all of them for
//                    the GM — see engine visiblePending)
//   viewer         — the viewer's username
//
// Only entries with status 'pending' ghost (draft/open or submitted/
// waiting). Rejected entries never land, so they get no ghosts.
//
// Returns:
//   ghosts  — [{ piece, kind: 'spawned'|'moved', actor, own }]
//             pieces to draw translucent at their pending location:
//             newly spawned, or public pieces at a different location.
//   removed — [{ piece, actor, own }]
//             public pieces the pending turn takes away from their
//             public location — removed outright, or moved elsewhere:
//             draw a faded, struck-through marker at their public
//             location (the "taken from here" cross). The render
//             draws this marker IN PLACE OF the solid public piece,
//             never alongside it, so the piece shows exactly once at
//             its origin: ghosted, with the cross on it.
// `own` is true when the entry's actor is the viewer; a GM viewing another
// player's pending turn gets own:false (rendered in a different tint).
export function computeGhosts(publicPieces, pendingEntries, viewer) {
  const ghosts = [];
  const removed = [];
  const pub = publicPieces || {};
  for (const entry of pendingEntries || []) {
    if (!entry || entry.status !== 'pending') continue;
    const own = !!viewer && entry.actor === viewer;
    const folded = foldPendingPieces(entry.prevState, entry.actions);
    for (const piece of Object.values(folded)) {
      const current = pub[piece.id];
      if (!current) {
        ghosts.push({ piece, kind: 'spawned', actor: entry.actor, own });
      } else if (!sameLocation(current.location, piece.location)) {
        ghosts.push({ piece, kind: 'moved', actor: entry.actor, own });
        // A moved piece leaves a marker at its origin too: the piece
        // publicly sitting there has been taken from here by this
        // turn, so it renders as the crossed ghost — the moved piece
        // itself, ghosted — not solid next to a new ghost elsewhere.
        if (!removed.some((r) => r.piece.id === piece.id)) {
          removed.push({ piece: current, actor: entry.actor, own });
        }
      }
    }
    for (const piece of Object.values(pub)) {
      // Only pieces that existed in this entry's prevState can have been
      // removed by it (a piece spawned publicly after the turn opened is
      // not this turn's to remove).
      if (entry.prevState && entry.prevState.pieces && entry.prevState.pieces[piece.id] && !folded[piece.id]) {
        removed.push({ piece, actor: entry.actor, own });
      }
    }
  }
  return { ghosts, removed };
}

// Convenience for the common case: the viewer's OWN pending ghosts only.
export function computeOwnGhosts(publicPieces, pendingEntries, viewer) {
  if (!viewer) return { ghosts: [], removed: [] };
  return computeGhosts(
    publicPieces,
    (pendingEntries || []).filter((p) => p && p.actor === viewer),
    viewer
  );
}
