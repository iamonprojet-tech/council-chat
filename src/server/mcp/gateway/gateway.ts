// PR74 — MCP Gateway in-process.
//
// Point d'entrée pour toute tool call MCP. Le contrat :
//   - connect(server, config)  → bootstrap adapter
//   - listServers()            → statut + tools déclarés + scopes accordés
//   - call(req)                → safetyVerdict() AVANT dispatch, audit chaque étape
//
// Garanties :
//   - safetyVerdict() est appelé inconditionnellement avant dispatch.
//     Pas de bypass possible, pas de flag pour skip.
//   - Aucun fallback vers une exec host : si le serveur MCP est down ou
//     non connecté, on retourne une error explicite, JAMAIS un fallback.
//   - Chaque étape (request, allow/deny, complete) est auditée.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  auditComplete,
  auditDecision,
  auditRequest,
} from "./audit.ts";
import { insertAuditEvent } from "../../db.ts";
import { resolveContinuityMissionId, resolveEngineContinuityPolicy } from "../../continuity/policy.ts";
import { safetyVerdict } from "./safety.ts";
import {
  getConvServerState,
  listConvServerStates,
  setConvServerState,
  getExistingFilesystemAdapter,
  getOrCreateFilesystemAdapter,
} from "./state.ts";
import { TavilyAdapter } from "./adapters/tavily.ts";
import { WebSearchAdapter } from "./adapters/web_search.ts";
import { FilesystemAdapter } from "./adapters/filesystem.ts";
import { ComposioGithubAdapter } from "./adapters/composio_github.ts";
import { PlaywrightAdapter } from "./adapters/playwright.ts";
import { BobyLocalAdapter } from "./adapters/boby_local.ts";
import { PerplexityAdapter } from "./adapters/perplexity.ts";
import { E2BAdapter } from "./adapters/e2b.ts";
import { ComposioGmailAdapter } from "./adapters/composio_gmail.ts";
import { GitLocalAdapter } from "./adapters/git_local.ts";
import { GhLocalAdapter } from "./adapters/gh_local.ts";
import { NpmLocalAdapter } from "./adapters/npm_local.ts";
import { BrowserAgentAdapter } from "./adapters/browser_agent.ts";
import { E2BSandboxAdapter } from "./adapters/e2b_sandbox.ts";
import { AskHumanAdapter } from "./adapters/ask_human.ts";
import { SkillsLocalAdapter } from "./adapters/skills_local.ts";
import { BrokerAdapter } from "./adapters/broker.ts";
import { GithubReadAdapter } from "./adapters/github_read.ts";
import { runInGatewayCallContext } from "./call_context.ts";
import { externalWriteRefusal } from "../../broker/last_point.ts";
import { dispatchToMcpExternal } from "../external/dispatcher.ts";
import { allowExternalMcpDispatch, isExternalMcpCallable } from "../external/callable.ts";
import { listMcpExternalServers, listReadyMcpExternalServerIds, toMcpExternalServerId } from "../external/registry_table.ts";
import { getEntry, listAll, setInstallStatus } from "./tools_registry.ts";
import { rawToolNameFromRegistryId } from "../external/discovery.ts";
import { trackEffect } from "../../effect_log.ts";
import type {
  McpServerId,
  ServerStatus,
  ToolAdapter,
  ToolCallRequest,
  ToolCallResult,
  ToolSpec,
} from "./types.ts";

const ADAPTERS = new Map<McpServerId, ToolAdapter>();

function demoteBuiltinServer(serverId: string): void {
  for (const entry of listAll()) {
    if (entry.source === "builtin" && entry.server_id === serverId && entry.install_status === "ready") {
      setInstallStatus(entry.tool_id, "pending");
    }
  }
}

interface ReceiptGuardedGatewayContext {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  consumed: boolean;
}

const receiptGuardedGatewayContext = new AsyncLocalStorage<ReceiptGuardedGatewayContext>();
const shadowGatewayContext = new AsyncLocalStorage<Omit<ReceiptGuardedGatewayContext, "consumed">>();
const RECEIPT_CONTEXT_REQUIRED =
  "continuity: receipt-guarded engine dispatch context required";

