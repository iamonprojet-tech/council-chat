// Session nuit 28-mai (v2 SDK) — Adapter E2B sandbox cloud.
//
// V1 (commit 4e6f64d) supposait une API REST `/sandboxes/{id}/processes` qui
// N'EXISTE PAS. E2B utilise un daemon `envd` interne au sandbox via WebSocket.
// Le test live (`BOBY_E2B_LIVE=1`) a révélé l'erreur : create OK (REST), exec
// → HTTP 404. Codex + Gemini n'ont pas catch parce qu'ils auditent du code,
// pas la conformité à une API externe non documentée dans le repo.
//
// V2 utilise le SDK officiel `e2b` (@e2b-dev, MIT, 2.27.0) qui gère le
// protocole envd nativement.
//
// Expose 3 tools d'exécution de code dans un sandbox isolé E2B (firecracker
// micro-VM). Chaque call() :
//   1. crée un sandbox éphémère via Sandbox.create()
//   2. exécute la commande via sandbox.commands.run()
//   3. tue le sandbox via sandbox.kill() (cleanup garanti via try/finally)
//
// === Risk profile ===
//
// Tous les tools sont risk=high, requires_confirm=true :
//   - exécution de code arbitraire (Python/Node/Bash) dans sandbox cloud
//   - accès Internet sortant ouvert dans le sandbox
//   - coût $ par appel (~$0.000028/sec/sandbox + spin-up)
//
// Le safety hook ASI01 reste en amont (gateway). detectAsi01() peut bloquer
// si le code passé en `code` contient des patterns destructifs visibles.

import { Sandbox } from "e2b";
import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const DEFAULT_EXEC_TIMEOUT_S = 30;
const MAX_EXEC_TIMEOUT_S = 300;
const MAX_OUTPUT_BYTES = 10_240;

interface ExecArgs {
  code?: unknown;
  timeout_s?: unknown;
}

function truncate(s: string | undefined): string {
  if (!s) return "";
  if (s.length <= MAX_OUTPUT_BYTES) return s;
  return s.slice(0, MAX_OUTPUT_BYTES) + `\n[... truncated ${s.length - MAX_OUTPUT_BYTES} chars]`;
}

function clampTimeout(arg: unknown): number {
  if (typeof arg !== "number" || !Number.isFinite(arg) || arg <= 0) return DEFAULT_EXEC_TIMEOUT_S;
  return Math.min(MAX_EXEC_TIMEOUT_S, Math.max(1, Math.floor(arg)));
}

/** Construit la commande shell exécutée DANS le sandbox E2B (jamais sur le host
 *  boby). Encodage base64 + pipe stdin pour éviter tout quoting fragile. */
function wrapCommand(toolBaseName: string, userCode: string): string {
  const b64 = Buffer.from(userCode, "utf-8").toString("base64");
  switch (toolBaseName) {
    case "python":
      return `echo ${b64} | base64 -d | python3`;
    case "node":
      return `echo ${b64} | base64 -d | node`;
    case "bash":
      return `echo ${b64} | base64 -d | bash`;
    default:
      throw new Error(`unknown e2b tool variant: ${toolBaseName}`);
  }
}

/** Type-only abstraction de Sandbox.create + commands.run + kill, injectable
 *  pour tests (mocks). Permet de tester la logique de dispatch sans hit l'API
 *  E2B réelle. */
export interface SandboxFactory {
  create(opts: { apiKey: string }): Promise<SandboxHandle>;
}

export interface SandboxHandle {
  sandboxId: string;
  commands: {
    run(cmd: string, opts?: { timeoutMs?: number }): Promise<{
      stdout?: string;
      stderr?: string;
      exitCode?: number;
    }>;
  };
  kill(): Promise<void>;
}

/** Factory par défaut : utilise le vrai SDK e2b. */
const DEFAULT_FACTORY: SandboxFactory = {
  create: async (opts) => {
    const sbx = await Sandbox.create({ apiKey: opts.apiKey });
    return sbx as unknown as SandboxHandle;
  },
};

export interface E2BAdapterOptions {
  /** Injectable factory pour tests. Défaut : SDK e2b. */
  factory?: SandboxFactory;
}

export class E2BAdapter implements ToolAdapter {
  readonly id = "e2b" as const;
  private apiKey: string | null = null;
  private connected = false;
  private readonly factory: SandboxFactory;

  constructor(opts: E2BAdapterOptions = {}) {
    this.factory = opts.factory ?? DEFAULT_FACTORY;
  }

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.E2B_API_KEY;
    if (!key) {
      this.connected = false;
      return { ok: false, error: "E2B_API_KEY missing in environment" };
    }
    this.apiKey = key;
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "sandbox.python",
        description: "Exécute du code Python dans un sandbox cloud E2B isolé (VM firecracker)",
        requiredScopes: ["sandbox:exec"],
      },
      {
        name: "sandbox.node",
        description: "Exécute du code Node.js dans un sandbox cloud E2B isolé",
        requiredScopes: ["sandbox:exec"],
      },
      {
        name: "sandbox.bash",
        description: "Exécute une commande bash dans un sandbox cloud E2B isolé",
        requiredScopes: ["sandbox:exec"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "E2B adapter not connected (E2B_API_KEY required)" };
    }
    if (!tool.startsWith("sandbox.")) {
      return { ok: false, error: `unknown tool "${tool}" for E2B adapter` };
    }
    const variant = tool.slice("sandbox.".length);
    if (variant !== "python" && variant !== "node" && variant !== "bash") {
      return { ok: false, error: `unknown E2B variant "${variant}" — expected python|node|bash` };
    }

    const a = args as ExecArgs;
    if (typeof a.code !== "string" || a.code.length === 0) {
      return { ok: false, error: `arg "code" (string non-empty) required` };
    }
    const timeoutSec = clampTimeout(a.timeout_s);

    let sandbox: SandboxHandle | null = null;
    try {
      sandbox = await this.factory.create({ apiKey: this.apiKey });
    } catch (err) {
      return { ok: false, error: `E2B create exception: ${(err as Error).message}` };
    }

    const sandboxId = sandbox.sandboxId;
    try {
      const cmd = wrapCommand(variant, a.code);
      const result = await sandbox.commands.run(cmd, { timeoutMs: timeoutSec * 1000 });
      const exitCode = result.exitCode ?? 0;
      const data = {
        stdout: truncate(result.stdout),
        stderr: truncate(result.stderr),
        exit_code: exitCode,
        sandbox_id: sandboxId,
      };
      // exit_code != 0 = le script a ÉCHOUÉ. Avant, on renvoyait ok:true →
      // le workflow croyait à un succès et enchaînait sur des données fausses.
      // On renvoie ok:false AVEC les diagnostics (stdout/stderr) pour que
      // l'agent voie l'erreur et puisse se corriger.
      if (exitCode !== 0) {
        return {
          ok: false,
          error: `script exited with code ${exitCode}${result.stderr ? `: ${truncate(result.stderr)}` : ""}`,
          data,
        };
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: `E2B exec exception: ${(err as Error).message}` };
    } finally {
      // cleanup garanti même en cas d'exception. kill() peut throw si le
      // sandbox est déjà mort — best-effort, ignore.
      try {
        await sandbox.kill();
      } catch {
        /* ignore */
      }
    }
  }
}
