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
import { getOAuthBearer } from "./oauth_flow.ts";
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
 * L'endpoint du serveur pointe-t-il vers l'origine canonique du provider OAuth ?
 *
 * Sans cette liaison, un serveur enregistré avec un id de provider (ex.
 * "higgsfield") mais un endpoint arbitraire recevrait le bearer OAuth live de
 * ce provider (exfil de token — audit H2). L'origine canonique = origine
 * (scheme+host+port) de l'authorization_url du provider (== origine de son
 * endpoint MCP). Comparaison d'origine EXACTE :
 *   - le suffixe piégé "mcp.higgsfield.ai.evil.com" ne matche pas (host) ;
 *   - un port non canonique "mcp.higgsfield.ai:9999" ne matche pas (port) ;
 *   - le cleartext "http://mcp.higgsfield.ai" ne matche pas (scheme) → le
 *     bearer OAuth n'est jamais envoyé en clair.
 */
function endpointMatchesProviderOrigin(endpoint: string, provider: OAuthProviderId): boolean {
  const def = getOAuthProvider(provider);
  if (!def) return false;
  try {
    return new URL(endpoint).origin === new URL(def.authorization_url).origin;
  } catch {
    return false;
  }
}

/**
 * Résout le bearer token à utiliser pour ce serveur MCP externe.
 * - serveur OAuth (endpoint == origine canonique du provider) → token valide du
 *   store (refresh auto), sinon null (le connect échouera explicitement → invite
 *   à (re)connecter l'OAuth) ;
 * - serveur OAuth dont l'endpoint ne matche pas l'origine du provider → null :
 *   on ne relâche JAMAIS le token vivant vers un hôte/port/scheme tiers
 *   (audit H2, exfil) ;
 * - serveur statique → token chiffré déchiffré.
 */
export async function resolveMcpExternalToken(server: MCPExternalServerRow): Promise<string | null> {
  const provider = oauthProviderForServer(server);
  if (provider) {
    // Endpoint tiers : jamais le jeton du fournisseur ; seul un jeton « en un clic » émis pour CETTE adresse passe.
    if (!endpointMatchesProviderOrigin(server.endpoint, provider)) return getOAuthBearer(server.id, server.endpoint);
    const tokens = await getValidToken(OAUTH_USER, provider);
    return tokens?.access_token ?? null;
  }
  // Clé collée à la main d'abord ; sinon jeton de connexion « en un clic » rangé au trousseau.
  return decryptMcpExternalAuthToken(server) ?? (await getOAuthBearer(server.id, server.endpoint));
}
