import { getSetting } from "../../db.ts";

export function mcpExternalRoutesEnabled(): boolean {
  const s = getSetting("mcp.external.routes.enabled");
  if (s === null) return true;
  return s === "1" || s === "true";
}

export function mcpExternalDisabledError(): string {
  return "mcp.external.routes.enabled=false (kill switch global)";
}
