// Board Game Sandbox — turn playback: the pure planning + stepping half.
//
// When a poll delivers a NEW completed turn authored by someone else —
// an opponent's GM-approved turn, a GM-authored entry, another player's
// completed turn on an open table — the client does not snap straight
// to the new state: it plays the entry's actions back in recorded
// order, folding them one at a time from the entry's prevState
// snapshot, so the viewer SEES the turn happen (a piece travels, a
// card appears, a counter ticks). This module decides WHAT plays and
// steps the fold; app.js owns the timers and the DOM animation around
// each step (FLIP for moves, pool-tracking travel for spawns and
// removals that name a pool — fade/scale and fade-out remain their
// no-pool fallback — and a number tick for counters). Kept DOM-free so the rules
// are unit-testable (test/playback.test.js).
//
// The rules (Tyler, 15 Dec 2026):
//   - only entries that ARRIVE after page load — the caller establishes
//     a baseline (the highest entry seq present at first load) and
//     everything at or below it is history, never played;
//   - never the viewer's own actions, never admin entries (seat claims
//     and the like are table bookkeeping, not turns);
//   - only COMPLETED entries (a still-open entry is a turn in
//     progress; it plays once it closes, if it arrived after load);
//   - an entry plays at most once per page session (the caller keeps
//     the played set);
//   - ~600ms per visual action, compressed for long turns so a
//     whole turn stays watchable, with a floor of ~170ms per action;
//   - playback never disturbs a local GM-table draft and cancels to
//     the true state the moment the viewer acts or a newer state
//     arrives — that policy lives in app.js; this module's runner
//     simply stops when told, and reports a fold that no longer
//     applies as `broken` so the caller can snap.
//
// SHAPES (the boundary that once broke this in live play): a ledger
// entry's prevState is an ENGINE STATE — components and seats as
// id-keyed maps — because that is what the server stores and sends.
// The fold (web/optimistic.js's applyToSummary) and the renderer both
// speak SUMMARY — components and seats as arrays. planSummary below
// is the one conversion between them: app.js runs every plan's
// prevState through it before the runner starts. Feeding the raw
// state in instead folds nothing and renders nothing (the maps have
// no .map/.filter) — silently, because the poll loop swallows the
// throw. The unit tests missed it for a long time because their
// fixture hand-converted prevState before planning; the regression
// coverage now drives raw server-shaped entries through the whole
// pipeline (test/playback.test.js).

import { stateToSummaryFields } from './optimistic.js';

// The action types with something to SEE. Everything else in an entry
// (annotations, markers, seat claims, component adds) still folds —
// instantly, as part of the neighbouring visual step.
const VISUAL_TYPES = new Set([
  'piece_spawned',
  'piece_moved',
  'piece_removed',
  'counter_changed',
  'dice_rolled',
  'scorecard_cell_set',
]);

export function isVisualAction(action) {
  if (!action || !VISUAL_TYPES.has(action.type)) return false;
  // A roll whose results were redacted for this viewer (the dice sit in
  // a private area) arrives with its rolls stripped — there is nothing
  // this viewer may watch land, so it folds silently underneath.
  if (action.type === 'dice_rolled') {
    return Array.isArray(action.payload && action.payload.rolls) && action.payload.rolls.length > 0;
  }
  return true;
}

// Per-action step time for a turn with `visualCount` visual actions:
// a comfortable ~600ms each, compressed once a turn runs long so the
// whole entry stays under ~6s, never below the 170ms floor. (Slowed
// from 420ms / ~4.2s / 120ms at Tyler's ask, 16 Dec 2026 — every
// constant scaled by the same ~1.4x so short, long and very long
// turns all step slower by the same proportion.)
export function stepDurationMs(visualCount) {
  if (!visualCount || visualCount <= 0) return 0;
  return Math.max(170, Math.min(600, Math.floor(6000 / visualCount)));
}

// Which of the held ledger entries should play back now?
//   entries — the client's merged ledger entries (seq order)
//   view    — { username, baseline, playedSeqs }
//     baseline:   highest entry seq present at first load; null until
//                 established (nothing plays before it is)
//     playedSeqs: Set (or array) of entry seqs already played or
//                 deliberately skipped this session
// Returns play plans in entry order:
//   { entrySeq, actor, prevState, actions, visualCount, stepMs }
export function planPlayback(entries, view) {
  if (!view || view.baseline == null) return [];
  const played =
    view.playedSeqs instanceof Set ? view.playedSeqs : new Set(view.playedSeqs || []);
  const plans = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry.seq !== 'number') continue;
    if (entry.seq <= view.baseline) continue; // history from page load
    if (entry.open) continue; // a turn still in progress
    if (entry.admin) continue; // table bookkeeping, not a turn
    if (!entry.actor || entry.actor === view.username) continue; // never my own
    if (played.has(entry.seq)) continue; // at most once per session
    const actions = entry.actions || [];
    const visualCount = actions.filter(isVisualAction).length;
    if (visualCount === 0) continue; // nothing to see (e.g. a lone annotation)
    plans.push({
      entrySeq: entry.seq,
      actor: entry.actor,
      prevState: entry.prevState,
      actions,
      visualCount,
      stepMs: stepDurationMs(visualCount),
    });
  }
  return plans.sort((a, b) => a.entrySeq - b.entrySeq);
}

