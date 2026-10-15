// Spec 025 §3.2 (B4 à B5b), §3.4, §3.5 : exécution d'une autorisation réservée. Seul chemin vers un appel d'écriture : B3 puis
// feu vert B4' réussis dans ce processus et la même génération de bail. Aucun appelant serveur (démarrage par `bootBroker`, gate OFF).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { sha256Canonical, type JsonValue } from "../continuity/canonical.ts";
import { db, insertAuditEvent } from "../db.ts";
import { emitLive } from "../live.ts";
import type { BrokerCredential } from "../mcp/gateway/credentials.ts";
import { brokerNow, GONE_MS, kindFor, loadEffect, refusalFor, reserveExecution, setAttemptsStopped, setStatus, tx, type AuthRow } from "./broker.ts";
import * as ep from "./epochs.ts";
import { compareGithubAccount, readGithubAccount, type GithubAccount } from "./github_account.ts";
import type { EffectKind, KindReadClient, Obj, Presence, TransportResponse } from "./kinds/types.ts";
import type { EffectStatus, ExecutionState, ReasonCode } from "./types.ts";

const GO_BOUND_MS = 2_000; // §3.5 : âge maximal de la dernière relecture de la cible au feu vert (attente du verrou comprise)
const REVOKING: readonly ReasonCode[] = ["halt", "gate", "epoque", "restauration", "instance"];
const EVENTS: Partial<Record<ExecutionState, string>> = { reponse_recue: "response", confirmee: "confirmed", incertaine: "uncertain",
  refusee: "refused", echec_sans_effet: "refused", reconciliee_presente: "reconciled", reconciliee_absente: "reconciled" };
/** Heure de démarrage d'un processus (`ps -o lstart`), qui distingue ses incarnations successives d'un même pid ; null = illisible. */
function startedAt(pid: number): string | null {
  const ps = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000, env: { LC_ALL: "C" } });
  const t = ps.status === 0 && typeof ps.stdout === "string" ? ps.stdout.trim().replace(/\s+/g, "-") : "";
  return /^[A-Za-z0-9:-]+$/.test(t) ? t : null;
}
// pid et incarnation : preuve d'arrêt pour la reprise et « Refaire » (constat Codex P2, pid réutilisé après redémarrage).
export const WORKER_ID = `wkr_${process.pid}_${startedAt(process.pid) ?? "inconnu"}_${randomBytes(8).toString("hex")}`;

export interface WorkerDeps {
  credential(kind: "read" | "write"): BrokerCredential | null; // jetons du courtier (`secrets.ts`)
  transport(req: { token: string; method: "GET" | "POST"; path: string; body?: JsonValue }): Promise<TransportResponse>; // `gh api`
  notify(n: { title: string; body: string; tag: string }): void; // push sans le texte (§7.4)
  writeRunning(): boolean; // un sous-processus d'écriture encore vivant sur la machine (« Refaire »)
}
let deps: WorkerDeps = { credential: () => null, transport: () => Promise.reject(new Error("courtier: transport absent")), notify: () => {},
  writeRunning: () => true }; // sans `bootBroker` : aucune preuve d'arrêt, donc aucun « Refaire »
export function setWorkerDeps(next: Partial<WorkerDeps>): void { deps = { ...deps, ...next }; } // `bootBroker`, tests

interface Exec { id: string; authorization_id: string; effect_id: string; lease_gen: number }
const outside = (): Promise<never> => Promise.reject(new Error("courtier: chemin hors gabarit"));
/** Clients restreints (§4.1) : GET sur les gabarits du type (ou `/user` seul), aucune requête générique. */
const reader = (allowed: (path: string) => boolean, token: string): KindReadClient =>
  ({ get: (path) => (allowed(path) ? deps.transport({ token, method: "GET", path }) : outside()) });

/** Dernière tentative de son effet (constat Codex P2) : une tentative antérieure (rembobinage, « Refaire ») ne touche plus l'effet. */
const latest = (x: Exec): boolean => db.prepare(`SELECT 1 FROM broker_executions WHERE effect_id = ? AND seq > (SELECT seq FROM
  broker_executions WHERE id = ?)`).get(x.effect_id, x.id) === undefined;
const LATEST_SQL = "x.seq = (SELECT MAX(seq) FROM broker_executions WHERE effect_id = x.effect_id)";

/** Transition d'une exécution (comparaison et échange), dans la transaction : détenue par ce worker (bail exigé avant l'appel), ou
 *  reprise (`mine` faux) d'une exécution qu'aucun worker ne peut plus faire avancer. */
