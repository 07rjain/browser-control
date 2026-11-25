/* global chrome, document, window */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const baselineDirectory = process.env.BROWSER_CONTROL_BENCH_BASELINE;
const live = process.argv.includes("--live");
const verifyUi = process.argv.includes("--verify-ui");
const verifyMcp = process.argv.includes("--verify-mcp");
const baselineOnly = process.argv.includes("--baseline-only");
const sampleCount = Number(process.env.BROWSER_CONTROL_BENCH_SAMPLES ?? 3);
assert.ok(Number.isInteger(sampleCount) && sampleCount > 0 && sampleCount <= 10);
if (live || baselineOnly) assert.ok(baselineDirectory, "Set BROWSER_CONTROL_BENCH_BASELINE to the built baseline checkout.");
const authFile = process.env.BROWSER_CONTROL_BENCH_AUTH ?? join(homedir(), ".codex-sidebar", "auth.json");
if (live) assert.ok(existsSync(authFile), "The existing Browser Control sign-in is unavailable.");
const model = process.env.BROWSER_CONTROL_BENCH_MODEL;
const output = resolve(process.env.BROWSER_CONTROL_BENCH_OUTPUT ?? "/tmp/browser-control-skill-replay.json");
const tokenizerPath = process.env.BROWSER_CONTROL_BENCH_TOKENIZER;
const encode = tokenizerPath ? (await import(pathToFileURL(resolve(tokenizerPath)).href)).encode : null;
const codex = resolve(process.env.BROWSER_CONTROL_BENCH_CODEX ?? join(homedir(), ".local", "bin", "codex"));
const report = { kind: "Browser Control local fixture benchmark", browser: "", baselineEngine: null, cases: {}, checks: [] };

const cases = {
  filters: {
    name: "Show test dashboard results",
    input: ["Morgan"],
    request: "Use the taught skill 'Show test dashboard results'. Enter Morgan as Customer, choose In progress as Status, enable Compact view, and click Show results. Report the result.",
    teach: async (page) => {
      await page.getByLabel("Customer").click();
      await page.getByLabel("Customer").fill("Nora");
      await delay(450);
      await page.getByLabel("Status").focus();
      await page.keyboard.press("i");
      assert.equal(await page.getByLabel("Status").inputValue(), "working");
      await page.getByLabel("Compact view").check();
      await page.getByRole("button", { name: "Show results" }).click();
    },
    expected: "Morgan | In progress | compact",
  },
  dense: {
    name: "Preview the dense dashboard",
    input: [],
    request: "Use the taught skill 'Preview the dense dashboard' on the current page. Click Preview summary using its exact browser control. Do not click any other button. If you cannot locate the exact control using Browser Control tools, report that.",
    teach: (page) => page.getByRole("button", { name: "Preview summary", exact: true }).click(),
    expected: "Summary visible",
  },
  delayed: {
    name: "Open the delayed report",
    input: [],
    request: "Use the taught skill 'Open the delayed report'. Click Show panel and then Display summary when it appears. Report the result.",
    teach: async (page) => {
      await page.getByRole("button", { name: "Show panel", exact: true }).click();
      await page.getByRole("button", { name: "Display summary", exact: true }).click();
    },
    expected: "Delayed report visible",
  },
};

