// Board Game Sandbox — the shared hamburger menu.
//
// Every page carries the SAME header menu (Tyler, 16 Dec 2026): the
// markup block is identical in each page's header (button#menu-btn +
// nav#menu with the same items), and this module is the ONE wiring
// for it — toggle on the button, close on an outside click or
// Escape, and the Change name link refreshed at open time with the
// current table (when the page has one) so saving a name lands back
// on the table the reader came from. Pages import and call
// wireMenu(); a page (or test double) without the markup is a no-op.
//
// The module also carries the PWA wiring (Tyler, 16 Dec 2026): it
// registers the service worker (web/sw.js — app shell only, the API
// is never cached) and owns the menu's "Install app" entry. There
// are two install routes: the browser's own prompt
// (beforeinstallprompt — Android/desktop Chrome) and the manual
// Share-sheet route, which is the ONLY route on iOS (Apple offers no
// programmatic prompt in any iOS browser — Janelle's testing,
// 17 Dec 2026). No popups, ever: the prompt fires only from a tap on
// that entry, and the manual route shows instructions on a tap.

// Whether the Install entry shows: whenever the app is not running
// installed/standalone AND some route exists — a live prompt, or a
// platform with the manual route (iOS).
export function installItemVisible({ hasPrompt, standalone, ios }) {
  return !standalone && (!!hasPrompt || !!ios);
}

// What a tap on the Install entry does: fire the browser prompt when
// one is in hand; otherwise (iOS) show the Share → Add to Home
// Screen instructions; 'hidden' mirrors installItemVisible — the
// entry isn't on screen to be tapped.
export function installClickRoute({ hasPrompt, standalone, ios }) {
  if (!installItemVisible({ hasPrompt, standalone, ios })) return 'hidden';
  return hasPrompt ? 'prompt' : 'instructions';
}

// The Notifications entry's state (Phase 2 push, Tyler, 16 Dec
// 2026). Notifications are a USER-level setting — the entry lives in
// this menu on every page and covers every table the user plays at:
//   'hidden'          — no saved username yet, or the platform has
//                       no push support at all (and isn't the iOS
//                       case below);
//   'explain-install' — iOS without the installed app: Safari only
//                       delivers push to home-screen apps, so the
//                       entry explains that instead of asking for a
//                       permission it cannot use;
//   'off' / 'on'      — this device is / is not subscribed for the
//                       saved username.
export function notifyUiState({ username, supported, ios, standalone, subscribed }) {
  if (!username) return 'hidden';
  if (!supported) {
    if (ios && !standalone) return 'explain-install';
    return 'hidden';
  }
  return subscribed ? 'on' : 'off';
}

function savedUsername() {
  try {
    return (localStorage.getItem('bgs-username') || '').trim() || null;
  } catch {
    return null;
  }
}

function pushSupported() {
  return (
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    'serviceWorker' in navigator &&
    typeof Notification !== 'undefined'
  );
}

function isIos() {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent || '');
}

function urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

let deferredInstallPrompt = null;

function isStandalone() {
  if (typeof window === 'undefined') return false;
  return (
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

function refreshInstallItem() {
  if (typeof document === 'undefined') return;
  const item = document.querySelector('#menu-install');
  if (item) {
    item.hidden = !installItemVisible({
      hasPrompt: !!deferredInstallPrompt,
      standalone: isStandalone(),
      ios: isIos(),
    });
  }
}

// The manual install route's instructions panel (iOS): built once,
// on first use, so every page carrying the menu gets it without
// repeating markup. Wording fits both iOS Safari and iOS Chrome —
// both install through the Share sheet.
function showInstallHelp() {
  let panel = document.querySelector('#install-help');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'install-help';
    panel.className = 'install-help';
    const title = document.createElement('p');
    title.className = 'install-help-title';
    title.textContent = '📲 Install Sandbox';
    const body = document.createElement('p');
    body.textContent =
      'Tap the Share icon (the square with an arrow pointing up), then choose “Add to Home Screen”.';
    const done = document.createElement('button');
    done.type = 'button';
    done.textContent = 'Got it';
    done.addEventListener('click', () => { panel.hidden = true; });
    panel.append(title, body, done);
    document.body.appendChild(panel);
  }
  panel.hidden = false;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // no automatic mini-infobar/popup — the menu entry is the offer
    deferredInstallPrompt = e;
    refreshInstallItem();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    refreshInstallItem();
  });
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      // Background registration: the worker updates in the
      // background and takes over on the next navigation — nothing
      // here reloads or disturbs a game in progress.
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
}

