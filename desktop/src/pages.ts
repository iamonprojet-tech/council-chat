// Pages locales de l'app (choix du boby, saisie rapide, état) servies par boby://app/…
// plutôt que file:// : le fusible GrantFileProtocolExtraPrivileges est coupé dans l'app
// empaquetée, et une origine propre se vérifie mieux (IPC, CSP 'self'). Pur, testé.

import { extname, join, normalize, sep } from "node:path";

export const PAGE_ORIGIN = "boby://app";
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };

export function pageUrl(file: string, query?: Record<string, string>): string {
  return `${PAGE_ORIGIN}/${file}${query ? `?${new URLSearchParams(query)}` : ""}`;
}

/** Fichier à servir pour une URL boby://app/…, ou `null` (autre hôte, sortie du dossier, type inconnu). */
export function resolvePage(pagesDir: string, url: string): { file: string; type: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  const file = normalize(join(pagesDir, path));
  const type = TYPES[extname(file)];
  if (u.protocol !== "boby:" || u.host !== "app" || !file.startsWith(pagesDir + sep) || !type) return null;
  return { file, type };
}

/** L'expéditeur IPC est bien la page locale `page` (requête ignorée), et rien d'autre. */
export function isPage(senderUrl: string, page: string): boolean {
  return senderUrl.split("?")[0] === pageUrl(page);
}

/** Fenêtre boby pas encore sur boby mais en route : vierge, ou page d'état du démarrage du serveur local. */
export function isWaitingPage(url: string): boolean {
  if (url === "" || url === "about:blank") return true;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}` === pageUrl("offline.html") && u.searchParams.get("etat") === "demarrage";
  } catch {
    return false;
  }
}
