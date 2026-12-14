// Board Game Sandbox — shared-link URL parameters (pure helpers, no DOM).
//
// Table links can carry the reader's username — ?table=<id>&user=<name> —
// so the person opening the link arrives already "logged in" as that name.
// This is a convenience only, NOT authentication: a username here is just
// the name the client presents, adopted exactly as if it had been typed
// into the username field and committed. `as` is accepted as an alias
// because the API's reads already name the reader that way (?as=).

// The username a shared link asks the page to adopt, trimmed, or null when
// the link carries no usable name. `user` wins over the `as` alias.
export function usernameFromSearch(search) {
  const params = new URLSearchParams(search || '');
  const raw = params.get('user') ?? params.get('as');
  if (raw == null) return null;
  const name = raw.trim();
  return name === '' ? null : name;
}