export interface ShadowGatewayObservation {
  correlation_id: string;
  mission_id: string;
  tool_id: string;
  simulated_allow: boolean;
}

interface ContinuityGatewayContextCheck {
  error: string | null;
  shadow: ShadowGatewayObservation | null;
}

/**
 * Capacité interne posée autour du seul effet déjà préparé par une action receiptée.
 * L'identité objet de `args` empêche qu'un autre appel reconstruit dans le même
 * contexte asynchrone ne profite de l'autorisation.
 */
export async function runInReceiptGuardedGatewayContext<T>(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  effect: () => Promise<T>;
}): Promise<T> {
  return await receiptGuardedGatewayContext.run(
    {
      conversationId: input.conversationId,
      tool: input.tool,
      args: input.args,
      consumed: false,
    },
    input.effect,
  );
}

/** Contexte de simulation distinct : il ne peut jamais être consommé comme autorité réelle. */
export async function runInShadowGatewayContext<T>(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  effect: () => Promise<T>;
}): Promise<T> {
  return await shadowGatewayContext.run(
    {
      conversationId: input.conversationId,
      tool: input.tool,
      args: input.args,
    },
    input.effect,
  );
}

function continuityGatewayContextErrorInternal(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  mission_id?: string;
}, consume: boolean): ContinuityGatewayContextCheck {
  const resolved = resolveContinuityMissionId({
    mission_id: input.mission_id,
    conversation_id: input.conversationId,
  });
  if (!resolved.ok) {
    return { error: resolved.reason, shadow: null };
  }
  const missionId = resolved.mission_id;
  if (!missionId) {
    return { error: null, shadow: null };
  }
  const policy = resolveEngineContinuityPolicy({ missionId });
  if (!policy.enforce && !policy.shadow) return { error: null, shadow: null };
  if (policy.shadow) {
    const context = shadowGatewayContext.getStore();
    const allowed = context !== undefined
      && context.conversationId === input.conversationId
      && context.tool === input.tool
      && context.args === input.args;
    if (!consume) return { error: null, shadow: null };
    const shadow = {
      correlation_id: randomUUID(),
      mission_id: missionId,
      tool_id: input.tool,
      simulated_allow: allowed,
    };
    try {
      insertAuditEvent("continuity.shadow.gateway_decision", "continuity", {
        ...shadow,
        simulated_reason: allowed ? "shadow engine dispatch context valid" : RECEIPT_CONTEXT_REQUIRED,
        decision_applied: false,
      });
    } catch { /* shadow telemetry reste fail-open */ }
    return { error: null, shadow };
  }
  const context = receiptGuardedGatewayContext.getStore();
  const allowed = context !== undefined
    && context.conversationId === input.conversationId
    && context.tool === input.tool
    && context.args === input.args
    && !context.consumed;
  if (allowed && context) {
    // AsyncLocalStorage partage cet objet dans toute la chaîne asynchrone :
    // l'affectation synchrone forme le one-shot avant le premier await/adapter.
    if (consume) context.consumed = true;
    return { error: null, shadow: null };
  }
  return { error: RECEIPT_CONTEXT_REQUIRED, shadow: null };
}

/** Retourne un motif uniquement pour un appel engine non lié à l'effet receipté exact. */
export function continuityGatewayContextError(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  mission_id?: string;
}): string | null {
  return continuityGatewayContextErrorInternal(input, false).error;
}

/** Consomme le one-shot pour un effet live qui ne traverse pas callTool(). */
export function consumeReceiptGuardedEngineDispatchContext(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  mission_id?: string;
}): string | null {
  return continuityGatewayContextErrorInternal(input, true).error;
}

export function consumeReceiptGuardedEngineDispatchContextCheck(input: {
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  mission_id?: string;
}): ContinuityGatewayContextCheck {
  return continuityGatewayContextErrorInternal(input, true);
}

export function auditShadowGatewayComparison(
  shadow: ShadowGatewayObservation | null,
  outcome: {
    effect_started: boolean;
    actual_ok: boolean;
    actual_status: number | string;
  },
): void {
  if (!shadow) return;
  try {
    insertAuditEvent("continuity.shadow.gateway_comparison", "continuity", {
      ...shadow,
      ...outcome,
      decision_applied: false,
    });
  } catch { /* shadow telemetry reste fail-open */ }
}

