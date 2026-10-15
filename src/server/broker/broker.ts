// Spec 025 §3.2 (B1 à B3), §4.2. Appelants : worker, adaptateur `broker`, routes humaines (`routes.ts`) ; gate OFF.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256Canonical, type JsonValue } from "../continuity/canonical.ts";
import { beginAuditJsonlBuffering, db, discardAuditJsonlBuffer, flushAuditJsonlBuffer, getSetting, insertAuditEvent } from "../db.ts";
import type { GuardLevel } from "../guard/run_guard.ts";
import { emitIfToValidate, emitLive } from "../live.ts";
import { getGatewayMasterKey } from "../mcp/gateway/credentials.ts";
import { pushTrigger } from "../push/triggers.ts";
import { envelopeHash, type EnvelopeInput } from "./envelope.ts";
import * as ep from "./epochs.ts";
import { GITHUB_CI_RERUN_FAILED } from "./kinds/github_ci_rerun.ts";
import { GITHUB_PR_COMMENT } from "./kinds/github_pr_comment.ts";
import { TEST_NOOP } from "./kinds/test_noop.ts";
import type { EffectKind, KindReadClient, Obj } from "./kinds/types.ts";
import { hkdfSha256, signAuthorization, verifyAuthorization, type AuthorizationClaims } from "./signing.ts";
import { LIVE_EFFECT_STATUSES, type EffectStatus, type ReasonCode } from "./types.ts";
import "./schema.ts";

const PROPOSAL_TTL_MS = 24 * 3_600_000, AUTHORIZATION_TTL_MS = 15 * 60_000, LEASE_MS = 60_000; // question 6, §2.2
// « Refaire » et reprise d'un appel sans issue (§3.2) : délai de 30 s de `gh` dépassé plus 2 min de marge, l'ancienne tentative ne
// peut plus partir ni aboutir.
export const GONE_MS = 150_000;
// « Refaire » exige aussi la preuve qu'aucune tentative précédente ne peut encore envoyer (constat Codex P1) : fournie par le
// worker (`worker.ts`) ; tant qu'il n'est pas chargé, aucune preuve, donc aucun nouvel accord sur un effet à trancher.
let attemptsStopped: (effectId: string) => boolean = () => false;
export function setAttemptsStopped(check: (effectId: string) => boolean): void { attemptsStopped = check; }
const RENDER_VERSION = 1, LIVE_SQL = LIVE_EFFECT_STATUSES.map((s) => `'${s}'`).join(",");

export interface AuthoritativeContext { kind: "bot" | "chat"; user_id: string; run_id?: string; bot_id?: string; // construit par le serveur (§5.2)
  conversation_id?: string; simulation: boolean; guard_level: GuardLevel }
export interface Approver { user_id: string; session_id_hash: string; channel: "web" | "pwa" }
type Result = { effect_id: string; status: EffectStatus };

export class BrokerRefusal extends Error {
  readonly code: ReasonCode | "contexte" | "conflit" | "introuvable";
  constructor(code: BrokerRefusal["code"]) { super(`courtier: ${code}`); this.code = code; }
}
export interface BrokerDeps { now(): Date; masterKey(): Buffer; read: KindReadClient
  account(kind: string): EnvelopeInput["account"] | Promise<EnvelopeInput["account"]> }
let deps: BrokerDeps = { now: () => new Date(), masterKey: getGatewayMasterKey,
  account: () => { throw new BrokerRefusal("compte_change"); }, // jetons du courtier branchés par `bootBroker`
  read: { get: () => Promise.reject(new BrokerRefusal("cible_modifiee")) } };
export function setBrokerDeps(next: Partial<BrokerDeps>): void { deps = { ...deps, ...next }; } // `bootBroker`, tests
export const _setBrokerDepsForTest = setBrokerDeps;
export const brokerNow = (): Date => deps.now();
// Registre fermé (§4.1) ; `test.noop` n'existe que sous NODE_ENV=test. Un vrai type n'est utilisable que gates ON (§10).
const KINDS = new Map<string, EffectKind>([[GITHUB_PR_COMMENT.id, GITHUB_PR_COMMENT as unknown as EffectKind],
  [GITHUB_CI_RERUN_FAILED.id, GITHUB_CI_RERUN_FAILED as unknown as EffectKind],
  ...(process.env.NODE_ENV === "test" ? [[TEST_NOOP.id, TEST_NOOP as EffectKind] as const] : [])]);
