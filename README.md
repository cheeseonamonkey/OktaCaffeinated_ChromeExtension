# Okta Caffeinated

Extremely basic, empty Manifest V3 Chrome extension template.
No behaviour yet — see `RESEARCH.md` for what is/isn't possible
for Okta session longevity and MFA re-prompt intervals.

## Layout

- `manifest.json` — MV3 manifest (name, action popup, service worker)
- `background.js` — service worker, placeholder `onInstalled` only
- `popup.html` / `popup.js` / `popup.css` — minimal popup, no logic
- `RESEARCH.md` — Tavily research: idle vs absolute lifetime vs MFA lifetime

## Load unpacked

1. Chrome → `chrome://extensions` → enable **Developer mode**.
2. **Load unpacked** → select this directory.
3. Click the toolbar icon to see the placeholder popup.

No build step, no dependencies, no icons yet (add `icons/` + manifest
entries when publishing).

## Next step (pending browser test)

Whether a periodic ping resets Okta's idle timer must be tested in a
real signed-in browser — see `RESEARCH.md` §4 for the exact checks.
