# Product Requirements Document: Browser Control MVP

- Status: MVP and supervised browser control implemented; first public Chrome Web Store release approved and in preparation, Chrome validation pending
- Owner: `codex-chrome-extension-manager`
- Last updated: 2026-10-15
- Target platform: Chromium browsers supporting Manifest V3 and `chrome.sidePanel`

## 1. Executive summary

### Product vision

Give Chromium users a persistent Codex-powered assistant beside the page they are viewing, with an explicit, safe path for sharing browser context and performing a small set of local tab actions.

### Core problem

Using an AI assistant while browsing usually requires switching applications, manually copying page context, and separately manipulating tabs. Users need a lightweight assistant that stays beside their browsing session and can understand explicitly shared context without surrendering control of the browser.

### MVP solution

Build a Manifest V3 extension whose toolbar action toggles a chat UI in Chrome's side panel. A user authenticates with their ChatGPT account for Codex subscription access, starts or resumes a local chat, optionally attaches current-page context, and can ask the assistant to perform a tightly limited set of tab actions governed by a visible, user-selected permission mode.

The original MVP is a local, user-driven chat, attachment, and tab-tool experience. The approved next milestone adds a narrow set of supervised page controls while remote agents, remote control, arbitrary scripting, remotely initiated automation, and general-purpose computer control remain deferred. A user-started task may continue in its own background working tab while the user views another tab.

### Target users

- Primary: existing Codex/ChatGPT users who want assistance while researching or working in Chromium.
- Secondary: technical desktop early adopters willing to install the separately distributed local Codex companion required by the first public release.

### MVP success metrics

- At least 90% of test users can install, authenticate, open the side panel, and send a first message without developer help.
- At least 95% of valid chat submissions either stream a response or show a useful recoverable error.
- A user can open the side panel and begin typing within two seconds on the reference development machine, excluding first-time authentication.
- Every use of page content is initiated or enabled by the user and visibly indicated in the composer.
- No known critical security defect, credential exposure, silent destructive action, or undeclared data transmission remains at MVP sign-off.

## 2. Product goals and non-goals

### Companion compatibility repair (2026-11-16)

- Support the same local companion on Linux, macOS, and Windows. Distribute a platform-neutral ZIP name; installer registration remains platform-specific.
- When a legacy companion refuses a CLI verified by the extension, explain the companion mismatch instead of repeating the claim that the CLI has not been verified. Keep the option disabled until the host reports actual support.
- Provide an explicit official companion download, platform-appropriate install/restart instructions, and a capability recheck in Settings → Agent. Recheck when opening Settings; do not silently change permission mode.
- Report the actual packaged companion version and CLI compatibility list. Preserve compatibility with older hosts that do not report their version.
- A Store update cannot overwrite an installed native companion. Existing old hosts require an explicit local update and browser restart; no automatic native code download/execution, extra permissions, or tracking is introduced.

### Approved extension update behavior (2026-11-13)

- Keep Chrome Web Store automatic download/signature verification as the only extension update channel. Chrome performs its normal periodic checks; do not add a repeating Store request or a remote executable updater.
- When Chrome reports a staged update, retain its version locally across service-worker suspension. Apply it only after all extension views close, active turns/approvals and skill recording finish, and pending requests/saves settle. Uncertain state defers installation.
- Settings → General shows the installed version, a user-initiated Check for updates button, and a pending-update instruction to finish work and close Browser Control. Explain throttled checks, errors, and development builds accurately.
- An installation on an older version must first receive this implementation through Chrome's existing updater. No instant delivery promise; Google approval, rollout, browser policies and Chrome's check schedule still apply.
- This changes only extension lifecycle behavior. No new permission, telemetry, publisher credential, site-access grant or native-companion auto-installer. The separately installed companion retains its existing explicit update process.

### Goals

1. Deliver a persistent, polished sidebar chat experience in Chromium.
2. Use the user's Codex entitlement through an officially supported ChatGPT sign-in path.
3. Preserve conversation continuity while the user changes tabs.
4. Let users explicitly attach useful current-page context.
5. Provide a narrow, auditable set of local tab tools that demonstrate “chat with your browser.”
6. Establish secure extension messaging, permissions, and confirmation patterns that future capabilities can build on.

### Non-goals for the MVP

- Remote control from other agents, devices, or users.
- Agent Bus integration in the shipped extension.
- Remotely initiated or unattended browser automation that was not started in the sidebar.
- Arbitrary clicking, typing, form submission, purchasing, or account changes.
- General DOM automation or arbitrary JavaScript execution.
- Full-page crawling, cross-site browsing history analysis, or continuous capture of every tab.
- Multi-browser parity beyond Chromium.
- Billing, team administration, telemetry, or analytics.
- Recreating every feature of an existing OpenAI/Codex extension.

## 3. Product principles

- MVP first: do not add a post-MVP feature unless it is necessary for a must-have acceptance criterion.
- User control: browser context and actions are explicit, visible, and revocable.
- Least privilege: request the smallest permissions that satisfy the approved flow.
- Local by default: keep chat metadata and settings local unless the model service requires transmission.
- Honest capability: never imply the assistant can see a page, tab, or account state that has not been supplied.
- Safe failure: authentication, model, permission, and browser-tool failures must leave the browser usable and explain recovery.
- Independently updated components: a Store extension update must preserve basic chat and explicitly attached page text with the pre-file-attachment companion's `chat.send.text` contract. Current companions must consume structured page context once, without duplicating the compatibility copy. File attachments and newer settings require a refreshed companion. Regression coverage must exercise the serialized native request, not just matching-version host tests. This compatibility field shares only already attached content with the same local companion; it adds no permissions, storage or model tools.

## 4. MVP requirements

Priority meanings: P0 is required for MVP sign-off; P1 is desirable only after every P0 requirement passes.

