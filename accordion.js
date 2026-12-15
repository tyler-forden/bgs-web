// Board Game Sandbox — collapsible section (accordion) state.
//
// Pure state + DOM application, no fetching: the open/closed choice for
// a section lives in ONE in-memory state object (created once by
// app.js), and render() re-applies it on every pass — so the poll
// cycle, which rebuilds the section's contents every few seconds, can
// never reset a section the viewer opened (or reopen one they shut).
// The choice is also persisted to localStorage, but the DEFAULT is
// closed: a section starts open only when THIS browser has a stored
// 'open' from the viewer explicitly expanding it before. Storage may
// be missing or throw (private mode) — then the state is in-memory
// only and still defaults closed. Kept separate so the rules are
// unit-testable (test/accordion.test.js).

export const GM_ACCORDION_KEY = 'bgs-gm-accordion';

// storage: anything with getItem/setItem (localStorage), or null.
export function createAccordion(storage, key = GM_ACCORDION_KEY) {
  let open = false;
  try {
    open = !!storage && storage.getItem(key) === 'open';
  } catch {
    open = false; // unreadable storage: the default is closed
  }
  const state = {
    isOpen() {
      return open;
    },
    setOpen(next) {
      open = !!next;
      try {
        if (storage) storage.setItem(key, open ? 'open' : 'closed');
      } catch {
        /* persistence is best-effort; the in-memory state stands */
      }
    },
    toggle() {
      state.setOpen(!open);
      return open;
    },
  };
  return state;
}

// Paint the state onto a header button + body region pair. Idempotent:
// calling it on every render is what makes the choice survive
// re-renders. Either element may be null (section not on the page).
export function applyAccordion(state, { button, body } = {}) {
  const open = state.isOpen();
  if (body) body.hidden = !open;
  if (button) {
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('open', open);
  }
}