function moveIn(now: Date, x: Exec, from: ExecutionState, to: ExecutionState, effect: EffectStatus | null, code: ReasonCode | null,
  set: Record<string, string> = {}, mine = true): boolean {
  const lease = !mine ? "" : from === "reservee" ? " AND worker_id = ? AND lease_gen = ? AND lease_until >= ?" : " AND worker_id = ?";
  const final = ["confirmee", "echec_sans_effet", "refusee"].includes(to) ? now.toISOString() : null;
  const changed = db.prepare(`UPDATE broker_executions SET state = ?, refusal_code = ?, finished_at = ?${Object.keys(set).map((c) => `, ${c} = ?`).join("")}
    WHERE id = ? AND state = ?${lease}`).run(to, code, final, ...Object.values(set), x.id, from,
    ...(!mine ? [] : from === "reservee" ? [WORKER_ID, x.lease_gen, now.toISOString()] : [WORKER_ID])).changes;
  if (Number(changed) !== 1) return false;
  if (effect !== null && latest(x)) setStatus(x.effect_id, from === "incertaine" ? "incertaine" : "en_execution", effect, code);
  insertAuditEvent(`broker.execution.${EVENTS[to]}`, "broker", { execution_id: x.id, effect_id: x.effect_id, state: to, reason: code });
  return true;
}
const move = (x: Exec, from: ExecutionState, to: ExecutionState, effect: EffectStatus | null, code: ReasonCode | null,
  set?: Record<string, string>, mine = true): boolean => tx((now) => moveIn(now, x, from, to, effect, code, set, mine));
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
    if (row.state !== "reservee" || row.worker_id !== WORKER_ID || row.lease_gen !== x.lease_gen || Date.parse(row.lease_until) < now.getTime()) {
      insertAuditEvent("broker.execution.refused", "broker", { execution_id: x.id, effect_id: x.effect_id, reason: "bail_perdu" });
      return false; // révoquée, ou reprise par un autre worker (T-DUO-3)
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
  recordPostCheck(x, await kind.postCheck(payload, target, reads).catch(() => "inconnu" as const));
}

/** Résultat du contrôle après envoi : enregistré, et en cas de divergence audit et alerte sans texte (§3.5). */
function recordPostCheck(x: Exec, post: "conforme" | "divergence" | "inconnu"): void {
  tx((now) => {
    db.prepare("UPDATE broker_executions SET post_check_json = ? WHERE id = ?").run(JSON.stringify({ result: post, at: now.toISOString() }), x.id);
    if (post === "divergence") insertAuditEvent("broker.execution.post_check_mismatch", "broker", { execution_id: x.id, effect_id: x.effect_id });
  });
  if (post === "divergence") deps.notify({ title: "Incident du courtier", body: "La cible a changé pendant l'envoi.", tag: `effect-${x.effect_id}` });
}

/** §3.6 : compteur du coffre ≠ dernière exécution en base = base rembobinée. Nouvelle époque de restauration (aucun accord
 *  antérieur ne s'exécute), effets en cours à trancher par un humain, puis coffre et base remis d'accord. */
function detectRewind(): void {
  tx(() => {
    const vault = ep.readBrokerSeq(), base = ep.maxExecutionSeq();
    if (!ep.isRewound(vault, base)) return;
    ep.bumpRestoreEpoch();
    if (vault > base) ep.acceptBrokerSeq(vault); else ep.raiseBrokerSeq(base);
    // Constat Codex P2 : réservations antérieures closes (bail incrémenté) ; aucune ne coexiste avec une tentative relancée.
    db.prepare(`UPDATE broker_executions SET state = 'refusee', refusal_code = 'restauration', lease_gen = lease_gen + 1, finished_at = ?
      WHERE state = 'reservee'`).run(brokerNow().toISOString());
    const effects = db.prepare(`UPDATE broker_effects SET status = 'a_trancher', status_reason = 'restauration'
      WHERE status IN ('en_execution', 'incertaine') RETURNING id`).all() as Array<{ id: string }>;
    insertAuditEvent("broker.restore_detected", "broker", { vault_seq: vault, db_seq: base, effects: effects.map((e) => e.id) });
    // Temps réel : ces effets attendent désormais une décision dans « À valider ».
    if (effects.length > 0) emitLive({ type: "to_validate.changed" });
  });
}

