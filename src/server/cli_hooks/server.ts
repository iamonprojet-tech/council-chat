// Spec 008 — HookBridgeServer : un seul socket Unix pour tous les runs CLI.
//
// Cycle d'un run :
//   registerRun()  → dossier run 0755 (shim 0555 + settings 0444 : aucun secret dedans, le
//                    jeton ne voyage qu'en env ; lisible par l'agent UID 65532 de la cage RW,
//                    cf. deploy/sandbox/workspace-supervisor.sh — l'isolation hôte tient par
//                    runs/ 0700), jeton 32 octets (stocké haché), ligne cli_hook_runs,
//                    poignée pour le site de spawn ;
//   trames         → validation (frame.ts), jeton en temps constant, décision
//                    (policy.ts), machine d'état (state.ts), persistance redigée,
//                    événements WS cli.hook / cli.state / cli.context, réponse au shim ;
//   recordResult() → `result` stream-json : session_id et coût (source de vérité), budget ;
//   finishRun()    → `close` du processus (autoritaire) : état ended, dossier supprimé,
//                    trames tardives rejetées et comptées.
//
// Robustesse : observabilité = fail-open côté shim ; une trame invalide (JSON,
// bornes, run inconnu, jeton, erreur interne) reçoit une réponse de REJET
// `{ boby_rejected: true, reason }` — jamais `{}`, qui vaudrait « allow » : le shim
// la convertit en deny motivé (enforce, PreToolUse) ou en silence (observe) ;
// ≤ 2 000 événements stockés par run puis `dropped` (les DÉCISIONS continuent,
// seule la timeline est coupée) ; trame > 256 Kio rejetée ; décision synchrone
// (< 50 ms : quelques SELECT + regex).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";

import { isAutonomyHalted } from "../autonomy/halt.ts";
import { getDailyBudgetUsd, getDailyCostUsd, recordAgentCallCost, type AgentName, type CallKind } from "../billing/budget.ts";
import { dataPath } from "../data_root.ts";
import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import type { Emit } from "../protocol.ts";
import { pushTrigger } from "../push/triggers.ts";
import { bureauObject } from "../bureau_object.ts";
import { redactDeep, redactText } from "../redact.ts";
import { getCliHooksLoopCap } from "./config.ts";
import { FRAME_MAX_BYTES, RUN_ID_PATTERN, clampStoredPayload, parseFrame, type HookPayload } from "./frame.ts";
import { CLI_RUN_KINDS, decideHook, type CliRunKind, type PolicyDeps } from "./policy.ts";
import { buildClaudeHookSettings } from "./settings.ts";
import { SHIM_FILENAME, writeShim } from "./shim.ts";
import { WAITING_STATES, nextRunState, type CliRunState } from "./state.ts";
import {
  getCliHookRun,
  insertCliHookEvent,
  insertCliHookRun,
  setExecutorRunCliSessionId,
  updateCliHookRun,
  type CliHookRunView,
} from "./store.ts";
import { parseClaudeResultLine, parseStatusPayload, type ClaudeResult } from "./telemetry.ts";

export const MAX_EVENTS_PER_RUN = 2000;
export const SOCKET_PATH_MAX_BYTES = 100;
/** Chemins vus DEPUIS la cage Docker (bind-mounts posés par docker-sandbox.ts). */
export const CAGE_SOCKET_PATH = "/run/boby/hooks.sock";
export const CAGE_SHIM_DIR = "/run/boby/shim";
const CAGE_NODE = "node";
const SETTINGS_HOST = "settings.json";
const SETTINGS_CAGE = "settings.cage.json";
const ENDED_CONTEXTS_KEPT = 500;

export interface CliRunBilling {
  agent: AgentName;
  kind: CallKind;
  /** Estimation déjà comptée par `recordAgentCall` avant le spawn (jobs, council) ; absent = rien compté. */
  estimatedUsd?: number;
}

export interface RegisterRunInput {
  runId: string;
  kind: CliRunKind;
  enforce: boolean;
  billing?: CliRunBilling;
  /** IA qui agit (identifiant de connecteur, ex. `claude`) ; absente si le site ne la connaît pas. */
  agent?: string;
  /** Kind `agentic` : run agentique piloté. */
  parentRunId?: string;
}

