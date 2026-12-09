# Browser Control 0.3.15

- Sent messages show the title and site of the attached page, including in reopened chats.
- The default prompt uses relevant saved memory when enabled and can resume browser tasks from the last verified step after sign-in.
- Full access opens named site homepages with fewer approval prompts. Tab grouping can use titles and URLs when Chrome refuses page inspection.
- The companion checks newer Codex CLI versions for Auto review with synthetic requests in an isolated local process. Failed checks fall back to manual approval.
- The Linux and macOS launcher looks for Node.js on PATH when its installed executable path disappears. Companion diagnostics include request IDs and use fixed messages.

This release carries forward the changes from 0.3.14 and updates the release smoke test to wait for Chrome to close the sidebar and reload after all work blockers clear.

## Upgrade

Update the extension, install the matching [Browser Control companion](https://github.com/07rjain/browser-control-support/releases/tag/companion-v0.3.15), and restart Chrome or Brave. Start a new chat for the updated default prompt. To use saved recall, enable **Settings → Memory → Use saved memory** before starting that chat.
