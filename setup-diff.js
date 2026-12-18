// Board Game Sandbox — the setup editor's locked-field guard.
//
// The setup editor (web/editor.html, future-features item 3c) is
// PRESENTATION-ONLY by Tyler's hard limit (18 Dec 2026): it may change
// how a setup LOOKS — geometry and friendly text — and never the
// properties gameplay depends on. This module is the structural
// enforcement, shared by the Worker, the local server and the editor
// page itself (the asset build copies it into web/ next to engine.js),
// so the rule is identical everywhere and unit-testable in one place.
//
// The check is a DIFF: walk the base setup and the candidate draft in
// parallel and collect every leaf that differs, with its path
// (events[3].payload.component.at.x and the like). A difference is
// allowed only when its path is on the presentation allowlist:
//
//   events[i].payload.component.at.x / .y / .w / .h
//       — a placed component's geometry, number → number (the base
//         must already carry the value: adding an `at` to a component
//         that has none is a structural change, refused);
//   events[i].payload.component.width / .height
//       — a board's size, number → number (same existing-value rule);
//   events[i].payload.component.displayName
//       — friendly text: set, change or clear (string values only);
//   events[i].payload.component.color
//       — display colour, string → string, only where the base
//         component already declares one. A BOARD's `color` is the
//         one exception in the other direction: it is never
//         editor-writable. It was the canvas colour for a few hours
//         on 18 Dec 2026, until the declaration moved to the setup
//         level (below) — a board carrying one keeps it as a legacy
//         fallback the renderer still reads, but the editor neither
//         gains, changes nor clears it;
//   canvasColor / canvasImage (the setup's own top level)
//       — the surface declaration (Tyler's "mat", 18 Dec 2026): the
//         colour the whole table renders in, and an optional image
//         painted on the canvas itself. Setup-level alongside
//         views/split precisely so the declaration survives the
//         board's deletion (the board is deletable — see below).
//         Either may be gained, changed or cleared in the editor;
//         the colour must stay a non-empty string, the image a
//         non-empty string within validateSetup's storage cap
//         (the editor's upload stores a data URI in the setup);
//   events[i].payload.component.pad / .border
//       — a ZONE's internal padding (board units) and its border's
//         place in the render order ("front" / "behind"): pure
//         presentation the renderer alone reads, so a zone may gain
//         either declaration in the editor (most zones declare
//         neither), change it, or clear it. pad must stay a
//         non-negative finite number; border one of the two words.
//         Zones only — the same fields on any other kind are refused;
//   events[i].payload.component.contains / .bare
//       — a ZONE's rendering mode and its chrome: `contains` (true
//         clips the zone's items at its edge; undeclared, the zone
//         is guidance and items paint over it and past its edge) and
//         `bare` (true renders the zone with no border or background
//         of its own, no slot padding, and drops landing
//         position-less — the Railroad Ink cells). Pure presentation
//         the renderer alone reads, so a zone may gain either in the
//         editor, change it, or clear it; both must stay booleans.
//         Zones only, like pad and border;
//   events[i].payload.component.background / .background.image /
//   .background.x / .y / .w / .h
//       — a FRAME's background art (opened to the editor 18 Dec
//         2026, after this job's first half): the printed board
//         image and the rect it covers, frame-relative board units.
//         Pure presentation the renderer alone reads (Railroad
//         Ink's boards declare it), so a frame may gain the whole
//         declaration in the editor, change the image or any rect
//         number, or clear it. The image must stay a non-empty
//         string within the same storage cap as canvasImage (the
//         editor's upload stores a data URI in the setup), and the
//         rect numbers finite — validateSetup judges their ranges
//         and the fit inside the frame, exactly as for a bundled
//         declaration. Frames only — `background` on any other kind
//         is refused (validateSetup refuses it there too);
//   events[i].payload.component.title
//       — a ZONE's title placement (editor round 2, 18 Dec 2026):
//         absent/true shows the header title (which already follows
//         displayName), false hides the title, and a non-empty
//         STRING is the title text painted ON the zone itself (the
//         renderer reads exactly this field for that text —
//         Splendor's reserved columns' "Reserved"). Renaming a
//         zone's on-board title is editing this string. A zone may
//         gain it, change it, or clear it (back to the header
//         title); it must stay a boolean or a non-empty string.
//         Zones only — the same field on any other kind is refused;
//   views / split (the whole blocks, any depth)
//       — canvas views and the pane layout (editor chunk 2, 18 Dec
//         2026). They are presentation data by design: the engine
//         never acts on them, the client only renders through them.
//         Creating, renaming, moving, regrouping and deleting views
//         and panes is exactly what the editor is for. Their
//         INTERNAL consistency (unique view ids, panes binding real
//         views, player views bound to declared seats, sane shares)
//         is a separate gate — validateViewsSplit below, applied on
//         save alongside validateSetup.
//
// EVERYTHING else — ids, kinds/types, counts, piece prototypes, seat
// declarations, the brief, event order, added or removed keys, added
// or removed events — is a violation, reported with its path. The
// save endpoint refuses a draft with any violation and names the
// offending paths, so a draft that slipped past the editor UI still
// cannot land.
//
// ONE guarded exception (editor round 2, 18 Dec 2026): a draft may
// REMOVE a component declaration event — but only when the base
// component's kind is in DELETABLE_COMPONENT_KINDS (below): kinds
// that are pure display furniture, hold nothing, and are referenced
// by no movement, so deleting one cannot strand a piece or break a
// rule. Removing any other kind is a violation at the `events` path
// naming the component and its kind. The events list is therefore
// compared by ALIGNMENT (checkEventsDiff), not by the plain parallel
// diff: surviving components pair up by id and their field edits are
// judged exactly as before; a base component event with no draft
// counterpart is the guarded removal; anything else that fails to
// align — a changed non-component event, a reordered event, an added
// event — is refused.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function sameLeaf(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

