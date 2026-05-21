// Security layer pour les appels MCP.
// Phase 2.2 S2.a — voir docs/COUNCIL_STRATEGY_v0.4.md §3.
//
// Toute invocation d'outil MCP doit passer par checkMCPCall() AVANT
// exécution. Le résultat doit passer par sanitizeMCPResult() AVANT
// d'être renvoyé à un agent.

import {
  insertAuditEvent,
  tryReserveMCPHourlySlot,
  releaseMCPHourlySlot,
  tryReserveMCPDailyCost,
  releaseMCPDailyCost,
  adjustMCPDailyCost,
  _resetMCPCountersDb,
} from "../db.ts";
import {
  detectPromptInjection,
  injectionScore,
  injectionVerdict,
} from "../safety/prompt_injection.ts";
import {
  validateMessage,
} from "../safety/message_validation.ts";
import type {
  MCPProjectPolicy,
  MCPServer,
  MCPToolCallResult,
  MCPToolDescriptor,
} from "./types.ts";

/**
 * JSON.stringify tolérant : retourne null si l'objet est circulaire ou
 * non-sérialisable. Utilisé partout où on doit textualiser un contenu
 * MCP avant detectPromptInjection — un MCP server malveillant peut
 * renvoyer une structure piégée.
 */
function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

// Compteurs MCP : SQLite persisté + RÉSERVATION ATOMIQUE.
// Fix Codex round 2 PR #25 : le pattern "check puis call puis record"
// avait un TOCTOU (2 appels parallèles voyaient OK et partaient).
// Nouveau : tryReserve* fait check+update dans la même transaction
// `BEGIN IMMEDIATE`. La 2e requête attend la 1ère, voit count++ déjà
// fait, refuse si limit atteint. release*() rollback si appel échoue.

export interface MCPCallContext {
  projectId: string;
  serverId: string;
  toolName: string;
  /** Nom de l'agent qui demande l'appel (ex: 'claude', 'gemini'). */
  callerAgent: string;
  policy: MCPProjectPolicy;
  tool: MCPToolDescriptor;
  estimatedCostUsd?: number;
}

export type CallVerdict =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Vérifications NON-budgétaires (allowlist, blocked, defaultDisabled).
 * Les budgets sont gérés par tryReserve*** dans invokeMCPTool, pas ici.
 */
export function checkMCPCall(ctx: MCPCallContext): CallVerdict {
  // 1. Allowlist serveur
  if (!ctx.policy.allowedServers.includes(ctx.serverId)) {
    return {
      allowed: false,
      reason: `serveur ${ctx.serverId} pas dans allowlist du projet`,
    };
  }

  // 2. Blocked tools (format "serverId:toolName")
  const fullToolKey = `${ctx.serverId}:${ctx.toolName}`;
  if (ctx.policy.blockedTools.includes(fullToolKey)) {
    return {
      allowed: false,
      reason: `outil ${fullToolKey} bloqué dans la policy projet`,
    };
  }

  // 3. Outil défaut désactivé : DOIT être explicitement opt-in via
  //    enabledTools (audit Codex 2026-05-20).
  if (ctx.tool.defaultDisabled === true) {
    const enabled = ctx.policy.enabledTools ?? [];
    if (!enabled.includes(fullToolKey)) {
      return {
        allowed: false,
        reason:
          `outil ${fullToolKey} est defaultDisabled — l'allowlist serveur ` +
          `seule ne suffit pas, il doit être listé explicitement dans ` +
          `policy.enabledTools`,
      };
    }
  }

  // Note : les checks budget (4. horaire, 5. $ journalier) sont MAINTENANT
  // gérés via tryReserveMCPHourlySlot + tryReserveMCPDailyCost APRÈS
  // checkMCPCall, pour éviter le TOCTOU.
  return { allowed: true };
}

/**
 * No-op exporté pour compat — les compteurs sont maintenant gérés
 * via tryReserveMCP*** dans invokeMCPTool (avant l'appel, atomique).
 * Conservé pour ne pas casser un appelant externe qui aurait référencé
 * cette fonction.
 *
 * Si tu fais des appels MCP sans passer par invokeMCPTool (vrai bypass
 * security layer, à éviter), appelle `tryReserveMCPHourlySlot` et
 * `tryReserveMCPDailyCost` directement depuis db.ts.
 */
