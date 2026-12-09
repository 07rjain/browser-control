import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { encodeNativeMessage, LengthPrefixedJsonDecoder } from "../bridge/protocol.mjs";
import { stopProbeProcess } from "../bridge/probe-process.mjs";
import { createReviewerCompatibilityCheck } from "../bridge/reviewer-compatibility.mjs";

it("qualifies an unlisted CLI once per instance and retries a failed probe only on request", async () => {
  const invocation = { command: "codex", args: ["app-server", "--stdio"] };
  const probe = vi.fn().mockRejectedValueOnce(new Error("Failed isolation check")).mockResolvedValue(undefined);
  const check = createReviewerCompatibilityCheck(invocation, probe);
  const userAgent = "fixture/0.172.0";
  await expect(check("fixture/0.169.0")).resolves.toMatchObject({ available: true });
  expect(probe).not.toHaveBeenCalled();
  const pending = check(userAgent);
  expect(check(userAgent)).toBe(pending);
  await expect(pending).resolves.toMatchObject({ available: false, reason: expect.stringContaining("0.172.0") });
  expect(check(userAgent)).toBe(pending);
  const retry = check(userAgent, { retry: true });
  await expect(retry).resolves.toMatchObject({ available: true, codexVersion: "0.172.0" });
  expect(check(userAgent, { retry: true })).toBe(retry);
  expect(check(userAgent, { model: "gpt-6.1-sol" })).toBe(retry);
  await expect(check(userAgent, { model: "gpt-6-astra" })).resolves.toMatchObject({ available: true });
  expect(probe).toHaveBeenCalledTimes(3);
  expect(probe).toHaveBeenLastCalledWith(undefined, { invocation, expectedVersion: "0.172.0", reviewModels: ["gpt-6-astra"] });
});

it("falls back for a live action while an unlisted CLI is being checked", async () => {
  let complete;
  const probe = vi.fn(() => new Promise((resolve) => { complete = resolve; }));
  const check = createReviewerCompatibilityCheck({ command: "codex" }, probe);
  const userAgent = "fixture/0.172.0";
  await expect(check(userAgent, { wait: false })).resolves.toMatchObject({
    available: false, reason: expect.stringContaining("still running"),
  });
  complete();
  await check(userAgent);
  await expect(check(userAgent, { wait: false })).resolves.toMatchObject({ available: true });
  expect(probe).toHaveBeenCalledOnce();
});

it.each([
  ["0.162.1", true], ["0.164.0", true], ["0.165.0", true], ["0.169.0", true],
  ["0.161.0", false], ["0.166.0", false], ["0.170.0", false], ["unknown", false],
])("reports reviewer compatibility for CLI %s without account inference and preserves action binding", async (version, available) => {
  const home = mkdtempSync(join(tmpdir(), "codex-sidebar-smoke-review-capability-"));
  const privateFixture = "Authorization: Bearer synthetic-payload";
  writeFileSync(join(home, "codex.mjs"), `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", line => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  let result = {};
  if (message.method === "initialize") result = { userAgent: "fixture/${version}" };
  if (message.method === "skills/list") {
    const privateFixture = ${JSON.stringify(privateFixture)};
    process.stderr.write(privateFixture + "\\n");
    process.stdout.write(JSON.stringify({ id: message.id, error: { message: privateFixture } }) + "\\n");
    return;
  }
  if (message.method === "thread/start") result = { thread: { id: "parent" }, model: "fixture" };
  if (message.method === "turn/start") throw new Error("Capability checking must not start inference");
  process.stdout.write(JSON.stringify({ id: message.id, result }) + "\\n");
});`);
  writeFileSync(join(home, "codex.cmd"), '"%~dp0codex.mjs" %*\r\n');
  const child = spawn(process.execPath, [fileURLToPath(new URL("../bridge/native-host.mjs", import.meta.url))], {
    env: { ...process.env, BROWSER_CONTROL_TEST_HOME: "1", CODEX_SIDEBAR_HOME: home, CODEX_BIN: join(home, "codex.cmd") }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const decoder = new LengthPrefixedJsonDecoder(), pending = new Map();
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); });
  child.stdout.on("data", chunk => { for (const message of decoder.push(chunk)) if (message.type === "response") { pending.get(message.id)?.(message); pending.delete(message.id); } });
  function request(method, params, id = randomUUID()) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`Timed out: ${method}`)), 4000);
      pending.set(id, message => { clearTimeout(timer); if (message.ok) done(message.data); else fail(new Error(message.error)); });
      child.stdin.write(encodeNativeMessage({ type: "request", id, method, params }));
    });
  }
  try {
    const capability = await request("approval.capabilities");
    expect(capability.available).toBe(available);
    expect(capability.companionVersion).toBe(JSON.parse(readFileSync(new URL("../bridge/version.json", import.meta.url), "utf8")).version);
    expect(capability.verifiedCodexVersions).toContain("0.169.0");
    if (!available) expect(capability.reason).toContain(version === "unknown" ? "could not identify" : version);
    const chatRequestId = randomUUID();
    await request("chat.start", {}, chatRequestId);
    await vi.waitFor(() => expect(stderr).toContain(`requestId=${chatRequestId} SKILL_LIST_UNAVAILABLE`));
    expect(stderr).not.toContain(privateFixture);
    await expect(request("approval.reviewConfigured", { configurationVersion: 2, systemPrompt: "Review this action.", parentThreadId: "parent", parentTurnId: "turn", parentCallId: "not-pending" })).rejects.toThrow(/no longer pending/);
  } finally {
    await stopProbeProcess(child);
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});
