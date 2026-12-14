// Board Game Sandbox — the name-choosing gate (/name.html).
//
// Someone arriving with no name — no ?user= (or ?as=) in the link and
// nothing saved on this device — comes here FIRST, before any table
// loads: one field, one button. Submitting saves the name exactly as
// the table page's own commit path does (localStorage 'bgs-username')
// and continues to where they were headed: the table named in this
// page's ?table= (carried over from the link they arrived on), with
// the name in the canonical ?table=…&user=… form, or the home page.
// A name already saved means this page has nothing to ask — it
// forwards straight on.

const params = new URLSearchParams(location.search);
const tableId = params.get('table') || null;

function destination(name) {
  if (!tableId) return '/';
  const p = new URLSearchParams({ table: tableId });
  if (name) p.set('user', name);
  return `/?${p}`;
}

const saved = (localStorage.getItem('bgs-username') || '').trim();
if (saved) {
  location.replace(destination(saved));
} else {
  const input = document.querySelector('#name-input');
  input.focus();
  document.querySelector('#name-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) {
      document.querySelector('#message').textContent = 'pick a name first';
      return;
    }
    localStorage.setItem('bgs-username', name);
    location.replace(destination(name));
  });
}
