# Browser Control changelog

## 0.3.15

- Carry forward the page attachment cards, sign-in recovery, saved memory guidance, navigation fixes, and Auto review compatibility checks from 0.3.14.
- Stabilize the release smoke test by waiting for Chrome to close the sidebar and apply the pending update after the work blockers clear.

Use the matching companion for the new features. See the [0.3.15 release notes](docs/RELEASE_0.3.15.md).

## 0.3.14

- Show the title and site of an attached page on the message that shared it, including in reopened chats.
- Use relevant saved memory when enabled and resume browser tasks from the last verified step after sign-in or another recoverable blocker.
- Open named site homepages in Full access with fewer approval prompts. Explain page inspection failures and use tab titles and addresses for grouping when possible.
- Check unfamiliar Codex CLI versions locally for Auto review compatibility before using them. Retain manual approval if the check fails.
- Recover from a removed Node.js executable on Linux and macOS when Node.js is available on PATH. Include request IDs in companion diagnostics while keeping request data out of logs.

Use the matching companion for the new features. See the [0.3.14 release notes](docs/RELEASE_0.3.14.md).

## 0.3.13

- Replay eligible taught skills locally with fresh inputs and no model request.
- Enable eligible recorded lookups as local MCP tools. Codex can help repair a renamed final button, and Browser Control checks the replacement against the saved example.
- Search interactive controls by label, use shorter element references in new chats, and get specific feedback when a browser tool rejects arguments.
- Keep recent references to unchanged controls usable across inspections and recover from stale references with a fresh inspection.
- Use a shorter default chat prompt and select a model with browser function tools when the Codex default cannot provide them.
- Recover revoked ChatGPT sessions with a sign-in prompt and preserve saved chats.

Use the matching companion for the new features. See the [0.3.13 release notes](docs/RELEASE_0.3.13.md).

## 0.3.12

- Fix Stop during an active browser task and suppress late work after cancellation. See the [0.3.12 release notes](docs/RELEASE_0.3.12.md).

## Earlier versions

See the [release history](https://github.com/07rjain/browser-control/releases).
