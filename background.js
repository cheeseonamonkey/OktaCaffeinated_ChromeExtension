// Okta Caffeinated — MV3 service worker (v0.5.1).
//
// Keeps an Okta IdP session from idling out by periodically performing
// a silent OIDC authorize (prompt=none, default mode) or a dashboard
// page fetch (mode=dashboard). One IdP session per tenant host backs
// SSO for all apps of that tenant, so keeping it alive covers all of
// that tenant's apps; per-app token/session lifetimes still apply.
// No content scripts: this worker sleeps between alarms (low memory).
//
// Defaults target choicehotels.okta.com; host/client/endpoint/scope
// are user settings (see popup). Any returned auth code is discarded,
// never stored. This cannot extend Okta's absolute session lifetime
// or MFA lifetime (server policy). See RESEARCH.md.
//
// Auto-stop deadline: stopAfterHours window (DEFAULT 3h, max 12h, 0 = no
// deadline) starting when keepalive is (re)enabled/applied. At the
// deadline the extension stops pinging (it does NOT actively log you
// out) and the session then expires per Okta policy. The popup's
// Log out button is separate: it opens the tenant sign-out page
// (logoutPath, default /login/signout) in a new tab.
//
// The default client_id is the Okta end-user dashboard's PUBLIC SPA
// client id. It is not a secret and no tokens/codes are stored.
//
// Icon states (action icon, from lastPing):
//   idle   — blank/faint cup: no ping yet, signed out, logged out via
//            the Log out button, login page, or deadline reached.
//   active — deep-blue translucent rounded background, white cup and
//            lowercase "okta": last ping renewed/fetched (signed in).
//   red    — red cup: last ping genuinely failed (fetch exception or
//            an OAuth error other than login_required).
//
// Logging: mirrored to the service-worker console and a 200-entry
// ring buffer in chrome.storage.local "log" (popup tail, errors in
// red). Writes are serialized through a promise queue. Secrets in
// logs are masked to first 5 chars + ********; codes/tokens are
// never logged or stored.
const ALARM_NAME = "okta-keepalive";
const DEADLINE_ALARM_NAME = "okta-deadline";
const MAX_LOG_ENTRIES = 200;
const ICON_PATHS_IDLE = { 16: "icons/icon-idle16.png", 48: "icons/icon-idle48.png", 128: "icons/icon-idle128.png" };
const ICON_PATHS_ACTIVE = { 16: "icons/icon-active16.png", 48: "icons/icon-active48.png", 128: "icons/icon-active128.png" };
const ICON_PATHS_ERROR = { 16: "icons/icon-red16.png", 48: "icons/icon-red48.png", 128: "icons/icon-red128.png" };
const DEFAULTS = {
  enabled: true,
  intervalMinutes: 5,
  host: "choicehotels.okta.com",
  clientId: "okta.2b1959c8-bcc0-56eb-a589-cfcfb7422f26",
  mode: "authorize",
  authorizePath: "/oauth2/v1/authorize",
  redirectUri: "",
  scope: "openid profile email",
  logoutPath: "/login/signout",
  stopAfterHours: 3,
  startedAt: null,
  deadlineReachedAt: null,
};
const SETTING_KEYS = [
  "enabled", "intervalMinutes", "host", "clientId", "mode",
  "authorizePath", "redirectUri", "scope", "logoutPath", "stopAfterHours",
  "startedAt", "deadlineReachedAt", "lastPing", "log",
];

let logQueue = Promise.resolve();

async function writeLogEntry(entry) {
  const line = "[" + new Date(entry.at).toISOString() + "] [OktaCaffeinated] " + entry.level + " " + entry.event;
  if (entry.level === "error") {
    console.error(line, entry.data ?? "");
  } else if (entry.level === "warn") {
    console.warn(line, entry.data ?? "");
  } else {
    console.log(line, entry.data ?? "");
  }
  try {
    const stored = await chrome.storage.local.get("log");
    const log = [...(stored.log ?? []), entry].slice(-MAX_LOG_ENTRIES);
    await chrome.storage.local.set({ log });
  } catch (err) {
    console.error("[" + new Date().toISOString() + "] [OktaCaffeinated] error log.write_failed", err);
  }
}

