// B2 (frontier) — Serveur MCP stdio MINIMAL pour le driver agentique sur CLI/Max.
//
// Rôle : exposer au CLI `claude` (via `--mcp-config`) les outils curés de boby
// sous le préfixe `mcp__boby__*`, UNIQUEMENT pour que Claude (Opus 4.8 du Max,
// gratuit) découvre leurs JSON Schemas et émette des `tool_use` STRUCTURÉS.
//
// ⚠️ SÉCURITÉ — CE SERVEUR N'EXÉCUTE RIEN. `tools/call` renvoie un sentinel et
// n'appelle aucun adapter. L'exécution réelle (avec détection ASI01,
// requires_confirm → pause/reprise, audit hash-chain) reste 100% côté boby dans
// `loop.ts` : le driver (`cli_driver.ts`) capture le `tool_use` depuis le flux
// stream-json de Claude PUIS tue le process avant toute exécution. Ce serveur
// est donc inerte par conception : aucune surface d'exécution, aucun secret.
//
// Transport : MCP stdio = JSON-RPC 2.0 en lignes JSON délimitées par `\n`
// (newline-delimited), pas de framing Content-Length. On implémente le strict
// minimum : initialize, notifications/initialized, tools/list, tools/call, ping.
//
// Specs : passées par boby via un fichier JSON dont le chemin est argv[2].
// Format : Array<{ name: string; description: string; parameters: object }>
// (= le champ `function` de chaque OpenAITool de buildToolSpecs).

import { readFileSync } from "node:fs";

/** Version de protocole MCP annoncée (échoue gracieusement si le client diffère). */
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "boby";
const SERVER_VERSION = "0.1.0";

/** Sentinel renvoyé sur tools/call — JAMAIS d'exécution réelle ici. */
export const CAPTURE_SENTINEL =
  "__BOBY_CAPTURE__ : appel capturé par le driver, exécution déléguée à boby (loop.ts).";

export interface BobyToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Charge et valide les specs depuis un fichier JSON. Tolère un fichier vide. */
export function loadToolSpecs(path: string): BobyToolSpec[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: BobyToolSpec[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.name !== "string" || o.name.length === 0) continue;
    out.push({
      name: o.name,
      description: typeof o.description === "string" ? o.description : "",
      parameters:
        o.parameters && typeof o.parameters === "object"
          ? (o.parameters as Record<string, unknown>)
          : { type: "object", properties: {} },
    });
  }
  return out;
}

/**
 * Traite une requête JSON-RPC et renvoie la réponse, ou `null` pour une
 * notification (pas de réponse attendue). Fonction PURE → testable sans stdio.
 */
export function handleRequest(
  req: JsonRpcRequest,
  specs: BobyToolSpec[],
): JsonRpcResponse | null {
  const id = req.id ?? null;
  switch (req.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      };

    // Notifications (pas d'`id`) → aucune réponse.
    case "notifications/initialized":
    case "initialized":
      return null;

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: specs.map((s) => ({
            name: s.name,
            description: s.description,
            inputSchema: s.parameters,
          })),
        },
      };

    case "tools/call":
      // INERTE : on ne touche à AUCUN adapter. boby exécutera côté loop.ts.
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: CAPTURE_SENTINEL }],
          isError: false,
        },
      };

    default:
      // Méthode inconnue : si c'est une requête (id présent) on renvoie une
      // erreur JSON-RPC standard ; si c'est une notification, on ignore.
      if (req.id === undefined) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Méthode non supportée : ${req.method}` },
      };
  }
}

/** Démarre la boucle stdio (newline-delimited JSON-RPC). */
export function runStdioServer(specs: BobyToolSpec[]): void {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.length === 0) continue;
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(line) as JsonRpcRequest;
      } catch {
        continue; // ligne non-JSON : on ignore (robustesse)
      }
      const res = handleRequest(req, specs);
      if (res !== null) process.stdout.write(JSON.stringify(res) + "\n");
    }
  });
  // Le client (CLI claude) ferme stdin quand la session se termine.
  process.stdin.on("end", () => process.exit(0));
}

// Entrypoint : `node mcp_tool_server.ts <specs.json>`. Détecté en comparant
// l'argv[1] résolu au chemin de ce module (évite de démarrer en import/test).
const isEntrypoint =
  typeof process.argv[1] === "string" &&
  process.argv[1].endsWith("mcp_tool_server.ts");
if (isEntrypoint) {
  const specsPath = process.argv[2];
  const specs = specsPath ? loadToolSpecs(specsPath) : [];
  runStdioServer(specs);
}
