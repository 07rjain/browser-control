# Browser Control 0.3.14

## What changed

- Sent messages show an **Attached page** card with the page title and site. Browser Control keeps this display metadata with regular conversation history. The card appears for page attachments sent with this version.
- The default prompt uses relevant saved preferences when memory is enabled. When a website requires sign-in, the assistant checks what blocked the task, reports verified progress, and asks you to sign in and reply in the same chat. It checks the page again before continuing.
- Full access can open the HTTPS homepage of a domain named in your current request without an approval card. New addresses supplied by the agent can still require confirmation. Tab grouping can use titles and URLs when Chrome refuses page inspection.
- The companion checks previously unverified stable Codex CLI versions for Auto review with synthetic requests in an isolated local process. Failed checks fall back to manual confirmation and can be retried from Settings.
- The Linux and macOS launcher looks for Node.js on PATH if the installed binary path disappears. Companion error logs use fixed diagnostics and request IDs.

## Upgrade

Update the extension and install the matching [Browser Control companion](https://github.com/07rjain/browser-control-support/releases/tag/companion-v0.3.14). Then restart Chrome or Brave. Start a new chat for the updated default prompt. To use saved recall, enable **Settings → Memory → Use saved memory** before starting that chat.

The extension ID and companion registration stay the same. The companion installer preserves existing Browser Control data.

## Verification

The release workflow verifies the tagged commit on Linux, macOS, and Windows before publishing assets and submitting to the Chrome Web Store. Store review and availability are separate from the GitHub release.