export interface CliRunInjection {
  /** `["--settings", settingsPath]` — à ajouter en fin d'argv (le CLI accepte les options après le prompt). */
  args: string[];
  /** BOBY_HOOK_SOCK / BOBY_HOOK_RUN / BOBY_HOOK_TOKEN, à fusionner dans l'env filtré du spawn. */
  env: Record<string, string>;
  /** Chemin du fichier settings tel que vu par le processus `claude`. */
  settingsPath: string;
}

export interface CliRunSnapshot {
  runId: string;
  kind: CliRunKind;
  state: CliRunState;
  sessionId: string | null;
  costUsd: number | null;
  deniedCount: number;
}

/** Poignée rendue au site de spawn : tout ce qu'il faut pour lancer, observer et clore. */
export interface CliRunHandle {
  runId: string;
  kind: CliRunKind;
  enforce: boolean;
  /** Processus `claude` lancé sur l'hôte. */
  host: CliRunInjection;
  /** Processus `claude` lancé dans la cage Docker (socket + shim bind-montés). */
  cage: CliRunInjection & { mount: { socketPath: string; shimDir: string } };
  /** Une ligne de stdout `stream-json`/`json` : capture l'événement `result`. */
  observeOutputLine(line: string): void;
  /** Sortie complète (plusieurs lignes). */
  observeOutput(text: string): void;
  snapshot(): CliRunSnapshot;
  /** `close` du processus : autoritaire. Idempotent. */
  finish(exitCode: number | null): void;
}

export interface HookBridgeDeps {
  emit: Emit;
  now?: () => Date;
  policy?: Partial<PolicyDeps>;
  loopCap?: () => number;
  pushWaiting?: (input: { title: string; body: string; tag: string }) => void;
  audit?: (kind: string, actor: string, payload: Record<string, unknown>) => void;
  /** `estimatedAt` : début du run, heure de l'estimation que corrige `usd` (jauges, usage/quotas.ts). */
  recordCost?: (agent: AgentName, kind: CallKind, usd: number, alreadyCounted: boolean, estimatedAt?: string) => void;
  /** Racine des dossiers run (défaut `<data>/cli-hooks/runs`). */
  runsRoot?: string;
  /** Node qui exécute le shim sur l'hôte (défaut `process.execPath`). */
  nodePath?: string;
}

interface RunContext {
  runId: string;
  kind: CliRunKind;
  enforce: boolean;
  tokenHash: Buffer;
  dir: string;
  billing: CliRunBilling | null;
  /** `agent` et `parentRunId` repris sur chaque événement `cli.*` (Bureau : quelle IA agit). */
  who: { agent?: string; parentRunId?: string };
  startedAt: string;
  seq: number;
  stored: number;
  dropped: number;
  denied: number;
  repeatMax: number;
  lastKey: string | null;
  repeatCount: number;
  state: CliRunState;
  sessionId: string | null;
  costUsd: number | null;
  context: { usedTokens: number; windowSize: number; usedPct: number } | null;
  pushed: Set<CliRunState>;
  billed: boolean;
  ended: boolean;
}

function sha256(input: string): Buffer {
  return createHash("sha256").update(input).digest();
}

/**
 * Réponse à une trame REJETÉE. Distincte de `{}` (= allow pour le CLI) : le shim ne la
 * relaie jamais telle quelle, il la convertit en `permissionDecision: "deny"` motivé en
 * enforce sur PreToolUse, et en sortie vide sinon (fail-open en observabilité).
 */
export function rejectedResponse(reason: string): string {
  return JSON.stringify({ boby_rejected: true, reason });
}

export function defaultSocketPath(): string {
  return dataPath("cli-hooks", "bridge.sock");
}

export function defaultRunsRoot(): string {
  return dataPath("cli-hooks", "runs");
}

/** Supprime tous les dossiers run (orphelins par construction au boot : aucun run ne survit au processus). */
export function gcOrphanRunDirs(runsRoot: string): number {
  let entries: string[];
  try {
    entries = readdirSync(runsRoot);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (!RUN_ID_PATTERN.test(name)) continue;
    try {
      rmSync(join(runsRoot, name), { recursive: true, force: true });
      removed += 1;
    } catch {
      /* best-effort */
    }
  }
  return removed;
}

