// Accès McpPanel : activation/scopes uniquement par conversation.
// Sans conversationId, l'UI doit le dire — pas un panneau vide ou des toggles morts.

export type McpPanelAccess =
  | { kind: "needs_conversation"; title: string; message: string }
  | { kind: "per_conversation"; conversationId: string };

export function resolveMcpPanelAccess(
  conversationId: string | null | undefined,
): McpPanelAccess {
  if (typeof conversationId !== "string" || conversationId.length === 0) {
    return {
      kind: "needs_conversation",
      title: "MCP par conversation",
      message:
        "Aucune conversation active. L'activation des serveurs MCP et de leurs scopes se fait par fil — ouvre une conversation pour les configurer.",
    };
  }
  return { kind: "per_conversation", conversationId };
}
