// Registre des connecteurs : instanciation, kill switch, cooldown, état.
// Le kill switch et l'activation globale du Tier 2 sont persistés en base
// (table settings). Le cooldown Tier 2 est tenu en mémoire (process courant).
import { observeCodexReplySuccess } from "../usage/quotas.ts";
import { createHash } from "node:crypto";

import { db, getSetting, setSetting } from "../db.ts";
import { getBreakerState, resetBreaker } from "../health/circuit_breaker.ts";
import type { Connector, ConnectorInfo, HealthStatus } from "./types.ts";
import { MockConnector } from "./mock.ts";
import { AUTH_FAILURE_RE, explainConnectorError } from "./user_messages.ts";
import { catalogFor } from "./model_catalog.ts";
import { readsAttachmentSafely } from "../conversation_files.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { advanceCodexAuthEpoch, codexAuthEpoch, codexAuthFileStamp } from "./codex_auth_epoch.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { OpencodeCliConnector } from "./opencode-cli.ts";
import { DeepSeekApiConnector } from "./deepseek_api.ts";
import { GrokApiConnector } from "./grok_api.ts";
import { GlmApiConnector } from "./glm_api.ts";
// 2026-09-08 — Consolidation roster (Bibi) : Mistral/Qwen/MiniMax retirés du
// council (« uniquement les meilleurs »). Imports conservés commentés pour
// réintégration éventuelle.
// import { MistralApiConnector } from "./mistral_api.ts";
// import { QwenApiConnector } from "./qwen_api.ts";
// import { MiniMaxApiConnector } from "./minimax_api.ts";
// PR-PERF v0.94.0 — boby-local (Qwen3.6 27B sur pod) et PerplexityChat
// retirés du council pour alléger le pool et focus sur les IAs SOTA cloud.
// Fichiers conservés pour réintégration ultérieure (cf. BobyLocalConnector,
// PerplexityChatConnector). Import à dé-commenter quand prêt à revenir.
// import { BobyLocalConnector } from "./boby-local.ts";
// import { PerplexityChatConnector } from "./perplexity-chat.ts";

// Conseil 7 IAs cloud SOTA + utility/local/mock connectors.
// 2026-09-08 — Roster consolidé (Bibi) : Claude · GPT · Gemini · Grok · Kimi ·
// DeepSeek · GLM. Mistral/Qwen/MiniMax retirés (« uniquement les meilleurs »).
// boby-local (cerveau souverain) + connecteur cyber à réintégrer en 1B.
const CONNECTORS: Connector[] = [
  new ClaudeCliConnector(),
  new CodexCliConnector(),
  new GeminiCliConnector(),
  new KimiCliConnector(),
  new OpencodeCliConnector(),
  new DeepSeekApiConnector(),
  new GrokApiConnector(),
  new GlmApiConnector(),
  // 2026-09-08 — soft-removed (consolidation roster) :
  // new MistralApiConnector(),
  // new QwenApiConnector(),
  // new MiniMaxApiConnector(),
  // new BobyLocalConnector(),   // PR-PERF v0.94.0 — soft-removed (réintégration 1B)
  // new PerplexityChatConnector(), // PR-PERF v0.94.0 — soft-removed
  new MockConnector(),
];

const byId = new Map(CONNECTORS.map((c) => [c.id, c]));

const INFERENCE_SENTINEL = "BOBY_HEALTH_OK";
const DEFAULT_INFERENCE_TIMEOUT_MS = 45_000;
export const INFERENCE_HEALTH_TTL_MS = 15 * 60_000;
const inferenceHealth = new Map<string, HealthStatus>();
const inferenceProbes = new Map<string, Promise<HealthStatus>>();

// --- Persistance de la santé d'inférence (BOBY-AUDIT-0004) ------------------
// La santé d'inférence vivait UNIQUEMENT dans la Map ci-dessus : chaque
// redémarrage la remettait à zéro. Conséquence observée en production après le
// boot de 16:15 : `getOperationalConnectors()` renvoyait une liste VIDE, la
// phase plan était silencieusement sautée, et l'utilisateur se voyait proposer
// d'approuver une « exécution directe » présentée comme le résultat d'une
// planification collective.
//
// La santé validée est donc écrite en base. Le TTL reste appliqué à la
// LECTURE : une validation de plus de 15 minutes demeure périmée. Ce qui change,
// c'est qu'une validation récente n'est plus perdue par un simple redémarrage.
const SETTING_SANTE_INFERENCE = "connector_inference_health";