function appendLog(level, event, data = null) {
  const entry = { at: Date.now(), level, event, data };
  logQueue = logQueue.then(() => writeLogEntry(entry), () => writeLogEntry(entry));
  return logQueue;
}

function maskSecret(value) {
  const s = String(value ?? "");
  return s.length > 5 ? s.slice(0, 5) + "********" : "********";
}

function isErrorPing(lastPing) {
  // login_required is the expected "not signed in" answer (e.g. the
  // browser was closed and the non-persistent session cookie is gone),
  // not an error: it maps to the idle icon. Genuine failures are fetch
  // exceptions and other OAuth error params (bad config, etc.).
  return Boolean(lastPing && (lastPing.error || lastPing.outcome === "error" || (lastPing.errorParam && lastPing.errorParam !== "login_required")));
}

function iconVariantFor(lastPing) {
  if (isErrorPing(lastPing)) return "red";
  if (lastPing && (lastPing.outcome === "renewed" || lastPing.outcome === "fetched")) return "active";
  return "idle";
}

async function updateActionIcon(lastPing) {
  const variant = iconVariantFor(lastPing);
  const path = variant === "red" ? ICON_PATHS_ERROR : variant === "active" ? ICON_PATHS_ACTIVE : ICON_PATHS_IDLE;
  try {
    await chrome.action.setIcon({ path });
    await appendLog("info", "icon.set", { variant });
  } catch (err) {
    await appendLog("warn", "icon.set_failed", { message: String(err && err.message ? err.message : err) });
  }
}

function clampInterval(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return DEFAULTS.intervalMinutes;
  return Math.min(10080, Math.max(1, n));
}

function clampStopAfterHours(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(12, n);
}

function normalizeHost(value) {
  let h = String(value ?? "").trim().toLowerCase();
  h = h.replace(/^https?:\/\//, "").split("/")[0].replace(/\.+$/, "");
  if (!h) return DEFAULTS.host;
  if (!h.includes(".")) h = h + ".okta.com";
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ? h : DEFAULTS.host;
}

function withDefault(value, fallback) {
  const s = String(value ?? "").trim();
  return s ? s : fallback;
}

function modeOf(value) {
  return value === "dashboard" ? "dashboard" : "authorize";
}

function withLeadingSlash(path) {
  return path.startsWith("/") ? path : "/" + path;
}

async function getState() {
  const stored = await chrome.storage.local.get(SETTING_KEYS);
  const host = normalizeHost(stored.host ?? DEFAULTS.host);
  const origin = "https://" + host;
  const stopAfterHours = clampStopAfterHours(stored.stopAfterHours ?? DEFAULTS.stopAfterHours);
  const startedAt = typeof stored.startedAt === "number" ? stored.startedAt : null;
  const logoutPath = withLeadingSlash(withDefault(stored.logoutPath, DEFAULTS.logoutPath));
  return {
    enabled: stored.enabled ?? DEFAULTS.enabled,
    intervalMinutes: clampInterval(stored.intervalMinutes ?? DEFAULTS.intervalMinutes),
    host,
    oktaOrigin: origin,
    clientId: withDefault(stored.clientId, DEFAULTS.clientId),
    mode: modeOf(stored.mode),
    authorizePath: withDefault(stored.authorizePath, DEFAULTS.authorizePath),
    redirectUri: withDefault(stored.redirectUri, origin + "/enduser/callback"),
    scope: withDefault(stored.scope, DEFAULTS.scope),
    logoutPath,
    logoutUrl: origin + logoutPath,
    stopAfterHours,
    startedAt,
    deadlineAt: startedAt && stopAfterHours > 0 ? startedAt + stopAfterHours * 3600000 : null,
    deadlineReachedAt: typeof stored.deadlineReachedAt === "number" ? stored.deadlineReachedAt : null,
    lastPing: stored.lastPing ?? null,
    log: stored.log ?? [],
  };
}

async function stopAtDeadline(source) {
  const before = await getState();
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.clear(DEADLINE_ALARM_NAME);
  await chrome.storage.local.set({ enabled: false, startedAt: null, deadlineReachedAt: Date.now() });
  await appendLog("warn", "deadline.reached", {
    source,
    startedAt: before.startedAt,
    deadlineAt: before.deadlineAt,
    stopAfterHours: before.stopAfterHours,
    action: "keepalive stopped; session will expire per Okta policy (no forced logout)",
  });
}

async function schedule(source = "unknown") {
  await appendLog("info", "schedule.start", { source });
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.clear(DEADLINE_ALARM_NAME);
  let state = await getState();

  if (state.enabled && state.stopAfterHours > 0 && !state.startedAt) {
    const startedAt = Date.now();
    await chrome.storage.local.set({ startedAt, deadlineReachedAt: null });
    await appendLog("info", "deadline.started", {
      source,
      startedAt,
      deadlineAt: startedAt + state.stopAfterHours * 3600000,
      stopAfterHours: state.stopAfterHours,
    });
    state = await getState();
  }

  if (!state.enabled) {
    await appendLog("info", "schedule.disabled", { source, enabled: state.enabled, intervalMinutes: state.intervalMinutes, stopAfterHours: state.stopAfterHours });
    return;
  }

  if (state.deadlineAt && Date.now() >= state.deadlineAt) {
    await stopAtDeadline(source);
    return;
  }

  chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: state.intervalMinutes,
    periodInMinutes: state.intervalMinutes,
  });
  await appendLog("info", "schedule.created", {
    source,
    alarm: ALARM_NAME,
    delayInMinutes: state.intervalMinutes,
    periodInMinutes: state.intervalMinutes,
    host: state.host,
    mode: state.mode,
  });

  if (state.deadlineAt) {
    chrome.alarms.create(DEADLINE_ALARM_NAME, { when: state.deadlineAt });
    await appendLog("info", "deadline.scheduled", { source, deadlineAt: state.deadlineAt, stopAfterHours: state.stopAfterHours });
  }
}

