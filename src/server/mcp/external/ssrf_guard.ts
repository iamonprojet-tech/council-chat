// Garde SSRF pour les serveurs MCP externes (HTTP) enregistrables par l'UI.
//
// Audit sécu 31-mai : `POST /api/mcp/servers` acceptait n'importe quel endpoint
// (ex: http://169.254.169.254/ = métadonnées cloud, http://127.0.0.1:8787 = l'app
// elle-même, http://100.x = mesh Tailscale). Un user authentifié pouvait donc
// transformer boby en proxy/scanner interne. On bloque les IP internes :
//   - à l'ENREGISTREMENT (feedback rapide, refuse de stocker un endpoint interne),
//   - au CONNECT (autoritatif : re-résout le DNS à chaque connexion → couvre le
//     cas où un domaine public pointe vers une IP interne).
//
// Résiduel connu : le DNS-rebinding fin (résolution publique au connect, interne
// au fetch suivant) n'est pas couvert sans pinning d'IP par requête — hors scope
// (le vecteur réaliste = IP/hostname interne littéral, bloqué ici).

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);

/** True si l'IP (v4 ou v6) appartient à une plage interne/non-routable. */
export function isBlockedIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const p = ip.split(".").map(Number);
    if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true; // malformé → refuse
    const [a, b] = p;
    if (a === 0) return true;                          // 0.0.0.0/8
    if (a === 127) return true;                        // loopback
    if (a === 10) return true;                         // privé
    if (a === 172 && b >= 16 && b <= 31) return true;  // privé
    if (a === 192 && b === 168) return true;           // privé
    if (a === 169 && b === 254) return true;           // link-local + IMDS 169.254.169.254
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10 (Tailscale)
    return false;
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;            // loopback / unspecified
    if (lower.startsWith("fe80")) return true;                     // link-local
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA (mesh)
    const mapped = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) return isBlockedIp(mapped[1]!);                     // IPv4-mapped
    return false;
  }
  return false; // pas une IP littérale
}

/**
 * Vérifie qu'une URL HTTP(S) ne cible pas une ressource interne. Throw avec un
 * message explicite si le protocole n'est pas http(s), si le hostname est
 * interne (localhost/…), si c'est une IP littérale interne, ou si la résolution
 * DNS renvoie AU MOINS une IP interne. Asynchrone (résolution DNS).
 */
export interface AssertPublicUrlOptions {
  /**
   * Autorise un endpoint interne (loopback/privé). RÉSERVÉ aux tests d'intégration
   * qui montent un serveur HTTP local. Jamais activé en prod (l'enregistrement via
   * /api/mcp/servers et le connect en prod n'activent pas cette option).
   */
  allowInternal?: boolean;
}

export async function assertPublicHttpUrl(urlStr: string, opts: AssertPublicUrlOptions = {}): Promise<void> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    throw new Error("endpoint : URL invalide");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("endpoint : protocole doit être http:// ou https://");
  }
  if (opts.allowInternal) return; // bypass test (protocole déjà validé)
  const host = url.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (BLOCKED_HOSTNAMES.has(host) || host === "localhost" || host.endsWith(".localhost")) {
    throw new Error(`endpoint interdit : hostname interne (${host})`);
  }
  if (isIP(host)) {
    if (isBlockedIp(host)) throw new Error(`endpoint interdit : IP interne (${host})`);
    return;
  }
  let addrs: Array<{ address: string }>;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new Error(`endpoint : résolution DNS impossible pour ${host}`);
  }
  for (const a of addrs) {
    if (isBlockedIp(a.address)) {
      throw new Error(`endpoint interdit : ${host} résout vers une IP interne (${a.address})`);
    }
  }
}
