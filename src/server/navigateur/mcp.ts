// Serveur MCP « navigateur », lancé par le CLI de l'IA (Claude, Codex) en sous-processus.
//
// Il ne tient aucun navigateur : il transmet chaque appel au pont de boby par un socket Unix privé
// (chemin et jeton passés par l'environnement de ce seul sous-processus). Le navigateur, la garde
// d'adresses, les accords et les limites sont tous côté boby.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { OUTILS, SERVEUR } from "./outils.ts";

type Appel = (outil: string, args: unknown) => Promise<{ ok: boolean; texte: string }>;
type Requete = { id?: number | string; method?: string; params?: { name?: string; arguments?: unknown } };

/** Une requête JSON-RPC MCP ; `null` pour une notification. */
export async function repondre(req: Requete, appeler: Appel): Promise<object | null> {
  const id = req.id ?? null;
  if (req.id === undefined) return null;
  switch (req.method) {
    case "initialize": return { jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: SERVEUR, version: "1" } } };
    case "ping": return { jsonrpc: "2.0", id, result: {} };
    case "tools/list": return { jsonrpc: "2.0", id, result: { tools: OUTILS } };
    case "tools/call": {
      const nom = String(req.params?.name ?? "");
      if (!OUTILS.some((o) => o.name === nom)) return { jsonrpc: "2.0", id, error: { code: -32602, message: "outil inconnu" } };
      const r = await appeler(nom, req.params?.arguments ?? {}).catch((e: Error) => ({ ok: false, texte: e.message }));
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: r.texte }], isError: !r.ok } };
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: "méthode non supportée" } };
  }
}

function versLePont(outil: string, args: unknown): Promise<{ ok: boolean; texte: string }> {
  return new Promise((ok, ko) => {
    const c = createConnection(process.env.BOBY_NAV_SOCK ?? "");
    let tampon = "";
    c.setEncoding("utf8");
    c.on("connect", () => c.write(`${JSON.stringify({ jeton: process.env.BOBY_NAV_TOKEN, outil, args })}\n`));
    c.on("data", (d) => { tampon += d; });
    c.on("error", () => ko(new Error("le navigateur de boby n'est pas joignable")));
    c.on("close", () => { try { const r = JSON.parse(tampon); ok({ ok: r.ok === true, texte: String(r.texte ?? r.erreur ?? "") }); } catch { ko(new Error("réponse illisible du navigateur de boby")); } });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (ligne) => {
    let req: Requete;
    try { req = JSON.parse(ligne); } catch { return; }
    void repondre(req, versLePont).then((r) => { if (r) process.stdout.write(`${JSON.stringify(r)}\n`); });
  });
  rl.on("close", () => process.exit(0));
}
