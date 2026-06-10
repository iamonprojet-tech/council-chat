// Lien serveur MCP externe ↔ provider OAuth natif.
//
// Convention : si l'id d'un serveur MCP externe correspond exactement à l'id
// d'un provider OAuth natif (ex. "higgsfield"), son bearer token est résolu
// via le store OAuth (getValidToken → refresh automatique du token expiré).
// Sinon, on retombe sur le token statique chiffré stocké à l'enregistrement.
//
// Ainsi un serveur OAuth (token court-lived) reste connecté sans ré-login,
// tandis qu'un serveur à clé/PAT statique conserve son comportement.

import { decryptMcpExternalAuthToken, type MCPExternalServerRow } from "./registry_table.ts";
import { getOAuthProvider } from "../../oauth/providers.ts";
import { getValidToken } from "../../oauth/store.ts";
import type { OAuthProviderId } from "../../oauth/types.ts";

// Mono-tenant boby : même fallback "bibi" que oauth/routes.ts (userIdFromReq).
const OAUTH_USER = "bibi";

/**
 * Provider OAuth natif adossé à ce serveur, ou null.
 *
 * Convention : id du serveur == id du provider ET pas de token statique stocké.
 * La 2e condition désambiguïse une collision : un serveur MCP externe nommé
 * "github"/"slack"/"notion"/"higgsfield" mais configuré avec une clé/PAT
 * statique (auth_token_b64 non-null) garde SA clé, il n'emprunte pas le token
 * du store OAuth. Un serveur OAuth, lui, est enregistré sans token statique.
 */
export function oauthProviderForServer(server: MCPExternalServerRow): OAuthProviderId | null {
  if (server.auth_token_b64 !== null) return null;
  return getOAuthProvider(server.id) ? (server.id as OAuthProviderId) : null;
}

/**
 * Résout le bearer token à utiliser pour ce serveur MCP externe.
 * - serveur OAuth → token valide du store (refresh auto), sinon null
 *   (le connect échouera explicitement → invite à (re)connecter l'OAuth) ;
 * - serveur statique → token chiffré déchiffré.
 */
export async function resolveMcpExternalToken(server: MCPExternalServerRow): Promise<string | null> {
  const provider = oauthProviderForServer(server);
  if (provider) {
    const tokens = await getValidToken(OAUTH_USER, provider);
    return tokens?.access_token ?? null;
  }
  return decryptMcpExternalAuthToken(server);
}
