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

// The no-change backoff cap: however quiet a table gets, a poll at
// least this often keeps the page honest (and bounds how stale the
// board can be if a change signal is ever missed).
export const MAX_POLL_MS = 30000;

// Light backoff over the situation interval (15 Dec 2026): each
// CONSECUTIVE no-change poll stretches the next wait by ×1.5, capped
// at MAX_POLL_MS — a quiet table drifts from 3s toward 30s instead of
// hammering the server all evening, and an idle GM-table page (base
// already 30s) simply stays there. The streak is the caller's state:
// any change, own action or turn change resets it to 0, which snaps
// the interval straight back to the situation's base.
export function pollBackoffMs(baseMs, noChangeStreak) {
  const base = baseMs > 0 ? baseMs : FAST_POLL_MS;
  let ms = base;
  const streak = noChangeStreak > 0 ? Math.floor(noChangeStreak) : 0;
  for (let i = 0; i < streak && ms < MAX_POLL_MS; i++) {
    ms = Math.min(MAX_POLL_MS, Math.ceil(ms * 1.5));
  }
  return Math.min(ms, MAX_POLL_MS);
}

// Pointer engagement (Tyler, 15 Dec 2026 — refining the backoff): the
// ×1.5 stretch is an IDLE-page behaviour. A player who is actively
// moving the pointer over the page is engaged: their cadence stays at
// the situation's base interval and their no-change streak does not
// grow. Only once the pointer has been quiet for ACTIVE_WINDOW_MS
// does the stretch toward the 30s cap proceed.
export const ACTIVE_WINDOW_MS = 10000;

// The wait before the next poll, given how long the pointer has been
// quiet (ms; null/Infinity = no activity ever). Engaged → the base
// interval, untouched by the streak. Idle → the backoff over the base.
export function pollWaitMs(baseMs, noChangeStreak, msSincePointerActivity) {
  const base = baseMs > 0 ? baseMs : FAST_POLL_MS;
  if (msSincePointerActivity != null && msSincePointerActivity <= ACTIVE_WINDOW_MS) {
    return base;
  }
  return pollBackoffMs(baseMs, noChangeStreak);
}

// Whether a no-change answer grows the streak: only an idle viewer's
// quiet polls count toward the stretch.
export function streakGrows(msSincePointerActivity) {
  return msSincePointerActivity == null || msSincePointerActivity > ACTIVE_WINDOW_MS;
}

// Returning to the page — the tab visible again, the window refocused,
// or the pointer coming back after a quiet spell: if the last poll is
// at least this old, poll IMMEDIATELY (and reset the backoff) instead
// of waiting out whatever stretched interval was armed.
export const RETURN_POLL_AFTER_MS = 3000;

export function shouldPollOnReturn(nowMs, lastPollAtMs) {
  if (!lastPollAtMs) return true;
  return nowMs - lastPollAtMs >= RETURN_POLL_AFTER_MS;
}

// Waking the sync loop (Tyler, 16 Dec 2026 — mobile especially): a
// phone browser suspends a backgrounded tab's timers AND its in-flight
// requests, so on return the page can sit stale on a sync request that
// will never settle, long past the point where the armed timer would
// have caught up. The wake signals (the tab visible again, the window
// refocused, a pageshow after a bfcache restore, or a plain tap) all
// ask the same question of the loop's bookkeeping: is a request live,
// and is anything the page holds still fresh? A request older than
// SYNC_STALE_MS with no answer is treated as stalled — the caller
// aborts it and re-issues at once; a request younger than that is
// genuinely live and is left alone; with nothing in flight, the last
// COMPLETED sync's age decides (eagerly for page returns — the
// RETURN_POLL_AFTER_MS rule above — and only past the stale line for
// a tap, so ordinary taps during play never churn the loop).
export const SYNC_STALE_MS = 10000;

// state = {
//   inFlightSinceMs,  // when the live sync request was issued, or null
//   lastSyncDoneMs,   // when the last sync request settled (0 = never)
//   eager,            // page-return signal (true) vs a tap (false)
// }
// Returns 'leave' (the loop is healthy — do nothing), 'poll' (issue a
// sync now) or 'restart' (abort the stalled request, then re-issue).
export function syncWakeDecision(nowMs, state) {
  if (!state) return 'poll';
  if (state.inFlightSinceMs != null) {
    return nowMs - state.inFlightSinceMs > SYNC_STALE_MS ? 'restart' : 'leave';
  }
  const doneAge = state.lastSyncDoneMs ? nowMs - state.lastSyncDoneMs : Infinity;
  const threshold = state.eager ? RETURN_POLL_AFTER_MS : SYNC_STALE_MS;
  return doneAge > threshold ? 'poll' : 'leave';
}

// view = {
//   gmMode,          // is this a GM-run table?
//   gmUsername,      // the GM's username (GM tables)
//   username,        // the viewer's username ('' if none committed)
//   currentTurn,     // markers.current_turn, opaque — may be undefined
//   awaiting,        // the phase shape (summary.awaiting) or null
//   awaitingApproval // the viewer has a SUBMITTED turn waiting on the GM
// }
export function pollIntervalMs(view) {
  if (!view || !view.gmMode) return FAST_POLL_MS; // open table: anyone can move anytime
  if (!view.username) return FAST_POLL_MS; // anonymous reader: no situation to derive
  if (view.username === view.gmUsername) return FAST_POLL_MS; // the GM waits on submissions
  if (view.awaitingApproval) return FAST_POLL_MS; // I wait on the GM's ruling
  // A phase I still owe a submission to: fellow members' submissions
  // (and the GM's closing ruling) are news I am waiting on, even if
  // the turn marker happens to name me — never the slow cadence.
  if (view.awaiting && view.awaiting.remaining && view.awaiting.remaining.includes(view.username)) {
    return FAST_POLL_MS;
  }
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
