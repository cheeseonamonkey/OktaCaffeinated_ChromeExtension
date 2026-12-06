"use strict";
// Stubbed-chrome unit tests for background.js. No browser/network needed.
// Run: node --test tests/worker.test.js  (or npm test)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CODE = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const silentConsole = { log() {}, warn() {}, error() {} };

function okBehavior(url) {
  const u = new URL(url);
  const finalUrl = u.pathname.includes("UserHome")
    ? url
    : u.origin + "/enduser/callback?code=FAKECODE123&state=x";
  return { ok: true, status: 200, url: finalUrl, text: async () => "shell" };
}

function makeWorker({ seed = {}, behavior = okBehavior } = {}) {
  const store = new Map(Object.entries(seed));
  const listeners = {};
  const alarms = new Map();
  const iconCalls = [];
  const tabsCreated = [];
  const fetchCalls = [];
  let currentBehavior = behavior;
  const chromeStub = {
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === "string") keys = [keys];
          if (!keys) keys = [...store.keys()];
          const out = {};
          for (const k of keys) if (store.has(k)) out[k] = store.get(k);
          return out;
        },
        set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, v); },
        remove: async (k) => { store.delete(k); },
        clear: async () => { store.clear(); },
      },
      onChanged: { addListener: (fn) => { listeners.storageChanged = fn; } },
    },
    alarms: {
      clear: async (name) => { alarms.delete(name); },
      clearAll: async () => { alarms.clear(); },
      create: (name, opts) => { alarms.set(name, opts); },
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
    },
    action: { setIcon: async (arg) => { iconCalls.push(arg.path); } },
    tabs: { create: async (arg) => { tabsCreated.push(arg); return {}; } },
    runtime: {
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
    },
  };
  const ctx = {
    console: silentConsole,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: globalThis.crypto,
    btoa: globalThis.btoa,
    chrome: chromeStub,
    fetch: async (url, opts) => { fetchCalls.push({ url, opts }); return currentBehavior(url, opts); },
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx, { filename: "background.js" });
  const flush = async () => { for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r)); };
  const msg = (m) => new Promise((resolve) => {
    assert.strictEqual(listeners.message(m, null, resolve), true, "message handler must keep channel open");
  });
  return {
    store, listeners, alarms, iconCalls, tabsCreated, fetchCalls, flush, msg,
    setBehavior(fn) { currentBehavior = fn; },
    events: () => (store.get("log") || []).map((e) => e.event),
    logEntries: () => store.get("log") || [],
    lastIcon128: () => { const p = iconCalls[iconCalls.length - 1]; return p && p[128]; },
  };
}

test("fresh install defaults to Choice Hotels, 3h deadline, idle then active icon", async () => {
  const w = makeWorker();
  await w.listeners.installed({ reason: "install" });
  await w.flush();
  assert.strictEqual(w.store.get("host"), "choicehotels.okta.com");
  assert.strictEqual(w.store.get("stopAfterHours"), 3);
  assert.strictEqual(typeof w.store.get("startedAt"), "number");
  assert.ok(w.alarms.has("okta-keepalive"));
  assert.ok(w.alarms.has("okta-deadline"));
  const dl = w.alarms.get("okta-deadline").when;
  assert.ok(Math.abs(dl - (w.store.get("startedAt") + 3 * 3600000)) < 10000);
  assert.strictEqual(w.lastIcon128(), "icons/icon-idle128.png");
  const resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(resp.lastPing.outcome, "renewed");
  assert.strictEqual(w.lastIcon128(), "icons/icon-active128.png");
});

test("updates preserve chosen stop-after duration", async () => {
  const a = makeWorker({ seed: { stopAfterHours: 0 } });
  await a.listeners.installed({ reason: "update", previousVersion: "0.4.1" });
  await a.flush();
  assert.strictEqual(a.store.get("stopAfterHours"), 0);
  const b = makeWorker({ seed: { stopAfterHours: 8 } });
  await b.listeners.installed({ reason: "update", previousVersion: "0.4.1" });
  await b.flush();
  assert.strictEqual(b.store.get("stopAfterHours"), 8);
});

