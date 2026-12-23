import { isProvider } from "./providers.js";
import { dataRoot } from "../core/paths.js";
import { capturePrivateInput, validPrivateInput, type MaskedPrompt, type PrivateInputStatus } from "../sdk/private-input.js";
import { VaultError, VaultStore } from "./store.js";

export const inputMessages: Record<PrivateInputStatus, string> = {
  saved: "Saved locally. Agents can find the alias, not the key.",
  cancelled: "Cancelled.",
  unavailable: "OS key store unavailable.",
  duplicate: "Alias already exists. Choose a different alias.",
  busy: "Another Vault prompt is active.",
  failed: "Could not save the key. Run Vault doctor to check local storage and device support.",
};

export async function saveFromPrompt(
  alias: string,
  provider: string,
  prompt: MaskedPrompt,
  store: Pick<VaultStore, "status" | "create"> & Partial<Pick<VaultStore, "protection">> = new VaultStore(dataRoot()),
  signal?: AbortSignal,
): Promise<PrivateInputStatus> {
  if (!validPrivateInput({ alias, provider }) || !isProvider(provider) || provider === "totp") return "failed";
  if (!store.status().available) return "unavailable";
  let duplicate = false;
  let rejected: PrivateInputStatus | undefined;
  // Only a submitted, masked local prompt may initiate device verification.
  // An MCP request alone must never raise an OS prompt.
  let scope: AbortSignal | undefined;
  try { scope = store.protection?.scope(); } catch { return "failed"; }
  const status = await capturePrivateInput({
    label: `Agent Vault · ${alias} · ${provider} · API key`, prompt, signal,
    async save(value) {
      try {
        if (store.protection) {
          await store.protection.unlock(signal);
          if (scope?.aborted || signal?.aborted) throw new VaultError("verification-cancelled");
        }
        store.create(alias, provider, value);
      }
      catch (error) {
        if (error instanceof VaultError && error.code === "verification-cancelled") rejected = "cancelled";
        if (error instanceof VaultError && error.code === "verification-unavailable") rejected = "unavailable";
        duplicate = error instanceof VaultError && error.code === "duplicate-alias";
        throw error;
      }
    },
  });
  return rejected ?? (duplicate ? "duplicate" : status);
}

export async function addFromTerminal(...args: Parameters<typeof saveFromPrompt>) {
  return inputMessages[await saveFromPrompt(...args)];
}