// Bootstrap statique :
// - PR74 : tavily (REST, stateless)
// - PR75 : filesystem (vrai protocole MCP JSON-RPC stdio, GLOBAL singleton legacy)
// - PR76 : github (Composio HTTP MCP, stateless)
// - PR-ISO : filesystem est désormais résolu PAR CONV via getOrCreateFilesystemAdapter().
//           Le singleton ADAPTERS.get("filesystem") reste pour back-compat (convId absent).
ADAPTERS.set("tavily", new TavilyAdapter());
ADAPTERS.set("web", new WebSearchAdapter());
ADAPTERS.set("filesystem", new FilesystemAdapter());
ADAPTERS.set("github", new ComposioGithubAdapter());
ADAPTERS.set("playwright", new PlaywrightAdapter());
ADAPTERS.set("boby_local", new BobyLocalAdapter());
// Brief 1 v0.90.0 — Perplexity adapter (recherche profonde sourced).
ADAPTERS.set("perplexity", new PerplexityAdapter());
// Session nuit 28-mai — E2B sandbox adapter (id="e2b", 3 tools sandbox.{python,node,bash}).
// install_status="pending" tant que E2B_API_KEY manque (cf bootstrap.ts).
// Coexiste avec e2b_sandbox de main (id différent, design 1 tool unifié) —
// unification en PR follow-up.
ADAPTERS.set("e2b", new E2BAdapter());
// Session nuit 28-mai — Composio Gmail adapter.
ADAPTERS.set("gmail", new ComposioGmailAdapter());
// P1.1 — dedicated local dev-tool dispatchers. No generic shell fallback.
ADAPTERS.set("git" as McpServerId, new GitLocalAdapter());
ADAPTERS.set("gh" as McpServerId, new GhLocalAdapter());
ADAPTERS.set("npm" as McpServerId, new NpmLocalAdapter());
// Higgsfield : plus d'adapter REST built-in (clé API). Désormais serveur MCP
// externe OAuth (mcp:higgsfield, cf catalog auth_type=mcp_url + oauth_link).
// v0.97 — Browser Agent (Stagehand + Browserbase, sémantique, ToS-safe).
ADAPTERS.set("browser_agent" as McpServerId, new BrowserAgentAdapter());
// v0.97 — E2B sandbox code interpreter (legacy, side-by-side avec "e2b" nuit 28).
ADAPTERS.set("e2b_sandbox" as McpServerId, new E2BSandboxAdapter());
// Spec 006 — questions à l'humain (gaté par le réglage ask_human.enabled).
ADAPTERS.set("ask_human", new AskHumanAdapter());
// Spec 009 — bibliothèque de skills : skills.list/view (lecture) + skills.create/edit
// (gate skills.agent_write.enabled, requires_confirm, toujours en draft).
ADAPTERS.set("skills_local", new SkillsLocalAdapter());
// Spec 025 — propositions au courtier d'effets (gate broker.enabled, contexte d'origine du serveur).
ADAPTERS.set("broker", new BrokerAdapter());
// Spec 025 — lectures GitHub par le jeton de lecture du courtier (gate broker.enabled, client injecté par bootBroker).
ADAPTERS.set("github_read", new GithubReadAdapter());

/**
 * PR-ISO : pour filesystem, retourne l'adapter de la conv (pool LRU).
 * Pour les autres servers, retourne le singleton global ADAPTERS.
 */
function requiresPreprovisionedFilesystemAdapter(conversationId: string): boolean {
  return conversationId.startsWith("engine:") || conversationId.startsWith("workflow:");
}

function resolveAdapter(server: McpServerId, conversationId: string): ToolAdapter | undefined {
  if (server === "filesystem") {
    if (requiresPreprovisionedFilesystemAdapter(conversationId)) {
      return getExistingFilesystemAdapter(conversationId);
    }
    return getOrCreateFilesystemAdapter(conversationId);
  }
  return ADAPTERS.get(server);
}

