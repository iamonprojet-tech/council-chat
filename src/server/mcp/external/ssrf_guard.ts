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
    const v4 = embeddedIpv4(lower);    // IPv4-mapped / NAT64, TOUTE notation
    if (v4) return isBlockedIp(v4);
    return false;
  }
  return false; // pas une IP littérale
}

/**
 * Décompose une IPv6 littérale (déjà validée `isIP===6`) en ses 16 octets.
 * Gère la compression `::` et un suffixe IPv4 dotted (`::ffff:1.2.3.4`).
 * Renvoie null si la chaîne n'est pas décomposable (défensif).
 */
function ipv6ToBytes(ip: string): Uint8Array | null {
  let s = ip;
  // Suffixe IPv4 dotted → 2 hextets (ex: ::ffff:169.254.169.254).
  const dot = s.indexOf(".");
  if (dot !== -1) {
    const colon = s.lastIndexOf(":", dot);
    if (colon === -1) return null;
    const v4 = s.slice(colon + 1).split(".").map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    s = `${s.slice(0, colon + 1)}${hi}:${lo}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = toGroups(halves[0]!);
  const tail = halves.length === 2 ? toGroups(halves[1]!) : [];
  if (head === null || tail === null) return null;
  let groups: number[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null; // `::` représente ≥ 1 groupe
    groups = [...head, ...new Array(fill).fill(0), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (groups[i]! >> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i]! & 0xff;
  }
  return bytes;
}

/**
 * Si l'IPv6 encapsule une IPv4 — IPv4-mapped (`::ffff:0:0/96`) OU NAT64
 * (`64:ff9b::/96`) — renvoie l'IPv4 embarquée en notation dotted, sinon null.
 * Couvre TOUTES les notations (hex `::ffff:a9fe:a9fe`, longue, dotted) : Node
 * normalise `http://[::ffff:169.254.169.254]/` en `::ffff:a9fe:a9fe`, donc la
 * regex dotted seule laissait passer le bypass (audit sécu 2026-06-15, F1).
 */
function embeddedIpv4(ip: string): string | null {
  const b = ipv6ToBytes(ip);
  if (!b) return null;
  const allZero = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (b[i] !== 0) return false;
    return true;
  };
  const isMapped = allZero(0, 10) && b[10] === 0xff && b[11] === 0xff;        // ::ffff:0:0/96
  const isNat64 =
    b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(4, 12); // 64:ff9b::/96
  if (isMapped || isNat64) return `${b[12]}.${b[13]}.${b[14]}.${b[15]}`;
  return null;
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
