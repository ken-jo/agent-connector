import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Build on macOS for releases that include Mac support. The installed product
// runs the signed universal executable directly, without a compiler or Swift.
if (process.platform === "darwin") {
  const source = fileURLToPath(new URL("../src/vault/native/agent-vault-auth.m", import.meta.url));
  const out = resolve(process.argv[2] ?? "dist", "native");
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(join(out, ".build-"));
  try {
    const binary = join(scratch, "agent-vault-auth");
    execFileSync("/usr/bin/clang", [
      "-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=11.0",
      "-Os", "-Wall", "-Werror", "-fobjc-arc", "-fblocks",
      "-framework", "Foundation", "-framework", "LocalAuthentication", source, "-o", binary,
    ], { stdio: "inherit" });
    // Ad-hoc signing is for development only. A release runner may provide
    // an explicit Developer ID identity from its signing keychain.
    const identity = process.env.VAULT_MAC_SIGN_IDENTITY || "-";
    execFileSync("/usr/bin/codesign", [
      "--force", "--sign", identity, "--identifier", "ai.agent-connector.vault.auth",
      "--options", "runtime", ...(identity === "-" ? [] : ["--timestamp"]), binary,
    ], { stdio: "inherit" });
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", binary]);
    execFileSync("/usr/bin/lipo", [binary, "-verify_arch", "arm64", "x86_64"]);
    renameSync(binary, join(out, "agent-vault-auth"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
