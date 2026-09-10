import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { ENV_PROFILES, killTree, safeEnv } from "./process.ts";

type JsonObject = Record<string, unknown>;
export function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Réponse Codex incompatible.");
  return value as JsonObject;
}

export interface AccountRpc {
  request(method: string, params: JsonObject): Promise<unknown>;
  close(): void;
}

/** Dialogue privé stdio. Aucun contenu reçu n'est journalisé ni exécuté. */
export function openCodexAccountRpc(
  notify: (method: string, params: unknown) => void,
  options?: { cli?: string; timeoutMs?: number },
): AccountRpc {
  const settings = options ?? {};
  const child = spawn(settings.cli ?? process.env.CODEX_CLI ?? "codex", ["app-server", "--stdio"], {
    cwd: tmpdir(), env: safeEnv(ENV_PROFILES.codex),
    stdio: ["pipe", "pipe", "pipe"], detached: true,
  });
  let nextId = 0;
  let closed = false;
  let buffered = "";
  let received = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const close = () => {
    if (closed) return;
    closed = true;
    killTree(child.pid);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Connexion au CLI Codex interrompue ou délai dépassé."));
    }
    pending.clear();
    notify("boby/transportClosed", {});
  };
  child.on("error", close);
  child.on("close", close);
  child.stdin.on("error", close);
  // Drainer sans conserver : stderr peut contenir une URL ou des données privées.
  child.stderr.on("data", () => {});
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    received += Buffer.byteLength(chunk);
    buffered += chunk;
    if (received > 1_048_576 || buffered.length > 262_144) return close();
    let end: number;
    while ((end = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (!line.trim()) continue;
      try {
        const message = jsonObject(JSON.parse(line));
        if (typeof message.id === "number") {
          const p = pending.get(message.id);
          if (!p) continue;
          pending.delete(message.id);
          clearTimeout(p.timer);
          if ("error" in message) p.reject(new Error("Codex a refusé cette opération. Vérifiez l'accès par code temporaire dans votre compte ChatGPT."));
          else p.resolve(message.result);
        } else if (typeof message.method === "string") {
          notify(message.method, message.params);
        }
      } catch { close(); }
    }
  });
  const request = (method: string, params: JsonObject): Promise<unknown> => {
    if (closed) return Promise.reject(new Error("CLI Codex indisponible. Actualisez la connexion."));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(close, settings.timeoutMs ?? 12_000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  };
  let initialized: Promise<unknown> | undefined;
  return {
    request: async (method, params) => {
      initialized ??= request("initialize", { clientInfo: { name: "boby", title: "Boby", version: "1.0" }, capabilities: {} }).then(() => {
        child.stdin.write(JSON.stringify({ method: "initialized", params: {} }) + "\n");
      });
      await initialized;
      return request(method, params);
    },
    close,
  };
}
