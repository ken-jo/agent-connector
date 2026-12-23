/** Finds the program a command would start, and names it the way the user does. */
import { accessSync, constants, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { VaultError } from "./protection.js";

const name = /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,63}$/;
export const isProgram = (value: unknown): value is string => typeof value === "string" && name.test(value);
export function validPrograms(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 12 && value.every(isProgram)
    && new Set(value.map(v => v.toLowerCase())).size === value.length;
}

/** psql and psql.exe are one program. Windows ignores case, others do not. */
export function matchesProgram(allowed: string[] | undefined, program: string, platform = process.platform) {
  const plain = (value: string) => platform === "win32" ? value.toLowerCase().replace(/\.(?:exe|com|cmd|bat)$/, "") : value;
  return !allowed?.length || allowed.some(value => plain(value) === plain(program));
}

export interface Program { program: string; path: string }

/** Resolves without starting anything, so the user can see which file will run. */
export function findProgram(command: string, env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform, cwd = process.cwd()): Program | undefined {
  const windows = platform === "win32";
  const { basename, delimiter, extname, resolve } = windows ? win32 : posix;
  const extensions = windows ? [".com", ".exe", ".bat", ".cmd"] : [""];
  const names = windows && extensions.includes(extname(command).toLowerCase()) ? [command] : extensions.map(ext => command + ext);
  // Never search the current directory for a bare name, not even on Windows.
  const folders = (windows ? /[\\/]/ : /\//).test(command) ? [cwd]
    : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).map(folder => resolve(cwd, folder.replace(/^"(.*)"$/, "$1")));
  for (const folder of folders) for (const file of names) {
    const path = resolve(folder, file);
    try {
      if (!statSync(path).isFile()) continue;
      if (!windows) accessSync(path, constants.X_OK);
      const program = basename(path);
      return { path, program: windows ? program.slice(0, -extname(program).length) : program };
    } catch { /* Not here. */ }
  }
}

export function programName(value: unknown): string {
  if (!isProgram(value)) throw new VaultError("invalid-programs");
  return value;
}