export function getAdapter(server: McpServerId): ToolAdapter | undefined {
  return ADAPTERS.get(server);
}

export function listKnownServers(): McpServerId[] {
  return [
    ...Array.from(ADAPTERS.keys()),
    ...(listReadyMcpExternalServerIds() as unknown as McpServerId[]),
  ];
}

export async function connectServer(
  server: McpServerId,
  config: Record<string, unknown> = {},
  conversationId?: string,
): Promise<{ ok: boolean; error?: string }> {
  // PR-ISO : pour filesystem, le conv_id détermine quel subprocess on adresse.
  const adapter = server === "filesystem"
    ? conversationId && requiresPreprovisionedFilesystemAdapter(conversationId)
      ? getExistingFilesystemAdapter(conversationId)
      : getOrCreateFilesystemAdapter(conversationId)
    : ADAPTERS.get(server);
  if (!adapter) return { ok: false, error: `unknown server "${server}"` };
  return adapter.connect(config);
}

function findTool(adapter: ToolAdapter, toolName: string): ToolSpec | null {
  return adapter.listTools().find((t) => t.name === toolName) ?? null;
}

export interface CallToolDecision {
  status: 200 | 403 | 404 | 502;
  body: ToolCallResult & {
    server: McpServerId;
    tool: string;
    safety?: { allow: boolean; reason: string };
  };
}

