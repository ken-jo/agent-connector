import { dataRoot } from "../core/paths.js";
import { capturePrivateInput, validPrivateInput, type MaskedPrompt, type PrivateInputStatus } from "../sdk/private-input.js";
import { VaultError, VaultStore } from "./store.js";

export const inputMessages: Record<PrivateInputStatus, string> = {
  saved: "Saved locally. Alias sharing is off.",
  cancelled: "Cancelled.",
  unavailable: "OS key store unavailable.",
  duplicate: "Alias already exists. Choose a different alias.",
  busy: "Another Vault prompt is active.",
  failed: "Could not save the key. Check the local Vault.",
};

export async function saveFromPrompt(
  alias: string,
  provider: string,
  prompt: MaskedPrompt,
  store: Pick<VaultStore, "status" | "create"> = new VaultStore(dataRoot()),
  signal?: AbortSignal,
): Promise<PrivateInputStatus> {
  if (!validPrivateInput({ alias, provider }) || (provider !== "generic" && provider !== "brave-search")) return "failed";
  if (!store.status().available) return "unavailable";
  let duplicate = false;
  const status = await capturePrivateInput({
    label: `Agent Vault · ${alias} · ${provider} · API key`, prompt, signal,
    save(value) {
      try { store.create(alias, provider, value); }
      catch (error) {
        duplicate = error instanceof VaultError && error.code === "duplicate-alias";
        throw error;
      }
    },
  });
  return duplicate ? "duplicate" : status;
}

export async function addFromTerminal(...args: Parameters<typeof saveFromPrompt>) {
  return inputMessages[await saveFromPrompt(...args)];
}
