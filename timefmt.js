// Board Game Sandbox — ledger entry timestamps.
//
// One pure formatter for the "when" shown on a ledger entry's header:
// under 18 hours old an entry shows just its local time of day
// ("9:24 am"); at 18 hours or older it shows the whole days elapsed
// ("1 day ago", "2 days ago" — never less than 1 in that branch, so
// 18–47 hours all read "1 day ago"). The label is computed from the
// entry's timestamp at render time, so it ages as the page re-renders
// and re-polls. No DOM, no state — safe to import anywhere.

export const RECENT_WINDOW_MS = 18 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// The timestamp a ledger entry is labelled by: when the turn closed,
// or — for the entry still open — when it opened. Entries carry both
// (openedAt / closedAt, ms epoch) from the engine; anything without a
// usable one labels as '' and the header shows no timestamp at all.
export function entryTimestamp(entry) {
  if (!entry) return null;
  for (const ts of [entry.closedAt, entry.openedAt]) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) return ts;
  }
  return null;
}

export function formatEntryTime(ts, now = Date.now()) {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const age = now - ts;
  if (age < RECENT_WINDOW_MS) {
    const d = new Date(ts);
    const h24 = d.getHours();
    const h = h24 % 12 || 12;
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m} ${h24 < 12 ? 'am' : 'pm'}`;
  }
  const days = Math.max(1, Math.floor(age / DAY_MS));
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function entryTimeLabel(entry, now = Date.now()) {
  const ts = entryTimestamp(entry);
  return ts === null ? '' : formatEntryTime(ts, now);
}
