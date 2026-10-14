// Spec 025 §3.2 (B4 à B5b), §3.4, §3.5 : exécution d'une autorisation réservée. Seul chemin vers un appel d'écriture : B3 puis
// feu vert B4' réussis dans ce processus et la même génération de bail. Aucun appelant serveur (démarrage par `bootBroker`, gate OFF).
import { randomBytes } from "node:crypto";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { sha256Canonical, type JsonValue } from "../continuity/canonical.ts";
import { db, insertAuditEvent } from "../db.ts";
import type { BrokerCredential } from "../mcp/gateway/credentials.ts";
import { brokerNow, kindFor, loadEffect, refusalFor, reserveExecution, setStatus, tx, type AuthRow } from "./broker.ts";
import { compareGithubAccount, readGithubAccount, type GithubAccount } from "./github_account.ts";
import type { EffectKind, KindReadClient, Obj, TransportResponse } from "./kinds/types.ts";
import type { EffectStatus, ExecutionState, ReasonCode } from "./types.ts";

const GO_BOUND_MS = 2_000; // §3.5 : âge maximal de la dernière relecture de la cible au feu vert (attente du verrou comprise)
const REVOKING: readonly ReasonCode[] = ["halt", "gate", "epoque", "restauration", "instance"];
const EVENTS: Partial<Record<ExecutionState, string>> = { reponse_recue: "response", confirmee: "confirmed", incertaine: "uncertain",
  refusee: "refused", echec_sans_effet: "refused" };
export const WORKER_ID = `wkr_${randomBytes(8).toString("hex")}`;

export interface WorkerDeps {
  credential(kind: "read" | "write"): BrokerCredential | null; // jetons du courtier (`secrets.ts`)
  transport(req: { token: string; method: "GET" | "POST"; path: string; body?: JsonValue }): Promise<TransportResponse>; // `gh api`
  notify(n: { title: string; body: string; tag: string }): void; // push sans le texte (§7.4)
}
let deps: WorkerDeps = { credential: () => null, transport: () => Promise.reject(new Error("courtier: transport absent")), notify: () => {} };
export function _setWorkerDepsForTest(next: Partial<WorkerDeps>): void { deps = { ...deps, ...next }; }

interface Exec { id: string; authorization_id: string; effect_id: string; lease_gen: number }
const outside = (): Promise<never> => Promise.reject(new Error("courtier: chemin hors gabarit"));
/** Clients restreints (§4.1) : GET sur les gabarits du type (ou `/user` seul), aucune requête générique. */
const reader = (allowed: (path: string) => boolean, token: string): KindReadClient =>
  ({ get: (path) => (allowed(path) ? deps.transport({ token, method: "GET", path }) : outside()) });

/** Transition d'une exécution que ce worker détient encore (comparaison et échange, bail exigé avant l'appel), dans la transaction. */
function moveIn(now: Date, x: Exec, from: ExecutionState, to: ExecutionState, effect: EffectStatus | null, code: ReasonCode | null,
  set: Record<string, string> = {}): boolean {
  const lease = from === "reservee" ? " AND lease_gen = ? AND lease_until >= ?" : "";
  const final = ["confirmee", "echec_sans_effet", "refusee"].includes(to) ? now.toISOString() : null;
  const changed = db.prepare(`UPDATE broker_executions SET state = ?, refusal_code = ?, finished_at = ?${Object.keys(set).map((c) => `, ${c} = ?`).join("")}
    WHERE id = ? AND state = ? AND worker_id = ?${lease}`).run(to, code, final, ...Object.values(set), x.id, from, WORKER_ID,
    ...(lease ? [x.lease_gen, now.toISOString()] : [])).changes;
  if (Number(changed) !== 1) return false;
  if (effect !== null) setStatus(x.effect_id, "en_execution", effect, code);
  insertAuditEvent(`broker.execution.${EVENTS[to]}`, "broker", { execution_id: x.id, effect_id: x.effect_id, state: to, reason: code });
  return true;
}
const move = (x: Exec, from: ExecutionState, to: ExecutionState, effect: EffectStatus | null, code: ReasonCode | null,
  set?: Record<string, string>): boolean => tx((now) => moveIn(now, x, from, to, effect, code, set));
const refusedEffect = (code: ReasonCode): EffectStatus => (code === "cible_modifiee" ? "perimee" : REVOKING.includes(code) ? "revoquee" : "refusee");