/**
 * Une IA déconnectée de son compte le reste jusqu'à ce que l'utilisateur la reconnecte : ce
 * n'est pas un incident transitoire. Sans persistance, chaque redémarrage la croyait de
 * nouveau « disponible » et lui envoyait la première demande (carte d'erreur garantie pour un
 * CLI sans contrôle de connexion peu coûteux, comme Kimi ou Grok). Levé par une réponse
 * réussie, par « Tester », ou par un changement de configuration.
 */
function estDeconnexionConstatee(health: HealthStatus): boolean {
  return health.needsLogin === true && health.inference_tested === true && typeof health.tested_at === "string";
}

/**
 * Empreinte de la CONFIGURATION fournisseur du processus.
 *
 * Sépare deux choses que la persistance confondait : le cache de DISPONIBILITÉ
 * (« une inférence a réussi il y a moins de 15 min ») et l'AUTORISATION d'appeler
 * le fournisseur. L'autorisation reste évaluée en direct — `isEnabled()` teste le
 * kill switch AVANT toute lecture de santé, et `getOperationalConnectors()` passe
 * par lui. Le cache, lui, doit être invalidé quand la configuration change :
 * une clé retirée ou un binaire CLI déplacé rendent caduque une disponibilité
 * mesurée sous l'ancienne configuration. Le bascule tier 2 et le kill switch,
 * eux, sont des AUTORISATIONS : ils restent évalués en direct par `isEnabled()`
 * et n'entrent pas dans cette empreinte.
 *
 * SÉCURITÉ : seules les NOMS et la PRÉSENCE des variables entrent dans
 * l'empreinte, jamais leurs valeurs — rien de secret n'est dérivé ni stocké.
 * LIMITE ASSUMÉE : une CLÉ rotée sous le même nom ne change pas l'empreinte
 * (seule sa présence est retenue). Un chemin ou une URL modifiés, eux, la changent.
 * Ce cas reste borné par le TTL de 15 minutes et se solde, au pire, par un échec
 * d'inférence réel au prochain appel.
 */
export function configFingerprint(env: NodeJS.ProcessEnv = process.env): string {
  // Revue indépendante (MEDIUM `incomplete-connector-config-fingerprint`) : ne
  // retenir que la PRÉSENCE laissait passer un changement de VALEUR — déplacer
  // `GEMINI_CLI` vers un autre binaire, ou pointer une autre URL de base, ne
  // changeait pas l'empreinte alors que la disponibilité mesurée devenait
  // caduque. On distingue donc deux familles :
  //   - chemins et URL (`_CLI`, `_BASE_URL`, `_PROXY_URL`, `_API_BASE`) : ce ne
  //     sont pas des secrets, on hache la VALEUR ;
  //   - clés (`_API_KEY`) : on ne retient que la présence, jamais la valeur ni
  //     rien qui en dérive.
  const entrees = Object.keys(env)
    .filter((k) => /(_API_KEY|_CLI|_BASE_URL|_PROXY_URL|_API_BASE)$/.test(k))
    .sort()
    .map((k) => {
      const brut = (env[k] ?? "").trim();
      if (k.endsWith("_API_KEY")) return `${k}=${brut.length > 0 ? "1" : "0"}`;
      const valeur = brut.length === 0
        ? ""
        : createHash("sha256").update(brut).digest("hex").slice(0, 16);
      return `${k}:${valeur}`;
    });
  return createHash("sha256").update(entrees.join("\n")).digest("hex").slice(0, 32);
}

function connectorConfigFingerprint(id: string): string {
  const config = configFingerprint();
  return id === "codex"
    ? createHash("sha256").update([config, codexAuthFileStamp(), process.env.CODEX_CLI_MODEL ?? "gpt-6-astra", process.env.CODEX_REASONING_EFFORT ?? "high"].join("\n")).digest("hex").slice(0, 32)
    : config;
}

