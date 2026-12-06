const enabledEl = document.getElementById("enabled");
const intervalEl = document.getElementById("interval");
const hostEl = document.getElementById("host");
const clientIdEl = document.getElementById("clientId");
const modeEl = document.getElementById("mode");
const authorizePathEl = document.getElementById("authorizePath");
const redirectUriEl = document.getElementById("redirectUri");
const scopeEl = document.getElementById("scope");
const logoutPathEl = document.getElementById("logoutPath");
const stopAfterHoursEl = document.getElementById("stopAfterHours");
const saveButton = document.getElementById("saveSettings");
const pingButton = document.getElementById("pingNow");
const logoutButton = document.getElementById("logout");
const killButton = document.getElementById("kill");
const statusEl = document.getElementById("status");
const deadlineEl = document.getElementById("deadline");
const lastPingEl = document.getElementById("lastPing");
const logEl = document.getElementById("log");
const clearLogButton = document.getElementById("clearLog");

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", Boolean(isError));
}

function normalizeHost(value) {
  let h = String(value ?? "").trim().toLowerCase();
  h = h.replace(/^https?:\/\//, "").split("/")[0].replace(/\.+$/, "");
  if (!h) return "";
  if (!h.includes(".")) h = h + ".okta.com";
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ? h : "";
}

function describeDeadline(state) {
  if (!state.enabled) {
    return state.deadlineReachedAt
      ? `Deadline reached ${new Date(state.deadlineReachedAt).toLocaleString()} — keepalive stopped (session expires per Okta policy).`
      : "Keepalive off.";
  }
  if (!state.stopAfterHours) return "No auto-stop deadline.";
  if (!state.deadlineAt) return `Auto-stop after ${state.stopAfterHours}h — window starts on next ping/schedule.`;
  const seconds = Math.max(0, Math.ceil((state.deadlineAt - Date.now()) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  return `Auto-stop in ${hours}h ${String(minutes).padStart(2, "0")}m ${String(remainingSeconds).padStart(2, "0")}s (at ${new Date(state.deadlineAt).toLocaleString()}).`;
}

function describeLastPing(lastPing) {
  if (!lastPing) return "No ping yet.";
  const when = new Date(lastPing.at).toLocaleTimeString();
  if (lastPing.error) return `Last ping ${when}: error ${lastPing.error}`;
  if (lastPing.outcome === "renewed") {
    return `Last ping ${when}: silent auth renewed (code discarded), HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
  }
  if (lastPing.outcome === "logout_opened") return `Log out page opened at ${when}; sign-out is not confirmed.`;
  if (lastPing.outcome === "deadline_reached") return `Last ping ${when}: auto-stop deadline reached — pinging stopped.`;
  if (lastPing.outcome === "login_required") {
    return `Last ping ${when}: not signed in (login_required), HTTP ${lastPing.status}, path ${lastPing.finalPath}`;
  }
  if (lastPing.outcome === "fetched") {
    return `Last ping ${when}: dashboard fetched, HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
  }
  if (lastPing.outcome === "login_page" || (lastPing.finalPath && lastPing.finalPath.includes("login"))) {
    return `Last ping ${when}: redirected to login (HTTP ${lastPing.status}) - signed out?`;
  }
  return `Last ping ${when}: outcome ${lastPing.errorParam || lastPing.outcome || "unknown"}, HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
}

function renderLog(log) {
  logEl.replaceChildren();
  if (!log || !log.length) {
    logEl.textContent = "No log yet.";
    return;
  }
  for (const entry of log.slice(-12)) {
    const when = new Date(entry.at).toLocaleTimeString();
    const data = entry.data ? " " + JSON.stringify(entry.data) : "";
    const span = document.createElement("span");
    span.className = entry.level === "error" ? "level-error" : entry.level === "warn" ? "level-warn" : "";
    span.textContent = when + " " + entry.level + " " + entry.event + data;
    logEl.append(span, document.createTextNode("\n"));
  }
}
let deadlineState = null;

async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: "getState" });
  if (!state) return;
  enabledEl.checked = state.enabled;
  const setField = (el, value) => { if (document.activeElement !== el) el.value = value; };
  setField(intervalEl, String(state.intervalMinutes));
  setField(hostEl, state.host);
  setField(clientIdEl, state.clientId);
  setField(modeEl, state.mode);
  setField(authorizePathEl, state.authorizePath);
  setField(redirectUriEl, state.redirectUri && state.redirectUri !== `${state.oktaOrigin}/enduser/callback` ? state.redirectUri : "");
  setField(scopeEl, state.scope);
  setField(logoutPathEl, state.logoutPath ?? "/login/signout");
  setField(stopAfterHoursEl, String(state.stopAfterHours));
  deadlineState = state;
  deadlineEl.textContent = describeDeadline(deadlineState);
  lastPingEl.textContent = describeLastPing(state.lastPing);
  lastPingEl.classList.toggle("error", Boolean(state.lastPing && (state.lastPing.error || state.lastPing.outcome === "error" || (state.lastPing.errorParam && state.lastPing.errorParam !== "login_required"))));
  renderLog(state.log);
}

saveButton.addEventListener("click", async () => {
  const host = normalizeHost(hostEl.value);
  if (!host) {
    setStatus("Invalid Okta host (use choicehotels or choicehotels.okta.com).", true);
    return;
  }
  saveButton.disabled = true;
  try {
    const granted = await chrome.permissions.request({ origins: [`https://${host}/*`] });
    if (!granted) {
      setStatus(`Permission denied for https://${host}/* — settings not saved.`, true);
      return;
    }
    const stopAfterHours = Math.min(12, Math.max(0, Number(stopAfterHoursEl.value) || 0));
    await chrome.storage.local.set({
      enabled: enabledEl.checked,
      intervalMinutes: Number(intervalEl.value),
      host,
      clientId: clientIdEl.value.trim(),
      mode: modeEl.value,
      authorizePath: authorizePathEl.value.trim(),
      redirectUri: redirectUriEl.value.trim(),
      scope: scopeEl.value.trim(),
      logoutPath: logoutPathEl.value.trim(),
      stopAfterHours,
      startedAt: null,
      deadlineReachedAt: null,
    });
    setStatus(`Saved for ${host}.`);
    await refresh();
  } catch (err) {
    setStatus(`Save failed: ${err && err.message ? err.message : err}`, true);
  } finally {
    saveButton.disabled = false;
  }
});

enabledEl.addEventListener("change", () => {
  chrome.storage.local.set({ enabled: enabledEl.checked, startedAt: null, deadlineReachedAt: null });
  setStatus(enabledEl.checked ? "Enabled." : "Disabled.");
});

intervalEl.addEventListener("change", () => {
  chrome.storage.local.set({ intervalMinutes: Number(intervalEl.value) });
});

clearLogButton.addEventListener("click", async () => {
  await chrome.storage.local.remove("log");
  await refresh();
});

killButton.addEventListener("click", async () => {
  if (!confirm("Stop all requests and clear this extension's settings and logs? This does not log you out.")) return;
  killButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "kill" });
    if (!result?.ok) throw new Error(result?.error || "Unable to stop extension");
    await refresh();
    setStatus("Stopped and cleared. Enable to start again.");
  } catch (err) {
    setStatus(`Kill failed: ${err.message}`, true);
  } finally {
    killButton.disabled = false;
  }
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  setStatus("Opening Okta sign-out page...");
  try {
    const resp = await chrome.runtime.sendMessage({ type: "openLogout" });
    if (resp && resp.ok) {
      setStatus("Opened Okta sign-out page in a new tab.");
    } else {
      setStatus("Log out failed: " + (resp && resp.error ? resp.error : "unknown"), true);
    }
  } catch (err) {
    setStatus(`Log out failed: ${err && err.message ? err.message : err}`, true);
  } finally {
    logoutButton.disabled = false;
    await refresh();
  }
});

pingButton.addEventListener("click", async () => {
  pingButton.disabled = true;
  setStatus("Pinging...");
  try {
    const state = await chrome.runtime.sendMessage({ type: "pingNow" });
    const outcome = state && state.lastPing ? state.lastPing.outcome : null;
    const okOutcome = outcome === "renewed" || outcome === "fetched";
    setStatus(okOutcome ? "Ping done: " + outcome + "." : "Ping done: outcome " + (outcome || "unknown") + " - see log.", !okOutcome);
  } catch (err) {
    setStatus(`Ping failed: ${err && err.message ? err.message : err}`, true);
  } finally {
    pingButton.disabled = false;
    await refresh();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") refresh();
});

setInterval(() => {
  if (deadlineState) deadlineEl.textContent = describeDeadline(deadlineState);
}, 1000);

refresh();
