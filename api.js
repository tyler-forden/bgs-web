// Board Game Sandbox — the tiny shared HTTP helper.
//
// One source for the fetch wrapper and idempotency keys, used by the
// table page (app.js), the create page (create.js) and anywhere else
// that talks to the API — so every page speaks to the server the same
// way and a fix lands everywhere at once.

export async function api(method, path, body, opts = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    // An optional AbortSignal (the sync loop's stall wake aborts a
    // request a backgrounded tab suspended and never settled).
    signal: opts.signal || undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export function idemKey() {
  return crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`;
}