/** Halt constaté (hook local au processus, ou posé par un autre processus) : nouvelle époque, aucun accord antérieur ne survit. */
export function onHalt(): void {
  tx(() => { insertAuditEvent("broker.epoch_bumped", "broker", { revocation_epoch: ep.bumpRevocationEpoch(), reason: "halt" }); });
}

type Stuck = Exec & { state: ExecutionState; worker_id: string; call_started_at: string; evidence_json: string | null };
/** Reprise (§3.2) au démarrage et à chaque tic, sans jamais créer d'appel. Réservation au bail échu : aucun appel n'est parti (le
 *  feu vert l'aurait écrit) → à trancher. Appel sans issue depuis `GONE_MS` (il ne peut plus aboutir) → résultat de la réponse
 *  conservée, sinon incertaine. Incertaine → réconciliation B6 chez GitHub ; présence lue inconnue → nouvel essai au tic suivant. */
async function recover(): Promise<void> {
  detectRewind();
  tx((now) => {
    const stuck = db.prepare(`SELECT x.* FROM broker_executions x JOIN broker_effects e ON e.id = x.effect_id WHERE e.status = 'en_execution'
      AND ${LATEST_SQL} AND ((x.state = 'reservee' AND x.lease_until < ?) OR (x.state IN ('appel_parti', 'reponse_recue') AND x.call_started_at <= ?))`)
      .all(now.toISOString(), new Date(now.getTime() - GONE_MS).toISOString()) as unknown as Stuck[];
    for (const x of stuck) {
      const kept = JSON.parse(x.evidence_json ?? "{}") as { outcome?: string; ref?: Obj };
      if (x.state === "reservee") moveIn(now, x, x.state, "echec_sans_effet", "a_trancher", "arret_avant_appel", { lease_gen: String(x.lease_gen + 1) }, false);
      else if (kept.outcome === "succes") moveIn(now, x, x.state, "confirmee", "executee", null, { external_ref_json: JSON.stringify(kept.ref ?? {}) }, false);
      else if (kept.outcome === "refus_certain") moveIn(now, x, x.state, "echec_sans_effet", "refusee", "refus_service", {}, false);
      else moveIn(now, x, x.state, "incertaine", "incertaine", "reponse_perdue", {}, false);
    }
  });
  const read = deps.credential("read");
  const uncertain = db.prepare(`SELECT x.* FROM broker_executions x JOIN broker_effects e ON e.id = x.effect_id
    WHERE x.state = 'incertaine' AND e.status = 'incertaine' AND ${LATEST_SQL}`).all() as unknown as Stuck[];
  for (const x of read === null ? [] : uncertain) {
    const e = loadEffect(x.effect_id), ref = (JSON.parse(x.evidence_json ?? "{}") as { ref?: Obj }).ref;
    // Arrêt établi AVANT la lecture (constat Codex P2) : un envoi qui aboutit pendant la lecture ne fige jamais une absence.
    const quiet = stopped(x) && !deps.writeRunning();
    let seen: Presence = { kind: "inconnu" };
    try {
      const kind = kindFor(e.kind), at = { since: x.call_started_at, actor_id: (JSON.parse(e.account_json) as GithubAccount).github_user_id };
      seen = await kind.presence(kind.parsePayload(JSON.parse(e.payload_json)), JSON.parse(e.target_json) as Obj, ref ? { ...at, ref } : at,
        reader((path) => kind.reads.some((re) => re.test(path)), read!.value));
    } catch { /* gate coupée ou lecture impossible : nouvel essai au tic suivant */ }
    if (seen.kind === "present_avec_preuve") move(x, "incertaine", "reconciliee_presente", "executee",
      seen.attribution === "tiers" ? "deja_fait_par_un_tiers" : null, { external_ref_json: JSON.stringify(seen.ref) }, false);
    // Constat Codex P2 : l'absence n'est figée que si plus aucun chemin d'envoi de la tentative ne peut aboutir ; sinon nouvel
    // essai au passage suivant, où un succès tardif sera constaté présent.
    else if (seen.kind === "absence_observee" && quiet) {
      move(x, "incertaine", "reconciliee_absente", "a_trancher", "reponse_perdue", {}, false);
    }
  }
  // Contrôle après envoi manquant (constats Codex P2) : tentative qui a pu produire l'effet (une absence actuelle ne prouve pas
  // qu'aucun effet n'a eu lieu), au chemin d'envoi arrêté (crash après
  // B5a, succès réconcilié, résultat incertain), jamais contrôlée. Lecture seule : aucun POST n'est réémis.
  const unchecked = db.prepare(`SELECT * FROM broker_executions WHERE call_started_at IS NOT NULL AND post_check_json IS NULL
    AND state IN ('confirmee', 'reconciliee_presente', 'incertaine', 'reconciliee_absente', 'appel_parti', 'reponse_recue')`)
    .all() as unknown as Stuck[]; // appel parti ou réponse reçue : tentative figée par un rembobinage (constat Codex P2)
  // Constat Codex P2 : aussi aucun `gh` d'écriture encore vivant, sinon un POST orphelin aboutirait après un contrôle figé.
  for (const x of read === null || unchecked.length === 0 || deps.writeRunning() ? [] : unchecked.filter(stopped)) {
    const e = loadEffect(x.effect_id);
    let post: "conforme" | "divergence" | "inconnu" = "inconnu";
    try {
      const kind = kindFor(e.kind);
      post = await kind.postCheck(kind.parsePayload(JSON.parse(e.payload_json)), JSON.parse(e.target_json) as Obj,
        reader((path) => kind.reads.some((re) => re.test(path)), read!.value));
    } catch { /* gate coupée ou lecture impossible : résultat inconnu, comme au contrôle après un envoi */ }
    recordPostCheck(x, post);
  }
}

