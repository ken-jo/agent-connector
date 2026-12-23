import { registerVaultInput } from "../../connectors/vault-input.mjs";
import { ompPrompt } from "../sdk/private-input.js";
import { addFromTerminal } from "./terminal.js";

export default function register(host) {
  registerVaultInput(host, { active: false }, ompPrompt, addFromTerminal);
}
