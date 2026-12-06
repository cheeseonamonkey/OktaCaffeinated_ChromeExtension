const enabledEl = document.getElementById("enabled");
const intervalEl = document.getElementById("interval");
const pingButton = document.getElementById("pingNow");
const statusEl = document.getElementById("status");
const lastPingEl = document.getElementById("lastPing");
const logEl = document.getElementById("log");
const clearLogButton = document.getElementById("clearLog");

function describeLastPing(lastPing) {
  if (!lastPing) return "No ping yet.";
  const when = new Date(lastPing.at).toLocaleTimeString();
  if (lastPing.error) return `Last ping ${when}: error ${lastPing.error}`;
  if (lastPing.outcome === "renewed") {
    return `Last ping ${when}: silent auth renewed (code discarded), HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
  }
  if (lastPing.outcome === "login_required") {
    return `Last ping ${when}: session expired (login_required), HTTP ${lastPing.status}, path ${lastPing.finalPath}`;
  }
  if (lastPing.outcome === "login_page" || (lastPing.finalPath && lastPing.finalPath.includes("login"))) {
    return `Last ping ${when}: redirected to login (HTTP ${lastPing.status}) - signed out?`;
  }
  return `Last ping ${when}: outcome ${lastPing.errorParam || lastPing.outcome || "unknown"}, HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
}

function describeLog(log) {
  if (!log || !log.length) return "No log yet.";
  return log
    .slice(-12)
    .map((entry) => {
      const when = new Date(entry.at).toLocaleTimeString();
      const data = entry.data ? ` ${JSON.stringify(entry.data)}` : "";
      return `${when} ${entry.level} ${entry.event}${data}`;
    })
    .join("\n");
}

async function refresh() {
  const state = await chrome.storage.local.get(["enabled", "intervalMinutes", "lastPing", "log"]);
  enabledEl.checked = state.enabled ?? true;
  intervalEl.value = String(state.intervalMinutes ?? 5);
  lastPingEl.textContent = describeLastPing(state.lastPing);
  logEl.textContent = describeLog(state.log);
}

enabledEl.addEventListener("change", () => {
  chrome.storage.local.set({ enabled: enabledEl.checked });
});

intervalEl.addEventListener("change", () => {
  chrome.storage.local.set({ intervalMinutes: Number(intervalEl.value) });
});

clearLogButton.addEventListener("click", async () => {
  await chrome.storage.local.remove("log");
  await refresh();
});

pingButton.addEventListener("click", async () => {
  pingButton.disabled = true;
  statusEl.textContent = "Silent-auth ping to choicehotels.okta.com...";
  try {
    const state = await chrome.runtime.sendMessage({ type: "pingNow" });
    const outcome = state && state.lastPing ? state.lastPing.outcome : null;
    statusEl.textContent = outcome === "renewed" ? "Ping done: session renewed." : `Ping done: outcome ${outcome || "unknown"} - see log.`;
  } catch (err) {
    statusEl.textContent = `Ping failed: ${err && err.message ? err.message : err}`;
  } finally {
    pingButton.disabled = false;
    await refresh();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("enabled" in changes || "intervalMinutes" in changes || "lastPing" in changes || "log" in changes)) {
    refresh();
  }
});

refresh();
