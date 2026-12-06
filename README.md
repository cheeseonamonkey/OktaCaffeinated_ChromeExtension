# Okta Caffeinated

Manifest V3 Chrome extension prototype: every N minutes it performs a
silent OIDC authorize (`prompt=none`) against choicehotels.okta.com
(cookies attached; any returned code is discarded, never stored),
trying to keep the IdP session from idling out. It cannot extend
Okta's absolute session lifetime or MFA lifetime — server policy.
Verbose redacted logging in the popup + service-worker console.
See `RESEARCH.md` section 6 for why silent authorize, not a page
ping or a refresh-token grant (this dashboard client has no
refresh token: no `offline_access` scope was granted).

## Layout

- `manifest.json` — MV3 manifest; `alarms`+`storage`, host permission for `choicehotels.okta.com` only
- `background.js` — service worker: alarm silent-auth ping, `lastPing` + 200-entry verbose `log` ring buffer (redacted)
- `popup.html` / `popup.js` / `popup.css` — enable/interval controls, Ping now, last-ping status, log tail + Clear log
- `RESEARCH.md` — Tavily research + tenant probe + token-dump analysis

## Load unpacked

1. Brave -> `brave://extensions` -> enable **Developer mode**.
2. **Load unpacked** -> select this directory (the folder containing `manifest.json` — this repo root).
3. After any code update, press the reload icon on the extension card.
4. Click the toolbar icon; toggle Enabled / interval, or press **Ping now**.

No build step, no dependencies, no icons yet.

## Browser test (the open question)

1. Sign in to choicehotels.okta.com, open popup -> **Ping now**.
   Expect status `silent auth renewed` and log lines `ping.start` + `ping.result`.
2. Sign out, **Ping now** again. Expect `login_required` or a login page.
3. Signed in, Enabled at 5 min: leave idle past your usual timeout.
   Still signed in afterwards = silent authorize counts as activity.
   `login_required` at the usual time = it does not (or the absolute
   cap hit); then only an admin policy change (longer idle / MFA
   lifetime) helps.

## Logs + safe console inspection

- Popup: last 12 log lines live; ring buffer holds 200. **Clear log** wipes it.
- Service worker console: `brave://extensions` -> Okta Caffeinated -> **service worker** -> inspect.
- Log events (all redacted — no codes/tokens/state/nonce/PKCE values):
  install/startup, schedule start/created/disabled, alarm fired,
  storage changes, messages, ping start, ping result
  (status/outcome/final path/query-key names/bytes/duration), ping errors.
- On the Okta dashboard page, DevTools console — metadata only, prints
  NO token values. Paste this, don't paste `localStorage` itself:

```
(()=>{try{const t=JSON.parse(localStorage.getItem('okta-token-storage')||'{}');const c=(t.accessToken&&t.accessToken.claims)||{};const d=(v)=>v?new Date(v*1000).toISOString():null;console.log({expiresAt:t.accessToken?d(t.accessToken.expiresAt):null,exp:d(c.exp),iat:d(c.iat),auth_time:d(c.auth_time),scopes:t.accessToken?t.accessToken.scopes:null,hasIdToken:!!t.idToken,hasAccessToken:!!t.accessToken,hasRefreshToken:!!t.refreshToken});}catch(e){console.log('no okta-token-storage',String(e));}})()
```
