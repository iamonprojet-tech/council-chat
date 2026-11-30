// Aplatissement d'une AskRequest en un prompt texte unique (connecteurs CLI)
// ou en messages rôlés (connecteur HTTP type Ollama).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AskRequest } from "./types.ts";
import { listAll, type ToolRegistryEntry } from "../mcp/gateway/tools_registry.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";
import { curatedSchemaFor } from "../agentic/curated_tool_schemas.ts";
import { externalSchemaFor } from "../mcp/external/tool_schemas.ts";
import { getSetting } from "../db.ts";

// Constitution boby — chargée une fois au démarrage, préfixée à chaque
// prompt envoyé à n'importe quel connecteur. Bibi peut éditer le fichier
// à la racine du repo ; les modifs ne sont prises en compte qu'au redémarrage
// du backend (relance simple : launchctl unload/load le LaunchAgent).
let cachedConstitution: string | null = null;
function loadConstitution(): string {
  if (cachedConstitution !== null) return cachedConstitution;
  const candidates = [
    resolve(process.cwd(), "constitution.md"),
    resolve(process.cwd(), "docs/constitution.default.md"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        cachedConstitution = readFileSync(p, "utf8").trim();
        return cachedConstitution;
      } catch {
        /* fichier illisible : passe au suivant */
      }
    }
  }
  cachedConstitution = "";
  return cachedConstitution;
}

// PR-AGENTS-INJECT — règles cross-IA AGENTS.md §1+§2 injectées dans le
// system prompt de chaque appel council. Les LLMs distants (OpenRouter,
// Anthropic, OpenAI) sont stateless et ne voient pas le repo : sans cette
// injection, ils ignorent les conventions code (pas de console.log,
// crypto.timingSafeEqual, requêtes paramétrées, ...) et les interdits
// sécu (pas de curl|sh, pas de rm -rf /, pas de clé live en clair).
//
// On extrait UNIQUEMENT §1 (Conventions code) + §2 (Interdits sécu) — soit
// ~1500 tokens vs ~6500 pour le fichier complet. Le reste d'AGENTS.md
// (workflow CI, Conventional Commits, périmètres) parle d'outils git/CI
// qui ne s'appliquent pas au contenu d'une réponse LLM.
let cachedAgentsRules: string | null = null;
function loadAgentsRules(): string {
  if (cachedAgentsRules !== null) return cachedAgentsRules;
  const path = resolve(process.cwd(), "AGENTS.md");
  if (!existsSync(path)) {
    cachedAgentsRules = "";
    return cachedAgentsRules;
  }
  let full: string;
  try {
    full = readFileSync(path, "utf8");
  } catch {
    cachedAgentsRules = "";
    return cachedAgentsRules;
  }
  // Découpe entre "## 1." (inclus) et "## 3." (exclu). Le "## 3." est le
  // workflow CI obligatoire avant "task complete" — pertinent pour Claude
  // Code en local, pas pour un LLM qui produit du texte.
  const start = full.indexOf("\n## 1.");
  const end = full.indexOf("\n## 3.");
  if (start === -1 || end === -1 || end <= start) {
    cachedAgentsRules = "";
    return cachedAgentsRules;
  }
  cachedAgentsRules = full.slice(start + 1, end).trim();
  return cachedAgentsRules;
}

/**
 * Les conventions de code d'AGENTS.md ne partent qu'avec un tour lié à un dossier de code
 * (`contextPath`). Dans une discussion ordinaire, elles pesaient ~3 700 caractères par IA et par
 * tour pour rien : des règles de tests, de journaux et de SQL sur une question de tous les jours.
 */
function codeRulesFor(req: AskRequest): string {
  return req.contextPath ? loadAgentsRules() : "";
}

// Test helper : invalider le cache AGENTS (utile pour tests qui touchent au fichier)
export function _invalidateAgentsRulesCache(): void {
  cachedAgentsRules = null;
}

// Brief 1 v0.89.4 — filtre anti-leak des réponses mock dans l'history.
// Symptôme : Mistral/Llama regurgitaient "Claude: [Mock]... Codex: [Mock]..."
// dans leurs réponses parce que l'history contenait des turns mock précédents
// (connecteur sans clé API au moment du turn, ou MockConnector hidden).
// Marqueur unique partagé par tous les fallbacks : "(Mock)" entre parenthèses.
function isMockTurn(content: string): boolean {
  return /\(Mock\)/.test(content);
}