export class HookBridgeServer {
  private readonly deps: Required<Pick<HookBridgeDeps, "emit" | "now" | "loopCap" | "pushWaiting" | "audit" | "recordCost" | "runsRoot" | "nodePath">> & { policy: Partial<PolicyDeps> };
  private readonly runs = new Map<string, RunContext>();
  private readonly endedOrder: string[] = [];
  private server: Server | null = null;
  private path: string | null = null;
  private rejected = 0;

  constructor(deps: HookBridgeDeps) {
    this.deps = {
      emit: deps.emit,
      now: deps.now ?? (() => new Date()),
      policy: deps.policy ?? {
        isHalted: isAutonomyHalted,
        dailyCostUsd: () => getDailyCostUsd(),
        dailyBudgetUsd: getDailyBudgetUsd,
      },
      loopCap: deps.loopCap ?? getCliHooksLoopCap,
      pushWaiting: deps.pushWaiting ?? ((input) => { pushTrigger(input); }),
      audit: deps.audit ?? ((kind, actor, payload) => { insertAuditEvent(kind, actor, payload); }),
      recordCost: deps.recordCost ?? recordAgentCallCost,
      runsRoot: deps.runsRoot ?? defaultRunsRoot(),
      nodePath: deps.nodePath ?? process.execPath,
    };
  }

  get listening(): boolean {
    return this.server !== null && this.server.listening;
  }

  get socketPath(): string | null {
    return this.path;
  }

  get rejectedFrames(): number {
    return this.rejected;
  }

  get activeRunCount(): number {
    let n = 0;
    for (const ctx of this.runs.values()) if (!ctx.ended) n += 1;
    return n;
  }

  isActive(runId: string): boolean {
    const ctx = this.runs.get(runId);
    return ctx !== undefined && !ctx.ended;
  }

  /**
   * Ouvre le socket Unix : répertoire 0700 (barrière côté hôte), socket 0666 — connect()
   * exige le droit d'écriture sur l'inode et l'agent UID 65532 de la cage RW l'atteint par
   * bind-mount direct, sans traverser le répertoire. Un socket orphelin est remplacé.
   */
  async start(socketPath: string): Promise<void> {
    if (this.server) throw new Error("HookBridgeServer déjà démarré");
    if (Buffer.byteLength(socketPath, "utf8") > SOCKET_PATH_MAX_BYTES) {
      throw new Error(`chemin de socket > ${SOCKET_PATH_MAX_BYTES} octets : ${socketPath}`);
    }
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    chmodSync(dirname(socketPath), 0o700);
    if (existsSync(socketPath)) unlinkSync(socketPath);
    mkdirSync(this.deps.runsRoot, { recursive: true, mode: 0o700 });
    chmodSync(this.deps.runsRoot, 0o700);
    const server = createServer((socket) => this.onConnection(socket));
    server.on("error", (error) => log("error", { msg: "cli_hooks.bridge.socket_error", error: String(error).slice(0, 200) }));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    chmodSync(socketPath, 0o666);
    this.server = server;
    this.path = socketPath;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (this.path && existsSync(this.path)) {
      try { unlinkSync(this.path); } catch { /* déjà parti */ }
    }
    for (const ctx of this.runs.values()) if (!ctx.ended) this.finishRun(ctx.runId, null);
  }

  private onConnection(socket: Socket): void {
    let buffer = "";
    let done = false;
    socket.setEncoding("utf8");
    socket.on("error", () => { /* shim parti */ });
    socket.on("data", (chunk: string) => {
      if (done) return;
      buffer += chunk;
      const nl = buffer.indexOf("\n");
      if (nl < 0) {
        if (Buffer.byteLength(buffer, "utf8") > FRAME_MAX_BYTES) {
          done = true;
          socket.end(`${this.reject(`trame > ${FRAME_MAX_BYTES / 1024} Kio`)}\n`);
        }
        return;
      }
      done = true;
      const line = buffer.slice(0, nl);
      buffer = "";
      let response: string;
      try {
        response = this.handleFrame(line);
      } catch (error) {
        // Jamais d'exception vers le shim : rejet explicite (deny en enforce PreToolUse,
        // silence en observabilité) — pas `{}`, qui vaudrait allow.
        response = this.reject("erreur interne du pont");
        log("error", { msg: "cli_hooks.bridge.frame_error", error: String(error).slice(0, 200) });
      }
      socket.end(`${response}\n`);
    });
  }

