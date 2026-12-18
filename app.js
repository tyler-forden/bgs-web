// Board Game Sandbox — front end (vanilla JS, no framework).
//
// A GENERIC table. The page renders whatever components the table's setup
// put on it (grids, zones, supplies, counters) and turns gestures into
// generic movements: spawn / move / remove a piece, change a counter, set a
// marker, annotate. It contains no game logic at all — anyone can move
// anything, the ledger records who did it, and interpretation (turns, wins)
// belongs to the players and the GM reading the ledger.
//
// State comes from the server's stored current state; the ledger is shown
// grouped per turn (per entry). Polling is "actions since N" on an
// adaptive cadence (web/polling.js): fast while you are waiting on
// someone else, slow while it is your turn at a GM table and the public
// table cannot change under you.

import { computeGhosts } from './ghost.js';
import { usernameFromSearch } from './url-params.js';
import { api, idemKey } from './api.js';
import { supplyAccepts } from './engine.js';
import {
  SEAT_GATED_TYPES,
  summaryToState,
  summaryWithState,
  applyToSummary,
  appendToLedger,
  reconcileDecision,
  createDraft,
  draftState,
  draftApply,
  draftUndo,
  draftRedo,
  draftSubmission,
  serializeDraft,
  restoreDraft,
  foldOwnPendingTurns,
} from './optimistic.js';
import {
  FAST_POLL_MS,
  pollIntervalMs,
  pollWaitMs,
  streakGrows,
  syncWakeDecision,
  hasSubmittedTurnAwaiting,
  mergeLedgerEntries,
  endTurnToasts,
} from './polling.js';
import {
  planPlayback,
  planSummary,
  createPlayback,
  overlaySummaryPieces,
  isVisualAction,
  stepDurationMs,
} from './playback.js';
import {
  ghostLegend,
  supplyRowEl,
  fillPiece,
  gridComponentEl,
  zoneComponentEl,
  scorecardEl,
  boardComponentEl,
  canvasColorOf,
  placedOnBoard,
  statusText,
  seatRowEl,
  markerRowsHtml,
  counterRowEl,
  readoutEl,
  gmInfoText,
  pendingEntryEl,
  ledgerEntryEl,
  filterLedgerEntries,
  isChatEntry,
  legendItems,
  turnPillText,
  loadLedgerView,
  saveLedgerView,
  isDieData,
  dieFaceLabel,
} from './render.js';
import { createBoardEnv } from './boardenv.js';
import { splitDeclarationOf, createSplitPanes } from './splitview.js';
import { wireMenu } from './menu.js';
import { createAccordion, applyAccordion } from './accordion.js';

const $ = (sel) => document.querySelector(sel);

let username = localStorage.getItem('bgs-username') || '';
let tableId = new URLSearchParams(location.search).get('table') || null;
let summary = null; // latest state summary from the server
let entries = []; // latest ledger entries from the server
let pendingEntries = []; // pending/rejected entries visible to me (GM tables)
let lastSeq = -1; // last action seq seen
let lastEventCount = -1; // eventCount of the state held (the sync version)
let lastPendingVersion = 0; // server counter for pending changes (GM tables)
let noChangeStreak = 0; // consecutive no-change polls (drives the backoff)
let lastPointerAt = 0; // ms of the last pointer activity on the page (0 = none yet)
let lastPollAt = 0; // ms when the last poll actually ran (0 = none yet)
// Sync-loop bookkeeping for the wake rules (web/polling.js): the live
// /sync request ({ startedAt, controller } or null), when the last one
// settled, and the single-flight guard — a poll run never overlaps
// another; a non-forced call during a run just queues one more run.
let syncFlight = null;
let lastSyncDoneAt = 0; // ms when the last /sync request settled (0 = never)
let pollRunning = false;
let pollAgain = false;
let pickedUp = null; // { kind:'piece', pieceId } | { kind:'spawn', supplyId }
// The HTML5 drag currently in flight (same shape as pickedUp), tracked
// from dragstart to dragend: a drop target's dragover cannot read the
// dataTransfer payload, so this is how a target with a `canDrop`
// predicate judges the drag mid-flight and refuses it (no highlight,
// no drop) instead of letting the gesture complete.
let activeDrag = null;
// The piece whose contextual toolbar is open (the piece toolbar —
// Tyler, 17 Dec 2026): set by tapping a piece that declares toolbar
// actions, cleared by tapping it again, tapping empty canvas, or the
// piece leaving the board. Selection is view state only — the actions
// themselves are ordinary movements/rolls when pressed.
let selectedPieceId = null;
let pollTimer = null;
// Optimistic moves (open tables + the GM's own moves): actions applied
// locally at once and sent in the background, in order, through this
// chain. `unacked` holds the sent-but-unconfirmed ones ({ key, type,
// pieceId }) the light reconcile checks the events feed against.
let unacked = [];
let sendChain = Promise.resolve();
// A non-GM player's turn on a GM table is a purely LOCAL draft: folded
// over the public state, rendered solid, persisted in localStorage, and
// sent only at submission as one batch. `draft` is null when no draft
// exists; draftLoaded tracks whether storage was checked for this
// table+username (a reload restores an in-progress turn).
let draft = null;
let draftLoaded = false;
let draftViewCache = null; // the draft's folded engine state, per render cycle
// My own SUBMITTED pending turn(s) folded over the public state for
// display (Tyler, 16 Dec 2026 — see foldOwnPendingTurns): the cache is
// keyed on the identity of the inputs it folded (the summary object,
// the pending list, the username), so a fresh poll — which replaces
// both objects — always re-folds, and a rejection, which drops the
// entry from the pending list, un-folds the board by itself.
let ownPendingViewCache = null;
// Turn playback (web/playback.js): when a poll delivers someone else's
// NEW completed turn, the board plays its actions back from the
// entry's prevState instead of snapping. `playback` is the live
// session ({ runner, timer }); `playbackBaseline` is the highest
// ledger entry seq present at first load (everything at or below it
// is history and never plays); `playedEntrySeqs` remembers what this
// session has played or deliberately skipped.
let playback = null;
let playbackBaseline = null;
let playedEntrySeqs = new Set();
// Board viewport state (per board component id: the live transform
// plus whether the initial fit-to-view has happened) lives in the
// shared board environment (web/boardenv.js) — the same module the
// component gallery renders through, so both pages zoom, pan and fit
// identically. Kept outside the DOM because render() rebuilds the
// board wholesale — the transform must survive that; the live
// elements are re-registered on each render's mount pass.
const boardEnv = createBoardEnv();
// Canvas split views (web/splitview.js): when the open table's setup
// declared views + a split, render() builds the first board as panes
// through this pane set instead of the single canvas. The set is
// created once per (table, declaration) — its pane states (current
// views, camera transforms) survive render()'s wholesale rebuilds
// the way the board environment's do — and dropped the moment the
// table or declaration changes.
let splitPanes = null;
let splitPanesKey = null;
// The Game master section is an accordion, SHRUNK by default (Tyler,
// 15 Dec 2026): the open/closed choice lives in this one state object
// (web/accordion.js), render() re-applies it on every pass so polling
// never resets it, and a stored 'open' in this browser is the only way
// it ever starts expanded.
const gmAccordion = createAccordion(localStorage);

// Scorecard fold choices: a card's header folds its body away under
// the bar (web/render.js). The viewer's tap is kept here, per card,
// for the session, so the poll re-render never reopens a card they
// shut. A card they have NOT tapped starts by the approved default
// (Tyler approved the gallery draft, 18 Dec 2026 — the same rule the
// gallery drafts with): folded on narrow screens (the stylesheet's
// phone breakpoint, 640px), expanded on wider ones.
const scorecardFoldOpen = new Map();
const scorecardDefaultOpen = () =>
  !(typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth <= 640);

// The ledger view filter (All / Chat only / Ledger only): the viewer's
// own choice, persisted like the accordion's (web/render.js). render()
// applies it to the entries as served; the entries themselves are
// never altered by it.
let ledgerView = loadLedgerView(localStorage);

function applyGmAccordion() {
  applyAccordion(gmAccordion, {
    button: $('#gm-toggle'),
    body: $('#gm-body'),
  });
}

$('#gm-toggle').addEventListener('click', () => {
  gmAccordion.toggle();
  applyGmAccordion();
});

// Committing a username — the one path, used by a shared link's
// ?user= parameter (the name is chosen on the name page, changed via
// the menu's Change name link): adopt the name, persist it in
// localStorage exactly like a manual entry (so it survives reloads),
// refresh the shareable address-bar link, and re-render.
function commitUsername(name) {
  if (name !== username) {
    // A different name is a different drafter: drop the in-memory draft
    // (it persists under the old name's storage key) and let the new
    // name's own saved draft load on the next poll.
    draft = null;
    draftViewCache = null;
    draftLoaded = false;
    // A different name is also a different playback viewer (whose
    // actions are "own" changes): reset the playback bookkeeping; the
    // next poll re-baselines from what this name finds on the table.
    cancelPlayback(false);
    playbackBaseline = null;
    playedEntrySeqs = new Set();
  }
  username = name;
  localStorage.setItem('bgs-username', username);
  syncShareUrl();
  maybeLoadDraft();
  render();
}

// A shared link can name the reader (?user=<name>, ?as= also accepted):
// adopt it exactly as if it had been typed and committed in the field.
const linkUsername = usernameFromSearch(location.search);
if (linkUsername !== null) commitUsername(linkUsername);

// The name gate: arriving with NO name at all — none in the link and
// none saved on this device — goes to the dedicated name-choosing page
// FIRST, before any table loads (a gate, not a modal over a half-loaded
// table). The table id rides along so the picker lands you where you
// were headed. Links that carry a name skip it entirely.
const nameGated = !username;
if (nameGated) {
  const p = new URLSearchParams();
  if (tableId) p.set('table', tableId);
  location.replace(`/name.html${p.toString() ? `?${p}` : ''}`);
}

// Joining lives on its own screen now (Tyler, 16 Dec 2026): arriving
// named but with NO table in the link goes to the join screen rather
// than showing an empty table page with a join box in its header.
// (Player links carry the table and skip this entirely; the nameless
// went to the name gate above, whose destination is this page, which
// then forwards here.)
if (!tableId && !nameGated) {
  location.replace('/join.html');
}

// The address bar is the shareable link: keep it carrying the table id
// and, once a username is committed, the user parameter too — copying the
// URL then shares a link that opens the table already named as this user.
function syncShareUrl() {
  if (!tableId) return;
  const params = new URLSearchParams({ table: tableId });
  if (username) params.set('user', username);
  history.replaceState(null, '', `?${params}`);
}

// ---------------------------------------------------------------------------
// API helpers (the fetch wrapper + idempotency keys live in web/api.js,
// shared with the create page)
// ---------------------------------------------------------------------------

async function sendAction(type, payload = {}) {
  if (!username) throw new Error('pick a username first');
  return api('POST', `/api/tables/${tableId}/events`, {
    type,
    actor: username,
    payload,
    idempotencyKey: idemKey(),
  });
}

function showMessage(msg) {
  $('#message').textContent = msg || '';
}

async function act(fn) {
  cancelPlayback(); // the viewer acting cancels any running playback — snap to the true state
  try {
    showMessage('');
    await fn();
    await poll(); // refresh immediately rather than waiting for the timer
  } catch (err) {
    showMessage(err.message);
  }
}

// ---------------------------------------------------------------------------
// Table lifecycle
// ---------------------------------------------------------------------------
// Creating a table lives on its own page now (/create.html, linked from
// the hamburger menu) — the setup picker, GM fields and brief box used
// to eat this page's header. The creation logic's one home is
// web/create.js. Joining a table lives on its own screen too
// (/join.html): this page only ever opens the table its link names.

function openTable(id) {
  cancelPlayback(false); // a different table: stop the timers, no snap against the old one
  playbackBaseline = null;
  playedEntrySeqs = new Set();
  tableId = id;
  lastSeq = -1;
  lastEventCount = -1;
  lastPendingVersion = 0;
  noChangeStreak = 0;
  lastPollAt = 0;
  summary = null;
  entries = [];
  pendingEntries = [];
  pickedUp = null;
  unacked = [];
  sendChain = Promise.resolve();
  draft = null;
  draftViewCache = null;
  draftLoaded = false;
  boardEnv.reset();
  splitPanes = null;
  splitPanesKey = null;
  syncShareUrl();
  $('#table-area').hidden = false;
  $('#chat-bar').hidden = false;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  poll().catch((err) => showMessage(err.message)); // poll() reschedules itself
}

