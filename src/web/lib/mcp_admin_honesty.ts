// Règles d'affichage honnêtes pour ConnectorsAdmin.
// Le serveur refuse stdio et les endpoints loopback ; l'UI ne les propose pas.
// Une erreur HTTP n'est jamais déguisée en liste vide.
// READY exige un statut serveur réel, pas le seul stockage d'une clé.

import { formatApiError, isApiOk, type ApiErrorShape } from "./api_error.ts";

export function mcpTransportAllowed(transport: string): boolean {
  return transport === "http";
}

export function mcpEndpointRejectedReason(endpoint: string): string | null {
  const trimmed = endpoint.trim();
  if (!trimmed) return "endpoint requis";
  let host: string;
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return "endpoint HTTP invalide";
  }
  const normalizedHost = host.replace(/^\[|\]$/g, "");
  const ipv4 = normalizedHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    ?.slice(1).map(Number);
  const privateIpv4 = ipv4 !== undefined && ipv4.every((part) => part >= 0 && part <= 255) && (
    ipv4[0] === 0
    || ipv4[0] === 10
    || ipv4[0] === 127
    || (ipv4[0] === 169 && ipv4[1] === 254)
    || (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31)
    || (ipv4[0] === 192 && ipv4[1] === 168)
  );
  const privateIpv6 = normalizedHost === "::"
    || normalizedHost === "::1"
    || normalizedHost.startsWith("::ffff:")
    || /^(?:fc|fd|fe[89ab])/i.test(normalizedHost);
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host === "ip6-localhost"
    || host === "ip6-loopback"
    || privateIpv4
    || privateIpv6
  ) {
    return "adresse locale, privée ou loopback refusée (le serveur la refuse)";
  }
  return null;
}

export function isHonestlyReady(input: {
  install_status?: string;
  status?: string;
  adapter_error?: string | null;
  credentialOnly?: boolean;
  verified?: boolean;
}): boolean {
  if (input.adapter_error) return false;
  if (input.credentialOnly) return false;
  if (input.verified !== true) return false;
  return input.install_status === "ready" || input.status === "ready";
}

export function serviceReadyForDisplay(
  tools: Array<{ status: string; adapter_error?: string | null; verified?: boolean }>,
  opts?: { credentialOnly?: boolean; verified?: boolean },
): boolean {
  if (opts?.credentialOnly) return false;
  if (opts?.verified === false) return false;
  if (tools.length === 0) return false;
  return tools.every((t) => isHonestlyReady({ ...t, verified: t.verified ?? opts?.verified }));
}

export function readConnectorList<T>(
  res: ApiErrorShape & { servers?: T[]; tools?: T[] },
  field: "servers" | "tools",
  action: string,
): { items: T[]; error: null } | { items: undefined; error: string } {
  const items = res[field];
  if (!isApiOk(res) || !Array.isArray(items)) {
    return { items: undefined, error: formatApiError(action, res) };
  }
  return { items, error: null };
}
