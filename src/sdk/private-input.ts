import { hiddenPrompt, PromptAborted } from "../core/hidden-prompt.js";

export interface PrivateInputRequest {
  alias: string;
  provider: string;
}
export type PrivateInputStatus = "saved" | "cancelled" | "busy" | "failed" | "unavailable" | "duplicate";
export type MaskedPrompt = (label: string, signal?: AbortSignal) => Promise<string | undefined>;

export function validPrivateInput(request: PrivateInputRequest): boolean {
  return typeof request.alias === "string" && request.alias === request.alias.trim()
    && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,95}$/u.test(request.alias)
    && typeof request.provider === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(request.provider);
}

/** Bind only to a trusted, interactive UI. A connector receives a status, never the value. */
export async function capturePrivateInput(options: {
  label: string;
  prompt: MaskedPrompt;
  save: (value: string) => void | Promise<void>;
  signal?: AbortSignal;
}): Promise<PrivateInputStatus> {
  const { label, prompt, save, signal } = options;
  if (!label.trim() || label.length > 180 || /[\p{Cc}\p{Cf}]/u.test(label)) return "failed";
  if (signal?.aborted) return "cancelled";
  try {
    const value = await prompt(label, signal);
    if (!value || signal?.aborted) return "cancelled";
    if (typeof value !== "string") return "failed";
    await save(value);
    return "saved";
  } catch {
    return "failed";
  }
}

export const terminalPrompt: MaskedPrompt = async (label, signal) => {
  try { return await hiddenPrompt(label + " (hidden)", signal); }
  catch (error) { if (error instanceof PromptAborted) return undefined; throw error; }
};

/** OMP 19.6.0+ interactive extension context only. */
export function ompPrompt(ctx: {
  mode: string; hasUI: boolean;
  ui: { input(title: string, hint: string, options: { secret: true; signal?: AbortSignal }): Promise<string | undefined> };
}): MaskedPrompt | undefined {
  if (ctx.mode !== "tui" || !ctx.hasUI) return undefined;
  return (label, signal) => ctx.ui.input(label, "Private input · Enter to save · Esc to cancel", { secret: true, signal });
}

/** Pass vscode.window from the local extension host. No dependency on the VS Code runtime. */
export function vscodePrompt(window: {
  showInputBox(options: { title: string; password: true; ignoreFocusOut: true }): PromiseLike<string | undefined>;
}): MaskedPrompt {
  return async label => window.showInputBox({ title: label, password: true, ignoreFocusOut: true });
}