test("getState clamps numbers and normalizes host/mode/logout edge cases", async () => {
  const w = makeWorker();
  const cases = [
    [{ intervalMinutes: 0 }, (s) => assert.strictEqual(s.intervalMinutes, 1)],
    [{ intervalMinutes: 99999 }, (s) => assert.strictEqual(s.intervalMinutes, 10080)],
    [{ intervalMinutes: "abc" }, (s) => assert.strictEqual(s.intervalMinutes, 5)],
    [{ stopAfterHours: -5 }, (s) => assert.strictEqual(s.stopAfterHours, 0)],
    [{ stopAfterHours: 9999 }, (s) => assert.strictEqual(s.stopAfterHours, 12)],
    [{ stopAfterHours: "x" }, (s) => assert.strictEqual(s.stopAfterHours, 0)],
    [{ host: "EXAMPLE" }, (s) => assert.strictEqual(s.host, "example.okta.com")],
    [{ host: "https://Foo.Okta.com/some/path" }, (s) => assert.strictEqual(s.host, "foo.okta.com")],
    [{ host: "bad host!" }, (s) => assert.strictEqual(s.host, "choicehotels.okta.com")],
    [{ host: "-bad-.example.com" }, (s) => assert.strictEqual(s.host, "choicehotels.okta.com")],
    [{ mode: "bogus" }, (s) => assert.strictEqual(s.mode, "authorize")],
    [{ logoutPath: "login/signout" }, (s) => assert.strictEqual(s.logoutUrl, s.oktaOrigin + "/login/signout")],
    [{}, (s) => assert.strictEqual(s.logoutUrl, "https://choicehotels.okta.com/login/signout")],
  ];
  for (const [seed, check] of cases) {
    for (const [k, v] of Object.entries(seed)) w.store.set(k, v);
    check(await w.msg({ type: "getState" }));
  }
});

