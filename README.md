# Okta Caffeinated

A small Chrome and Brave extension that tries to keep an Okta session active. It defaults to the Choice Hotels tenant; other tenants may need different endpoint and client settings. Use it only if your organization's policies allow it.

**Experimental:** a successful ping does not prove Okta's idle timer was reset. This extension does not refresh app tokens or override absolute session, MFA, or browser-cookie policies. Closing your browser may still end your Okta session.

## Install

1. [Download the latest release](https://github.com/cheeseonamonkey/OktaCaffeinated_ChromeExtension/releases/latest) and extract `okta-caffeinated.zip` to a folder you'll keep.
2. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
3. Turn on **Developer mode**, click **Load unpacked**, and select the extracted folder containing `manifest.json`.
4. Pin the extension from the browser's extensions menu. After updating its files, click the reload icon on its extensions-page card.

## Get started

Sign in to Okta, open the extension, and click **Ping now**. Choose an interval and a **Stop after** duration; the popup shows a live countdown. The default is three hours, the maximum is 12, and zero disables the deadline. Hover over a control for a short explanation. The popup follows your system's light or dark theme.

- **Log out** opens your tenant's sign-out page. Check that page to confirm sign-out.
- **Kill** cancels in-flight requests, clears alarms, settings and logs, and disables the extension. It leaves two flags to keep it stopped. It does not log you out, delete cookies, revoke permissions, or uninstall the extension. Enable it again to start with defaults.
- **Endpoint** contains advanced settings for a different tenant. A new host requires a permission grant; different tenants may need different OAuth configuration.

The icon reports the most recent result, not your live sign-in status. `login_required` means silent authorization needs sign-in; a dashboard fetch cannot reliably distinguish a signed-out page. Stop-after stops requests, not the Okta session. Settings and deadlines may survive browser restarts.

## Privacy and troubleshooting

Logs are stored locally and may contain partial values from generated authorization parameters. Review them before sharing; never share tokens, cookies, authorization codes, full callback URLs or browser `localStorage`. Extension storage is not a secret vault.

To find out whether this works for your tenant, stay signed in without interacting with Okta past your usual idle timeout. A successful ping alone isn't proof; an absolute session limit can still end the session.

## Development

Run `npm test` with Node.js 22 or newer. Tests use simulated browser APIs, not a live Okta session. GitHub Actions tests and packages an extension ZIP; alternatively run `zip -r okta-caffeinated.zip manifest.json background.js popup.html popup.js popup.css icons` locally.

Licensed under the MIT License variant in [`LICENSE`](LICENSE).