// Exportés pour `worker.ts` seulement (§4.3) : registre et gates, transaction, transitions, refus avant réservation ou feu vert.
const kindOf = (id: string): EffectKind => KINDS.get(id) ?? refuse("introuvable");
export function kindFor(id: string): EffectKind {
  const kind = kindOf(id);
  if (id !== TEST_NOOP.id && !["broker.enabled", `broker.kind.${id}.enabled`].every((k) => getSetting(k) === "1")) refuse("gate");
  return kind;
}
const readerFor = (kind: EffectKind): KindReadClient => ({ get: (path) => (kind.reads.some((re) => re.test(path)) ? deps.read.get(path)
  : Promise.reject(new Error("courtier: chemin hors gabarit"))) }); // GET sur les gabarits du type seulement (§4.1)
/** Schéma strict, cible résolue par le courtier, puis `text_policy` : l'agent ne reçoit que `texte_refuse`, sans détail. */
async function prepare(kind: EffectKind, raw: unknown): Promise<{ payload: Obj; target: Obj }> {
  const payload = kind.parsePayload(raw);
  const resolved = await kind.resolveTarget(payload, readerFor(kind));
  if (kind.textChecks(payload, resolved).some((f) => f.level === "refus")) throw new BrokerRefusal("texte_refuse");
  return { payload, target: kind.frozenTarget(resolved) };
}
export interface EffectRow { id: string; kind: string; kind_version: number; payload_json: string; target_json: string; account_json: string;
  origin_json: string; simulation: number; render_version: number; envelope_hash: string; status: EffectStatus; status_reason: string | null;
  created_at: string; expires_at: string }
export type AuthRow = Omit<AuthorizationClaims, "authorization_id" | "approver"> & {
  id: string; approver_json: string; signature: string; status: string;
};
const claimsOf = ({ id, approver_json, signature: _s, status: _st, ...rest }: AuthRow): AuthorizationClaims =>
  ({ ...rest, authorization_id: id, approver: JSON.parse(approver_json) as Obj });

export function tx<T>(fn: (now: Date) => T): T {
  beginAuditJsonlBuffering(); // miroir JSONL de l'audit écrit seulement après COMMIT
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = fn(deps.now()); // heure lue après le verrou d'écriture, jamais avant une attente de contention
    db.exec("COMMIT");
    flushAuditJsonlBuffer();
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    discardAuditJsonlBuffer();
  }
}
const newId = (prefix: string): string => `${prefix}_${randomBytes(16).toString("hex")}`;
/** Statuts listés dans « À valider » : une transition qui les touche y est signalée en temps réel. */
const TO_VALIDATE: readonly EffectStatus[] = ["proposee", "a_trancher"];
export const setStatus = (id: string, from: EffectStatus, to: EffectStatus, reason: ReasonCode | null = null): number => {
  const changed = Number(db.prepare("UPDATE broker_effects SET status = ?, status_reason = ? WHERE id = ? AND status = ?")
    .run(to, reason, id, from).changes);
  if (changed === 1) emitIfToValidate(TO_VALIDATE, from, to);
  return changed;
};

const refuse = (code: BrokerRefusal["code"]): never => { throw new BrokerRefusal(code); };
export const loadEffect = (effectId: string): EffectRow =>
  (db.prepare("SELECT * FROM broker_effects WHERE id = ?").get(effectId) as EffectRow | undefined) ?? refuse("introuvable");

/** Enveloppe recalculée depuis les champs stockés (M10) ; illisible = empreinte vide, donc divergente. */
function storedHash(e: EffectRow): string {
  const json = (v: string): Obj => JSON.parse(v) as Obj;
  try {
    return envelopeHash({ kind: e.kind, kind_version: e.kind_version, account: json(e.account_json) as never, target: json(e.target_json),
      payload: json(e.payload_json), origin: json(e.origin_json), simulation: e.simulation === 1, render_version: e.render_version, window: null });
  } catch { return ""; }
}

function authoritativeOrigin(ctx: AuthoritativeContext): Obj {
  const text = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (!ctx || !text(ctx.user_id) || typeof ctx.simulation !== "boolean") throw new BrokerRefusal("contexte");
  if (ctx.guard_level !== "healthy" && ctx.guard_level !== "steering") throw new BrokerRefusal("contexte");
  const base = { kind: ctx.kind, user_id: ctx.user_id, guard_level: ctx.guard_level };
  if (ctx.kind === "bot" && text(ctx.bot_id) && text(ctx.run_id)) return { ...base, bot_id: ctx.bot_id, run_id: ctx.run_id };
  if (ctx.kind === "chat" && text(ctx.conversation_id)) return { ...base, conversation_id: ctx.conversation_id };
  throw new BrokerRefusal("contexte");
}

