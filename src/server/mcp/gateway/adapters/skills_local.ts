// Spec 009 — Adapter gateway `skills_local` : les agents lisent les skills et, si
// la gate `skills.agent_write.enabled` est ON, en proposent (toujours en `draft`,
// Bibi active). Local, aucun réseau, aucun shell : la seule écriture est
// `data/skills/<nom>/SKILL.md` + la ligne sidecar SQLite.
//
//   skills.list   { status? }                       lecture, risk low
//   skills.view   { name }                          lecture, compte comme usage,
//                                                   corps derrière le préambule UNTRUSTED
//   skills.create { name, content }                 requires_confirm, risk medium, gate
//   skills.edit   { name, content, expected_version } idem ; version périmée ⇒ `conflict`
//
// Tout contenu reçu d'un agent est UNTRUSTED : validate.ts (format + scanToolOutput
// + heuristique secret) tranche avant toute écriture. La provenance (conversation,
// run agentique, modèle) vient du contexte d'appel gateway (call_context.ts).

import { parseDriverIdentity } from "../../../agentic/identity.ts";
import { db, insertAuditEvent } from "../../../db.ts";
import { UNTRUSTED_TOOL_OUTPUT_GUARD } from "../../../security/tool_output_guard.ts";
import { isSkillsAgentWriteEnabled } from "../../../skills/config.ts";
import { skillDirExists, writeSkillFile } from "../../../skills/fs.ts";
import { isSkillStatus } from "../../../skills/schema.ts";
import { getSkill, listSkills, recordSkillView, upsertSkill } from "../../../skills/store.ts";
import { validateSkill, validateSkillName } from "../../../skills/validate.ts";
import { currentGatewayCallContext } from "../call_context.ts";
import { getEntry, setInstallStatus, upsertEntry } from "../tools_registry.ts";
import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";

export const SKILLS_SERVER_ID = "skills_local" as McpServerId;

const READ_TOOLS: ToolSpec[] = [
  {
    name: "skills.list",
    description: "Liste les skills de boby (nom, description, statut, version), sans le corps",
    requiredScopes: [],
  },
  {
    name: "skills.view",
    description: "Lit le corps d'une skill (procédure interne, donnée non fiable) ; compte comme un usage",
    requiredScopes: [],
  },
];

const WRITE_TOOLS: ToolSpec[] = [
  {
    name: "skills.create",
    description: "Propose une nouvelle skill (SKILL.md complet) ; elle naît en draft, Bibi l'active",
    requiredScopes: ["skills:write"],
  },
  {
    name: "skills.edit",
    description: "Propose une nouvelle version d'une skill (expected_version requis) ; elle repasse en draft",
    requiredScopes: ["skills:write"],
  },
];

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set(WRITE_TOOLS.map((t) => t.name));
const GATE_CLOSED = "skills.agent_write.enabled désactivé : les agents ne peuvent pas écrire de skill";

function unknownArgs(args: Record<string, unknown>, allowed: readonly string[]): string | null {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) return `argument inconnu « ${key} »`;
  }
  return null;
}

interface Provenance {
  conversationId: string | null;
  runId: string | null;
  detail: string | null;
}

