// READY fail-closed : clé, connect(), readyToolCount bootstrap, tools stale → jamais READY.
// Built-in : verified (sonde LIVE_INTEGRATIONS) uniquement.
// MCP : last_seen frais + ≥1 tool READY/callable dans le registry (pas tools_count historique).

export type MarketplaceCardStatus = "ready" | "pending" | "not_installed" | "disabled";

export function marketplaceRegistryToolsForCard<T extends { server_id: string; tool_id: string }>(
  allTools: T[],
  entryId: string,
  kind: "builtin" | "mcp",
): T[] {
  const mcpId = `mcp:${entryId}`;
  if (kind === "mcp") {
    return allTools.filter(
      (t) => t.server_id === mcpId || t.tool_id.startsWith(`${mcpId}.`),
    );
  }
  return allTools.filter(
    (t) => t.server_id === entryId || t.tool_id.startsWith(`${entryId}.`),
  );
}

export function marketplaceCardStatus(input: {
  coming_soon?: boolean;
  auth_type: string;
  readyToolCount: number;
  mcpReady: boolean;
  mcpToolsCount: number;
  mcpStatus?: string;
  hasCreds: boolean;
  adapter_error?: string | null;
  adapterMapped?: boolean;
  nativeWired?: boolean;
  credential_only?: boolean;
  verified?: boolean;
  proofFresh?: boolean;
  callableToolCount?: number;
  lastSeenFresh?: boolean;
  mcpExternalEnabled?: boolean;
}): MarketplaceCardStatus {
  if (input.coming_soon) return "disabled";
  if (input.adapter_error) return "pending";
  if (input.credential_only) return "pending";
  if (input.auth_type === "mcp_url") {
    const callable = (input.callableToolCount ?? 0) >= 1;
    const ready =
      input.mcpExternalEnabled !== false &&
      input.mcpReady === true &&
      input.mcpStatus === "ready" &&
      input.lastSeenFresh === true &&
      callable;
    if (ready) return "ready";
    if (input.hasCreds || input.mcpStatus === "pending" || input.mcpStatus === "failed") {
      return "pending";
    }
    return "not_installed";
  }
  const callable = (input.callableToolCount ?? 0) >= 1;
  if (input.verified === true && input.hasCreds && input.proofFresh === true && callable) {
    return "ready";
  }
  if (input.hasCreds || input.verified === true) return "pending";
  if (input.auth_type === "native" && !input.nativeWired) return "not_installed";
  if (input.auth_type === "api_key" && input.adapterMapped === false) return "not_installed";
  return "not_installed";
}