function filterHistory<T extends { content: string }>(history: readonly T[]): T[] {
  return history.filter((t) => !isMockTurn(t.content));
}

// PR-AGENCY v0.93.0 — Section AGENCY injectée dans le system prompt.
// L'IA apprend qu'elle peut proposer un workflow exécutable au lieu de
// répondre par "voici la commande à taper toi-même".
//
// Liste de tools chargée dynamiquement depuis tools_registry, cachée 60s
// pour ne pas re-query la DB à chaque tour. Filtrée :
//   - install_status === 'ready' uniquement (skip pending/failed/disabled)
//   - top 30, trié risk asc puis category puis tool_id
//   - description tronquée à 80 chars

const AGENCY_CACHE_TTL_MS = 60_000;
let agencyCache: { text: string; expiresAt: number } | null = null;

function rankRisk(level: "low" | "medium" | "high"): number {
  return level === "low" ? 0 : level === "medium" ? 1 : 2;
}

export function formatToolLine(e: ToolRegistryEntry): string {
  // La description d'un serveur ajouté par l'utilisateur est du texte distant non fiable :
  // elle n'entre pas dans la consigne d'une discussion (la boucle agentique la neutralise à part).
  const desc = e.server_id.startsWith("mcp:")
    ? "outil d'un serveur ajouté par l'utilisateur"
    : e.description.replace(/\s+/g, " ").slice(0, 80);
  const flags: string[] = [e.category];
  flags.push(`${e.risk_level} risk`);
  if (e.requires_confirm) flags.push("requires_confirm");
  return `- ${e.tool_id} [${flags.join(", ")}] : ${desc}${argsHint(e)}`;
}

/** Noms des paramètres connus d'un outil (« * » = obligatoire) : sans eux l'IA devait les deviner. */
function argsHint(e: ToolRegistryEntry): string {
  const schema = curatedSchemaFor(e.tool_id) ?? (e.server_id.startsWith("mcp:") ? externalSchemaFor(e.tool_id) : null);
  const names = Object.keys((schema?.properties as Record<string, unknown> | undefined) ?? {}).slice(0, 8);
  if (names.length === 0) return "";
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as string[]) : []);
  return ` — args : ${names.map((n) => (required.has(n) ? `${n}*` : n)).join(", ")}`;
}