/** conversation_id du contexte gateway ; run_id = dernier run `running`/`needs_confirm` de la conv. */
function resolveProvenance(): Provenance {
  const conversationId = currentGatewayCallContext()?.conversationId ?? null;
  if (!conversationId) return { conversationId: null, runId: null, detail: null };
  const row = db
    .prepare(
      `SELECT id, model, driver_identity_json FROM agentic_runs
       WHERE conversation_id = ? AND status IN ('running', 'needs_confirm')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(conversationId) as { id: string; model: string; driver_identity_json: string | null } | undefined;
  if (!row) return { conversationId, runId: null, detail: null };
  const identity = parseDriverIdentity(row.driver_identity_json);
  return { conversationId, runId: row.id, detail: identity?.model ?? (row.model || null) };
}

function publicSkill(s: NonNullable<ReturnType<typeof getSkill>>): Record<string, unknown> {
  return {
    name: s.name,
    description: s.description,
    status: s.status,
    version: s.version,
    always_apply: s.always_apply,
    user_invocable: s.user_invocable,
    pinned: s.pinned,
    flagged: s.flagged,
    created_by: s.created_by,
  };
}

export class SkillsLocalAdapter implements ToolAdapter {
  readonly id = SKILLS_SERVER_ID;
  private connected = false;

  async connect(_config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    if (_config === undefined) _config = {};
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** Gate OFF ⇒ skills.create / skills.edit absents (et refusés à l'appel). */
  listTools(): ToolSpec[] {
    return isSkillsAgentWriteEnabled() ? [...READ_TOOLS, ...WRITE_TOOLS] : [...READ_TOOLS];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    switch (tool) {
      case "skills.list": return this.list(args);
      case "skills.view": return this.view(args);
      case "skills.create": return this.create(args);
      case "skills.edit": return this.edit(args);
      default: return { ok: false, error: `unknown tool "${tool}" for skills_local adapter` };
    }
  }

  private list(args: Record<string, unknown>): ToolCallResult {
    const bad = unknownArgs(args, ["status"]);
    if (bad) return { ok: false, error: bad };
    if (args.status !== undefined && !isSkillStatus(args.status)) return { ok: false, error: "status inconnu" };
    const status = isSkillStatus(args.status) ? args.status : undefined;
    return { ok: true, data: { skills: listSkills(status).map(publicSkill) } };
  }

  private view(args: Record<string, unknown>): ToolCallResult {
    const bad = unknownArgs(args, ["name"]);
    if (bad) return { ok: false, error: bad };
    if (typeof args.name !== "string") return { ok: false, error: "name (string) requis" };
    const s = getSkill(args.name);
    if (!s) return { ok: false, error: `skill inconnue : ${args.name}` };
    recordSkillView(s.name);
    return {
      ok: true,
      data: { ...publicSkill(s), content: `${UNTRUSTED_TOOL_OUTPUT_GUARD}\n\n${s.body}` },
    };
  }

  private reject(name: unknown, reason: string): ToolCallResult {
    insertAuditEvent("skill.rejected", "agent", { name: typeof name === "string" ? name : null, reason });
    return { ok: false, error: reason };
  }

  private create(args: Record<string, unknown>): ToolCallResult {
    if (!isSkillsAgentWriteEnabled()) return this.reject(args.name, GATE_CLOSED);
    const bad = unknownArgs(args, ["name", "content"]);
    if (bad) return { ok: false, error: bad };
    if (typeof args.content !== "string") return { ok: false, error: "content (string, SKILL.md complet) requis" };
    const nameError = validateSkillName(args.name);
    if (nameError) return this.reject(args.name, nameError);
    const name = args.name as string;
    if (getSkill(name) || skillDirExists(name)) return { ok: false, error: `skill « ${name} » existe déjà : utilise skills.edit` };
    const v = validateSkill(args.content, { dirName: name });
    if (!v.ok) return this.reject(name, v.reason);
    const prov = resolveProvenance();
    writeSkillFile(name, args.content);
    const { skill } = upsertSkill(v.skill, { createdBy: "agent", ...prov }, { forceDraft: true });
    return { ok: true, data: { ...publicSkill(skill), note: "créée en draft : activation par Bibi requise" } };
  }

  private edit(args: Record<string, unknown>): ToolCallResult {
    if (!isSkillsAgentWriteEnabled()) return this.reject(args.name, GATE_CLOSED);
    const bad = unknownArgs(args, ["name", "content", "expected_version"]);
    if (bad) return { ok: false, error: bad };
    if (typeof args.name !== "string") return { ok: false, error: "name (string) requis" };
    if (typeof args.content !== "string") return { ok: false, error: "content (string, SKILL.md complet) requis" };
    const current = getSkill(args.name);
    if (!current) return { ok: false, error: `skill inconnue : ${args.name}` };
    if (typeof args.expected_version !== "number" || args.expected_version !== current.version) {
      return { ok: false, error: `conflict: version courante ${current.version}, expected_version reçu ${String(args.expected_version)}` };
    }
    const v = validateSkill(args.content, { dirName: current.name });
    if (!v.ok) return this.reject(current.name, v.reason);
    if (v.skill.contentSha256 === current.content_sha256) {
      return { ok: true, data: { ...publicSkill(current), unchanged: true } };
    }
    const prov = resolveProvenance();
    writeSkillFile(current.name, args.content);
    const { skill } = upsertSkill(v.skill, { createdBy: "agent", ...prov }, { forceDraft: true });
    return { ok: true, data: { ...publicSkill(skill), note: "nouvelle version en draft : activation par Bibi requise" } };
  }
}

/**
 * Aligne le registre d'outils sur la gate d'écriture, sans redémarrage : ON ⇒
 * skills.create / skills.edit `ready` (requires_confirm, risk medium — mêmes
 * valeurs que la politique bootstrap) ; OFF ⇒ `disabled` (jamais supprimés).
 */
export function syncSkillsWriteToolsRegistry(): void {
  const enabled = isSkillsAgentWriteEnabled();
  for (const tool of WRITE_TOOLS) {
    if (enabled) {
      upsertEntry({
        tool_id: tool.name,
        server_id: SKILLS_SERVER_ID,
        description: tool.description,
        required_scopes: tool.requiredScopes,
        category: "dev",
        tags: ["skills", "procedures", "boby"],
        source: "builtin",
        install_status: "ready",
        risk_level: "medium",
        requires_confirm: true,
      });
    } else if (getEntry(tool.name)) {
      setInstallStatus(tool.name, "disabled");
    }
  }
}

export function isSkillsWriteTool(tool_id: string): boolean {
  return WRITE_TOOL_NAMES.has(tool_id);
}
