import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const NODE20_VERSION = "20.20.2";
export const BRIDGE_CODEX_VERSION = "0.162.1";
export const REVIEWER_CODEX_VERSIONS = Object.freeze(["0.164.0", "0.165.0", "0.169.0", "0.172.0"]);
export const BOUNDARY_REVIEWER_CODEX_VERSIONS = Object.freeze(["0.172.0"]);
export const ALL_CODEX_VERSIONS = Object.freeze([BRIDGE_CODEX_VERSION, ...REVIEWER_CODEX_VERSIONS]);

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function reviewerVersionsForSet(codexSet = "all") {
  if (codexSet === "all") return REVIEWER_CODEX_VERSIONS;
  if (codexSet === "boundary") return BOUNDARY_REVIEWER_CODEX_VERSIONS;
  throw new Error(`Unsupported --codex-set=${codexSet}. Expected all or boundary.`);
}

export function codexVersionsForSet(codexSet = "all") {
  return [BRIDGE_CODEX_VERSION, ...reviewerVersionsForSet(codexSet)];
}

export function ciToolsDir() {
  return process.env.BROWSER_CONTROL_CI_TOOLS_DIR || join(homedir(), ".cache", "browser-control-ci-tools");
}

export function codexBinPath(version, root = ciToolsDir()) {
  const bin = process.platform === "win32" ? "codex.cmd" : "codex";
  return join(root, "codex", version, "node_modules", ".bin", bin);
}

export function node20BinPath(root = ciToolsDir()) {
  return join(root, "node20", process.platform === "win32" ? "node.exe" : "node");
}

export function playwrightVersionFromLockfile() {
  const lockfile = JSON.parse(readFileSync(join(repositoryRoot, "package-lock.json"), "utf8"));
  const version = lockfile.packages?.["node_modules/playwright"]?.version;
  if (!version) throw new Error("Could not find resolved playwright version in package-lock.json.");
  return version;
}

function node20AssetName() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  if (process.platform === "win32") return `node-v${NODE20_VERSION}-win-${arch}.zip`;
  if (process.platform === "darwin") return `node-v${NODE20_VERSION}-darwin-${arch}.tar.gz`;
  if (process.platform === "linux") return `node-v${NODE20_VERSION}-linux-${arch}.tar.gz`;
  throw new Error(`Unsupported platform for Node 20 download: ${process.platform}`);
}