export async function callTool(req: ToolCallRequest): Promise<CallToolDecision> {
  const t0 = Date.now();
  auditRequest(req);
  const continuityCheck = consumeReceiptGuardedEngineDispatchContextCheck({
    conversationId: req.conversationId,
    tool: req.tool,
    args: req.args,
    mission_id: req.mission_id,
  });
  let effectStarted = false;
  const effect = trackEffect({
    conversation_id: req.direct ? `tools-invoke:${req.conversationId}` : req.conversationId,
    run_id: req.origin?.run_id,
    tool: req.tool,
  });
  const finish = (outcome: CallToolDecision): CallToolDecision => {
    effect.end(outcome.body.ok);
    auditShadowGatewayComparison(continuityCheck.shadow, {
      effect_started: effectStarted,
      actual_ok: outcome.body.ok,
      actual_status: outcome.status,
    });
    return outcome;
  };
  const continuityError = continuityCheck.error;
  if (continuityError) {
    const decision = { allow: false, reason: continuityError, severity: "critical" as const };
    auditDecision(req, decision);
    const r = {
      ok: false,
      error: `denied: ${continuityError}`,
      server: req.server,
      tool: req.tool,
      safety: { allow: false, reason: continuityError },
    };
    auditComplete(req, r, Date.now() - t0);
    return finish({ status: 403, body: r });
  }
  const serverName = String(req.server);

  if (serverName.startsWith("mcp:")) {
    const outcome = await callExternalMcpTool(req, t0, serverName, () => {
      effect.start();
      effectStarted = true;
    });
    return finish(outcome);
  }

  // PR-ISO : pour filesystem, l'adapter dépend du convId (pool LRU).
  const adapter = resolveAdapter(req.server, req.conversationId);
  if (!adapter) {
    const r = { ok: false, error: `unknown server "${req.server}"`, server: req.server, tool: req.tool };
    auditComplete(req, r, Date.now() - t0);
    return finish({ status: 404, body: r });
  }

  // La liste d'outils d'un adapter FROID n'est qu'une amorce codée en dur
  // (`defaultToolsHint`) ; la vraie liste vient du `tools/list` post-connect.
  // Valider contre l'amorce rejetait en 404 tout outil réel absent de celle-ci
  // — `filesystem.directory_tree` par exemple — et comme le rejet précède la
  // connexion, l'adapter n'apprenait JAMAIS la vraie liste : le modèle
  // réessayait à l'identique jusqu'au plafond d'itérations (audit ticket
  // unique 2026-08-10, P0 #3). On laisse donc l'adapter se connecter avant de
  // conclure à l'inexistence de l'outil.
  //
  // L'ordre safety est préservé : `safetyVerdict` reste évalué plus bas, AVANT
  // tout `adapter.call`. Se connecter ne fait qu'énumérer les outils.
  let toolSpec = findTool(adapter, req.tool);
  if (!toolSpec && !adapter.isConnected()) {
    const conn = await adapter.connect();
    if (conn.ok) toolSpec = findTool(adapter, req.tool);
  }
  if (!toolSpec) {
    const r = { ok: false, error: `unknown tool "${req.tool}" for server "${req.server}"`, server: req.server, tool: req.tool };
    auditComplete(req, r, Date.now() - t0);
    return finish({ status: 404, body: r });
  }

  // État courant de la conv pour ce serveur.
  const state = getConvServerState(req.conversationId, req.server);

  // Hook safety OBLIGATOIRE. Pas de bypass.
  const decision = safetyVerdict(req, {
    serverEnabledForConv: state.enabled,
    grantedScopes: state.grantedScopes,
    requiredScopes: toolSpec.requiredScopes,
  });
  auditDecision(req, decision);

  if (!decision.allow) {
    const r = {
      ok: false,
      error: `denied: ${decision.reason}`,
      server: req.server,
      tool: req.tool,
      safety: { allow: false, reason: decision.reason },
    };
    auditComplete(req, r, Date.now() - t0);
    return finish({ status: 403, body: r });
  }
  // Spec 025 §5.4 : refus avant toute connexion inutile, revérifié après la connexion juste avant l'appel.
  const beforeConnect = lastPointDenied(req, serverName, "gateway.adapter", t0);
  if (beforeConnect) return finish(beforeConnect);

  // Dispatch effective. Aucun fallback : si l'adapter retourne une erreur,
  // on remonte 502, jamais un autre chemin d'exécution.
  if (!adapter.isConnected()) {
    const conn = await adapter.connect();
    if (!conn.ok) {
      demoteBuiltinServer(serverName);
      const r = {
        ok: false,
        error: `connect failed: ${conn.error ?? "unknown"}`,
        server: req.server,
        tool: req.tool,
        safety: { allow: true, reason: decision.reason },
      };
      auditComplete(req, r, Date.now() - t0);
      return finish({ status: 502, body: r });
    }
  }

  // Spec 006 — la question est liée à la conversation RÉELLE de l'appel : l'id
  // vient du gateway, jamais du modèle.
  const callArgs = req.server === "ask_human"
    ? { ...req.args, conversation_id: req.conversationId }
    : req.args;
  // Dernier point (constat Codex P2) : le réglage a pu changer pendant `connect()` ; aucun `await` d'ici à `adapter.call`.
  const lastPoint = lastPointDenied(req, serverName, "gateway.adapter", t0);
  if (lastPoint) return finish(lastPoint);
  let result: ToolCallResult;
  try {
    effect.start(); // sans trace, pas d'appel
    effectStarted = true;
    // Spec 009 — le contexte d'appel (conversation) est exposé aux adapters via un
    // AsyncLocalStorage, sans changer le contrat ToolAdapter.
    result = await runInGatewayCallContext(
      { conversationId: req.conversationId, server: serverName, tool: req.tool, origin: req.origin },
      () => adapter.call(req.tool, callArgs),
    );
  } catch (err) {
    result = { ok: false, error: `adapter exception: ${(err as Error).message}` };
  }
  if (!result.ok && !adapter.isConnected()) demoteBuiltinServer(serverName);

  const r = {
    ...result,
    server: req.server,
    tool: req.tool,
    safety: { allow: true, reason: decision.reason },
  };
  auditComplete(req, { ok: result.ok, error: result.error }, Date.now() - t0);
  return finish({ status: result.ok ? 200 : 502, body: r });
}

/** Spec 025 §5.4 : dernier point avant l'appel sortant, après toutes les gardes ; refus audité, aucun effet. */
function lastPointDenied(req: ToolCallRequest, server: string, boundary: string, t0: number): CallToolDecision | null {
  const error = externalWriteRefusal(server, req.tool, boundary, req.origin);
  if (!error) return null;
  const r = { ok: false, error, server: req.server, tool: req.tool };
  auditComplete(req, r, Date.now() - t0);
  return { status: 403, body: r };
}

