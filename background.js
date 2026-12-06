// Okta Caffeinated — MV3 service worker.
// Periodically fetches the Okta dashboard with cookies attached, hoping
// Okta records it as activity and resets the idle-session timer.
// This cannot extend Okta's absolute session lifetime or MFA lifetime
// (server-side policy). See RESEARCH.md.
const OKTA_URL = "https://choicehotels.okta.com/app/UserHome";
const ALARM_NAME = "okta-keepalive";
const DEFAULTS = { enabled: true, intervalMinutes: 5 };

function clampInterval(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return DEFAULTS.intervalMinutes;
  return Math.min(10080, Math.max(1, n)); // 1 min .. 7 days
}

async function getState() {
  const stored = await chrome.storage.local.get(["enabled", "intervalMinutes", "lastPing"]);
  return {
    enabled: stored.enabled ?? DEFAULTS.enabled,
    intervalMinutes: clampInterval(stored.intervalMinutes ?? DEFAULTS.intervalMinutes),
    lastPing: stored.lastPing ?? null,
  };
}

async function schedule() {
  await chrome.alarms.clear(ALARM_NAME);
  const { enabled, intervalMinutes } = await getState();
  if (!enabled) return;
  chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: intervalMinutes,
    periodInMinutes: intervalMinutes,
  });
}

async function ping() {
  const startedAt = Date.now();
  let lastPing;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(OKTA_URL, {
        credentials: "include",
        redirect: "follow",
        signal: controller.signal,
        headers: { Accept: "text/html" },
      });
    } finally {
      clearTimeout(timer);
    }
    const body = await response.text(); // drain so the request completes
    let finalPath = null;
    try {
      finalPath = new URL(response.url).pathname;
    } catch {
      finalPath = null;
    }
    lastPing = {
      at: startedAt,
      ok: response.ok,
      status: response.status,
      finalPath,
      bytes: body.length,
      error: null,
    };
  } catch (err) {
    lastPing = {
      at: startedAt,
      ok: false,
      status: null,
      finalPath: null,
      bytes: null,
      error: String(err && err.message ? err.message : err),
    };
  }
  await chrome.storage.local.set({ lastPing });
  return lastPing;
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(["enabled", "intervalMinutes"]);
  const init = {};
  if (stored.enabled === undefined) init.enabled = DEFAULTS.enabled;
  if (stored.intervalMinutes === undefined) init.intervalMinutes = DEFAULTS.intervalMinutes;
  if (Object.keys(init).length) await chrome.storage.local.set(init);
  await schedule();
});

chrome.runtime.onStartup.addListener(() => {
  schedule();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) ping();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("enabled" in changes || "intervalMinutes" in changes)) {
    schedule();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "getState") {
    getState().then(sendResponse);
    return true;
  }
  if (message && message.type === "pingNow") {
    ping().then((lastPing) => getState().then((state) => sendResponse({ ...state, lastPing })));
    return true;
  }
  return false;
});
