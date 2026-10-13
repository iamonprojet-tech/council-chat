const COMPOSIO_MCP_HOST = "backend.composio.dev";
const COMPOSIO_MCP_PATH = /^\/v3\/mcp\/[A-Za-z0-9_-]+\/?$/;

/**
 * A Composio API key may only leave Boby toward the documented Composio MCP
 * origin. This check is deliberately static and happens before any fetch, so a
 * hostile URL cannot trigger DNS, redirects or credential disclosure.
 */
export function validateComposioMcpUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL MCP Composio invalide");
  }
  if (url.protocol !== "https:") throw new Error("URL MCP Composio: HTTPS obligatoire");
  if (url.hostname !== COMPOSIO_MCP_HOST) {
    throw new Error(`URL MCP Composio: hôte autorisé ${COMPOSIO_MCP_HOST}`);
  }
  if (url.port && url.port !== "443") throw new Error("URL MCP Composio: port non autorisé");
  if (url.username || url.password) throw new Error("URL MCP Composio: userinfo interdit");
  if (!COMPOSIO_MCP_PATH.test(url.pathname)) {
    throw new Error("URL MCP Composio: chemin attendu /v3/mcp/<id>");
  }
  return url.toString();
}