const inFlight = new Set<string>(); // exécutions dont ce processus parcourt encore le chemin d'envoi
async function driving(x: Exec): Promise<void> {
  inFlight.add(x.id);
  try { await drive(x); } finally { inFlight.delete(x.id); }
}
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code !== "ESRCH"; }
};
/** Chemin d'envoi d'une tentative arrêté : de ce processus, aucun passage en cours ; d'un autre worker, son processus a disparu
 *  (suspendu = vivant ; identifiant sans pid = jamais prouvé). */
function stopped(r: { id: string; worker_id: string }): boolean {
  if (r.worker_id === WORKER_ID) return !inFlight.has(r.id);
  const [, rawPid, start] = /^wkr_(\d+)_([A-Za-z0-9:-]+)_[0-9a-f]{16}$/.exec(r.worker_id) ?? [];
  const pid = Number(rawPid);
  if (!Number.isSafeInteger(pid) || pid <= 0 || start === undefined || start === "inconnu") return false; // jamais prouvé
  if (!alive(pid)) return true;
  // Pid vivant : même incarnation (démarrage identique, ou illisible) = l'ancien worker peut encore envoyer.
  const live = pid === process.pid ? WORKER_ID.split("_")[2] : startedAt(pid);
  return live !== null && live !== "inconnu" && live !== start;
}
/** « Refaire » (constat Codex P1) : aucune tentative précédente ne peut plus envoyer, et aucun `gh api` d'écriture orphelin. */
export function attemptsStopped(effectId: string): boolean {
  const rows = db.prepare("SELECT id, worker_id FROM broker_executions WHERE effect_id = ?").all(effectId) as Array<{ id: string; worker_id: string }>;
  return rows.every(stopped) && !deps.writeRunning();
}
setAttemptsStopped(attemptsStopped);

let running = false;
/** Un passage : halt constaté, reprise, exécutions de ce worker encore réservées (lecture inconnue), puis autorisations actives (B3). */
export async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    // Halt posé (ici ou par un autre processus) : tout accord encore valide, même donné pendant le halt, devient périmé.
    // Accord actif, ou déjà consommé par une réservation qui n'a pas encore son feu vert (constat Codex P1).
    if (isAutonomyHalted() && db.prepare(`SELECT 1 FROM broker_authorizations a WHERE a.revocation_epoch = ? AND (a.status = 'active'
      OR EXISTS (SELECT 1 FROM broker_executions x WHERE x.authorization_id = a.id AND x.state = 'reservee'))`)
      .get(ep.readRevocationEpoch())) onHalt();
    await recover();
    const mine = db.prepare(`SELECT id, authorization_id, effect_id, lease_gen FROM broker_executions
      WHERE state = 'reservee' AND worker_id = ? AND lease_until >= ?`).all(WORKER_ID, brokerNow().toISOString()) as unknown as Exec[];
    for (const x of mine) await driving(x);
    const active = db.prepare("SELECT id, effect_id FROM broker_authorizations WHERE status = 'active' AND not_before <= ?")
      .all(brokerNow().toISOString()) as Array<{ id: string; effect_id: string }>;
    for (const a of active) {
      const r = reserveExecution(a.id, WORKER_ID);
      if (r !== null && "execution_id" in r) await driving({ id: r.execution_id, authorization_id: a.id, effect_id: a.effect_id, lease_gen: 1 });
    }
  } finally { running = false; }
}