export function buildAgencySection(hints?: string[]): string {
  const now = Date.now();
  // `hints` = tool_ids suggérés par le cerveau (advisory). Filtrés aux strings
  // non vides ; set vide ⇒ traité comme absent (chemin caché inchangé).
  const hintSet =
    hints && hints.length > 0
      ? new Set(hints.filter((h): h is string => typeof h === "string" && h.length > 0))
      : null;
  const useHints = hintSet !== null && hintSet.size > 0;
  // Chemin SANS hints : strictement inchangé (lit le cache global comme avant,
  // 0 régression). Le chemin AVEC hints recompute SANS toucher au cache (sinon
  // il empoisonnerait les appels sans hints).
  if (!useHints && agencyCache && agencyCache.expiresAt > now) return agencyCache.text;

  let entries: ToolRegistryEntry[] = [];
  try {
    entries = listAll();
  } catch {
    entries = [];
  }
  // Hardening 28-mai — round-robin par server_id pour garantir que chaque
  // service avec un adapter ready apparaisse dans la liste (sinon les services
  // avec 11 tools genre gmail bouffent toute la quota, ou pire, sont absents
  // si triés en fin par risk=high). Pattern : top 3 tools par server, jusqu'à
  // un cap global de 60 tools — assure couverture + reste sous budget tokens.
  // Recherche web éteinte : `web.search` échouerait à chaque appel, donc une discussion ne le propose pas
  // (sinon l'IA le propose et l'utilisateur voit « Action échouée »).
  const webOff = getSetting("answer.search_grounding.enabled") !== "true";
  const allReady = entries
    .filter(isToolSelectableForAgents)
    .filter((e) => !(webOff && e.tool_id === "web.search"))
    .sort((a, b) => {
      const r = rankRisk(a.risk_level) - rankRisk(b.risk_level);
      if (r !== 0) return r;
      const c = a.category.localeCompare(b.category);
      if (c !== 0) return c;
      return a.tool_id.localeCompare(b.tool_id);
    });
  const byServer = new Map<string, ToolRegistryEntry[]>();
  for (const e of allReady) {
    const arr = byServer.get(e.server_id) ?? [];
    arr.push(e);
    byServer.set(e.server_id, arr);
  }
  const ready: ToolRegistryEntry[] = [];
  const PER_SERVER_CAP = 4; // assure couverture des services hétérogènes
  const GLOBAL_CAP = 60;
  // 1re passe : top N par server (round-robin équitable)
  for (let i = 0; i < PER_SERVER_CAP && ready.length < GLOBAL_CAP; i++) {
    for (const [, list] of byServer) {
      if (list[i] && ready.length < GLOBAL_CAP) ready.push(list[i]!);
    }
  }
  // 2e passe : reste si budget non saturé (servers avec plus de PER_SERVER_CAP tools)
  for (const [, list] of byServer) {
    for (let i = PER_SERVER_CAP; i < list.length && ready.length < GLOBAL_CAP; i++) {
      ready.push(list[i]!);
    }
  }

  // Priorisation par le cerveau (advisory, ADDITIVE) : si des tool_ids sont
  // suggérés, on GARANTIT leur présence + on les met EN TÊTE — y compris ceux
  // que le cap round-robin aurait évincés (on les repêche depuis allReady).
  // On ne RETIRE jamais les autres tools (le cap global reste 60). Un tool_id
  // hinté absent du registry/non-ready est simplement ignoré (anti-hallucination).
  let shown = ready;
  if (useHints) {
    const hinted = allReady.filter((e) => hintSet!.has(e.tool_id));
    const rest = ready.filter((e) => !hintSet!.has(e.tool_id));
    const seen = new Set<string>();
    shown = [];
    for (const e of [...hinted, ...rest]) {
      if (seen.has(e.tool_id)) continue;
      seen.add(e.tool_id);
      shown.push(e);
      if (shown.length >= GLOBAL_CAP) break;
    }
  }

  const toolsBlock = shown.length === 0
    ? "(aucun tool installé pour l'instant — propose un workflow vide ou réponds normalement)"
    : shown.map(formatToolLine).join("\n");

  const text = `## Agency — tu peux AGIR via workflows

Les tools ci-dessous sont ceux de boby, pas tes outils natifs : ils n'apparaissent pas dans ta propre liste d'outils, et c'est normal. Ils sont branchés et prêts. Tu t'en sers en écrivant le bloc workflow décrit plus bas ; boby l'exécute après l'accord de Bibi. Ne réponds jamais qu'un tool de cette liste est absent ou non connecté. Si la demande de Bibi requiert UNE ACTION (créer, supprimer, envoyer, déployer, lire un fichier, exécuter une commande, etc.) ou nomme un de ces tools, tu DOIS proposer un workflow exécutable au lieu d'expliquer la procédure à Bibi.

Tools disponibles (extrait, ${shown.length}/${entries.length} listés ; « args » = noms des paramètres, * = obligatoire) :
${toolsBlock}

### Format de réponse quand une action est requise

Réponds en TEXTE NORMAL (résumé de ce que tu vas faire), puis termine ta réponse par UN SEUL bloc :

\`\`\`workflow
{
  "goal": "<description courte de l'objectif>",
  "summary": "<une phrase pour le bandeau d'approbation>",
  "steps": [
    {"step": 1, "tool_id": "<tool_id exact de la liste ci-dessus>", "args": {"<clé>": "<valeur>"}, "depends_on": []},
    {"step": 2, "tool_id": "<...>", "args": {"<...>": "<...>"}, "depends_on": [1]}
  ]
}
\`\`\`

Règles strictes :
- Les clés JSON sont en anglais et figées : \`goal\`, \`summary\`, \`steps\`, \`step\`, \`tool_id\`, \`args\`, \`depends_on\`.
- \`tool_id\` doit correspondre EXACTEMENT à un id de la liste ci-dessus (le serveur rejette les autres).
- N'invente pas de tool_id : si rien dans la liste ne convient, dis-le clairement au lieu de bricoler.
- \`depends_on\` est un tableau d'index de steps précédents (vide pour le premier).
- Ne tague PAS toi-même \`requires_confirm\` : le serveur le calcule depuis le registry.
- Bibi recevra un bouton [Approuver] et c'est lui qui décide. Tu ne déclenches rien tout seul.

Si la demande est purement informative (question, conseil, explication) et ne demande aucun de ces tools, réponds normalement SANS bloc workflow.`;

  // Ne mémoïse QUE la variante sans hints (le cache global est partagé par tous
  // les appels ; une variante hintée le corromprait pour les appels sans hints).
  if (!useHints) agencyCache = { text, expiresAt: now + AGENCY_CACHE_TTL_MS };
  return text;
}

