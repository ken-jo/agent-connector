import { generatedSurfaceKeys, generatedSurfaceLabels } from "./adapter-capabilities.generated";
import { isPublicCoverageHost, platforms } from "./platform-data";

import { featuredHostIds } from "../../src/core/featured-hosts";
export { featuredHostIds };

export const publicCoveragePlatforms = platforms.filter(isPublicCoverageHost);
export const featuredPlatforms = publicCoveragePlatforms.filter(p => featuredHostIds.has(p.id));
// Homepage prominence is independent of install support and verification status.
export const homepagePlatforms = featuredPlatforms.filter(p => p.id !== "kilo");
export const homepageHighlights = new Set(["jetbrains-copilot", "kiro"]);
export const additionalPlatforms = publicCoveragePlatforms.filter(p => !featuredHostIds.has(p.id));

export function surfaceCounts(hosts: typeof platforms) {
  return generatedSurfaceKeys.map(key => ({
    key,
    label: generatedSurfaceLabels[key],
    count: hosts.filter(p => p.surfaces[key]).length,
  }));
}