  /** Traite UNE trame NDJSON et renvoie la ligne de réponse (sans `\n`). Synchrone. */
  handleFrame(line: string): string {
    const parsed = parseFrame(line);
    if (!parsed.ok) return this.reject(parsed.error);
    const ctx = this.runs.get(parsed.runId);
    // Un seul motif pour run inconnu / terminé / jeton faux : rien à apprendre côté client.
    if (!ctx || ctx.ended) return this.reject("trame refusée (run ou jeton)");
    const given = sha256(parsed.token);
    if (!timingSafeEqual(given, ctx.tokenHash)) return this.reject("trame refusée (run ou jeton)");
    const hook = parsed.hook;
    if (hook.event === "Status") {
      this.onStatus(ctx, hook);
      return "{}";
    }
    return this.onHook(ctx, hook);
  }

  private reject(reason: string): string {
    this.rejected += 1;
    return rejectedResponse(reason);
  }

  private onStatus(ctx: RunContext, hook: HookPayload): void {
    const telemetry = parseStatusPayload(hook.raw);
    if (!telemetry) return;
    ctx.context = { usedTokens: telemetry.usedTokens, windowSize: telemetry.windowSize, usedPct: telemetry.usedPct };
    const patch: Parameters<typeof updateCliHookRun>[1] = {
      context_used: Math.round(telemetry.usedTokens),
      context_size: Math.round(telemetry.windowSize),
    };
    // Le `result` fait foi pour le coût ; la statusLine ne fait que le suivre en live.
    if (!ctx.billed && telemetry.costUsd !== null) {
      ctx.costUsd = telemetry.costUsd;
      patch.cost_usd = telemetry.costUsd;
    }
    if (telemetry.tokensIn !== null) patch.tokens_in = telemetry.tokensIn;
    if (telemetry.tokensOut !== null) patch.tokens_out = telemetry.tokensOut;
    updateCliHookRun(ctx.runId, patch);
    this.emitContext(ctx);
  }

  private emitContext(ctx: RunContext): void {
    this.deps.emit({
      type: "cli.context",
      runId: ctx.runId,
      ...ctx.who,
      usedTokens: ctx.context?.usedTokens ?? 0,
      windowSize: ctx.context?.windowSize ?? 0,
      usedPct: ctx.context?.usedPct ?? 0,
      costUsd: ctx.costUsd,
    });
  }

