import { releaseStatus } from "./release-status.generated";

// The first release containing both local apps also ships a standalone tarball.
// Keep launch links usable while the registry still points to the older CLI.
const version = /^(\d+)\.(\d+)\.\d+$/.exec(releaseStatus.npmLatest ?? "");
const hasLocalApps = version && (Number(version[1]) > 0 || Number(version[2]) >= 9);
const source = hasLocalApps
  ? "@ken-jo/agent-connector@latest"
  : "https://github.com/ken-jo/agent-connector/releases/download/v0.9.0/ken-jo-agent-connector-0.9.0.tgz";

export function localLaunch(command: "manager" | "vault" | "vault add work-api") {
  return `npx ${source} ${command}`;
}