/**
 * Lit l'état persisté tel quel, sans TTL ni filtrage : c'est la base sur
 * laquelle `persistInferenceHealth()` fusionne. Le TTL appartient à la LECTURE
 * (`loadPersistedInferenceHealth`), pas à l'écriture — une entrée périmée n'a
 * pas à être effacée du stockage par un processus qui ne l'a jamais sondée.
 */
function lirePersisté(): Record<string, HealthStatus> {
  let raw: string | null = null;
  try {
    raw = getSetting(SETTING_SANTE_INFERENCE);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, HealthStatus> = {};
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!byId.has(id)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const health = value as HealthStatus;
    if (!estDeconnexionConstatee(health) && (health.ok !== true || typeof health.tested_at !== "string")) continue;
    out[id] = health;
  }
  return out;
}

function persistInferenceHealth(): void {
  // Revue indépendante (MEDIUM `lost-update-read-modify-write`) : lire puis
  // écrire sans verrou laisse deux processus s'écraser — au pire, une panne
  // CONNUE ressuscite parce que l'autre écrivain avait encore l'ancien succès en
  // mémoire. `BEGIN IMMEDIATE` prend le verrou d'écriture SQLite dès l'entrée :
  // la lecture et l'écriture deviennent indivisibles, y compris entre processus.
  // C'est le motif déjà employé ailleurs dans `db.ts` pour la chaîne d'audit.
  // `inTransaction` distingue « l'appelant a déjà ouvert une transaction » de
  // « le verrou d'écriture est pris par quelqu'un d'autre ». Confondre les deux
  // ferait retomber sur une écriture NON atomique précisément quand un autre
  // écrivain est actif — le cas que ce verrou existe pour couvrir.
  // `isTransaction` n'existe pas sur toutes les versions de `node:sqlite`
  // (revue indépendante, LOW). Sur un runtime qui ne l'expose pas, `undefined`
  // se lirait comme « pas de transaction » et on tenterait un BEGIN qui échoue —
  // ce qui est le comportement SÛR (on n'écrit pas), mais autant l'assumer.
  const propriétaire = typeof db.isTransaction === "boolean" ? !db.isTransaction : true;
  try {
    if (propriétaire) db.exec("BEGIN IMMEDIATE");
    try {
      persistInferenceHealthDansTransaction();
      if (propriétaire) db.exec("COMMIT");
    } catch (e) {
      if (propriétaire) { try { db.exec("ROLLBACK"); } catch { /* rien à annuler */ } }
      throw e;
    }
  } catch {
    // Verrou indisponible ou écriture impossible. La persistance est un CONFORT
    // (cf. `persistInferenceHealthDansTransaction`) : mieux vaut ne rien écrire
    // que d'écrire sans atomicité. L'état en mémoire, lui, reste correct.
  }
}

function persistInferenceHealthDansTransaction(): void {
  // FUSION, pas réécriture. Revue indépendante (MEDIUM `persisted-health-partial-load`) :
  // `loadPersistedInferenceHealth()` ne recharge QUE tant que la mémoire est vide.
  // Un connecteur sondé en échec juste après le boot rendait donc la mémoire non
  // vide alors qu'elle ne contenait qu'UNE entrée — et une réécriture complète
  // effaçait les succès persistés de TOUS les autres. Un redémarrage suivant les
  // aurait crus jamais sondés, et la mission se serait vue refusée en
  // `NO_COUNCIL_PARTICIPANTS` (BOBY-AUDIT-0004) faute de participant.
  //
  // On repart donc de l'état PERSISTÉ et on n'y touche que les entrées connues :
  // un succès en mémoire écrase la sienne, un échec en mémoire SUPPRIME la sienne
  // (l'intention d'origine : un succès périmé ne doit pas ressusciter), et ce
  // qu'on ne connaît pas reste intact.
  const serialisable: Record<string, HealthStatus> = lirePersisté();
  for (const id of inferenceHealth.keys()) delete serialisable[id];
  for (const [id, health] of inferenceHealth) {
    // Seuls les succès datés méritent d'être rechargés : un échec est
    // re-constaté au prochain préflight, et le persister figerait un incident
    // transitoire au-delà de sa durée réelle.
    if ((health.ok === true && typeof health.tested_at === "string") || estDeconnexionConstatee(health)) {
      // La disponibilité mesurée n'a de sens que sous la configuration qui l'a
      // produite : on la scelle avec son empreinte.
      serialisable[id] = { ...health, config_fingerprint: health.config_fingerprint ?? connectorConfigFingerprint(id) };
    }
  }
  try {
    setSetting(SETTING_SANTE_INFERENCE, JSON.stringify(serialisable));
  } catch {
    /* la persistance est un confort : jamais un point de panne du registre */
  }
}

