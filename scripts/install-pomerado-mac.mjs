import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { posixLauncherScript, resolveCodexBinary } from "./host-paths.mjs";

if (process.platform !== "darwin") throw new Error("Run this installer on your Mac.");

const root = fileURLToPath(new URL("../", import.meta.url));
const variant = JSON.parse(readFileSync(join(root, "src", "shared", "pomerado-build.json"), "utf8"));
const extension = join(root, "dist-pomerado");
const extensionManifest = join(extension, "manifest.json");
if (!statSync(extensionManifest, { throwIfNoEntry: false })?.isFile()) {
  throw new Error("Run npm run build:pomerado before installing the companion.");
}
const manifest = JSON.parse(readFileSync(extensionManifest, "utf8"));
if (manifest.name !== variant.name || manifest.key !== variant.key) {
  throw new Error("The Pomerado manifest does not match this checkout. Rebuild with npm run build:pomerado.");
}
const extensionId = createHash("sha256").update(Buffer.from(variant.key, "base64")).digest("hex").slice(0, 32)
  .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));

const home = homedir();
const support = join(home, "Library", "Application Support");
const installRoot = join(support, variant.name);
const sidebarHome = join(home, ".codex-sidebar-pomerado");
for (const path of [installRoot, sidebarHome]) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`The Pomerado install and data directories must be ordinary directories. Check ${path}.`);
  }
}

let codexPath = "";
try {
  codexPath = resolveCodexBinary({ platform: "darwin", execFileSync, realpathSync, statSync });
} catch (error) {
  console.warn(`${error.message}\nInstall Codex CLI before signing in to ${variant.name}.`);
}

const source = join(root, "bridge");
const files = readdirSync(source).filter((name) => /\.(mjs|json)$/.test(name)).sort();
const hash = createHash("sha256");
const launcherOptions = { nodePath: process.execPath, nodeDir: dirname(process.execPath), codexPath, sidebarHome, hostArgs: ["--pomerado"] };
hash.update(posixLauncherScript({ ...launcherOptions, hostScript: "native-host.mjs" }));
for (const file of files) hash.update(file).update("\0").update(readFileSync(join(source, file))).update("\0");
const runtime = join(installRoot, `host-${hash.digest("hex").slice(0, 20)}`);
const launcher = join(runtime, "native-host");

mkdirSync(installRoot, { recursive: true, mode: 0o700 });
const stage = mkdtempSync(join(installRoot, ".install-"));
try {
  for (const file of files) cpSync(join(source, file), join(stage, file));
  writeFileSync(join(stage, "native-host"), posixLauncherScript({
    ...launcherOptions,
    hostScript: join(runtime, "native-host.mjs"),
  }), { mode: 0o700 });
  try {
    renameSync(stage, runtime);
  } catch (error) {
    if (!["EEXIST", "ENOTEMPTY"].includes(error.code) || !lstatSync(runtime).isDirectory() || !statSync(launcher).isFile()) throw error;
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}

const hosts = join(support, "Google", "Chrome", "NativeMessagingHosts");
mkdirSync(hosts, { recursive: true });
const manifestStage = mkdtempSync(join(hosts, ".pomerado-"));
const fileName = `${variant.nativeHost}.json`;
try {
  writeFileSync(join(manifestStage, fileName), `${JSON.stringify({
    name: variant.nativeHost,
    description: `Native companion for ${variant.name}`,
    path: launcher,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }, null, 2)}\n`, { mode: 0o600 });
  renameSync(join(manifestStage, fileName), join(hosts, fileName));
} finally {
  rmSync(manifestStage, { recursive: true, force: true });
}

console.log(`Installed the ${variant.name} companion for Chrome.\n`);
console.log("Open chrome://extensions, enable Developer mode, then choose Load unpacked.");
console.log(`Select ${extension}\nExtension ID ${extensionId}`);