test("authorize ping uses custom settings; secrets masked in log and never stored", async () => {
  const w = makeWorker({
    seed: {
      host: "example.okta.com",
      clientId: "custom.client",
      authorizePath: "/custom/authorize",
      redirectUri: "https://example.okta.com/custom/cb",
      scope: "openid custom",
      mode: "authorize",
      enabled: true,
    },
  });
  const resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(resp.lastPing.outcome, "renewed");
  const u = new URL(w.fetchCalls[0].url);
  assert.strictEqual(u.origin, "https://example.okta.com");
  assert.strictEqual(u.pathname, "/custom/authorize");
  assert.strictEqual(u.searchParams.get("client_id"), "custom.client");
  assert.strictEqual(u.searchParams.get("redirect_uri"), "https://example.okta.com/custom/cb");
  assert.ok(u.searchParams.get("scope").includes("custom"));
  assert.strictEqual(u.searchParams.get("prompt"), "none");
  assert.strictEqual(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(u.searchParams.get("code_challenge"));
  assert.strictEqual(w.fetchCalls[0].opts.credentials, "include");
  const storageJson = JSON.stringify([...w.store.values()]);
  assert.ok(!storageJson.includes("FAKECODE123"), "auth code must never be stored");
  for (const key of ["state", "nonce", "code_challenge"]) {
    assert.ok(!storageJson.includes(u.searchParams.get(key)), key + " must never be stored in clear");
  }
  const start = w.logEntries().find((e) => e.event === "ping.start");
  assert.ok(start, "ping.start log missing");
  for (const key of ["state", "nonce", "code_challenge"]) {
    assert.strictEqual(start.data.params[key], u.searchParams.get(key).slice(0, 5) + "********", key + " masking");
  }
});

test("dashboard mode fetches /app/UserHome and activates icon", async () => {
  const w = makeWorker({ seed: { mode: "dashboard", enabled: true } });
  const resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(new URL(w.fetchCalls[0].url).pathname, "/app/UserHome");
  assert.strictEqual(resp.lastPing.outcome, "fetched");
  assert.strictEqual(w.lastIcon128(), "icons/icon-active128.png");
});

test("fetch failure turns icon red, login_required stays idle, success restores active", async () => {
  const w = makeWorker({ seed: { enabled: true } });
  w.setBehavior(async () => { throw new TypeError("fetch failed (stub)"); });
  let resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(resp.lastPing.outcome, "error");
  assert.strictEqual(w.lastIcon128(), "icons/icon-red128.png");
  w.setBehavior(async (url) => {
    const u = new URL(url);
    return { ok: true, status: 200, url: u.origin + "/enduser/callback?error=login_required&state=x", text: async () => "shell" };
  });
  resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(resp.lastPing.outcome, "login_required");
  assert.strictEqual(resp.lastPing.errorParam, "login_required");
  assert.strictEqual(w.lastIcon128(), "icons/icon-idle128.png");
  w.setBehavior(okBehavior);
  resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(resp.lastPing.outcome, "renewed");
  assert.strictEqual(w.lastIcon128(), "icons/icon-active128.png");
});

test("deadline reached: alarm ping does not fetch, manual ping still does", async () => {
  const w = makeWorker({
    seed: { enabled: true, mode: "dashboard", stopAfterHours: 0.001, startedAt: Date.now() - 10000 },
  });
  w.listeners.alarm({ name: "okta-keepalive", scheduledTime: Date.now() });
  await w.flush();
  assert.strictEqual(w.fetchCalls.length, 0);
  assert.strictEqual(w.store.get("enabled"), false);
  assert.strictEqual(typeof w.store.get("deadlineReachedAt"), "number");
  assert.strictEqual(w.store.get("lastPing").outcome, "deadline_reached");
  assert.strictEqual(w.lastIcon128(), "icons/icon-idle128.png");
  assert.ok(w.events().includes("deadline.reached"));
  const resp = await w.msg({ type: "pingNow" });
  await w.flush();
  assert.strictEqual(w.fetchCalls.length, 1);
  assert.strictEqual(resp.lastPing.outcome, "fetched");
});

test("disabled install creates no alarms", async () => {
  const w = makeWorker({ seed: { enabled: false } });
  await w.listeners.installed({ reason: "install" });
  await w.flush();
  assert.strictEqual(w.alarms.size, 0);
  assert.ok(w.events().includes("schedule.disabled"));
});

test("log ring buffer caps at 200 entries keeping newest", async () => {
  const seedLog = Array.from({ length: 250 }, (_, i) => ({ at: i, level: "info", event: "seed." + i, data: null }));
  const w = makeWorker({ seed: { enabled: false, log: seedLog } });
  await w.listeners.startup();
  await w.flush();
  const log = w.logEntries();
  assert.ok(log.length <= 200, "log grew past cap: " + log.length);
  assert.ok(!log.some((e) => e.event === "seed.0"), "oldest entries must be dropped");
  assert.ok(log.some((e) => e.event === "startup"));
});

test("logout opens configured sign-out URL without asserting logout succeeded", async () => {
  const w = makeWorker({ seed: { host: "example.okta.com", logoutPath: "/custom/logout" } });
  const resp = await w.msg({ type: "openLogout" });
  await w.flush();
  assert.strictEqual(resp.ok, true);
  assert.strictEqual(resp.url, "https://example.okta.com/custom/logout");
  assert.strictEqual(w.tabsCreated.length, 1);
  assert.strictEqual(w.tabsCreated[0].url, "https://example.okta.com/custom/logout");
  assert.strictEqual(w.store.get("lastPing").outcome, "logout_opened");
  assert.strictEqual(w.lastIcon128(), "icons/icon-idle128.png");
  assert.ok(w.events().includes("logout.opened"));
});

test("reading state does not generate more log entries", async () => {
  const w = makeWorker();
  await w.msg({ type: "getState" });
  await w.flush();
  assert.equal(w.logEntries().length, 0);
});

test("kill clears settings and alarms, and blocks subsequent requests", async () => {
  const w = makeWorker({ seed: { enabled: true, host: "example.okta.com" } });
  await w.listeners.installed({ reason: "install" });
  const result = await w.msg({ type: "kill" });
  await w.flush();
  assert.equal(result.ok, true);
  assert.equal(w.alarms.size, 0);
  assert.deepEqual([...w.store.entries()].sort(), [["enabled", false], ["killed", true]]);
  await w.msg({ type: "pingNow" });
  assert.equal(w.fetchCalls.length, 0);
});

test("kill aborts an in-flight request before clearing storage", async () => {
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const w = makeWorker({ seed: { enabled: true, mode: "dashboard" }, behavior: (_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      started();
    }),
  });
  const ping = w.msg({ type: "pingNow" });
  await ready;
  const result = await w.msg({ type: "kill" });
  await ping;
  assert.equal(result.ok, true);
  assert.deepEqual([...w.store.entries()].sort(), [["enabled", false], ["killed", true]]);
});