let derniereRelecture = 0;
/** Anti-martèlement : au plus une relecture toutes les 5 s. */
const INTERVALLE_RELECTURE_MS = 5_000;

/**
 * Recharge la santé d'inférence persistée, ENTRÉE PAR ENTRÉE.
 *
 * Revue indépendante (HIGH `persisted-health-partial-load`) : la lecture était
 * tout-ou-rien — « si la mémoire contient quoi que ce soit, ne rien recharger ».
 * Il suffisait donc qu'UN connecteur soit sondé après le redémarrage, surtout en
 * ÉCHEC, pour que cette unique entrée bloque le rechargement des succès
 * persistés de TOUS les autres. Le council restait vide et les missions étaient
 * refusées en `NO_COUNCIL_PARTICIPANTS` — le défaut 0004 revenu par une autre
 * porte.
 *
 * Désormais : chaque identifiant est traité pour lui-même. Une entrée déjà en
 * mémoire n'est jamais écrasée (la mesure du processus courant fait foi) ; les
 * autres sont rechargées si elles sont fraîches et produites sous la même
 * configuration. Le pas de 5 s borne la fréquence de lecture.
 */
export function loadPersistedInferenceHealth(): number {
  const maintenant = Date.now();
  if (maintenant - derniereRelecture < INTERVALLE_RELECTURE_MS) return 0;
  derniereRelecture = maintenant;
  let raw: string | null = null;
  try {
    raw = getSetting(SETTING_SANTE_INFERENCE);
  } catch {
    return 0;
  }
  if (!raw) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
  let charges = 0;
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!byId.has(id)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const health = value as HealthStatus;
    // Le TTL s'applique au rechargement comme à la lecture : on ne ressuscite
    // jamais une validation périmée.
    // Une déconnexion constatée n'a pas de TTL : seule une reconnexion la lève.
    if (!estDeconnexionConstatee(health) && (health.ok !== true || !isFreshSuccessfulInference(health))) continue;
    // Cache de disponibilité invalidé si la configuration fournisseur a changé
    // depuis la mesure (clé retirée, CLI déplacé, bascule tier 2).
    if (health.config_fingerprint !== connectorConfigFingerprint(id)) continue;
    if (inferenceHealth.has(id)) continue;
    inferenceHealth.set(id, health);
    charges += 1;
  }
  return charges;
}

// Cooldown Tier 2 : id -> timestamp epoch ms jusqu'auquel le connecteur est gelé.
const cooldowns = new Map<string, number>();

// --- Kill switch -----------------------------------------------------------
export function isKilled(id: string): boolean {
  return getSetting(`killswitch:${id}`) === "1";
}
/** Oublie la preuve de réponse d'une IA (clé ajoutée ou retirée) : le prochain test repart de zéro. */
export function forgetInferenceHealth(id: string): void {
  inferenceHealth.delete(id);
  persistInferenceHealth();
}
export function setKilled(id: string, killed: boolean): void {
  inferenceHealth.delete(id);
  setSetting(`killswitch:${id}`, killed ? "1" : "0");
}

// --- Cooldown --------------------------------------------------------------
export function setCooldown(id: string, until: number): void {
  cooldowns.set(id, until);
}
export function getCooldown(id: string): number {
  const until = cooldowns.get(id) ?? 0;
  if (until <= Date.now()) {
    cooldowns.delete(id);
    return 0;
  }
  return until;
}
export function clearCooldown(id: string): void {
  cooldowns.delete(id);
}

// --- Disponibilité ---------------------------------------------------------
/**
 * Un connecteur est "enabled" s'il n'est pas tué et n'est pas Tier 2. Aucun
 * connecteur Tier 2 n'est enregistré : l'ancienne bascule `tier2_enabled`
 * n'avait donc aucun effet et a été retirée ; le Tier 2 reste fermé.
 */
export function isEnabled(c: Connector): boolean {
  if (isKilled(c.id)) return false;
  if (c.tier === 2) return false;
  return true;
}