// Collect the differences between base and draft as
// [{ path, kind: 'changed' | 'added' | 'removed' }]. Objects recurse
// key by key; arrays recurse index by index when both sides have the
// same length (a length change is ONE structural difference at the
// array's own path); anything else that differs is a leaf difference.
export function diffSetup(base, draft, path = '', out = []) {
  if (sameLeaf(base, draft)) return out;
  if (isObj(base) && isObj(draft)) {
    const keys = new Set([...Object.keys(base), ...Object.keys(draft)]);
    for (const key of keys) {
      const p = path ? `${path}.${key}` : key;
      if (!(key in draft)) out.push({ path: p, kind: 'removed' });
      else if (!(key in base)) out.push({ path: p, kind: 'added' });
      else diffSetup(base[key], draft[key], p, out);
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(draft)) {
    if (base.length !== draft.length) {
      out.push({ path, kind: 'changed' });
      return out;
    }
    for (let i = 0; i < base.length; i++) {
      diffSetup(base[i], draft[i], `${path}[${i}]`, out);
    }
    return out;
  }
  out.push({ path, kind: 'changed' });
  return out;
}

function valueAt(root, path) {
  // Paths are built by diffSetup from plain keys and [i] indices.
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = root;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

// The kinds the editor may DELETE from a draft (round 2): pure
// display furniture that nothing functional can reference.
//   frame   — a visual outline on the board. The engine's own words:
//             it holds nothing, carries no text of its own, and no
//             movement can target it; pieces cannot even be placed
//             in one (placement inside its rectangle is spatial
//             only — the pieces there are independent of the frame
//             and are left untouched by its deletion). Splendor's
//             dividers are frames.
//   readout — a display tile that only READS a marker's current
//             value. It holds no pieces and keeps no value of its
//             own; movements write markers by key, never by
//             component, and no movement names a readout.
//   board   — the surface placed components render against (added
//             at Tyler's direction later on 18 Dec 2026: "I don't
//             think its functional"). He is right that nothing
//             functional references it: no movement can target a
//             board and pieces cannot be placed IN one (the engine
//             refuses both), and a setup runs without one —
//             tic-tac-toe has none. Deleting a board strands
//             nothing: placement is spatial only, so every
//             component it placed simply becomes unplaced and
//             renders in the stacked list, exactly as board-less
//             setups have always rendered. The fallbacks for what
//             the board carried: the CANVAS EXTENT goes with it —
//             with no board there is no fixed-size canvas at all,
//             the components column is sized by its stacked
//             contents. The surface declaration does NOT go with
//             it: the canvas colour and image live at the setup
//             level (canvasColor/canvasImage) precisely so they
//             survive this deletion — deleting any board leaves
//             them exactly as set. Only a LEGACY board `color`
//             (written before the declaration moved up) leaves
//             with its board, and the colour resolution then falls
//             to the next board's legacy colour or the cream default. A
//             setup may declare several boards; each is deletable,
//             and the renderer treats the FIRST board in
//             declaration order as the canvas (the split view's
//             board, the legacy-colour source, the editor's board
//             dimensions) — deleting the first promotes the next.
// Everything else is load-bearing and stays undeletable: grids and
// zones hold pieces and zones are movement targets (rollsInto,
// privacy); supplies are the spawn source movements draw from and
// return to (fromSupply / toSupply); counters hold values movements
// adjust (counterId); scorecards hold cells movements write
// (scorecardId).
export const DELETABLE_COMPONENT_KINDS = new Set(['frame', 'readout', 'board']);

const COMPONENT_PATH = /^events\[(\d+)\]\.payload\.component\.([A-Za-z0-9_.]+)$/;

// The views/split blocks (chunk 2): any difference at the block's own
// path (the block added, removed, or an array inside it changing
// length) or anywhere beneath it is presentation editing.
const VIEWS_SPLIT_PATH = /^(views|split)(\.|\[|$)/;

// Judge one difference against the allowlist. Returns null when the
// difference is allowed presentation editing, or a plain reason when
// it is not. The caller resolves the base and draft VALUES at the
// path: after a guarded component deletion the draft's events sit at
// different indices than the base's, so the events pass resolves the
// draft value against the paired draft event instead of the root.
function violationFor(base, diff, baseValue, draftValue) {
  if (VIEWS_SPLIT_PATH.test(diff.path)) return null;
  if (diff.path === 'canvasColor' || diff.path === 'canvasImage') {
    // The setup-level surface declaration (see the header): pure
    // presentation the renderer alone reads, judged with
    // validateSetup's own values so the two gates never disagree.
    if (diff.kind === 'removed') return null;
    if (typeof draftValue !== 'string' || draftValue === '') {
      return `${diff.path} must be a non-empty string (a CSS colour / an image URL or data URI)`;
    }
    if (diff.path === 'canvasImage' && draftValue.length > 700000) {
      return `canvasImage is ${draftValue.length} characters — the cap is 700000 (the editor's upload limit keeps an image well under it)`;
    }
    return null;
  }
  const m = COMPONENT_PATH.exec(diff.path);
  if (!m) {
    return 'outside the editable component fields — the editor may only change component geometry, display names and declared colours';
  }
  const [, eventIndex, field] = m;
  const baseEvent = Array.isArray(base.events) ? base.events[Number(eventIndex)] : null;
  if (!baseEvent || baseEvent.type !== 'component_added' || !isObj(baseEvent.payload && baseEvent.payload.component)) {
    return 'not a component declaration — only component geometry, display names and declared colours are editable';
  }

  if (field === 'displayName') {
    // Friendly text is presentation by definition (the engine only
    // ever displays it), so it may be set, changed or cleared — but
    // it must stay a string.
    if (diff.kind === 'removed') return null;
    return typeof draftValue === 'string'
      ? null
      : 'displayName must be a string';
  }
  if (field === 'color') {
    // A board's `color` was the canvas colour for a few hours on
    // 18 Dec 2026; the declaration now lives at the setup level
    // (canvasColor/canvasImage, above), and a board's colour is
    // LEGACY: the renderer still reads it as a fallback under the
    // setup colour, but the editor never writes it — gaining,
    // changing or clearing it in a draft is refused here. Every
    // other kind keeps the declared-only rule: a colour may only
    // change where the base setup already declares one.
    if (baseEvent.payload.component.kind === 'board') {
      return 'a board\'s color is the legacy canvas colour — the canvas colour now lives at the setup level (canvasColor), edited in the editor\'s setup header, not on the board';
    }
    if (typeof baseValue !== 'string') {
      return 'this component declares no colour in the base setup — adding one is a structural change';
    }
    return typeof draftValue === 'string'
      ? null
      : 'color must stay a string';
  }
  if (field === 'pad' || field === 'border' || field === 'contains' || field === 'bare' || field === 'title') {
    // A zone's internal padding, border placement, rendering mode,
    // chrome and title placement (18 Dec 2026; title added in
    // round 2): presentation the renderer alone reads, in the same
    // family as geometry — a zone may gain the declaration in the
    // editor (most zones declare none of them), change it, or clear
    // it. Only a zone may carry any of them; pad must be a
    // non-negative finite number of board units, border one of
    // "front" / "behind", contains and bare booleans, and title a
    // boolean or a non-empty string (the on-zone title text) — the
    // same values validateSetup accepts.
    const baseComp = baseEvent.payload.component;
    if (baseComp.kind !== 'zone') {
      return `${field} is a zone declaration — this component is a ${baseComp.kind}`;
    }
    if (diff.kind === 'removed') return null;
    if (field === 'pad') {
      return isNum(draftValue) && draftValue >= 0
        ? null
        : 'pad must be a non-negative number (board units)';
    }
    if (field === 'border') {
      return draftValue === 'front' || draftValue === 'behind'
        ? null
        : 'border must be "front" or "behind"';
    }
    if (field === 'title') {
      return typeof draftValue === 'boolean' ||
        (typeof draftValue === 'string' && draftValue.length > 0)
        ? null
        : 'a zone title must be true or false, or a non-empty string (the title text shown on the zone)';
    }
    return typeof draftValue === 'boolean'
      ? null
      : `${field} must be true or false`;
  }
  if (field === 'background' || field.startsWith('background.')) {
    // A frame's background art: the image and the rect it covers.
    // Presentation the renderer alone reads, in the same family as
    // the zone declarations above — a frame may gain the whole
    // declaration in the editor (most frames declare none), change
    // the image or any rect number, or clear it whole. Only a
    // frame may carry it; the image must stay a non-empty string
    // within the canvasImage storage cap, and rect leaves finite
    // numbers (validateSetup judges their ranges and the fit
    // inside the frame's own rect).
    const baseComp = baseEvent.payload.component;
    if (baseComp.kind !== 'frame') {
      return `background is a frame declaration — this component is a ${baseComp.kind}`;
    }
    if (diff.kind === 'removed') return null;
    if (field === 'background') {
      // The whole declaration gained at once (an object leaf when
      // the base has none): judge its shape here; the ranges are
      // validateSetup's.
      if (!isObj(draftValue)) return 'background must be an object { image, x, y, w, h }';
      if (typeof draftValue.image !== 'string' || draftValue.image === '') {
        return 'background image must be a non-empty string (the art\'s URL or data URI)';
      }
      if (draftValue.image.length > 700000) {
        return `background image is ${draftValue.image.length} characters — the cap is 700000 (the editor's upload limit keeps an image well under it)`;
      }
      for (const k of ['x', 'y', 'w', 'h']) {
        if (!isNum(draftValue[k])) return `background rect ${k} must be a finite number (board units, relative to the frame)`;
      }
      return null;
    }
    if (field === 'background.image') {
      if (typeof draftValue !== 'string' || draftValue === '') {
        return 'background image must be a non-empty string (the art\'s URL or data URI)';
      }
      if (draftValue.length > 700000) {
        return `background image is ${draftValue.length} characters — the cap is 700000 (the editor's upload limit keeps an image well under it)`;
      }
      return null;
    }
    return isNum(draftValue)
      ? null
      : 'the background rect must stay finite numbers (board units, relative to the frame)';
  }
  if (/^at\.(x|y|w|h)$/.test(field) || field === 'width' || field === 'height') {
    if (!isNum(baseValue)) {
      return 'the base setup carries no such geometry value — adding geometry is a structural change';
    }
    return isNum(draftValue)
      ? null
      : 'geometry must stay a finite number';
  }
  return 'a locked field — the editor may only change component geometry (at.x/y/w/h, board width/height), displayName, a declared color, the setup-level canvasColor/canvasImage, a zone\'s pad, border, contains, bare and title, and a frame\'s background art';
}

// The views/split consistency gate (chunk 2). The diff above allows
// anything inside the two blocks, so THIS is what keeps a draft's
// declaration coherent enough to render: view ids unique, every pane
// binding views that exist, player views bound to seats the setup
// declares, at least one pane and no empty panes, shares positive
// numbers. Returns plain problem strings (empty when the draft
// declares no views/split at all, or a coherent one). The engine's
// validateSetup refuses most of these too; this pass names them the
// way the editor talks about them, and the save endpoints run it
// first so these are the messages an editor sees.
export function validateViewsSplit(draft) {
  const problems = [];
  if (!isObj(draft)) return problems;
  const views = draft.views;
  const viewIds = new Set();
  if (views != null) {
    if (!Array.isArray(views)) {
      problems.push('"views" must be a list of views');
    } else {
      const seatIds = new Set(
        (Array.isArray(draft.seats) ? draft.seats : []).map((s) => s && s.id)
      );
      for (const v of views) {
        if (!v || typeof v.id !== 'string' || !v.id) {
          problems.push('every view needs an id');
          continue;
        }
        if (viewIds.has(v.id)) {
          problems.push(`two views share the id "${v.id}" — view ids must be unique`);
        }
        viewIds.add(v.id);
        if (v.seat != null && !seatIds.has(v.seat)) {
          problems.push(`view "${v.id}" is bound to seat "${v.seat}", which this setup does not declare`);
        }
      }
    }
  }
  const split = draft.split;
  if (split != null) {
    if (!isObj(split) || !Array.isArray(split.panes) || split.panes.length === 0) {
      problems.push('the split declares no panes — add a pane, or remove the split');
    } else {
      split.panes.forEach((p, i) => {
        const n = i + 1;
        if (!p || !Array.isArray(p.views) || p.views.length === 0) {
          problems.push(`pane ${n} binds no views — add a view to it, or delete the pane`);
          return;
        }
        for (const id of p.views) {
          if (!viewIds.has(id)) {
            problems.push(`pane ${n} binds view "${id}", which is not a declared view`);
          }
        }
        if (p.share != null &&
          !(typeof p.share === 'number' && Number.isFinite(p.share) && p.share > 0)) {
          problems.push(`pane ${n}'s share must be a positive number`);
        }
      });
    }
  }
  return problems;
}

// The events pass (round 2): align the base and draft event lists
// instead of diffing them positionally, so a guarded component
// deletion (which shifts every later index) is judged as a deletion
// rather than as a pile of field changes. Component declarations
// pair by component id; every other event pairs only when it is
// byte-identical to its base counterpart. A base component event
// with no draft counterpart is a REMOVAL — allowed only for the
// deletable kinds, refused (at the `events` path, naming the
// component and kind) otherwise. A draft component event whose id
// the base never declares pairs positionally with its base
// counterpart, so the field diff judges it (an edited id is refused
// at the id path; an added component is refused across its fields).
// Surviving pairs are diffed with paths built on the BASE index, and
// the draft value for each path is resolved against the paired draft
// event, never by index into the draft root.
function checkEventsDiff(base, draft) {
  const violations = [];
  const baseEvents = base.events;
  const draftEvents = draft.events;
  if (!Array.isArray(baseEvents) || !Array.isArray(draftEvents)) {
    if (baseEvents == null && draftEvents == null) return violations;
    violations.push({
      path: 'events', kind: 'changed',
      reason: 'the events list itself is structural — it cannot be added or removed in the editor',
    });
    return violations;
  }
  const compIdOf = (ev) =>
    ev && ev.type === 'component_added' && isObj(ev.payload) && isObj(ev.payload.component)
      ? ev.payload.component.id
      : null;
  const baseCompIds = new Set(baseEvents.map(compIdOf).filter((id) => id != null));
  const pairs = []; // [baseIndex, draftEvent]
  let j = 0;
  for (let i = 0; i < baseEvents.length; i++) {
    const b = baseEvents[i];
    const d = draftEvents[j];
    const bId = compIdOf(b);
    if (d && b.type === d.type && (bId != null ? compIdOf(d) === bId : sameLeaf(b, d))) {
      pairs.push([i, d]);
      j++;
      continue;
    }
    if (bId != null) {
      const dId = compIdOf(d);
      if (d && dId != null && !baseCompIds.has(dId)) {
        // The draft head is a component the base never declares:
        // pair positionally and let the field diff refuse it.
        pairs.push([i, d]);
        j++;
        continue;
      }
      // No draft counterpart: the guarded removal.
      const comp = b.payload.component;
      if (!DELETABLE_COMPONENT_KINDS.has(comp.kind)) {
        violations.push({
          path: 'events', kind: 'removed',
          reason: `component "${comp.id}" is a ${comp.kind} — only frames, readouts and boards (pure display furniture) can be deleted in the editor`,
        });
      }
      continue;
    }
    // A non-component event that does not match the draft head:
    // changed, removed or reordered — all structural. Resync
    // roughly so one bad event does not cascade: if the next base
    // event matches the draft head, this one was removed; otherwise
    // consume the draft head as this event's changed counterpart.
    violations.push({
      path: `events[${i}]`, kind: 'changed',
      reason: `event ${i} (${b && b.type}) differs from the base — only component presentation fields are editable, and events are never removed, reordered or rewritten`,
    });
    const next = baseEvents[i + 1];
    const nextId = compIdOf(next);
    const headMatchesNext = d && next && next.type === d.type &&
      (nextId != null ? compIdOf(d) === nextId : sameLeaf(next, d));
    if (!headMatchesNext && d) j++;
  }
  if (j < draftEvents.length) {
    violations.push({
      path: 'events', kind: 'added',
      reason: 'the draft adds events — adding an event is a structural change the editor never makes',
    });
  }
  for (const [i, d] of pairs) {
    const diffs = diffSetup(baseEvents[i], d, `events[${i}]`);
    for (const diff of diffs) {
      const rel = diff.path.replace(/^events\[\d+\]/, '').replace(/^\./, '');
      const draftValue = rel ? valueAt(d, rel) : d;
      const reason = violationFor(base, diff, valueAt(base, diff.path), draftValue);
      if (reason) violations.push({ ...diff, reason });
    }
  }
  return violations;
}

// The save gate: { ok, violations: [{ path, kind, reason }] }.
// ok is true only when EVERY difference between base and draft is
// allowlisted presentation editing (or a guarded deletion of a
// frame, readout or board — see checkEventsDiff).
export function checkDraftDiff(base, draft) {
  if (!isObj(base) || !isObj(draft)) {
    return { ok: false, violations: [{ path: '', kind: 'changed', reason: 'base and draft must both be setup objects' }] };
  }
  const violations = [];
  // Everything outside the events list: the ordinary parallel diff.
  const baseRest = { ...base };
  delete baseRest.events;
  const draftRest = { ...draft };
  delete draftRest.events;
  for (const diff of diffSetup(baseRest, draftRest)) {
    const reason = violationFor(base, diff, valueAt(base, diff.path), valueAt(draft, diff.path));
    if (reason) violations.push({ ...diff, reason });
  }
  violations.push(...checkEventsDiff(base, draft));
  return { ok: violations.length === 0, violations };
}
