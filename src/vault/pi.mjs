import { piPrompt, registerVaultInput } from "../../connectors/vault-input.mjs";
import { addFromTerminal } from "./terminal.js";

export default function register(host) {
  registerVaultInput(host, { active: false }, piPrompt, addFromTerminal);
}
