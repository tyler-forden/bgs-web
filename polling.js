// Board Game Sandbox — polling cadence + incremental ledger merge.
//
// Pure functions, no DOM and no fetching: app.js feeds them the viewer's
// current situation and the ledger pages it downloads. Kept separate so
// the rules are unit-testable (test/polling.test.js).
//
// THE CADENCE RULE (Tyler, 14 Dec 2026): poll fast only when you are
// actually waiting on someone else. On a GM table, play is turn-based and
// a player's movements stay invisible to everyone else until the GM
// approves them — so while it is YOUR turn, the public table essentially
// cannot change under you, and a 3s poll is pure waste (battery, data,
// and a full re-render churn). The slow poll is just a safety net. In
// async/simultaneous play the same shape holds: you only ever see other
// players' actions once the GM syncs them, which is exactly the moment
// you stop being the one to move. Open tables stay fast — there, anyone
// really can move anything at any time.

export const FAST_POLL_MS = 3000;
export const SLOW_POLL_MS = 30000;

// view = {
//   gmMode,          // is this a GM-run table?
//   gmUsername,      // the GM's username (GM tables)
//   username,        // the viewer's username ('' if none committed)
//   currentTurn,     // markers.current_turn, opaque — may be undefined
//   awaitingApproval // the viewer has a SUBMITTED turn waiting on the GM
// }
export function pollIntervalMs(view) {
  if (!view || !view.gmMode) return FAST_POLL_MS; // open table: anyone can move anytime
  if (!view.username) return FAST_POLL_MS; // anonymous reader: no situation to derive
  if (view.username === view.gmUsername) return FAST_POLL_MS; // the GM waits on submissions
  if (view.awaitingApproval) return FAST_POLL_MS; // I wait on the GM's ruling
  if (view.currentTurn === view.username) return SLOW_POLL_MS; // my turn: nothing public can change under me
  return FAST_POLL_MS; // someone else's turn: I am waiting on them (and the GM)
}

// A pending entry is a turn the viewer is still DRAFTING while it is open,
// and a SUBMITTED turn awaiting the GM's ruling once it is closed. Only
// the submitted kind means "I am waiting on someone else".
export function hasSubmittedTurnAwaiting(pendingEntries, username) {
  if (!username || !Array.isArray(pendingEntries)) return false;
  return pendingEntries.some(
    (p) => p && p.actor === username && p.status === 'pending' && !p.open
  );
}

// End-turn signals on open tables (Tyler, 14 Dec 2026): ending a turn at
// a freeform table is a SOCIAL signal, not a gate — the player records an
// annotation action flagged payload.signal === 'end_turn' ("Tyler ended
// their turn") in the ledger, and the other players get a toast. Which
// of the actions a poll just downloaded deserve a toast is a pure
// question over the events feed, answered here:
//   - GM tables never toast (there, end-turn means submission or a
//     ruling step — the pending panel already announces those);
//   - the catch-up page on page load (since < 0) never toasts — those
//     signals predate the viewer's arrival, they are not news;
//   - my own signals never toast for me;
//   - ordinary annotations (no signal flag) and movements never toast.
// Returns the toast texts, in feed order.
export function endTurnToasts(events, view) {
  if (!view || view.gmMode) return [];
  const since = view.since;
  if (since == null || since < 0) return [];
  const out = [];
  for (const a of events || []) {
    if (!a || a.seq == null || a.seq <= since) continue;
    if (a.type !== 'annotation') continue;
    if (!a.payload || a.payload.signal !== 'end_turn') continue;
    if (!a.actor || a.actor === view.username) continue;
    out.push(a.text || `${a.actor} ended their turn`);
  }
  return out;
}

// Merge one incremental ledger page (GET /ledger?since=<actionSeq>) into
// the entries the client already holds. Entries are keyed by their seq
// (their index in the ledger): an incoming entry REPLACES the held entry
// with the same seq — that is how the still-open entry grows in place —
// and new seqs append. The result stays in seq order. An empty page
// changes nothing (the same array comes back). History rewrites (undo)
// never come through here: the caller detects the action-seq regression
// and replaces the whole list from a full fetch instead.
export function mergeLedgerEntries(current, incoming) {
  if (!incoming || incoming.length === 0) return current || [];
  const bySeq = new Map();
  for (const e of current || []) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}
