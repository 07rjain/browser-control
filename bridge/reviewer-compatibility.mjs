import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { stopProbeProcess } from "./probe-process.mjs";
import { codexInvocation } from "./codex-launch.mjs";
import { CODEX_THREAD_RESTRICTIONS, JsonLineDecoder } from "./protocol.mjs";
import { streamResponse } from "./probe-responses.mjs";
import { codexVersionFromUserAgent, createApprovalReviewer, reviewerCapabilities, REVIEW_MODEL } from "./approval-reviewer.mjs";

const defaultReviewModels = [REVIEW_MODEL, "gpt-6.1-sol"];

export function createReviewerCompatibilityCheck(invocation, probe = probeReviewerConcurrency) {
  const checks = new Map();
  return (userAgent, { retry = false, model = REVIEW_MODEL, wait = true } = {}) => {
    const capabilities = reviewerCapabilities(userAgent);
    if (capabilities.available || capabilities.codexVersion === "unknown") return Promise.resolve(capabilities);
    const reviewModels = defaultReviewModels.includes(model) ? defaultReviewModels : [model];
    const version = capabilities.codexVersion;
    const key = JSON.stringify([version, ...reviewModels]);
    let check = checks.get(key);
    if (!check || (retry && check.result?.available === false)) {
      const entry = {};
      entry.promise = probe(undefined, { invocation, expectedVersion: version, reviewModels })
        .then(() => ({ ...capabilities, available: true }))
        .catch(() => ({ ...capabilities, reason: `Auto review could not verify Codex CLI ${version} in its local compatibility check. Actions that need approval will ask you. Use Check support again to retry.` }))
        .then((result) => { entry.result = result; return result; });
      checks.set(key, entry);
      check = entry;
    }
    if (wait) return check.promise;
    // A live approval should fall back immediately while the synthetic check
    // runs. Never hold evidence and start a review after the user may cancel.
    return Promise.resolve(check.result ?? { ...capabilities, reason: "The local Auto review compatibility check is still running." });
  };
}

