// Adapté de Hermes Desktop (Nous Research), apps/desktop/electron/window-open-policy.ts et external-open.ts @ d923a5eb, licence MIT — voir THIRD_PARTY_NOTICES.md.
//
// Règles de navigation, d'ouverture et de permissions de la fenêtre boby.
// Pures (sans Electron) pour être testées ; main.ts les branche.
//  - La fenêtre ne navigue que sur l'origine exacte de la cible.
//  - window.open / target=_blank : jamais de nouvelle fenêtre. Le lien part dans
//    le navigateur seulement si la demande vient d'un cadre de l'origine boby
//    (un iframe d'aperçu en bac à sable a l'origine « null » : rien ne s'ouvre,
//    cf. GHSA-9f4c-93c8-jc8g relevé par Hermes).
//  - Seuls http, https et mailto partent vers le système.

const EXTERNAL_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/** URL normalisée à confier au navigateur, ou `null` si on ne l'ouvre pas. */
export function externalUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return EXTERNAL_SCHEMES.has(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Décision pour window.open : toujours refuser la fenêtre ; dire s'il faut ouvrir le lien dehors. */
export function windowOpenDecision(targetOrigin: string, openerOrigin: string | null | undefined, url: string): { action: "deny"; openExternally: string | null } {
  return { action: "deny", openExternally: openerOrigin === targetOrigin ? externalUrl(url) : null };
}

/** Navigation de la fenêtre principale : seulement sur l'origine boby. */
export function navigationAllowed(targetOrigin: string, url: string): boolean {
  try {
    return new URL(url).origin === targetOrigin;
  } catch {
    return false;
  }
}

/**
 * Permissions web : tout est refusé, sauf pour l'origine boby le micro (dictée,
 * spec 004) et l'écriture dans le presse-papiers (boutons « Copier »).
 */
export function permissionAllowed(targetOrigin: string, requestingUrl: string, permission: string, mediaTypes: readonly string[] = []): boolean {
  if (!navigationAllowed(targetOrigin, requestingUrl)) return false;
  if (permission === "clipboard-sanitized-write") return true;
  if (permission === "media") return mediaTypes.length > 0 && mediaTypes.every((t) => t === "audio");
  return false;
}