function disabledConnectorHealth(): HealthStatus {
  return {
    ok: false,
    available: false,
    authenticated: null,
    inference_tested: false,
    failed: false,
    detail: "Connecteur désactivé.",
  };
}

export function getConnector(id: string): Connector | undefined {
  return byId.get(id);
}
export function listConnectors(): Connector[] {
  return [...CONNECTORS];
}
/**
 * Connecteurs activés visibles dans le council UI.
 * Exclut les hideFromCouncil (mock) tout en gardant l'accès direct via
 * getConnector() pour tests/smoke/eval.
 */
export function getEnabledConnectors(): Connector[] {
  return CONNECTORS.filter((c) => isEnabled(c) && !c.hideFromCouncil);
}
/** Tous les connecteurs enabled (y compris hideFromCouncil) — pour internals. */
export function getEnabledConnectorsInternal(): Connector[] {
  return CONNECTORS.filter(isEnabled);
}

/** Seule une inférence représentative réussie rend un membre routable. */
export function isConnectorOperational(c: Connector): boolean {
  // Les connecteurs internes (mock de tests/évals) ne sont jamais annoncés dans
  // le council et gardent leur chemin historique explicite.
  return c.hideFromCouncil === true || (
    currentInferenceHealth(c.id)?.ok === true &&
    getCooldown(c.id) === 0 &&
    getBreakerState(c.id).state === "closed"
  );
}

export function getOperationalConnectors(): Connector[] {
  return getEnabledConnectors().filter(isConnectorOperational);
}

/** Une admission périmée est un refus local, pas une panne du fournisseur. */
export class ConnectorAdmissionError extends Error {}

const admissionChecks = new WeakMap<Connector, () => void>();

/** Contrôle aussi la continuation de l'orchestrateur après la fin du flux. */
export function assertConnectorRequestCurrent(c: Connector): void {
  admissionChecks.get(c)?.();
}

/** Empreinte locale déjà disponible ; le compte Codex comporte aussi son époque. */
function requestIdentity(c: Connector): string {
  return `${c.id === "codex" ? codexAuthEpoch() : 0}:${connectorConfigFingerprint(c.id)}`;
}

/** Prépare une demande explicite sans payer une inférence de santé supplémentaire. */
export async function prepareConnectorRequest(c: Connector, signal?: AbortSignal): Promise<Connector | null> {
  signal?.throwIfAborted();
  if (!isEnabled(c)) return null;
  if (c.hideFromCouncil === true) return c;
  const identity = requestIdentity(c);
  const info = await connectorInfo(c, c.tier < 2, signal);
  signal?.throwIfAborted();
  const current = (): boolean => {
    const health = currentInferenceHealth(c.id);
    return identity === requestIdentity(c) && isEnabled(c) && getCooldown(c.id) === 0 &&
      getBreakerState(c.id).state === "closed" && health?.authenticated !== false &&
      health?.needsLogin !== true && health?.available !== false && health?.failed !== true;
  };
  if (info.request_ready !== true || !current()) return null;
  const check = (): void => {
    if (identity !== requestIdentity(c) || !isEnabled(c)) throw new ConnectorAdmissionError("Connexion modifiée ou indisponible : vérifiez-la avant une nouvelle demande.");
  };
  const prepared: Connector = {
    id: c.id, displayName: c.displayName, tier: c.tier, kind: c.kind,
    hideFromCouncil: c.hideFromCouncil,
    supportsAtelier: c.supportsAtelier,
    requiresManualLogin: c.requiresManualLogin.bind(c), supportsGroupDebate: c.supportsGroupDebate.bind(c),
    supportsStreaming: c.supportsStreaming.bind(c), healthCheck: c.healthCheck.bind(c),
    async sendMessage(req) {
      if (!current()) throw new ConnectorAdmissionError("Connexion indisponible avant envoi.");
      check();
      req.signal?.throwIfAborted();
      try { const handle = await c.sendMessage(req); check(); return handle; }
      catch (error) { check(); throw error; }
    },
    async *fetchReply(handle) {
      check();
      try {
        for await (const chunk of c.fetchReply(handle)) { check(); yield chunk; }
        check();
      } catch (error) { check(); throw error; }
    },
  };
  admissionChecks.set(prepared, check);
  return prepared;
}

