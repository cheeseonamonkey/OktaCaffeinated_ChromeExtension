# Okta Caffeinated

Manifest V3 Chrome extension prototype: periodically pings
`https://choicehotels.okta.com/app/UserHome` (cookies attached) to try
to reset Okta's idle-session timer. It cannot extend Okta's absolute
session lifetime or MFA lifetime — those are server policy. See
`RESEARCH.md`.

## Layout

- `manifest.json` — MV3 manifest; `alarms`+`storage`, host permission for `choicehotels.okta.com` only
- `background.js` — service worker: alarm ping, stores `lastPing` diagnostic
- `popup.html` / `popup.js` / `popup.css` — enable/interval controls, Ping now, last-ping status
- `RESEARCH.md` — Tavily research: idle vs absolute lifetime vs MFA lifetime, tenant probe

## Load unpacked

1. Chrome -> `chrome://extensions` -> enable **Developer mode**.
2. **Load unpacked** -> select this directory.
3. Click the toolbar icon; toggle Enabled / interval, or press **Ping now**.

No build step, no dependencies, no icons yet.

## Browser test (the open question)

1. Sign in to choicehotels.okta.com normally, open popup -> **Ping now**; note status/bytes.
2. Sign out, **Ping now** again; compare (signed-out shell was 6,334 bytes in probe).
3. Signed in, Enabled at 5 min: leave the browser idle past your usual timeout.
   Still signed in = idle-reset works. Logged out at the same time = Okta does
   not count the background fetch as activity (or the absolute cap hit); then
   only an admin policy change (longer idle / MFA lifetime) helps.
