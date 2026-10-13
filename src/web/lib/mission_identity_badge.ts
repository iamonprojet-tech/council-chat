export const MISSION_IDENTITY_BADGES = ["OFF", "CANDIDATE", "CONTRACT_ACTIVE"] as const;
export type MissionIdentityBadge = (typeof MISSION_IDENTITY_BADGES)[number];

/**
 * Affiche uniquement un badge factuel. VERIFIED n'est jamais montré :
 * ce lot n'a pas de pack déterministe à présenter.
 */
export function displayMissionIdentityBadge(value: unknown): MissionIdentityBadge | null {
  if (value === "VERIFIED") return null;
  if (value === "OFF" || value === "CANDIDATE" || value === "CONTRACT_ACTIVE") return value;
  return null;
}
