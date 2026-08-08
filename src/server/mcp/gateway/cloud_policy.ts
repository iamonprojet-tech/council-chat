export const RETIRED_CLOUD_SERVER_IDS = ["e2b", "e2b_sandbox"] as const;

export const OPT_IN_CLOUD_SERVER_IDS = [
  "tavily",
  "perplexity",
  "github",
  "gmail",
  "browser_agent",
] as const;

export type OptInCloudServerId = typeof OPT_IN_CLOUD_SERVER_IDS[number];

/**
 * Les outils cloud facturés ou nécessitant un compte tiers sont désactivés par
 * défaut. Le workspace principal reste ainsi local / abonnement-CLI. Une
 * ancienne installation peut les réactiver explicitement, sans modifier le
 * comportement des connecteurs IA du conseil.
 */
export function cloudToolsEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const value = env.BOBY_ENABLE_CLOUD_TOOLS?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

export function disabledCloudServerIds(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  return cloudToolsEnabled(env)
    ? RETIRED_CLOUD_SERVER_IDS
    : [...RETIRED_CLOUD_SERVER_IDS, ...OPT_IN_CLOUD_SERVER_IDS];
}
