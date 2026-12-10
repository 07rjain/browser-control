import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { posixLauncherScript, windowsLauncherSource } from "./host-paths.mjs";
import { encodeNativeMessage, LengthPrefixedJsonDecoder } from "../bridge/protocol.mjs";
import { stopProbeProcess } from "../bridge/probe-process.mjs";

async function checkWindowsLauncher() {
  const windowsRoot = process.env.WINDIR ?? process.env.SystemRoot;
  const compiler = windowsRoot
    ? [
        join(windowsRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
        join(windowsRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
      ].find(existsSync)
    : undefined;
  if (!compiler) throw new Error("The .NET Framework C# compiler is unavailable.");
  const directory = mkdtempSync(join(tmpdir(), "browser-control-launcher ü space-"));
  let launcher;
  try {
    const source = join(directory, "native-host-launcher.cs");
    const executable = join(directory, "native-host.exe");
    const echoScript = join(directory, "echo.mjs");
    writeFileSync(echoScript, 'process.stdin.on("data", (chunk) => process.stdout.write(chunk));\n');
    writeFileSync(source, windowsLauncherSource({
      nodePath: process.execPath,
      hostScript: echoScript,
      codexPath: "",
      sidebarHome: join(directory, ".codex-sidebar"),
    }));
    execFileSync(compiler, ["/nologo", "/optimize+", `/out:${executable}`, source], { timeout: 20_000 });
    launcher = spawn(executable, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    launcher.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    const forwarded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Launcher did not forward before stdin closed. ${stderr}`)), 3_000);
      launcher.stdout.once("data", (chunk) => { clearTimeout(timeout); resolve(chunk.toString("utf8")); });
      launcher.once("error", (error) => { clearTimeout(timeout); reject(error); });
      launcher.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Launcher exited ${String(code)} before forwarding. ${stderr}`)); });
    });
    launcher.stdin.write("ping");
    assert.equal(await forwarded, "ping");
    launcher.stdin.end();
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Launcher did not exit after stdin closed. ${stderr}`)), 3_000);
      launcher.once("close", (code) => {
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(new Error(`Launcher exited ${String(code)}. ${stderr}`));
      });
    });
  } finally {
    if (launcher?.exitCode === null) {
      launcher.stdin.end();
      launcher.kill();
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function checkPosixLauncher() {
  const directory = mkdtempSync(join(tmpdir(), "browser-control-launcher-"));
  try {
    const hostScript = join(directory, "fixture host.mjs");
    writeFileSync(hostScript, 'process.stdout.write("host started");');
    const script = posixLauncherScript({
      nodePath: join(directory, "removed-node"),
      nodeDir: dirname(process.execPath),
      hostScript,
      codexPath: "",
      sidebarHome: directory,
    });
    assert.equal(execFileSync("/bin/sh", { input: script, encoding: "utf8" }), "host started");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function checkDescendantStreamWait() {
  const child = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const descendant = spawn(process.execPath, ["-e", 'process.send("ready"); setTimeout(() => { process.stdout.write("descendant finished"); }, 700);'], {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      detached: process.platform === "win32", windowsHide: true,
    });
    descendant.once("message", () => process.exit(0));
    descendant.once("error", error => { process.stderr.write(error.message); process.exit(1); });
  `], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let output = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  try {
    await once(child, "exit");
    const shutdown = stopProbeProcess(child);
    assert.equal(stopProbeProcess(child), shutdown);
    await shutdown;
    await stopProbeProcess(child);
    assert.match(output, /descendant finished/, stderr || "The descendant must finish before cleanup returns.");
    assert.equal(child.stdout.closed, true);
  } finally {
    if (!child.stdout.closed) await once(child, "close");
  }
}

async function checkNativeHostLifecycle() {
  const home = mkdtempSync(join(tmpdir(), "codex-sidebar-smoke-path ü-"));
  const script = join(home, "codex.mjs");
  const shim = join(home, "codex.cmd");
  const pidFile = join(home, "child-pid");
  let host;
  let pid;
  let timeout;
  try {
    writeFileSync(script, `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(process.env.FIXTURE_PID_FILE, String(process.pid));
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 300));
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id !== undefined) process.stdout.write(JSON.stringify({ id: request.id, result: { userAgent: "fixture/0" } }) + "\\n");
});
`);
    writeFileSync(shim, '"%~dp0codex.mjs" %*\r\n');
    host = spawn(process.execPath, [fileURLToPath(new URL("../bridge/native-host.mjs", import.meta.url))], {
      env: { ...process.env, BROWSER_CONTROL_TEST_HOME: "1", CODEX_SIDEBAR_HOME: home, CODEX_BIN: shim, FIXTURE_PID_FILE: pidFile },
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = "";
    host.stderr.on("data", (chunk) => { stderr += chunk; });
    const decoder = new LengthPrefixedJsonDecoder();
    const reply = new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`Native host did not initialize. ${stderr}`)), 5_000);
      host.once("error", reject);
      host.once("exit", (code) => reject(new Error(`Host exited before replying: ${code}. ${stderr}`)));
      host.stdout.on("data", (chunk) => {
        for (const message of decoder.push(chunk)) if (message.id === "connect") resolve(message);
      });
    });
    host.stdin.write(encodeNativeMessage({ type: "request", id: "connect", method: "approval.capabilities" }));
    const message = await reply;
    assert.equal(message.ok, true);
    assert.equal(message.data.available, false);
    assert.equal(message.data.codexVersion, "unknown");
    clearTimeout(timeout);
    pid = Number(readFileSync(pidFile, "utf8"));
    const closed = once(host, "close", { signal: AbortSignal.timeout(7_000) });
    host.stdin.end();
    assert.equal((await closed)[0], 0);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    clearTimeout(timeout);
    host?.stdin.end();
    if (host?.exitCode === null) host.kill("SIGKILL");
    if (pid) { try { process.kill(pid, "SIGKILL"); } catch { /* The owned fixture already stopped. */ } }
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

await Promise.all([
  process.platform === "win32" ? checkWindowsLauncher() : Promise.resolve().then(checkPosixLauncher),
  checkDescendantStreamWait(),
  checkNativeHostLifecycle(),
]);
process.stdout.write(`OS host smoke passed on ${process.platform}: launcher, descendant stream wait, and native-host EOF teardown.\n`);