/** Même portée d'origine : même utilisateur, et même bot ou même conversation (§5.2). */
const sameScope = (a: Obj, b: Obj): boolean => a.user_id === b.user_id && a.kind === b.kind
  && (a.kind === "bot" ? typeof a.bot_id === "string" && a.bot_id === b.bot_id
    : typeof a.conversation_id === "string" && a.conversation_id === b.conversation_id);

async function insertProposal(kind: EffectKind, payload: Obj, target: Obj, origin: Obj, simulation: boolean, parent?: EffectRow): Promise<Result> {
  const account = await deps.account(kind.id);
  const hash = envelopeHash({ kind: kind.id, kind_version: kind.version, account, target, payload, origin, simulation,
    render_version: RENDER_VERSION, window: null });
  // Clé cloisonnée par propriétaire, compte et simulation : une simulation ne rejoint jamais un effet réel.
  const dedup = sha256Canonical({ key: kind.dedupKey(payload, target), user_id: origin.user_id, account: account.github_user_id, simulation });
  const r = tx((now) => {
    expireOverdue(now);
    if (parent && setStatus(parent.id, "proposee", "supersedee") !== 1) throw new BrokerRefusal("conflit");
    const live = db.prepare(`SELECT id, status, origin_json FROM broker_effects WHERE dedup_key = ? AND status IN (${LIVE_SQL})`)
      .get(dedup) as { id: string; status: EffectStatus; origin_json: string } | undefined;
    if (live && parent) throw new BrokerRefusal("conflit"); // une édition n'est jamais substituée par une autre proposition
    // Constat Codex P2 : effet identique déposé par une autre origine (autre conversation ou autre bot) : conflit explicite,
    // jamais son identifiant, que cette origine ne pourrait d'ailleurs pas consulter.
    if (live && !sameScope(JSON.parse(live.origin_json) as Obj, origin)) throw new BrokerRefusal("conflit");
    const effectId = live?.id ?? newId("eff");
    if (live === undefined) {
      db.prepare(`INSERT INTO broker_effects (id, kind, kind_version, payload_json, target_json, account_json, origin_json,
        simulation, render_version, envelope_hash, dedup_key, status, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposee', ?, ?)`).run(effectId, kind.id, kind.version,
        JSON.stringify(payload), JSON.stringify(target), JSON.stringify(account), JSON.stringify(origin), simulation ? 1 : 0,
        RENDER_VERSION, hash, dedup, now.toISOString(), new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString());
      insertAuditEvent("broker.effect.proposed", "broker", { effect_id: effectId, kind: kind.id, envelope_hash: hash, simulation });
    }
    if (parent) db.prepare("UPDATE broker_effects SET superseded_by = ? WHERE id = ?").run(effectId, parent.id);
    if (parent) insertAuditEvent("broker.effect.superseded", "broker", { effect_id: parent.id, superseded_by: effectId });
    return { effect_id: effectId, status: live?.status ?? "proposee", fresh: live === undefined };
  });
  if (r.fresh) emitLive({ type: "to_validate.changed" });
  // §7.4 : notification sans le texte, lien vers l'aperçu, dédupliquée par tag ; ni pour une simulation, ni pour une édition humaine.
  if (r.fresh && !simulation && !parent) pushTrigger({ title: "À valider", body: "Une action proposée attend votre accord.",
    tag: `effect-${r.effect_id}`, url: `/?effect=${r.effect_id}` });
  return { effect_id: r.effect_id, status: r.status };
}
function expireOverdue(now: Date): void {
  const overdue = db.prepare(`UPDATE broker_effects SET status = 'expiree', status_reason = 'expiree'
    WHERE status = 'proposee' AND expires_at <= ? RETURNING id`).all(now.toISOString()) as Array<{ id: string }>;
  for (const { id } of overdue) insertAuditEvent("broker.effect.expired", "broker", { effect_id: id });
  if (overdue.length > 0) emitLive({ type: "to_validate.changed" });
}

/** B1 : l'agent ne peut que proposer ; il ne reçoit qu'un identifiant et un statut. */
export async function proposeEffect(ctx: AuthoritativeContext, req: { kind: string; payload: unknown }): Promise<Result> {
  const origin = authoritativeOrigin(ctx);
  const kind = kindFor(req.kind);
  const { payload, target } = await prepare(kind, req.payload);
  return insertProposal(kind, payload, target, origin, ctx.simulation);
}

