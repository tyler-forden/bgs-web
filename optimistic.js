// Board Game Sandbox — local folds: optimistic moves + GM-table drafts.
//
// The server folds movements with shared/engine.js's applyEvent. This
// module lets the BROWSER fold with the very same function (served at
// /engine.js — a byte-identical copy of the shared engine, refreshed by
// worker/build-web-assets.mjs), so a local fold can never drift from the
// server's: piece ids, stack-supply pops/restores and counter clamping
// all come out identical by construction.
//
// Two features are built on the local fold:
//
//   - OPTIMISTIC MOVES (open tables, and the GM's own moves on GM
//     tables): the movement applies to the local state and renders at
//     once; the POST follows in the background and a light events check
//     reconciles (reconcileDecision below). If the POST fails, the
//     caller restores the pre-move snapshot and force-resyncs.
//
//   - LOCAL DRAFT TURNS (a non-GM player on a GM table): movements fold
//     into a private draft over the public state and are NEVER sent
//     while drafting. The draft renders as ordinary solid pieces —
//     locally, the player HAS made those moves — with a local undo/redo
//     stack. End turn submits the whole draft as one batch
//     (POST /submit-turn); the server folds it onto the then-current
//     public state and only a clean fold becomes a pending entry.
//
// Pure functions only — no DOM, no fetch — so test/optimistic.test.js
// can exercise them under Node.

import { applyEvent, SEAT_GATED_TYPES } from './engine.js';

export { SEAT_GATED_TYPES };

// ---------------------------------------------------------------------------
// Summary <-> engine-state conversion
// ---------------------------------------------------------------------------
// The server's state summary carries components and seats as ARRAYS;
// the engine state carries them as id-keyed maps. These convert between
// the two without losing anything the fold touches.

export function summaryToState(summary) {
  return {
    tableId: summary.tableId,
    setupId: summary.setupId,
    setupName: summary.setupName,
    seats: Object.fromEntries((summary.seats || []).map((s) => [s.id, structuredClone(s)])),
    components: Object.fromEntries(
      (summary.components || []).map((c) => [c.id, structuredClone(c)])
    ),
    pieces: structuredClone(summary.pieces || {}),
    markers: structuredClone(summary.markers || {}),
    pieceSeq: summary.pieceSeq || 0,
    eventCount: summary.eventCount || 0,
  };
}

// The summary fields an engine state determines. Everything else on the
// summary (gmMode, brief, the ledger bookkeeping block, pending) is the
// server's and is left alone.
export function stateToSummaryFields(state) {
  return {
    seats: Object.values(state.seats),
    components: Object.values(state.components),
    pieces: state.pieces,
    markers: state.markers,
    pieceSeq: state.pieceSeq,
    eventCount: state.eventCount,
  };
}

// A new summary with the state's fields folded in.
export function summaryWithState(summary, state) {
  return { ...summary, ...stateToSummaryFields(state) };
}

