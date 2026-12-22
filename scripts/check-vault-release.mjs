// Verify a previously built candidate. Do not sign, contact the registry or publish.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = fileURLToPath(new URL("../packages/agent-vault/", import.meta.url));
const nativeFiles = ["Info.plist", "agent-vault-auth.m"];
const pluginFiles = [".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json", ".claude-plugin/plugin.json", "mcp.json", "plugin.json"];
// A candidate is for testing only. npm lifecycle hooks always require evidence.
const candidate = process.argv[2] === "--candidate" && process.env.npm_command !== "publish";
const output = process.argv[2] === "--output" || candidate ? process.argv[3] : undefined;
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
  requireCheck(archive.name === "@ken-jo/agent-vault", "standalone package name");
  for (const file of nativeFiles) {
    requireCheck(readFileSync(join(pkg, "dist/native", file)).equals(readFileSync(join(pkg, "../../src/vault/native", file))),
      "native source " + file);
  }
  const shipped = nativeFiles.map(file => "dist/native/" + file);
  requireCheck(["LICENSE", "NOTICE", "README.md", "dist/cli.js", "dist/mcp.js", "dist/omp.js", "dist/pi.js", ...shipped,
    "dist/vault/ui/index.html", "dist/vault/ui/jsQR.js", "dist/vault/jsQR-LICENSE", "connector.mjs", ...pluginFiles].every(path => paths.includes(path)), "required assets");
  requireCheck(paths.every(path => shipped.includes(path) || pluginFiles.includes(path) || /^(?:LICENSE|NOTICE|README\.md|package\.json|connector\.mjs|dist\/(?:(?:cli|mcp|omp|pi|chunk-[A-Z0-9]+)\.js|local\/ui\/local\.(?:js|css)|vault\/jsQR-LICENSE|vault\/ui\/(?:jsQR\.js|index\.html|vault\.(?:js|css))))$/.test(path)), "distribution file allowlist");
  if (!candidate) {
    const evidence = process.env.VAULT_RELEASE_EVIDENCE
      ? JSON.parse(readFileSync(process.env.VAULT_RELEASE_EVIDENCE, "utf8")) : {};
    const matched = evidence.sha256 === sha256 && evidence.version === archive.version;
    requireCheck(matched, "review record matches the exact archive");
    for (const key of ["macosDevice", "windowsDevice", "windowsInstall", "crossHost", "privacy", "regression"]) {
      requireCheck(matched && typeof evidence[key] === "string" && !!evidence[key].trim(), key);
    }
  }
  if (output && !failures.length) copyFileSync(join(scratch, archive.filename), output);
  if (failures.length) {
    console.error("Release blocked by " + failures.length + " checks. See docs/VAULT-READINESS.ko.md.");
    process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
