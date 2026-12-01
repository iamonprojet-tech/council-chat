// B2 (frontier) — Driver agentique sur le CLI Claude / abonnement Max (GRATUIT).
//
// Remplace OpenRouterToolDriver (Opus 4.8 facturé au token) par le CLI `claude`
// qui tourne sur l'abonnement Max. Même contrat `ToolDriver.complete()` → la
// boucle `loop.ts` est INCHANGÉE (ASI01, requires_confirm pause/reprise, audit,
// caps restent intacts côté boby).
//
// Mécanique (cf. CDC B2, proto validé) :
//   1. boby écrit un fichier de specs + un `--mcp-config` pointant sur le serveur
//      MCP inerte (`mcp_tool_server.ts`) qui expose les outils en `mcp__boby__*`.
//   2. spawn `claude -p --strict-mcp-config --mcp-config … --allowedTools
//      "mcp__boby__*" --output-format stream-json --model opus`.
//   3. On lit le flux stream-json : au PREMIER `tool_use` d'un message assistant
//      on CAPTURE (name+input) et on TUE le process — Claude n'exécute jamais
//      l'outil. boby (loop.ts) exécute réellement avec ses garde-fous.
//   4. Si l'assistant conclut en TEXTE (aucun tool_use) → réponse finale.
//
// Sécurité : surface verrouillée `mcp__boby__*` (--strict-mcp-config ignore les
// MCP utilisateur), denylist explicite des outils natifs (Bash/Write/…), aucune
// exécution dans le serveur MCP. Capture-and-stop = boby reste autorisateur.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolDriver } from "./driver.ts";
import type {
  ChatWithToolsResult,
  OpenAITool,
  ToolCall,
} from "../connectors/openrouter_base.ts";
import { runInSandbox, type SandboxRunOptions, type SandboxRunResult } from "../jobs/docker-sandbox.ts";
import { EgressContainmentError, isEgressEnabled } from "../sandbox/egress.ts";
import { dataPath } from "../data_root.ts";
import { suivreEnfant } from "../connectors/process.ts";
import { registerCliRun } from "../cli_hooks/bridge.ts";
import type { CliRunHandle } from "../cli_hooks/server.ts";

/** Préfixe MCP imposé par le CLI : un serveur "boby" expose `mcp__boby__<tool>`. */
const MCP_PREFIX = "mcp__boby__";

/** Outils natifs du CLI explicitement INTERDITS (defense-in-depth, audit Codex). */
const DISALLOWED_NATIVE =
  "Bash,Edit,Write,Read,WebSearch,WebFetch,Glob,Grep,Task,NotebookEdit,KillShell";

const DEFAULT_TIMEOUT_MS = 120_000;
const __dirname = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = join(__dirname, "mcp_tool_server.ts");

/** Un bloc de contenu d'un message assistant stream-json. */
interface AssistantBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

/** Résultat d'un parse de flux : action capturée OU réponse finale. */
export interface ParsedAction {
  /** Texte accumulé (visible). */
  content: string;
  /** Reasoning éventuel. */
  thinking: string;
  /** tool_use capturés (vide ⇒ réponse finale). */
  tool_calls: ToolCall[];
  /** true dès qu'un tool_use est vu → l'appelant doit TUER le process. */
  shouldStop: boolean;
}