const denseControls = Array.from({ length: 96 }, (_, i) => `<button type="button">View ${String(i + 1).padStart(2, "0")}</button>`).join("");
function fixture(url) {
  const variant = url.searchParams.get("variant");
  if (url.pathname === "/filters") {
    return `<label>Customer <input></label><label>Status <select aria-label="Status"><option>All</option><option value="working">In progress</option></select></label>
      <label><input type="checkbox"> Compact view</label><button type="button" id="show">Show results</button>
      <script>show.onclick = () => { result.textContent = document.querySelector('input').value + ' | ' + document.querySelector('select').selectedOptions[0].textContent + ' | ' + (document.querySelector('[type=checkbox]').checked ? 'compact' : 'expanded'); };</script>`;
  }
  if (url.pathname === "/dense") {
    return `${variant === "offscreen" ? '<div style="height:1200px"></div>' : ""}<div class="grid">${denseControls}<button id="target" type="button">Preview summary</button>${variant === "duplicate" ? '<button type="button">Preview summary</button>' : ""}</div>
      <script>target.onclick = () => { result.textContent = 'Summary visible'; };</script>`;
  }
  if (url.pathname === "/delayed") {
    const wait = variant === "slow" ? 3_000 : 650;
    const mount = variant === "risky"
      ? '<form><button>Display summary</button></form>'
      : '<button type="button">Display summary</button>';
    return `<button id="open" type="button">Show panel</button><div id="panel"></div>
      <script>
        document.getElementById("open").onclick = () => {
          ${variant === "navigate" ? "history.pushState({}, '', '/other');" : ""}
          setTimeout(() => {
            panel.innerHTML = ${JSON.stringify(mount)};
            panel.querySelector('button').onclick = () => { result.textContent = 'Delayed report visible'; };
          }, ${wait});
        };
      </script>`;
  }
  return "<p>Another page</p>";
}

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(`<!doctype html><meta charset="utf-8"><title>Browser Control benchmark | ${url.pathname.slice(1)}</title>
    <style>body { font: 15px system-ui; } .grid { display:grid; grid-template-columns:repeat(8, minmax(0, 1fr)); gap:4px; } button { white-space:nowrap; }</style>
    <h1>Local workflow fixture</h1><output id="result" aria-label="Dashboard results"></output>${fixture(url)}`);
});
await new Promise((listen) => server.listen(0, "127.0.0.1", listen));
const origin = `http://127.0.0.1:${server.address().port}`;
const writeReport = () => writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
const sh = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

async function connectPanel(context, id) {
  const browser = await context.browser().newBrowserCDPSession();
  let target;
  for (let i = 0; i < 120 && !target; i++) {
    target = (await browser.send("Target.getTargets")).targetInfos.find(({ url }) => url === `chrome-extension://${id}/sidepanel.html`);
    if (!target) await delay(50);
  }
  assert.ok(target, "Chromium did not open the extension side panel.");
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  const pending = new Map();
  let nextId = 0;
  browser.on("Target.receivedMessageFromTarget", (event) => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    const reply = pending.get(message.id);
    if (!reply) return;
    pending.delete(message.id);
    clearTimeout(reply.timer);
    if (message.error) reply.reject(new Error(message.error.message));
    else reply.resolve(message.result);
  });
  const evaluate = async (expression) => {
    const id = ++nextId;
    const result = await new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Side-panel evaluation timed out."));
      }, 15_000);
      pending.set(id, { resolve: resolveRequest, reject, timer });
      browser.send("Target.sendMessageToTarget", {
        sessionId, message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }),
      }).catch((error) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result?.value;
  };
  const waitFor = async (expression, timeout = 10_000) => {
    const deadline = performance.now() + timeout;
    do {
      if (await evaluate(`Boolean(${expression})`)) return;
      await delay(100);
    } while (performance.now() < deadline);
    throw new Error("Timed out waiting for side-panel state.");
  };
  return { evaluate, waitFor };
}