/** Invariants de l'autorisation relus sous le verrou : halt, gate, puis instance, époques, fenêtre, empreinte et signature. */
function integrity(now: Date, x: Exec): ReasonCode | null {
  const e = loadEffect(x.effect_id);
  let code: ReasonCode | null = isAutonomyHalted() ? "halt" : null;
  try { kindFor(e.kind); } catch { code ??= "gate"; }
  return code ?? refusalFor(db.prepare("SELECT * FROM broker_authorizations WHERE id = ?").get(x.authorization_id) as AuthRow, e, now.getTime(), "en_execution");
}

/** B4' : halt, gates, fenêtre, époques, instance et enveloppe relus sous le verrou, puis `reservee → appel_parti` sur le bail. */
function greenLight(x: Exec, liveHash: string, readStart: number): boolean {
  return tx((now) => {
    const row = db.prepare("SELECT state, worker_id, lease_gen, lease_until FROM broker_executions WHERE id = ?").get(x.id) as
      { state: string; worker_id: string; lease_gen: number; lease_until: string };
    if (row.state !== "reservee") return false; // révoquée entre-temps
    if (row.worker_id !== WORKER_ID || row.lease_gen !== x.lease_gen || Date.parse(row.lease_until) < now.getTime()) {
      insertAuditEvent("broker.execution.refused", "broker", { execution_id: x.id, effect_id: x.effect_id, reason: "bail_perdu" });
      return false; // un autre worker a repris l'exécution (T-DUO-3)
    }
    if (now.getTime() - readStart > GO_BOUND_MS) return false; // observation trop ancienne : lectures refaites au tic suivant
    const code = integrity(now, x);
    if (code !== null) { moveIn(now, x, "reservee", "refusee", refusedEffect(code), code); return false; }
    const go = db.prepare(`UPDATE broker_executions SET state = 'appel_parti', call_started_at = ?, live_target_hash = ?
      WHERE id = ? AND state = 'reservee' AND worker_id = ? AND lease_gen = ? AND lease_until >= ?`)
      .run(now.toISOString(), liveHash, x.id, WORKER_ID, x.lease_gen, now.toISOString()).changes;
    if (Number(go) !== 1) return false; // comparaison et échange : une ligne exactement
    insertAuditEvent("broker.execution.go", "broker", { execution_id: x.id, effect_id: x.effect_id, go_delay_ms: now.getTime() - readStart });
    return true;
  });
}

