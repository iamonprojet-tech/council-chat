// Champs réels des connecteurs hérités. Slack/Telegram/Pennylane n'ont pas
// de clé générique `api_key`. `required: false` = optionnel (catalogue).

export type LegacyCredentialField = {
  name: string;
  label: string;
  placeholder?: string;
  required?: boolean;
};

export function isLegacyFieldRequired(field: LegacyCredentialField): boolean {
  return field.required !== false;
}

export function legacyCredentialFields(serviceId: string): LegacyCredentialField[] {
  if (serviceId === "slack") {
    return [{ name: "bot_token", label: "Bot token Slack", placeholder: "xoxb-...", required: true }];
  }
  if (serviceId === "telegram") {
    return [
      { name: "bot_token", label: "Bot token Telegram", placeholder: "123456:ABC...", required: true },
      { name: "default_chat_id", label: "Chat ID par défaut", placeholder: "-100...", required: false },
    ];
  }
  if (serviceId === "pennylane") {
    return [{ name: "api_token", label: "API token Pennylane", required: true }];
  }
  return [];
}

/**
 * Seuls les trois connecteurs ci-dessus savent consommer des identifiants
 * stockés par utilisateur. Tous les autres adapters actuels lisent une
 * configuration administrateur ou ne disposent pas encore de flux raccordé.
 */
export function serverManagedServiceNote(serviceId: string): string | null {
  if (legacyCredentialFields(serviceId).length > 0) return null;
  if (serviceId === "boby_local") {
    return "Configuration serveur requise : BOBY_LOCAL_VLLM_URL (et éventuellement BOBY_LOCAL_MODEL).";
  }
  if (serviceId === "github") {
    return "Configuration serveur requise : COMPOSIO_GITHUB_MCP_URL et COMPOSIO_API_KEY.";
  }
  if (serviceId === "gmail") {
    return "Configuration serveur requise : COMPOSIO_GMAIL_MCP_URL et COMPOSIO_API_KEY.";
  }
  return "Aucun flux d'identifiant utilisateur n'est raccordé pour ce service. Configure-le côté serveur, puis vérifie son état.";
}
