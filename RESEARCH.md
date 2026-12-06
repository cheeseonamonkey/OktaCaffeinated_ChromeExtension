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

## 6. Update — token dump analysis + silent authorize + verbose log (2026-12-06)

Console dump (values NOT stored here; user pasted live tokens in chat —
advised sign-out/revoke, never paste `localStorage` again): the Okta
dashboard client (`okta.2b1959c8-...`, public SPA client) holds an ID
token + access token with a 3600s lifetime and granted scopes WITHOUT
`offline_access`; there is no refresh token in `okta-token-storage`.
So there is no refresh-token grant to use for this client. The SDK
renews by silent authorize against the IdP session instead.

v0.3.0 therefore replaces the static page ping with a silent
authorize: `GET /oauth2/v1/authorize?prompt=none&response_type=code`
+ PKCE (S256), scope `openid profile email`, redirect
`/enduser/callback`. Outcome classification only — `renewed` (code
present, value discarded, never stored), `login_required`, error
param, or login page. Still depends on the IdP session being alive;
if it idled out, silent auth fails — the log distinguishes these.

Verbose logging: service worker mirrors every event to its console
(Brave: `brave://extensions` -> Details -> service worker -> inspect)
and to a 200-entry `log` ring buffer in `chrome.storage.local`,
rendered as a tail in the popup. Events: install/startup, schedule
start/created/disabled, alarm fired, storage changes, messages,
ping start (redacted params), ping result (status/outcome/final
path/query-key names/bytes/duration), ping errors. No codes, tokens,
state, nonce, or PKCE values are logged. Guard: log-only storage
changes are ignored by the reschedule handler to prevent a loop.

## 7. Update — settings, endpoints, deadline, all-tenants (v0.4.0)

Exposed in the popup, defaults all Choice Hotels: Okta host
(`choicehotels` or full host normalised to `*.okta.com`), public
client ID, mode (`authorize` = silent `prompt=none` code flow, or
`dashboard` = credentialed GET of `/app/UserHome`), authorize path,
redirect URI (blank = `https://<host>/enduser/callback`), scope.

Hosts beyond the default need a runtime permission grant:
`optional_host_permissions: https://*/*` in the manifest, requested
for the exact origin on Save (`chrome.permissions.request`, user
gesture in the popup). Compatibility: one IdP session per tenant
host backs SSO for all of that tenant's apps (SAML/OIDC); keeping
that session alive covers all of them — per-app token/session
lifetimes still apply. A different tenant is just a host change.

Auto-stop deadline (`stopAfterHours`, 0 = never, max 720): the
window starts when keepalive is enabled/applied (saving settings or
toggling Enabled resets `startedAt`). A dedicated deadline alarm
fires at `startedAt + hours`; at that point both alarms are cleared,
`enabled` is set false, and `deadline.reached` is logged. It does
NOT actively log you out (no `end_session` call) — it simply stops
pinging so the session expires per Okta policy, e.g. set 8 for a
workday. Manual Ping now remains an explicit one-off after that.

## 8. Update — UI grouping, icons, red errors, 3h default stop (v0.4.2)

Popup reorganised into Schedule / Tenant / Endpoint (native
`<details>`, no JS) / Log sections with minimal neutral styling;
all element IDs unchanged. Coffee-cup toolbar/manifest icons
(pixel-drawn PNGs in `icons/`, normal + red variants); the action
icon switches to red when the last ping errored (`error`,
`login_required`, or an OAuth error param) and back on success
(`icon.set` logged). Popup log renders per-entry spans: errors in
red, warnings amber; failed last-ping/status text is red too.
Default `stopAfterHours` is now 3 (was 0); existing installs stored
at 0 are migrated to 3 once on update. Still no forced logout at
the deadline — pinging stops and Okta expiry follows.

## 9. Update — tests, icon states, Log out, masking (v0.5.0)

Permanent tests: `tests/worker.test.js` (Node built-in runner, no
deps) loads `background.js` in a fresh `vm` context per scenario
with stubbed `chrome.*`/`fetch` — defaults, update migration,
clamping/normalisation edges, custom authorize URL, secret
non-storage, dashboard mode, icon switching, deadline stop,
disabled state, log cap, logout URL.

Icon states from `lastPing` (no content script, so no per-tab
memory; the worker sleeps between alarms): idle = faint/blank cup
(no ping yet, signed out, `login_page`, `signed_out`, deadline
reached); active = translucent deep-blue rounded background with
white cup + lowercase "okta" text (renewed/fetched); red = last
ping failed. Log out button opens `<host>/login/signout` (setting
`logoutPath`) in a new tab via `chrome.tabs.create`, records a
`signed_out` lastPing (icon back to idle), and logs
`logout.opened`. Log secrets are masked to first 5 chars +
`********` (values are generated before `ping.start` is logged);
popup log font is 10px monospace.

Cap addendum (v0.5.0): `stopAfterHours` maximum is 12h, clamped in the worker and popup (input max + save clamp) and covered by tests. Section 7 above records the earlier 720h cap.

## 10. Final pass (v0.5.1)

`login_required` reclassified: it is the expected not-signed-in
answer (for example after the browser was closed and the
non-persistent session cookie was discarded), so it now maps to
the blank idle icon and neutral popup text. Red is reserved for
fetch exceptions and OAuth errors other than `login_required`
(e.g. bad client/redirect configuration). Popup `refresh()` no
longer overwrites the field currently being edited (alarm-driven
storage writes used to clobber in-progress typing). Host
validation now requires well-formed labels (no leading/trailing
hyphens). Dashboard mode still cannot distinguish the signed-out
shell from the signed-in one, so authorize mode is the
signed-in detector.
