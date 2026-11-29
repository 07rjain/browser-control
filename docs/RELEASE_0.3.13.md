# Browser Control 0.3.13

Browser Control uses the existing Chrome extension ID and native companion registration. The extension and companion support Linux, macOS, and Windows.

## Browser tasks

- The default prompt guides the assistant to inspect the working tab, act on the controls it observes, and verify the outcome. New chats use the default unless you saved a custom prompt. **Reset main prompt to default** restores it.
- `page.inspect` can search control labels beyond the first 80 results. New chats pass one short reference when clicking a control. The companion fills in the tracking key, and the activity log explains invalid arguments.
- References to unchanged controls can survive another inspection. Controls that change, expire, or belong to a different page require a fresh inspection.
- Browser Control selects a compatible chat model if the installed Codex catalog marks the requested model as unable to use browser function tools. Expired ChatGPT sessions offer sign-in recovery in the sidebar.

## Taught skills

- Replay eligible single-page recordings from **Settings → Skills** with fresh text values. Local replay makes no model request and stops on navigation, ambiguity, or an action that needs review.
- Explicitly enable eligible lookups for an authenticated local MCP client. A renamed final button can trigger a bounded Codex repair. A verified replacement is saved only after checking the recorded example and the caller's input. The check uses rendered page text, so staged results can still contain stale rows. See the [local MCP guide](SKILL_MCP.md).

## Upgrade

Update to extension and companion **0.3.13** together. Install the companion from the [official downloads](https://github.com/07rjain/browser-control-support/releases) when the matching archive is available, or run `npm run install:host` from this checkout. Restart Chrome or Brave and start a new chat for the updated prompt and tool schema. Existing Browser Control data stays in `~/.codex-sidebar`. The earlier preview build has its own sign-in and skill data.

For an unpacked installation, run `npm ci`, `npm run build`, and `npm run install:host`, then load `dist/` in Chrome. The Store build uses the same extension ID as the unpacked build.

## Validation

Linux validation passed with Node 24 and 357 tests, with one skip. The packaged companion upgraded an isolated 0.3.12 installation without altering its saved skill, custom prompt, or native host registration. The bridge smoke passed with the CI-pinned Codex CLI 0.162.1. Chromium checks covered browser inspection and action verification through the real Codex App Server with scripted Responses, replay, and MCP repair. The [replay benchmark](SKILL_REPLAY_BENCHMARK.md) documents its separate baseline and fixture limits. Live signed-in YouTube and a Store-delivered upgrade remain unverified by those checks.
