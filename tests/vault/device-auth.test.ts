import { afterEach, expect, it, vi } from "vitest";
import { authenticateDevice, checkDevice, deviceMethod } from "../../src/vault/device-auth.js";

// Never display a native prompt in unit tests, even on enrolled devices.
const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: run }));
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
      expect(exe.replaceAll("\\", "/")).toMatch(/\/dist\/native\/agent-vault-auth$/);
      expect(args).toEqual([index ? "--verify" : "--probe"]);
    } else {
      expect(exe).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
      expect(args.slice(0, -1)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"]);
      expect(args.at(-1)).toContain(index ? "$probe = $false" : "$probe = $true");
    }
  }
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