  private onHook(ctx: RunContext, hook: HookPayload): string {
    const ts = this.deps.now().toISOString();
    ctx.seq += 1;
    const seq = ctx.seq;
    const patch: Parameters<typeof updateCliHookRun>[1] = { event_count: seq };

    if (hook.sessionId && hook.sessionId !== ctx.sessionId) this.setSessionId(ctx, hook.sessionId, patch);

    if (hook.event === "PreToolUse") {
      let serialized = "";
      try { serialized = JSON.stringify(hook.toolInput) ?? ""; } catch { serialized = "[non sérialisable]"; }
      const key = `${hook.toolName ?? ""}\n${sha256(serialized).toString("hex")}`;
      ctx.repeatCount = key === ctx.lastKey ? ctx.repeatCount + 1 : 1;
      ctx.lastKey = key;
      if (ctx.repeatCount > ctx.repeatMax) {
        ctx.repeatMax = ctx.repeatCount;
        patch.repeat_max = ctx.repeatMax;
      }
    }

    const decision = decideHook({
      kind: ctx.kind,
      enforce: ctx.enforce,
      event: hook.event,
      toolName: hook.toolName,
      toolInput: hook.toolInput,
      repeatCount: ctx.repeatCount,
      loopCap: this.safeLoopCap(),
    }, this.deps.policy);
    const wsDecision: "allow" | "deny" = decision.verdict === "allow" ? "allow" : "deny";
    if (decision.verdict !== "allow") {
      ctx.denied += 1;
      patch.denied_count = ctx.denied;
      if (decision.audit) {
        this.safeAudit(decision.audit, {
          runId: ctx.runId,
          kind: ctx.kind,
          event: hook.event,
          decision: wsDecision,
          reason: decision.reason,
          enforce: ctx.enforce,
          denied_count: ctx.denied,
          repeat_count: hook.event === "PreToolUse" ? ctx.repeatCount : 0,
        });
      }
    }

    const next = nextRunState(ctx.state, hook.event, hook.raw);
    if (next && next !== "registered") {
      ctx.state = next;
      patch.state = next;
      this.emitState(ctx, hook);
    }

    if (ctx.stored < MAX_EVENTS_PER_RUN) {
      ctx.stored += 1;
      const safeTool = hook.toolName ? redactText(hook.toolName) : null;
      insertCliHookEvent({
        runId: ctx.runId,
        seq,
        ts,
        event: hook.event,
        toolName: safeTool,
        decision: hook.event === "PreToolUse" || decision.verdict !== "allow" ? wsDecision : null,
        payloadJson: clampStoredPayload(redactDeep(hook.raw)),
      });
      this.deps.emit({
        type: "cli.hook",
        runId: ctx.runId,
        kind: ctx.kind,
        ...ctx.who,
        seq,
        ts,
        event: hook.event,
        ...(safeTool ? { toolName: safeTool } : {}),
        ...(hook.toolUseId ? { toolUseId: redactText(hook.toolUseId) } : {}),
        ...(hook.event === "PreToolUse" || decision.verdict !== "allow" ? { decision: wsDecision } : {}),
        ...(decision.reason ? { reason: redactText(decision.reason) } : {}),
        ...this.objectOf(hook),
        // Sous-agent lancé en arrière-plan : l'outil rend la main tout de suite, le travail continue jusqu'à `SubagentStop`.
        ...(hook.event === "PostToolUse" && (hook.raw as { tool_response?: { isAsync?: unknown } } | null)?.tool_response?.isAsync === true ? { background: true as const } : {}),
      });
    } else {
      ctx.dropped += 1;
      patch.dropped = ctx.dropped;
    }
    updateCliHookRun(ctx.runId, patch);
    return JSON.stringify(decision.response);
  }

  /** Objet court (D5) d'un `PreToolUse` : WebSocket seulement, jamais en base ni en journal. */
  private objectOf(hook: HookPayload): { object?: string } {
    if (hook.event !== "PreToolUse" || !hook.toolName) return {};
    const object = bureauObject(hook.toolName, hook.toolInput);
    return object ? { object } : {};
  }

  private setSessionId(ctx: RunContext, sessionId: string, patch: Parameters<typeof updateCliHookRun>[1]): void {
    ctx.sessionId = sessionId;
    patch.session_id = sessionId;
    if (ctx.kind === "executor") {
      try { setExecutorRunCliSessionId(ctx.runId, sessionId); } catch { /* run executor absent (tests) */ }
    }
  }

  private emitState(ctx: RunContext, hook: HookPayload | null): void {
    if (ctx.state === "registered") return;
    const notificationType = hook && hook.event === "Notification" && typeof hook.raw.notification_type === "string"
      ? hook.raw.notification_type
      : undefined;
    this.deps.emit({
      type: "cli.state",
      runId: ctx.runId,
      ...ctx.who,
      state: ctx.state,
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      ...(notificationType ? { notificationType: redactText(notificationType).slice(0, 64) } : {}),
    });
    if (WAITING_STATES.has(ctx.state) && !ctx.pushed.has(ctx.state)) {
      ctx.pushed.add(ctx.state);
      try {
        this.deps.pushWaiting({
          title: "boby — run en attente",
          body: ctx.state === "waiting_permission"
            ? `Le run ${ctx.kind} attend une permission d'outil.`
            : `Le run ${ctx.kind} attend une réponse humaine.`,
          tag: `cli-wait-${ctx.runId}`,
        });
      } catch { /* best-effort */ }
    }
  }

