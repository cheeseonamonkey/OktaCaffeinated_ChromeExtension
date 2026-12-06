// Okta Caffeinated — MV3 service worker.
// Periodically performs a silent OIDC authorize (prompt=none) against
// choicehotels.okta.com. If the IdP session is alive this succeeds
// (302 to the callback with a code, which we discard — the dashboard
// does its own token renewal) and, being a real authenticated request,
// is far more likely than a static page fetch to count as session
// activity. If the session has idled out it returns login_required.
// Cannot extend absolute session lifetime or MFA lifetime. See RESEARCH.md.
//
// The client_id below is the Okta end-user dashboard's PUBLIC SPA
// client id (visible in any authorize URL / okta-token-storage).
// It is not a secret and no tokens/codes are stored by this extension.
//
// Logging: every event is mirrored to console (service-worker inspector
// at brave://extensions) and appended to a 200-entry ring buffer in
// chrome.storage.local under "log" (shown at the bottom of the popup).
// Writes are serialized through a promise queue. Log data is redacted:
// no codes, tokens, state, nonce, or PKCE values.
const OKTA_ORIGIN = "https://choicehotels.okta.com";
const CLIENT_ID = "okta.2b1959c8-bcc0-56eb-a589-cfcfb7422f26";
const REDIRECT_URI = "https://choicehotels.okta.com/enduser/callback";
const ALARM_NAME = "okta-keepalive";
const DEFAULTS = { enabled: true, intervalMinutes: 5 };
const MAX_LOG_ENTRIES = 200;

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

function clampInterval(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return DEFAULTS.intervalMinutes;
  return Math.min(10080, Math.max(1, n));
}

function base64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomB64Url(byteLength) {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function buildSilentAuthUrl() {
  const verifier = randomB64Url(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    scope: "openid profile email",
    redirect_uri: REDIRECT_URI,
    state: randomB64Url(16),
    nonce: randomB64Url(16),
    prompt: "none",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${OKTA_ORIGIN}/oauth2/v1/authorize?${params}`;
}

async function getState() {
  const stored = await chrome.storage.local.get(["enabled", "intervalMinutes", "lastPing", "log"]);
  return {
    enabled: stored.enabled ?? DEFAULTS.enabled,
    intervalMinutes: clampInterval(stored.intervalMinutes ?? DEFAULTS.intervalMinutes),
    lastPing: stored.lastPing ?? null,
    log: stored.log ?? [],
  };
}

async function schedule(source = "unknown") {
  await appendLog("info", "schedule.start", { source });
  await chrome.alarms.clear(ALARM_NAME);
  const { enabled, intervalMinutes } = await getState();
  if (!enabled) {
    await appendLog("info", "schedule.disabled", { source, enabled, intervalMinutes });
    return;
  }
  chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: intervalMinutes,
    periodInMinutes: intervalMinutes,
  });
  await appendLog("info", "schedule.created", {
    source,
    alarm: ALARM_NAME,
    delayInMinutes: intervalMinutes,
    periodInMinutes: intervalMinutes,
  });
}

async function ping(trigger = "manual") {
  const startedAt = Date.now();
  await appendLog("info", "ping.start", {
    trigger,
    endpoint: "/oauth2/v1/authorize",
    params: {
      client_id: CLIENT_ID,
      response_type: "code",
      scope: "openid profile email",
      redirect_uri: REDIRECT_URI,
      prompt: "none",
      code_challenge_method: "S256",
      state: "REDACTED",
      nonce: "REDACTED",
      code_challenge: "REDACTED",
    },
  });
  let lastPing;
  try {
    const url = await buildSilentAuthUrl();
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
      if (u.searchParams.has("code")) outcome = "renewed";
      else if (u.searchParams.get("error")) { errorParam = u.searchParams.get("error"); outcome = errorParam; }
      else if (finalPath.includes("login")) outcome = "login_page";
    } catch { finalPath = null; }
    lastPing = { at: startedAt, ok: r.ok, status: r.status, outcome, errorParam, finalPath, queryKeys, bytes: body.length, error: null };
    await appendLog(r.ok ? "info" : "warn", "ping.result", { trigger, durationMs: Date.now() - startedAt, ok: r.ok, status: r.status, outcome, errorParam, finalPath, queryKeys, bytes: body.length });
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    lastPing = { at: startedAt, ok: false, status: null, outcome: "error", errorParam: null, finalPath: null, queryKeys: [], bytes: null, error: message };
    await appendLog("error", "ping.error", { trigger, durationMs: Date.now() - startedAt, name: err && err.name ? err.name : null, message });
  }
  await chrome.storage.local.set({ lastPing });
  return lastPing;
}

chrome.runtime.onInstalled.addListener(async () => {
  await appendLog("info", "install.start", {});
  const s = await chrome.storage.local.get(["enabled", "intervalMinutes"]);
  const init = {};
  if (s.enabled === undefined) init.enabled = DEFAULTS.enabled;
  if (s.intervalMinutes === undefined) init.intervalMinutes = DEFAULTS.intervalMinutes;
  if (Object.keys(init).length) await chrome.storage.local.set(init);
  await schedule("installed");
  await appendLog("info", "install.done", { initKeys: Object.keys(init) });
});

chrome.runtime.onStartup.addListener(async () => {
  await appendLog("info", "startup", {});
  await schedule("startup");
});

chrome.alarms.onAlarm.addListener((alarm) => {
  appendLog("info", "alarm.fired", { name: alarm.name, scheduledTime: alarm.scheduledTime ?? null });
  if (alarm.name === ALARM_NAME) ping("alarm");
});

chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes);
  if (area !== "local" || keys.every((k) => k === "log")) return;
  appendLog("info", "storage.changed", { area, keys });
  if ("enabled" in changes || "intervalMinutes" in changes) schedule("storage");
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
  return false;
});
