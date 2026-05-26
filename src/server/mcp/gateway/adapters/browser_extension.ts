// PR-V100 Module 4 — Adapter built-in qui expose les actions DOM de
// l'extension boby-bridge (Chrome MV3) comme tools du council.
//
// Flow :
//   1. Council appelle e.g. extension.dom_click({site:"notion.so", selector:"..."})
//   2. Adapter génère un id UUID, envoie via WebSocket à l'extension paired
//   3. Extension exécute (avec consent popup côté side panel)
//   4. Extension renvoie {id, ok, data?, error?}
//   5. Adapter resolve la promise → council reçoit le résultat
//
// Si aucune extension paired, le tool retourne ok:false avec un message
// clair. Pas de cred env var nécessaire (pairing géré via OAuth séparé).

import { randomUUID } from "node:crypto";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";
import { callExtension, listConnectedExtensions } from "../../../oauth/extension.ts";

const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_SELECTOR_LEN = 500;
const MAX_VALUE_LEN = 10_000;

interface DomArgs {
  site?: unknown;
  selector?: unknown;
  attribute?: unknown;
  value?: unknown;
  reason?: unknown;
  timeout_ms?: unknown;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

export class BrowserExtensionAdapter implements ToolAdapter {
  readonly id = "browser_extension" as const;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    // Pas de cred env var : l'extension se paire via OAuth (séparé). Ce
    // connect est satisfait dès que l'adapter est instancié, mais
    // isConnected() reflète si au moins une extension est WS-connectée.
    return { ok: true };
  }

  isConnected(): boolean {
    return listConnectedExtensions().length > 0;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "extension.dom_read",
        description:
          "Lit le texte (ou un attribut) d'un élément DOM sur un site web via l'extension boby-bridge. Args: {site, selector, attribute?, reason?}",
        requiredScopes: ["browser:read"],
      },
      {
        name: "extension.dom_click",
        description:
          "Clique sur un élément DOM via l'extension boby-bridge. Args: {site, selector, reason?}",
        requiredScopes: ["browser:write"],
      },
      {
        name: "extension.dom_fill",
        description:
          "Remplit un input/textarea/contenteditable via l'extension boby-bridge. Args: {site, selector, value, reason?}",
        requiredScopes: ["browser:write"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const connected = listConnectedExtensions();
    if (connected.length === 0) {
      return {
        ok: false,
        error: "no browser_extension paired (aller dans Chrome → boby bridge → Pair with boby)",
      };
    }
    const clientId = connected[0]; // single-user assumption

    const a = args as DomArgs;
    const site = asString(a.site);
    const selector = asString(a.selector);
    if (!site) return { ok: false, error: "site (string) requis (e.g. 'notion.so')" };

    const actionMap: Record<string, string> = {
      "extension.dom_read": "dom.read",
      "extension.dom_click": "dom.click",
      "extension.dom_fill": "dom.fill",
    };
    const wsAction = actionMap[tool];
    if (!wsAction) return { ok: false, error: `unknown tool "${tool}"` };

    if (wsAction !== "dom.read" && wsAction !== "dom.click" && wsAction !== "dom.fill") {
      return { ok: false, error: "internal mismatch" };
    }
    if (!selector || selector.length > MAX_SELECTOR_LEN) {
      return { ok: false, error: `selector (string ≤ ${MAX_SELECTOR_LEN}) requis` };
    }

    const params: Record<string, unknown> = { selector };
    if (wsAction === "dom.read" && typeof a.attribute === "string") {
      params.attribute = a.attribute;
    }
    if (wsAction === "dom.fill") {
      const value = asString(a.value);
      if (value.length > MAX_VALUE_LEN) {
        return { ok: false, error: `value (string ≤ ${MAX_VALUE_LEN}) requis` };
      }
      params.value = value;
    }

    const id = randomUUID();
    const timeoutMs =
      typeof a.timeout_ms === "number" && a.timeout_ms > 0 && a.timeout_ms <= 120_000
        ? a.timeout_ms
        : DEFAULT_CALL_TIMEOUT_MS;
    const reason = asString(a.reason);

    const resp = await callExtension(
      clientId,
      { id, action: wsAction, site, params, reason },
      timeoutMs,
    );
    if (!resp.ok) {
      return { ok: false, error: resp.error ?? "extension error" };
    }
    return { ok: true, data: resp.data };
  }
}
