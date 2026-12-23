import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { windowsScript } from "../../src/vault/device-auth.js";
import { windowsFocus } from "../../src/vault/windows-focus.js";

const setup = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
${windowsFocus}
public static class Look {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
}
'@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Vault focus test'
$form.Show()
$before = [Look]::IsWindowVisible($form.Handle)
$took = [VaultFocus]::Show($form.Handle)
`;
const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"];

// Real windows on a real desktop, without Windows Hello. A separate process
// stands in for the browser and then for the prompt.
it.runIf(process.platform === "win32")("a hidden helper shows its window and hands focus to another process", async () => {
  const other = spawn("powershell.exe", [...flags, setup + `
Write-Output $form.Handle.ToInt64()
while ($true) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }`], { windowsHide: true });
  try {
    const handle = await new Promise<string>((resolve, reject) => {
      other.stdout.once("data", data => resolve(String(data).trim()));
      other.once("exit", () => reject(new Error("The other window did not open")));
    });
    const { stdout } = await promisify(execFile)("powershell.exe", [...flags, setup + `
@{ before = $before; visible = [Look]::IsWindowVisible($form.Handle); own = $took
   other = [VaultFocus]::Take([IntPtr]::new([long]${handle})) } | ConvertTo-Json -Compress`], { windowsHide: true, timeout: 40_000 });
    console.log("Windows focus " + stdout.trim());
    expect(JSON.parse(stdout)).toMatchObject({ visible: true, own: true, other: true });
  } finally { other.kill(); }
}, 60_000);

it.runIf(process.platform === "win32")("the complete helper parses and compiles without opening a prompt", async () => {
  const [types, rest] = windowsScript.split("# Desktop interop support");
  expect(rest).toBeTruthy();
  const run = promisify(execFile)("powershell.exe", [...flags, types + `
$null = [scriptblock]::Create([Console]::In.ReadToEnd())
Write-Output ([VaultFocus].Name + ' ' + [VaultConsent].Name)`], { windowsHide: true, timeout: 40_000 });
  run.child.stdin!.end(windowsScript);
  const { stdout } = await run;
  expect(stdout.trim()).toBe("VaultFocus VaultConsent");
}, 60_000);