// ---------------------------------------------------------------------------
// Polling — one combined sync read, adaptive cadence, no-change backoff
// ---------------------------------------------------------------------------
// The cadence follows what can actually change for this viewer (the pure
// rules live in web/polling.js): at a GM table on my own turn, slow —
// other players' turns are invisible until the GM approves them, so the
// public table cannot change under me; while I am waiting on anyone else
// (their move, the GM's ruling), fast; open tables always fast. On top
// of that, consecutive NO-CHANGE polls back off (×1.5 per quiet poll,
// capped at 30s) — but only while the page is IDLE: a viewer who is
// actively moving the pointer over the page is engaged, their cadence
// stays at the base interval and their streak does not grow (Tyler,
// 15 Dec 2026 — the stretch is for a page nobody is looking at). A
// hidden tab pauses polling outright. Returning to the page — tab
// visible again, window refocused, a pageshow after a bfcache
// restore, or the pointer coming back after a quiet spell — wakes the
// loop (wakeSync below): it polls immediately and resets the backoff
// when the last completed sync is more than a few seconds old, rather
// than waiting out a stretched interval, and a sync request a
// backgrounded phone browser suspended past the stale line is aborted
// and re-issued on the spot — a tap does the same for a page that
// never left. poll() reschedules itself after every run with
// the interval the CURRENT situation calls for, so when the turn
// marker moves to me the cadence adapts on the next cycle. My own
// actions still refresh immediately (act() calls poll() directly,
// which also resets the timer).
//
// The poll itself is ONE request: GET /sync carries the version of the
// state I hold (its eventCount, plus the pending version — a submission
// moves only the latter), and the server answers {changed:false} from
// the table's D1 stamp without waking the table's object at all, or a
// single payload with the state, the ledger delta and the new actions.
// A no-change answer costs no state download and — the board DOM is
// rebuilt wholesale by render() — no re-render.

function currentPollInterval() {
  if (!summary) return FAST_POLL_MS;
  return pollIntervalMs({
    gmMode: summary.gmMode,
    gmUsername: summary.gmUsername,
    username,
    currentTurn: summary.markers ? summary.markers.current_turn : undefined,
    awaiting: summary.awaiting || null,
    awaitingApproval: hasSubmittedTurnAwaiting(pendingEntries, username),
  });
}

// How long the pointer has been quiet on this page (Infinity when it
// has never moved here). The engagement input to the cadence rules.
function pointerIdleMs() {
  return lastPointerAt ? Date.now() - lastPointerAt : Infinity;
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (!tableId) return;
  if (document.hidden) return; // paused while hidden; returning re-polls
  pollTimer = setTimeout(
    () => poll().catch(() => {}),
    pollWaitMs(currentPollInterval(), noChangeStreak, pointerIdleMs())
  );
}

// Returning to the page — or tapping it: wake the sync loop. The
// decision (web/polling.js, syncWakeDecision) reads the loop's
// bookkeeping: a sync request still genuinely live is left alone; one
// a backgrounded phone browser suspended past the stale line is
// aborted and re-issued on the spot (its run unwinds through its
// finally, which re-arms the timer — never a second loop); with
// nothing in flight, a page return polls when the last completed sync
// is more than a few seconds old, a tap only once it is genuinely
// stale. A wake that finds the loop healthy just re-arms the timer
// (a hidden tab disarmed it).
function wakeSync(eager) {
  if (!tableId || document.hidden) return;
  const decision = syncWakeDecision(Date.now(), {
    inFlightSinceMs: syncFlight ? syncFlight.startedAt : null,
    lastSyncDoneMs: lastSyncDoneAt,
    eager,
  });
  if (decision === 'leave') {
    schedulePoll();
    return;
  }
  if (decision === 'restart' && syncFlight) syncFlight.controller.abort();
  noChangeStreak = 0;
  poll().catch(() => {});
}

function pollOnReturn() {
  wakeSync(true);
}

// Tapping anywhere that is not a piece closes an open piece toolbar
// (taps ON a piece are claimed by the piece's own handlers, which
// stop propagation, so this only ever sees the empty-canvas taps and
// taps on other furniture).
document.addEventListener('click', (ev) => {
  if (!selectedPieceId) return;
  if (ev.target && ev.target.closest && ev.target.closest('.piece')) return;
  selectedPieceId = null;
  render();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) pollOnReturn();
});
document.addEventListener('focus', pollOnReturn);
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('focus', pollOnReturn);
  // pageshow is the bfcache signal: a phone browser restoring the
  // page from its back/forward cache may fire neither visibility nor
  // focus, but it always fires pageshow.
  window.addEventListener('pageshow', pollOnReturn);
  // A resize can flip the split panes' form factor (stacked ↔ side
  // by side) and changes every pane's window: relayout and let the
  // cameras re-clamp/re-apply against the new sizes.
  window.addEventListener('resize', () => {
    if (splitPanes) splitPanes.mountAll();
  });
}
document.addEventListener('pageshow', pollOnReturn);

// Pointer activity, throttled to one write per 250ms so a pointermove
// storm costs nothing: the timestamp is the engagement signal for the
// cadence rules, and activity after a quiet spell is itself a return —
// it re-polls promptly under the same few-seconds rule. Listeners sit
// on document (the real page) and on body (events bubble through body
// on their way up; the write is idempotent, so hearing it twice is
// harmless).
let lastPointerWrite = 0;
function notePointerActivity() {
  const now = Date.now();
  if (now - lastPointerWrite < 250) return;
  lastPointerWrite = now;
  lastPointerAt = now;
  pollOnReturn();
}

// A tap (Tyler, 16 Dec 2026): the fallback wake for a page that never
// left — the finger lands, and if the sync loop has gone stale (no
// completed sync for a while, or a request hanging past the stale
// line) the tap restarts it. It has its own listener because a pan on
// the canvas begins with pointerdown and may never produce a click.
// A healthy loop ignores taps entirely, so ordinary play — which is
// all taps — never churns it.
function notePointerDown() {
  const now = Date.now();
  if (now - lastPointerWrite >= 250) {
    lastPointerWrite = now;
    lastPointerAt = now;
  }
  wakeSync(false);
}
for (const target of [document, document.body]) {
  if (!target || !target.addEventListener) continue;
  target.addEventListener('pointermove', notePointerActivity);
  target.addEventListener('pointerdown', notePointerDown);
  target.addEventListener('click', notePointerActivity);
}

async function poll(opts = {}) {
  if (!tableId) return;
  // A hidden tab does not poll (the timer is not even armed); becoming
  // visible again fires a poll immediately via the listener above. A
  // FORCED poll (the failure resync) always runs.
  if (!opts.force && document.hidden) return;
  // Single flight: a poll run never overlaps another. A non-forced
  // call during a run (the timer, a wake, an action's refresh) queues
  // exactly one follow-up run instead of racing the live one's
  // watermark commits; the follow-up starts the moment the live run
  // settles, with fresh watermarks, so nothing it was called for is
  // lost. A forced resync (the failure-recovery paths, which await
  // it) still runs at once, as before — it does not own the guard, so
  // it can neither clear the flag nor consume the queue early.
  if (pollRunning && !opts.force) {
    pollAgain = true;
    return;
  }
  const ownsRun = !pollRunning;
  pollRunning = true;
  try {
    // While my own optimistic moves are unconfirmed, a background poll
    // must not swap the state out from under them — each move's own
    // reconcile runs when its POST settles and either confirms the
    // optimistic state or falls back to a full refresh. A FORCED poll
    // (the failure resync) always runs and always downloads in full.
    if (!opts.force && unacked.length > 0) return;
    // Reads name the reader (?user=): on a GM table that decides which
    // pending entries I can see (my own, or all of them if I am the GM).
    const user = username ? `&user=${encodeURIComponent(username)}` : '';
    const prevSeq = lastSeq;
    lastPollAt = Date.now();
    // A forced poll asks for everything (since=-1): the server returns
    // the full ledger and the client replaces what it holds. The
    // request is tracked as the loop's live flight: the wake rules
    // read its age, and a wake that finds it stalled aborts it — the
    // abort lands here as a throw, no watermark moves, and this run's
    // finally re-arms the loop alongside the wake's fresh run.
    const flight = { startedAt: Date.now(), controller: new AbortController() };
    syncFlight = flight;
    let sync;
    try {
      sync = await api(
        'GET',
        `/api/tables/${tableId}/sync?since=${opts.force ? -1 : lastEventCount}&pv=${lastPendingVersion}${user}`,
        undefined,
        { signal: flight.controller.signal }
      );
    } finally {
      if (syncFlight === flight) syncFlight = null;
      lastSyncDoneAt = Date.now();
    }
    if (!sync.changed) {
      // Nothing the page renders has moved: no download, no render —
      // just a longer wait next time. An ENGAGED viewer (pointer
      // active on the page) does not grow the streak: the stretch is
      // an idle-page behaviour only.
      if (streakGrows(pointerIdleMs())) noChangeStreak++;
      return;
    }
    // An undo drops entries and rewinds the global action counter, so
    // the feed's latest seq REGRESSES below the seq we have already
    // seen. History has been rewritten: the incremental ledger merge
    // cannot be trusted (the server also flags the payload fullLedger),
    // and the state has been restored to an earlier snapshot.
    const regressed = sync.latest < prevSeq;
    const fullLedger = regressed || !!opts.force || !!sync.fullLedger;
    summary = sync.state;
    entries = fullLedger ? sync.entries : mergeLedgerEntries(entries, sync.entries);
    pendingEntries = sync.pending || [];
    // The watermarks commit ONLY once the state and ledger are safely
    // in. Committing them first (the old order) made any failed fetch —
    // a 500 from the server, a connection dropped while the tab was
    // backgrounded — permanently invisible: the next poll asked for
    // events since the NEW watermark, found none, and early-returned
    // forever, and the incremental ledger (keyed to the same watermark)
    // could never re-deliver the skipped entries. The viewer sat on a
    // stale board until a manual refresh (live incident, 15 Dec 2026:
    // the final turn of a Splendor game never reached one player's
    // screen while the table's writes were 500ing). The sync read is a
    // single request, so the failure mode is now all-or-nothing: a
    // failed poll changes no watermark and retries the same changes on
    // the next cycle.
    lastSeq = sync.latest;
    lastEventCount = sync.state.eventCount;
    lastPendingVersion = sync.pendingVersion;
    noChangeStreak = 0;
    if (opts.force) unacked = [];
    // Turn playback bookkeeping (web/playback.js): the first load
    // establishes the baseline — everything already on the table is
    // history and never plays. A history rewrite (undo) or a forced
    // resync re-baselines the same way. A newer state arriving while a
    // playback is running cancels it — the render below snaps to the
    // true state — and the fresh arrivals are marked seen, since the
    // snap already shows their result.
    if (playbackBaseline === null || regressed || opts.force) {
      cancelPlayback(false);
      playbackBaseline = entries.reduce((m, e) => Math.max(m, e.seq), -1);
      playedEntrySeqs = new Set();
    } else if (playback) {
      cancelPlayback(false);
      for (const p of planPlayback(entries, playbackView())) playedEntrySeqs.add(p.entrySeq);
    }
    maybeLoadDraft();
    render();
    notifyEndTurnSignals(sync.events || [], prevSeq);
    maybeStartPlayback();
  } finally {
    if (!ownsRun) {
      schedulePoll();
    } else {
      pollRunning = false;
      if (pollAgain) {
        // A call queued behind this run: run it now, with the
        // watermarks this run just committed. Hidden tabs stay
        // paused — the queue is dropped and the return wake covers it.
        pollAgain = false;
        if (!document.hidden) {
          poll().catch(() => {});
        } else {
          schedulePoll();
        }
      } else {
        schedulePoll();
      }
    }
  }
}

// ---------------------------------------------------------------------------
// End-turn toasts — the other players' social signal, made visible
// ---------------------------------------------------------------------------
// On an open table, "End turn" records a flagged annotation in the
// ledger ("Tyler ended their turn"); when a poll downloads a NEW one
// authored by someone else, this viewer gets a transient toast. The
// decision — which actions qualify — is the pure endTurnToasts in
// web/polling.js (never my own, never the page-load catch-up, never on
// GM tables); this section is only the DOM.

function notifyEndTurnSignals(events, since) {
  if (!summary) return;
  const texts = endTurnToasts(events, { since, username, gmMode: summary.gmMode });
  for (const text of texts) showToast(text);
}

function showToast(text) {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  box.appendChild(el);
  // Fade/slide in on the next frame, out again after a few seconds, then
  // remove. Purely visual: the container is pointer-transparent, the
  // toast takes no focus and blocks nothing.
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 350);
  }, 4500);
}

// ---------------------------------------------------------------------------
// Turn playback — watching someone else's turn happen
// ---------------------------------------------------------------------------
// The planning and the fold live in web/playback.js (pure, tested);
// this section is the DOM half: timers, FLIP animation for moved
// pieces (screen-space rects, so the board's zoom/pan is respected by
// construction), pool tracking for spawns and removals — a piece
// drawn from a supply travels from the pool's on-screen position to
// its new home, and a piece returned to its supply travels back the
// same way (fade/scale for spawns and a fading clone for removals
// remain the fallback when a step names no pool, or the pool cannot
// be located on screen) — and a number tick for counters. Playback renders through the
// ordinary render() — effectiveSummary() serves the runner's folded
// mid-playback summary — and always ends by snapping to the adopted
// summary, so what settles on screen is exactly the server's state.

function playbackView() {
  return { username, baseline: playbackBaseline, playedSeqs: playedEntrySeqs };
}

// One fold step for the runner: the engine fold over summaries, plus
// the piece-data overlay — a spawn folded from a redacted historical
// payload can carry stub data where the adopted final state holds the
// real piece (a piece's data never changes after it spawns).
function playbackFold(foldSummary, action) {
  const res = applyToSummary(foldSummary, action);
  if (!res.ok) return res;
  overlaySummaryPieces(res.summary, summary ? summary.pieces : null);
  return res;
}

