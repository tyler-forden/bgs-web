// Board Game Sandbox — the join screen (/join.html).
//
// Joining a table lives on its own screen now (Tyler, 16 Dec 2026):
// the table page's header no longer carries the join box, and opening
// the table page with no table named lands here instead. One form —
// a table id (or a whole shared link, pasted as-is) and your name —
// then straight to the table in the canonical ?table=…&user=… form.
// The name is saved exactly as the table page's own commit path saves
// it (localStorage 'bgs-username'), so it is kept on this device.
// Player links that carry both parameters skip this screen entirely.

import { tableIdFrom } from './url-params.js';
import { wireMenu } from './menu.js';

wireMenu();

const params = new URLSearchParams(location.search);
const input = document.querySelector('#join-input');
const nameInput = document.querySelector('#join-name');
const message = document.querySelector('#message');

// Arriving with a table already named (a bare link, the menu) fills
// the field in; a saved name fills the name in — both stay editable.
if (params.get('table')) input.value = params.get('table');
nameInput.value = localStorage.getItem('bgs-username') || '';
if (!input.value) input.focus();

document.querySelector('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const tableId = tableIdFrom(input.value);
  if (!tableId) {
    message.textContent = 'enter a table id or paste the table link first';
    return;
  }
  const name = nameInput.value.trim();
  if (!name) {
    message.textContent = 'pick a name first';
    return;
  }
  localStorage.setItem('bgs-username', name);
  const p = new URLSearchParams({ table: tableId, user: name });
  location.replace(`/?${p}`);
});
