import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { encodeNativeMessage, LengthPrefixedJsonDecoder } from "../bridge/protocol.mjs";
import { chromeLikePath, companionLayout } from "./host-paths.mjs";
import { stopProbeProcess } from "../bridge/probe-process.mjs";

const launcher = companionLayout(process.platform, homedir(), process.env, "0.0.0").launcherPath;
const host = spawn(launcher, [], {
  env: {
    HOME: homedir(),
    USERPROFILE: homedir(),
    PATH: chromeLikePath(process.platform),
    TMPDIR: tmpdir(),
    TEMP: process.env.TEMP,
    SystemRoot: process.env.SystemRoot,
  },
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
const decoder = new LengthPrefixedJsonDecoder();
const pending = new Map();
let hostError;

function fail(error) {
  hostError ??= error;
  for (const handler of pending.values()) handler.reject(hostError);
  pending.clear();
}

host.once("error", () => fail("Could not launch the installed native host."));
host.once("close", (code) => fail(code === 127
  ? "The installed launcher could not start Node.js. Check the Node.js installation and reinstall the companion."
  : `Installed native host exited (${code}).`));
host.stdin.on("error", (error) => {
  if (error.code !== "EPIPE") fail("Could not write to the installed native host.");
});

host.stderr.resume();
host.stdout.on("data", (chunk) => {
  try {
    for (const message of decoder.push(chunk)) {
      if (message.type !== "response") continue;
      const handler = pending.get(message.id);
      if (!handler) continue;
      pending.delete(message.id);
      if (message.ok) handler.resolve(message.data);
      else handler.reject("The companion rejected the request. Check Browser Control for details.");
    }
  } catch {
    fail("The installed native host returned an invalid response.");
  }
});

function request(method) {
  const id = crypto.randomUUID();
  return new Promise((resolveRequest, rejectRequest) => {
    const requestError = (reason) => new Error(`[requestId=${id}] ${method}: ${reason}`);
    if (hostError) {
      rejectRequest(requestError(hostError));
      return;
    }
    // Codex's signed-in workspace discovery alone can take 15 seconds. Leave
    // enough time to receive its actual error rather than masking it here.
    const timeout = setTimeout(() => {
      pending.delete(id);
      rejectRequest(requestError("The companion did not respond in time."));
    }, 30_000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timeout);
        resolveRequest({ id, value });
      },
      reject: (reason) => {
        clearTimeout(timeout);
        rejectRequest(requestError(reason));
      },
    });
    host.stdin.write(encodeNativeMessage({ type: "request", id, method }));
  });
}

try {
  const { id: statusId, value: status } = await request("bridge.status");
  if (status?.connected !== true) throw new Error(`[requestId=${statusId}] Installed host did not connect.`);
  const { value: account } = await request("account.read");
  const { id: catalogId, value: catalog } = await request("models.list");
  if (!Array.isArray(catalog?.models)) throw new Error(`[requestId=${catalogId}] Installed host returned an invalid model catalog.`);
  const { id: reviewId, value: review } = await request("approval.capabilities");
  if (typeof review?.available !== "boolean") throw new Error(`[requestId=${reviewId}] Installed host returned invalid Auto review capabilities.`);
  if (review.companionVersion && review.companionVersion !== status.version) throw new Error(`[requestId=${reviewId}] Installed host reported inconsistent companion versions.`);
  process.stdout.write("Installed native host passed a Chrome-like environment smoke test.\n");
  process.stdout.write(`Companion: ${review.companionVersion ?? "version not reported"}. Codex CLI: ${review.codexVersion ?? "unknown"}.\n`);
  process.stdout.write(review.available ? "Auto review: available.\n" : `[requestId=${reviewId}] Auto review: unavailable. Check Browser Control for details.\n`);
  process.stdout.write(`Account state: ${account.account?.type === "chatgpt" ? "signed in with ChatGPT" : "no ChatGPT account"}.\n`);
} finally {
  await stopProbeProcess(host);
}
