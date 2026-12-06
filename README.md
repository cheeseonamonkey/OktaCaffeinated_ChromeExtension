# Okta Caffeinated

Manifest V3 Chrome extension: periodically performs a silent OIDC
authorize (`prompt=none`, default) or a dashboard fetch against an
Okta tenant host, trying to keep the IdP session from idling out.
Any returned auth code is discarded, never stored. It cannot extend
Okta's absolute session lifetime or MFA lifetime — server policy.
Verbose redacted logging in the popup + service-worker console.
See `RESEARCH.md` sections 6–8. Defaults target Choice Hotels
(`choicehotels.okta.com`); all settings are editable in the popup.
Toolbar icon is a coffee cup; it turns red when the last ping failed.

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
- **Stop after (hours, 0 = never)** — auto-stop deadline, **default 3**.
  The window starts when keepalive is enabled/applied
  (saving settings or toggling Enabled restarts it). At the deadline
  pinging stops and the session expires per Okta policy — it does
  NOT actively log you out. Popup shows time remaining.

Compatibility: one IdP session per tenant host backs SSO for all of
that tenant's apps, so keeping it alive covers all of them (per-app
token/session lifetimes still apply). Another tenant = another host.

## Layout

- `manifest.json` — MV3; `alarms`+`storage`; icons in `icons/`; host permission for `choicehotels.okta.com`, optional `https://*/*` requested per exact origin on Save
- `icons/` — coffee-cup PNGs (16/48/128) + red variants (`icon-red*.png`) shown when the last ping failed
- `background.js` — service worker: alarm ping (authorize/dashboard), deadline alarm, action-icon switching, `lastPing` + 200-entry verbose `log` ring buffer (redacted)
- `popup.html` / `popup.js` / `popup.css` — grouped settings (Schedule / Tenant / Endpoint in a collapsible), Ping now, deadline countdown, last-ping status, log tail with errors in red + Clear log
- `RESEARCH.md` — Tavily research + tenant probe + token analysis + v0.4 notes

## Load unpacked

1. Brave -> `brave://extensions` -> enable **Developer mode**.
2. **Load unpacked** -> select this directory (the folder containing `manifest.json`).
3. After any code update, press the reload icon on the extension card.
4. Click the toolbar icon; set Enabled/interval/host/etc., **Save settings**, or press **Ping now**.

No build step, no dependencies. Icons are generated PNGs in `icons/`.

## Browser test

1. Sign in to your Okta tenant, popup -> **Ping now**.
   Authorize mode: expect `silent auth renewed`. Dashboard mode: `dashboard fetched`.
2. Sign out, **Ping now** again. Expect `login_required` (red log line, red last-ping text, red toolbar icon).
3. Idle test: leave untouched past your usual timeout with keepalive on.
   Still signed in = counts as activity. Deadline test: set Stop after to
   a tiny value, save, watch for `deadline.started` -> `deadline.reached`
   in the log and Enabled flipping off.

## Logs + safe console inspection

- Popup: last 12 log lines live (errors in red, warnings amber); ring buffer holds 200. **Clear log** wipes it.
- Service worker console: `brave://extensions` -> Okta Caffeinated -> **service worker** -> inspect.
- Events (redacted — no codes/tokens/state/nonce/PKCE values): install/startup,
  schedule/deadline scheduling, alarms, storage changes, messages,
  ping start/result/error, deadline started/reached, icon.set.
- On the Okta dashboard page, DevTools console — metadata only, prints
  NO token values. Paste this, don't paste `localStorage` itself:

```
(()=>{try{const t=JSON.parse(localStorage.getItem('okta-token-storage')||'{}');const c=(t.accessToken&&t.accessToken.claims)||{};const d=(v)=>v?new Date(v*1000).toISOString():null;console.log({expiresAt:t.accessToken?d(t.accessToken.expiresAt):null,exp:d(c.exp),iat:d(c.iat),auth_time:d(c.auth_time),scopes:t.accessToken?t.accessToken.scopes:null,hasIdToken:!!t.idToken,hasAccessToken:!!t.accessToken,hasRefreshToken:!!t.refreshToken});}catch(e){console.log('no okta-token-storage',String(e));}})()
```