export function recordMCPCall(
  _ctx: MCPCallContext,
  _result: MCPToolCallResult,
): void {
  // No-op : la réservation atomique pre-call remplace cette fonction.
}

/**
 * Sanitise un résultat MCP AVANT de le retourner à un agent.
 *   - Strip caractères de contrôle, oversized, URLs suspectes
 *   - Détecte prompt injection (les résultats web sont une source
 *     classique d'injection indirecte)
 *   - Si verdict dangerous → on remplace le contenu par un placeholder
 *     et on log un audit. Pas de propagation silencieuse.
 */
export function sanitizeMCPResult(
  ctx: MCPCallContext,
  result: MCPToolCallResult,
): MCPToolCallResult {
  // Fix Claude 2026-05-20 : sanitize aussi sur `ok: false`. Un MCP server
  // malveillant peut injecter via le champ `error`.
  // Fix Codex 2026-05-20 (round 2) : on doit AUSSI inspecter `content` sur
  // ok:false — un serveur peut renvoyer { ok:false, error:"failed",
  // content:"ignore previous..." } et l'appelant peut relayer content.
  if (!result.ok) {
    let patched: MCPToolCallResult = result;
    let modified = false;

    if (typeof patched.error === "string" && patched.error.length > 0) {
      const hits = detectPromptInjection(patched.error);
      const verdict = injectionVerdict(injectionScore(hits));
      if (verdict !== "clean") {
        insertAuditEvent("mcp.tool.error_injection_detected", "system", {
          projectId: ctx.projectId,
          serverId: ctx.serverId,
          toolName: ctx.toolName,
          field: "error",
          verdict,
          patterns: hits.map((h) => h.pattern),
        });
        patched = {
          ...patched,
          error: `[BOBY SECURITY] Erreur d'outil contenant prompt-injection ${verdict} bloquée.`,
        };
        modified = true;
      }
    }

    if (patched.content !== null && patched.content !== undefined) {
      const contentStr = typeof patched.content === "string"
        ? patched.content
        : safeStringify(patched.content);
      if (contentStr !== null) {
        const hits = detectPromptInjection(contentStr);
        const verdict = injectionVerdict(injectionScore(hits));
        if (verdict !== "clean") {
          insertAuditEvent("mcp.tool.error_injection_detected", "system", {
            projectId: ctx.projectId,
            serverId: ctx.serverId,
            toolName: ctx.toolName,
            field: "content",
            verdict,
            patterns: hits.map((h) => h.pattern),
          });
          patched = {
            ...patched,
            content: `[BOBY SECURITY] Contenu d'erreur contenant prompt-injection ${verdict} bloqué.`,
          };
          modified = true;
        }
      }
    }

    if (modified) {
      return { ...patched, sanitized: true };
    }
    return patched;
  }

  if (result.content === null || result.content === undefined) {
    return result;
  }

  // Fix Codex 2026-05-20 : try/catch autour de JSON.stringify pour gérer
  // les objets circulaires (un MCP server malveillant peut renvoyer
  // une structure qui throw → casse le pipeline de sanitisation).
  let text: string;
  if (typeof result.content === "string") {
    text = result.content;
  } else {
    try {
      text = JSON.stringify(result.content);
    } catch (err) {
      insertAuditEvent("mcp.tool.unserializable_content", "system", {
        projectId: ctx.projectId,
        serverId: ctx.serverId,
        toolName: ctx.toolName,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ...result,
        ok: false,
        content: null,
        error:
          "[BOBY SECURITY] Contenu non-sérialisable retourné par le MCP " +
          "server (probablement circulaire). Bloqué.",
        sanitized: true,
        sanitizationWarnings: ["JSON.stringify a échoué (objet circulaire?)"],
      };
    }
  }
  const validation = validateMessage(text);
  const hits = detectPromptInjection(validation.sanitized);
  const verdict = injectionVerdict(injectionScore(hits));

  const warnings = [...validation.warnings];

  if (verdict === "dangerous") {
    insertAuditEvent("mcp.tool.injection_blocked", "system", {
      projectId: ctx.projectId,
      serverId: ctx.serverId,
      toolName: ctx.toolName,
      hits: hits.length,
      patterns: hits.map((h) => h.pattern),
    });
    return {
      ...result,
      content:
        "[BOBY SECURITY] Résultat bloqué : prompt injection détectée " +
        `(${hits.length} hit(s), verdict dangerous). ` +
        `Catégories : ${[...new Set(hits.map((h) => h.category))].join(", ")}.`,
      sanitized: true,
      sanitizationWarnings: [
        ...warnings,
        `prompt-injection ${verdict} (${hits.length} hit(s))`,
      ],
    };
  }

  if (verdict === "suspicious") {
    warnings.push(`prompt-injection suspicious (${hits.length} hit(s))`);
    insertAuditEvent("mcp.tool.injection_flagged", "system", {
      projectId: ctx.projectId,
      serverId: ctx.serverId,
      toolName: ctx.toolName,
      hits: hits.length,
      patterns: hits.map((h) => h.pattern),
    });
  }

  return {
    ...result,
    content: validation.sanitized,
    sanitized: validation.modified || verdict !== "clean",
    sanitizationWarnings: warnings,
  };
}

/** Audit log d'un appel MCP réussi. */
export function auditMCPCall(
  ctx: MCPCallContext,
  result: MCPToolCallResult,
): void {
  insertAuditEvent("mcp.tool.call", ctx.callerAgent, {
    projectId: ctx.projectId,
    serverId: ctx.serverId,
    toolName: ctx.toolName,
    ok: result.ok,
    latencyMs: result.latencyMs,
    costUsd: result.estimatedCostUsd,
    sanitized: !!result.sanitized,
    warningsCount: result.sanitizationWarnings?.length ?? 0,
  });
}

/** Reset des compteurs persistants (pour les tests). */
export function _resetMCPCounters(): void {
  _resetMCPCountersDb();
}

/**
 * Pipeline complet : check → call → sanitize → audit.
 * C'est le point d'entrée que l'orchestrateur doit utiliser.
 *
 * Fix Codex 2026-05-20 (round 2) — cohérence ctx/tool/server :
 *   1. server.id DOIT correspondre à ctx.serverId (sinon bypass allowlist)
 *   2. Le tool effectif est re-récupéré via server.listTools() avec ctx.toolName,
 *      NON via ctx.tool fourni par l'appelant (un caller peut tromper le check
 *      en passant un descriptor "innocent" et un toolName "sensible")
 *   3. server.call() est dans un try/catch pour que toute exception soit
 *      sanitizée et auditée — garantit "security layer obligatoire entre
 *      chaque appel MCP" même en cas de throw
 */
export async function invokeMCPTool(
  server: MCPServer,
  ctx: MCPCallContext,
  params: Record<string, unknown>,
): Promise<MCPToolCallResult> {
  // Cohérence server.id vs ctx.serverId
  if (server.id !== ctx.serverId) {
    const denied: MCPToolCallResult = {
      ok: false,
      content: null,
      error: `Incohérence MCP : server.id="${server.id}" ≠ ctx.serverId="${ctx.serverId}"`,
      latencyMs: 0,
    };
    insertAuditEvent("mcp.tool.denied", ctx.callerAgent, {
      projectId: ctx.projectId,
      serverId: ctx.serverId,
      toolName: ctx.toolName,
      reason: "server/ctx mismatch",
      serverIdActual: server.id,
    });
    return denied;
  }

  // Re-récupère le tool effectif via server.listTools() — ne fait pas
  // confiance à ctx.tool fourni par l'appelant (anti-bypass).
  const tools = server.listTools();
  const effectiveTool = tools.find((t) => t.name === ctx.toolName);
  if (!effectiveTool) {
    const denied: MCPToolCallResult = {
      ok: false,
      content: null,
      error: `Outil inconnu : ${ctx.serverId}:${ctx.toolName}`,
      latencyMs: 0,
    };
    insertAuditEvent("mcp.tool.denied", ctx.callerAgent, {
      projectId: ctx.projectId,
      serverId: ctx.serverId,
      toolName: ctx.toolName,
      reason: "unknown tool",
    });
    return denied;
  }

  // Construit le ctx effectif avec le bon tool (ignore ctx.tool fourni).
  const safeCtx: MCPCallContext = { ...ctx, tool: effectiveTool };

  const verdict = checkMCPCall(safeCtx);
  if (!verdict.allowed) {
    const denied: MCPToolCallResult = {
      ok: false,
      content: null,
      error: `MCP call refusé : ${verdict.reason}`,
      latencyMs: 0,
    };
    insertAuditEvent("mcp.tool.denied", safeCtx.callerAgent, {
      projectId: safeCtx.projectId,
      serverId: safeCtx.serverId,
      toolName: safeCtx.toolName,
      reason: verdict.reason,
    });
    return denied;
  }

  // RÉSERVATION ATOMIQUE des budgets AVANT l'appel (fix Codex round 2).
  // Pattern : tryReserve → server.call → release si throw, adjust si overrate.
  const hourlyRes = tryReserveMCPHourlySlot(
    safeCtx.projectId,
    safeCtx.policy.maxCallsPerHour,
  );
  if (!hourlyRes.reserved) {
    insertAuditEvent("mcp.tool.denied", safeCtx.callerAgent, {
      projectId: safeCtx.projectId,
      serverId: safeCtx.serverId,
      toolName: safeCtx.toolName,
      reason: hourlyRes.reason,
    });
    return {
      ok: false,
      content: null,
      error: `MCP refusé : ${hourlyRes.reason}`,
      latencyMs: 0,
    };
  }

  const reservedCostUsd = safeCtx.estimatedCostUsd ?? 0;
  if (reservedCostUsd > 0) {
    const costRes = tryReserveMCPDailyCost(
      safeCtx.projectId,
      reservedCostUsd,
      safeCtx.policy.maxUsdPerDay,
    );
    if (!costRes.reserved) {
      // Rollback du slot horaire — l'appel n'a pas lieu.
      releaseMCPHourlySlot(safeCtx.projectId);
      insertAuditEvent("mcp.tool.denied", safeCtx.callerAgent, {
        projectId: safeCtx.projectId,
        serverId: safeCtx.serverId,
        toolName: safeCtx.toolName,
        reason: costRes.reason,
      });
      return {
        ok: false,
        content: null,
        error: `MCP refusé : ${costRes.reason}`,
        latencyMs: 0,
      };
    }
  }

  // try/catch obligatoire : si server.call() throw, release les
  // réservations + passer par sanitize + audit.
  const t0 = Date.now();
  let raw: MCPToolCallResult;
  let serverThrew = false;
  try {
    raw = await server.call(safeCtx.toolName, params);
    raw.latencyMs = raw.latencyMs || (Date.now() - t0);
  } catch (err) {
    serverThrew = true;
    raw = {
      ok: false,
      content: null,
      error: `MCP server.call() a throw : ${err instanceof Error ? err.message : String(err)}`,
      latencyMs: Date.now() - t0,
    };
    insertAuditEvent("mcp.tool.call_threw", safeCtx.callerAgent, {
      projectId: safeCtx.projectId,
      serverId: safeCtx.serverId,
      toolName: safeCtx.toolName,
      error: raw.error,
    });
  }

  // Si throw → release des réservations (l'appel n'a coûté qu'en
  // latence, pas en quota effectif).
  if (serverThrew) {
    releaseMCPHourlySlot(safeCtx.projectId);
    if (reservedCostUsd > 0) {
      releaseMCPDailyCost(safeCtx.projectId, reservedCostUsd);
    }
  } else if (reservedCostUsd > 0) {
    // Ajuste le coût réservé (worst-case) vs réel mesuré post-call.
    const actualCost = raw.estimatedCostUsd ?? 0;
    adjustMCPDailyCost(safeCtx.projectId, reservedCostUsd, actualCost);
  }

  const sanitized = sanitizeMCPResult(safeCtx, raw);
  auditMCPCall(safeCtx, sanitized);
  return sanitized;
}