function base64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomB64Url(byteLength) {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function buildSilentAuthUrl(state) {
  const verifier = randomB64Url(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  const stateValue = randomB64Url(16);
  const nonceValue = randomB64Url(16);
  const params = new URLSearchParams({
    client_id: state.clientId,
    response_type: "code",
    scope: state.scope,
    redirect_uri: state.redirectUri,
    state: stateValue,
    nonce: nonceValue,
    prompt: "none",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return {
    url: `${state.oktaOrigin}${withLeadingSlash(state.authorizePath)}?${params}`,
    stateValue,
    nonceValue,
    challengeValue: challenge,
  };
}

async function ping(trigger = "manual") {
  const startedAt = Date.now();
  const state = await getState();

  if (trigger !== "manual" && state.deadlineAt && Date.now() >= state.deadlineAt) {
    await stopAtDeadline(trigger);
    const lastPing = { at: startedAt, ok: false, status: null, outcome: "deadline_reached", errorParam: null, finalPath: null, queryKeys: [], bytes: null, error: null };
    await chrome.storage.local.set({ lastPing });
    await updateActionIcon(lastPing);
    return lastPing;
  }

  let lastPing;
  try {
    let url;
    let secrets = null;
    if (state.mode === "dashboard") {
      url = state.oktaOrigin + "/app/UserHome";
    } else {
      secrets = await buildSilentAuthUrl(state);
      url = secrets.url;
    }
    await appendLog("info", "ping.start", {
      trigger,
      mode: state.mode,
      host: state.host,
      endpoint: state.mode === "dashboard" ? "/app/UserHome" : state.authorizePath,
      params: state.mode === "dashboard"
        ? { credentials: "include" }
        : {
            client_id: state.clientId,
            response_type: "code",
            scope: state.scope,
            redirect_uri: state.redirectUri,
            prompt: "none",
            code_challenge_method: "S256",
            state: maskSecret(secrets.stateValue),
            nonce: maskSecret(secrets.nonceValue),
            code_challenge: maskSecret(secrets.challengeValue),
          },
    });
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 15000);
    let r;
    try {
      r = await fetch(url, { credentials: "include", redirect: "follow", signal: c.signal, headers: { Accept: "text/html" } });
    } finally { clearTimeout(t); }
    const body = await r.text();
    let finalPath = null;
    let outcome = "unknown";
    let errorParam = null;
    let queryKeys = [];
    try {
      const u = new URL(r.url);
      finalPath = u.pathname;
      queryKeys = [...u.searchParams.keys()];
      if (state.mode === "dashboard") {
        outcome = finalPath.includes("login") ? "login_page" : "fetched";
      } else if (u.searchParams.has("code")) {
        outcome = "renewed";
      } else if (u.searchParams.get("error")) {
        errorParam = u.searchParams.get("error");
        outcome = errorParam;
      } else if (finalPath.includes("login")) {
        outcome = "login_page";
      }
    } catch { finalPath = null; }
    lastPing = { at: startedAt, ok: r.ok, status: r.status, outcome, errorParam, finalPath, queryKeys, bytes: body.length, error: null };
    await appendLog(r.ok ? "info" : "warn", "ping.result", { trigger, mode: state.mode, host: state.host, durationMs: Date.now() - startedAt, ok: r.ok, status: r.status, outcome, errorParam, finalPath, queryKeys, bytes: body.length });
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    lastPing = { at: startedAt, ok: false, status: null, outcome: "error", errorParam: null, finalPath: null, queryKeys: [], bytes: null, error: message };
    await appendLog("error", "ping.error", { trigger, mode: state.mode, host: state.host, durationMs: Date.now() - startedAt, name: err && err.name ? err.name : null, message });
  }
  await chrome.storage.local.set({ lastPing });
  await updateActionIcon(lastPing);
  return lastPing;
}

async function openLogout() {
  const state = await getState();
  try {
    await chrome.tabs.create({ url: state.logoutUrl });
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    await appendLog("error", "logout.failed", { host: state.host, url: state.logoutUrl, message });
    return { ok: false, error: message, url: state.logoutUrl };
  }
  const lastPing = { at: Date.now(), ok: true, status: null, outcome: "signed_out", errorParam: null, finalPath: null, queryKeys: [], bytes: null, error: null };
  await chrome.storage.local.set({ lastPing });
  await updateActionIcon(lastPing);
  await appendLog("info", "logout.opened", { host: state.host, url: state.logoutUrl });
  return { ok: true, url: state.logoutUrl };
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await appendLog("info", "install.start", { reason: details ? details.reason : null, previousVersion: details ? details.previousVersion ?? null : null });
  const stored = await chrome.storage.local.get(SETTING_KEYS);
  const init = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (stored[key] === undefined) init[key] = DEFAULTS[key];
  }
  if (details && details.reason === "update" && stored.stopAfterHours === 0) init.stopAfterHours = 3;
  if (Object.keys(init).length) await chrome.storage.local.set(init);
  await schedule("installed");
  await updateActionIcon((await getState()).lastPing);
  await appendLog("info", "install.done", { initKeys: Object.keys(init) });
});

chrome.runtime.onStartup.addListener(async () => {
  await appendLog("info", "startup", {});
  await schedule("startup");
  await updateActionIcon((await getState()).lastPing);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  appendLog("info", "alarm.fired", { name: alarm.name, scheduledTime: alarm.scheduledTime ?? null });
  if (alarm.name === DEADLINE_ALARM_NAME) {
    stopAtDeadline("alarm");
  } else if (alarm.name === ALARM_NAME) {
    ping("alarm");
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes);
  if (area !== "local" || keys.every((k) => k === "log")) return;
  appendLog("info", "storage.changed", { area, keys });
  if ("enabled" in changes || "intervalMinutes" in changes || "stopAfterHours" in changes) {
    if ("enabled" in changes || "stopAfterHours" in changes) {
      chrome.storage.local.set({ startedAt: null, deadlineReachedAt: null }).then(() => schedule("storage"));
      return;
    }
    schedule("storage");
  } else if (keys.some((k) => ["host", "clientId", "mode", "authorizePath", "redirectUri", "scope", "logoutPath"].includes(k))) {
    schedule("storage");
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  appendLog("info", "message.received", { type: (message && message.type) || null });
  if (message && message.type === "getState") {
    getState().then(sendResponse);
    return true;
  }
  if (message && message.type === "pingNow") {
    ping("manual").then((lastPing) => getState().then((state) => sendResponse({ ...state, lastPing })));
    return true;
  }
  if (message && message.type === "openLogout") {
    openLogout().then(sendResponse);
    return true;
  }
  return false;
});