export function wireMenu({ getTableId } = {}) {
  const menuEl = document.querySelector('#menu');
  const menuBtn = document.querySelector('#menu-btn');
  if (!menuEl || !menuBtn) return;

  const closeMenu = () => {
    menuEl.hidden = true;
  };

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Change name goes to the name page in edit mode, carrying the
    // current table so saving lands back here.
    const changeName = document.querySelector('#menu-change-name');
    if (changeName) {
      let tableId = null;
      if (getTableId) tableId = getTableId();
      if (!tableId && typeof location !== 'undefined') {
        tableId = new URLSearchParams(location.search).get('table');
      }
      changeName.setAttribute(
        'href',
        `/name.html?edit=1${tableId ? `&table=${encodeURIComponent(tableId)}` : ''}`
      );
    }
    menuEl.hidden = !menuEl.hidden;
  });
  document.addEventListener('click', (e) => {
    if (!menuEl.hidden && !menuEl.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });

  // The Install entry (see the PWA wiring above): a tap follows the
  // route installClickRoute picks — the browser's own prompt when
  // one is in hand (the offer is spent either way), or the manual
  // Share-sheet instructions on iOS, where no prompt ever exists.
  const installItem = document.querySelector('#menu-install');
  if (installItem) {
    installItem.addEventListener('click', async (e) => {
      e.preventDefault();
      const route = installClickRoute({
        hasPrompt: !!deferredInstallPrompt,
        standalone: isStandalone(),
        ios: isIos(),
      });
      if (route === 'hidden') return;
      closeMenu();
      if (route === 'instructions') {
        showInstallHelp();
        return;
      }
      const prompt = deferredInstallPrompt;
      deferredInstallPrompt = null;
      refreshInstallItem();
      try {
        await prompt.prompt();
        await prompt.userChoice;
      } catch {
        /* the browser declined to show it — nothing to do */
      }
    });
    refreshInstallItem();
  }

  // The Notifications entry (Phase 2): a user-level on/off for push
  // on THIS device, under the saved username. Permission is asked
  // only on the tap that turns it on. Turning it off unsubscribes
  // in the browser AND deletes the server record. When a live
  // subscription is found, its server record is re-registered
  // (idempotent upsert) so a pruned or lost row self-heals.
  const notifyItem = document.querySelector('#menu-notify');
  if (notifyItem) {
    const refreshNotify = async () => {
      const username = savedUsername();
      let subscribed = false;
      let sub = null;
      if (username && pushSupported()) {
        try {
          const reg = await navigator.serviceWorker.ready;
          sub = await reg.pushManager.getSubscription();
          subscribed = !!sub;
        } catch {
          subscribed = false;
        }
      }
      const state = notifyUiState({
        username,
        supported: pushSupported(),
        ios: isIos(),
        standalone: isStandalone(),
        subscribed,
      });
      if (state === 'hidden') {
        notifyItem.hidden = true;
        return;
      }
      notifyItem.hidden = false;
      if (state === 'explain-install') {
        notifyItem.textContent =
          '🔔 Notifications need the installed app — add Sandbox to your home screen first';
        notifyItem.dataset.state = state;
        return;
      }
      notifyItem.dataset.state = state;
      notifyItem.textContent = `🔔 Notifications for ${username}: ${state}`;
      if (sub && username) {
        // Self-heal the server record for this live subscription.
        fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, subscription: sub.toJSON() }),
        }).catch(() => {});
      }
    };
    notifyItem.addEventListener('click', async (e) => {
      e.preventDefault();
      const state = notifyItem.dataset.state;
      if (state === 'explain-install' || state === 'hidden') return;
      const username = savedUsername();
      if (!username || !pushSupported()) return;
      try {
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        if (existing) {
          // Turn off: delete the server record, then unsubscribe.
          await fetch('/api/push/subscribe', {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, endpoint: existing.endpoint }),
          }).catch(() => {});
          await existing.unsubscribe();
        } else {
          // Turn on: permission only now, on this tap.
          const permission = await Notification.requestPermission();
          if (permission !== 'granted') return;
          const keyRes = await fetch('/api/push/vapid-public-key');
          const { publicKey } = await keyRes.json();
          const sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlB64ToUint8Array(publicKey),
          });
          await fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, subscription: sub.toJSON() }),
          });
        }
      } catch {
        /* a failed toggle leaves the state as it was */
      }
      refreshNotify();
    });
    refreshNotify();
  }
}
