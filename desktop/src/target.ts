// Cible de l'app : quel boby la fenêtre ouvre. Choisie au premier lancement,
// modifiable ensuite (menu boby > Changer de boby…). Le fichier de réglage ne
// contient aucun secret : la session reste le cookie HttpOnly posé par boby.

export type TargetId = "online" | "local";

export interface Target {
  id: TargetId;
  label: string;
  /** Origine exacte (schéma + hôte + port) : seule origine où la fenêtre navigue. */
  origin: string;
}

export const TARGETS: Record<TargetId, Target> = {
  online: { id: "online", label: "Mon boby en ligne (myboby.org)", origin: "https://myboby.org" },
  local: { id: "local", label: "boby sur ce Mac (127.0.0.1:8787)", origin: "http://127.0.0.1:8787" },
};

/** Réglage relu du disque : tout ce qui n'est pas une cible connue vaut « pas encore choisi ». */
export function parseTargetConfig(raw: unknown): Target | null {
  const id = raw && typeof raw === "object" ? (raw as { target?: unknown }).target : undefined;
  return id === "online" || id === "local" ? TARGETS[id] : null;
}

export function serializeTargetConfig(target: Target): string {
  return `${JSON.stringify({ target: target.id })}\n`;
}

/** Vrai seulement pour une URL de la même origine exacte que la cible. */
export function isTargetUrl(target: Target, url: string): boolean {
  try {
    return new URL(url).origin === target.origin;
  } catch {
    return false;
  }
}
