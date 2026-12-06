# Research — Okta session vs MFA re-prompt (Tavily, 2026-12-06)

Short answer: both behaviours are primarily **server-side Okta policy**.
An extension can at best reset the *idle* timer if Okta counts its
request as activity. It cannot extend the absolute session lifetime,
and it cannot extend the MFA/device-cookie lifetime.

## 1. Signed-in session (global session policy)

- **Max idle time** (default 120 min): expires after inactivity.
  Extension: maybe, indirectly — unproven for Okta (see section 3).
- **Max lifetime**: absolute cap from sign-in regardless of activity.
  Extension: no.
- **Persistent cookie** (`usePersistentCookie`, "Keep me signed in"):
  survives browser close until global expiry; admin must enable it,
  user must tick the box, admins excluded. Extension: no — must never
  clear the `idx`/`Dt` cookies.
- Admin Console has separate caps (lifetime max 24h, idle max 2h).

## 2. MFA re-prompt (separate knob)

- Policy rule: "After MFA lifetime expires for the device cookie" +
  MFA lifetime (minutes/hours/days), set via "Do not challenge me on
  this device…" / "Remember this device" at authentication time.
- Enforced only when a new session is created or device changes:
  an absolute clock from the MFA event. No ping slides it forward.
- Third-party MFA (e.g. Duo trust-browser) has its own window.
- Extension job here: do no harm — never clear cookies for the Okta origin.

## 3. Plausible extension (idle only, not yet implemented)

Precedent: "Session Alive", "Long Live the Session", staying_alive —
periodic background fetch to stop idle timeouts.

Design sketch for next step:

- MV3 service worker + `chrome.alarms` → periodic
  `fetch(url, {credentials: "include"})` to one user-configured Okta origin.
- Candidate ping URLs: the Okta dashboard page first;
  `/api/v1/sessions/me` is **deprecated and undocumented** per Okta —
  avoid relying on it.
- Permissions: narrow `host_permissions` for that one origin only,
  plus `alarms`/`storage`. No content script needed initially.
- Risks: may not count as activity at all; rate limits; absolute
  lifetime still applies; circumventing employer security policy —
  personal device / own tenant only, check org policy first.

## 4. Browser test needed from the user (only remaining unknown)

Cannot be answered without a real Okta login:

1. Your Okta origin (e.g. `https://example.okta.com`) — never passwords.
2. Does signing in show "Keep me signed in" / "Do not challenge me on
   this device…"? (Tells us if persistent cookie + device cookie apply.)
3. Idle test: sign in, leave idle past nothing, note when the
   "session expiring" / re-login prompt appears. That reveals the
   effective idle setting.
4. Later, with a ping prototype: leave idle longer than (3) with pings
   on; note whether re-login was avoided and whether the absolute cap
   still fired. That decides whether the extension works at all.

Deterministic alternative regardless: ask the Okta admin to raise idle
time, set a long MFA lifetime, and enable persistent cookies.

## Sources

- help.okta.com — Add a global session policy rule; Configure Admin Console session lifetime
- developer.okta.com — Configure sign-on policies (archive); Understand sessions after OIE upgrade (`/sessions/me` deprecated)
- support.okta.com — Global session cookies persist across browser sessions; Configure "Remember Device" prompt period; Admin Console session lifetime
- chromewebstore / GitHub — Session Alive, Long Live the Session, snytkine/staying_alive

## 5. Update — Choice Hotels tenant + "refresh token?" (2026-12-06)

User data: origin `choicehotels.okta.com`; "Keep me signed in" /
remember-device checkboxes make no observable difference either way
(persistent cookie likely not enabled, or lifetime dominates); idle
duration unknown, but the 2FA timer is observed slightly longer than
the session timer — so idle-session expiry is the frequent pain.

Unauthenticated probe: `GET /` -> 302 `/app/UserHome?...`;
`GET /app/UserHome` -> 200 SPA shell (6,334 bytes, rate-limit header
60); `GET /api/v1/sessions/me` -> 404 on this tenant (deprecated, do
not use). Ping target chosen: `/app/UserHome`.

"Automatically refresh the token": app access/refresh tokens are
per-app OAuth credentials held by each app's own origin (often in
memory/localStorage, rotating refresh tokens with reuse detection).
An extension pinned to the Okta origin cannot read them and must not
try. The refreshable substrate is the IdP session (`idx` cookie) that
SSO and silent `authorize(prompt=none)` renewals depend on — keeping
that session from idling out is exactly what the ping attempts. It
still cannot extend the absolute session lifetime or MFA lifetime.

Prototype v0.2.0: `chrome.alarms` (default 5 min) -> credentialed
fetch of `/app/UserHome`; popup toggles enable/interval, "Ping now",
and stores `{at,status,finalPath,bytes,error}` as `lastPing`.
Browser test: ping while signed in vs signed out (compare bytes),
then idle past the usual timeout with pings on.
