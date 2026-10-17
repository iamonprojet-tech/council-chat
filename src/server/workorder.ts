// Génération + validation du work order JSON.
// Le schéma ci-dessous est la source de vérité ; docs/work_order.schema.json
// en est la copie publique (les deux doivent rester identiques).
import { Ajv } from "ajv";
import { insertMessage, insertWorkOrder, listMessages, type WorkOrderRow } from "./db.ts";
import { ConnectorAdmissionError, getConnector, getEnabledConnectors, prepareConnectorRequest, markConnectorInferenceSuccess, markConnectorInferenceFailure } from "./connectors/registry.ts";
import { derivesFromAttachment, readsAttachmentSafely } from "./conversation_files.ts";

export interface WorkOrder {
  project_name: string;
  project_path: string;
  goal: string;
  executor: "claude-code" | "codex";
  tasks: string[];
  constraints: string[];
  files_to_create: string[];
  files_to_modify: string[];
  acceptance_criteria: string[];
  risk_level: "low" | "medium" | "high";
  requires_human_approval: true;
  /**
   * Où tourne l'agent. Absent sur les work orders antérieurs, d'où l'optionnel :
   * `resolveIsolation` (executor.ts) tranche alors selon l'environnement.
   *   - "sandbox" : worktree git isolé, diff soumis à approbation avant merge ;
   *   - "host"    : directement dans le dossier projet (refusé en production
   *                 sans override explicite).
   */
  isolation?: "host" | "sandbox";
}

// Chemins relatifs, sans "..", sans préfixe "/" (durcissement — audit Codex).
const SAFE_PATH = "^(?!/)(?!.*\\.\\.).+";
const strItem = { type: "string", minLength: 1 } as const;
const pathItem = { type: "string", minLength: 1, pattern: SAFE_PATH } as const;

// NB : pas de champ "$schema" ici — Ajv valide en draft-07 (par défaut).
// docs/work_order.schema.json garde l'en-tête 2020-12 à titre documentaire.
export const WORK_ORDER_SCHEMA = {
  title: "boby Work Order",
  type: "object",
  additionalProperties: false,
  required: [
    "project_name", "project_path", "goal", "executor", "tasks", "constraints",
    "files_to_create", "files_to_modify", "acceptance_criteria", "risk_level",
    "requires_human_approval",
  ],
  properties: {
    project_name: { type: "string", minLength: 1 },
    project_path: { type: "string", minLength: 1 },
    goal: { type: "string", minLength: 1 },
    executor: { type: "string", enum: ["claude-code", "codex"] },
    tasks: { type: "array", minItems: 1, items: strItem },
    constraints: { type: "array", items: strItem },
    files_to_create: { type: "array", items: pathItem },
    files_to_modify: { type: "array", items: pathItem },
    acceptance_criteria: { type: "array", minItems: 1, items: strItem },
    risk_level: { type: "string", enum: ["low", "medium", "high"] },
    requires_human_approval: { type: "boolean", const: true },
    // Hors `required` : les work orders déjà en base n'ont pas ce champ et
    // doivent rester valides.
    isolation: { type: "string", enum: ["host", "sandbox"] },
  },
} as const;

// nosemgrep: javascript.ajv.security.audit.ajv-allerrors-true.ajv-allerrors-true -- allErrors voulu : on renvoie TOUTES les erreurs de validation du work order (cf validateFn.errors plus bas) ; payload interne borné, pas un input massif non contrôlé.
const ajv = new Ajv({ allErrors: true });
const validateFn = ajv.compile(WORK_ORDER_SCHEMA);

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateWorkOrder(payload: unknown): ValidationResult {
  const ok = validateFn(payload);
  if (ok) return { ok: true, errors: [] };
  const errors = (validateFn.errors ?? []).map(
    (e) => `${e.instancePath || "/"} ${e.message ?? ""}`.trim(),
  );
  return { ok: false, errors };
}

/**
 * Extrait le premier objet JSON d'une réponse de modèle.
 * Le suivi des chaînes/échappements évite qu'un `}` dans une string casse
 * l'extraction (audit Codex).
 */
