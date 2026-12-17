// Board Game Sandbox — the Games page (/games.html).
//
// Every table on the sandbox, most recently active first (the sort is
// the pure helper in web/gameslist.js), opening in its management
// form: full detail per game and the delete controls right there —
// this list IS the tidy-up screen, there is no separate admin area.
// Deleting is a real server-side delete (DELETE /api/tables/:id) and
// always takes two taps: Delete arms a Confirm on that row (or on the
// bulk button), and only the second tap calls the endpoint. A deleted
// row leaves the list at once; the page never reloads.

import { api } from './api.js';
import { sortTables, relativeTime } from './gameslist.js';
import { wireMenu } from './menu.js';

wireMenu();

const $ = (sel) => document.querySelector(sel);
const username = localStorage.getItem('bgs-username') || '';

let tables = []; // directory rows, sorted most-recently-active first

function setMessage(text) {
  $('#message').textContent = text || '';
}

function tableHref(t) {
  const params = new URLSearchParams({ table: t.tableId });
  // Carry the viewer's name when they are one of this game's players,
  // so the link lands them seated, exactly like the menu's links did.
  if (username && (t.players || []).includes(username)) params.set('user', username);
  return `/?${params}`;
}

function detailText(t) {
  const bits = [];
  bits.push(t.players && t.players.length ? t.players.join(' + ') : 'no players seated yet');
  if (t.gmMode) {
    bits.push(`GM: ${t.gmUsername}`);
    if (t.currentTurn) bits.push(`turn: ${t.currentTurn}`);
    if (t.pendingCount) bits.push(`${t.pendingCount} waiting on the GM`);
  } else if (t.openEntry) {
    bits.push(`open turn: ${t.openEntry.actor}`);
  }
  bits.push(t.tableId);
  return bits.join(' · ');
}

function rowEl(t) {
  const row = document.createElement('div');
  row.className = 'game-row';
  row.dataset.tableId = t.tableId;

  const pick = document.createElement('label');
  pick.className = 'game-pick';
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'game-check';
  check.addEventListener('change', refreshBulk);
  pick.appendChild(check);
  row.appendChild(pick);

  const main = document.createElement('div');
  main.className = 'game-main';
  const title = document.createElement('a');
  title.className = 'game-title';
  title.href = tableHref(t);
  title.textContent = t.setupName || t.tableId;
  const detail = document.createElement('span');
  detail.className = 'game-detail';
  detail.textContent = detailText(t);
  main.append(title, detail);
  row.appendChild(main);

  const side = document.createElement('div');
  side.className = 'game-side';
  const active = document.createElement('span');
  active.className = 'game-active';
  active.textContent = relativeTime(t.lastActivityAt);
  if (typeof t.lastActivityAt === 'number') {
    active.title = new Date(t.lastActivityAt).toLocaleString();
  }
  side.appendChild(active);

  const del = document.createElement('button');
  del.className = 'game-delete';
  del.textContent = 'Delete';
  const confirmBox = document.createElement('span');
  confirmBox.className = 'game-confirm';
  confirmBox.hidden = true;
  const yes = document.createElement('button');
  yes.className = 'game-confirm-yes';
  yes.textContent = 'Confirm?';
  const no = document.createElement('button');
  no.className = 'game-confirm-no';
  no.textContent = 'Cancel';
  confirmBox.append(yes, no);
  del.addEventListener('click', () => {
    del.hidden = true;
    confirmBox.hidden = false;
  });
  no.addEventListener('click', () => {
    confirmBox.hidden = true;
    del.hidden = false;
  });
  yes.addEventListener('click', () => deleteTables([t.tableId]));
  side.append(del, confirmBox);
  row.appendChild(side);
  return row;
}

function render() {
  const list = $('#games-list');
  list.innerHTML = '';
  if (tables.length === 0) {
    list.innerHTML = '<p class="hint">No games yet.</p>';
  }
  for (const t of tables) list.appendChild(rowEl(t));
  refreshBulk();
}

function selectedIds() {
  return [...document.querySelectorAll('.game-check:checked')]
    .map((c) => c.closest('.game-row').dataset.tableId);
}

let bulkArmed = false;
function refreshBulk() {
  const n = selectedIds().length;
  const btn = $('#delete-selected');
  bulkArmed = false;
  btn.disabled = n === 0;
  btn.textContent = n === 0 ? 'Delete selected' : `Delete selected (${n})`;
}

$('#select-all').addEventListener('change', (e) => {
  for (const c of document.querySelectorAll('.game-check')) c.checked = e.target.checked;
  refreshBulk();
});

$('#delete-selected').addEventListener('click', () => {
  const ids = selectedIds();
  if (ids.length === 0) return;
  if (!bulkArmed) {
    bulkArmed = true;
    $('#delete-selected').textContent = `Confirm delete ${ids.length}?`;
    return;
  }
  deleteTables(ids);
});

async function deleteTables(ids) {
  const failed = [];
  for (const id of ids) {
    try {
      await api('DELETE', `/api/tables/${id}`);
      tables = tables.filter((t) => t.tableId !== id);
      const row = document.querySelector(`.game-row[data-table-id="${id}"]`);
      if (row) row.remove();
    } catch (err) {
      failed.push(`${id}: ${err.message}`);
    }
  }
  $('#select-all').checked = false;
  refreshBulk();
  if (tables.length === 0) render();
  setMessage(failed.length
    ? `Could not delete ${failed.join('; ')}`
    : `Deleted ${ids.length} game${ids.length === 1 ? '' : 's'}.`);
}

async function load() {
  try {
    const as = username ? `?as=${encodeURIComponent(username)}` : '';
    const { tables: rows } = await api('GET', `/api/tables${as}`);
    tables = sortTables(rows || []);
    render();
  } catch (err) {
    setMessage(`Could not load games: ${err.message}`);
  }
}

load();
