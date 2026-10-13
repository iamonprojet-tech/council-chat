// Isolation des requêtes McpPanel par conversation : une complétion
// ancienne (seq A) ne doit jamais muter l'état de B.
// Un token d'action lie seq + conversationId pour toute la chaîne
// run / post / refresh / retry — jamais comparer la seq courante à elle-même.

export type McpPanelRequestClock = { seq: number };

export type McpPanelAction = {
  seq: number;
  conversationId: string;
};

export function beginMcpPanelRequest(clock: McpPanelRequestClock): number {
  clock.seq += 1;
  return clock.seq;
}

export function beginMcpPanelAction(clock: McpPanelRequestClock, conversationId: string): McpPanelAction {
  return { seq: beginMcpPanelRequest(clock), conversationId };
}

export function isLiveMcpPanelRequest(clock: McpPanelRequestClock, seq: number): boolean {
  return clock.seq === seq;
}

export function isLiveMcpPanelAction(clock: McpPanelRequestClock, action: McpPanelAction, currentConversationId: string | null | undefined): boolean {
  return clock.seq === action.seq && currentConversationId === action.conversationId;
}