export function extractJson(text: string): Record<string, unknown> | null {
  // On essaie CHAQUE bloc ``` dans l'ordre, puis le texte brut. Avant, seul le
  // premier bloc était tenté : un modèle qui illustrait une commande shell
  // avant de livrer son JSON faisait échouer l'extraction alors que le JSON
  // était juste en dessous (audit ticket unique 2026-08-10, P0 #10c).
  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    if (m[1]) candidates.push(m[1]);
  }
  candidates.push(text);
  for (const candidate of candidates) {
    const parsed = scanBalancedObject(candidate);
    if (parsed) return parsed;
  }
  return null;
}

/** Premier objet `{...}` équilibré d'une chaîne, ou null. */
function scanBalancedObject(s: string): Record<string, unknown> | null {
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Nombre minimal de messages exploitables avant d'accepter de générer un ordre
 * de travail. En dessous, le modèle n'a rien à résumer et répond « Discussion
 * vide » — ce qui remontait à Bibi sous forme d'erreur de parsing JSON.
 */
const MIN_MESSAGES_FOR_WORK_ORDER = 2;

export interface GenerateResult {
  ok: boolean;
  workOrder?: WorkOrder;
  generator?: { id: string; name: string };
  row?: WorkOrderRow;
  errors?: string[];
  raw?: string;
}

/**
 * Demande à un connecteur de produire un work order JSON à partir de la
 * conversation. Le serveur n'injecte que `project_path`, `executor` et
 * `requires_human_approval` ; tout le reste est validé tel que produit
 * (aucun défaut silencieux — audit Codex).
 */
export async function generateWorkOrder(
  conversationId: string,
  opts: {
    connectorId?: string;
    projectPath?: string;
    executor?: string;
    isolation?: string;
  } = {},
): Promise<GenerateResult> {
  const projectPath = opts.projectPath?.trim() ?? "";
  if (!projectPath) {
    return {
      ok: false,
      errors: ["Dossier projet cible requis avant toute génération."],
    };
  }
  if (opts.executor && opts.executor !== "claude-code" && opts.executor !== "codex") {
    return { ok: false, errors: [`Exécutant indisponible : ${opts.executor}`] };
  }

  if (opts.connectorId && !getConnector(opts.connectorId)) return { ok: false, errors: [`Connecteur ${opts.connectorId} introuvable`] };

  const executor: WorkOrder["executor"] =
    opts.executor === "codex"
      ? "codex"
      : "claude-code";
  // Garde AVANT l'appel LLM : une conversation sans matière produit une
  // réponse du type « Discussion vide », donc un échec présenté comme une
  // erreur de parsing JSON — incompréhensible, et payé au passage. On refuse
  // en amont, en disant quoi faire (audit ticket unique 2026-08-10, P0 #10b).
  const usable = listMessages(conversationId).filter(
    (m) => m.status === "done" && m.content.trim().length > 0,
  );
  if (usable.length < MIN_MESSAGES_FOR_WORK_ORDER) {
    return {
      ok: false,
      errors: [
        `Cette conversation ne contient que ${usable.length} message(s) exploitable(s) : ` +
        `il en faut au moins ${MIN_MESSAGES_FOR_WORK_ORDER}. Échange d'abord sur ce que tu veux ` +
        `faire, puis relance la génération — l'ordre de travail est dérivé de la discussion.`,
      ],
    };
  }

  const digest = usable.map((m) => `${m.author_name} : ${m.content}`).join("\n\n");

  const prompt =
    `À partir de la discussion suivante, produis UN SEUL objet JSON ` +
    `(work order) STRICTEMENT conforme à ce schéma :\n` +
    `${JSON.stringify(WORK_ORDER_SCHEMA.properties, null, 2)}\n\n` +
    `"tasks" et "acceptance_criteria" doivent être non vides. ` +
    `Les chemins de "files_to_create"/"files_to_modify" sont relatifs au ` +
    `projet, sans "..". Réponds UNIQUEMENT avec le JSON.\n\n` +
    `Discussion :\n${digest}`;

  // Plan v3 2.5 — discussion qui reprend une pièce jointe : génération sans aucun outil, par une IA qui sait les couper.
  const confined = derivesFromAttachment(usable);
  const preferred = getConnector(opts.connectorId ?? (executor === "codex" ? "codex" : "claude"));
  if (opts.connectorId && confined && preferred && !readsAttachmentSafely(preferred)) {
    return { ok: false, errors: [`${preferred.displayName} garde ses outils : cette discussion reprend une pièce jointe, générez l'ordre de travail avec Claude ou Kimi.`] };
  }
  const candidates = opts.connectorId ? [preferred!] : [preferred, ...getEnabledConnectors().filter((c) => c !== preferred)];
  let connector;
  for (const candidate of candidates) {
    if (!candidate || (confined && !readsAttachmentSafely(candidate))) continue;
    try { connector = await prepareConnectorRequest(candidate); } catch { continue; }
    if (connector) break;
  }
  if (!connector) return { ok: false, errors: ["Aucune IA connectée et compatible pour générer ce plan. Vérifie les connexions dans Réglages."] };
  const generator = { id: connector.id, name: connector.displayName };
  let raw = "";
  try {
    const handle = await connector.sendMessage({ prompt, history: [], noTools: confined });
    for await (const chunk of connector.fetchReply(handle)) raw += chunk.delta;
    if (!raw.trim()) throw new Error("Réponse vide.");
    markConnectorInferenceSuccess(connector);
  } catch (err) {
    if (!(err instanceof ConnectorAdmissionError)) markConnectorInferenceFailure(connector, err);
    return { ok: false, generator, errors: [`Échec génération avec ${generator.name} : ${String(err)}`] };
  }

  const parsed = extractJson(raw);
  if (!parsed) return { ok: false, generator, errors: ["Aucun JSON exploitable dans la réponse"], raw };

  // Seuls ces champs sont fixés côté serveur ; le reste est validé tel quel.
  // `isolation` en fait partie : c'est une décision de sécurité, pas quelque
  // chose qu'on laisse un modèle choisir dans son JSON.
  const candidate: Record<string, unknown> = {
    ...parsed,
    project_path: projectPath,
    executor,
    // Une discussion qui reprend une pièce jointe ne s'exécute jamais hors bac à sable.
    isolation: opts.isolation === "host" && !confined ? "host" : "sandbox",
    requires_human_approval: true,
  };

  const result = validateWorkOrder(candidate);
  if (!result.ok) {
    return { ok: false, generator, errors: result.errors, raw, workOrder: candidate as unknown as WorkOrder };
  }

  const wo = candidate as unknown as WorkOrder;
  const row = insertWorkOrder(conversationId, wo);
  insertMessage({
    conversation_id: conversationId,
    role: "system",
    author_id: "system",
    author_name: "Work order",
    tier: 1,
    content: `Plan généré par ${generator.name} (brouillon) — id ${row.id}. En attente de validation humaine.`,
    status: "done",
    meta: { workOrderId: row.id, generator },
  });
  return { ok: true, workOrder: wo, row, generator };
}

/** Met en forme le work order en instructions pour l'agent exécutant. */
export function buildExecutorPrompt(wo: WorkOrder, effectiveProjectPath?: string): string {
  if (effectiveProjectPath === undefined) effectiveProjectPath = wo.project_path;
  const bullets = (xs: string[]): string =>
    xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (aucun)";
  return [
    "Tu exécutes un WORK ORDER approuvé dans l'interface. Respecte-le strictement.",
    "Travaille uniquement dans le CHEMIN EFFECTIF indiqué. Ignore tout autre chemin absolu éventuellement cité dans le contexte.",
    "",
    `PROJET : ${wo.project_name}`,
    `CHEMIN EFFECTIF : ${effectiveProjectPath}`,
    `OBJECTIF : ${wo.goal}`,
    `NIVEAU DE RISQUE : ${wo.risk_level}`,
    "",
    `TÂCHES :\n${bullets(wo.tasks)}`,
    "",
    `CONTRAINTES :\n${bullets(wo.constraints)}`,
    "",
    `FICHIERS À CRÉER :\n${bullets(wo.files_to_create)}`,
    "",
    `FICHIERS À MODIFIER :\n${bullets(wo.files_to_modify)}`,
    "",
    `CRITÈRES D'ACCEPTATION :\n${bullets(wo.acceptance_criteria)}`,
    "",
    "À la fin, liste précisément ce que tu as fait et l'état de chaque critère d'acceptation.",
  ].join("\n");
}
