import { afterEach, expect, it, vi } from "vitest";
import { authenticateDevice, checkDevice, deviceMethod } from "../../src/vault/device-auth.js";
import { initialPolicy, VaultProtection } from "../../src/vault/protection.js";

// Never display a native prompt in unit tests, even on enrolled devices.
const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: run }));
const helper = vi.hoisted(() => vi.fn().mockResolvedValue({ executable: "/cache/Agent Vault.app/Contents/MacOS/Agent Vault" }));
vi.mock("../../src/vault/mac-helper.js", () => ({ macHelper: helper }));
const originalPlatform = process.platform;
function platform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}
function reply(output: string, error: Error | null = null) {
  run.mockImplementationOnce((_exe, _args, _options, callback) => {
    callback(error, output);
    return {};
  });
}
afterEach(() => {
  platform(originalPlatform);
  run.mockReset();
  vi.unstubAllEnvs();
});

it("skips unsupported platforms and aborted device requests", async () => {
  platform("linux");
  expect(deviceMethod(process.platform)).toBeNull();
  expect(await checkDevice(new AbortController().signal, true)).toBe("unavailable");
  platform("darwin");
  expect(await authenticateDevice(AbortSignal.abort())).toBe("unavailable");
  expect(run).not.toHaveBeenCalled();
});

it.each(["tools-required", "build-failed"])("keeps Vault locked when Mac setup returns %s", async error => {
  platform("darwin");
  const protection = new VaultProtection("darwin", () => initialPolicy);
  helper.mockResolvedValueOnce({ error });
  await expect(protection.unlock()).rejects.toMatchObject({ code: error });
  expect(protection.status().locked).toBe(true);
  expect(run).not.toHaveBeenCalled();
  protection.close();
});

it.each(["win32", "darwin"] as const)("isolates %s probe and verification commands", async os => {
  platform(os);
  vi.stubEnv("VAULT_TEST_SENTINEL", "must-not-enter-helper");
  const signal = new AbortController().signal;
  reply("available\n");
  expect(await checkDevice(signal, true)).toBe("available");
  reply("verified\r\n");
  expect(await authenticateDevice(signal)).toBe("verified");
  expect(run).toHaveBeenCalledTimes(2);
  for (const [index, [exe, args, options]] of run.mock.calls.entries()) {
    expect(options.env).not.toHaveProperty("VAULT_TEST_SENTINEL");
    expect(options).toMatchObject({ signal, timeout: 60_000, maxBuffer: 32_768 });
    if (os === "darwin") {
      expect(exe.replaceAll("\\", "/")).toMatch(/\/cache\/Agent Vault\.app\/Contents\/MacOS\/Agent Vault$/);
      expect(args).toEqual([index ? "--verify" : "--probe"]);
    } else {
      expect(exe).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
      expect(args.slice(0, -1)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"]);
      expect(args.at(-1)).toContain(index ? "$probe = $false" : "$probe = $true");
    }
  }
});

it.each(["darwin", "win32"] as const)("passes each stored alias only on stdin for %s code requests", async os => {
  platform(os);
  const signal = new AbortController().signal;
  for (const alias of ["프로젝트 · 테스트", "Work ' $sample"]) {
    const end = vi.fn();
    run.mockImplementationOnce((_exe, _args, _options, callback) => {
      callback(null, "verified");
      return { stdin: { on: vi.fn(), end } };
    });
    expect(await authenticateDevice(signal, "confirm", alias)).toBe("verified");
    expect(end).toHaveBeenCalledWith(alias);
    const [, args, options] = run.mock.calls.at(-1)!;
    expect(JSON.stringify([args, options.env])).not.toContain(alias);
    expect(args.at(-1)).toContain(os === "darwin" ? "--show-code" : "$showCode = $true");
  }
  for (const alias of [undefined, "", "bad\nname", "bad\u202ename", "bad\u2028name"]) {
    expect(await authenticateDevice(signal, "confirm", alias)).toBe("unavailable");
  }
  expect(run).toHaveBeenCalledTimes(2);
});

it("only accepts a successful exact result for the requested mode", async () => {
  platform("darwin");
  const signal = new AbortController().signal;
  reply("verified");
  expect(await checkDevice(signal, true)).toBe("unavailable");
  for (const output of ["", "verified\nnoise", "available", "true", "Verified"]) {
    reply(output);
    expect(await authenticateDevice(signal)).toBe("unavailable");
  }
  reply("verified", new Error("helper failed"));
  expect(await authenticateDevice(signal)).toBe("unavailable");
  reply("cancelled");
  expect(await authenticateDevice(signal)).toBe("cancelled");
});

it("discards a late successful answer after cancellation", async () => {
  platform("win32");
  const controller = new AbortController();
  run.mockImplementationOnce((_exe, _args, _options, callback) => {
    controller.abort();
    callback(null, "verified");
    return {};
  });
  expect(await authenticateDevice(controller.signal)).toBe("unavailable");
});