### Epic A — Side-panel shell (P0)

#### User stories

- As a user, I can click the extension toolbar icon to open or focus the assistant beside my current page.
- As a user, I can move among tabs without losing the current conversation.
- As a user, I can close and reopen the panel without losing completed messages from the current local session.

#### Acceptance criteria

- The extension uses Manifest V3 and declares a global `side_panel.default_path`.
- The manifest declares the `sidePanel` permission.
- The toolbar action is configured with `openPanelOnActionClick: true`.
- The UI has signed-out, authenticating, ready, streaming, canceled, offline, and error states.
- The panel remains usable at widths from 320 px through 600 px and supports keyboard-only navigation.
- A visible “New chat” action clears the active transcript only after confirmation when unsent or active work would be lost.

Chrome documents that the Side Panel API is available to Manifest V3 extensions in Chrome 114+ and that the toolbar action can open the panel through `setPanelBehavior`. See [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel).

### Epic B — Codex authentication and session (P0)

#### User stories

- As an eligible user, I can choose “Sign in with ChatGPT” and complete authentication in a browser flow.
- As a user, I can see whether I am signed in and can sign out.
- As a user, I am not asked to paste a secret API key into the extension.

#### Acceptance criteria

- Phase 0 proves the complete sign-in, token/session refresh, account-status, sign-out, and relaunch flow before chat UI implementation proceeds.
- The extension never reads cookies from `chatgpt.com`, scrapes an existing ChatGPT session, or stores raw credentials in bundled code, page storage, or logs.
- Authentication uses an officially documented Codex mechanism. The development MVP uses a native-messaging companion around Codex app-server; Codex owns credentials and the companion exposes only a narrow authenticated protocol to the extension.
- The extension displays the authenticated account state returned by the supported Codex interface without claiming unsupported account attributes.
- Concurrent startup/reconnect account checks share one in-flight request. Retry the exact Codex workspace-discovery timeout once; authentication, routing-policy and other failures stop immediately. Recovery must not replay a login, chat turn or browser action, or bypass Codex's selected-workspace routing.
- A persistent workspace timeout shows the companion as connected with a retryable ChatGPT workspace/network error. A pending retry disables repeated reconnect clicks, and stale account responses after disconnect, sign-out or deletion cannot restore the previous session. No new permissions, credential handling or external services are introduced.
- A native disconnect retains its browser-provided failure reason even during an in-flight account check. Missing companion registration shows installation guidance and Retry; absent or invalid error details show a clear disconnected fallback. Late account success cannot replace the offline state. This changes local error presentation only and adds no permissions or data sharing.
- Failed, canceled, or expired login returns the user to a retryable signed-out state.
- Revoked, expired, or reused Codex refresh-token errors from account checks or chat failures show **Sign in again** with the companion still marked connected. Only a user click invokes supported Codex logout followed by a new ChatGPT login. Recovery preserves conversations, drafts, memory, skills, and settings; it never deletes data or automatically replays the failed request. Cached account reads cannot restore a revoked session before successful login. Logout/login failures remain retryable.
- Sign-out clears local extension session metadata and invokes the supported Codex logout path.

