# Okta Caffeinated

Manifest V3 Chrome extension: periodically performs a silent OIDC
authorize (`prompt=none`, default) or a dashboard fetch against an
Okta tenant host, trying to keep the IdP session from idling out.
Any returned auth code is discarded, never stored. It cannot extend
Okta's absolute session lifetime or MFA lifetime — server policy.
Verbose redacted logging in the popup + service-worker console.
See `RESEARCH.md` sections 6–10. Defaults target Choice Hotels
(`choicehotels.okta.com`); all settings are editable in the popup.
Toolbar icon states: faint/blank when signed out or idle, translucent
deep-blue with white lowercase "okta" + cup when signed in/active,
red cup only when the last ping genuinely failed (fetch exception
or a non-`login_required` OAuth error); `login_required` simply
means not signed in and stays blank. No content scripts — the service
worker sleeps between alarms, so idle memory cost is minimal.

## Settings (popup)

- **Enabled / Ping interval** — keepalive on/off, 1–60 min.
- **Okta host** — e.g. `choicehotels` or `choicehotels.okta.com`
  (normalised; bare names get `.okta.com` appended). Non-default
  hosts prompt for a one-origin permission grant on **Save settings**.
- **Client ID (public)** — default is the Okta end-user dashboard's
  public SPA client; not a secret.
- **Keepalive mode** — `Silent authorize (prompt=none)` or
  `Dashboard page fetch` (`GET /app/UserHome`).
- **Authorize path / Redirect URI / Scope** — defaults
  `/oauth2/v1/authorize`, blank (= `https://<host>/enduser/callback`),
  `openid profile email`.
- **Log out path + Log out button** — default `/login/signout`; the
  button opens that sign-out page in a new tab (Okta's signed-out
  page) and blanks the icon. Some tenants require RP-initiated
  logout with `id_token_hint` — adjust the path if yours errors.
- **Stop after (hours, 0 = never, max 12)** — auto-stop deadline, **default 3**.
  The window starts when keepalive is enabled/applied
  (saving settings or toggling Enabled restarts it). At the deadline
  pinging stops and the session expires per Okta policy — it does
  NOT actively log you out. Popup shows time remaining.

Compatibility: one IdP session per tenant host backs SSO for all of
that tenant's apps, so keeping it alive covers all of them (per-app
token/session lifetimes still apply). Another tenant = another host.

## Layout

- `manifest.json` — MV3; `alarms`+`storage`; icons in `icons/`; host permission for `choicehotels.okta.com`, optional `https://*/*` requested per exact origin on Save
- `icons/` — coffee-cup PNGs (16/48/128) in three states: idle (blank/faint), active (deep blue + "okta"), red (error)
- `background.js` — service worker: alarm ping (authorize/dashboard), deadline alarm, Log out tab opening, action-icon switching, `lastPing` + 200-entry verbose `log` ring buffer (secrets masked)
- `popup.html` / `popup.js` / `popup.css` — grouped settings (Schedule / Tenant / Endpoint in a collapsible), Ping now / Save / Log out, deadline countdown, last-ping status, 10px monospace log tail with errors in red + Clear log
- `tests/worker.test.js` — stubbed-Chrome unit tests (see Tests)
- `RESEARCH.md` — Tavily research + tenant probe + token analysis + v0.4/v0.5 notes

## Tests

```
node --test tests/worker.test.js    # or: npm test
```

No dependencies, browser, or network. Covers: fresh-install defaults
+ 3h deadline, update migration (0 → 3, other values kept), clamping/
host normalisation edge cases, custom authorize settings, secret
masking (first 5 chars + `********`) and non-storage of codes/state/
nonce/PKCE values, dashboard mode, icon state switching
(idle/active/red), fetch-failure and `login_required` outcomes,
deadline stop (alarm ping blocked, manual ping still works),
disabled install, log ring-buffer cap, and the Log out URL/tab.

## Load unpacked

1. Brave -> `brave://extensions` -> enable **Developer mode**.
2. **Load unpacked** -> select this directory (the folder containing `manifest.json`).
3. After any code update, press the reload icon on the extension card.
4. Click the toolbar icon; set Enabled/interval/host/etc., **Save settings**, or press **Ping now**.

No build step, no dependencies. Icons are generated PNGs in `icons/`.

## Browser test

1. Sign in to your Okta tenant, popup -> **Ping now**.
   Authorize mode: expect `silent auth renewed` and the blue "okta" icon.
   Dashboard mode: `dashboard fetched`.
2. Sign out (or popup -> **Log out**), **Ping now** again.
   Expect `login_required` — simply not signed in (e.g. the browser
   was closed and the non-persistent session cookie is gone): blank
   icon, neutral last-ping text. Only fetch exceptions and OAuth
   errors other than `login_required` are red. After the Log out
   button itself the icon also goes blank.
   Note: dashboard mode cannot reliably distinguish the signed-out
   shell, so use authorize mode for signed-in detection.
3. Idle test: leave untouched past your usual timeout with keepalive on.
   Still signed in = counts as activity. Deadline test: set Stop after to
   a tiny value, save, watch for `deadline.started` -> `deadline.reached`
   in the log and Enabled flipping off.

## Logs + safe console inspection

- Popup: last 12 log lines live (10px monospace; errors in red, warnings amber); ring buffer holds 200. **Clear log** wipes it.
- Service worker console: `brave://extensions` -> Okta Caffeinated -> **service worker** -> inspect.
- Events: install/startup, schedule/deadline scheduling, alarms, storage
  changes, messages, ping start/result/error, deadline started/reached,
  icon.set, logout.opened/failed. Secrets appear only as first 5 chars
  + `********`; codes/tokens are never logged or stored.
- On the Okta dashboard page, DevTools console — metadata only, prints
  NO token values. Paste this, don't paste `localStorage` itself:

```
(()=>{try{const t=JSON.parse(localStorage.getItem('okta-token-storage')||'{}');const c=(t.accessToken&&t.accessToken.claims)||{};const d=(v)=>v?new Date(v*1000).toISOString():null;console.log({expiresAt:t.accessToken?d(t.accessToken.expiresAt):null,exp:d(c.exp),iat:d(c.iat),auth_time:d(c.auth_time),scopes:t.accessToken?t.accessToken.scopes:null,hasIdToken:!!t.idToken,hasAccessToken:!!t.accessToken,hasRefreshToken:!!t.refreshToken});}catch(e){console.log('no okta-token-storage',String(e));}})()
```