/** Outil `broker.effect_status` : statut d'une proposition du même utilisateur et du même bot ou de la même conversation. */
export function effectStatusForAgent(ctx: AuthoritativeContext, effectId: unknown): { status: EffectStatus; status_reason: string | null } {
  const e = typeof effectId === "string" ? db.prepare("SELECT status, status_reason, origin_json FROM broker_effects WHERE id = ?")
    .get(effectId) as { status: EffectStatus; status_reason: string | null; origin_json: string } | undefined : undefined;
  const o = e === undefined ? null : JSON.parse(e.origin_json) as Obj;
  const scope = { kind: ctx?.kind, user_id: ctx?.user_id, bot_id: ctx?.bot_id, conversation_id: ctx?.conversation_id } as Obj;
  if (o === null || typeof ctx?.user_id !== "string" || !sameScope(o, scope)) throw new BrokerRefusal("introuvable");
  return { status: e!.status, status_reason: e!.status_reason };
}

/** Routes humaines : proposition du même utilisateur, sinon « introuvable ». */
export function ownedEffect(effectId: string, userId: string): EffectRow {
  const e = loadEffect(effectId);
  return (JSON.parse(e.origin_json) as Obj).user_id === userId ? e : refuse("introuvable");
}
/** Aperçu recalculé depuis l'enveloppe vérifiée (§7.1), jamais lu d'un cache ; enveloppe divergente (M10) = aucun aperçu. */
function verified(e: EffectRow): { kind: EffectKind; payload: Obj; target: Obj } {
  const kind = kindOf(e.kind);
  if (storedHash(e) !== e.envelope_hash) refuse("enveloppe");
  return { kind, payload: kind.parsePayload(JSON.parse(e.payload_json)), target: JSON.parse(e.target_json) as Obj };
}
const summary = (e: EffectRow) => ({ id: e.id, kind: e.kind, status: e.status, status_reason: e.status_reason,
  simulation: e.simulation === 1, created_at: e.created_at, expires_at: e.expires_at });

/** « À valider » : propositions vivantes de l'utilisateur ; titre recalculé, absent si l'enveloppe diverge. */
export function listEffectsForHuman(userId: string): Array<ReturnType<typeof summary> & { quoi: JsonValue }> {
  const rows = tx((now) => { expireOverdue(now); return db.prepare(`SELECT * FROM broker_effects WHERE status IN (${LIVE_SQL})
    AND json_extract(origin_json, '$.user_id') = ? ORDER BY created_at DESC LIMIT 100`).all(userId) as unknown as EffectRow[]; });
  return rows.map((e) => {
    try { const v = verified(e); return { ...summary(e), quoi: v.kind.preview(v.payload, v.target).quoi ?? null }; }
    catch { return { ...summary(e), quoi: null }; }
  });
}

/** Ouverture de l'aperçu (§4.2, §7.1) : cible relue en direct ; changée → `perimee`, et l'écran ne propose plus « Approuver ». */
export async function getEffectForHuman(effectId: string, userId: string): Promise<Obj> {
  tx(expireOverdue);
  let e = ownedEffect(effectId, userId);
  const { kind, payload, target } = verified(e), account = JSON.parse(e.account_json) as Obj, read = readerFor(kind);
  let revalidation: string | null = null;
  if (e.status === "proposee") {
    const check: Promise<string> = kind.recheck ? kind.recheck(payload, target, read)
      : kind.revalidate(payload, target, read, { since: e.created_at, actor_id: Number(account.github_user_id) });
    revalidation = await check.catch(() => "inconnu");
    if (!["compatible", "conforme", "inconnu"].includes(revalidation)) {
      const reason = revalidation === "workflow_non_qualifie" ? "workflow_non_qualifie" : "cible_modifiee";
      tx(() => { if (setStatus(e.id, "proposee", "perimee", reason) === 1) insertAuditEvent("broker.effect.stale", "broker", { effect_id: e.id, reason }); });
      e = loadEffect(e.id);
    }
  }
  return { ...summary(e), render_version: e.render_version, envelope_hash: e.envelope_hash, compte: account.login ?? null,
    empreinte: `${e.envelope_hash.slice(0, 4)}-${e.envelope_hash.slice(4, 8)}`.toUpperCase(), apercu: kind.preview(payload, target), revalidation };
}

