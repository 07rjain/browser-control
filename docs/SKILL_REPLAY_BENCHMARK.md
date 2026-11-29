# Taught skill replay

## Research

Pomerado calls the build phase *minting*. A model explores the site in Playwright, writes and tests a parameterized operation, and packages the source, input and output schemas, and metadata as an MCP integration. Guardian reviews actions during the build and the finished source. Later, the runtime loads that operation and runs it without model inference.

The public implementation builds browser operations. Its local host documentation explicitly excludes minting HTTP versions and capturing or replaying network traffic. The sources reviewed did not describe a format named EPM or a click-to-API conversion for every action. The hosted product advertises integration repair. Its published benchmark ran pre-built integrations on 30 tasks across 25 business apps and reports model-token cost. The repository and linked docs provided no runnable copy of that benchmark or its exact task set. [Pomerado architecture at reviewed commit](https://github.com/Pomerado/pomerado/blob/efee8d412c2343d6e65b2c5ef7d471788c4dbb78/docs/how-it-works.md) · [Pomerado benchmark](https://pomerado.ai/)

## Browser Control implementation

The existing Teach a Skill flow saves a reviewed demonstration as `SKILL.md`. When the user asks for the skill in chat, Codex reads the instructions, inspects the page, and issues browser calls. The prototype also compiles eligible demonstrations into a versioned local sequence. Its steps describe clicks, fills, native selects, and native checkboxes or radio buttons using roles and accessible names. Text field values come from the person starting the replay each time.

Use **Record skill**, demonstrate the task, review, and save. Open the same page and select **Settings → Skills → Replay in current tab**. Use Browser Control and companion 0.3.13 or later. Each action resolves a unique live element, creates a fresh opaque reference, and runs through the existing executor. A short wait handles a control that renders after the previous step.

Run time is bound to the starting tab, its loaded document and URL, its existing browser-control permission, and the configured action budget. Missing or ambiguous targets, navigation, reloading, and actions that require review stop the sequence. The sidebar shows progress and Stop. The feature covers complete single-page recordings without extra instructions. Multi-page, free-form, and consequential workflows remain available in chat. The replay file stays beside the original skill, and supplied values stay out of the file.

## Benchmark results

Ran three fresh-page trials per workflow per mode on local Chromium **156.0.8078.4**, using the packaged branch build and the packaged `5bacfe5` baseline. Each mode recorded the same demonstration once. The baseline used the real sidebar transport, native bridge, skill reader, and browser tools with a scripted App Server caller to pick actions. Successful trials had to produce the expected page state. Elapsed time starts at the sidebar request and ends when the sidebar receives the replay result or chat completion. Times exclude recording and page setup.

| Workflow | Current tool path | Replay | Current payload, median estimated tokens | Replay model tokens |
| --- | ---: | ---: | ---: | ---: |
| Fill filters, click, and check result | 3/3 · 552 ms | 3/3 · 401 ms | 3,899 | 0 |
| Find and click the last of 97 visible controls | 0/3 · no result | 3/3 · 383 ms | 11,878 | 0 |
| Click a second control after it renders | 3/3 · 1,453 ms | 3/3 · 1,069 ms | 1,974 | 0 |

The dense dashboard fits in the viewport. The capped baseline inspection included the target’s name in page text but omitted its actionable reference. Replay obtained a unique reference directly, and an additional test verified scrolling to an exact offscreen control. The later label-search option in 0.3.13 was outside this comparison.

The tokenizer estimates cover the actual user text, tool arguments, skill text, and browser-tool results using `o200k_base`. They exclude inference, tool schema definitions, system instructions, caching, and protocol framing. The current Browser Control ChatGPT session rejected the live run because its refresh token was revoked. The scripted comparison measures browser execution and payload size. Replay performed no model turns during recording, saving, or execution. [Raw measurements](skill-replay-benchmark-results.json)

The same run verified the replay button and fresh field entry in the real Chromium side panel using a simulated sign-in state. It also verified stopping between steps, rejecting a concurrent run, rejecting an ambiguous control, blocking a changed form submitter, stopping after navigation and same-URL reload, and enforcing site access.

## Reproduce

Run from the branch checkout on Linux with Node and Playwright Chromium available. The tokenizer is optional and can be installed separately from the extension.

```sh
npm ci
npm run build
baseline_dir=$(mktemp -d)
git archive 5bacfe5 | tar -x -C "$baseline_dir"
npm --prefix "$baseline_dir" ci
npm --prefix "$baseline_dir" run build
tokenizer_dir=$(mktemp -d)
npm install --prefix "$tokenizer_dir" gpt-tokenizer@4.1.2
BROWSER_CONTROL_BENCH_BASELINE="$baseline_dir" \
  BROWSER_CONTROL_BENCH_TOKENIZER="$tokenizer_dir/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js" \
  node scripts/benchmark-skill-replay.mjs --verify-ui --headless
```

The runner writes a JSON report under `/tmp`. Set `BROWSER_CONTROL_BENCH_OUTPUT` to choose another path. Append `--live` to use a valid Browser Control sign-in for the baseline. This consumes account quota and uses disposable browser and companion directories. Specify `BROWSER_CONTROL_BENCH_AUTH` for a test account file and `BROWSER_CONTROL_BENCH_CODEX` for a different Codex binary.
