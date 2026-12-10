import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRIDGE_CODEX_VERSION,
  NODE20_VERSION,
  codexBinPath,
  node20BinPath,
  reviewerVersionsForSet,
} from "./ci-tools.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modeArg = process.argv.find((arg) => arg.startsWith("--mode="))?.slice("--mode=".length) ?? "native";
const codexSetArg = process.argv.find((arg) => arg.startsWith("--codex-set="))?.slice("--codex-set=".length) ?? "all";
if (!["full", "native"].includes(modeArg)) {
  throw new Error(`Unsupported --mode=${modeArg}. Expected full or native.`);
}
const reviewerVersions = reviewerVersionsForSet(codexSetArg);

const timings = [];

function binPath(name) {
  return join(repositoryRoot, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
}

function runCommand(label, command, args, { env = process.env, shell = false } = {}) {
  const started = Date.now();
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      env,
      shell,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let combined = "";
    child.stdout.on("data", (chunk) => { combined += chunk; });
    child.stderr.on("data", (chunk) => { combined += chunk; });
    child.once("error", (error) => {
      rejectRun(new Error(`[${label}] failed to start: ${error.message}`));
    });
    child.once("close", (code) => {
      const elapsedMs = Date.now() - started;
      timings.push({ label, elapsedMs, ok: code === 0 });
      if (code === 0) {
        process.stdout.write(`PASS [${(elapsedMs / 1000).toFixed(1)}s] ${label}\n`);
        resolveRun(combined);
      } else {
        const error = new Error(`FAIL [${(elapsedMs / 1000).toFixed(1)}s] ${label} (exit ${code})\n${combined}`);
        rejectRun(error);
      }
    });
  });
}

async function runPool(tasks, concurrency) {
  const limit = Math.max(1, Math.min(tasks.length, concurrency));
  let nextIndex = 0;
  const errors = [];
  await Promise.all(Array.from({ length: limit }, async () => {
    while (nextIndex < tasks.length) {
      const index = nextIndex++;
      try {
        await tasks[index]();
      } catch (error) {
        errors.push(error);
      }
    }
  }));
  if (errors.length) {
    for (const error of errors) process.stderr.write(`${error.message}\n`);
    throw new Error(`${errors.length} check(s) failed.`);
  }
}

async function runCodexChecks(suiteConcurrencyOverride) {
  const cpus = availableParallelism();
  const suiteConcurrency = suiteConcurrencyOverride ?? Math.min(3, Math.max(2, Math.floor(cpus / 2) + 1));
  const probeConcurrency = String(Math.max(2, Math.min(4, Math.ceil(cpus / suiteConcurrency))));
  const tasks = [
    () => runCommand(`bridge (Codex ${BRIDGE_CODEX_VERSION})`, process.execPath, ["scripts/smoke-native-host.mjs"], {
      env: { ...process.env, CODEX_BIN: codexBinPath(BRIDGE_CODEX_VERSION), PROBE_CONCURRENCY: probeConcurrency },
    }),
    ...reviewerVersions.map((version) => () => runCommand(`reviewer (Codex ${version})`, process.execPath, ["scripts/probe-auto-review.mjs"], {
      env: { ...process.env, CODEX_BIN: codexBinPath(version), PROBE_CONCURRENCY: probeConcurrency },
    })),
  ];
  await runPool(tasks, suiteConcurrency);
}

async function runFullMode() {
  const buildAndDownstream = async () => {
    await runCommand("typecheck", binPath("tsc"), ["-b", "--pretty", "false"]);
    await runCommand("vite build", binPath("vite"), ["build"]);
    await runCommand("build:release", process.execPath, ["scripts/build-release.mjs"]);
    await runPool([
      () => runCommand("smoke:release", process.execPath, ["scripts/smoke-release.mjs"]),
      () => runCommand("smoke:page-attachment", process.execPath, ["scripts/smoke-page-attachment.mjs"]),
      () => runCommand("smoke:page-inspection", process.execPath, ["scripts/smoke-page-inspection.mjs"]),
      () => runCommand("smoke:extension-updates", process.execPath, ["scripts/smoke-extension-updates.mjs"]),
    ], 4);
  };

  // Cap Vitest workers and serialize Codex suites so the critical path
  // (typecheck -> vite build -> browser smokes) is not CPU-starved on 4-core runners.
  await runPool([
    buildAndDownstream,
    () => runCommand("unit tests (vitest)", binPath("vitest"), ["run", "--maxWorkers=2"]),
    () => runCommand("lint", binPath("eslint"), ["."]),
    () => runCommand("smoke:os-host", process.execPath, ["scripts/smoke-os-host.mjs"]),
    () => runCommand("smoke:memory (Node 24)", process.execPath, ["scripts/smoke-memory.mjs"]),
    () => runCommand(`smoke:memory (Node ${NODE20_VERSION})`, node20BinPath(), ["scripts/smoke-memory.mjs"]),
    () => runCodexChecks(1),
  ], 7);
}

async function runNativeMode() {
  const packageAndSmoke = async () => {
    await runCommand("build:release (--companion-only)", process.execPath, ["scripts/build-release.mjs", "--companion-only"]);
    await runCommand("smoke:release", process.execPath, ["scripts/smoke-release.mjs"]);
  };

  await runPool([
    packageAndSmoke,
    () => runCommand("smoke:os-host", process.execPath, ["scripts/smoke-os-host.mjs"]),
    () => runCommand("smoke:memory (Node 24)", process.execPath, ["scripts/smoke-memory.mjs"]),
    () => runCommand(`smoke:memory (Node ${NODE20_VERSION})`, node20BinPath(), ["scripts/smoke-memory.mjs"]),
    () => runCodexChecks(),
  ], 5);
}

const startedAll = Date.now();
try {
  if (modeArg === "full") await runFullMode();
  else await runNativeMode();
} finally {
  const totalSec = ((Date.now() - startedAll) / 1000).toFixed(1);
  process.stdout.write(`\nSummary (${modeArg}/${codexSetArg}, ${process.platform}, wall ${totalSec}s):\n`);
  for (const item of timings.sort((a, b) => b.elapsedMs - a.elapsedMs)) {
    process.stdout.write(`  ${item.ok ? "PASS" : "FAIL"} ${(item.elapsedMs / 1000).toFixed(1).padStart(5)}s  ${item.label}\n`);
  }
}