// The summary a plan's prevState becomes before the runner folds
// from it: the entry's own state fields (pieces, components, seats,
// markers, counters) laid over the viewer's currently adopted
// summary, which supplies everything the state does not determine
// (gmMode, brief, pending, the ledger bookkeeping). Tolerates a
// prevState that is already summary-shaped (arrays pass through
// Object.values unchanged in effect). Null in, null out — the runner
// treats a missing snapshot as broken and the caller snaps.
export function planSummary(prevState, baseSummary) {
  if (!prevState) return null;
  return { ...(baseSummary || {}), ...stateToSummaryFields(prevState) };
}

// The supply a spawn's destination names, when it names one: a
// pool-to-pool spawn is absorbed as stock, so its `to` component IS
// the destination pool. Null when the destination is anything else
// (a zone, a grid — an ordinary spawn creating a piece there).
export function spawnDestSupply(summary, payload) {
  const to = (payload || {}).to;
  if (!to || !to.component) return null;
  const comp = ((summary || {}).components || []).find((c) => c.id === to.component);
  return comp && comp.kind === 'supply' ? comp.id : null;
}

// The prototype a spawn drew, read from the BEFORE summary: a stack
// supply's top prototype (its last element), a plain supply's display
// prototype, or the action's own inline prototype for a direct spawn.
// Null when nothing can be named (the presenter then skips the
// pool-to-pool flight for that step).
export function spawnDrawnProto(summary, payload) {
  const p = payload || {};
  if (p.fromSupply) {
    const sup = ((summary || {}).components || []).find((c) => c.id === p.fromSupply);
    if (!sup) return null;
    if (Array.isArray(sup.pieces) && sup.pieces.length) {
      return sup.pieces[sup.pieces.length - 1];
    }
    return sup.piece || null;
  }
  return p.piece || null;
}

// A counter's current value in a summary (null when absent) — the
// playback driver reads the before/after values of a counter_changed
// step straight from the folded summaries, so clamping and value-vs-
// delta are the engine's answers, never re-derived here.
export function counterValue(summary, counterId) {
  const comp = (summary.components || []).find((c) => c.id === counterId);
  return comp && typeof comp.value === 'number' ? comp.value : null;
}

// Overlay final piece data onto a mid-playback summary. Ledger
// payloads redact stack-supply contents for non-GM viewers, so a spawn
// folded from a historical entry can produce a face-down STUB piece
// where the adopted final state holds the real card. A piece's data
// never changes after it spawns — only its location moves — so any
// piece the final state knows in full lends its data to the playback
// copy, which keeps its (earlier) location. Pieces the final state
// itself holds only as stubs (another player's private area) stay
// stubs: playback never shows what the state read would not.
export function overlaySummaryPieces(summary, finalPieces) {
  if (!summary || !summary.pieces || !finalPieces) return summary;
  for (const [id, piece] of Object.entries(summary.pieces)) {
    const fin = finalPieces[id];
    if (fin && !fin.hidden && piece && (piece.hidden || piece !== fin)) {
      summary.pieces[id] = { ...structuredClone(fin), location: piece.location };
    }
  }
  return summary;
}

