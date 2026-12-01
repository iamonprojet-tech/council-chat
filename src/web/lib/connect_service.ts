// Ajout d'un service d'outils par son adresse : ouvert, connexion par page, ou clé.
import { api } from "./api.ts";
import { formatApiError, friendlyServiceError } from "./api_error.ts";

/** Clé de passage Catalogue -> boîte « Ajouter un service » (service à clé : adresse préremplie). */
export const ADD_SERVICE_PREFILL = "boby.addService.prefill";

export type ConnectOutcome =
  | { kind: "added" }
  | { kind: "authorize"; serverId: string; url: string }
  | { kind: "key" }
  | { kind: "error"; message: string };

/** Nom lisible tiré de l'adresse, quand l'utilisateur n'en donne pas. */
export function nameFromEndpoint(endpoint: string): string {
  try { return new URL(endpoint.trim()).hostname.replace(/^(www|mcp)\./, ""); } catch { return "Nouveau service"; }
}

export async function connectService(name: string, endpoint: string, authToken = ""): Promise<ConnectOutcome> {
  const label = name.trim() || nameFromEndpoint(endpoint);
  if (!authToken.trim()) {
    const probe = await api.probeMcpServer(endpoint.trim());
    if (probe.mode === "refused") return { kind: "error", message: `Boby ne peut pas se connecter à ce service (${probe.error ?? "connexion non sûre"}).` };
    if (probe.mode === "key") return { kind: "key" };
    if (probe.mode === "oauth") {
      const c = await api.connectMcpServer(label, endpoint.trim());
      if (!c.ok || !c.authorize_url || !c.server_id) return { kind: "error", message: formatApiError("Connexion du service", c) };
      return { kind: "authorize", serverId: c.server_id, url: c.authorize_url };
    }
  }
  const res = await api.addMcpServer({ name: label, transport: "http", endpoint: endpoint.trim(), auth_token: authToken.trim() || undefined });
  if (res.ok) return { kind: "added" };
  // Sonde muette (404, http…) : l'ajout direct donne sa propre erreur ; les services à session reçoivent un message clair.
  return { kind: "error", message: friendlyServiceError(formatApiError("Ajout du service", res)) };
}

/** N'ouvre que du https : l'adresse vient d'un service tiers. */
export function openAuthorizePage(url: string): void {
  if (/^https:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
}

/** Attend la fin d'une connexion (retour de la page du service) : « prêt » ou « échec ». */
export async function waitForConnection(serverId: string, isCancelled: () => boolean = () => false): Promise<"ready" | "failed" | "timeout"> {
  for (let i = 0; i < 90 && !isCancelled(); i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const s = (await api.listMcpServers()).servers?.find((x) => x.id === serverId);
      if (s && s.install_status !== "pending") return s.install_status === "ready" ? "ready" : "failed";
    } catch { /* on réessaie */ }
  }
  return "timeout";
}
