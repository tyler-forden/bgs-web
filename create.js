// Board Game Sandbox — the New game page (/create.html).
//
// Creating a table used to live in the table page's header, where the
// setup picker, GM fields and brief box ate the playing screen's real
// estate. It has its own page now; the table page links here from its
// hamburger menu. This module is the ONE source of truth for the
// creation behaviour: the setup registry picker, the GM checkbox
// revealing the GM username + brief fields, the brief pre-fill from the
// chosen setup's bundled default, and the create call itself. Creating
// lands you on the new table.

import { api } from './api.js';
import { wireMenu } from './menu.js';

wireMenu();

const $ = (sel) => document.querySelector(sel);

function showMessage(msg) {
  $('#message').textContent = msg || '';
}

// --- Setup picker ------------------------------------------------------------
// The registry comes from the server (GET /api/setups): bundled game
// configs are data files, so the picker lists whatever is registered —
// no setup is named in this code.
let setups = [];
let lastDefaultBrief = '';

function selectedSetup() {
  return setups.find((s) => s.id === $('#setup-picker').value) || null;
}

// Pre-fill the brief box with the selected setup's bundled default brief,
// unless the user has typed their own (anything that isn't empty and
// isn't the previous default counts as their own).
function applyDefaultBrief() {
  const setup = selectedSetup();
  const def = (setup && setup.brief) || '';
  const box = $('#gm-brief');
  if (box.value === '' || box.value === lastDefaultBrief) box.value = def;
  lastDefaultBrief = def;
}

async function loadSetups() {
  const data = await api('GET', '/api/setups');
  setups = data.setups || [];
  const picker = $('#setup-picker');
  picker.innerHTML = '';
  for (const s of setups) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    picker.appendChild(opt);
  }
  applyDefaultBrief();
}
$('#setup-picker').addEventListener('change', applyDefaultBrief);
loadSetups().catch((err) => showMessage(err.message));

$('#gm-checkbox').addEventListener('change', (e) => {
  $('#gm-fields').hidden = !e.target.checked;
  if (e.target.checked) applyDefaultBrief();
});

$('#create-table').addEventListener('click', async () => {
  try {
    showMessage('');
    const setupId = $('#setup-picker').value;
    if (!setupId) throw new Error('no setup selected');
    const body = { setupId };
    if ($('#gm-checkbox').checked) {
      const gmUsername = $('#gm-username').value.trim();
      if (!gmUsername) throw new Error('a GM-run table needs the GM\'s username');
      body.gm = true;
      body.gmUsername = gmUsername;
      body.brief = $('#gm-brief').value.trim() || null;
    }
    const { tableId } = await api('POST', '/api/tables', body);
    // Land on the new table. A name saved on this device rides along in
    // the link (the established convention); without one, the table
    // page's name gate asks first.
    const name = localStorage.getItem('bgs-username') || '';
    const params = new URLSearchParams({ table: tableId });
    if (name) params.set('user', name);
    location.href = `/?${params}`;
  } catch (err) {
    showMessage(err.message);
  }
});