// The stepping machine. Constructed with the plans from planPlayback
// and a `fold(summary, action)` that applies one action and returns
// { ok, summary, action } (app.js passes the engine fold; the returned
// action is the enriched one — a spawn's resolved piece rides on it).
// Each plan starts from its own prevState, so a skipped entry in
// between (the viewer's own turn) is stepped over cleanly: the next
// plan's snapshot already includes it.
//
//   runner.begin()       → the first plan's prevState summary (the
//                          "before" frame to render first), or null
//   runner.advance()     → folds any leading non-visual actions, then
//                          one visual action, and describes the step:
//                          { type, pieceId, counter, scorecard,
//                            fromSupply, toSupply,
//                            durationMs, entrySeq, actor }
//                          counter is { id, from, to } for a
//                          counter_changed step, else null; scorecard
//                          is { id, row, seat } for a scorecard_cell_set
//                          step, else null; fromSupply names the pool a
//                          piece_spawned step drew from (else null) and
//                          toSupply the pool a step's token lands in: a
//                          piece_removed step's named destination when
//                          it carries one, else the removed piece's
//                          origin supply, read from the before summary;
//                          and for a piece_spawned step whose `to`
//                          names a supply (a pool-to-pool move, absorbed
//                          as stock — no pieceId), that supply, with
//                          spawnProto carrying the prototype drawn, so
//                          the presenter can fly a token clone between
//                          the two pools. The presenter tracks the
//                          piece between the pool and its home when it
//                          can locate the pool on screen. Returns
//                          null when playback is finished, cancelled
//                          or broken.
//   runner.cancel()      → stops: advance() returns null from now on
//   runner.broken        → a fold stopped applying (the recorded turn
//                          no longer fits the snapshots — the caller
//                          snaps to the true state)
//   runner.currentSummary() → the latest folded summary
export function createPlayback(plans, fold) {
  let planIdx = -1;
  let actionIdx = 0;
  let current = null;
  let cancelled = false;
  let broken = false;
  let done = false;

  function startPlan(i) {
    planIdx = i;
    actionIdx = 0;
    current = plans[i] && plans[i].prevState ? structuredClone(plans[i].prevState) : null;
    if (!current) broken = true;
  }

  return {
    get cancelled() {
      return cancelled;
    },
    get broken() {
      return broken;
    },
    get active() {
      return !cancelled && !broken && !done && planIdx >= 0 && planIdx < plans.length;
    },
    get done() {
      return done;
    },
    begin() {
      if (!plans || plans.length === 0) return null;
      startPlan(0);
      return current;
    },
    currentSummary() {
      return current;
    },
    cancel() {
      cancelled = true;
    },
    advance() {
      if (cancelled || broken || done || planIdx < 0) return null;
      while (planIdx < plans.length) {
        const plan = plans[planIdx];
        let stepped = null;
        while (actionIdx < plan.actions.length) {
          const raw = plan.actions[actionIdx++];
          const before = current;
          const res = fold(before, raw);
          if (!res || !res.ok) {
            broken = true;
            return null;
          }
          current = res.summary;
          if (isVisualAction(raw)) {
            const action = res.action || raw;
            const payload = action.payload || {};
            const pieceId =
              payload.pieceId ||
              (payload.piece && payload.piece.id) ||
              null;
            stepped = {
              type: raw.type,
              pieceId,
              // A roll names every die it turned (the fold has already
              // set their final faces; the presenter tumbles exactly
              // these elements for the step).
              pieceIds:
                raw.type === 'dice_rolled'
                  ? (payload.rolls || []).map((r) => r.pieceId)
                  : null,
              // Pool tracking: a spawn's pool rides on its recorded
              // payload (fromSupply); a removal's pool is its named
              // destination when the action carries one, else the
              // removed piece's own origin supply in the BEFORE
              // summary — the fold returns a piece to exactly that
              // supply. Null when the piece has no pool (the presenter
              // then keeps the appear/vanish behaviour for that step).
              fromSupply:
                raw.type === 'piece_spawned' ? payload.fromSupply || null : null,
              toSupply:
                raw.type === 'piece_removed'
                  ? (typeof payload.toSupply === 'string' && payload.toSupply) ||
                    (pieceId && before.pieces
                      ? (before.pieces[pieceId] || {}).fromSupply || null
                      : null)
                  : raw.type === 'piece_spawned' && !pieceId
                    ? spawnDestSupply(before, payload)
                    : null,
              // The prototype a pool-to-pool spawn drew (the presenter
              // builds its flying token from it): the source stack's
              // top, the source supply's display prototype, or the
              // action's own inline prototype. Null for other steps.
              spawnProto:
                raw.type === 'piece_spawned' && !pieceId
                  ? spawnDrawnProto(before, payload)
                  : null,
              counter:
                raw.type === 'counter_changed'
                  ? {
                      id: payload.counterId || payload.component,
                      from: counterValue(before, payload.counterId || payload.component),
                      to: counterValue(current, payload.counterId || payload.component),
                    }
                  : null,
              // A scorecard edit names the cell it filled (the fold has
              // already set the new text in this render; the presenter
              // flashes exactly that cell for the step).
              scorecard:
                raw.type === 'scorecard_cell_set'
                  ? { id: payload.scorecardId, row: payload.row, seat: payload.seat }
                  : null,
              durationMs: plan.stepMs,
              entrySeq: plan.entrySeq,
              actor: plan.actor,
            };
            break;
          }
        }
        if (stepped) return stepped;
        // This plan folded out (its trailing non-visual actions went
        // with the last visual step): step into the next plan, whose
        // prevState already includes everything before it.
        if (planIdx + 1 < plans.length) startPlan(planIdx + 1);
        else {
          done = true;
          return null;
        }
      }
      done = true;
      return null;
    },
  };
}