// §7.4 : jeton CSRF lié à la session d'approbation ; clé dérivée de la clé maître (HKDF), distincte de celle des accords.
export const csrfFor = (sessionId: string): string => createHmac("sha256",
  hkdfSha256(deps.masterKey(), Buffer.from("boby-broker"), Buffer.from("csrf-v1"), 32)).update(sessionId).digest("hex");
export const csrfValid = (sessionId: string, token: unknown): boolean => typeof token === "string" && /^[0-9a-f]{64}$/.test(token)
  && timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(csrfFor(sessionId), "hex"));

/** Édition humaine : nouvelle proposition `human_edit`, simulation héritée, l'ancienne `supersedee`. */
export async function editAndPropose(input: { effect_id: string; approver: Approver; payload: unknown }): Promise<Result> {
  const parent = loadEffect(input.effect_id);
  const parentOrigin = JSON.parse(parent.origin_json) as Obj;
  if (parentOrigin.user_id !== input.approver.user_id) throw new BrokerRefusal("introuvable");
  const kind = kindFor(parent.kind);
  if (parent.status !== "proposee") throw new BrokerRefusal("conflit");
  const { payload, target } = await prepare(kind, input.payload);
  const origin = { kind: "human_edit", user_id: input.approver.user_id, parent_effect_id: parent.id, guard_level: parentOrigin.guard_level ?? null };
  return insertProposal(kind, payload, target, origin, parent.simulation === 1, parent);
}

/** B2 : décision humaine sur l'empreinte complète affichée ; 409 (`conflit`) si elle diffère. */
export function decideEffect(input: { effect_id: string; approver: Approver; decision: "approve" | "reject";
  shown_envelope_hash: string; render_version: number }): { status: EffectStatus; authorization_id?: string } {
  const actor = `user:${input.approver.user_id}`;
  return tx((now) => {
    const e = loadEffect(input.effect_id);
    if ((JSON.parse(e.origin_json) as Obj).user_id !== input.approver.user_id) throw new BrokerRefusal("introuvable");
    // « Refaire » (question 7) : un nouvel accord sur l'effet à trancher, seulement quand aucune tentative précédente ne peut partir.
    const last = (db.prepare("SELECT MAX(COALESCE(call_started_at, reserved_at)) AS t FROM broker_executions WHERE effect_id = ?")
      .get(e.id) as { t: string | null }).t;
    const retry = e.status === "a_trancher" && input.decision === "approve" && last !== null && Date.parse(last) + GONE_MS <= now.getTime()
      && attemptsStopped(e.id);
    if (e.status !== "proposee" && !retry) throw new BrokerRefusal("conflit");
    if (!retry && Date.parse(e.expires_at) <= now.getTime()) {
      setStatus(e.id, "proposee", "expiree", "expiree");
      insertAuditEvent("broker.effect.expired", "broker", { effect_id: e.id });
      return { status: "expiree" };
    }
    if (storedHash(e) !== e.envelope_hash) throw new BrokerRefusal("enveloppe");
    if (input.shown_envelope_hash !== e.envelope_hash || input.render_version !== e.render_version) throw new BrokerRefusal("conflit");
    if (input.decision === "reject") {
      setStatus(e.id, "proposee", "refusee");
      insertAuditEvent("broker.effect.refused_by_human", actor, { effect_id: e.id, envelope_hash: e.envelope_hash });
      return { status: "refusee" };
    }
    if (input.decision !== "approve") throw new BrokerRefusal("conflit");
    if (e.simulation !== 0) throw new BrokerRefusal("simulation");
    const instance = ep.getInstanceId() ?? refuse("instance");
    const { user_id, session_id_hash, channel } = input.approver;
    const row: AuthRow = { id: newId("auth"), effect_id: e.id, envelope_hash: e.envelope_hash, type: "individuelle",
      not_before: now.toISOString(), not_after: new Date(now.getTime() + AUTHORIZATION_TTL_MS).toISOString(),
      approver_json: JSON.stringify({ user_id, session_id_hash, channel }), instance_id: instance, key_version: ep.readKeyVersion(),
      restore_epoch: ep.readRestoreEpoch(), revocation_epoch: ep.readRevocationEpoch(), signature: "", status: "active" };
    row.signature = signAuthorization(claimsOf(row), deps.masterKey());
    db.prepare(`INSERT INTO broker_authorizations (${Object.keys(row).join(", ")}, created_at)
      VALUES (${Object.keys(row).map(() => "?").join(", ")}, ?)`).run(...Object.values(row), now.toISOString());
    setStatus(e.id, e.status, "approuvee");
    insertAuditEvent("broker.authorization.granted", actor, { effect_id: e.id, authorization_id: row.id, envelope_hash: e.envelope_hash });
    return { status: "approuvee", authorization_id: row.id };
  });
}