// Test helper : invalider le cache (utile pour les tests qui modifient registry)
export function _invalidateAgencyCache(): void {
  agencyCache = null;
}

/** Identité réelle d'un connecteur du council (nom affiché + modèle effectif). */
export interface ConnectorIdentity {
  /** Nom affiché dans le council (ex: "Claude", "MiniMax"). */
  name: string;
  /** Modèle RÉELLEMENT appelé (ex: "minimax/minimax-m2.7", "claude-opus-4-8"). */
  model: string;
}

// 30-mai — Fix "les 10 IA ignorent quel modèle elles sont" : sans cette ligne,
// chaque LLM distant (stateless) devine son identité depuis ses priors ou
// l'historique → contradictions (Gemini se croit en 3.5 Flash, Llama hallucine
// son nom de modèle, etc.). On la lui DIT explicitement, en tête de system prompt.
function buildIdentityBlock(identity?: ConnectorIdentity): string {
  if (!identity) return "";
  return (
    `[Identité] Dans le council multi-IA de boby, tu es « ${identity.name} », ` +
    `tournant sur le modèle ${identity.model}. Si on te demande quelle IA ou quel ` +
    `modèle tu es, réponds EXACTEMENT cela. Ne devine pas, n'utilise pas tes priors ` +
    `d'entraînement, et ne te fie pas à ce que d'autres IA ont affirmé dans l'historique.`
  );
}

export function flattenPrompt(req: AskRequest, identity?: ConnectorIdentity): string {
  const parts: string[] = [];
  const identityBlock = buildIdentityBlock(identity);
  if (identityBlock) parts.push(identityBlock);
  const constitution = loadConstitution();
  if (constitution) parts.push(`[Constitution boby]\n${constitution}`);
  const agentsRules = codeRulesFor(req);
  if (agentsRules) {
    parts.push(`[AGENTS.md — règles cross-IA non négociables]\n${agentsRules}`);
  }
  // Proposition jamais lue à ce tour : l'IA promettrait une action qui n'arrive pas, et la consigne coûte des jetons.
  if (req.agency !== false) parts.push(`[Agency]\n${buildAgencySection(req.toolHints)}`);
  if (req.system) parts.push(`[Consigne]\n${req.system}`);
  const cleanHistory = filterHistory(req.history);
  if (cleanHistory.length > 0) {
    const ctx = cleanHistory.map((t) => `${t.name}: ${t.content}`).join("\n\n");
    parts.push(`[Contexte de la conversation]\n${ctx}`);
  }
  parts.push(`[Message à traiter]\n${req.prompt}`);
  parts.push("[Instruction] Réponds directement, en français, de façon concise et utile.");
  return parts.join("\n\n");
}

export interface RoleMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export function toRoleMessages(req: AskRequest, identity?: ConnectorIdentity): RoleMessage[] {
  const msgs: RoleMessage[] = [];
  const constitution = loadConstitution();
  // FIX bug vLLM Qwen3.6: refuse 2 system messages consécutifs.
  // On merge identité + constitution + req.system en 1 seul message system.
  const systemParts: string[] = [];
  const identityBlock = buildIdentityBlock(identity);
  if (identityBlock) systemParts.push(identityBlock);
  if (constitution) systemParts.push(`[Constitution boby]\n${constitution}`);
  const agentsRules = codeRulesFor(req);
  if (agentsRules) {
    systemParts.push(`[AGENTS.md — règles cross-IA non négociables]\n${agentsRules}`);
  }
  if (req.agency !== false) systemParts.push(buildAgencySection(req.toolHints));
  if (req.system) systemParts.push(req.system);
  if (systemParts.length > 0) {
    msgs.push({ role: "system", content: systemParts.join("\n\n") });
  }
  for (const t of filterHistory(req.history)) {
    msgs.push({
      role: t.role === "assistant" ? "assistant" : "user",
      content: t.role === "user" ? t.content : `${t.name}: ${t.content}`,
    });
  }
  msgs.push({ role: "user", content: req.prompt });
  return msgs;
}