// ---------------------------------------------------------------------------
// One optimistic movement against a summary
// ---------------------------------------------------------------------------
// Applies `event` ({ type, actor, payload, key, at }) to a summary via
// the engine fold. On success returns { ok, action, summary, before }:
// the ENRICHED action (the fold resolves piece ids and records "from"
// exactly as the server's will), the new summary, and the pre-move
// engine state (the caller keeps it as the rollback snapshot and as the
// synthesized ledger entry's prevState). The action's predicted global
// seq is the pre-move eventCount — the seq the server will stamp when
// the POST lands, provided no one else acted in between (the reconcile
// step verifies exactly that). On failure returns { ok: false, error }
// and nothing has changed.
export function applyToSummary(summary, event) {
  const before = summaryToState(summary);
  const state = summaryToState(summary);
  const action = {
    type: event.type,
    actor: event.actor,
    payload: structuredClone(event.payload || {}),
    key: event.key || null,
    at: event.at || Date.now(),
  };
  const res = applyEvent(state, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  action.seq = before.eventCount;
  return { ok: true, action, summary: summaryWithState(summary, state), before };
}

// ---------------------------------------------------------------------------
// The local ledger append (optimistic moves)
// ---------------------------------------------------------------------------
// Mirrors the server's entry bookkeeping for one public action: the
// action joins the open entry when it is the same actor's, closing a
// different actor's open entry first; otherwise a fresh entry opens with
// prevState = the state before the action. Returns a NEW entries array
// (the input is not mutated). When a later incremental ledger page
// arrives from the server it replaces these entries by seq — the
// server's copy of the same entry — so the synthesis only has to be
// right about shape, which the fold guarantees.
export function appendToLedger(entries, beforeState, action) {
  const out = (entries || []).map((e) => ({ ...e, actions: [...e.actions] }));
  const last = out[out.length - 1];
  const ledgerAction = {
    seq: action.seq,
    entrySeq: last && last.open && !last.admin && last.actor === action.actor ? last.seq : out.length,
    id: action.key || `evt-${action.seq}`,
    key: action.key || null,
    type: action.type,
    actor: action.actor,
    payload: action.payload,
    at: action.at,
    text: action.text,
  };
  if (last && last.open && !last.admin && last.actor === action.actor) {
    last.actions.push(ledgerAction);
    return out;
  }
  if (last && last.open) {
    last.open = false;
    last.closedAt = action.at;
    last.closedBy = action.actor;
  }
  out.push({
    seq: out.length,
    actor: action.actor,
    prevState: structuredClone(beforeState),
    actions: [ledgerAction],
    openedAt: action.at,
    closedAt: null,
    closedBy: null,
    open: true,
  });
  return out;
}

// ---------------------------------------------------------------------------
// Reconciliation after an optimistic POST
// ---------------------------------------------------------------------------
// The light check: GET the events feed since the pre-move watermark and
// ask whether everything in it is explained by MY OWN just-sent actions.
//   events    — the feed page (actions carry their idempotency `key`)
//   latest    — the feed's latest seq
//   prevSeq   — the watermark before my actions
//   unacked   — my sent-but-unconfirmed actions: [{ key, type, pieceId? }]
//               (pieceId = the locally resolved id for a spawn)
// Returns { confirmed: true, confirmedKeys } when the feed advanced only
// by my actions and every spawn resolved to the piece id my local fold
// predicted; the optimistic state then stands and no state/ledger
// download is needed. Anything else — a foreign action, a regressed seq
// (an undo rewrote history), a mismatched spawn id — is
// { confirmed: false } and the caller falls back to a full refresh.
export function reconcileDecision({ events, latest, prevSeq, unacked }) {
  if (latest < prevSeq) return { confirmed: false, reason: 'seq-regressed' };
  const mine = new Map((unacked || []).map((u) => [u.key, u]));
  const confirmedKeys = [];
  for (const ev of events || []) {
    const u = mine.get(ev.key);
    if (!u) return { confirmed: false, reason: 'foreign-action' };
    if (
      u.type === 'piece_spawned' &&
      u.pieceId != null &&
      (!ev.payload || ev.payload.pieceId !== u.pieceId)
    ) {
      return { confirmed: false, reason: 'spawn-id-mismatch' };
    }
    confirmedKeys.push(ev.key);
  }
  return { confirmed: true, confirmedKeys };
}

// ---------------------------------------------------------------------------
// A local draft turn (GM tables)
// ---------------------------------------------------------------------------
// draft = { baseState, actions: [], redoStack: [] }
//   baseState — the engine state the draft folds over (the public state
//               when the draft opened; persisted with the draft, so a
//               draft restored after a reload renders exactly as left)
//   actions   — the draft's enriched actions, in order
//   redoStack — actions undone, most recent on top; cleared by any
//               fresh action
// The draft's current state is ALWAYS baseState + actions folded —
// undo/redo just move actions between the two lists and the fold is
// recomputed, so an undone state matches the pre-action state exactly
// (the fold is deterministic: piece ids derive from the state's own
// pieceSeq).

export function createDraft(baseState) {
  return { baseState: structuredClone(baseState), actions: [], redoStack: [] };
}

export function draftState(draft) {
  const state = structuredClone(draft.baseState);
  for (const action of draft.actions) {
    const res = applyEvent(state, structuredClone(action));
    if (!res.ok) {
      throw new Error(`draft fold failed at ${action.type}: ${res.error}`);
    }
  }
  return state;
}

// Fold one more movement into the draft. `event` is
// { type, actor, payload, key, at, wirePayload? }; the stored action
// keeps BOTH the enriched payload (what the fold resolved — used for
// rendering and for the undo fold) and `wirePayload`, the payload
// submission sends: the server folds the batch onto the CURRENT
// public state and must resolve piece ids from ITS state, not from
// the draft's possibly-stale base. wirePayload defaults to the
// payload as drafted; a SEALED ROLL passes its own — the local fold
// needs the full recorded action (zone, dump target, faces) while
// the wire carries only the reference ({ rollRef }) the server
// expands from its sealed record at submission. A fresh action
// clears the redo stack. Returns { ok, action } or
// { ok: false, error } (draft unchanged).
export function draftApply(draft, event) {
  const state = draftState(draft);
  const action = {
    type: event.type,
    actor: event.actor,
    payload: structuredClone(event.payload || {}),
    key: event.key || null,
    at: event.at || Date.now(),
    wirePayload: structuredClone(event.wirePayload || event.payload || {}),
  };
  const res = applyEvent(state, action);
  if (!res.ok) return { ok: false, error: res.error };
  action.text = res.text;
  draft.actions.push(action);
  draft.redoStack.length = 0;
  return { ok: true, action };
}

export function draftUndo(draft) {
  const action = draft.actions.pop();
  if (!action) return false;
  draft.redoStack.push(action);
  return true;
}

export function draftRedo(draft) {
  const action = draft.redoStack.pop();
  if (!action) return false;
  draft.actions.push(action);
  return true;
}

// The submission body for a draft: the wire payloads, in order, each
// carrying the idempotency key it was drafted with.
export function draftSubmission(draft, actor) {
  return {
    actor,
    actions: draft.actions.map((a) => ({
      type: a.type,
      payload: structuredClone(a.wirePayload),
      key: a.key,
      at: a.at,
    })),
  };
}

// localStorage persistence: the base state and the actions are all a
// draft is; the redo stack is session-only and is not persisted.
export function serializeDraft(draft) {
  return JSON.stringify({ baseState: draft.baseState, actions: draft.actions });
}

export function restoreDraft(json) {
  if (!json) return null;
  try {
    const data = JSON.parse(json);
    if (!data || !data.baseState || !Array.isArray(data.actions)) return null;
    const draft = { baseState: data.baseState, actions: data.actions, redoStack: [] };
    draftState(draft); // prove the fold still runs before adopting it
    return draft;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The viewer's own SUBMITTED pending turns, folded for display
// ---------------------------------------------------------------------------
// Tyler (16 Dec 2026): "Don't do piece ghosting for moves submitted by
// self, just show final state as though the turn is approved." A
// submitted turn on a GM table waits for the GM's ruling; the submitter
// used to see it through the ghost overlay (translucent pieces at their
// new homes, crossed markers at their origins). Instead, the board
// folds the viewer's own submitted pending turns over the public state
// — the very fold approveTurn runs if the GM approves — and renders
// the result as ordinary solid state: pieces in their post-turn homes,
// counters and stock at their post-turn values. DISPLAY ONLY: nothing
// is sent, the pending entry still waits for its ruling, and if the GM
// rejects it the entry vanishes from the pending list and the board
// falls back to the public state on its own — nothing of the fold
// lingers, because the fold is recomputed from the live inputs on
// every render.
//
// The fold mirrors approveTurn's (shared/engine.js): the recorded
// actions apply to the CURRENT public state in order, and a stored
// spawn id already taken on the table is remapped to a fresh id for
// the rest of the batch. Only the viewer's own SUBMITTED entries fold
// (status 'pending', closed — an open/still-collecting entry, a
// rejected entry, and everyone else's entries keep the ghost overlay,
// and the GM's view of a submitted turn is unchanged). An entry whose
// actions no longer apply cleanly onto the current state (the table
// moved under it since submission) is left out of the fold — the
// caller keeps ghosting that one — and one bad entry never blocks the
// others: each entry folds transactionally or not at all.
//
// Returns { summary, foldedIds }: the display summary (the input
// summary itself when nothing folded) and the ids of the entries that
// folded, so the caller can exclude exactly those from the ghosts.
export function foldOwnPendingTurns(summary, pendingEntries, viewer) {
  const foldedIds = new Set();
  if (!summary || !viewer) return { summary, foldedIds };
  const mine = (pendingEntries || []).filter(
    (p) => p && p.actor === viewer && p.status === 'pending' && !p.open
  );
  if (mine.length === 0) return { summary, foldedIds };
  let state = summaryToState(summary);
  for (const entry of mine) {
    const before = structuredClone(state);
    const spawnRemap = new Map(); // stored spawn id -> id in this fold
    let ok = true;
    for (const recorded of entry.actions || []) {
      const action = structuredClone(recorded);
      delete action.pendingId;
      if (
        action.type === 'piece_spawned' &&
        action.payload &&
        action.payload.pieceId &&
        state.pieces[action.payload.pieceId]
      ) {
        // The stored id is taken on the current table — fold the spawn
        // without it so the fold assigns a fresh id, and remap this
        // batch's own references to it (approveTurn does the same).
        const storedId = action.payload.pieceId;
        delete action.payload.pieceId;
        const res = applyEvent(state, action);
        if (!res.ok) { ok = false; break; }
        spawnRemap.set(storedId, action.payload.pieceId);
        continue;
      }
      if (
        (action.type === 'piece_moved' || action.type === 'piece_removed') &&
        action.payload &&
        spawnRemap.has(action.payload.pieceId)
      ) {
        action.payload.pieceId = spawnRemap.get(action.payload.pieceId);
      }
      const res = applyEvent(state, action);
      if (!res.ok) { ok = false; break; }
    }
    if (ok) foldedIds.add(entry.id);
    else state = before;
  }
  if (foldedIds.size === 0) return { summary, foldedIds };
  return { summary: summaryWithState(summary, state), foldedIds };
}
