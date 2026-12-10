import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeNativeMessage, LengthPrefixedJsonDecoder } from "../bridge/protocol.mjs";
import { LEGACY_THREAD_ERROR } from "../bridge/restricted-threads.mjs";
import { stopProbeProcess } from "../bridge/probe-process.mjs";
import { APP_SERVER_ARGS, codexInvocation } from "../bridge/codex-launch.mjs";
import { defaultProbeConcurrency, probeCodexTools, probeCodexImageInput, probeCodexReviewerTools, runWithConcurrency } from "./probe-codex-tools.mjs";

import { probeReviewerConcurrency } from "../bridge/reviewer-compatibility.mjs";
import { probeChatSettings } from "./probe-chat-settings.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporaryHome = mkdtempSync(join(tmpdir(), "codex-sidebar-smoke-"));
const codexBinary = process.env.CODEX_BIN || "codex";
const invocation = codexInvocation({ env: { ...process.env, CODEX_BIN: codexBinary } });
const prefix = invocation.args.slice(0, -APP_SERVER_ARGS.length);
const version = execFileSync(invocation.command, [...prefix, "--version"], {
  env: { ...process.env, CODEX_HOME: temporaryHome }, encoding: "utf8", timeout: 15_000, windowsHide: true,
}).trim();
process.stdout.write(`Bridge probe uses ${JSON.stringify(invocation)}; ${version}\n`);
const unsafeHost = spawn(process.execPath, [join(repositoryRoot, "bridge", "native-host.mjs")], {
  env: {
    ...process.env,
    BROWSER_CONTROL_TEST_HOME: "1",
    CODEX_BIN: codexBinary,
    CODEX_SIDEBAR_HOME: homedir(),
  },
  stdio: ["ignore", "ignore", "pipe"],
});
let unsafeError = "";
unsafeHost.stderr.on("data", (chunk) => {
  unsafeError += chunk.toString("utf8");
});
const unsafeExitCode = await new Promise((resolveExit, rejectExit) => {
  const timeout = setTimeout(() => {
    unsafeHost.kill("SIGKILL");
    rejectExit(new Error("Unsafe data-root smoke test did not exit."));
  }, 3_000);
  unsafeHost.once("exit", (code) => {
    clearTimeout(timeout);
    resolveExit(code);
  });
});
if (unsafeExitCode === 0 || !unsafeError.includes("untrusted Browser Control data directory")) {
  throw new Error("Native host did not reject an unsafe data root.");
}
const host = spawn(process.execPath, [join(repositoryRoot, "bridge", "native-host.mjs")], {
  env: {
    ...process.env,
    BROWSER_CONTROL_TEST_HOME: "1",
    CODEX_BIN: codexBinary,
    CODEX_SIDEBAR_HOME: temporaryHome,
  },
  stdio: ["pipe", "pipe", "pipe"],
});
const decoder = new LengthPrefixedJsonDecoder();
const pending = new Map();
host.stderr.resume();
host.stdout.on("data", (chunk) => {
  for (const message of decoder.push(chunk)) {
    if (message.type !== "response") continue;
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    if (message.ok) request.resolve(message.data);
    else request.reject(message.error === LEGACY_THREAD_ERROR ? LEGACY_THREAD_ERROR : "The companion rejected the request.");
  }
});

function request(method, params) {
  const id = crypto.randomUUID();
  host.stdin.write(encodeNativeMessage({ type: "request", id, method, params }));
  return new Promise((resolveRequest, rejectRequest) => {
    const requestError = (reason) => new Error(`[requestId=${id}] ${method}: ${reason}`);
    const timeout = setTimeout(() => {
      pending.delete(id);
      rejectRequest(requestError("The companion did not respond in time."));
    }, 15_000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timeout);
        resolveRequest(value);
      },
      reject: (reason) => {
        clearTimeout(timeout);
        rejectRequest(requestError(reason));
      },
    });
  });
}