function maybeStartPlayback() {
  if (playback || !summary || playbackBaseline === null) return;
  // A ledger entry's prevState is an ENGINE STATE (components/seats
  // as id-keyed maps); the runner folds and renders SUMMARIES
  // (arrays). Convert each plan's snapshot at this boundary —
  // planSummary in web/playback.js — or the first render of the
  // "before" frame throws on the maps and playback dies silently
  // (the poll loop swallows the throw; the plans were already
  // marked played). This conversion is the wired half the pure
  // planner cannot do for itself.
  const plans = planPlayback(entries, playbackView()).map((p) => ({
    ...p,
    prevState: planSummary(p.prevState, summary),
  }));
  if (plans.length === 0) return;
  for (const p of plans) playedEntrySeqs.add(p.entrySeq);
  // Never disturb a local draft: the poll's render already snapped the
  // public state in under the draft, and the turns are marked seen
  // above so they don't replay stale once the draft is gone.
  if (draft && draft.actions.length > 0) return;
  const runner = createPlayback(plans, playbackFold);
  if (!runner.begin()) return;
  playback = { runner, timer: null };
  render(); // the "before" frame: the first entry's prevState
  playback.timer = setTimeout(playbackStep, 280);
}

function playbackStep() {
  if (!playback) return;
  const before = capturePieceEls();
  const step = playback.runner.advance();
  if (!step) {
    finishPlayback();
    return;
  }
  render();
  animatePlaybackStep(step, before);
  if (playback) playback.timer = setTimeout(playbackStep, step.durationMs);
}

function finishPlayback() {
  if (!playback) return;
  clearTimeout(playback.timer);
  playback = null;
  render(); // settle on the adopted summary — the server's true state
}

// ---------------------------------------------------------------------------
// Replay last turn — a viewer-side re-run of the last completed turn
// cycle through the same playback machinery (Tyler, 15 Dec 2026).
//
// The replay unit is the last completed PLAYER turn entry plus the
// GM's entries that followed it in the same turn cycle — slot
// refills, counter changes, the marker pass — stopping where the next
// player's turn begins (or at the end of the ledger). A turn is not
// finished, visually, until the GM's bookkeeping lands, so the replay
// shows the whole cycle, in order.
//
// Replay is purely local: nothing is posted, the server state is
// untouched, and the live-playback bookkeeping (baseline, played set)
// is not disturbed. It never runs over a local draft (the button is
// disabled then, and this refuses too). Pressing the button while a
// replay — or a live playback — is running restarts the unit from the
// top; acting on the table mid-replay cancels it through the ordinary
// act() path, exactly like a live playback.
function lastTurnRange() {
  if (!summary) return null;
  const gmName = summary.gmUsername || null;
  const isGmEntry = (e) => !!gmName && e.actor === gmName;
  let start = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || e.open || e.admin || isGmEntry(e)) continue;
    if (!e.actor || e.actor === 'setup') continue; // the deal is not a turn
    if ((e.actions || []).some(isVisualAction)) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let end = start + 1;
  while (end < entries.length && isGmEntry(entries[end])) end++;
  return entries.slice(start, end);
}

function replayLastTurn() {
  if (!summary) return;
  if (draft && draft.actions.length > 0) return; // never over a draft
  const range = lastTurnRange();
  if (!range || range.length === 0) return;
  // One pace for the whole unit, so a long cycle stays watchable.
  const totalVisual = range.reduce(
    (n, e) => n + (e.actions || []).filter(isVisualAction).length,
    0
  );
  const stepMs = stepDurationMs(totalVisual);
  const plans = range.map((e) => ({
    entrySeq: e.seq,
    actor: e.actor,
    // Same boundary conversion as the live path: prevState is an
    // engine state, the runner folds summaries.
    prevState: planSummary(e.prevState, summary),
    actions: e.actions || [],
    visualCount: (e.actions || []).filter(isVisualAction).length,
    stepMs,
  }));
  cancelPlayback(false); // restart cleanly if anything was playing
  const runner = createPlayback(plans, playbackFold);
  if (!runner.begin()) {
    render();
    return;
  }
  playback = { runner, timer: null };
  render(); // the "before" frame: the turn entry's prevState
  playback.timer = setTimeout(playbackStep, 280);
}

// Cancel a running playback (the viewer acted, a newer state arrived,
// the table or the viewer changed). With snap, the board immediately
// renders the adopted summary.
function cancelPlayback(snap = true) {
  if (!playback) return;
  clearTimeout(playback.timer);
  playback.runner.cancel();
  playback = null;
  if (snap) render();
}

// The live piece elements (ghosts excluded — a ghost is an overlay,
// not the piece), keyed by piece id, with their screen rects: the
// "before" picture a step's animation starts from.
// Split views render the board once per pane, so a piece can have
// one element per pane. Playback (and the dice tumble) should work
// on the copy the viewer can actually SEE — the one whose centre
// sits inside its own viewport; the other panes' copies update
// statically with the render. On a single-canvas table there is only
// ever one copy and the preference never engages.
function elVisibleInOwnViewport(el) {
  const vp = el.closest('.board-viewport');
  if (!vp || typeof el.getBoundingClientRect !== 'function') return true;
  const r = el.getBoundingClientRect();
  const v = vp.getBoundingClientRect();
  if (!r.width || !v.width) return true;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  return cx >= v.left && cx <= v.right && cy >= v.top && cy <= v.bottom;
}

function capturePieceEls() {
  const map = new Map();
  for (const el of document.querySelectorAll('[data-piece-id]')) {
    if (el.classList.contains('ghost')) continue;
    const kept = map.get(el.dataset.pieceId);
    if (!kept) {
      map.set(el.dataset.pieceId, { el, rect: el.getBoundingClientRect() });
    } else if (!elVisibleInOwnViewport(kept.el) && elVisibleInOwnViewport(el)) {
      map.set(el.dataset.pieceId, { el, rect: el.getBoundingClientRect() });
    }
  }
  return map;
}

function findPieceEl(pieceId) {
  let first = null;
  for (const el of document.querySelectorAll('[data-piece-id]')) {
    if (el.dataset.pieceId !== pieceId || el.classList.contains('ghost')) continue;
    if (!first) first = el;
    if (elVisibleInOwnViewport(el)) return el;
  }
  return first;
}

// A supply's on-screen rect, for the pool-tracking animations — or
// null when the pool cannot be located: the supply row carries
// data-supply-id (web/render.js) wherever it renders, the stacked
// supplies panel or a board slot alike. The template piece (the
// visible stack/token) is the precise endpoint; the row itself is
// the fallback for a pool whose template is not currently drawn (a
// spawn that just emptied it still shows its "Empty" row). A
// missing or zero-size element — not rendered, hidden — yields null,
// and the caller keeps the appear/vanish behaviour for that step.
function findSupplyRect(supplyId) {
  if (!supplyId) return null;
  for (const row of document.querySelectorAll('[data-supply-id]')) {
    if (row.dataset.supplyId !== supplyId) continue;
    const el = row.querySelector('.piece') || row;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }
  return null;
}

// A piece element's local unit scale: inside a board surface the
// zoom transform scales it, so a screen-space delta converts back
// through the surface's own scale; off-board pieces sit at scale 1.
function elementScale(el) {
  const surface = el.closest('.board-surface');
  if (!surface || !surface.offsetWidth) return 1;
  return surface.getBoundingClientRect().width / surface.offsetWidth || 1;
}

// FLIP one piece from its captured "before" rect to where the new
// render put it: start it visually where it was, then let it travel.
function flipPiece(el, from, durationMs) {
  if (!el || !from) return;
  const now = el.getBoundingClientRect();
  const scale = elementScale(el);
  const dx = (from.rect.left - now.left) / scale;
  const dy = (from.rect.top - now.top) / scale;
  if (dx || dy) {
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      el.style.transition = `transform ${durationMs}ms ease`;
      el.style.transform = '';
    });
  }
}

function animatePlaybackStep(step, before) {
  if (step.type === 'piece_moved' && step.pieceId) {
    flipPiece(findPieceEl(step.pieceId), before.get(step.pieceId), step.durationMs);
  } else if (step.type === 'piece_spawned' && step.pieceId) {
    const el = findPieceEl(step.pieceId);
    if (el) {
      // Drawn from a pool: the real element travels from the pool's
      // on-screen position to the home this render gave it (FLIP,
      // starting from the pool's rect). No pool named, or none
      // locatable on screen: the fade/scale-in it always had.
      const pool = findSupplyRect(step.fromSupply);
      if (pool) {
        flipPiece(el, { rect: pool }, step.durationMs);
      } else {
        el.style.animationDuration = `${step.durationMs}ms`;
        el.classList.add('pb-spawn');
      }
    }
  } else if (step.type === 'piece_spawned' && step.toSupply) {
    // Pool to pool: the spawn was absorbed as stock, so no piece
    // element exists in either render — a token clone built from the
    // drawn prototype flies from the source pool's on-screen position
    // to the destination pool's, centred on each pool, then is
    // removed. Either pool not locatable on screen: the step passes
    // with the counts already ticked in this render (nothing to fly).
    const fromPool = findSupplyRect(step.fromSupply);
    const toPool = findSupplyRect(step.toSupply);
    if (fromPool && toPool && step.spawnProto) {
      const SIZE = 48;
      const clone = document.createElement('div');
      clone.className = 'piece';
      fillPiece(clone, { ...step.spawnProto, id: 'pb-pool-token' });
      clone.classList.add('pb-removal');
      clone.style.left = `${fromPool.left + fromPool.width / 2 - SIZE / 2}px`;
      clone.style.top = `${fromPool.top + fromPool.height / 2 - SIZE / 2}px`;
      clone.style.width = `${SIZE}px`;
      clone.style.height = `${SIZE}px`;
      document.body.appendChild(clone);
      clone.style.transition = `transform ${step.durationMs}ms ease`;
      const dx = (toPool.left + toPool.width / 2) - (fromPool.left + fromPool.width / 2);
      const dy = (toPool.top + toPool.height / 2) - (fromPool.top + fromPool.height / 2);
      requestAnimationFrame(() => {
        clone.style.transform = `translate(${dx}px, ${dy}px)`;
      });
      setTimeout(() => clone.remove(), step.durationMs + 60);
    }
  } else if (step.type === 'piece_removed' && step.pieceId) {
    const from = before.get(step.pieceId);
    if (from) {
      // The real element is gone in the new render: a fixed-position
      // clone at its last rect stands in for the step. Returned to a
      // pool, the clone travels back to the pool's on-screen position
      // over the step and is removed on arrival; with no pool named,
      // or none locatable, it fades away in place, as before.
      const clone = from.el.cloneNode(true);
      clone.classList.add('pb-removal');
      clone.style.left = `${from.rect.left}px`;
      clone.style.top = `${from.rect.top}px`;
      clone.style.width = `${from.rect.width}px`;
      clone.style.height = `${from.rect.height}px`;
      document.body.appendChild(clone);
      const pool = findSupplyRect(step.toSupply);
      if (pool) {
        clone.style.transition = `transform ${step.durationMs}ms ease`;
        const dx = pool.left - from.rect.left;
        const dy = pool.top - from.rect.top;
        requestAnimationFrame(() => {
          clone.style.transform = `translate(${dx}px, ${dy}px)`;
        });
      } else {
        requestAnimationFrame(() => clone.classList.add('pb-removal-out'));
      }
      setTimeout(() => clone.remove(), step.durationMs + 60);
    }
  } else if (step.type === 'counter_changed' && step.counter && step.counter.id) {
    tickCounterValue(step);
  } else if (step.type === 'scorecard_cell_set' && step.scorecard && step.scorecard.id) {
    // The fold already put the new text in the cell in this render;
    // flash the cell so the eye lands on what changed.
    const key = `${step.scorecard.id}:${step.scorecard.row}:${step.scorecard.seat}`;
    for (const el of document.querySelectorAll('[data-cell-key]')) {
      if (el.dataset.cellKey === key) el.classList.add('pb-cell');
    }
  } else if (step.type === 'dice_rolled' && step.pieceIds) {
    // The fold already set the dice to their final faces in this
    // render; the tumble class is the motion that says "these were
    // just rolled". On a dump roll the fold also MOVED the dice (cup
    // → tray): FLIP each one from its captured rect so the other
    // viewers see the dice travel to the tray, tumbling as they land.
    for (const id of step.pieceIds) {
      const el = findPieceEl(id);
      if (el) {
        flipPiece(el, before.get(id), step.durationMs);
        el.classList.add('die-rolling');
      }
    }
  }
}

// The rolling player's own feedback: a brief tumble of the rolled dice
// — the elements wobble (the .die-rolling CSS animation) while their
// shown faces shuffle through the dice's own face lists — resolving
// when the shuffle ends; the caller's poll then re-renders with the
// server's recorded faces, which is what the dice settle on.
function animateDiceTumble(pieceIds) {
  const targets = [];
  for (const id of pieceIds || []) {
    const el = findPieceEl(id);
    if (!el) continue;
    const piece = summary && summary.pieces ? summary.pieces[id] : null;
    targets.push({
      el,
      faceEl: el.querySelector('.die-face'),
      faces: piece && isDieData(piece) ? piece.faces : null,
    });
  }
  if (!targets.length) return Promise.resolve();
  for (const t of targets) t.el.classList.add('die-rolling');
  return new Promise((resolve) => {
    let ticks = 0;
    const iv = setInterval(() => {
      ticks++;
      for (const t of targets) {
        if (t.faceEl && t.faces) {
          t.faceEl.textContent = dieFaceLabel(t.faces[Math.floor(Math.random() * t.faces.length)]);
        }
      }
      if (ticks >= 5) {
        clearInterval(iv);
        // Restore the TRUE faces: the tumble's last random frame is
        // not the roll, and nothing else is guaranteed to re-render
        // after it (a sealed roll changes no server state, so the
        // act() poll that follows finds nothing new and skips its
        // render — the random faces used to sit on screen as if they
        // were the result).
        render();
        resolve();
      }
    }, 90);
  });
}

