# Buddy's browser

Buddy Live includes a persistent, screenshot-streamed Playwright Chromium session for the owner. The first supported flow is **Reconnect eBay**. The browser profile lives in `.buddy-browser-profile/` (gitignored) so eBay sign-in can persist between local runs. Do not copy that directory into backups or commits; it contains browser session data.

## Start locally

1. Ensure the app's existing eBay OAuth settings are configured (`EBAY_CLIENT_ID` and `EBAY_RUNAME`, or their `NEXT_PUBLIC_` equivalents), and sign in as the platform owner.
2. Install Chromium once: `npm run buddy:browser:install`.
3. Start BossListers: `npm run dev`.
4. Open `/buddy-live`. In **What still needs you**, use **Let Buddy do it** next to the eBay reconnect item.
5. Take over when eBay asks you to sign in or approve permissions. After eBay returns to the existing callback page, the signed-in BossListers tab finishes the existing callback, performs a live eBay account check, and refreshes the needs-you list.

The browser API is owner-session protected. The server does not automate credential entry, consent, payment, purchase, or deletion. Browser clicks and key input are accepted only after **Take over**. Typed content is not written to the browser step log. The OAuth callback code is state-checked in the signed-in tab and the browser address display masks code/state query values.

Tests use a mocked Chromium page and do not contact eBay. Run the full suite with `npm test`.
