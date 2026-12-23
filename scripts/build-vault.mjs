import { build } from "esbuild";
import { chmodSync, copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// During npm publish, ship the exact build checked by prepublishOnly.
// Rebuilding would invalidate the reviewed digest.
if (process.env.npm_lifecycle_event === "prepack" && process.env.npm_command === "publish") {
  await import("./check-vault-release.mjs");
  process.exit(process.exitCode ?? 0);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = join(root, "packages/agent-vault");
const outdir = join(pkg, "dist");
const { metafile, outputFiles } = await build({
  absWorkingDir: root, entryPoints: ["src/vault/cli.ts", "src/vault/mcp.ts", "src/vault/omp.mjs", "src/vault/pi.mjs"], outdir,
  platform: "node", target: "node22", format: "esm", bundle: true, splitting: true,
  chunkNames: "chunk-[hash]",
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as vaultRequire } from "node:module"; const require = vaultRequire(import.meta.url);' },
  write: false, metafile: true,
});
for (const name of Object.keys(metafile.inputs)) {
  if (name !== "connectors/vault-input.mjs" && !/^src\/(vault|core|sdk|local)\//.test(name)) throw new Error("Unexpected Vault input " + name);
}
for (const file of Object.values(metafile.outputs)) {
  if (file.imports.some(i => i.external && !isBuiltin(i.path))) throw new Error("Unexpected Vault runtime dependency");
}
// Remove obsolete generated chunks before packing. Never copy runtime state.
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
for (const file of outputFiles) writeFileSync(file.path, file.contents);
for (const name of ["cli.js", "mcp.js"]) chmodSync(join(outdir, name), 0o755);
for (const name of ["local", "vault"]) {
  cpSync(join(root, "src", name, "ui"), join(outdir, name, "ui"), { recursive: true });
}
copyFileSync(join(root, "node_modules/jsqr/dist/jsQR.js"), join(outdir, "vault/ui/jsQR.js"));
copyFileSync(join(root, "node_modules/jsqr/LICENSE"), join(outdir, "vault/jsQR-LICENSE"));
for (const file of ["LICENSE", "NOTICE"]) copyFileSync(join(root, file), join(pkg, file));
mkdirSync(join(outdir, "native"));
for (const file of ["Info.plist", "agent-vault-auth.m"]) {
  copyFileSync(join(root, "src/vault/native", file), join(outdir, "native", file));
}
console.log("Built @ken-jo/agent-vault · standalone CLI and MCP · no runtime packages");
