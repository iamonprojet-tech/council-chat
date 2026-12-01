// Mise en forme des erreurs d'API pour les toasts.
//
// Audit UI 2026-08-10, P4 #23 : « Test échoué » tout court est inexploitable.
// On ne peut pas distinguer un serveur absent (404), une panne amont (502), un
// dépassement de délai, ou un refus de validation. Le serveur renvoyait déjà
// le détail — l'UI le jetait.

export interface ApiErrorShape {
  ok?: boolean;
  error?: string;
  /** Attaché par readJson() dans lib/api.ts. */
  httpStatus?: number;
  /** Renvoyé par le health-check MCP. */
  elapsed_ms?: number;
  timed_out?: boolean;
  /** Certaines routes renvoient une liste (génération de work order). */
  errors?: string[];
}

/** Rend toute valeur rejetée lisible sans perdre le message natif des Error. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Libellé court d'un code HTTP, pour ne pas afficher un nombre nu. */
function httpLabel(status: number): string {
  if (status === 400) return "400 requête invalide";
  if (status === 401) return "401 non authentifié";
  if (status === 403) return "403 refusé";
  if (status === 404) return "404 introuvable";
  if (status === 409) return "409 conflit";
  if (status === 429) return "429 trop de requêtes";
  if (status === 502) return "502 serveur amont injoignable";
  if (status === 504) return "504 délai dépassé";
  if (status >= 500) return `${status} erreur serveur`;
  if (status >= 400) return `${status} erreur client`;
  return String(status);
}

/**
 * Construit un message d'erreur exploitable : ce qui a échoué, le code HTTP,
 * le message du serveur, et la durée quand elle explique l'échec.
 *
 * @param action Ce que l'utilisateur tentait, ex. « Test du serveur gitlab ».
 */
export function formatApiError(action: string, res: ApiErrorShape | null | undefined): string {
  const parts: string[] = [];

  const status = res?.httpStatus;
  if (typeof status === "number" && status !== 200 && status !== 201) {
    parts.push(httpLabel(status));
  }

  const detail = res?.error ?? (res?.errors?.length ? res.errors.join(" · ") : undefined);
  if (detail) parts.push(detail);

  if (res?.timed_out && typeof res.elapsed_ms === "number") {
    parts.push(`abandon après ${(res.elapsed_ms / 1000).toFixed(1)} s`);
  }

  if (parts.length === 0) parts.push("aucun détail fourni par le serveur");

  return `${action} : ${parts.join(" — ")}`;
}

/** Vrai si la réponse décrit un succès. Tolère les routes sans champ `ok`. */
export function isApiOk(res: ApiErrorShape | null | undefined): boolean {
  if (!res) return false;
  if (res.ok === false) return false;
  const status = res.httpStatus;
  if (typeof status === "number" && status >= 400) return false;
  return true;
}

/** Erreur d'un service d'outils, lisible en mode Simple : ni JSON brut ni jargon. */
export function friendlyServiceError(raw: string): string {
  if (/Mcp-Session-Id/i.test(raw)) return "Ce service demande un mode de dialogue que Boby ne gère pas encore.";
  if (/^\s*[{[]|"jsonrpc"/.test(raw)) return "Le service a répondu de façon inattendue.";
  return raw;
}
