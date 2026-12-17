// Board Game Sandbox — the Game lab page (/lab.html).
//
// The game-testing framework's front door: the registry from
// web/lab-data.js (baked from game-registry.md), rendered read-only —
// Tyler's designs and the reference games, each with its stage and a
// four-part summary. No editing UI, no API calls: the registry's
// document home is game-registry.md, and this page mirrors it.

import { DESIGNS, REFERENCE_GAMES } from './lab-data.js';
import { wireMenu } from './menu.js';

wireMenu();

const PARTS = ['Objective', 'Contents', 'Setup', 'Flow'];

function gameEl(g) {
  const wrap = document.createElement('article');
  wrap.className = 'lab-game';

  const head = document.createElement('div');
  head.className = 'lab-game-head';
  const name = document.createElement('span');
  name.className = 'lab-game-name';
  name.textContent = g.name;
  const chip = document.createElement('span');
  chip.className = 'lab-stage';
  chip.textContent = g.stage;
  head.append(name, chip);
  wrap.appendChild(head);

  const pitch = document.createElement('p');
  pitch.className = 'lab-pitch';
  pitch.textContent = g.pitch;
  wrap.appendChild(pitch);

  const parts = document.createElement('dl');
  parts.className = 'lab-parts';
  for (const part of PARTS) {
    if (!g.parts || !g.parts[part]) continue;
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = part;
    const dd = document.createElement('dd');
    dd.textContent = g.parts[part];
    row.append(dt, dd);
    parts.appendChild(row);
  }
  wrap.appendChild(parts);

  for (const [label, text] of [['Brief', g.brief], ['Playtest', g.playtest]]) {
    if (!text) continue;
    const meta = document.createElement('p');
    meta.className = 'lab-meta';
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    meta.append(strong, document.createTextNode(text));
    wrap.appendChild(meta);
  }
  return wrap;
}

function renderInto(el, games, emptyText) {
  el.innerHTML = '';
  if (games.length === 0) {
    const p = document.createElement('p');
    p.className = 'lab-empty';
    p.textContent = emptyText;
    el.appendChild(p);
    return;
  }
  for (const g of games) el.appendChild(gameEl(g));
}

renderInto(
  document.querySelector('#lab-designs'),
  DESIGNS,
  'No designs yet — awaiting the first idea. Bring one to the chat and it lands here.',
);
renderInto(document.querySelector('#lab-reference'), REFERENCE_GAMES, 'No reference games.');
