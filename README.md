# Okta Caffeinated

A Chrome/Brave Manifest V3 extension that periodically attempts a silent Okta authorization or fetches the dashboard. Defaults target `choicehotels.okta.com` and its dashboard client. Use only where your organization's policies permit it.

**Experimental:** a successful authorization code response does not prove that the Okta idle timer was reset. The code is discarded; the extension does not exchange it or refresh an application's tokens. Okta's absolute session lifetime, MFA policies, browser cookie behavior and each application's session remain independent. Other tenants may require a different client ID, redirect URI and authorization path; compatibility is not guaranteed.

## Install

1. Download the `okta-caffeinated` artifact from a successful GitHub Actions run and extract the ZIP, or clone this repository. The extracted folder must contain `manifest.json` at its top level.
2. In Chrome open `chrome://extensions`; in Brave open `brave://extensions`.
3. Enable **Developer mode**, choose **Load unpacked**, and select that folder.
4. Pin the extension from the browser's extensions menu if desired. After updating files, reload the extension on the extensions page.

No build step is required. For a local ZIP, run `zip -r okta-caffeinated.zip manifest.json background.js popup.html popup.js popup.css icons`.

## Use

Sign in to your Okta tenant, open the popup and select **Ping now**. The log shows the response outcome. `login_required` means silent authorization requires sign-in; it does not identify why. A dashboard fetch can return a signed-out shell and cannot reliably detect login state.

Set an interval and **Stop after** duration (default 3 hours, maximum 12; 0 disables the deadline). The deadline stops periodic requests; it does not log you out. Settings and the deadline are stored locally and may survive browser restarts; actual cookies and sessions are controlled by your browser and Okta. Closing the browser may end a nonpersistent Okta session. **Log out** opens the configured sign-out URL in a tab; verify the result there, because opening a tab does not confirm logout.

The tenant host, public client ID and advanced endpoint settings can be changed in the popup. A different host requires an explicit host-permission grant. The extension requests broad optional HTTPS host access so it can request an individual custom origin; grant access only to trusted hosts.

The icon reflects the most recent result, not live login detection. Blue indicates a response classified as successful; a faint icon means unknown or sign-in required; red indicates an error. Browser restart, automatic sign-out and dashboard responses may make the icon stale.

## Logs and security

The popup displays recent logs, with errors in red. A bounded log is stored in `chrome.storage.local`; the service-worker console is available from the extension's details page. Do not share cookies, tokens, authorization codes, full URLs with query strings, or browser `localStorage`. The extension logs prefixes of its generated state, nonce and PKCE challenge; treat logs as sensitive and review them before sharing. Chrome extension storage is not a secret vault.

## Development and CI

Requires Node.js 22 or newer. Run `npm test`; tests use stubbed browser APIs and do not prove real Okta behavior. GitHub Actions runs the tests and uploads a ZIP artifact on pushes, pull requests and manual runs. In a signed-in browser, test beyond your normal idle period to assess whether your tenant counts the requests as activity; distinguish an idle timeout from an absolute session limit.