/** Strippe `mcp__boby__` → fnName attendu par loop.ts (reverseMap). */
export function stripMcpPrefix(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

/**
 * Réduit les events stream-json déjà parsés en une action. PURE (testable sans
 * spawn). Parcourt les events ; au premier message `assistant` contenant un
 * `tool_use`, renvoie shouldStop=true avec les tool_calls de CE message. Si on
 * atteint un event `result` sans tool_use, c'est la réponse finale.
 */
export function reduceStreamEvents(events: Array<Record<string, unknown>>): ParsedAction {
  let content = "";
  let thinking = "";
  for (const ev of events) {
    const type = ev.type;
    if (type === "assistant") {
      const message = ev.message as { content?: AssistantBlock[] } | undefined;
      const blocks = Array.isArray(message?.content) ? message!.content : [];
      const toolCalls: ToolCall[] = [];
      let msgText = "";
      let msgThinking = "";
      for (const b of blocks) {
        if (b.type === "text" && typeof b.text === "string") {
          msgText += b.text;
        } else if (b.type === "thinking" && typeof b.thinking === "string") {
          msgThinking += b.thinking;
        } else if (b.type === "tool_use" && typeof b.name === "string") {
          // SEULS les outils boby (`mcp__boby__*`) sont des ACTIONS à capturer.
          // Le CLI Claude DIFFÈRE les schémas MCP : Claude appelle d'abord le
          // tool natif `ToolSearch` (et autres outils du harness) pour les
          // charger. Ces appels natifs s'exécutent DANS le CLI (inoffensifs :
          // Bash/Write/… sont en denylist) — on les IGNORE et on continue à
          // lire le flux jusqu'au vrai `mcp__boby__*`.
          if (!b.name.startsWith(MCP_PREFIX)) continue;
          let args = "{}";
          try {
            args = JSON.stringify(b.input ?? {});
          } catch {
            args = "{}";
          }
          toolCalls.push({
            id: typeof b.id === "string" && b.id.length > 0 ? b.id : `call_${toolCalls.length}`,
            name: stripMcpPrefix(b.name),
            arguments: args,
          });
        }
      }
      content += msgText;
      thinking += msgThinking;
      if (toolCalls.length > 0) {
        // ACTION capturée → on s'arrête ici (boby exécutera).
        return { content, thinking, tool_calls: toolCalls, shouldStop: true };
      }
    } else if (type === "result") {
      // Fin de session sans tool_use → réponse finale. Le champ `result`
      // contient le texte final (fallback sur le contenu accumulé).
      const r = typeof ev.result === "string" ? ev.result : "";
      return {
        content: r.length > 0 ? r : content,
        thinking,
        tool_calls: [],
        shouldStop: true,
      };
    }
  }
  // Flux épuisé sans terminal explicite : on rend ce qu'on a (réponse finale).
  return { content, thinking, tool_calls: [], shouldStop: false };
}

/**
 * Aplatit les messages OpenAI en un prompt texte unique pour `claude -p`.
 * `agentic` (défaut true) ajoute le suffixe [Instruction] qui pousse le modèle à
 * appeler un outil MCP ou répondre. En NON-agentique (tools=[], ex: routeur
 * cerveau) on l'OMET : il polluerait une tâche de classification pure qui doit
 * sortir un JSON (audit Codex 6-juin — sinon le routeur est tiré vers un
 * tool-call au lieu du JSON attendu par BRAIN_SYSTEM_PROMPT).
 */
export function flattenMessagesForCli(
  messages: Array<Record<string, unknown>>,
  opts: { agentic?: boolean } = {},
): {
  systemPrompt: string;
  userPrompt: string;
} {
  const agentic = opts.agentic ?? true;
  const systemParts: string[] = [];
  const convParts: string[] = [];
  for (const m of messages) {
    const role = m.role;
    const content = typeof m.content === "string" ? m.content : "";
    if (role === "system") {
      if (content) systemParts.push(content);
    } else if (role === "user") {
      convParts.push(`[Bibi]\n${content}`);
    } else if (role === "assistant") {
      if (content) convParts.push(`[Toi — précédemment]\n${content}`);
      const tcs = m.tool_calls as
        | Array<{ id?: string; function?: { name?: string; arguments?: string } }>
        | undefined;
      if (Array.isArray(tcs)) {
        for (const tc of tcs) {
          const n = tc.function?.name ?? "?";
          const a = tc.function?.arguments ?? "{}";
          convParts.push(`[Toi — tu as appelé l'outil ${n} avec ${a}]`);
        }
      }
    } else if (role === "tool") {
      const id = typeof m.tool_call_id === "string" ? m.tool_call_id : "";
      convParts.push(`[Résultat de l'outil ${id}]\n${content}`);
    }
  }
  const conv = convParts.join("\n\n");
  const userPrompt = agentic
    ? conv +
      `\n\n[Instruction] Décide la prochaine action : soit appelle UN outil ` +
      `(mcp__boby__*) pour avancer, soit — si l'objectif est atteint ou impossible — ` +
      `réponds en texte final concis SANS appeler d'outil.`
    : conv;
  return { systemPrompt: systemParts.join("\n\n"), userPrompt };
}

export interface ClaudeCliDriverOptions {
  /** Binaire CLI (défaut `claude`, override pour tests). */
  cli?: string;
  /** Modèle (défaut `opus` = dernier Opus du Max). */
  model?: string;
  timeoutMs?: number;
  /** Dépendances injectables pour tests; les appels produit gardent les défauts sûrs. */
  sandboxRunner?: (opts: SandboxRunOptions) => Promise<SandboxRunResult>;
  sourceEnv?: NodeJS.ProcessEnv;
}

export class ClaudeCliToolDriver implements ToolDriver {
  readonly identity: import("./identity.ts").DriverIdentity;
  readonly model: string;
  private readonly cli: string;
  private readonly timeoutMs: number;
  private readonly sandboxRunner: (opts: SandboxRunOptions) => Promise<SandboxRunResult>;
  private readonly sourceEnv: NodeJS.ProcessEnv;

  constructor(opts?: ClaudeCliDriverOptions) {
    this.cli = opts?.cli ?? process.env.CLAUDE_CLI ?? "claude";
    // `opus` = alias "dernier Opus" du CLI = claude-opus-5 (Max, gratuit).
    this.model = opts?.model ?? process.env.CLAUDE_CLI_MODEL ?? "opus";
    this.identity = { version: 1, provider: "cli", model: this.model, executable: this.cli };
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.sandboxRunner = opts?.sandboxRunner ?? runInSandbox;
    this.sourceEnv = opts?.sourceEnv ?? process.env;
  }

  async complete(
    messages: Array<Record<string, unknown>>,
    tools: OpenAITool[],
    signal?: AbortSignal,
    runId?: string,
  ): Promise<ChatWithToolsResult> {
    const agentic = tools.length > 0;

    // NON-AGENTIQUE (tools=[], seul appelant = le routeur cerveau via
    // brain_router.ts) : appel `claude -p` texte pur, AUCUNE plomberie MCP (pas
    // de specs/mcp-config, pas de --strict-mcp-config/--mcp-config/--allowedTools).
    // On GARDE --disallowedTools + --permission-mode default (audit Codex MEDIUM
    // 6-juin : sans ça, le claude -p nu pourrait toucher les outils natifs
    // Bash/Read). Le suffixe [Instruction] est omis (flatten {agentic:false}).
    // Invariant (audit LOW) : la boucle agentique (loop.ts) passe TOUJOURS des
    // outils réels → agentic=true là-bas, chemin ci-dessous strictement inchangé ;
    // et un appel agentique sans outil n'aurait de toute façon rien à appeler →
    // non-agentique est le comportement correct, pas un bug silencieux.
    if (!agentic) {
      const { systemPrompt, userPrompt } = flattenMessagesForCli(messages, { agentic: false });
      const args = [
        "-p",
        "--model",
        this.model,
        "--disallowedTools",
        DISALLOWED_NATIVE,
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "default",
      ];
      if (systemPrompt) args.push("--append-system-prompt", systemPrompt);
      const action = await this.spawnAndCapture(args, userPrompt, signal);
      return {
        content: action.content,
        thinking: action.thinking,
        tool_calls: action.tool_calls,
        finish_reason: action.tool_calls.length > 0 ? "tool_calls" : "stop",
      };
    }

    const dir = this.makeTransportWorkspace();
    const specsPath = join(dir, "specs.json");
    const mcpConfigPath = join(dir, "mcp-config.json");
    try {
      // Specs MCP = le champ `function` de chaque OpenAITool (name/desc/params).
      const specs = tools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
      }));
      writeFileSync(specsPath, JSON.stringify(specs));
      const contained = isEgressEnabled();
      if (contained) copyFileSync(MCP_SERVER_PATH, join(dir, "mcp_tool_server.ts"));
      writeFileSync(
        mcpConfigPath,
        JSON.stringify({
          mcpServers: {
            boby: contained
              ? { command: "node", args: ["/workspace/mcp_tool_server.ts", "/workspace/specs.json"] }
              : { command: process.execPath, args: [MCP_SERVER_PATH, specsPath] },
          },
        }),
      );

      const { systemPrompt, userPrompt } = flattenMessagesForCli(messages);
      const cliMcpConfigPath = contained ? "/workspace/mcp-config.json" : mcpConfigPath;
      const args = [
        "-p",
        "--model",
        this.model,
        "--strict-mcp-config",
        "--mcp-config",
        cliMcpConfigPath,
        "--allowedTools",
        `${MCP_PREFIX}*`,
        "--disallowedTools",
        DISALLOWED_NATIVE,
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "default",
      ];
      if (systemPrompt) args.push("--append-system-prompt", systemPrompt);

      const action = await this.spawnAndCapture(args, userPrompt, signal, dir, runId);
      return {
        content: action.content,
        thinking: action.thinking,
        tool_calls: action.tool_calls,
        finish_reason: action.tool_calls.length > 0 ? "tool_calls" : "stop",
      };
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup */
      }
    }
  }

  /**
   * Spawn `claude`, feed le prompt sur stdin, lit le flux JSONL stream-json,
   * et résout dès qu'une action est capturée (tue alors le process) ou à la fin.
   */
  private spawnAndCapture(
    args: string[],
    stdinPrompt: string,
    signal?: AbortSignal,
    transportWorkspace?: string,
    parentRunId?: string,
  ): Promise<ParsedAction> {
    // Spec 008 — observabilité seule (capture-and-stop inchangé : PreToolUse peut ne
    // jamais arriver) ; null tant que `cli_hooks.enabled` est OFF (argv/env inchangés).
    const hooks = registerCliRun({
      runId: `agentic-${randomUUID()}`,
      kind: "agentic",
      observeOnly: true,
      agent: "claude",
      parentRunId,
    });
    if (isEgressEnabled()) {
      return this.runContained(args, stdinPrompt, signal, transportWorkspace, hooks)
        .finally(() => hooks?.finish(null));
    }
    return new Promise<ParsedAction>((resolvePromise, reject) => {
      const child = spawn(this.cli, hooks ? [...args, ...hooks.host.args] : args, {
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        ...(hooks ? { env: { ...process.env, ...hooks.host.env } } : {}),
      });
      suivreEnfant(child);
      const pid = child.pid;
      let buffer = "";
      const events: Array<Record<string, unknown>> = [];
      let settled = false;
      let stderr = "";

      const killTree = () => {
        if (pid === undefined) return;
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* déjà mort */
          }
        }
      };

      const finish = (action: ParsedAction) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        killTree();
        hooks?.finish(null);
        resolvePromise(action);
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        killTree();
        hooks?.finish(null);
        reject(err);
      };

      const onAbort = () => fail(new Error("driver CLI aborté"));
      if (signal) {
        if (signal.aborted) {
          killTree();
          return reject(new Error("driver CLI aborté"));
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const timer = setTimeout(
        () => fail(new Error(`driver CLI: timeout ${this.timeoutMs}ms`)),
        this.timeoutMs,
      );

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line.length === 0) continue;
          let ev: Record<string, unknown>;
          try {
            ev = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue; // ligne non-JSON : ignore
          }
          events.push(ev);
          hooks?.observeOutputLine(line);
          // Réduction incrémentale : dès qu'une action est prête, on s'arrête.
          const action = reduceStreamEvents(events);
          if (action.shouldStop) finish(action);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c: string) => {
        stderr += c;
      });

      child.on("error", (err) => fail(err));
      child.on("close", (code) => {
        if (settled) return;
        // Flux terminé sans event terminal : on rend ce qu'on a, ou on échoue.
        const action = reduceStreamEvents(events);
        if (action.content.length > 0 || action.tool_calls.length > 0) {
          finish(action);
        } else {
          fail(new Error(`claude CLI a fini (code ${code}) sans sortie exploitable: ${stderr.slice(0, 300)}`));
        }
      });

      // Prompt sur stdin (évite un argv géant), puis EOF.
      child.stdin.on("error", () => {}); // EPIPE : le code de sortie porte l'échec
      try {
        child.stdin.end(stdinPrompt);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** Racine visible du daemon en production (PrivateTmp), jetable ailleurs. */
  private makeTransportWorkspace(): string {
    const root = this.sourceEnv.BOBY_AGENTIC_SANDBOX_INPUT_DIR?.trim() ||
      (this.sourceEnv.NODE_ENV === "production"
        ? dataPath("agentic-inputs")
        : tmpdir());
    mkdirSync(root, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(root, "boby-agentic-cli-"));
  }

  /**
   * Transport egress contenu. `runInSandbox` ne rend qu'après extinction de la
   * cage, teardown du gateway et journal lifecycle propre; aucune action n'est
   * livrée avant cette preuve.
   */
  private async runContained(
    args: string[],
    stdinPrompt: string,
    externalSignal?: AbortSignal,
    transportWorkspace?: string,
    hooks: CliRunHandle | null = null,
  ): Promise<ParsedAction> {
    const apiKey = this.sourceEnv.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) throw new EgressContainmentError("ANTHROPIC_API_KEY absente pour le gateway de cage");

    const ownedWorkspace = transportWorkspace === undefined;
    const workspace = transportWorkspace ?? this.makeTransportWorkspace();
    const internalStop = new AbortController();
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, internalStop.signal])
      : internalStop.signal;
    const events: Array<Record<string, unknown>> = [];
    let buffer = "";
    let captured: ParsedAction | null = null;
    let sandboxCompleted = false;
    let toolStopRequested = false;
    const consume = (chunk: string): void => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          events.push(JSON.parse(line) as Record<string, unknown>);
        } catch {
          continue;
        }
        hooks?.observeOutputLine(line);
        const action = reduceStreamEvents(events);
        if (action.shouldStop && captured === null) {
          captured = action;
          // Un event `result` est déjà terminal : le CLI doit finir
          // naturellement pour que Docker rende une issue causale connue.
          // Seul un tool_use exige capture-and-stop avant toute exécution MCP.
          if (action.tool_calls.length > 0 && !sandboxCompleted) {
            toolStopRequested = true;
            internalStop.abort();
          }
        }
      }
    };

    const gatewayMaxRequests = Number(this.sourceEnv.BOBY_SANDBOX_GW_MAX_REQUESTS || 200);
    const boundedGatewayMaxRequests = Number.isSafeInteger(gatewayMaxRequests) && gatewayMaxRequests > 0
      ? gatewayMaxRequests
      : 200;
    try {
      const result = await this.sandboxRunner({
        dockerBin: this.sourceEnv.BOBY_EXECUTOR_DOCKER_BIN?.trim() || "docker",
        worktreePath: workspace,
        workspaceMode: "ro",
        command: "claude",
        args: hooks ? [...args, ...hooks.cage.args] : args,
        stdin: stdinPrompt,
        ...(hooks ? { env: hooks.cage.env, hookBridge: hooks.cage.mount } : {}),
        timeoutMs: this.timeoutMs,
        imageTag: this.sourceEnv.BOBY_SANDBOX_AGENT_IMAGE ?? "boby/sandbox-agent-claude:v1",
        noSudo: true,
        requireRootless: true,
        user: "rootless",
        signal,
        onStdout: consume,
        egressGateway: {
          apiKey,
          keyDir: this.sourceEnv.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() ||
            dataPath("sandbox-gw-tmp"),
          maxRequests: boundedGatewayMaxRequests,
          provider: "anthropic",
        },
      });
      sandboxCompleted = true;
      if (result.transportUnknown) {
        throw new EgressContainmentError(
          `transport Docker non prouvé (${result.transportUnknownKind ?? "inconnu"})`,
        );
      }
      if (externalSignal?.aborted) throw new Error("driver CLI aborté");
      if (result.timedOut) throw new Error(`driver CLI: timeout ${this.timeoutMs}ms`);
      if (result.error) throw result.error;
      if (!captured) consume(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
      const action = captured as ParsedAction | null;
      const intentionalToolStop = toolStopRequested && action !== null && action.tool_calls.length > 0;
      if (
        !intentionalToolStop &&
        (result.exitCode !== 0 || result.signal !== null || result.cancelled)
      ) {
        throw new Error(
          `cage CLI terminée sans succès (code ${String(result.exitCode)}` +
          `${result.signal ? `, signal ${result.signal}` : ""}` +
          `${result.cancelled ? ", annulée" : ""})`,
        );
      }
      if (action) return action;
      const reduced = reduceStreamEvents(events);
      if (reduced.content.length > 0 || reduced.tool_calls.length > 0) return reduced;
      throw new Error(
        `claude CLI a fini (code ${result.exitCode}) sans sortie exploitable: ${result.stderr.slice(0, 300)}`,
      );
    } finally {
      if (ownedWorkspace) rmSync(workspace, { recursive: true, force: true });
    }
  }
}

/** Fabrique le driver CLI; si le containment est requis, la clé gateway est vérifiée au run. */
export function resolveCliDriver(opts?: ClaudeCliDriverOptions): ClaudeCliToolDriver {
  return new ClaudeCliToolDriver(opts);
}