export function markConnectorInferenceSuccess(c: Connector): void {
  assertConnectorRequestCurrent(c);
  if (c.id === "codex") observeCodexReplySuccess();
  inferenceHealth.set(c.id, {
    config_fingerprint: connectorConfigFingerprint(c.id),
    ok: true,
    available: true,
    authenticated: true,
    inference_tested: true,
    failed: false,
    tested_at: new Date().toISOString(),
    detail: "Disponible, authentifié, inférence testée avec succès.",
  });
  persistInferenceHealth();
}

export function markConnectorInferenceFailure(c: Connector, error: unknown): void {
  const prior = inferenceHealth.get(c.id) ?? {
    ok: false,
    available: true,
    authenticated: null,
    inference_tested: true,
    failed: true,
    detail: "Inférence testée : échec fournisseur non catégorisé.",
  };
  inferenceHealth.set(c.id, { ...failedInference({ ...prior, authenticated: null }, error, false), reason: explainConnectorError(c, error) });
  // Revue indépendante (MEDIUM `stale-success-persistence`) : ne pas se contenter
  // de ne PAS persister l'échec. Le succès précédemment écrit doit être RETIRÉ,
  // sinon un redémarrage survenant dans les 15 minutes le rechargerait et
  // traiterait comme opérationnel un connecteur dont la panne est connue.
  persistInferenceHealth();
}

/** Une nouvelle connexion ne réutilise jamais la preuve du compte précédent. */
export function invalidateCodexInference(): void {
  advanceCodexAuthEpoch();
  inferenceHealth.set("codex", {
    ok: false, available: true, authenticated: null, inference_tested: false,
    failed: false, detail: "Connexion modifiée : réponse à vérifier.",
  });
  persistInferenceHealth();
}

function preflightHealth(result: HealthStatus): HealthStatus {
  const available = result.available ?? result.ok;
  if (!result.ok || result.needsLogin === true || result.authenticated === false || result.failed === true) {
    return {
      ...result,
      ok: false,
      available,
      authenticated: result.authenticated ?? null,
      inference_tested: result.inference_tested ?? false,
      failed: result.failed ?? true,
    };
  }
  return {
    ok: false,
    available,
    authenticated: result.authenticated ?? null,
    inference_tested: false,
    failed: false,
    detail: "Disponible, inférence non testée.",
  };
}

export function failedInference(preflight: HealthStatus, error: unknown, timedOut: boolean): HealthStatus {
  const message = error instanceof Error ? error.message : String(error);
  const authFailed = AUTH_FAILURE_RE.test(message);
  return {
    ok: false,
    available: preflight.available !== false,
    authenticated: authFailed ? false : (preflight.authenticated ?? null),
    inference_tested: true,
    failed: true,
    tested_at: new Date().toISOString(),
    needsLogin: authFailed || undefined,
    detail: /User location is not supported|région réseau non prise en charge/iu.test(message)
      ? "Inférence testée : région réseau non prise en charge."
      : timedOut
      ? "Inférence testée : délai dépassé."
      : authFailed
        ? "Inférence testée : authentification refusée."
        : "Inférence testée : échec fournisseur non catégorisé.",
  };
}

export function isFreshSuccessfulInference(
  health: HealthStatus,
  now = Date.now(),
): boolean {
  if (health.ok !== true || health.inference_tested !== true || !health.tested_at) return false;
  const testedAt = Date.parse(health.tested_at);
  const age = now - testedAt;
  return Number.isFinite(testedAt) && age >= 0 && age <= INFERENCE_HEALTH_TTL_MS;
}

/** Vrai si une inférence réussie date de moins de `maxAgeMs` : inutile de la refaire. */
export function hasRecentInferenceSuccess(id: string, maxAgeMs: number): boolean {
  const h = currentInferenceHealth(id);
  const at = h?.tested_at ? Date.parse(h.tested_at) : NaN;
  return h?.ok === true && Number.isFinite(at) && Date.now() - at < maxAgeMs;
}

function currentInferenceHealth(id: string): HealthStatus | undefined {
  loadPersistedInferenceHealth();
  const health = inferenceHealth.get(id);
  if (health?.ok === true && (!isFreshSuccessfulInference(health) || (id === "codex" && health.config_fingerprint !== connectorConfigFingerprint(id)))) {
    inferenceHealth.delete(id);
    return undefined;
  }
  return health;
}