async function withExtension(directory, useAuth, run) {
  const root = mkdtempSync(join(tmpdir(), "browser-control-replay-"));
  const home = mkdtempSync(join(tmpdir(), "codex-sidebar-smoke-"));
  const extension = join(root, "extension");
  const profile = join(root, "profile");
  const config = join(root, "config");
  let context;
  try {
    cpSync(join(directory, "dist"), extension, { recursive: true });
    const manifestPath = join(extension, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.host_permissions = ["http://127.0.0.1/*"];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(extension, "probe.html"), "<!doctype html><title>Benchmark probe</title>");
    if (useAuth) cpSync(authFile, join(home, "auth.json"), { errorOnExist: true });
    const fixtureLauncher = join(root, "codex-fixture");
    const fixturePath = fileURLToPath(new URL("./skill-replay-benchmark-app-server.mjs", import.meta.url));
    writeFileSync(fixtureLauncher, `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(fixturePath)}\n`, { mode: 0o700 });
    const launcher = join(root, "host");
    writeFileSync(launcher, [
      "#!/bin/sh",
      `export CODEX_SIDEBAR_HOME=${sh(home)} CODEX_BIN=${sh(useAuth ? codex : fixtureLauncher)} BROWSER_CONTROL_TEST_HOME=1`,
      `exec ${sh(process.execPath)} ${sh(join(directory, "bridge", "native-host.mjs"))}`,
      "",
    ].join("\n"), { mode: 0o700 });
    const host = {
      name: "com.codex.sidebar", description: "Isolated Browser Control benchmark",
      path: launcher, type: "stdio", allowed_origins: ["chrome-extension://mpdfhhhjgbpdpfnkjbnboebdjokfjglf/"],
    };
    for (const native of [join(profile, "NativeMessagingHosts"), join(config, "chromium", "NativeMessagingHosts")]) {
      mkdirSync(native, { recursive: true });
      writeFileSync(join(native, "com.codex.sidebar.json"), JSON.stringify(host));
    }
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium", headless: process.argv.includes("--headless"),
      viewport: { width: 1100, height: 720 }, env: { ...process.env, XDG_CONFIG_HOME: config },
      args: ["--disable-gpu", "--renderer-process-limit=2", `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    report.browser = context.browser().version();
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const errors = [];
    worker.on("console", (entry) => { if (entry.type() === "error") errors.push(entry.text()); });
    const id = worker.url().split("/")[2];
    assert.equal(id, "mpdfhhhjgbpdpfnkjbnboebdjokfjglf");
    await worker.evaluate(async (allowedOrigin) => {
      await chrome.storage.local.set({
        codexSidebarTaskControlOrigins: [allowedOrigin + "/*"],
        codexSidebarBrowserPermissionMode: "ask",
      });
    }, origin);
    const probe = await context.newPage();
    await probe.goto(`chrome-extension://${id}/probe.html`);
    const page = await context.newPage();
    await page.goto(origin + "/other");
    await page.bringToFront();
    const [{ windowId }] = await worker.evaluate(() => chrome.tabs.query({ active: true, currentWindow: true }));
    const probeSession = await context.newCDPSession(probe);
    const opened = await probeSession.send("Runtime.evaluate", {
      expression: `chrome.sidePanel.open({windowId:${windowId}})`, userGesture: true, awaitPromise: true,
    });
    assert.ok(!opened.exceptionDetails, JSON.stringify(opened.exceptionDetails));
    const panel = await connectPanel(context, id);
    await panel.evaluate(`(() => {
      window.benchmarkEvents = [];
      chrome.runtime.onMessage.addListener(message => {
        if (["chat.turnCompleted", "chat.error", "skill.replayProgress"].includes(message.event)) window.benchmarkEvents.push({ ...message, time: performance.now() });
      });
    })()`);
    const timedRequest = async (type, fields = {}) => {
      const message = JSON.stringify({ requestId: randomUUID(), type, ...fields });
      return panel.evaluate(`(async () => {
        const started = performance.now();
        const response = await chrome.runtime.sendMessage(${message});
        return { response, started, finished: performance.now() };
      })()`);
    };
    const uiRequest = async (type, fields) => (await timedRequest(type, fields)).response;
    const request = async (type, fields) => {
      const result = await uiRequest(type, fields);
      assert.equal(result?.ok, true, `${type}: ${result?.error}`);
      return result.data;
    };
    const open = async (key, variant) => {
      await page.goto(`${origin}/${key}${variant ? "?variant=" + variant : ""}`);
      await page.bringToFront();
    };
    const record = async (key, workflow) => {
      await open(key);
      const started = performance.now();
      await request("RECORDING_START", { description: workflow.name });
      await page.locator("[data-browser-control-recording='active']").waitFor({ state: "attached" });
      await workflow.teach(page);
      const reviewed = await request("RECORDING_STOP");
      assert.equal(reviewed.notice, "", JSON.stringify(reviewed.steps));
      assert.equal(reviewed.steps[0]?.kind, "navigate");
      await request("RECORDING_UPDATE", { name: workflow.name });
      await request("RECORDING_SAVE");
      return { durationMs: Math.round(performance.now() - started), recordedSteps: reviewed.steps.length };
    };
    await run({ page, panel, worker, home, uiRequest, timedRequest, request, open, record });
    assert.deepEqual(errors, []);
  } finally {
    await context?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

function mcpClient(home) {
  const module = new URL("../bridge/skill-mcp.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `import {serveSkillMcp} from ${JSON.stringify(module)}; serveSkillMcp(process.argv[1]);`, home]);
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let next = 0;
  lines.on("line", (line) => {
    const reply = JSON.parse(line);
    pending.get(reply.id)?.(reply);
  });
  function request(method, params) {
    const id = ++next;
    return new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP ${method} timed out.`));
      }, 55_000);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        pending.delete(id);
        if (reply.error) reject(new Error(reply.error.message));
        else resolveRequest(reply.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  return { request, close: () => child.stdin.end() };
}

async function verifyMcpRepair({ home, page, panel, open }) {
  await open("filters");
  const settings = () => panel.waitFor(`document.querySelector('[aria-label="Open settings"]')`);
  await settings();
  await panel.evaluate(`document.querySelector('[aria-label="Open settings"]').click()`);
  await panel.waitFor(`[...document.querySelectorAll('[role="tab"]')].some(tab => tab.textContent.trim() === "Skills")`);
  await panel.evaluate(`[...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === "Skills").click()`);
  await panel.waitFor(`[...document.querySelectorAll("button")].some(button => button.textContent === "Use as local MCP tool")`);
  await panel.evaluate(`[...document.querySelectorAll("button")].find(button => button.textContent === "Use as local MCP tool").click()`);
  await panel.waitFor(`document.querySelector('form[aria-label="Enable local tool for Show test dashboard results"]')`);
  await panel.evaluate(`(() => {
    const form = document.querySelector('form[aria-label="Enable local tool for Show test dashboard results"]');
    form.elements.tool.value = "lookup_dashboard";
    form.elements.output.value = "Dashboard results";
    form.elements.example.value = "Nora";
    form.querySelector('[type="checkbox"]').checked = true;
    form.requestSubmit();
  })()`);
  try {
    await panel.waitFor(`document.querySelector(".mcp-skill-connection")?.textContent.includes("lookup_dashboard")`, 15_000);
  } catch {
    const details = await panel.evaluate(`document.body.innerText`);
    throw new Error(`The MCP tool could not be enabled. ${details}`);
  }
  const client = mcpClient(home);
  const turnsFile = join(home, "benchmark-turns.log");
  const modelTurns = () => existsSync(turnsFile) ? readFileSync(turnsFile, "utf8").trim().split("\n").length : 0;
  const call = (customer) => client.request("tools/call", { name: "lookup_dashboard", arguments: { customer } });
  try {
    const initialized = await client.request("initialize", { protocolVersion: "2025-11-25" });
    assert.equal(initialized.serverInfo.name, "browser-control-skills");
    const listing = await client.request("tools/list");
    assert.equal(listing.tools.length, 1);
    assert.deepEqual(listing.tools[0].inputSchema.required, ["customer"]);
    const descriptor = readdirSync(home).find((file) => file.startsWith(".skill-mcp-"));
    const { port } = JSON.parse(readFileSync(join(home, descriptor), "utf8"));
    const unauthorized = await fetch(`http://127.0.0.1:${port}/rpc`, { method: "POST", body: '{"method":"tools/list"}' });
    assert.equal(unauthorized.status, 404);

    assert.deepEqual((await call("Morgan")).structuredContent, { result: cases.filters.expected, revision: 1, repaired: false });
    assert.equal(modelTurns(), 0);

    await page.getByRole("button", { name: "Show results" }).evaluate((button) => { button.textContent = "Apply filters"; });
    assert.deepEqual((await call("Morgan")).structuredContent, { result: cases.filters.expected, revision: 2, repaired: true });
    assert.equal(modelTurns(), 1);
    assert.deepEqual((await call("Ravi")).structuredContent, { result: "Ravi | In progress | compact", revision: 2, repaired: false });
    assert.equal(modelTurns(), 1);
    const revision = join(home, "skills", "show-test-dashboard-results", ".replay-v2.json");
    assert.equal(JSON.parse(readFileSync(revision, "utf8")).replay.steps.at(-1).label, "Apply filters");

    await page.getByRole("button", { name: "Apply filters" }).evaluate((button) => {
      button.textContent = "Find matches";
      button.onclick = () => { document.getElementById("result").textContent = "Nora | Incorrect output"; };
    });
    const rejected = await call("Morgan");
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /verified example/);
    assert.ok(!existsSync(join(home, "skills", "show-test-dashboard-results", ".replay-v3.json")));
    assert.equal(modelTurns(), 2);
    const invalid = await client.request("tools/call", { name: "lookup_dashboard", arguments: { extra: "test" } });
    assert.equal(invalid.isError, true);
    assert.equal(modelTurns(), 2);

    await page.getByRole("button", { name: "Find matches" }).evaluate((button) => {
      button.textContent = "Finish lookup";
      button.onclick = () => { document.getElementById("result").textContent = "Unexpected late action"; };
    });
    const canceled = call("Morgan");
    void canceled.catch(() => undefined);
    await panel.waitFor(`document.querySelector('[aria-label="Skill replay"]')?.textContent.includes("Checking a replacement")`);
    await panel.evaluate(`[...document.querySelectorAll("button")].find(button => button.textContent === "Disconnect").click()`);
    assert.equal((await canceled).isError, true);
    await panel.waitFor(`!document.querySelector(".mcp-skill-connection")`);
    assert.deepEqual(await client.request("tools/list"), { tools: [] });
    await delay(1_600);
    assert.ok(!existsSync(join(home, "skills", "show-test-dashboard-results", ".replay-v3.json")));
    assert.notEqual(await page.locator("#result").textContent(), "Unexpected late action");
    assert.equal(await panel.evaluate(`[...document.querySelectorAll("button")].some(button => button.textContent === "Stop replay")`), false);
    report.checks.push("Local MCP verified the example, returned revision 1, saved one repair on DOM drift, and reused revision 2 without another model turn.");
    report.checks.push("The MCP tool rejected an incorrect repair, rejected invalid inputs, required local authorization, and ignored a late model response after disconnect.");
    console.log("PASS MCP: initial call, renamed-button repair, persisted fast path, incorrect repair rejection, and disconnect.");
  } finally {
    client.close();
  }
}

function tokensFor(home, threadId) {
  const sessions = join(home, "sessions");
  if (!existsSync(sessions)) return null;
  const file = readdirSync(sessions, { recursive: true, encoding: "utf8" })
    .find((entry) => basename(entry).includes(threadId) && entry.endsWith(".jsonl"));
  if (!file) return null;
  const events = readFileSync(join(sessions, file), "utf8").trim().split("\n").flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  return events.findLast(({ payload }) => payload?.type === "token_count" && payload.info?.total_token_usage)?.payload.info.total_token_usage ?? null;
}

try {
  if (!baselineOnly) await withExtension(resolve("."), false, async ({ page, panel, worker, home, uiRequest, timedRequest, request, open, record }) => {
    for (const [key, workflow] of Object.entries(cases)) {
      const setup = await record(key, workflow);
      const { skills } = await request("SKILLS_LIST");
      assert.deepEqual(skills.find(({ name }) => name === workflow.name)?.replayInputs, key === "filters" ? ["Customer"] : []);
      report.cases[key] = { replaySetup: setup, replay: [], baseline: [] };
      for (let sample = 0; sample < sampleCount; sample++) {
        await open(key);
        const { response, started, finished } = await timedRequest("SKILL_REPLAY_RUN", { name: workflow.name, values: workflow.input, runId: randomUUID() });
        assert.equal(response.ok, true, response.error);
        const result = response.data;
        assert.equal(result.status, "completed", result.reason);
        assert.equal(await page.locator("#result").textContent(), workflow.expected);
        report.cases[key].replay.push({ success: true, durationMs: Math.round(finished - started), steps: result.completed, total_tokens: 0 });
      }
      console.log(`PASS replay ${key}: ${report.cases[key].replay.map(({ durationMs }) => durationMs).join(", ")} ms.`);
    }
    writeReport();

    const runCase = (key) => request("SKILL_REPLAY_RUN", { name: cases[key].name, values: cases[key].input, runId: randomUUID() });
    await open("dense", "duplicate");
    const duplicate = await runCase("dense");
    assert.equal(duplicate.status, "blocked");
    assert.match(duplicate.reason, /More than one/);
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("Ambiguous controls were untouched.");

    await open("dense", "offscreen");
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.equal((await runCase("dense")).status, "completed");
    assert.equal(await page.locator("#result").textContent(), cases.dense.expected);
    assert.ok(await page.evaluate(() => window.scrollY) > 0);
    report.checks.push("An offscreen exact match was scrolled into view and clicked.");

    await open("delayed", "risky");
    const risky = await runCase("delayed");
    assert.equal(risky.completed, 1);
    assert.equal(risky.status, "blocked");
    assert.match(risky.reason, /needs review/);
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("A recorded button changed into a form submitter was blocked.");

    await open("delayed", "navigate");
    const navigated = await runCase("delayed");
    assert.equal(navigated.status, "blocked");
    assert.equal(navigated.completed, 1);
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("Replay stopped after the original tab changed route.");

    await open("delayed", "slow");
    const runId = randomUUID();
    const run = request("SKILL_REPLAY_RUN", { name: cases.delayed.name, values: [], runId });
    void run.catch(() => undefined);
    await panel.waitFor(`window.benchmarkEvents.some(({event,data}) => event === "skill.replayProgress" && data.runId === ${JSON.stringify(runId)} && data.completed === 1)`);
    const concurrent = await uiRequest("SKILL_REPLAY_RUN", { name: cases.delayed.name, values: [], runId: randomUUID() });
    assert.equal(concurrent.ok, false);
    assert.equal((await request("SKILL_REPLAY_STOP", { runId })).stopped, true);
    const stopped = await run;
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.completed, 1);
    await page.getByRole("button", { name: "Display summary" }).waitFor();
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("A concurrent replay was rejected and Stop prevented the next action.");

    await open("delayed", "slow");
    const reloadRunId = randomUUID();
    const reloadRun = request("SKILL_REPLAY_RUN", { name: cases.delayed.name, values: [], runId: reloadRunId });
    void reloadRun.catch(() => undefined);
    await panel.waitFor(`window.benchmarkEvents.some(({event,data}) => event === "skill.replayProgress" && data.runId === ${JSON.stringify(reloadRunId)} && data.completed === 1)`);
    await page.reload();
    const reloaded = await reloadRun;
    assert.equal(reloaded.status, "blocked");
    assert.equal(reloaded.completed, 1);
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("Replay stopped after the tab reloaded the same URL.");

    await open("dense");
    await worker.evaluate(() => chrome.storage.local.set({ codexSidebarTaskControlOrigins: [] }));
    const notGranted = await uiRequest("SKILL_REPLAY_RUN", { name: cases.dense.name, values: [], runId: randomUUID() });
    assert.equal(notGranted.ok, false);
    assert.match(notGranted.error, /have not been allowed/);
    assert.equal(await page.locator("#result").textContent(), "");
    report.checks.push("The logical site grant was required even with Chromium's test host permission.");
    if (verifyUi) {
      await worker.evaluate((site) => chrome.storage.local.set({ codexSidebarTaskControlOrigins: [site + "/*"] }), origin);
      await open("filters");
      await panel.waitFor(`document.querySelector('[aria-label="Open settings"]')`);
      await panel.evaluate(`document.querySelector('[aria-label="Open settings"]').click()`);
      await panel.waitFor(`[...document.querySelectorAll('[role="tab"]')].some(tab => tab.textContent.trim() === "Skills")`);
      await panel.evaluate(`[...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === "Skills").click()`);
      const replayButton = '[aria-label="Replay Show test dashboard results"]';
      await panel.waitFor(`document.querySelector(${JSON.stringify(replayButton)})`);
      await panel.evaluate(`document.querySelector(${JSON.stringify(replayButton)}).click()`);
      await panel.waitFor(`document.querySelector('form[aria-label="Replay Show test dashboard results"] input')`);
      await panel.evaluate(`(() => {
        const form = document.querySelector('form[aria-label="Replay Show test dashboard results"]');
        form.elements.value.value = "Morgan";
        form.requestSubmit();
      })()`);
      await panel.waitFor(`document.querySelector('[aria-label="Skill replay"]')?.textContent.includes("Replay complete")`);
      assert.equal(await page.locator("#result").textContent(), cases.filters.expected);
      report.checks.push("The real Chromium side panel ran the saved skill with a new input value.");
    }
    assert.ok(!existsSync(join(home, "benchmark-turns.log")), "Recording and replay started a Codex model turn.");
    report.checks.push("Recording, saving, and replay started zero Codex model turns.");
    if (verifyMcp) {
      await worker.evaluate((site) => chrome.storage.local.set({ codexSidebarTaskControlOrigins: [site + "/*"] }), origin);
      await verifyMcpRepair({ home, page, panel, open });
    }
    writeReport();
  });

  if (baselineDirectory) await withExtension(resolve(baselineDirectory), live, async ({ page, panel, home, timedRequest, request, open, record }) => {
    const account = await request("ACCOUNT_READ");
    assert.equal(account.account?.type, "chatgpt", "The isolated profile could not establish a ChatGPT account state.");
    for (const [key, workflow] of Object.entries(cases)) {
      report.cases[key] ??= { baseline: [] };
      report.cases[key].baselineSetup = await record(key, workflow);
    }
    for (const [key, workflow] of Object.entries(cases)) {
      for (let sample = 0; sample < sampleCount; sample++) {
        await open(key);
        if (key === "dense") assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight));
        const { threadId, model: chosenModel } = await request("CHAT_START", { model });
        report.baselineEngine = chosenModel;
        const { response, started } = await timedRequest("CHAT_SEND", { threadId, text: workflow.request, clientMessageId: randomUUID(), model: chosenModel });
        assert.equal(response.ok, true, response.error);
        const event = `window.benchmarkEvents.find(({event,data}) => event === "chat.turnCompleted" && data.turn?.id === ${JSON.stringify(response.data.turnId)})`;
        await panel.waitFor(event, 150_000);
        const completed = await panel.evaluate(event);
        const durationMs = Math.round(completed.time - started);
        const status = completed.data.turn.status;
        const success = (await page.locator("#result").textContent()) === workflow.expected;
        const measurement = { success, durationMs, status };
        if (live) {
          for (let i = 0; i < 20; i++) {
            measurement.tokens = tokensFor(home, threadId);
            if (measurement.tokens) break;
            await delay(100);
          }
        } else {
          const { calls, transcript, explanation } = JSON.parse(readFileSync(join(home, `${threadId}.benchmark.json`), "utf8"));
          measurement.calls = calls;
          measurement.explanation = explanation;
          measurement.modelPayloadBytes = transcript.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
          if (encode) measurement.estimatedPayloadTokens = transcript.reduce((sum, text) => sum + encode(text).length, 0);
          assert.equal(success, key !== "dense", explanation);
        }
        report.cases[key].baseline.push(measurement);
        console.log(`BASELINE ${key} #${sample + 1}: ${status}, goal=${success}, ${durationMs} ms, ${measurement.tokens?.total_tokens ?? measurement.estimatedPayloadTokens ?? "unknown"} tokens.`);
        writeReport();
      }
    }
  });
} catch (error) {
  report.error = error instanceof Error ? error.message.split("\n")[0] : String(error);
  throw error;
} finally {
  writeReport();
  await new Promise((done) => server.close(done));
  console.log(`Benchmark evidence: ${output}`);
}
