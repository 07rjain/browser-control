import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
const version = packageJson.version;
const bootstrap = process.argv.includes("--bootstrap");
const companionOnly = process.argv.includes("--companion-only");
const releaseDir = join(repositoryRoot, "release");
const temporaryRoot = mkdtempSync(join(tmpdir(), "browser-control-release-"));
const companionName = `browser-control-companion-${version}`;
const companionStage = join(temporaryRoot, companionName);
const extensionStage = join(temporaryRoot, "extension");
const companionZip = join(releaseDir, `${companionName}.zip`);
const extensionZip = join(
  releaseDir,
  `browser-control-extension-${bootstrap ? "bootstrap-" : ""}${version}.zip`,
);

function zipDirectory(directory, output) {
  rmSync(output, { force: true });
  if (process.platform === "win32") {
    const quote = (value) => `'${value.replaceAll("'", "''")}'`;
    // Use the .NET Framework ZipFile API directly instead of Compress-Archive
    // to avoid slow PowerShell Archive module startup and cross-version quirks.
    const create = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `[System.IO.Compression.ZipFile]::CreateFromDirectory(${quote(directory)}, ${quote(output)})`,
    ].join("; ");
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", create]);
    return;
  }
  execFileSync("zip", ["-q", "-r", output, "."], {
    cwd: directory,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}

function checksum(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

try {
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(join(companionStage, "bridge"), { recursive: true });
  mkdirSync(join(companionStage, "scripts"), { recursive: true });
  for (const file of ["native-host.mjs", "protocol.mjs", "skills.mjs", "skill-mcp-channel.mjs", "skill-mcp.mjs", "codex-launch.mjs", "login-proxy.mjs", "restricted-threads.mjs", "uploads.mjs", "chat-input.mjs", "turn-interrupts.mjs", "approval-reviewer.mjs", "reviewer-compatibility.mjs", "probe-process.mjs", "probe-responses.mjs", "reviewer-config.json", "version.json", "chat-settings.mjs", "chat-config.json", "memory.mjs", "memory-config.json"]) {
    copyFileSync(join(repositoryRoot, "bridge", file), join(companionStage, "bridge", file));
  }
  for (const file of ["install-native-host.mjs", "uninstall-native-host.mjs", "smoke-installed-host.mjs", "host-paths.mjs"]) {
    copyFileSync(join(repositoryRoot, "scripts", file), join(companionStage, "scripts", file));
  }
  copyFileSync(join(repositoryRoot, "companion", "README.txt"), join(companionStage, "README.txt"));
  zipDirectory(temporaryRoot, companionZip);

  writeFileSync(
    join(releaseDir, "SHA256SUMS.txt"),
    `${checksum(companionZip)}  ${basename(companionZip)}\n`,
  );
  if (companionOnly) {
    process.stdout.write(`${companionZip}\n${join(releaseDir, "SHA256SUMS.txt")}\n`);
  } else {
    cpSync(join(repositoryRoot, "dist"), extensionStage, { recursive: true });
    if (bootstrap) {
      const manifestPath = join(extensionStage, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      delete manifest.key;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    zipDirectory(extensionStage, extensionZip);

    writeFileSync(
      join(releaseDir, "EXTENSION_SHA256SUMS.txt"),
      `${checksum(extensionZip)}  ${basename(extensionZip)}\n`,
    );
    process.stdout.write(`${extensionZip}\n${companionZip}\n${join(releaseDir, "SHA256SUMS.txt")}\n`);
  }
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