  private safeLoopCap(): number {
    try {
      return this.deps.loopCap();
    } catch {
      return 0;
    }
  }

  private safeAudit(kind: string, payload: Record<string, unknown>): void {
    try {
      this.deps.audit(kind, "system", payload);
    } catch (error) {
      log("error", { msg: "cli_hooks.audit_failed", kind, error: String(error).slice(0, 200) });
    }
  }

  /**
   * Enregistre un run : dossier 0755, shim 0555, settings 0444, jeton haché en base.
   * Ces fichiers ne contiennent aucun secret (le jeton ne voyage qu'en env) ; leurs bits
   * « autres » servent à l'agent UID 65532 de la cage RW (workspace-supervisor.sh →
   * setpriv), qui voit le dossier par bind-mount. Côté hôte, runs/ reste 0700.
   */
  registerRun(input: RegisterRunInput): CliRunHandle {
    if (!RUN_ID_PATTERN.test(input.runId)) throw new Error(`runId invalide : ${input.runId}`);
    if (!CLI_RUN_KINDS.includes(input.kind)) throw new Error(`kind invalide : ${String(input.kind)}`);
    const existing = this.runs.get(input.runId);
    if (existing && !existing.ended) throw new Error(`run déjà enregistré : ${input.runId}`);
    if (existing) this.runs.delete(input.runId);

    const token = randomBytes(32).toString("hex");
    const dir = join(this.deps.runsRoot, input.runId);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    chmodSync(dir, 0o755);
    const shimPath = writeShim(dir);
    const hostSettings = join(dir, SETTINGS_HOST);
    writeFileSync(
      hostSettings,
      JSON.stringify(buildClaudeHookSettings({ nodePath: this.deps.nodePath, shimPath, enforce: input.enforce }), null, 2),
      { mode: 0o444 },
    );
    chmodSync(hostSettings, 0o444);
    const cageSettings = join(dir, SETTINGS_CAGE);
    writeFileSync(
      cageSettings,
      JSON.stringify(buildClaudeHookSettings({
        nodePath: CAGE_NODE,
        shimPath: `${CAGE_SHIM_DIR}/${SHIM_FILENAME}`,
        enforce: input.enforce,
      }), null, 2),
      { mode: 0o444 },
    );
    chmodSync(cageSettings, 0o444);
    const startedAt = this.deps.now().toISOString();
    const tokenHash = sha256(token);
    insertCliHookRun({
      runId: input.runId,
      kind: input.kind,
      tokenSha256: tokenHash.toString("hex"),
      enforce: input.enforce,
      startedAt,
    });
    const ctx: RunContext = {
      runId: input.runId,
      kind: input.kind,
      enforce: input.enforce,
      tokenHash,
      dir,
      billing: input.billing ?? null,
      who: {
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
      },
      startedAt,
      seq: 0,
      stored: 0,
      dropped: 0,
      denied: 0,
      repeatMax: 0,
      lastKey: null,
      repeatCount: 0,
      state: "registered",
      sessionId: null,
      costUsd: null,
      context: null,
      pushed: new Set(),
      billed: false,
      ended: false,
    };
    this.runs.set(input.runId, ctx);
    const socketPath = this.path ?? defaultSocketPath();
    const self = this;
    return {
      runId: input.runId,
      kind: input.kind,
      enforce: input.enforce,
      host: {
        args: ["--settings", hostSettings],
        env: { BOBY_HOOK_SOCK: socketPath, BOBY_HOOK_RUN: input.runId, BOBY_HOOK_TOKEN: token },
        settingsPath: hostSettings,
      },
      cage: {
        args: ["--settings", `${CAGE_SHIM_DIR}/${SETTINGS_CAGE}`],
        env: { BOBY_HOOK_SOCK: CAGE_SOCKET_PATH, BOBY_HOOK_RUN: input.runId, BOBY_HOOK_TOKEN: token },
        settingsPath: `${CAGE_SHIM_DIR}/${SETTINGS_CAGE}`,
        mount: { socketPath, shimDir: dir },
      },
      observeOutputLine(line) {
        const result = parseClaudeResultLine(line);
        if (result) self.recordResult(input.runId, result);
      },
      observeOutput(text) {
        for (const line of text.split("\n")) {
          const result = parseClaudeResultLine(line);
          if (result) self.recordResult(input.runId, result);
        }
      },
      snapshot() {
        return self.snapshot(input.runId);
      },
      finish(exitCode) {
        self.finishRun(input.runId, exitCode);
      },
    };
  }