async function callExternalMcpTool(
  req: ToolCallRequest,
  t0: number,
  serverName: string,
  onEffectStarted: () => void,
): Promise<CallToolDecision> {
  const entry = getEntry(req.tool);
  if (!entry || entry.server_id !== serverName) {
    const r = {
      ok: false,
      error: `unknown tool "${req.tool}" for server "${serverName}"`,
      server: req.server,
      tool: req.tool,
    };
    auditComplete(req, r, Date.now() - t0);
    return { status: 404, body: r };
  }

  const allowed = allowExternalMcpDispatch(req.tool, serverName);
  if (!allowed.ok) {
    const r = {
      ok: false,
      error: allowed.error,
      server: req.server,
      tool: req.tool,
    };
    auditComplete(req, r, Date.now() - t0);
    return { status: 403, body: r };
  }

  const state = getConvServerState(req.conversationId, req.server);
  const decision = safetyVerdict(req, {
    serverEnabledForConv: state.enabled,
    grantedScopes: state.grantedScopes,
    requiredScopes: entry.required_scopes,
  });
  auditDecision(req, decision);

  if (!decision.allow) {
    const r = {
      ok: false,
      error: `denied: ${decision.reason}`,
      server: req.server,
      tool: req.tool,
      safety: { allow: false, reason: decision.reason },
    };
    auditComplete(req, r, Date.now() - t0);
    return { status: 403, body: r };
  }

  const lastPoint = lastPointDenied(req, serverName, "gateway.mcp_external", t0);
  if (lastPoint) return lastPoint;
  const result = await dispatchToMcpExternal(req.tool, req.args, {
    server_id: serverName,
    conversationId: req.conversationId,
    onEffectStarted,
  });
  const r = {
    ...result,
    server: req.server,
    tool: req.tool,
    safety: { allow: true, reason: decision.reason },
  };
  auditComplete(req, { ok: result.ok, error: result.error }, Date.now() - t0);
  return { status: result.ok ? 200 : 502, body: r };
}

export function getServerStatus(conversationId: string): ServerStatus[] {
  const states = listConvServerStates(conversationId);
  const out: ServerStatus[] = [];
  for (const id of ADAPTERS.keys()) {
    const adapter = ADAPTERS.get(id)!;
    const conv = states[id] ?? { enabled: false, grantedScopes: [] };
    const readyEntries = listAll().filter(
      (entry) => entry.server_id === id && entry.install_status === "ready",
    );
    const tools = readyEntries.map((entry) => ({
      name: entry.tool_id,
      description: entry.description,
      requiredScopes: entry.required_scopes,
    }));
    // Un adapter peut se déclarer connecté après un simple no-op ou la seule
    // présence d'une clé. L'UI ne dit « callable » que si la source de vérité
    // registry contient au moins un outil réellement promu READY.
    const connected = adapter.isConnected() && tools.length > 0;
    out.push({
      id,
      connected,
      enabledForConv: conv.enabled,
      grantedScopes: conv.grantedScopes,
      tools,
      call_state: connected && tools.length > 0 ? "callable" : "NOT_SUPPORTED",
    });
  }
  for (const ext of listMcpExternalServers()) {
    const id = toMcpExternalServerId(ext.id);
    const conv = states[id] ?? { enabled: false, grantedScopes: [] };
    const callable = isExternalMcpCallable(ext);
    const tools = callable
      ? listAll()
        .filter((e) => e.server_id === id && e.install_status === "ready")
        .map((e) => ({
          name: rawToolNameFromRegistryId(id, e.tool_id),
          description: e.description,
          requiredScopes: e.required_scopes,
        }))
      : [];
    out.push({
      id: id as McpServerId,
      connected: callable,
      enabledForConv: callable ? conv.enabled : false,
      grantedScopes: conv.grantedScopes,
      tools,
      lastError: ext.last_error ?? undefined,
      call_state: callable ? "callable" : "NOT_SUPPORTED",
    });
  }
  return out;
}

export function setServerStateForConv(
  conversationId: string,
  server: McpServerId,
  state: { enabled?: boolean; grantedScopes?: string[] },
): void {
  setConvServerState(conversationId, server, state);
}