async function fetchBuffer(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function ensureNode20(root) {
  const target = node20BinPath(root);
  if (existsSync(target)) return;
  const asset = node20AssetName();
  const baseUrl = `https://nodejs.org/dist/v${NODE20_VERSION}`;
  const [sumsText, archiveBytes] = await Promise.all([
    fetchBuffer(`${baseUrl}/SHASUMS256.txt`).then((buffer) => buffer.toString("utf8")),
    fetchBuffer(`${baseUrl}/${asset}`),
  ]);
  const expectedLine = sumsText.split(/\r?\n/).find((line) => line.trim().endsWith(`  ${asset}`));
  if (!expectedLine) throw new Error(`Missing SHA-256 entry for ${asset} in Node SHASUMS256.txt.`);
  const expectedHash = expectedLine.trim().split(/\s+/)[0];
  const actualHash = createHash("sha256").update(archiveBytes).digest("hex");
  if (actualHash !== expectedHash) {
    throw new Error(`SHA-256 mismatch for ${asset}: expected ${expectedHash}, got ${actualHash}.`);
  }
  const stage = mkdtempSync(join(tmpdir(), "browser-control-node20-"));
  const archivePath = join(stage, asset);
  const targetDir = dirname(target);
  mkdirSync(targetDir, { recursive: true });
  try {
    writeFileSync(archivePath, archiveBytes);
    const stem = asset.replace(/\.(?:tar\.gz|zip)$/, "");
    const tempTarget = join(stage, process.platform === "win32" ? "node.exe" : "node");
    if (process.platform === "win32") {
      const quote = (value) => `'${value.replaceAll("'", "''")}'`;
      const extract = [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem",
        `$zip = [System.IO.Compression.ZipFile]::OpenRead(${quote(archivePath)})`,
        "try {",
        `  $entry = $zip.GetEntry(${quote(`${stem}/node.exe`)})`,
        "  if (-not $entry) { throw 'node.exe missing from archive' }",
        `  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, ${quote(tempTarget)}, $true)`,
        "} finally { $zip.Dispose() }",
      ].join("; ");
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", extract]);
    } else {
      execFileSync("tar", ["-xzf", archivePath, "--strip-components=2", "-C", stage, `${stem}/bin/node`]);
      chmodSync(tempTarget, 0o755);
    }
    try {
      renameSync(tempTarget, target);
    } catch {
      writeFileSync(target, readFileSync(tempTarget));
      if (process.platform !== "win32") chmodSync(target, 0o755);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function pruneUnusedCodexAssets(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      // Remove optional voice runtime (GStreamer + voice host) unused by app-server probes.
      if (entry.name === "voice") {
        rmSync(fullPath, { recursive: true, force: true });
      } else {
        pruneUnusedCodexAssets(fullPath);
      }
    } else if (/^(?:codex-code-mode-host|rg)(?:\.exe)?$/i.test(entry.name)) {
      rmSync(fullPath, { force: true });
    }
  }
}

function installCodexVersion(version, root) {
  const target = codexBinPath(version, root);
  if (existsSync(target)) return Promise.resolve();
  const prefix = join(root, "codex", version);
  mkdirSync(prefix, { recursive: true });
  return new Promise((resolveInstall, rejectInstall) => {
    const args = ["install", "--prefix", prefix, "--no-audit", "--no-fund", "--no-save", `@openai/codex@${version}`];
    const child = process.platform === "win32"
      ? spawn("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
      : spawn("npm", args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", rejectInstall);
    child.once("close", (code) => {
      if (code === 0 && existsSync(target)) {
        pruneUnusedCodexAssets(join(prefix, "node_modules", "@openai"));
        resolveInstall();
      } else {
        rejectInstall(new Error(`Failed to install @openai/codex@${version} (exit ${code}):\n${output}`));
      }
    });
  });
}

export async function prepareCiTools({ root = ciToolsDir(), codexSet = "all" } = {}) {
  const started = Date.now();
  const versions = codexVersionsForSet(codexSet);
  mkdirSync(root, { recursive: true });
  const missingCodex = versions.filter((version) => !existsSync(codexBinPath(version, root)));
  const missingNode20 = !existsSync(node20BinPath(root));
  if (!missingCodex.length && !missingNode20) {
    process.stdout.write(`CI tools cache warm (${versions.length} Codex versions [${versions.join(",")}] + Node ${NODE20_VERSION}).\n`);
    return;
  }
  await Promise.all([
    missingNode20 ? ensureNode20(root) : Promise.resolve(),
    ...missingCodex.map((version) => installCodexVersion(version, root)),
  ]);
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  process.stdout.write(`Prepared CI tools in ${elapsed}s (node20=${missingNode20 ? "downloaded" : "cached"}, codex installed=${missingCodex.join(",") || "none"}).\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  const codexSet = process.argv.find((arg) => arg.startsWith("--codex-set="))?.slice("--codex-set=".length) ?? "all";
  if (command === "print-key") {
    const pw = playwrightVersionFromLockfile();
    const versions = codexVersionsForSet(codexSet);
    const toolsKey = `node${NODE20_VERSION}-codex-${versions.join("_")}`;
    process.stdout.write(`playwright=${pw}\ntools=${toolsKey}\n`);
  } else if (command === "prepare") {
    await prepareCiTools({ codexSet });
  } else {
    throw new Error("Usage: node scripts/ci-tools.mjs <print-key|prepare> [--codex-set=all|boundary]");
  }
}