/** `reason` vide = geste humain (comme un refus humain), l'acteur de l'audit le dit. */
export function revokeEffect(effectId: string, reason: ReasonCode | null, actor = "broker"): void {
  tx(() => {
    const auth = Number(db.prepare(`UPDATE broker_authorizations SET status = 'revoquee', revoked_reason = ?
      WHERE effect_id = ? AND status = 'active'`).run(reason, effectId).changes);
    // Réservée mais pas partie : B4' exige `reservee`, l'appel ne partira plus. Un appel parti n'est jamais « annulé ».
    // Dernière tentative seule (constat Codex P2) : une réservation antérieure ne peut pas faire échouer la révocation.
    const reserved = auth === 1 ? 0 : Number(db.prepare(`UPDATE broker_executions SET state = 'refusee', refusal_code = ?
      WHERE effect_id = ? AND state = 'reservee' AND seq = (SELECT MAX(seq) FROM broker_executions WHERE effect_id = ?)`)
      .run(reason, effectId, effectId).changes);
    if (auth + reserved !== 1 || setStatus(effectId, auth === 1 ? "approuvee" : "en_execution", "revoquee", reason) !== 1) refuse("conflit");
    insertAuditEvent("broker.authorization.revoked", actor, { effect_id: effectId, reason });
  });
}

export function refusalFor(a: AuthRow, e: EffectRow, now: number, status: EffectStatus = "approuvee"): ReasonCode | null {
  const instance = ep.getInstanceId();
  if (instance === null || a.instance_id !== instance) return "instance";
  if (a.restore_epoch !== ep.readRestoreEpoch() || ep.isRewound(ep.readBrokerSeq(), ep.maxExecutionSeq())) return "restauration";
  if (a.revocation_epoch !== ep.readRevocationEpoch() || a.key_version !== ep.readKeyVersion()) return "epoque";
  if (!(Date.parse(a.not_before) <= now && now <= Date.parse(a.not_after))) return "expiree";
  if (e.status !== status || a.envelope_hash !== e.envelope_hash || storedHash(e) !== e.envelope_hash) return "enveloppe";
  if (e.simulation !== 0) return "simulation";
  try { return verifyAuthorization(claimsOf(a), a.signature, deps.masterKey()) ? null : "signature"; } catch { return "signature"; }
}

// B3 : autorisation non active = rien (usage unique) ; anomalie = révocation motivée. Le compteur du coffre est incrémenté sous le
// verrou d'écriture, avant les écritures : un refus ne le consomme pas, un crash avant COMMIT se lit comme un rembobinage.
export function reserveExecution(authorizationId: string, workerId: string):
  { execution_id: string; seq: number } | { refused: ReasonCode } | null {
  return tx((now) => {
    const a = db.prepare("SELECT * FROM broker_authorizations WHERE id = ?").get(authorizationId) as AuthRow | undefined;
    if (a === undefined || a.status !== "active") return null;
    const e = loadEffect(a.effect_id);
    const refused = refusalFor(a, e, now.getTime());
    if (refused !== null) {
      const final = refused === "expiree" ? "expiree" : "revoquee";
      db.prepare("UPDATE broker_authorizations SET status = ?, revoked_reason = ? WHERE id = ?").run(final, refused, a.id);
      setStatus(e.id, "approuvee", final, refused);
      insertAuditEvent("broker.execution.refused", "broker", { authorization_id: a.id, effect_id: e.id, reason: refused });
      return { refused };
    }
    const seq = ep.nextBrokerSeq();
    const executionId = newId("exe");
    db.prepare("UPDATE broker_authorizations SET status = 'consommee', consumed_at = ? WHERE id = ?").run(now.toISOString(), a.id);
    db.prepare(`INSERT INTO broker_executions (id, authorization_id, effect_id, seq, state, worker_id, lease_gen, lease_until,
      reserved_at) VALUES (?, ?, ?, ?, 'reservee', ?, 1, ?, ?)`).run(executionId, a.id, e.id, seq, workerId,
      new Date(now.getTime() + LEASE_MS).toISOString(), now.toISOString());
    setStatus(e.id, "approuvee", "en_execution");
    insertAuditEvent("broker.execution.reserved", "broker", { authorization_id: a.id, effect_id: e.id, execution_id: executionId, seq });
    return { execution_id: executionId, seq };
  });
}