/** Vrai seulement si une déconnexion du compte a été constatée ; une santé inconnue ne compte pas. */
export function connectorKnownDisconnected(id: string): boolean {
  const health = currentInferenceHealth(id);
  return health !== undefined && estDeconnexionConstatee(health);
}

/**
 * Sonde unique, bornée et représentative du vrai chemin d'un participant.
 * Aucune sortie fournisseur brute n'est renvoyée à l'UI.
 */
async function runConnectorInferenceProbe(
  c: Connector,
  options: { timeoutMs?: number },
): Promise<HealthStatus> {
  const identity = requestIdentity(c);
  const superseded = (): boolean => identity !== requestIdentity(c);
  const latestHealth = (): HealthStatus => currentInferenceHealth(c.id) ?? preflightHealth({ ok: true, detail: "Connexion modifiée : réponse à vérifier." });
  let rawPreflight: HealthStatus;
  try {
    rawPreflight = await c.healthCheck();
  } catch {
    rawPreflight = { ok: false, detail: "Préflight du connecteur en échec." };
  }
  if (!isEnabled(c)) return disabledConnectorHealth();
  if (superseded()) return latestHealth();
  const preflight = preflightHealth(rawPreflight);
  if (!rawPreflight.ok || preflight.failed === true || preflight.needsLogin === true || preflight.authenticated === false || preflight.available === false) {
    inferenceHealth.set(c.id, preflight);
    return preflight;
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_INFERENCE_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | null = null;
  try {
    const consume = async (): Promise<void> => {
      const handle = await c.sendMessage({
        prompt: `Réponds exactement ${INFERENCE_SENTINEL}, sans outil ni explication.`,
        history: [],
        system: "Sonde technique bornée de disponibilité.",
        signal: controller.signal,
      });
      if (!isEnabled(c)) return;
      let response = "";
      for await (const chunk of c.fetchReply(handle)) {
        response += chunk.delta;
        if (response.length > 512) throw new Error("health sentinel absent");
      }
      if (response.trim() !== INFERENCE_SENTINEL) throw new Error("health sentinel absent");
    };
    await Promise.race([
      consume(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error("health inference timeout"));
        }, timeoutMs);
      }),
    ]);
    if (!isEnabled(c)) return disabledConnectorHealth();
    if (superseded()) return latestHealth();
    resetBreaker(c.id);
    markConnectorInferenceSuccess(c);
    const health = inferenceHealth.get(c.id)!;
    return health;
  } catch (error) {
    if (!isEnabled(c)) return disabledConnectorHealth();
    if (superseded()) return latestHealth();
    const health = { ...failedInference(preflight, error, timedOut), reason: explainConnectorError(c, timedOut ? new Error("timeout") : error) };
    inferenceHealth.set(c.id, health);
    // Comme pour un échec en conversation : le succès persisté est retiré, et une
    // déconnexion constatée par « Tester » survit au redémarrage.
    persistInferenceHealth();
    return health;
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

export function probeConnectorInference(
  c: Connector,
  options: { timeoutMs?: number } = {},
): Promise<HealthStatus> {
  if (!isEnabled(c)) return Promise.resolve(disabledConnectorHealth());
  const existing = inferenceProbes.get(c.id);
  if (existing) return existing;
  const probe = runConnectorInferenceProbe(c, options).finally(() => {
    if (inferenceProbes.get(c.id) === probe) inferenceProbes.delete(c.id);
  });
  inferenceProbes.set(c.id, probe);
  return probe;
}

/** Au plus une inférence par membre visible et activé, en parallèle. */
export async function probeAllConnectorInfo(): Promise<ConnectorInfo[]> {
  await Promise.all(
    CONNECTORS.filter((c) => !c.hideFromCouncil && isEnabled(c)).map((c) =>
      probeConnectorInference(c),
    ),
  );
  return Promise.all(CONNECTORS.map((c) => connectorInfo(c, true)));
}

export function _resetInferenceHealthForTest(): void {
  inferenceHealth.clear();
  inferenceProbes.clear();
  derniereRelecture = 0;
  try { setSetting(SETTING_SANTE_INFERENCE, "{}"); } catch { /* base absente */ }
}

// --- Vue sérialisable pour le frontend -------------------------------------
/** Le préflight est une observation : son attente peut être annulée sans libérer une inférence active. */
async function connectionPreflight(c: Connector, signal?: AbortSignal): Promise<HealthStatus> {
  signal?.throwIfAborted();
  if (!signal) return c.healthCheck();
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => { signal.throwIfAborted(); return c.healthCheck(); }),
      cancelled,
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// runHealth = false évite de lancer un navigateur Playwright (Tier 2) à
// chaque listing : le health check Tier 2 est déclenché à la demande.
export async function connectorInfo(
  c: Connector,
  runHealth = true,
  signal?: AbortSignal,
): Promise<ConnectorInfo> {
  signal?.throwIfAborted();
  let health: HealthStatus | null = null;
  const tested = currentInferenceHealth(c.id);
  const identity = requestIdentity(c);
  let preflightReady = !runHealth && tested?.ok === true;
  if (!isEnabled(c)) {
    health = disabledConnectorHealth();
  } else if (runHealth) {
    try {
      const rawPreflight = await connectionPreflight(c, signal);
      signal?.throwIfAborted();
      const preflight = preflightHealth(rawPreflight);
      preflightReady = rawPreflight.ok && preflight.available === true && preflight.authenticated !== false && preflight.needsLogin !== true && preflight.failed !== true;
      if (preflightReady) {
        const stored = currentInferenceHealth(c.id);
        // Un préflight négatif mémorisé (ex. Claude déconnecté puis reconnecté)
        // est démenti par ce préflight ; un vrai échec d'inférence reste en place.
        if (stored && stored.inference_tested !== true && stored.failed === true) {
          health = preflight;
          if (identity === requestIdentity(c) && isEnabled(c)) inferenceHealth.set(c.id, preflight);
        } else {
          health = stored ?? preflight;
        }
      } else {
        health = preflight;
        if (identity === requestIdentity(c) && isEnabled(c)) inferenceHealth.set(c.id, preflight);
      }
    } catch (err) {
      signal?.throwIfAborted();
      health = {
        ok: false,
        available: false,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "Préflight du connecteur en échec.",
      };
      if (identity === requestIdentity(c) && isEnabled(c)) inferenceHealth.set(c.id, health);
    }
  } else if (tested) {
    health = tested;
  }
  const cd = getCooldown(c.id);
  if (cd > 0) {
    health = {
      ...(health ?? {
        ok: false,
        available: false,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "Connecteur en cooldown.",
      }),
      ok: false,
      failed: true,
      cooldownUntil: cd,
      detail: "Connecteur en cooldown.",
    };
  }
  if (
    c.hideFromCouncil !== true &&
    health?.ok === true &&
    getBreakerState(c.id).state !== "closed"
  ) {
    health = {
      ...health,
      ok: false,
      failed: true,
      detail: "Inférence précédemment réussie, mais circuit de routage ouvert.",
    };
  }
  return {
    id: c.id,
    displayName: c.displayName,
    tier: c.tier,
    kind: c.kind,
    experimental: c.tier === 2,
    requiresManualLogin: c.requiresManualLogin(),
    supportsGroupDebate: c.supportsGroupDebate(),
    supportsStreaming: c.supportsStreaming(),
    enabled: isEnabled(c),
    request_ready: isEnabled(c) && preflightReady && identity === requestIdentity(c) &&
      health?.available === true && health.authenticated !== false && health.needsLogin !== true &&
      health.failed !== true && getCooldown(c.id) === 0 && getBreakerState(c.id).state === "closed",
    hideFromCouncil: c.hideFromCouncil === true,
    models: catalogFor(c.id),
    reads_attachments: readsAttachmentSafely(c) || c.supportsAtelier === true,
    // Une image ne se lit que dans l'atelier (le fichier lui-même) : les autres IA n'en reçoivent que le nom.
    reads_images: c.supportsAtelier === true,
    health,
  };
}

export async function allConnectorInfo(): Promise<ConnectorInfo[]> {
  // Health auto pour Tier 0/1 (rapide) ; Tier 2 à la demande seulement.
  return Promise.all(CONNECTORS.map((c) => connectorInfo(c, c.tier < 2)));
}
