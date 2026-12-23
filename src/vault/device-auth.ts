import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { macHelper } from "./mac-helper.js";
import { windowsFocus } from "./windows-focus.js";

export type DeviceResult = "verified" | "cancelled" | "unavailable" | "tools-required" | "build-failed";
export type DeviceCheck = (signal: AbortSignal, purpose?: "unlock" | "confirm", alias?: string) => Promise<DeviceResult>;

// Windows PowerShell 5.1 projects WinRT types. Desktop callers must supply
// their own HWND. The two IIDs are from UserConsentVerifierInterop.h and
// windows.security.credentials.ui.h (IAsyncOperation<UserConsentVerificationResult>).
export const windowsScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Windows.Forms
$verifier = [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
$availability = [Windows.Security.Credentials.UI.UserConsentVerifierAvailability,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
$result = [Windows.Security.Credentials.UI.UserConsentVerificationResult,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and
  $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
} | Select-Object -First 1
function Wait-VaultOperation($op, $type, $focus) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  while (-not $task.IsCompleted) {
    [System.Windows.Forms.Application]::DoEvents()
    # Hand over focus once. Afterwards the user may switch windows freely.
    if ($focus -and [DateTime]::UtcNow -lt $focus.until) {
      $prompt = [VaultFocus]::Prompt()
      if ($prompt -ne [IntPtr]::Zero -and $prompt -ne $focus.previous -and [VaultFocus]::Take($prompt)) { $focus = $null }
    }
    Start-Sleep -Milliseconds 40
  }
  return $task.GetAwaiter().GetResult()
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;

[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
interface IConsent {
    [return: MarshalAs(UnmanagedType.IInspectable)]
    object RequestVerificationForWindowAsync(IntPtr window, [MarshalAs(UnmanagedType.HString)] string message, ref Guid iid);
}
public static class VaultConsent {
    public static bool Supported(Type type) {
        return WindowsRuntimeMarshal.GetActivationFactory(type) is IConsent;
    }
    public static object Request(Type type, IntPtr window, string message) {
        Guid iid = new Guid("FD596FFD-2318-558F-9DBE-D21DF43764A5");
        var factory = (IConsent)WindowsRuntimeMarshal.GetActivationFactory(type);
        return factory.RequestVerificationForWindowAsync(window, message, ref iid);
    }
}
${windowsFocus}
'@
# Desktop interop support is distinct from the presence of Windows Hello.
if (-not [VaultConsent]::Supported($verifier)) { exit 1 }
if ((Wait-VaultOperation ($verifier::CheckAvailabilityAsync()) $availability) -ne $availability::Available) { exit 1 }
if ($probe) { Write-Output 'available'; exit 0 }
$title = 'Agent Vault'
$message = 'Unlock Agent Vault on this computer'
if ($showCode) {
  $aliasText = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8).ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($aliasText)) { exit 1 }
  $title += ': ' + $aliasText
  $message = $title + ' - Show verification code'
}
$owner = New-Object System.Windows.Forms.Form
try {
  $owner.Text = $title
  $owner.StartPosition = 'CenterScreen'
  $owner.ControlBox = $false
  $owner.Height = 90
  $label = New-Object System.Windows.Forms.Label
  $label.Text = 'Confirm your identity with Windows Hello.'
  $label.Dock = 'Fill'
  $label.TextAlign = 'MiddleCenter'
  $owner.Controls.Add($label)
  $owner.Show()
  [void][VaultFocus]::Show($owner.Handle)
  # A prompt that another app already opened is not ours to move.
  $focus = @{ previous = [VaultFocus]::Prompt(); until = [DateTime]::UtcNow.AddSeconds(5) }
  $answer = Wait-VaultOperation ([VaultConsent]::Request($verifier, $owner.Handle, $message)) $result $focus
  if ($null -ne $answer -and $answer -eq $result::Verified) { Write-Output 'verified' }
  elseif ($answer -eq $result::Canceled) { Write-Output 'cancelled' }
  else { exit 1 }
} finally { $owner.Dispose() }
`;

export function deviceMethod(platform: NodeJS.Platform) {
  return platform === "darwin" ? "macos" : platform === "win32" ? "windows-hello" : null;
}

export async function checkDevice(signal: AbortSignal, probe = false, alias?: string): Promise<DeviceResult | "available"> {
  if (!deviceMethod(process.platform) || signal.aborted) return "unavailable";
  const confirm = alias !== undefined;
  if (confirm && (probe || !alias.trim() || alias.length > 96 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(alias))) return "unavailable";
  const isMac = process.platform === "darwin";
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  let exe = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (isMac) {
    const helper = await macHelper(signal);
    if (helper.error) return helper.error;
    if (signal.aborted) return "cancelled";
    exe = helper.executable;
  }
  const args = isMac ? [probe ? "--probe" : confirm ? "--show-code" : "--verify"]
    : ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command",
      "$probe = $" + probe + "\n$showCode = $" + confirm + "\n" + windowsScript];
  const env: NodeJS.ProcessEnv = {};
  for (const name of isMac ? ["HOME", "TMPDIR", "USER", "LANG"] :
    ["SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramFiles"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.PATH = isMac ? "/usr/bin:/bin" : win32.join(systemRoot, "System32");
  return new Promise(resolve => {
    const child = execFile(exe, args, {
      env, cwd: isMac ? "/" : systemRoot, signal, timeout: 60_000, maxBuffer: 32_768,
      windowsHide: true, encoding: "utf8",
    }, (error, stdout) => {
      if (error || signal.aborted) return resolve("unavailable");
      const answer = stdout.trim();
      if (probe) return resolve(answer === "available" ? "available" : "unavailable");
      resolve(answer === "verified" || answer === "cancelled" ? answer : "unavailable");
    });
    child.stdin?.on("error", () => resolve("unavailable"));
    // Only the stored, public alias is sent. Keep it out of argv and script text.
    child.stdin?.end(alias);
  });
}

export const authenticateDevice: DeviceCheck = async (signal, purpose, alias) => {
  if (purpose === "confirm" && !alias) return "unavailable";
  const result = await checkDevice(signal, false, purpose === "confirm" ? alias : undefined);
  return result === "available" ? "unavailable" : result;
};