  snapshot(runId: string): CliRunSnapshot {
    const ctx = this.runs.get(runId);
    if (!ctx) {
      const row: CliHookRunView | null = getCliHookRun(runId);
      return {
        runId,
        kind: row?.kind ?? "executor",
        state: row?.state ?? "registered",
        sessionId: row?.session_id ?? null,
        costUsd: row?.cost_usd ?? null,
        deniedCount: row?.denied_count ?? 0,
      };
    }
    return {
      runId,
      kind: ctx.kind,
      state: ctx.state,
      sessionId: ctx.sessionId,
      costUsd: ctx.costUsd,
      deniedCount: ctx.denied,
    };
  }

  /** Événement `result` du stream-json : session_id et coût réel (source de vérité), budget. */
  recordResult(runId: string, result: ClaudeResult): void {
    const ctx = this.runs.get(runId);
    if (!ctx) return;
    const patch: Parameters<typeof updateCliHookRun>[1] = {};
    if (result.sessionId && result.sessionId !== ctx.sessionId) this.setSessionId(ctx, result.sessionId, patch);
    if (result.usage) {
      if (result.usage.inputTokens !== null) patch.tokens_in = result.usage.inputTokens;
      if (result.usage.outputTokens !== null) patch.tokens_out = result.usage.outputTokens;
      // La statusLine ne s'exécute pas en `-p` (vérifié live, spec §Risques) : sans trame
      // Status, la jauge se rabat sur `result.usage` — jetons consommés, fenêtre inconnue (0).
      if (ctx.context === null) {
        const parts = [result.usage.inputTokens, result.usage.cacheCreationInputTokens, result.usage.cacheReadInputTokens]
          .filter((n): n is number => n !== null);
        if (parts.length > 0) {
          const usedTokens = parts.reduce((a, b) => a + b, 0);
          ctx.context = { usedTokens, windowSize: 0, usedPct: 0 };
          patch.context_used = usedTokens;
        }
      }
    }
    if (result.costUsd !== null) {
      ctx.costUsd = result.costUsd;
      patch.cost_usd = result.costUsd;
      if (ctx.billing && !ctx.billed) {
        ctx.billed = true;
        const estimated = ctx.billing.estimatedUsd;
        // Arrondi au micro-dollar : évite les résidus flottants (0.12 − 0.05 ≠ 0.07) en base.
        const delta = Number((result.costUsd - (estimated ?? 0)).toFixed(6));
        try {
          this.deps.recordCost(ctx.billing.agent, ctx.billing.kind, delta, estimated !== undefined, ctx.startedAt);
        } catch (error) {
          log("error", { msg: "cli_hooks.record_cost_failed", error: String(error).slice(0, 200) });
        }
      }
    }
    updateCliHookRun(runId, patch);
    if (result.costUsd !== null || ctx.context) this.emitContext(ctx);
  }

  /** `close` du processus : autoritaire. Supprime le dossier run ; les trames tardives sont rejetées. */
  finishRun(runId: string, exitCode: number | null): void {
    const ctx = this.runs.get(runId);
    if (!ctx || ctx.ended) return;
    ctx.ended = true;
    const next = nextRunState(ctx.state, "close", {});
    if (next) {
      ctx.state = next;
      this.emitState(ctx, null);
    }
    updateCliHookRun(runId, {
      state: ctx.state,
      ended_at: this.deps.now().toISOString(),
      exit_code: exitCode,
    });
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    this.endedOrder.push(runId);
    while (this.endedOrder.length > ENDED_CONTEXTS_KEPT) {
      const oldest = this.endedOrder.shift();
      if (oldest !== undefined) {
        const old = this.runs.get(oldest);
        if (old?.ended) this.runs.delete(oldest);
      }
    }
  }
}