export async function probeReviewerConcurrency(codexBinary = "codex", {
  invocation = codexInvocation({ env: { ...process.env, CODEX_BIN: codexBinary } }),
  expectedVersion,
  reviewModels = defaultReviewModels,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "browser-control-reviewer-probe-"));
  const workspace = join(home, "workspace"); mkdirSync(workspace);
  const bodies = [];
  const providerPath = `/${randomUUID()}/v1`;
  let parentCalled = false;
  const provider = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== `${providerPath}/responses`) {
      response.writeHead(404).end();
      return;
    }
    let raw = "";
    request.on("error", () => response.destroy());
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 256_000) request.destroy();
    });
    request.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
        if (!body || typeof body.model !== "string" || !Array.isArray(body.input)) throw new Error("Unexpected probe request.");
      } catch {
        response.writeHead(400).end();
        return;
      }
      bodies.push(body);
      const review = body.text?.format?.type === "json_schema";
      if (!review && !parentCalled) {
        parentCalled = true;
        streamResponse(response, { id: "fc_parent", type: "function_call", namespace: "tabs", name: "list", call_id: "call_parent", arguments: "{}" }, body.model);
      } else {
        const text = review ? JSON.stringify({ decision: "approve", risk: "low", matchesUserRequest: true, missingContext: false, reasonCode: "requested_benign_search", reason: "Matches the public search request." }) : "Parent complete.";
        streamResponse(response, { id: `msg_${randomUUID()}`, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }, body.model);
      }
    });
  });
  await new Promise((resolve, reject) => { provider.once("error", reject); provider.listen(0, "127.0.0.1", resolve); });
  writeFileSync(join(home, "config.toml"), `model = "gpt-6.1-sol"\nmodel_provider = "probe"\n[model_providers.probe]\nname = "probe"\nbase_url = "http://127.0.0.1:${provider.address().port}${providerPath}"\nwire_api = "responses"\nsupports_websockets = false\nrequires_openai_auth = false\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  // The probe runs separately from the signed-in CLI with only synthetic
  // prompts and a loopback provider. Keep credentials and user config out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|systemroot|windir|comspec|systemdrive|lang|lc_all)$/i.test(key)));
  const child = spawn(invocation.command, invocation.args, {
    cwd: workspace,
    env: {
      ...env, CODEX_HOME: home, APPDATA: home, LOCALAPPDATA: home,
      XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home,
    },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  child.stderr.resume();
  let rejectProbe;
  const failed = new Promise((_resolve, reject) => { rejectProbe = reject; });
  const timeout = setTimeout(() => rejectProbe(new Error("Reviewer compatibility check timed out.")), 12_000);
  child.once("error", rejectProbe);
  child.stdin.on("error", rejectProbe);
  child.once("close", () => rejectProbe(new Error("Codex stopped during the reviewer compatibility check.")));
  const pending = new Map(); const decoder = new JsonLineDecoder(); let next = 1;
  let parentTool; let resolveTool;
  const toolReady = new Promise((resolve) => { resolveTool = resolve; });
  let resolveParent; const parentFinished = new Promise((resolve) => { resolveParent = resolve; });
  const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject, method });
    write({ id, method, params });
  });
  const reviewer = createApprovalReviewer({ request, workspace });
  const reviewNotifications = [];
  const mainNotifications = [];
  child.stdout.on("data", (chunk) => {
    try {
      for (const message of decoder.push(chunk)) {
        if (message.id !== undefined && !message.method) {
          const waiter = pending.get(message.id); pending.delete(message.id);
          if (!waiter) continue;
          if (message.error) waiter.reject(new Error(`[requestId=${message.id}] Codex rejected ${waiter.method} during the reviewer probe.`));
          else waiter.resolve(message.result);
          continue;
        }
        const reviewed = reviewer.handle(message);
        if (reviewed) {
          if (reviewed.reject) throw new Error("The probe reviewer attempted a tool call.");
          reviewNotifications.push(message.method);
          continue;
        }
        if (message.method === "item/tool/call") { parentTool = message; resolveTool(); }
        else { mainNotifications.push(message); if (message.method === "turn/completed") resolveParent(message); }
      }
    } catch (error) {
      rejectProbe(error);
    }
  });
  async function run() {
    const info = await request("initialize", { clientInfo: { name: "browser-control-reviewer-probe", version: "0" }, capabilities: { experimentalApi: true, requestAttestation: false } });
    if (expectedVersion && codexVersionFromUserAgent(info.userAgent) !== expectedVersion) throw new Error("The probe CLI differs from the connected CLI.");
    write({ method: "initialized", params: {} });
    const started = await request("thread/start", { cwd: workspace, runtimeWorkspaceRoots: [workspace], ...CODEX_THREAD_RESTRICTIONS, ephemeral: true, model: "gpt-6.1-sol", approvalPolicy: "never", sandbox: "read-only", baseInstructions: "Use tabs.list once.", dynamicTools: [{ type: "namespace", name: "tabs", description: "Probe only", tools: [{ type: "function", name: "list", description: "List test tabs", inputSchema: { type: "object", properties: {}, additionalProperties: false } }] }] });
    const parent = await request("turn/start", { threadId: started.thread.id, input: [{ type: "text", text: "List test tabs.", text_elements: [] }] });
    await toolReady;
    const customPrompt = "Review only explicit benign search actions. Ask the user for everything else. CUSTOM_REVIEWER_PROMPT_PROBE.";
    for (const model of reviewModels) {
      const reviewId = randomUUID();
      const result = await reviewer.review({ reviewId, parentThreadId: started.thread.id, parentTurnId: parent.turn.id, model, systemPrompt: customPrompt, evidence: { policyVersion: 1, category: "search", userInstruction: "Search for browser control", action: { namespace: "page", tool: "submit", arguments: {} }, page: { tabId: 1, origin: "https://example.com" }, untrustedTarget: { label: "Search", value: "browser control" } } });
      if (result.decision !== "approve") throw new Error(`[requestId=${reviewId}] Concurrent review did not return the expected decision.`);
      const body = bodies.filter((entry) => entry.text?.format?.type === "json_schema").at(-1);
      if (!body || body.model !== model || (body.tools ?? []).length || !JSON.stringify(body).includes(customPrompt)) throw new Error("Reviewer model/prompt/structured-output/tool isolation failed.");
      if (mainNotifications.some((m) => m.method === "turn/completed")) throw new Error("Review completed the parent turn before its tool response.");
    }
    write({ id: parentTool.id, result: { success: true, contentItems: [{ type: "inputText", text: "Probe tool result; no browser action executed." }] } });
    const finished = await parentFinished;
    if (finished.params.turn.status !== "completed") throw new Error("Parent did not complete.");
    if (!reviewNotifications.includes("turn/completed") || bodies.some((body) => body.model !== "gpt-6.1-sol" && !reviewModels.includes(body.model))) throw new Error("Model or notification routing changed.");
    const countRollouts = (path) => { try { return readdirSync(path, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? countRollouts(join(path, entry.name)) : entry.name.endsWith(".jsonl") ? 1 : 0), 0); } catch { return 0; } };
    if (countRollouts(join(home, "sessions"))) throw new Error("Ephemeral reviews wrote a rollout.");
    return { version: info.userAgent, structuredOutput: true, concurrent: true, tools: [], ephemeral: true, models: reviewModels, customPrompt: true };
  }
  try {
    return await Promise.race([run(), failed]);
  } finally {
    clearTimeout(timeout);
    reviewer.close();
    for (const waiter of pending.values()) waiter.reject(new Error("Probe finished.")); pending.clear();
    try {
      await stopProbeProcess(child);
    } finally {
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
      rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }
}
