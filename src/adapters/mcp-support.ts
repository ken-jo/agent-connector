import type { PlatformCapabilities } from "../core/types.js";

/** Whether the adapter exposes a native MCP configuration for inventory. */
export function canInspectServers(caps: PlatformCapabilities): boolean {
  return caps.transports.length > 0 && !caps.manualMcpRegistration;
}