/** B4 (compte, cible, texte), B4', appel, B5a, B5b, contrôle après envoi. Lecture inconnue : rien, nouvel essai au tic suivant. */
async function drive(x: Exec): Promise<void> {
  const refuse = (code: ReasonCode): void => void move(x, "reservee", "refusee", refusedEffect(code), code);
  // B4 avant toute lecture (constat Codex P2) : contenu relu en base vérifié contre l'autorisation signée, à chaque reprise.
  const e = tx((now) => { const code = integrity(now, x); return code === null ? loadEffect(x.effect_id) : code; });
  if (typeof e === "string") return refuse(e);
  let kind: EffectKind, payload: Obj;
  try { kind = kindFor(e.kind); } catch { return refuse("gate"); }
  try { payload = kind.parsePayload(JSON.parse(e.payload_json)); } catch { return refuse("enveloppe"); } // reparsée (§2.3)
  const write = deps.credential("write"), read = deps.credential("read"); // jeton d'écriture gardé jusqu'à l'appel (M16)
  if (e.kind_version !== kind.version) return refuse("enveloppe");
  if (write === null || read === null) return refuse("compte_change");
  const account = JSON.parse(e.account_json) as GithubAccount, target = JSON.parse(e.target_json) as Obj;
  const reads = reader((path) => kind.reads.some((re) => re.test(path)), read.value), at = { since: e.created_at, actor_id: account.github_user_id };
  const who = compareGithubAccount(account, await readGithubAccount(write, reader((path) => path === "/user", write.value)));
  if (who !== "compatible") return who === "compte_change" ? refuse("compte_change") : undefined;
  const verdict = await kind.revalidate(payload, target, reads, at).catch(() => "inconnu" as const);
  if (verdict === "effet_deja_observe") { // aucun appel ; preuve enregistrée (§3.4)
    const seen = await kind.presence(payload, target, at, reads).catch(() => ({ kind: "inconnu" as const }));
    // Confirmation sous les mêmes invariants que le feu vert, sans transition `appel_parti` (constat Codex P2).
    if (seen.kind === "present_avec_preuve") tx((now) => {
      const code = integrity(now, x);
      if (code !== null) return void moveIn(now, x, "reservee", "refusee", refusedEffect(code), code);
      moveIn(now, x, "reservee", "confirmee", "executee", seen.attribution === "tiers" ? "deja_fait_par_un_tiers" : "deja_fait",
        { external_ref_json: JSON.stringify(seen.ref) });
    });
    return;
  }
  if (verdict !== "compatible") return verdict === "inconnu" ? undefined : refuse(verdict);
  if (kind.textChecks(payload, target).some((f) => f.level === "refus")) return refuse("texte_refuse"); // règle durcie depuis
  // Dernière relecture de la cible, horodatée à son départ (constat Codex P1) : le feu vert borne l'âge de cette observation,
  // pas seulement l'attente du verrou. Sans relecture courte déclarée par le type, la revalidation complète est refaite.
  const readStart = brokerNow().getTime();
  const fresh = await (kind.recheck ? kind.recheck(payload, target, reads)
    : kind.revalidate(payload, target, reads, at).then((v) => (v === "compatible" ? "conforme" as const : "inconnu" as const)))
    .catch(() => "inconnu" as const);
  if (fresh === "divergence") return refuse("cible_modifiee");
  if (fresh !== "conforme") return; // lecture inconnue ou situation changée : tout est repris au tic suivant
  if (!greenLight(x, sha256Canonical(target), readStart)) return; // cible relue identique à la cible figée
  // Constat Codex P2 : le commit du feu vert et le miroir d'audit ont pu durer ; borne revérifiée juste avant l'envoi. Dépassée :
  // aucun envoi, tentative incertaine (rien ne ramène à `reservee`), réconciliée puis tranchée par un humain, jamais rejouée.
  if (brokerNow().getTime() - readStart > GO_BOUND_MS) return void move(x, "appel_parti", "incertaine", "incertaine", "arret_avant_appel");
  // Toute erreur après le départ est un résultat incertain (§4.1), jamais un nouvel appel.
  const response = await kind.execute(payload, target, { post: (path, body) => (kind.write.test(path)
    ? deps.transport({ token: write.value, method: "POST", path, body }) : outside()) }).catch(() => null);
  let outcome: "succes" | "refus_certain" | "incertain" = "incertain", ref: Obj | null = null;
  try { outcome = response === null ? "incertain" : kind.interpret(response); ref = outcome === "succes" ? kind.ref?.(response!) ?? {} : null; }
  catch { outcome = "incertain"; }
  if (response === null) move(x, "appel_parti", "incertaine", "incertaine", null);
  else {
    const evidence = { status: response.status, request_id: response.headers["x-github-request-id"] ?? null, outcome, ref };
    if (!move(x, "appel_parti", "reponse_recue", null, null, { evidence_json: JSON.stringify(evidence) })) return; // B5a
    if (outcome === "refus_certain") return void move(x, "reponse_recue", "echec_sans_effet", "refusee", "refus_service"); // aucun effet
    if (outcome === "succes") move(x, "reponse_recue", "confirmee", "executee", null, { external_ref_json: JSON.stringify(ref) }); // B5b
    else move(x, "reponse_recue", "incertaine", "incertaine", null);
  }
  // §3.5, décision Q13 : la cible relue après tout envoi qui a pu produire l'effet (succès ou résultat incertain, constat Codex P2)
  // détecte un changement pendant la fenêtre résiduelle, sans l'empêcher ; l'état reste celui du résultat, rien n'est rejoué.
  const post = await kind.postCheck(payload, target, reads).catch(() => "inconnu" as const);
  tx((now) => {
    db.prepare("UPDATE broker_executions SET post_check_json = ? WHERE id = ?").run(JSON.stringify({ result: post, at: now.toISOString() }), x.id);
    if (post === "divergence") insertAuditEvent("broker.execution.post_check_mismatch", "broker", { execution_id: x.id, effect_id: x.effect_id });
  });
  if (post === "divergence") deps.notify({ title: "Incident du courtier", body: "La cible a changé pendant l'envoi.", tag: `effect-${x.effect_id}` });
}

let running = false;
/** Un passage : exécutions de ce worker encore réservées (lecture inconnue), puis autorisations actives à réserver (B3). */
export async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const mine = db.prepare(`SELECT id, authorization_id, effect_id, lease_gen FROM broker_executions
      WHERE state = 'reservee' AND worker_id = ? AND lease_until >= ?`).all(WORKER_ID, brokerNow().toISOString()) as unknown as Exec[];
    for (const x of mine) await drive(x);
    const active = db.prepare("SELECT id, effect_id FROM broker_authorizations WHERE status = 'active' AND not_before <= ?")
      .all(brokerNow().toISOString()) as Array<{ id: string; effect_id: string }>;
    for (const a of active) {
      const r = reserveExecution(a.id, WORKER_ID);
      if (r !== null && "execution_id" in r) await drive({ id: r.execution_id, authorization_id: a.id, effect_id: a.effect_id, lease_gen: 1 });
    }
  } finally { running = false; }
}
