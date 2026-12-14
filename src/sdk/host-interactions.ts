import { requestInteraction } from "./interaction-bridge.js";
import { mcpInteractions, type FormClient, type InteractionOptions } from "./interactions.js";

/** Prefer the active MCP connection. Use the opt-in local receiver only when no form was negotiated. */
export function hostInteractions(connectorId: string, client?: FormClient) {
  if (client?.elicit) return mcpInteractions(client);
  return {
    approve: (message: string, options?: InteractionOptions) =>
      requestInteraction(connectorId, "approve", message, [], options?.signal, options),
    confirm: (message: string, options?: InteractionOptions) =>
      requestInteraction(connectorId, "confirm", message, [], options?.signal, options),
    select: (message: string, labels: readonly string[], options?: InteractionOptions) =>
      requestInteraction(connectorId, "select", message, labels, options?.signal, options),
  };
}
