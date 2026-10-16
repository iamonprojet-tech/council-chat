// Messages d'erreur des IA destinés à l'utilisateur : français simple, l'action
// à faire d'abord. Une cause reconnue (CLI absent, déconnexion, clé refusée,
// délai, quota) remplace la sortie brute ; une cause inconnue la garde en
// « Détail technique ». La cause complète reste dans le journal du serveur.
import { CliNotFoundError, CliTimeoutError } from "./process.ts";
import type { CooldownError } from "./types.ts";

/** Refus d'authentification reconnu dans un message d'erreur (CLI ou HTTP 401). */
export const AUTH_FAILURE_RE = /\b(?:401|unauthori[sz]ed|unauthenticated|not logged in|not signed in|login required|authentication failed|invalid_grant|session (?:expired|revoked)|credentials? (?:expired|revoked))\b|pas authentifié/iu;

// Commandes vérifiées le 13 octobre 2026 (`--help` de claude 2.1.296,
// codex-cli 0.162.1, kimi 0.29.1, grok 1.0.13). `agy` 1.4.0 n'a pas de sous-commande
// de connexion : on lance `agy` seul (écran de connexion, vérifié le 16 octobre 2026).
// opencode-ai 1.18.34 : les modèles gratuits n'exigent aucun compte.
const LOGIN_HINT: Record<string, string> = {
  claude: "dans un terminal, lancez `claude auth login`",
  codex: "dans un terminal, lancez `codex login` (ou Réglages → Codex)",
  kimi: "dans un terminal, lancez `kimi login`",
  grok_api: "sur le serveur, lancez `grok login --device-code`",
  gemini: "sur le serveur, lancez `agy` (sans rien ajouter), ouvrez l'adresse Google affichée, connectez-vous puis collez le code dans le terminal",
  opencode: "aucun compte n'est requis pour les modèles gratuits ; pour un autre fournisseur, lancez `opencode providers login`",
};

const RETRY = "Réessayez ; si cela se répète, cliquez sur « Tester » dans Réglages.";

export function cliMissingDetail(displayName: string, cmd: string): string {
  return `${displayName} n'est pas installé sur la machine qui héberge boby (commande \`${cmd}\` introuvable). Installez le CLI officiel, puis cliquez sur « Tester ».`;
}

export function explainConnectorError(
  c: { id: string; displayName: string; kind: string },
  err: unknown,
): string {
  const name = c.displayName;
  if (err instanceof CliNotFoundError) {
    return `${name} n'est pas installé sur la machine qui héberge boby : installez le CLI \`${err.cmd}\`, puis réessayez.`;
  }
  if (err instanceof CliTimeoutError) return `${name} n'a pas répondu à temps. ${RETRY}`;
  const message = err instanceof Error ? err.message : String(err);
  if (/arrêtée par Google/u.test(message)) return `${message}. Aucune reconnexion possible : ajoutez une clé API Gemini côté serveur.`;
  if (c.kind === "http" && /\b401\b/u.test(message)) {
    return ["deepseek_api", "glm_api"].includes(c.id)
      ? `${name} refuse la clé API : collez-en une valide dans Réglages, « Ajouter une IA » (ou remplacez-la côté serveur, puis redémarrez boby).`
      : `${name} refuse la clé API configurée sur le serveur : remplacez-la par une clé valide, puis redémarrez boby.`;
  }
  // 403 = accès interdit (modèle, offre, région…) : la clé n'est pas forcément
  // invalide, on ne demande donc pas de la remplacer.
  if (c.kind === "http" && /\b403\b/u.test(message)) {
    return `${name} refuse l'accès : vérifiez que le compte de la clé API configurée sur le serveur a les droits sur ce modèle (offre, crédit, modèle autorisé). ${RETRY}`;
  }
  if (AUTH_FAILURE_RE.test(message)) {
    const hint = LOGIN_HINT[c.id] ?? "reconnectez-le à votre compte";
    return `${name} n'est pas connecté à votre compte : ${hint}, puis réessayez.`;
  }
  if (/\b429\b|rate.?limit|quota|usage limit/iu.test(message)) {
    return `${name} a atteint sa limite d'utilisation (quota ou abonnement). Réessayez plus tard.`;
  }
  if (/timeout|timed out/iu.test(message)) return `${name} n'a pas répondu à temps. ${RETRY}`;
  // Cause inconnue : le détail reste visible (contrat du chat, et seul indice
  // pour diagnostiquer), après la consigne.
  return `${name} a renvoyé une erreur. ${RETRY} Détail technique : ${message.slice(0, 200)}`;
}


/** Raison d'une mise en pause, en clair ; le code reste en « Détail technique ». */
const PAUSE_REASON: Record<CooldownError["reason"], string> = {
  captcha: "vérification anti-robot demandée",
  "login-wall": "reconnexion nécessaire",
  "rate-limit": "limite de demandes atteinte",
  blocked: "accès bloqué",
};

export function pauseDetectedNote(name: string, reason: CooldownError["reason"]): string {
  return `${name} est en pause : ${PAUSE_REASON[reason]}, sans nouvelle tentative automatique. Détail technique : ${reason}`;
}

/** Heure de fin de pause au format de l'interface (« 16 h 53 »), pas « 16:53:00 ». */
export function pausedUntilNote(name: string, until: number): string {
  const d = new Date(until);
  return `${name} est en pause jusqu'à ${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}.`;
}