try {
  const status = await request("bridge.status");
  const reviewerCapabilities = await request("approval.capabilities");
  if (reviewerCapabilities.version !== 2 || typeof reviewerCapabilities.available !== "boolean") throw new Error("Invalid reviewer capabilities.");
  const account = await request("account.read");
  const catalog = await request("models.list");
  if (status.connected !== true) throw new Error("Bridge did not report a connected state.");
  if (account.account !== null) throw new Error("Isolated smoke-test home unexpectedly contained an account.");
  if (!Array.isArray(catalog.models) || catalog.models.some((model) => !model.id || !model.name)) {
    throw new Error("Codex returned an invalid model catalog.");
  }
  // Exercise the larger document through Chrome's length-prefixed transport,
  // including multibyte text, without using the user's home or a model request.
  const skillHeader = "---\nname: Long recording\ndescription: Native transport limit probe.\n---\n";
  const skillDocument = skillHeader + "界".repeat(240_000 - skillHeader.length);
  const savedSkill = await request("skills.save", { markdown: skillDocument });
  if (savedSkill.name !== "Long recording" || readFileSync(join(temporaryHome, "skills", "long-recording", "SKILL.md"), "utf8") !== skillDocument) {
    throw new Error("Native transport did not save the complete 240,000-character skill.");
  }
  process.stdout.write("240,000-character skill native-transport probe passed.\n");
  if (process.env.LIVE_BROWSER_LOGIN === "1") {
    const login = await request("auth.login");
    if (login.type !== "chatgpt") throw new Error("Unexpected browser-login response type.");
    if (!["auth.openai.com", "chatgpt.com"].includes(new URL(login.authUrl).hostname)) {
      throw new Error("Browser login returned an unexpected authorization origin.");
    }
    if (!login.loginId) throw new Error("Browser login omitted its login ID.");
    await request("auth.cancel", { loginId: login.loginId });
    process.stdout.write("Browser-login start/cancel smoke test passed.\n");
  }
  const deletionMarker = join(temporaryHome, "must-be-deleted.txt");
  writeFileSync(deletionMarker, "delete me\n");
  const deletion = await request("data.deleteAll");
  if (deletion.deleted !== true) throw new Error("Native data deletion did not report success.");
  if (existsSync(deletionMarker)) throw new Error("Native data deletion retained a seeded marker.");
  if (!existsSync(join(temporaryHome, ".browser-control-data-root"))) {
    throw new Error("Native data deletion did not recreate its ownership marker.");
  }
  if (!existsSync(join(temporaryHome, "workspace"))) {
    throw new Error("Native data deletion did not recreate its isolated workspace.");
  }
  const accountAfterDeletion = await request("account.read");
  if (accountAfterDeletion.account !== null) throw new Error("Deleted native data retained an account.");
  const legacyThreadId = "00000000-0000-4000-8000-000000000000";
  for (const [method, params] of [
    ["chat.resume", { threadId: legacyThreadId }],
    ["chat.fork", { threadId: legacyThreadId, lastTurnId: "turn-legacy" }],
    ["chat.send", { threadId: legacyThreadId, text: "hello", clientMessageId: "message-legacy" }],
  ]) {
    const refusal = await request(method, params).then(() => null, (error) => error.message);
    if (!refusal?.endsWith(LEGACY_THREAD_ERROR)) throw new Error(`${method} did not refuse an unrestricted thread. ${refusal ?? ""}`);
  }
  const started = await request("chat.start", {});
  const registry = JSON.parse(readFileSync(join(temporaryHome, "restricted-threads.json"), "utf8"));
  if (!registry.threadIds.includes(started.threadId)) throw new Error("chat.start did not record its restricted thread.");
  await request("chat.resume", { threadId: started.threadId }).catch((error) => {
    if (error.message.endsWith(LEGACY_THREAD_ERROR)) throw error;
  });
  process.stdout.write("Native bridge smoke test passed (isolated, signed-out account).\n");
  await stopProbeProcess(host);
  const reviewerModels = ["gpt-6-luna", "gpt-6.1-sol", "gpt-6-astra", "probe-unknown-model"];
  const isolatedProbes = [
    () => probeChatSettings(codexBinary),
    ...reviewerModels.map((model) => () => probeCodexReviewerTools(codexBinary, model)),
    () => probeReviewerConcurrency(codexBinary),
    () => probeCodexTools(codexBinary),
    () => probeCodexImageInput(codexBinary),
  ];
  const [chatSettings, ...rest] = await runWithConcurrency(isolatedProbes, defaultProbeConcurrency(), (run) => run());
  const toolResults = rest[reviewerModels.length + 1];
  process.stdout.write(`Main chat prompt probe: ${JSON.stringify(chatSettings)}\n`);
  process.stdout.write("Reviewer isolation and concurrent structured-output probes passed.\n");
  for (const result of toolResults) {
    process.stdout.write(`Codex tools for ${result.label}: ${result.names.join(", ")}\n`);
  }
  process.stdout.write("Codex local-image input passed with built-in image and shell tools disabled.\n");
} finally {
  await stopProbeProcess(host);
  rmSync(temporaryHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
