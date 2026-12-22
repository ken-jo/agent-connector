// Verify a previously built candidate. Do not sign, contact the registry or publish.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = fileURLToPath(new URL("../packages/agent-vault/", import.meta.url));
const bundle = "dist/native/Agent Vault.app";
const helper = join(pkg, bundle, "Contents/MacOS/Agent Vault");
const scratch = mkdtempSync(join(tmpdir(), "vault-release-"));
const failures = [];
function requireCheck(ok, name) {
  console.log(ok ? "PASS" : "PENDING", name);
  if (!ok) failures.push(name);
}

try {
  const npm = process.env.npm_execpath;
  const [archive] = JSON.parse(execFileSync(npm ? process.execPath : "npm", [
    ...(npm ? [npm] : []), "pack", "--json", "--ignore-scripts", "--offline", "--workspaces=false",
    "--cache", join(scratch, "cache"), "--pack-destination", scratch,
  ], { cwd: pkg, encoding: "utf8" }));
  const sha256 = createHash("sha256").update(readFileSync(join(scratch, archive.filename))).digest("hex");
  console.log(archive.name, archive.version, sha256);
  const paths = archive.files.map(file => file.path);
  const nativeFiles = ["Info.plist", "MacOS/Agent Vault", "_CodeSignature/CodeResources"].map(file => bundle + "/Contents/" + file);
  requireCheck(["LICENSE", "NOTICE", "README.md", "dist/cli.js", "dist/mcp.js", "dist/omp.js", "dist/pi.js", ...nativeFiles,
    "dist/vault/ui/index.html", "dist/vault/ui/jsQR.js", "dist/vault/jsQR-LICENSE", "connector.mjs"].every(path => paths.includes(path)), "required assets");
  requireCheck(paths.every(path => nativeFiles.includes(path) || /^(?:LICENSE|NOTICE|README\.md|package\.json|connector\.mjs|dist\/(?:(?:cli|mcp|omp|pi|chunk-[A-Z0-9]+)\.js|local\/ui\/local\.(?:js|css)|vault\/jsQR-LICENSE|vault\/ui\/(?:jsQR\.js|index\.html|vault\.(?:js|css))))$/.test(path)), "distribution file allowlist");
  let signed = false;
  if (process.platform === "darwin") {
    try {
      execFileSync("/usr/bin/lipo", [helper, "-verify_arch", "arm64", "x86_64"], { stdio: "ignore" });
      execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures",
        "-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
        join(pkg, bundle)], { stdio: "ignore" });
      signed = true;
    } catch { /* Development signing is insufficient for public distribution. */ }
  }
  requireCheck(signed, "universal Developer ID signature");
  const evidence = process.env.VAULT_RELEASE_EVIDENCE
    ? JSON.parse(readFileSync(process.env.VAULT_RELEASE_EVIDENCE, "utf8")) : {};
  const matched = evidence.sha256 === sha256 && evidence.version === archive.version;
  requireCheck(matched, "review record matches the exact archive");
  // Record references are human-reviewed evidence, never simulated device results.
  for (const key of ["notarization", "macosDevice", "windowsDevice", "windowsInstall", "crossHost", "privacy", "regression"]) {
    requireCheck(matched && typeof evidence[key] === "string" && !!evidence[key].trim(), key);
  }
  if (failures.length) {
    console.error("Release blocked by " + failures.length + " checks. See docs/VAULT-READINESS.ko.md.");
    process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
