// Board Game Sandbox — Games list helpers (web/games.js).
//
// Pure functions, no DOM and no fetching: the sort the Games page
// applies to the table directory and the human-readable "last active"
// wording. Kept separate so the rules are unit-testable
// (test/gameslist.test.js).

// Most recently active first; tables with no recorded activity go
// last. Returns a new array — the directory response is never mutated.
export function sortTables(tables) {
  return [...(tables || [])].sort((a, b) => {
    const ta = typeof a.lastActivityAt === 'number' ? a.lastActivityAt : null;
    const tb = typeof b.lastActivityAt === 'number' ? b.lastActivityAt : null;
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  });
}

// "3h ago"-style wording for a last-activity timestamp. The exact time
// rides along as the element's title (games.js sets it), this is only
// the glanceable form. Future or missing timestamps read plainly.
export function relativeTime(ts, now = Date.now()) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  const diff = now - ts;
  if (diff < 45 * 1000) return 'just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}
