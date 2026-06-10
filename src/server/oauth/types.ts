export type OAuthProviderId = "github" | "slack" | "notion" | "higgsfield";

export interface OAuthTokenSet {
  access_token: string;
  token_type?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: string | null;
  scopes: string[];
  raw?: Record<string, unknown>;
}

export interface OAuthState {
  state: string;
  user_id: string;
  provider: OAuthProviderId;
  redirect_uri: string;
  scopes: string[];
  code_verifier: string;
  code_challenge: string;
  created_at: string;
  expires_at: string;
}

export interface OAuthProvider {
  id: OAuthProviderId;
  authorization_url: string;
  token_url: string;
  defaultScopes: string[];
  supportsPkce: boolean;
  /**
   * Client public OAuth (token_endpoint_auth_method=none) : pas de
   * client_secret, sécurité assurée par PKCE. Défaut = false (confidentiel).
   */
  publicClient?: boolean;
  buildAuthUrl(state: OAuthState, redirectUri: string, scopes?: string[]): string;
  exchangeCode(code: string, redirectUri: string, codeVerifier?: string): Promise<OAuthTokenSet>;
  refreshToken(refresh_token: string): Promise<OAuthTokenSet>;
  revokeToken?(tokens: OAuthTokenSet): Promise<void>;
}
