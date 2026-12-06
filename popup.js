const enabledEl = document.getElementById("enabled");
const intervalEl = document.getElementById("interval");
const pingButton = document.getElementById("pingNow");
const statusEl = document.getElementById("status");
const lastPingEl = document.getElementById("lastPing");

function describeLastPing(lastPing) {
  if (!lastPing) return "No ping yet.";
  const when = new Date(lastPing.at).toLocaleTimeString();
  if (lastPing.error) return `Last ping ${when}: error ${lastPing.error}`;
  if (lastPing.finalPath && lastPing.finalPath.includes("login")) {
    return `Last ping ${when}: redirected to login (HTTP ${lastPing.status}) — signed out?`;
  }
  return `Last ping ${when}: HTTP ${lastPing.status}, ${lastPing.bytes} bytes, path ${lastPing.finalPath}`;
}

async function refresh() {
  const state = await chrome.storage.local.get(["enabled", "intervalMinutes", "lastPing"]);
  enabledEl.checked = state.enabled ?? true;
  intervalEl.value = String(state.intervalMinutes ?? 5);
  lastPingEl.textContent = describeLastPing(state.lastPing);
}

enabledEl.addEventListener("change", () => {
  chrome.storage.local.set({ enabled: enabledEl.checked });
});

intervalEl.addEventListener("change", () => {
  chrome.storage.local.set({ intervalMinutes: Number(intervalEl.value) });
});

pingButton.addEventListener("click", async () => {
  pingButton.disabled = true;
  statusEl.textContent = "Pinging choicehotels.okta.com…";
  try {
    const state = await chrome.runtime.sendMessage({ type: "pingNow" });
    statusEl.textContent = state && state.lastPing && !state.lastPing.error ? "Ping done." : "Ping failed — see below.";
  } catch (err) {
    statusEl.textContent = `Ping failed: ${err && err.message ? err.message : err}`;
  } finally {
    pingButton.disabled = false;
    await refresh();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("enabled" in changes || "intervalMinutes" in changes || "lastPing" in changes)) {
    refresh();
  }
});

refresh();