Official OpenAI documentation says Codex supports ChatGPT sign-in for subscription access and API-key sign-in for usage-based access on documented Codex surfaces. It also documents a browser login flow in Codex app-server. It does not establish a standalone third-party Chrome-extension OAuth flow. See [OpenAI authentication](https://learn.chatgpt.com/docs/auth#openai-authentication) and [Codex app-server login](https://learn.chatgpt.com/docs/app-server#3-log-in-with-chatgpt-browser-flow).

#### Authentication feasibility gate

Before feature implementation, produce a small proof that answers:

1. Can the extension communicate with a locally running Codex app-server through an approved local bridge?
2. Can the bridge initiate ChatGPT login, survive browser/extension restarts, report account state, and log out?
3. Can chat turns be streamed without exposing reusable credentials to the extension?
4. What installation step is required for the local companion or native-messaging host?
5. Is the selected app-server interface sufficiently stable for an MVP, or must the MVP temporarily use an explicitly user-approved API-key development mode?

If this gate fails, stop and request a product decision. Do not improvise authentication by reusing private cookies or undocumented endpoints.

### Epic C — Streaming chat (P0)

#### User stories

- As a signed-in user, I can send a text message and see the response stream into the sidebar.
- As a user, I can stop an in-progress response.
- As a user, I can retry a failed message and start a new conversation.

#### Acceptance criteria

- Empty or whitespace-only messages cannot be submitted.
- The composer remains responsive while a turn streams.
- The composer offers **Fast** when the companion reports support for the selected chat model. Fast is off by default, saves the user's preference locally, and discloses higher Codex usage. Speed applies to the submitted turn and is preserved on retry. It adds no browser permissions or data sharing.
- User and assistant messages are visually distinct and rendered safely without executable HTML.
- Markdown supports, at minimum, paragraphs, lists, links, inline code, and fenced code blocks.
- Render inline and display LaTeX equations with the existing Markdown pipeline plus packaged remark-math/KaTeX. Support dollar and backslash delimiters, retain literal code and common currency text, keep incomplete/invalid expressions readable, expose MathML, and scroll wide display equations within the answer. Preserve original Markdown for Copy, history and forks. Keep KaTeX untrusted, bound macro expansion and size, package fonts locally, and parse generated markup without DOM HTML insertion or a CSP relaxation. No Chrome permission or external rendering service is added.
- External links clearly indicate their destination and open in a new tab only after user activation.
- Stop cancels the active turn through the bridge and leaves the transcript in a valid state.
- Retry never duplicates browser actions from the failed turn.
- Conversations have locally stored IDs and titles; only the active conversation must be supported for the first vertical slice.

### Epic D — Explicit current-page context (P0)

#### User stories

- As a user, I can attach the current tab's title, URL, selected text, and readable page text to a message.
- As a user, I can inspect and remove the attachment before sending.
- As a user, I can understand when a page cannot be read.

#### Acceptance criteria

- Page content is captured only after an explicit user gesture such as “Attach page.”
- The page-attachment control toggles Attach/Detach on repeated clicks. Detach also cancels an in-progress capture; a late response cannot reattach the page. Detach does not revoke browser-control permissions.
- Use `activeTab` plus `scripting` for temporary current-page access instead of broad `<all_urls>` access in the MVP.
- The composer shows the page origin, included content types, and approximate size before submission.
- Extraction excludes password fields, form values, hidden inputs, browser-internal pages, and extension pages.
- Content is size-limited and normalized before it reaches the model; truncation is disclosed.
- Removing an attachment guarantees that its content is not included in the outgoing turn.
- Unsupported or protected pages return a specific, nonfatal explanation.

Chrome documents `activeTab` as temporary access granted after a user gesture and as an alternative to broad host permissions. See [Chrome activeTab permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab).

### Epic E — Local tab tools (P0, narrow scope)

#### User stories

- As a user, I can ask the assistant what tabs are open.
- As a user, I can ask it to select a working tab, open a URL, reload a tab, or close a tab without losing the tab I am currently viewing.
- As a user, I can explicitly ask to foreground a selected or newly opened tab when I do want to view it.
- As a user, I choose whether supported destructive tab actions require approval before they run.

#### Allowed MVP tools

- `tabs.list`: return tab ID, window ID, active state, title, and URL when permission permits.
- `tabs.activate`: select an existing task working tab in the background by default; foreground only with explicit user intent.
- `tabs.open` creates a task working tab for an `http` or `https` URL in the background by default. Explicit user intent can bring it to the foreground. Exact addresses open without a prompt when they appeared in the user's message, match an open tab or the task's recovery page, came from an inspected page's address or links, or were approved earlier in the same thread. Full access also opens the default HTTPS homepage for a domain named in the current request, including its `www` variant. Google and YouTube resolve by name. Other generated addresses still show "Open this page?" because a model-built hostname, path, or query can carry page or tab data to another site.
- `tabs.reload`: reload a specified tab.
- `tabs.group`: organize one or more existing unpinned tabs from the same window into a named, optionally colored/collapsed Chrome tab group.
- `tabs.ungroup`: remove grouping from selected tabs while keeping every tab open.
- `tabs.close`: close a specified tab directly in Full access mode or after explicit confirmation in Ask every time mode.

#### Acceptance criteria

- Tool calls use a fixed schema and runtime validation; model text cannot directly call Chrome APIs.
- The background service worker is the only extension context authorized to execute tab tools.
- Unknown tools, malformed arguments, disallowed URL schemes, and stale tab IDs fail closed.
- `tabs.close` presents a confirmation containing the target tab title and origin in Ask every time mode; Full access mode may execute it directly while recording it in activity.
- The UI records requested, approved/rejected, succeeded/failed status for every action.
- Retrying or reconnecting a turn cannot execute the same action twice.
- No MVP tool clicks page elements, types text, submits a form, downloads a file, changes browser settings, or accesses history/bookmarks.

Chrome documents that `chrome.tabs` can create, modify, and rearrange tabs, while the `tabs` permission exposes sensitive properties such as URL and title. See [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs).

### Epic F — Local persistence and settings (P0)

#### Requirements

- Store non-secret preferences and the active conversation reference in `chrome.storage.local`.
- Store only the minimum transcript data needed for MVP continuity; provide “Clear local data.”
- Do not store raw authentication credentials in extension storage.
- Include settings for theme (`system`, `light`, `dark`) and whether page attachments include readable body text by default; the safe default is off.
- Load the models available to the signed-in Codex account and let the user choose a model. The selection is stored locally and applies to the next message without requiring a new conversation.
- Settings provides a locally persisted checklist of models visible in the composer's dropdown. Keep at least one model available; removing the active model selects another enabled choice. Existing installations initially show all available models. No additional data leaves the computer.
- Settings uses the sidebar's available width in a modal panel with General, Models, Agent, Skills, and Account sections. Show one section at a time; keep navigation visible while its contents scroll. Preserve unsaved prompt drafts when switching sections. Support arrow/Home/End tab navigation, Escape, an explicit Close button, and native modal focus containment/return. Open General by default, keep prompt/reviewer editors collapsed until requested, and place data deletion under Account. Existing preferences and permission gestures retain their behavior; this layout adds no permission, persisted navigation state, or data sharing.
- Settings exposes the main chat system prompt separately from the reviewer prompt, with Save and Reset to default. Accept 1–12,000 characters, preserving exact text; reject whitespace-only or null-containing input. Persist it in the companion's local home and apply it to new chats and forks. Existing chats retain their original instructions across restarts; the UI must state this. Disable editing while the current chat runs. Save failures retain the draft and show an inline error. Delete all local data removes the saved prompt. Browser permissions, tool restrictions, and reviewer settings remain independently enforced. No additional Chrome permission is required; prompt text is sent to the existing model provider as normal chat instructions when a new chat runs, and saving alone starts no inference.
- Include a locally persisted agent-permission setting. Full access is the default, requests optional all-sites access once, and skips site-by-site and per-action approval cards for supported actions. Ask every time removes broad host access and restores exact-site permission plus confirmations for consequential actions and tab closing. The selected value is captured when the next browser task begins.
- Do not add analytics or telemetry in the MVP.

### Epic G — Supervised page control (post-MVP, approved P0)

#### User stories

- As a user choosing Full access, I can approve Chrome's optional all-sites host permission once and let later supported tasks proceed without site-by-site cards. In Ask every time, I can grant only the current exact origin.
- As a user, I can ask Codex to inspect visible controls, follow an ordinary same-origin link, scroll, navigate backward or forward, and wait for a page to load.
- As a user, I can ask Codex to fill non-sensitive fields, choose options, check controls, and submit a reviewed form.
- As a user, I can see every requested and executed action, stop the task, and choose whether consequential supported actions require approval.
- As a user, I can jump from the sidebar to the tab where the active browser task is running without changing which tab the task controls.
- As a user viewing the active working tab, I can see a non-interactive illuminated frame that makes it clear Browser Control—not me—is currently operating the page.

#### Allowed page tools

- `page.inspect`, `page.click`, `page.fill`, `page.select`, `page.check`, `page.drag`, `page.keypress`, `page.scroll`, `page.history`, `page.wait`, and `page.submit`.
- Tools use strict runtime schemas, opaque short-lived element references, bounded inputs, exact-origin matching, and idempotency keys. One Codex request shares a configurable 5–100 action budget across `tabs.*` and `page.*`; the default is 40 and the selected value is captured when the request first executes.
- The packaged isolated-world page executor is the only component that touches the DOM. Model output cannot provide JavaScript, selectors, XPath, coordinates, or unsafe URLs.

#### Permission and confirmation policy

- A page tool cannot execute until Chrome host access and the extension's logical browser-control grant both cover the task page.
- Full access requests the already-declared optional `http://*/*` and `https://*/*` host patterns once from an explicit user gesture and remembers that logical choice. Ask every time removes the broad grant and remembers only explicitly allowed exact origins. Attachment-only permission does not silently become browser-control consent. Clear local data and Chrome site-access controls revoke access.
- Routine navigation (including external/new-tab links), menu buttons, field edits, scrolling, and drag-and-drop may run automatically under the remembered origin grant and remain visible in activity. Downloads remain unsupported.
- Full access is the default permission mode and may automatically run supported form submission, Enter that may submit, tab closing, and recognized Save/Send/Publish/Delete/Book/Schedule actions. Ask every time requires a fresh one-action confirmation for those actions. Hard refusals apply in both modes.
- Purchases, financial transactions, passwords, authentication codes, payment data, private keys, CAPTCHAs, security bypasses, arbitrary downloads, and browser-setting changes are refused.
- In Ask every time mode, form confirmation shows the destination and non-sensitive visible values. Approval expires when the tab, origin, form, values, or element reference changes. Full access records the same preview in activity when it skips the approval card.

#### Acceptance criteria

- Inspection returns no more than 80 visible interactive elements and never returns sensitive field values.
- Element references expire after 30 seconds, navigation, origin change, or tab closure. Unrelated DOM mutations do not invalidate them; uniquely identifiable controls may be rebound after a reactive render.
- Waits time out within eight seconds and unsupported frames or protected pages return honest errors.
- The activity log shows one row per tool call, updating its requested, awaiting permission/confirmation, running, succeeded, failed, rejected, canceled, or stale state in place. Preserve chronological call order, approval previews, errors, and ownership by request.
- Tool activity is grouped with the request that caused it, expands while running, and collapses to a summary dropdown after completion.
- A completed browser task produces a dismissible sidebar notice that expires after 10 seconds, including across sidebar reopening. An off-by-default local completion tone can be enabled in Settings.
- While sending or running a task, the message composer has an animated border that clears on completion, failure, or Stop. Reduced-motion users receive a static highlight. This adds no permissions or network traffic.
- Stop cancels the Codex turn, pending page action, and pending confirmation. It does not revoke an exact-origin grant the user chose to remember. Permission-mode changes apply only to the next browser task.
- Service-worker suspension, reconnect, or retry cannot silently repeat a completed action.

### Epic H — Message actions

#### Requirements

- Completed assistant messages expose Copy and Fork controls. Streaming, failed, and browser-tool output blocks do not expose these actions.
- Copy preserves the assistant's original Markdown and provides a short local success state.
- Fork uses Codex App Server `thread/fork` with the selected response's turn ID, opens the returned persistent thread, retains the original conversation in History, and copies the original thread's working-tab pin without foregrounding it.
- The companion continues, forks, or sends to only the threads it started or forked with Codex's built-in tools disabled, recorded in `~/.codex-sidebar/restricted-threads.json`. Codex keeps a thread's original tools when it is resumed, so chats created before that restriction stay visible in History as read-only. Sending from one files it unchanged in History and starts a new chat with the message.

#### Acceptance criteria

- Copy works from a direct click and does not require reading clipboard contents.
- Forking through an earlier response produces an independently continuable history entry while later original turns remain only in the original conversation.
- The visible tab is snapshotted as the thread working tab before a turn begins. Page tools and permission resumes remain bound to that tab even when the user changes tabs, and the pin persists across follow-up turns until explicitly replaced or closed.
- Closing the pinned working tab does not cancel the user-started turn. The task clears its stale tab and origin binding, reports a recoverable tool result, and may use `tabs.open` or `tabs.activate` to select a background replacement before re-inspecting and continuing. It never retargets whichever tab the user happens to be viewing, reuses closed-tab element references, or blindly repeats a consequential action with an uncertain outcome. Only the explicit Stop control cancels the browser task.
- The last safe `http` or `https` working URL may be retained in session storage for the active task solely as a recovery hint; it is subject to the same short-lived task cleanup and is not added to telemetry or remote storage.
- After an active turn begins browser-tool activity, the sidebar offers a **View working tab** control that focuses the pinned tab and its window only after that explicit user gesture. Chat-only responses do not claim that a browser tab is being operated.
- On an authorized normal web page, the pinned working tab displays a non-interactive Browser Control frame while its browser task is active. The frame moves with the working-tab pin and is removed on completion or cancellation; protected and unapproved pages fail without requesting broader access.
- Pending permission/confirmation metadata, completion notices, and finished/canceled turn tombstones survive MV3 service-worker suspension in session storage.
- Page tools are redeclared when a Codex thread resumes; authentication remains the ADR 0001 ChatGPT browser flow.
- The Chrome validation matrix in `next_set_off_feature.md` passes before private-beta sign-off.

### Epic I — Local images, text, Markdown, and visual PDFs

User-approved scope, revised 2026-10-15: attach text/Markdown, raster images, and PDFs including scans and diagrams directly. Word and presentation files must be exported to PDF by the user. No installed document converter or container runtime is required. Implementation is on `feat/file-attachments`; validation evidence and remaining checks are in [the attachment plan](docs/FILE_ATTACHMENTS_PLAN.md).

#### Requirements and acceptance criteria

- Preserve text/code attachments; support PNG/JPEG/WebP/GIF and visual PDFs with explicit file, byte, pixel, text, and page limits.
- Render selected PDF pages locally using packaged PDF.js; send page images plus available text through the existing Codex App Server authentication and `turn/start` path. Scanned pages remain visual inputs even without a text layer.
- Show the exact shared image previews, page ranges, normalization and truncation notices before sending. Require page selection above 20 pages and reject unsupported formats with an export-to-PDF message.
- Use bounded chunk transfer and opaque conversation-bound IDs. Only the companion resolves IDs to owned paths; built-in shell, filesystem, and `view_image` tools remain disabled.
- File contents remain untrusted and separate from user instructions, URL provenance, browser-action authority, and taught-skill selection. Support file-only submissions.
- Privacy: prepare files in sidebar memory; after Send, retain prepared assets privately under the sidebar home for 30 days, and incomplete uploads for 24 hours. Stop cancels preparation/transfer or interrupts the accepted turn. Delete All Data removes uploads and send records with the owned home. No cloud converter, telemetry, embedded-resource fetching, or new Chrome permission is added.
- CSP permits only packaged PDF workers/assets and local blob previews; no eval, WASM execution, or remote executable code is enabled. Preserve existing browser-control permission and working-tab rules.
- Complete the automated gates, installed-host checks, and actual Chrome sidebar format/error/cancellation tests before claiming end-to-end support is validated. Record any untested platform or scenario explicitly.

### Epic J — Automatic review of browser approval requests

User-requested implementation on 2026-10-16: add **Auto review** beside Ask every time and Full access, using an independent `gpt-6-luna` reviewer to approve eligible routine requests and escalate risky or unclear actions. The [Auto reviewer implementation plan](docs/AUTO_REVIEW_IMPLEMENTATION_PLAN.md) defines the architecture, compatibility spike, eligibility rules, lifecycle and acceptance gates. Status: initial local implementation; see README.md for verification and remaining manual gates.

- Preserve existing defaults, hard refusals, working-tab binding, action budgets and idempotency. Review applies to the extension's typed browser actions, not native shell/file execution.
- Run review separately from the acting chat with no executable tools; native Codex automatic-review configuration alone does not handle the extension's approval cards. Require verified model access, structured results and event isolation before enabling it.
- Use code policy before and after review. Risky, incomplete, timed-out or failed reviews require the existing user card; forbidden actions stay refused. Site permissions and unknown-destination approvals remain human decisions.
- Keep legacy storage/task permission mode at Ask when Auto review is selected, with additive versioned reviewer configuration, so older clients do not fall back to Full access. Capture reviewer configuration for each task.
- Initial review eligibility: complete same-origin search, bounded display preferences, explicitly private drafts, and reversible private notes with exact user-requested values. Generic forms, tab closing, destructive/external communication actions and incomplete evidence remain human-reviewed. Default to Luna, allow any model from the Codex model catalog independently of the composer, and expose the reviewer system prompt with explicit Save and Reset to default controls. Capture model and prompt per task; prompt edits cannot bypass code policy.
- Previously unverified stable Codex versions must pass a bounded local compatibility check before Auto review becomes available. The check uses a separate signed-out process, synthetic inputs, and a loopback provider. A check that cannot pass retains human confirmation and offers a manual retry.
- Privacy impact: the selected reviewer receives bounded action evidence through the existing Codex account, consuming additional usage. Keep evidence ephemeral and credentials inaccessible; add no Chrome permissions, telemetry or external review provider.

## 5. User experience

### Primary journey

1. User installs the extension and clicks its toolbar icon.
2. The sidebar opens to a short value statement and “Sign in with ChatGPT.”
3. The supported Codex browser-auth flow opens; the user completes login.
4. The panel shows a ready composer and a clear indicator that no page content is attached.
5. The user optionally attaches the current page, reviews the attachment, and sends a message.
6. The answer streams in the sidebar.
7. If the response proposes an allowed tab action, the activity log shows it; consequential actions use the captured Ask every time, Auto review, or Full access policy.
8. The user changes tabs while the sidebar and conversation remain available.

### Key screens and states

- Welcome/signed out
- Authentication in progress
- Authentication error or canceled
- Empty chat
- Active chat with optional page attachment
- Streaming response with stop control
- Tool approval card and tool result
- Recoverable connection/model error
- Settings and local-data controls

### Accessibility

- Target WCAG 2.2 AA for the extension UI.
- All controls have visible focus, accessible names, and predictable keyboard order.
- Streaming updates use non-disruptive live-region announcements.
- Color is never the only indication of role, state, success, warning, or failure.
- Respect reduced-motion and system color-scheme preferences.

## 6. Technical architecture

### Components

1. **Side-panel web application** — React/TypeScript UI, transcript, attachments, approval cards, and settings.
2. **Manifest V3 service worker** — Chrome API boundary, validated message router, permissions, tab tools, and connection lifecycle.
3. **Content extraction module** — injected only after a user gesture via `activeTab`/`scripting`; returns sanitized structured text.
4. **Local Codex bridge** — owns Codex authentication and chat transport; never exposes reusable credentials to page or extension code.
5. **Codex app-server** — selected development-MVP interface for account state, login, threads, turns, streaming events, and cancellation. The stdio transport, account read, browser-login start/cancel, thread creation, turn creation, and streaming path have passed local feasibility checks; completing login inside a clean Chrome profile remains a browser-validation gate.

### Data flow

1. Side panel sends a schema-validated request to the service worker.
2. The service worker performs an allowed Chrome operation or forwards a chat request to the authenticated local bridge.
3. The bridge communicates with the supported Codex interface and streams normalized events back.
4. The service worker validates events before forwarding them to the side panel.
5. Proposed tab actions return to the UI for policy checks and, where required, user approval before execution.

### Proposed stack

- Manifest V3, minimum Chrome version 114.
- TypeScript with strict mode.
- React and Vite with a maintained Manifest V3 build integration.
- Zod or an equivalent runtime-schema library for all boundary messages.
- Vitest and Testing Library for unit/component tests.
- Playwright plus a persistent Chromium context for browser-level validation.
- A minimal local bridge/native host selected by the authentication spike; its language must be justified by the supported Codex integration and packaging needs.

### Initial permissions

- `sidePanel`: required for the primary UI surface.
- `storage`: local settings and transcript continuity.
- `activeTab`: temporary user-initiated page access.
- `scripting`: user-initiated extraction from the active page.
- `tabs`: title/URL visibility across tabs for the explicitly requested tab-listing capability.
- `nativeMessaging`: exact-origin connection to the selected local Codex companion.
- Optional `http://*/*` and `https://*/*`: grants nothing at installation. Full access requests these patterns once from a user gesture so tasks do not pause per site; Ask every time removes them and requests only the current origin. Clear local data revokes retained grants.

Do not request persistent required `<all_urls>`, `history`, `bookmarks`, `downloads`, `cookies`, `webRequest`, or debugger access in the MVP.

## 7. Non-functional requirements

### Security and privacy

- Enforce a restrictive Manifest V3 Content Security Policy; no remotely hosted executable code.
- Validate every message across side panel, service worker, content script, and local bridge boundaries.
- Bind a loopback bridge to localhost only, authenticate each extension session, restrict allowed origins, and reject non-extension callers; prefer native messaging if it yields a stronger boundary.
- Never scrape ChatGPT cookies or call undocumented private endpoints.
- Never send browser context until the user has attached or explicitly enabled it.
- Redact credentials and sensitive values from logs. Production builds default to minimal logging.
- Make data-clearing and logout behavior testable.

### Performance and reliability

- Side-panel shell becomes interactive within two seconds on the reference machine.
- Local tab actions acknowledge within 500 ms under normal browser conditions.
- First streamed model content target: within five seconds under normal network/service conditions; display activity immediately and do not promise an external-service SLA.
- Survive service-worker suspension, side-panel reopening, tab closure, and bridge reconnection without corrupting stored state or duplicating actions.

### Compatibility

- Desktop Google Chrome and Brave on macOS, Linux, and Windows. Chromium on Linux is best-effort until its side-panel and native-messaging behavior is tested on that build.
- ChromeOS, mobile browsers, Firefox, and Safari are out of scope.
- Snap and Flatpak Chrome may be unable to start the companion. A normal desktop Chrome or Brave install is required.

## 8. Delivery plan

### Phase 0 — Feasibility spike

- Prove supported ChatGPT/Codex authentication and logout.
- Prove one streamed chat round-trip through the proposed local bridge.
- Document installation, credential ownership, protocol, and threat model.
- Decide native messaging versus authenticated loopback transport.
- Exit criterion: a repeatable demo and an architecture decision record; otherwise request a product/authentication decision.

### Phase 1 — Extension foundation

- Scaffold Manifest V3, TypeScript, React, build, lint, type-check, and test tooling.
- Implement the side panel, toolbar toggle, service-worker messaging, and local settings.
- Add signed-out/authenticating/ready/error states.

### Phase 2 — Chat vertical slice

- Integrate account state and streaming chat.
- Add safe Markdown rendering, stop, retry, new chat, and session continuity.
- Add current-page attachment with preview/removal.

### Phase 3 — Narrow browser tools and hardening

- Add the seven allowlisted tab tools and approval/result UI.
- Test permission denials, protected pages, stale tabs, reconnection, cancellation, and duplicate-action prevention.
- Review manifest permissions, bundle contents, logs, CSP, and local bridge exposure.
- Run end-to-end acceptance testing in an unpacked Chrome profile.

### Phase 4 — Supervised page control

- Add strict `page.*` schemas, code-side action policy, task state, cancellation, idempotency, activity history, and generalized confirmations.
- Add exact-origin permission prompts and the packaged persistent page executor.
- Deliver inspect/click/scroll/history/wait first, then fields and permission-mode-governed submission.
- Validate stale references, sensitive-field refusal, permission revocation, Stop, form preview expiry, and Chrome MV3 restart behavior.
- Connectors remain blocked until this phase passes and a separate connector PRD is approved.

### Phase 5 — Message actions

- Add Copy and per-turn Codex thread forking with local history integration.
- Validate copy fidelity, fork independence, local history integration, and companion compatibility before release.

### Phase 6 — Local skill discovery

- Discover taught skills already stored under `~/.codex-sidebar/skills`.
- Show name and description to the model on each thread, and load the full `SKILL.md` only after the model selects a skill.
- Let Settings list, disable, and delete those skills on this computer.
- Keep `~/.codex` and `~/.agents/skills` out of Browser Control.

### Phase 7 — Record a demonstration

- When the user explicitly asks to create, teach or record a browser skill (including “Help me record a skill”), instruct the answering model to call `skills.offer_recording` once, without requiring an earlier failure. It may also offer recording when a user demonstration could resolve its inability to complete a supported browser workflow. Require a reason; the workflow description is optional when unknown. This explicit tool call is the sole trigger for a contextual **Record skill** button centered directly below the answer, with **Copy** and **Fork** on a separate row underneath. Give the enabled button the composer's animated border highlight; reduced motion uses a static highlight. Tool failures and assistant prose never create it automatically. Do not offer teaching for prohibited actions, permission refusals, connection/authentication failures, or user cancellation.
- Bind one offer to its exact thread/turn and retain it with that assistant response in local history. Show it after the turn ends; dismissing or opening it must persist. Keep the button available after opening/canceling the form, including after reload, until dismissed; disable it during an active task or recording. A user click opens the existing recording form prefilled with the suggested description, or blank if none was supplied. Keep Start recording disabled until the user supplies a description. Starting recording, origin permissions, review and saving remain explicit user actions. An offer grants no access, captures no page data, writes no skill and suppresses a misleading task-complete notice. No new Chrome permission, remote service, or reviewer inference is added.
- Give the main model an accurate product capability overview covering general chat, writing/math, explicit page/file attachments, supervised page/tab actions, recording/reusing/managing skills, settings and chat controls. A general capability question alone must not offer recording or inspect browser/skill bodies. Refresh app/tool guidance on thread start/resume without rewriting stored conversation base prompts or saved custom system prompts.
- Let the user record a skill by using the real page. The agent does not perform the demonstration.
- Store the site, action, role, and accessible name. Do not store selectors, coordinates, live element ids, query strings, or secrets.
- Treat control labels as page text. Quote them in the saved skill and tell the model they are not instructions.
- Accept only trusted page events. Inject the packaged recorder only after the browser-control origin grant, and only in the top frame.
- Refuse to start while a browser task is active, and refuse chat or browser tools while a recording is open.
- Show a review before anything is written. The user can delete steps, add notes, and choose which typed examples to keep.
- Retain up to 120 steps per recording and up to 240,000 characters per saved skill document. Persist the full step list across service-worker restarts, show overflow explicitly, and apply the same document limit when generating, saving, and reading skills.
- Done must drain pending typing and scroll events before opening review, without blocking the recorder message queue. A disconnected or unresponsive recorder must reach review with a capture warning. Cancel must never restore a discarded draft.
- Stop/Cancel followed by a new recording, and returning to a previously recorded tab, must reconnect without duplicate page listeners. Same-origin iframe controls must retain their semantic roles and sensitive-field/purchase protections.
- Save `~/.codex-sidebar/skills/<name>/SKILL.md` through the companion, then refresh the existing catalog.
- Privacy: recordings stay on this computer. Passwords, one-time codes, payment fields, and purchase controls are skipped. Other typed values are omitted unless the user keeps them in review. Saved skills are sent to the model only when a later request matches.

### Local replay for taught skills

- Saving a reviewed, complete single-page recording can also save a versioned action sequence beside its skill document. Supports clicks, text fills with values supplied anew, native selects, and native checkboxes/radios. Recordings that include free-form notes or unsupported actions remain available in chat.
- Start only from the skill’s Settings entry and bind the whole run to the active tab, document, origin, and pathname. Resolve each role and accessible name locally to a fresh opaque reference. Stop on duplicate targets, missing controls, navigation, or effects that need review. Use the existing site grant, executor, and action limit.
- Replay displays progress and a Stop button in the sidebar. Closing the originating sidebar stops pending actions. An action already delivered to the page can take effect. Replay saves no supplied input values and sends no model request.

### Local MCP for taught skills

- Let the user test and explicitly enable one recorded lookup in Skills settings. Publish a typed tool for a local MCP client while the originating sidebar and linked document remain open. Inputs come from recorded text fields. The response contains the verified result text and replay revision.
- At run time, require a fresh update of the named results region containing the requested input values. Use the existing site permissions, browser action budget, and cancellation.
- Treat this as a rendered-text check. Recommend pages whose results region changes directly to the final answer because intermediate updates can echo the input before the rows change.
- If the final button disappears, ask Codex to pick a replacement from bounded visible button names. Compare the existing example and verify the caller’s input before saving a new revision. Persist only the validated button change. The tool remains scoped to lookup workflows and the linked tab.

### Local memory — Automatic memory and incognito chats

Status: user-approved simplification replaces the earlier confirmed-memory release. The main model saves useful user-volunteered facts/preferences directly; there are no approval cards or expiry controls. Automatic background extraction/backfills remain deferred. See [memory implementation plan](docs/MEMORY_IMPLEMENTATION_PLAN.md) and [testing guide](docs/MEMORY_TESTING.md).

- Keep opt-in cross-chat preferences/facts in the companion-owned `~/.codex-sidebar/memory.json`, with a small derived profile and bounded keyword lookup. Memory starts off and survives browser reinstallation on the same OS account when companion data is kept. No cloud/cross-device sync or browser-managed copy is introduced.
- Supply `memory.search` and `memory.update` (add/replace/delete) in participating regular chats. Every mutation requires evidence quoted from the current user message, an active exact turn, client protocol version 2, and an unchanged store revision/identity. Search before correcting to avoid contradictory copies. Failed, canceled, stale, and duplicate calls must not resurrect deleted facts. Do not save secrets or turn page/file/tool/assistant content into memory instructions or permissions.
- Put Use saved memory first in Memory Settings, followed by a single inline editable list with add/save/delete, search, prioritization, and clear-all. Refresh on open, memory changes, and focus; keep edit drafts on a stale-write error. No Refresh memory button or expiry control. Existing version-1 records are preserved without expiration, and old review cards cannot execute.
- Add Incognito chat to the main header, with a persistent visible explanation. It skips memory, uses an ephemeral Codex thread, never persists its messages/tool transcript in conversation history, cannot be forked into saved history, and closes on leaving the chat/panel. Regular history remains intact. Provider retention and normal attachment retention still apply; temporary browser-action session metadata is required for safe task cancellation/recovery.
- Organize each Settings tab with toggles/primary controls first, editors and explanations afterward, and destructive actions last. Preserve model/reviewer/prompt choices, account state, and permissions.
- Acceptance: direct save/correction/delete across turns without cards; restart/reinstall-style reload from the same companion store; no competing current fact or expired record; no stale replay/reset resurrection; automatic list refresh with inline draft preservation; incognito absent from memory/profile/history/rollouts; existing browser/auth/attachments and reviewer isolation remain intact.
- Platform gate: retain Node 20+ runtime, per-user launch/registration, platform-aware paths, portable locking/replacement and no shell-based memory logic. Use Node 20/24 memory probes and real three-OS CI. Record actual native desktop manual validation separately.
- Privacy: no new Chrome permission, external service, telemetry, background daemon, or API key. Selected records reach the existing model provider. Removing saved memory does not erase existing provider/chat context. Disable/reset cancel stale work; Delete All Data removes the store.

### MVP release criterion

The MVP is ready for a private development beta when all P0 acceptance criteria pass, no critical/high security findings remain, authentication installation is documented, and the manager plus browser-validation specialist have verified the primary journey in Chrome.

Chrome Web Store submission is a separate, explicitly authorized post-MVP activity.

## 9. Testing strategy

- Unit tests: schemas, reducers/state machines, content sanitization, URL policy, permission policy, and action idempotency.
- Component tests: authentication states, composer, attachment preview, streaming transcript, approval cards, errors, and accessibility basics.
- Integration tests: side-panel/service-worker messaging, bridge reconnect, account-state changes, and tool execution policy.
- Browser tests: install unpacked extension, toolbar toggle, sign-in callback, chat stream, tab switching, page attachment, each allowed tab tool, confirmation rejection/approval, restart recovery, and logout.
- Security review: credential search in source/bundle/logs, origin enforcement, malformed-message fuzz cases, HTML/Markdown injection, protected-page handling, and permission diff.

## 10. Risks and mitigations

| Risk | Impact | Likelihood | Mitigation |
| --- | --- | --- | --- |
| No supported direct ChatGPT OAuth flow for a third-party extension | High | High | Make auth a Phase 0 gate; use a supported local Codex bridge; never scrape cookies/private endpoints. |
| Codex app-server interface changes | High | Medium | Isolate it behind a versioned bridge adapter, pin versions for MVP, and surface compatibility errors. |
| Native companion makes installation difficult | High | Medium | Keep packaging minimal, document it, measure onboarding success, and revisit when an official direct integration exists. |
| Broad tab/page access erodes trust | High | Medium | Use explicit attachments, `activeTab`, visible indicators, an allowlisted tool set, a clear permission-mode setting, activity previews, and Stop. |
| Prompt injection causes unsafe actions | High | High | Treat page/model content as untrusted; enforce code-side hard refusals, exact-origin grants, task budgets, and the selected confirmation mode independent of model instructions. |
| Service-worker suspension interrupts streaming | Medium | Medium | Keep streaming transport in the appropriate durable component and implement reconnect/resume semantics. |
| Scope expands into remote control/general automation | High | High | Enforce the supervised allowlist and require a PRD revision before adding remote, arbitrary, or unattended capabilities. |

## 11. Open questions

The public-release decisions approved on 2026-08-22 are: publish a public Chrome
Web Store listing, publish privacy and support material through GitHub Pages,
distribute a separate macOS native companion, and accept the new extension ID
assigned by the Store. Store submission remains gated on companion packaging,
complete data deletion, public disclosures/assets, Store-ID migration, and the
automated and manual Chrome validation matrix.

These remaining questions do not block Phase 0 but must be answered before the
public release is submitted:

1. What final publisher display name and visual identity should accompany the approved Browser Control product name?
2. Is a reviewer-owned eligible ChatGPT/Codex account sufficient for Store review, or is a dedicated policy-compliant reviewer credential required?
3. Which public regions should be excluded, if any, based on account availability or legal requirements?

## 12. Post-MVP roadmap

The following require a new or revised PRD and separate security review:

- Remote access from other agents or devices.
- Agent Bus task routing.
- Connectors for Calendar, Gmail, contacts, or other services.
- Remote or unattended browser plans initiated outside the active user task.
- Cross-device conversation sync.
- Additional Chromium platforms and other browser engines.
- Telemetry, billing, organization controls, and managed deployment.

Long-term, the product may become a user-governed bridge between Codex and the browser. That direction must preserve least privilege, explicit approvals, and clear visibility into what context and actions are available.

### Automated release delivery (approved November 2026)

The owner requested GitHub Release-triggered companion distribution and Chrome
Web Store submission to replace repeated manual uploads. This is maintainer CI,
not a model/browser tool. Stable published tags must match every package version,
be reachable from main, and pass all desktop compatibility jobs at the checked
commit. Publish the matching companion first; preserve immutable source assets;
submit through official Store API v2 with review required and automatic release
after approval. Reject conflicting pending submissions and unsafe Store states.
Acceptance: read-only setup check makes no writes; duplicate reruns do not replace
packages or resubmit; failed checks prevent publication; no credentials enter
bundles or logs. Privacy/security: no new extension permissions or user data;
short-lived Google federation plus a support-repository-only GitHub release token.
Setup and operational limits: [Automated releases](docs/AUTOMATED_RELEASES.md).
