import { registerInteractions, registerVault } from "./pi-interactions.mjs";
import { ompPrompt } from "../dist/sdk/index.js";

// OMP 19.6.0+. The UI, never the model, supplies the key.
export default function register(pi) {
  const gate = { active: false };
  registerInteractions(pi, gate);
  registerVault(pi, gate, ompPrompt);
}