// Tick a counter row's displayed value from the step's old value to
// its new one across the step (the values themselves are the engine's,
// read from the folded summaries by the runner).
function tickCounterValue(step) {
  const { id, from, to } = step.counter;
  if (from === null || to === null || from === to) return;
  let row = null;
  for (const el of document.querySelectorAll('[data-counter-id]')) {
    if (el.dataset.counterId === id) row = el;
  }
  const valueEl = row ? row.querySelector('.counter-value') : null;
  if (!valueEl) return;
  const started = performance.now();
  const duration = Math.max(60, step.durationMs - 40);
  const tick = (now) => {
    const t = Math.min(1, (now - started) / duration);
    valueEl.textContent = String(Math.round(from + (to - from) * t));
    if (t < 1 && document.contains(valueEl)) requestAnimationFrame(tick);
    else valueEl.textContent = String(to);
  };
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Optimistic moves — apply now, send in the background, reconcile light
// ---------------------------------------------------------------------------
// On open tables (and for the GM's own moves on GM tables) a movement
// used to wait on POST → events → full state → full ledger → re-render
// before the piece moved on screen (~0.5s). Now the movement folds into
// the local state with the engine's own applyEvent and renders at once;
// the POST follows on a serialized chain, and when it settles a LIGHT
// check (one events-feed read) reconciles: if the feed advanced only by
// my own actions, the optimistic state stands and nothing else is
// downloaded. Divergence (someone else acted, an undo rewrote history,
// a spawn resolved differently) or a failed POST falls back to a full
// resync, which visibly undoes the optimistic change.

function optimisticAction(type, payload) {
  if (!username) throw new Error('pick a username first');
  const key = idemKey();
  const at = Date.now();
  const res = applyToSummary(summary, { type, actor: username, payload, key, at });
  if (!res.ok) throw new Error(res.error);
  summary = res.summary;
  entries = appendToLedger(entries, res.before, res.action);
  const job = {
    tableId,
    key,
    type,
    wirePayload: structuredClone(payload),
    cancelled: false,
  };
  unacked.push({ key, type, pieceId: res.action.payload.pieceId || null });
  queuedJobs.push(job);
  render();
  sendChain = sendChain.then(() => runOptimisticSend(job));
}

// Sends still waiting behind the chain — a failure or a divergence
// cancels them all (their premise was the state that just changed).
const queuedJobs = [];

// The sends run one at a time, in the order the moves were made — the
// server's fold order then matches the local fold order exactly.
async function runOptimisticSend(job) {
  const qi = queuedJobs.indexOf(job);
  if (qi >= 0) queuedJobs.splice(qi, 1);
  if (job.cancelled || job.tableId !== tableId) return;
  try {
    await api('POST', `/api/tables/${tableId}/events`, {
      type: job.type,
      actor: username,
      payload: job.wirePayload,
      idempotencyKey: job.key,
    });
  } catch (err) {
    // The move did not land. Drop everything of mine still queued (its
    // premise was the state this move was folded into), show the error,
    // and force a full resync: the optimistic change is visibly undone.
    for (const j of queuedJobs) j.cancelled = true;
    queuedJobs.length = 0;
    unacked = [];
    showMessage(err.message);
    await poll({ force: true }).catch(() => {});
    return;
  }
  await reconcileOptimistic().catch(() => poll({ force: true }).catch(() => {}));
}

async function reconcileOptimistic() {
  const prevSeq = lastSeq;
  const as = username ? `&as=${encodeURIComponent(username)}` : '';
  const { events, latest, pendingVersion } = await api(
    'GET',
    `/api/tables/${tableId}/events?since=${prevSeq}${as}`
  );
  const decision = reconcileDecision({ events, latest, prevSeq, unacked });
  if (decision.confirmed) {
    lastSeq = latest;
    // eventCount is exactly the number of ledger actions (the engine's
    // invariant), so the feed's latest pins the sync version too.
    lastEventCount = latest + 1;
    const confirmed = new Set(decision.confirmedKeys);
    unacked = unacked.filter((u) => !confirmed.has(u.key));
    if (pendingVersion !== lastPendingVersion) {
      // The public state did not move, but the pending list did (a
      // submission or ruling on a GM table): the ledger page carries
      // it — fetch just that, never the state.
      lastPendingVersion = pendingVersion;
      const ledger = await api(
        'GET',
        `/api/tables/${tableId}/ledger?since=${prevSeq}${as}`
      );
      entries = mergeLedgerEntries(entries, ledger.entries);
      pendingEntries = ledger.pending || [];
      render();
    }
    return;
  }
  // The feed holds something my actions don't explain: fall back to a
  // full refresh and drop the rest of my queue — the world changed
  // under it, so its local folds are no longer a safe premise.
  for (const j of queuedJobs) j.cancelled = true;
  queuedJobs.length = 0;
  await poll({ force: true });
}

// Confirmed-path controls that change whose turn it is (end turn,
// approve/reject, undo, pass play) wait for the optimistic queue to
// settle first, so their POST can never overtake a move still in flight.
function settleOptimistic() {
  return sendChain;
}

// ---------------------------------------------------------------------------
// Local draft turns — a non-GM player on a GM table
// ---------------------------------------------------------------------------
// No MOVEMENT is sent while drafting: movements fold into a private
// draft over the public state (web/optimistic.js), the draft's pieces
// render as ordinary solid pieces — locally, the player HAS made
// those moves — and the draft persists in localStorage so a reload on
// this device doesn't lose an in-progress turn. The one exception is
// a ROLL: its faces must be server-generated at the moment of the
// roll, so the roll request goes to the server mid-draft — but it
// SEALS there (the GM alone can see the record) and enters the draft
// by reference only, so the turn is still invisible to the other
// players. The GM sees nothing else of a draft in progress; at
// Submit turn the whole draft goes as ONE batch (POST /submit-turn)
// and only then becomes a pending entry.

function draftMode() {
  return !!(summary && summary.gmMode && username && username !== summary.gmUsername);
}

function draftStorageKey() {
  return `bgs-draft:${tableId}:${username}`;
}

function saveDraft() {
  if (!tableId || !username) return;
  if (draft && draft.actions.length > 0) {
    localStorage.setItem(draftStorageKey(), serializeDraft(draft));
  } else {
    localStorage.removeItem(draftStorageKey());
  }
}

function clearDraft() {
  draft = null;
  draftViewCache = null;
  selectedPieceId = null;
  saveDraft();
}

function maybeLoadDraft() {
  if (draftLoaded || !summary || !tableId || !username) return;
  draftLoaded = true;
  if (!draftMode()) return;
  const restored = restoreDraft(localStorage.getItem(draftStorageKey()));
  if (restored) {
    draft = restored;
    draftViewCache = null;
  }
}

// The client-side mirror of the server's submission gates, checked
// before a movement joins the draft (the server re-checks the whole
// batch at submission — this is the early, friendly copy of the same
// messages).
function draftGateError(type) {
  if (
    SEAT_GATED_TYPES.has(type) &&
    !summary.seats.some((s) => s.username === username)
  ) {
    return `"${username}" holds no seat at this table — claim a seat before moving pieces`;
  }
  // A simultaneous phase (the summary's awaiting shape) replaces the
  // one-at-a-time gates with set membership — the same rules the
  // server applies at submission, in the same words where they meet.
  const phase = summary.awaiting;
  if (phase) {
    if (phase.locked) {
      return 'everyone has submitted this phase — the table is waiting for the GM\'s ruling';
    }
    if (!phase.declared.includes(username)) {
      return `the GM is running a simultaneous phase and you are not in it — waiting on: ${phase.remaining.join(', ')}`;
    }
    if (phase.submitted.includes(username)) {
      return 'you have already submitted this phase — your turn is waiting for the GM\'s ruling along with the others';
    }
    const outside = pendingEntries.find(
      (p) =>
        p.status === 'pending' &&
        !p.open &&
        p.actor !== username &&
        !phase.declared.includes(p.actor)
    );
    if (outside) {
      return `${outside.actor}'s turn is waiting for GM approval — no movements until the GM approves or rejects it`;
    }
    return null;
  }
  const awaitingOther = pendingEntries.find(
    (p) => p.status === 'pending' && !p.open && p.actor !== username
  );
  if (awaitingOther) {
    return `${awaitingOther.actor}'s turn is waiting for GM approval — no movements until the GM approves or rejects it`;
  }
  const mineAwaiting = pendingEntries.find(
    (p) => p.status === 'pending' && !p.open && p.actor === username
  );
  if (mineAwaiting) {
    return 'your previous turn is still waiting for GM approval — you cannot add movements until the GM approves or rejects it';
  }
  // A declared winner ends the game (the GM sets the `winner` marker
  // through their own path when the game ends): the gate speaks of
  // the result, not of a turn nobody has been passed — the old
  // not-passed-play line under a finished game read as something
  // stuck (Tyler, 16 Dec 2026).
  const winner = summary.markers.winner;
  if (winner) {
    return `the game is over — ${winner} wins`;
  }
  const current = summary.markers.current_turn;
  if (!current) {
    return 'the GM has not passed play to anyone yet — no movements until the GM sets whose turn it is';
  }
  if (current !== username) {
    return `not your turn — the GM has passed play to ${current}`;
  }
  return null;
}

function draftAction(type, payload) {
  if (!username) throw new Error('pick a username first');
  const gate = draftGateError(type);
  if (gate) throw new Error(gate);
  if (!draft) draft = createDraft(summaryToState(summary));
  const res = draftApply(draft, {
    type,
    actor: username,
    payload,
    key: idemKey(),
    at: Date.now(),
  });
  if (!res.ok) throw new Error(res.error);
  draftViewCache = null;
  saveDraft();
  render();
}

// A sealed roll, mid-draft (a player on a GM table): the turn is
// private until submitted — dice included — so the roll does NOT
// land on the public table. The client names the dice in the zone
// PER THE DRAFT (the public state may still show them in the tray),
// the server generates the faces and keeps the sealed record, and
// the returned faces fold into the draft as a dice_rolled action
// whose WIRE payload is only the reference ({ rollRef }) — at
// submission the server expands it from the record, in sequence.
// The roller's own screen shows the result at once (the dice dump
// into the tray in the draft, tumbling); the other players see
// nothing until the turn is submitted and approved, when playback
// shows them the whole turn. Undoing the roll step in the draft
// removes the reference; the sealed record itself stays on the
// server, unspent, exactly as the engine keeps it.
async function sealedDraftRoll(comp, onlyIds = null) {
  const gate = draftGateError('dice_rolled');
  if (gate) throw new Error(gate);
  if (!draft) draft = createDraft(summaryToState(summary));
  const state = draftState(draft);
  const dice = Object.values(state.pieces).filter(
    (p) =>
      p.location && p.location.component === comp.id && isDieData(p) &&
      (!onlyIds || onlyIds.includes(p.id))
  );
  if (dice.length === 0) {
    throw new Error(`no dice in ${comp.label} to roll`);
  }
  const res = await api('POST', `/api/tables/${tableId}/roll`, {
    actor: username,
    zone: comp.id,
    pieceIds: dice.map((d) => d.id),
    idempotencyKey: idemKey(),
  });
  if (!res.sealed || !res.rollId) {
    throw new Error('the server did not seal that roll — the turn cannot use an unrecorded result');
  }
  const payload = {
    zone: comp.id,
    rolls: (res.rolls || []).map((r) => ({ pieceId: r.pieceId, face: r.face })),
    rollRef: res.rollId,
  };
  if (res.rollsInto) payload.rollsInto = res.rollsInto;
  const applied = draftApply(draft, {
    type: 'dice_rolled',
    actor: username,
    payload,
    wirePayload: { rollRef: res.rollId },
    key: idemKey(),
    at: Date.now(),
  });
  if (!applied.ok) throw new Error(applied.error);
  draftViewCache = null;
  saveDraft();
  render();
  await animateDiceTumble((res.rolls || []).map((r) => r.pieceId));
}

// The one routing decision every movement gesture goes through: draft
// locally on a GM table (as a non-GM player) — dice exactly like
// every other piece — optimistic elsewhere.
function routeAction(type, payload) {
  cancelPlayback(); // my own gesture cancels any running playback — snap first
  if (draftMode()) return draftAction(type, payload);
  return optimisticAction(type, payload);
}

// My own SUBMITTED pending turn(s), folded over the public state for
// display (web/optimistic.js foldOwnPendingTurns): while the GM's
// ruling is outstanding, the board shows my turn as though approved —
// solid pieces in their post-turn homes, no ghost overlay. Returns
// { view, foldedIds } — the display summary and the pending entries it
// folded (render() excludes exactly those from the ghosts) — or null
// when there is nothing of mine to fold, or when a draft or a playback
// owns the board (both keep their own rendering, ghosts included).
function ownPendingView() {
  if (!summary || !username) return null;
  if (draft && draft.actions.length > 0) return null;
  if (playback) return null;
  if (
    ownPendingViewCache &&
    ownPendingViewCache.summary === summary &&
    ownPendingViewCache.pending === pendingEntries &&
    ownPendingViewCache.username === username
  ) {
    return ownPendingViewCache.result;
  }
  const folded = foldOwnPendingTurns(summary, pendingEntries, username);
  const result =
    folded.foldedIds.size > 0 ? { view: folded.summary, foldedIds: folded.foldedIds } : null;
  ownPendingViewCache = { summary, pending: pendingEntries, username, result };
  return result;
}

// The summary the board actually renders from: with a draft in progress
// it is the public summary with the draft's folded state laid over it —
// the draft's pieces ARE the pieces on this screen, solid and real.
// Below the draft, a running turn playback renders its folded
// mid-playback summary instead of the adopted one. Below that, my own
// submitted pending turn(s) fold over the public state (ownPendingView)
// so a turn awaiting the GM's ruling shows as though approved.
function effectiveSummary() {
  if (draft && draft.actions.length > 0) {
    if (!draftViewCache) draftViewCache = draftState(draft);
    return summaryWithState(summary, draftViewCache);
  }
  if (playback) {
    const mid = playback.runner.currentSummary();
    if (mid) return mid;
  }
  const own = ownPendingView();
  if (own) return own.view;
  return summary;
}

// Submit turn: the whole draft as one batch. On success the turn is the
// server's — the draft clears and only the pending list is refreshed
// (public state provably did not change). On failure the server's
// reason shows and the draft stays exactly as it was, ready to fix.
async function submitDraft() {
  if (!draft || draft.actions.length === 0) {
    throw new Error('your draft is empty — make a move first, then submit the turn');
  }
  const body = draftSubmission(draft, username);
  await api('POST', `/api/tables/${tableId}/submit-turn`, {
    ...body,
    idempotencyKey: idemKey(),
  });
  clearDraft();
  try {
    const prevSeq = lastSeq;
    const as = username ? `&as=${encodeURIComponent(username)}` : '';
    const { latest, pendingVersion } = await api(
      'GET',
      `/api/tables/${tableId}/events?since=${prevSeq}${as}`
    );
    lastSeq = latest;
    // eventCount is exactly the number of ledger actions (the engine's
    // invariant), so the feed's latest pins the sync version too — the
    // submission's ledger note is already counted in it.
    lastEventCount = latest + 1;
    lastPendingVersion = pendingVersion;
    const ledger = await api(
      'GET',
      `/api/tables/${tableId}/ledger?since=${prevSeq}${as}`
    );
    entries = mergeLedgerEntries(entries, ledger.entries);
    pendingEntries = ledger.pending || [];
    render();
  } catch {
    await poll({ force: true }).catch(() => {});
  }
}

function undoDraftAction() {
  if (draft && draftUndo(draft)) {
    draftViewCache = null;
    saveDraft();
    render();
  }
}

function redoDraftAction() {
  if (draft && draftRedo(draft)) {
    draftViewCache = null;
    saveDraft();
    render();
  }
}

function discardDraft() {
  if (!draft || draft.actions.length === 0) return;
  clearDraft();
  render();
}

$('#draft-undo').addEventListener('click', undoDraftAction);
$('#draft-redo').addEventListener('click', redoDraftAction);
$('#discard-draft').addEventListener('click', discardDraft);

// Draft undo/redo on the keyboard too — only while drafting, and never
// while typing in a field (the browser's own text undo wins there).
document.addEventListener('keydown', (e) => {
  if (!draftMode() || !draft) return;
  const target = e.target;
  if (target && (target.closest('input, textarea, select') || target.isContentEditable)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) {
    e.preventDefault();
    undoDraftAction();
  } else if ((key === 'z' && e.shiftKey) || key === 'y') {
    e.preventDefault();
    redoDraftAction();
  }
});

// ---------------------------------------------------------------------------
// Actions — generic movements only
// ---------------------------------------------------------------------------

// The End turn / Submit turn flow — one implementation, two buttons:
// the Table sheet's copy and the floating canvas cluster's copy (the
// canvas-evolution shell, below) both run exactly this.
async function endTurnFlow() {
  if (!username) throw new Error('pick a username first');
  // On a GM table the button is "Submit turn": it sends the local
  // draft as one batch (and nothing else — there is no server-side
  // draft for end-turn to close any more).
  if (draftMode()) {
    await submitDraft();
    return;
  }
  await settleOptimistic();
  // Open table: ending a turn is a social signal, not a gate — anyone
  // can still move anything afterwards, me included. Record it in the
  // ledger as an annotation (the generic vocabulary), flagged
  // signal: 'end_turn' so the other players' pages can toast it; the
  // ordinary end-turn call below then closes my entry, so the moves
  // list reads as one finished turn. (The end-turn endpoint alone
  // could not carry this: it creates no entry of its own — with no
  // open entry it is a no-op, and with one open it would silently
  // close it, possibly another player's.) On a GM table this button's
  // confirmed path is unchanged — for the GM it closes their entry,
  // and a player's submission is the draft flow above.
  if (summary && !summary.gmMode) {
    await sendAction('annotation', {
      text: `${username} ended their turn`,
      signal: 'end_turn',
    });
  }
  await api('POST', `/api/tables/${tableId}/end-turn`, {
    actor: username,
    idempotencyKey: idemKey(),
  });
}

$('#end-turn').addEventListener('click', () => act(endTurnFlow));

// "Pass turn" is UI sugar over two generic operations: set the current_turn
// marker to the next claimed player, then close my ledger entry.
$('#pass-turn').addEventListener('click', () =>
  act(async () => {
    await settleOptimistic();
    const claimed = summary.seats.filter((s) => s.username).map((s) => s.username);
    if (claimed.length === 0) throw new Error('no seats claimed yet');
    const current = summary.markers.current_turn;
    const idx = claimed.indexOf(current);
    const next = claimed[(idx + 1) % claimed.length];
    await sendAction('marker_set', { key: 'current_turn', value: next });
    await api('POST', `/api/tables/${tableId}/end-turn`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

$('#undo-turn').addEventListener('click', () =>
  act(async () => {
    await settleOptimistic();
    await api('POST', `/api/tables/${tableId}/undo`, { actor: username });
  })
);

// Start: the seated player's press declares the table ready-to-start
// (its own route, like chat — a declaration, never a movement). The
// render above swaps the button for the waiting note once the
// marker lands.
$('#start-game').addEventListener('click', () =>
  act(async () => {
    await api('POST', `/api/tables/${tableId}/start`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

// --- Chat ----------------------------------------------------------------------
// A message posts through its own route and lands as a standalone
// ledger entry at once — it is NOT a movement: it never joins a turn
// draft, never waits on the GM, and never disturbs an in-progress
// draft (chat changes no game state, so the optimistic/draft
// machinery is bypassed entirely). Posting deliberately does not go
// through act(): chatting must not cancel a playback in progress.
// Enter in the input sends, like the button.
async function postChatMessage() {
  try {
    showMessage('');
    if (!username) throw new Error('pick a username first');
    if (!tableId) throw new Error('open a table first');
    const text = $('#chat-text').value.trim();
    if (!text) throw new Error('write the message first');
    await api('POST', `/api/tables/${tableId}/chat`, {
      actor: username,
      text,
      idempotencyKey: idemKey(),
    });
    $('#chat-text').value = '';
    await poll(); // show the message (and anything else new) at once
  } catch (err) {
    showMessage(err.message);
  }
}

$('#send-chat').addEventListener('click', postChatMessage);
$('#chat-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    postChatMessage();
  }
});

// The ledger view filter: three buttons, one active. Switching is
// purely local — the stored entries are re-rendered through the
// filter; nothing is fetched.
for (const view of ['all', 'chat', 'ledger']) {
  $(`#ledger-view-${view}`).addEventListener('click', () => {
    ledgerView = view;
    saveLedgerView(localStorage, view);
    render();
  });
}

// --- GM controls (GM-run tables) ---------------------------------------------
// Approve: the pending turn folds into the public state and ledger.
// Reject: it goes back to the player with the GM's reason attached.
async function approvePending(pendingId) {
  await settleOptimistic();
  await api('POST', `/api/tables/${tableId}/approve-turn`, { actor: username, pendingId });
}

async function rejectPending(pendingId) {
  const text = prompt('Why is this turn rejected? The player will see this note.');
  if (!text || !text.trim()) throw new Error('a rejection needs a reason');
  await settleOptimistic();
  await api('POST', `/api/tables/${tableId}/reject-turn`, {
    actor: username,
    pendingId,
    text: text.trim(),
  });
}

// Pass play: the GM sets the generic current_turn marker to a seated player
// (and closes their own ledger entry, like the ordinary Pass turn sugar).
$('#pass-play-btn').addEventListener('click', () =>
  act(async () => {
    const target = $('#pass-target').value;
    if (!target) throw new Error('no seated player to pass to yet');
    await settleOptimistic();
    await sendAction('marker_set', { key: 'current_turn', value: target });
    await api('POST', `/api/tables/${tableId}/end-turn`, {
      actor: username,
      idempotencyKey: idemKey(),
    });
  })
);

// A completed drag/tap-drop: routed to the local draft on a GM table
// (as a non-GM player) or to the optimistic path everywhere else. Both
// apply locally at once and throw synchronously on a local validation
// failure, so act() can show the reason and nothing is sent.
function completeMove(drag, to) {
  if (drag.kind === 'spawn') {
    routeAction('piece_spawned', { fromSupply: drag.supplyId, to });
  } else {
    routeAction('piece_moved', { pieceId: drag.pieceId, to });
  }
}

// ---------------------------------------------------------------------------
// Board viewports — zoom & pan over a board surface
// ---------------------------------------------------------------------------
// The live state and pointer wiring live in the shared board
// environment (web/boardenv.js — createBoardEnv above): fit on first
// sight, wheel zoom around the cursor, the buttons zoom around the
// centre / refit, dragging EMPTY board background pans, two-finger
// pinch zooms on touch. render()'s mount pass registers each freshly
// rendered viewport with it, once the element is in the document and
// can be measured.

// ---------------------------------------------------------------------------
// The canvas-evolution shell (Tyler, 16 Dec 2026)
// ---------------------------------------------------------------------------
// The table screen is a fixed shell: slim header (hamburger, game
// name, turn pill), the canvas filling the rest, and a chat bar along
// the bottom. The old side panel lives in a bottom SHEET that pops up
// over the canvas (Admin / Table / Log tabs); the turn actions sit in
// a slim bar of their own directly above the chat bar (Tyler, 18 Dec
// 2026 — they used to float on the canvas), when the table has a
// canvas — a table with no board keeps them in the sheet, as before.
// The legend strip sits on the canvas (overlaid at its top-left) when
// a board carries it into a viewport, and in the flow of the board
// column when there is no board.
//
// The legend element is created ONCE and held by reference: render()
// rebuilds the components area wholesale, so each render's mount pass
// moves it into the freshly built viewport — an element held in a
// variable survives the rebuild that would otherwise sweep it away
// with the old viewport. The action cluster needs no such ferrying:
// its home is the shell itself, inserted before the chat bar below.

const legendEl = $('#canvas-legend');

const clusterEl = document.createElement('div');
clusterEl.className = 'board-actions';
clusterEl.hidden = true;
const floatEndTurn = document.createElement('button');
floatEndTurn.type = 'button';
floatEndTurn.id = 'float-end-turn';
floatEndTurn.className = 'act-primary';
floatEndTurn.textContent = 'End turn';
floatEndTurn.addEventListener('click', () => act(endTurnFlow));
const floatDraftUndo = document.createElement('button');
floatDraftUndo.type = 'button';
floatDraftUndo.id = 'float-draft-undo';
floatDraftUndo.textContent = '↩';
floatDraftUndo.title = 'Undo draft step';
floatDraftUndo.setAttribute('aria-label', 'Undo draft step');
floatDraftUndo.addEventListener('click', undoDraftAction);
const floatDraftRedo = document.createElement('button');
floatDraftRedo.type = 'button';
floatDraftRedo.id = 'float-draft-redo';
floatDraftRedo.textContent = '↪';
floatDraftRedo.title = 'Redo draft step';
floatDraftRedo.setAttribute('aria-label', 'Redo draft step');
floatDraftRedo.addEventListener('click', redoDraftAction);
const floatDiscardDraft = document.createElement('button');
floatDiscardDraft.type = 'button';
floatDiscardDraft.id = 'float-discard-draft';
floatDiscardDraft.textContent = 'Discard';
floatDiscardDraft.addEventListener('click', discardDraft);
// Replay last turn rides in the cluster too, as a rewind arrow
// (Tyler, 16 Dec 2026): it left the sheet's Table
// view — replay is a canvas act, watched on the board it replays.
// Wired directly rather than through act(), like the sheet button
// before it: replay is view-only, and act() would cancel the very
// playback the button starts.
const floatReplay = document.createElement('button');
floatReplay.type = 'button';
floatReplay.id = 'float-replay-turn';
floatReplay.textContent = '↺';
floatReplay.title = 'Replay last turn';
floatReplay.setAttribute('aria-label', 'Replay last turn');
floatReplay.addEventListener('click', () => replayLastTurn());
clusterEl.append(floatDraftUndo, floatDraftRedo, floatDiscardDraft, floatEndTurn, floatReplay);
// The cluster's one home: a slim bar in the shell directly above the
// chat bar (body is a flex column — header, canvas, this bar, chat
// bar). It is placed once and never moves; render() only toggles its
// visibility. The sheet (fixed, z-index 90) covers it when open,
// exactly as it covers the canvas. Placement is by re-append: the
// cluster then the chat bar are appended to the body in that order,
// which puts the bar immediately before the chat bar among the
// in-flow children (the sheet, scrim and toasts are fixed and do not
// take part in the flow) — appendChild is used rather than
// ChildNode.before so the test harness's DOM shim, which implements
// only appendChild moves, places it the same way.
document.body.appendChild(clusterEl);
document.body.appendChild($('#chat-bar'));

// --- The bottom sheet ---------------------------------------------------------
// One sheet, three views (Tyler, 16 Dec 2026): Admin (the GM's manual
// tools), Table (info, seats, counters) and Log (chat and the ledger
// as ONE stream, split only by its All / Chat only / Ledger only
// filter — the old Chat and Ledger tabs were the same list twice).
// It is page chrome, not board: render() refreshes its contents but
// never its open/closed state or the chosen view — those are the
// reader's, kept here.

let sheetOpen = false;
let sheetView = 'table'; // 'admin' | 'table' | 'log'

function applySheet() {
  $('#sheet').hidden = !sheetOpen;
  $('#sheet-scrim').hidden = !sheetOpen;
  $('#sheet-admin-view').hidden = sheetView !== 'admin';
  $('#sheet-table-view').hidden = sheetView !== 'table';
  $('#sheet-log-view').hidden = sheetView !== 'log';
  for (const view of ['admin', 'table', 'log']) {
    const btn = $(`#sheet-tab-${view}`);
    if (btn) {
      btn.classList.toggle('active', view === sheetView);
      btn.setAttribute('aria-pressed', String(view === sheetView));
    }
  }
}

function openSheet(view) {
  if (view) sheetView = view;
  sheetOpen = true;
  applySheet();
}

function closeSheet() {
  sheetOpen = false;
  applySheet();
}

for (const view of ['admin', 'table', 'log']) {
  $(`#sheet-tab-${view}`).addEventListener('click', () => openSheet(view));
}
$('#sheet-close').addEventListener('click', closeSheet);
$('#sheet-scrim').addEventListener('click', closeSheet);
$('#chat-bar-open').addEventListener('click', () => openSheet('log'));
$('#chat-bar-table').addEventListener('click', () => openSheet('table'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheetOpen) closeSheet();
});
applySheet();

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function isPicked(drag) {
  if (!pickedUp || !drag) return false;
  return pickedUp.kind === drag.kind && pickedUp.pieceId === drag.pieceId && pickedUp.supplyId === drag.supplyId;
}

function readDrag(e) {
  try {
    return JSON.parse(e.dataTransfer.getData('text/plain'));
  } catch {
    return null;
  }
}

function addDropTarget(el, onDrop) {
  // A handler may carry a `canDrop(drag)` predicate (the supply drop
  // does — see env.supplyDrop): a drag it refuses is not a drop here
  // AT ALL. The dragover is not prevented (the browser shows the
  // no-drop cursor and the drop event never fires), no highlight is
  // shown, a drop that somehow still lands is ignored, and a tap-drop
  // onto the target just puts the piece back down. The refusal is
  // judged from the table's own declarations, so the gesture itself
  // is impossible — not merely rejected after the fact.
  const refuses = (drag) =>
    !!(drag && typeof onDrop.canDrop === 'function' && !onDrop.canDrop(drag));
  el.addEventListener('dragover', (e) => {
    if (refuses(activeDrag)) {
      el.classList.remove('drop-target');
      return;
    }
    e.preventDefault();
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop-target');
    activeDrag = null;
    const drag = readDrag(e);
    if (drag && !refuses(drag)) act(() => onDrop(drag, e));
  });
  el.addEventListener('click', () => {
    if (pickedUp) {
      const drag = pickedUp;
      pickedUp = null;
      if (refuses(drag)) {
        render(); // refused: the piece is simply put back down
        return;
      }
      act(() => onDrop(drag, null));
      return;
    }
    // Nothing in hand: a SELECTED toolbar piece is the tap-move
    // source. Its tap selected it (and opened its toolbar) rather
    // than picking it up — selection is a deliberate in-place state,
    // the toolbar's presses re-orient the piece where it stands —
    // so the move completes here, on a tap landing on the target's
    // own surface, exactly as a tap-drop completes for an in-hand
    // piece (Tyler's Railroad Ink report, 18 Dec 2026: tap-tap did
    // nothing for rotate/flip tiles; only drag worked). A tap
    // landing on a PIECE never takes this path — piece taps keep
    // their own meanings — so working one tile's toolbar and then
    // tapping another piece can never move the first tile by
    // accident. And a selected piece already standing in this
    // target is left alone: the tap is not a re-drop into its own
    // zone. Handlers declare where they land a piece in a `target`
    // property ({ component, cell? } — env.zoneDrop / gridDrop /
    // supplyDrop), the same way supplyDrop declares `canDrop`.
    if (!selectedPieceId) return;
    const t = onDrop.target;
    if (t && t.component) {
      const cur = (effectiveSummary().pieces[selectedPieceId] || {}).location;
      if (cur && cur.component === t.component &&
        (t.cell == null || cur.cell === t.cell)) return;
    }
    const drag = { kind: 'piece', pieceId: selectedPieceId };
    if (refuses(drag)) return;
    act(() => onDrop(drag, null));
  });
}

function piecesAt(componentId, cell) {
  return Object.values(effectiveSummary().pieces).filter(
    (p) => p.location.component === componentId && (cell == null || p.location.cell === cell)
  );
}

// Arrival ranks for `sort: 'arrival'` zones (web/render.js): a piece's
// rank is the ledger sequence of the LAST action that placed it — a
// spawn or a move — so within a zone the ranks read as the order the
// pieces arrived there, and the newest arrival ranks highest. Derived
// from the committed ledger the page already holds; a removal clears
// the rank (a later re-spawn earns a fresh one). A piece with no rank
// was placed by a local fold ahead of the ledger — a draft or submitted
// turn of mine — and the renderer settles those last, as the newest.
function arrivalRanks() {
  const ranks = new Map();
  for (const entry of entries) {
    for (const a of entry.actions || []) {
      const p = a.payload || {};
      if ((a.type === 'piece_spawned' || a.type === 'piece_moved') && p.pieceId) {
        if (typeof a.seq === 'number') ranks.set(p.pieceId, a.seq);
      } else if (a.type === 'piece_removed' && p.pieceId) {
        ranks.delete(p.pieceId);
      }
    }
  }
  return ranks;
}

// --- Ghost pieces (pending GM turns) ----------------------------------------
// A pending turn's pieces are NOT in the public state, so without this the
// player who made the moves sees an unchanged board and taps again. The
// ghost fold (web/ghost.js) works out what my visible pending turn(s) would
// add/move/remove, and those pieces are drawn translucent with a dashed
// outline — visible only here, because the server only ever sends a viewer
// their own pending entries (plus, for the GM, everyone else's). The
// element builders themselves live in web/render.js, shared with the
// component gallery.
//
// The exception is the viewer's OWN submitted turn (Tyler, 16 Dec
// 2026): that folds into the effective summary itself (ownPendingView)
// and renders as solid final state, so it never reaches the ghosts at
// all. What still ghosts: open (still-collecting) entries, an own entry
// whose actions no longer fold cleanly onto the current state, and —
// for the GM — other players' submitted turns.

// A scorecard cell being edited right now: render() rebuilds the
// components wholesale, so a poll landing mid-edit would destroy the
// input and the uncommitted text with it. Capture the edit (which
// cell, the text as typed, the caret) before the rebuild and restore
// it after — the commit still happens on blur/Enter as usual.
function captureCellEdit() {
  const el = document.activeElement;
  if (!el || !el.classList || !el.classList.contains('scorecard-cell')) return null;
  return {
    scorecardId: el.dataset.scorecardId,
    row: el.dataset.row,
    seat: el.dataset.seat,
    value: el.value,
    start: el.selectionStart,
    end: el.selectionEnd,
  };
}

function restoreCellEdit(saved) {
  if (!saved) return;
  for (const el of document.querySelectorAll('.scorecard-cell')) {
    if (
      el.dataset.scorecardId === saved.scorecardId &&
      el.dataset.row === saved.row &&
      el.dataset.seat === saved.seat
    ) {
      el.value = saved.value;
      el.focus();
      try {
        el.setSelectionRange(saved.start, saved.end);
      } catch {
        /* the caret is a nicety; focus + text are the substance */
      }
      return;
    }
  }
}

// The client mirror of the engine's rollPermittedError: may the
// current viewer roll this zone's dice at all? (The engine enforces
// the same rule in the roll operations — this only decides whose
// controls are drawn.) No `rollBy` declaration — or "any" — is the
// sandbox default: anyone may roll.
function rollAllowedFor(comp) {
  if (!comp || comp.rollBy == null || comp.rollBy === 'any') return true;
  if (!username) return false;
  if (comp.rollBy === 'gm') return !!(summary && summary.gmMode && summary.gmUsername === username);
  if (comp.rollBy === 'seated') {
    return !!summary && (summary.seats || []).some((s) => s.username === username);
  }
  return true;
}

// The actions the piece toolbar offers for a piece, computed from the
// piece's own declared capabilities and the table's gates: rotate each
// way (its prototype declared `rotate`), flip (declared `flip`), and —
// for a die standing in a DICE TRAY — a reroll, when the tray offers
// rolls at all and this viewer may roll them. Order is the toolbar's
// order. A piece with none of these gets no toolbar (and keeps the
// ordinary pick-up tap).
function pieceActionsFor(piece) {
  const actions = [];
  if (!piece) return actions;
  if (piece.rotate === true) {
    actions.push({ id: 'rotate-left', icon: '⟲', label: 'Rotate left' });
    actions.push({ id: 'rotate-right', icon: '⟳', label: 'Rotate right' });
  }
  if (piece.flip === true) {
    actions.push({ id: 'flip', icon: '⇋', label: 'Flip' });
  }
  if (isDieData(piece) && piece.location && summary) {
    const zone = (summary.components || []).find((c) => c.id === piece.location.component);
    if (zone && zone.tray === true && zone.roll !== false && rollAllowedFor(zone)) {
      actions.push({ id: 'reroll', icon: '↻', label: 'Reroll this die' });
    }
  }
  return actions;
}

// Roll a zone's dice — all of them, or only the named subset (a tray
// die's toolbar reroll). Always the server's roll; where it lands
// follows the table (public at once, or sealed into the local draft),
// exactly as the zone's own Roll control has always behaved.
function rollZoneDice(comp, onlyIds = null) {
  act(async () => {
    if (!username) throw new Error('pick a username first');
    if (draftMode()) {
      await sealedDraftRoll(comp, onlyIds);
      return;
    }
    await settleOptimistic();
    const res = await api('POST', `/api/tables/${tableId}/roll`, {
      actor: username,
      zone: comp.id,
      ...(onlyIds ? { pieceIds: onlyIds } : {}),
      idempotencyKey: idemKey(),
    });
    await animateDiceTumble((res.rolls || []).map((r) => r.pieceId));
  });
}

// A toolbar button was pressed. Rotate/flip are ordinary movements of
// the new orientation (the piece_oriented movement — routed like any
// move: into the draft on a GM table, optimistic elsewhere), computed
// from the piece's CURRENT orientation in the effective state; a
// reroll goes through the roll path for that one die. The selection
// stays open across the re-render so a player can turn a tile twice
// in a row; it clears itself when the piece leaves the board.
function runPieceAction(piece, actionId) {
  if (actionId === 'reroll') {
    if (!summary) return;
    const zone = (summary.components || []).find(
      (c) => piece.location && c.id === piece.location.component
    );
    if (zone) rollZoneDice(zone, [piece.id]);
    return;
  }
  act(() => {
    const current = effectiveSummary().pieces[piece.id] || piece;
    const facing = Number.isInteger(current.facing) ? current.facing : 0;
    const flipped = current.flipped === true;
    if (actionId === 'rotate-left') {
      routeAction('piece_oriented', { pieceId: piece.id, facing: (facing + 3) % 4, flipped });
    } else if (actionId === 'rotate-right') {
      routeAction('piece_oriented', { pieceId: piece.id, facing: (facing + 1) % 4, flipped });
    } else if (actionId === 'flip') {
      routeAction('piece_oriented', { pieceId: piece.id, facing, flipped: !flipped });
    }
  });
}

function render() {
  if (!summary) return;
  // A selection whose piece has left the board (removed, or the table
  // changed under it) closes its toolbar by itself.
  if (selectedPieceId && !summary.pieces[selectedPieceId]) selectedPieceId = null;
  const cellEdit = captureCellEdit();
  // The board renders from the EFFECTIVE summary: the public state, or
  // — while I am drafting a turn on a GM table — my local draft folded
  // over it, its pieces solid and ordinary. A SUBMITTED turn of mine
  // folds the same way (ownPendingView): it shows as though approved.
  // Ghosts are computed against the PUBLIC pieces only, and only for
  // the pending entries the fold did not take: an open entry, one whose
  // actions no longer fold cleanly, or — as GM — another player's
  // submitted turn awaiting my ruling.
  const vs = effectiveSummary();
  const components = vs.components;
  const byKind = (kind) => components.filter((c) => c.kind === kind);

  const ownFold = ownPendingView();
  const ghostEntries = (
    draft && draft.actions.length > 0
      ? pendingEntries.filter((p) => !(p.actor === username && p.open))
      : pendingEntries
  ).filter((p) => !(ownFold && p && ownFold.foldedIds.has(p.id)));
  const ghostView = computeGhosts(summary.pieces, ghostEntries, username);
  const ghostsAt = (componentId, cell) =>
    ghostView.ghosts.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  const removedAt = (componentId, cell) =>
    ghostView.removed.filter(
      (g) => g.piece.location.component === componentId && (cell == null || g.piece.location.cell === cell)
    );
  const legend = $('#ghost-legend');
  const gl = ghostLegend(ghostView);
  legend.hidden = !gl.show;
  if (gl.show) legend.textContent = gl.text;

  // --- Header: the game's name and the turn pill -------------------------
  $('#game-title').textContent = summary.setupName || '';
  // The pill derives from the LIVE pending list, not the summary's
  // copy: a submission advances the sync watermarks past itself (the
  // public state provably did not move), so the summary's pending
  // field can lag one ruling behind pendingEntries, which the
  // submission path itself refreshes.
  const pill = turnPillText({ ...summary, pending: pendingEntries }, username);
  const pillEl = $('#turn-pill');
  pillEl.hidden = !pill;
  if (pill) pillEl.textContent = pill;

  // --- Canvas legend strip -------------------------------------------------
  // One chip per seat when the setup declares seat symbols (render.js
  // legendItems decides whether the strip earns its place at all).
  // The chips are rebuilt here; the strip ELEMENT is the held
  // legendEl, and the mount pass below moves it into the board
  // viewport (or leaves it in the board column's flow).
  const chips = legendItems(summary);
  legendEl.innerHTML = '';
  legendEl.hidden = chips.length === 0;
  for (const chip of chips) {
    const el = document.createElement('span');
    el.className = 'legend-chip' + (chip.isCurrent ? ' current' : '');
    el.textContent = chip.symbol ? `${chip.symbol} ${chip.name}` : chip.name;
    legendEl.appendChild(el);
  }

  // The builders in web/render.js draw everything below; this env wires
  // them to the live table (pick-up state, drop targets, server actions).
  // The view also carries the seats: builders substitute a claiming
  // player's name into their seat-owned components' labels at display
  // time (web/render.js's componentDisplayLabel).
  // A public piece a pending turn takes away from its public location
  // (removed outright, or moved elsewhere) is drawn by its crossed
  // origin marker INSTEAD of the solid piece: the view's piecesAt
  // hides the solid copy wherever a marker sits, so the piece renders
  // exactly once at its origin — ghosted, with the cross on it —
  // rather than solid with an extra ghost added beside it.
  const viewPiecesAt = (componentId, cell) => {
    const marked = new Set(
      ghostView.removed
        .filter(
          (g) =>
            g.piece.location &&
            g.piece.location.component === componentId &&
            (cell == null || g.piece.location.cell === cell)
        )
        .map((g) => g.piece.id)
    );
    const all = piecesAt(componentId, cell);
    return marked.size === 0 ? all : all.filter((p) => !marked.has(p.id));
  };
  const ranks = arrivalRanks();
  const view = {
    piecesAt: viewPiecesAt, ghostsAt, removedAt, seats: vs.seats, markers: vs.markers,
    arrivalRank: (piece) => ranks.get(piece.id),
  };
  const env = {
    isPicked,
    anyPicked: () => pickedUp !== null,
    // The setup's surface declaration (the mat): its canvas colour
    // and image, snapshotted into the summary at creation. The
    // board builder resolves them ahead of any legacy board colour
    // (render.js's canvasColorOf / canvasImageOf); both are simply
    // undefined on a table whose setup declares neither.
    canvasColor: summary.canvasColor,
    canvasImage: summary.canvasImage,
    // A tap landed on a piece sitting inside a drop target while another
    // piece was in hand: the builders routed it to that target's drop
    // handler — complete the drop with the in-hand piece. The drop event
    // is null, so zone drops land position-less and arrange in the zone
    // grid, exactly like a tap on the target's own empty area.
    completeTapDrop: (onDrop) => {
      if (!pickedUp) return false;
      // A target whose handler refuses this drag (a foreign supply —
      // see env.supplyDrop) does not complete the drop: the tap falls
      // through to the tapped element's own behaviour, and no movement
      // is recorded.
      if (typeof onDrop.canDrop === 'function' && !onDrop.canDrop(pickedUp)) return false;
      const drag = pickedUp;
      pickedUp = null;
      act(() => onDrop(drag, null));
      return true;
    },
    dragStarted: (drag) => {
      activeDrag = drag;
    },
    dragEnded: () => {
      activeDrag = null;
    },
    togglePick: (drag) => {
      pickedUp = isPicked(drag) ? null : drag;
      render();
    },
    wireDrop: addDropTarget,
    // Dropping onto a supply is the pool gesture, in both directions:
    // a SPAWN drag (a token picked up out of another pool) dropped here
    // moves the token pool to pool — one piece_spawned whose `to` names
    // this supply, absorbed as stock; a PIECE drag dropped here puts
    // the piece into this pool — a plain piece_removed when this pool
    // is the piece's own origin (the return it always was), otherwise
    // piece_removed with `toSupply` naming this pool. Dropping a pool's
    // own template back onto itself is a no-op (the drag just cancels).
    // The handler carries a `canDrop` predicate judged by the engine's
    // own supply-membership rule (shared/engine.js supplyAccepts): a
    // supply only ever accepts its OWN declared piece kind, so while a
    // foreign token is in hand this supply is not a drop target at
    // all — no highlight, no drop, no tap-drop (addDropTarget and
    // completeTapDrop consult the predicate). The engine's fold
    // refuses the same movements as a backstop.
    supplyDrop: (supply) => {
      const onDrop = (drag) => {
        if (drag.kind === 'spawn') {
          if (drag.supplyId === supply.id) return;
          routeAction('piece_spawned', {
            fromSupply: drag.supplyId,
            to: { component: supply.id },
          });
          return;
        }
        if (drag.kind !== 'piece') return;
        const piece = effectiveSummary().pieces[drag.pieceId];
        if (!piece) return;
        if (piece.fromSupply === supply.id) {
          routeAction('piece_removed', { pieceId: piece.id });
        } else {
          routeAction('piece_removed', { pieceId: piece.id, toSupply: supply.id });
        }
      };
      onDrop.canDrop = (drag) => {
        if (!drag) return false;
        if (drag.kind === 'spawn') {
          if (drag.supplyId === supply.id) return true; // self-drop: a no-op cancel
          const source = components.find((c) => c.id === drag.supplyId);
          if (!source || source.kind !== 'supply') return false;
          const proto = Array.isArray(source.pieces)
            ? source.pieces[source.pieces.length - 1]
            : source.piece;
          return supplyAccepts(supply, proto, source.id);
        }
        if (drag.kind === 'piece') {
          const piece = effectiveSummary().pieces[drag.pieceId];
          if (!piece) return false;
          return supplyAccepts(supply, piece, piece.fromSupply || null);
        }
        return false;
      };
      // Declared for the tap wiring, like zoneDrop/gridDrop (a
      // located piece never stands IN a supply, so the selected-piece
      // fallback's already-here check simply never trips on it).
      onDrop.target = { component: supply.id };
      return onDrop;
    },
    gridDrop: (comp, idx) => {
      const onDrop = (drag) => completeMove(drag, { component: comp.id, cell: idx });
      // Where this handler lands a piece, declared for the tap
      // wiring (addDropTarget's selected-piece fallback leaves a
      // piece already standing in its target alone).
      onDrop.target = { component: comp.id, cell: idx };
      return onDrop;
    },
    zoneDrop: (comp, zone) => {
      const onDrop = (drag, e) => {
        let to = { component: comp.id };
        // A BARE zone is one cell of a printed grid (declared display:
        // no chrome of its own, the board's background art shows
        // through). A spot inside a single cell is meaningless — the
        // piece dropped there fills the cell — so a drop onto a bare
        // zone lands POSITION-LESS, exactly like a tap-drop, and the
        // piece arranges in the zone's flow grid (a square tile fills
        // the cell exactly). Recording the pointer's within-cell
        // fractions instead left the tile rendered at that offset,
        // straddling the printed grid lines (Tyler's live Railroad Ink
        // playtest, 17 Dec 2026). Every other zone keeps the fractional
        // free positioning a drop has always carried — dealt cards and
        // nobles are spread by chosen spots, and pools read where a
        // token was put down. Declared, never inferred: only a zone
        // whose setup declares `bare: true` snaps.
        if (e && comp.bare !== true) {
          const rect = zone.getBoundingClientRect();
          to = {
            component: comp.id,
            x: Math.round(((e.clientX - rect.left) / rect.width) * 100) / 100,
            y: Math.round(((e.clientY - rect.top) / rect.height) * 100) / 100,
          };
        }
        return completeMove(drag, to);
      };
      onDrop.target = { component: comp.id };
      return onDrop;
    },
    claimSeat: (seat) => act(() => sendAction('seat_claimed', { seat: seat.id, username })),
    counterDelta: (counter, delta) =>
      act(() => routeAction('counter_changed', { counterId: counter.id, delta })),
    // A scorecard cell edit is an ordinary movement: routed like any
    // other — optimistic on open tables (and for the GM), into the
    // local draft for a player on a GM table, so filling in your score
    // is part of the turn you submit for approval.
    scorecardCellSet: (comp, row, seat, text) =>
      act(() => routeAction('scorecard_cell_set', { scorecardId: comp.id, row, seat, text })),
    // The scorecard fold: the viewer's remembered tap wins; an
    // untouched card starts by the width default (folded on phones).
    scorecardOpen: (comp) => {
      const tapped = scorecardFoldOpen.get(comp.id);
      return tapped !== undefined ? tapped : scorecardDefaultOpen();
    },
    scorecardFoldToggled: (comp, open) => { scorecardFoldOpen.set(comp.id, open); },
    rollDice: (comp) => {
      // Rolling is always the server's — the client can never choose
      // a face — but WHERE the result lands depends on the table. On
      // an open table (and for the GM) the roll is public at once: a
      // standalone ledger entry, the tumble on the current elements,
      // act()'s poll settling the render on the recorded faces. For a
      // player drafting on a GM table the turn is private until
      // submitted, so the roll SEALS (sealedDraftRoll above): the
      // server records the faces, the draft folds them in by
      // reference, and the other players learn the result only when
      // the approved turn plays back for them. rollZoneDice (above)
      // is that whole path; the tray's reroll button and a tray die's
      // toolbar reroll ride it too.
      rollZoneDice(comp);
    },
    // The piece toolbar's wiring (render.js draws it; the capability
    // computation and the actions live here with the table state).
    rollAllowed: (comp) => rollAllowedFor(comp),
    pieceActions: (piece) => pieceActionsFor(piece),
    selectedPieceId: () => selectedPieceId,
    togglePieceSelection: (piece) => {
      selectedPieceId = selectedPieceId === piece.id ? null : piece.id;
      render();
    },
    runPieceAction: (piece, actionId) => runPieceAction(piece, actionId),
    approve: (p) => act(() => approvePending(p.id)),
    reject: (p) => act(() => rejectPending(p.id)),
    // Board viewports: render.js draws the surface and controls from this
    // state; the pointer wiring happens in the mount pass below.
    boardTransform: boardEnv.boardTransform,
    zoomIn: boardEnv.zoomIn,
    zoomOut: boardEnv.zoomOut,
    zoomFit: boardEnv.zoomFit,
    wireViewport: () => {}, // wired in the mount pass, once measurable
  };

  // --- Board placement --------------------------------------------------------
  // Components a board claims (their `at` names it, or the only board)
  // render on its surface; everything else renders stacked, as before.
  const boards = byKind('board');
  const onBoard = new Set();
  for (const b of boards) {
    for (const comp of components) {
      if (placedOnBoard(comp, b)) onBoard.add(comp.id);
    }
  }

  // --- Supplies -------------------------------------------------------------
  const suppliesEl = $('#supplies');
  suppliesEl.innerHTML = '';
  for (const supply of byKind('supply')) {
    if (onBoard.has(supply.id)) continue; // placed supplies live on the board
    suppliesEl.appendChild(supplyRowEl(supply, env, view.seats));
  }

  // --- Canvas split views ---------------------------------------------------
  // When the table's setup declared canvas views + a split (the
  // summary carries the snapshot), the FIRST board renders as panes —
  // one camera per pane over the same board scene — instead of the
  // single canvas. No declaration: splitBoard stays null and every
  // board renders exactly as it always has.
  const splitDecl = splitDeclarationOf(summary);
  const splitBoard = splitDecl && boards.length > 0 ? boards[0] : null;
  if (splitBoard) {
    const key = `${tableId}|${JSON.stringify(splitDecl)}`;
    if (!splitPanes || splitPanesKey !== key) {
      splitPanes = createSplitPanes({
        views: splitDecl.views,
        split: splitDecl.split,
        getSeats: () => summary.seats || [],
        username,
        storage: localStorage,
        setupId: summary.setupId,
        surfaceColor: canvasColorOf(summary.canvasColor, splitBoard),
        // The live table carries the Layout override (Auto /
        // Stacked / Side by side) over its panes; the editor and
        // gallery render the same module without it.
        arrangementControl: true,
      });
      splitPanesKey = key;
    }
  } else if (splitPanes) {
    splitPanes = null;
    splitPanesKey = null;
  }

  // --- Board components (boards, then unplaced grids and free zones) --------
  const compEl = $('#components');
  compEl.innerHTML = '';
  // The area around the canvas is the canvas COLOUR (the setup's
  // declaration first, the first board's legacy colour under it —
  // render.js's canvasColorOf): the board column behind the
  // viewport / panes reads as the same table surface, never as
  // page showing through. The canvas IMAGE never paints here — it
  // covers the canvas itself; the colour frames it. A board-less
  // table with a setup colour declared still paints it (the colour
  // is the setup's, not the board's); with neither board nor
  // colour, the page's own background stays.
  compEl.style.background = boards.length > 0
    ? canvasColorOf(summary.canvasColor, boards[0])
    : (typeof summary.canvasColor === 'string' && summary.canvasColor
      ? summary.canvasColor
      : '');
  for (const b of boards) {
    if (splitBoard && b === splitBoard) {
      compEl.appendChild(splitPanes.build((cameraEnv) =>
        boardComponentEl(b, components, view, { ...env, ...cameraEnv })));
    } else {
      compEl.appendChild(boardComponentEl(b, components, view, env));
    }
  }
  for (const comp of components) {
    if (comp.kind === 'board' || onBoard.has(comp.id)) continue;
    if (comp.kind === 'grid') {
      compEl.appendChild(gridComponentEl(comp, view, env));
    } else if (comp.kind === 'zone') {
      compEl.appendChild(zoneComponentEl(comp, view, env));
    } else if (comp.kind === 'scorecard') {
      compEl.appendChild(scorecardEl(comp, view, env));
    } else if (comp.kind === 'readout') {
      compEl.appendChild(readoutEl(comp, view, env));
    }
  }
  // Mount pass: now the viewports are in the document and measurable —
  // fit each board on first sight and wire its zoom/pan gestures. A
  // split board's pane viewports belong to the pane set's cameras,
  // not the board environment — the two never wire the same element.
  const viewports = [...compEl.querySelectorAll('.board-viewport')];
  for (const vp of viewports) {
    if (splitBoard && vp.closest('.split-pane')) continue;
    const board = boards.find((b) => b.id === vp.dataset.boardId);
    const surface = vp.querySelector('.board-surface');
    if (board && surface) boardEnv.mount(vp, surface, board);
  }
  if (splitBoard && splitPanes) splitPanes.mountAll();
  // The legend strip moves into the (first) viewport, overlaying its
  // top-left. The action cluster stays in its shell home above the
  // chat bar — this pass only wakes it when the table has a canvas.
  // With no viewport the legend stays in the board column's flow and
  // the cluster stays hidden — the sheet's copies of the actions are
  // the home then.
  const firstViewport = viewports[0] || null;
  if (firstViewport) {
    if (!legendEl.hidden) {
      legendEl.classList.add('on-canvas');
      firstViewport.appendChild(legendEl);
    }
    clusterEl.hidden = false;
  } else {
    legendEl.classList.remove('on-canvas');
    const boardColumn = $('#components').parentElement;
    if (boardColumn && legendEl.parentElement !== boardColumn) {
      if (typeof boardColumn.prepend === 'function') boardColumn.prepend(legendEl);
      else boardColumn.appendChild(legendEl);
    }
    clusterEl.hidden = true;
  }
  restoreCellEdit(cellEdit);

  // --- Status ---------------------------------------------------------------
  $('#status').textContent = statusText(vs, username);
  if (draft && draft.actions.length > 0) {
    const n = draft.actions.length;
    $('#status').textContent +=
      ` · 📝 drafting locally — ${n} action${n === 1 ? '' : 's'} not sent yet; ` +
      'Submit turn sends them to the GM';
  }

  // Turn controls in draft mode: End turn becomes Submit turn (enabled
  // only with a draft to send), and the draft's own undo/redo/discard
  // controls appear. Outside draft mode they stay hidden — the server
  // Undo in the same row is the open-table/GM one, as before.
  const inDraftMode = draftMode();
  $('#end-turn').textContent = inDraftMode ? 'Submit turn' : 'End turn';
  // In a simultaneous phase, Submit is live only for a player the
  // phase is still waiting on — anyone else (not in the set, already
  // submitted, or the phase complete) gets a disabled button, with
  // the status line above saying why ("waiting on: …").
  const phaseBlocksSubmit =
    inDraftMode && !!summary.awaiting && !summary.awaiting.remaining.includes(username);
  $('#end-turn').disabled =
    (inDraftMode && !(draft && draft.actions.length > 0)) || phaseBlocksSubmit;
  const hasDraft = !!(draft && draft.actions.length > 0);
  // The action bar is the actions' one clear home when the
  // table has a canvas; the sheet's copies hide then (they stay the
  // home for board-less tables). The cluster buttons mirror the
  // sheet copies' state exactly — same label, same disabled rules,
  // the draft trio shown only while drafting.
  const clusterActive = boards.length > 0;
  $('#end-turn').hidden = clusterActive;
  $('#draft-undo').hidden = clusterActive || !inDraftMode;
  $('#draft-redo').hidden = clusterActive || !inDraftMode;
  $('#discard-draft').hidden = clusterActive || !inDraftMode;
  $('#draft-undo').disabled = !hasDraft;
  $('#draft-redo').disabled = !(draft && draft.redoStack.length > 0);
  $('#discard-draft').disabled = !hasDraft;
  floatEndTurn.textContent = $('#end-turn').textContent;
  floatEndTurn.disabled = $('#end-turn').disabled;
  floatDraftUndo.hidden = !inDraftMode;
  floatDraftRedo.hidden = !inDraftMode;
  floatDiscardDraft.hidden = !inDraftMode;
  floatDraftUndo.disabled = !hasDraft;
  floatDraftRedo.disabled = !(draft && draft.redoStack.length > 0);
  floatDiscardDraft.disabled = !hasDraft;
  // Replay last turn: the cluster's rewind arrow — available to any
  // viewer whenever a completed turn cycle exists, but never over a
  // local draft.
  floatReplay.disabled = hasDraft || !lastTurnRange();

  // Passing the turn by hand is the GM's job on a GM table.
  $('#pass-turn').hidden = summary.gmMode && username !== summary.gmUsername;

  // Undo is the GM's alone on a GM table (the server refuses anyone else):
  // a player undoing would revert the GM's latest ruling — approval,
  // annotation, pass-play — and silently resurrect the previous marker.
  $('#undo-turn').hidden = summary.gmMode && username !== summary.gmUsername;

  // --- Seats ------------------------------------------------------------------
  const seatsEl = $('#seats');
  seatsEl.innerHTML = '';
  for (const seat of vs.seats) {
    seatsEl.appendChild(seatRowEl(seat, env));
  }

  // --- Start (the declared lifecycle, 18 Dec 2026) ------------------------------
  // The Start button lives here, in the Table tab's players section
  // (Tyler's placement). It shows on a GM table that has not started
  // and not finished: to a seated player as the button itself — one
  // press declares the table ready-to-start, with whoever is seated
  // at that moment — and, once pressed, as the waiting note to every
  // viewer. Started or finished tables, and open tables, never show
  // it: the lifecycle only moves forward.
  const startReady = !!summary.readyToStart;
  const iAmSeatedPlayer =
    !!username && username !== summary.gmUsername && vs.seats.some((s) => s.username === username);
  const startBlock = $('#start-block');
  startBlock.hidden = !(
    summary.gmMode && !summary.started && !summary.finished && (startReady || iAmSeatedPlayer)
  );
  $('#start-game').hidden = startReady || !iAmSeatedPlayer;
  $('#start-note').hidden = !startReady;

  // --- Markers ------------------------------------------------------------------
  $('#markers').innerHTML = markerRowsHtml(vs.markers);

  // --- Counters -------------------------------------------------------------------
  // A counter the setup places on a board already rendered as a tile
  // on the canvas (the board pass above); the sheet's counter rows
  // hold only the counters with no canvas home, so every counter
  // shows in exactly one place.
  const counters = byKind('counter').filter(
    (counter) => !boards.some((b) => placedOnBoard(counter, b))
  );
  $('#counters-block').hidden = counters.length === 0;
  const countersEl = $('#counters');
  countersEl.innerHTML = '';
  for (const counter of counters) {
    countersEl.appendChild(counterRowEl(counter, env, vs.seats));
  }

  // --- Admin view: the Game master block (GM-run tables only) ---------------------
  // The Admin tab is the GM section's home now; on an open table it
  // carries only the nothing-to-administer note.
  $('#admin-empty').hidden = summary.gmMode;
  const gmBlock = $('#gm-block');
  gmBlock.hidden = !summary.gmMode;
  if (summary.gmMode) {
    // Accordion: re-apply the viewer's open/closed choice (the render
    // rebuilds the body's contents below; the wrapper state is the
    // accordion state object's, so it survives every re-render).
    applyGmAccordion();
    const iAmGm = username === summary.gmUsername;
    $('#gm-info').textContent = gmInfoText(summary, username);
    $('#gm-brief-view').textContent = summary.brief || '';
    $('#gm-brief-view').hidden = !summary.brief;

    const list = $('#pending-list');
    list.innerHTML = '';
    if (pendingEntries.length === 0) {
      list.innerHTML = '<div class="hint">No turns waiting on the GM.</div>';
    }
    for (const p of pendingEntries) {
      list.appendChild(pendingEntryEl(p, iAmGm, env));
    }

    // Pass play: GM only, targets are the seated players.
    const passPlay = $('#pass-play');
    passPlay.hidden = !iAmGm;
    if (iAmGm) {
      const select = $('#pass-target');
      const previous = select.value;
      select.innerHTML = '';
      for (const seat of summary.seats) {
        if (!seat.username) continue;
        const opt = document.createElement('option');
        opt.value = seat.username;
        opt.textContent = `${seat.username} (seat ${seat.id})`;
        select.appendChild(opt);
      }
      if (previous && [...select.options].some((o) => o.value === previous)) {
        select.value = previous;
      }
    }
  }

  // --- Ledger (actions grouped under their turn entry) -----------------------------
  // The view filter buttons show which view is active; the entries
  // render through the viewer's filter (chat inline by default).
  for (const view of ['all', 'chat', 'ledger']) {
    const btn = $(`#ledger-view-${view}`);
    if (btn) {
      btn.classList.toggle('active', view === ledgerView);
      btn.setAttribute('aria-pressed', String(view === ledgerView));
    }
  }
  // Display order is NEWEST FIRST (Tyler, 16 Dec 2026): the latest
  // entry sits at the top of the list, no scrolling to reach it. This
  // is display only — `entries` itself stays in seq order (playback,
  // the merges and the GM's reads all depend on it); each view renders
  // a reversed copy of its filtered entries.
  const ledgerEl = $('#ledger');
  ledgerEl.innerHTML = '';
  for (const entry of [...filterLedgerEntries(entries, ledgerView)].reverse()) {
    ledgerEl.appendChild(ledgerEntryEl(entry));
  }
  ledgerEl.scrollTop = 0;

  // --- Chat: the bottom bar's latest line -----------------------------------
  // Chat lives in the Log stream above (the 'chat' filter is its
  // chat-only cut); the bar's latest line still reads the newest
  // message (the last chat entry in seq order, unaffected by the
  // list's newest-first display reversal).
  const chatEntries = filterLedgerEntries(entries, 'chat');
  const lastChat = chatEntries[chatEntries.length - 1];
  const lastAction = lastChat && lastChat.actions[lastChat.actions.length - 1];
  $('#chat-bar-latest').textContent = lastAction
    ? `${lastAction.actor || lastChat.actor}: ${(lastAction.payload && lastAction.payload.text) || lastAction.text || ''}`
    : 'Chat — tap to open';
}

// ---------------------------------------------------------------------------
// Hamburger menu — New game, the gallery, the Games list, the Game
// lab, Join a game, the API token page, Change name
// ---------------------------------------------------------------------------
// Just links now. The list of games used to be fetched and rendered
// inline here; it outgrew the menu, so it lives on its own page
// (/games.html — every table, most recently active first, in its
// management form with the delete controls) and the menu links to it.
// The Game lab (/lab.html) is the game-testing framework's registry.
// The menu itself is the SHARED one (web/menu.js): every page
// carries the same markup and this same wiring, so navigation is
// identical everywhere; the table page only adds its live table id
// for the Change name link.

wireMenu({ getTableId: () => tableId });

// Join automatically if the URL already names a table (shared link / refresh).
if (tableId && !nameGated) openTable(tableId);
