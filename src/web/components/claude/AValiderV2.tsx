// Interface v2, écran « À valider » (maquette design-v2 a-valider.html et
// mobile.html) : la liste à gauche, la décision à droite. Branché sur les
// routes existantes seulement ; chaque type garde sa propre route de décision.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Check, ChevronLeft, CircleHelp, Hand, Inbox, ListChecks, Pencil, Send, TriangleAlert, Undo2, X } from "lucide-react";
import { api } from "../../lib/api.ts";
import { coalesce, liveTopic } from "../../lib/live_refresh.ts";
import { onServerEvent, onServerReconnect } from "../../lib/ws.ts";
import { ANSWER_MAX_CHARS, answerDraftError, type HumanQuestion } from "../../lib/ask_human.ts";
import { emptyMessage, formatAge, type DayTarget } from "../../lib/my_day.ts";
import {
  agenticDecidable, agenticDecisionBody, agenticStale, findPendingTool, inTab, itemsFromDay, listReply, liveConfirmIds, mergeItems, nextKey, parseAgenticRun, parseEngineRun,
  parseQuestions, parseToValidate, parseWorkflow, pausedWorkflowItems, planApprovable, planDecisionBody, planPending, prettyArgs, riskLabel, shortAge, tabCounts, validUntil,
  verifyCheckpoint, withDetails, workflowDecisionBody, workflowFacts,
  type AgenticRun, type EngineRun, type Fact, type InboxItem, type InboxTab, type PendingTool, type Workflow,
} from "../../lib/a_valider.ts";
import {
  alertLabel, brokerApprovable, brokerDecidable, brokerDecisionBody, brokerStateLabel, brokerEditable, brokerError, brokerFacts, brokerItems, brokerRetryable, parseBrokerEffect,
  type BrokerEffect,
} from "../../lib/broker_effects.ts";
import { ficheFacts, ficheReady, parseFiche, type Fiche } from "../../lib/fiche.ts";
import { canTakeOver, parseTakeovers, shownConfirmId, TAKE_CONFIRM, takenLine, type Takeover } from "../../lib/takeovers.ts";
import { lookFor } from "../../lib/pixel_avatars.ts";
import { AIAvatar, PixelAvatarsContext } from "../PixelAvatar.tsx";
import { DAY_CHANGED, TOOLBAR_SLOT } from "./ShellV2.tsx";
import { cardMeta, decidedLine, hourText, stopLine, undoRoute, UNDO_MS } from "../../lib/decision_card.ts";
import { LOOKS } from "../../lib/pixel_avatars.ts";
import { Button } from "../ui/button.tsx";
import { CardStack } from "../ui/card-stack.tsx";
import { EmptyState } from "../ui/empty-state.tsx";
import { ErrorState } from "../ui/error-state.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { DECISION_SURFACE, DecidedLine, DecisionCard } from "../ui/decision-card.tsx";
import { useV3 } from "./useV3.ts";
import { rowMeta, rowState, stepFrom, stepKey } from "../../lib/a_valider_v3.ts";
import { cn } from "../../lib/cn.ts";
import { SegmentedControl } from "../ui/segmented-control.tsx";
import { StatusDot } from "../ui/status-dot.tsx";

type Detail =
  | { kind: "question"; q: HumanQuestion | null }
  | { kind: "agentic_run"; run: AgenticRun; pending: PendingTool | null; fiche: Fiche | null }
  | { kind: "engine_plan"; run: EngineRun; fiche: Fiche | null }
  | { kind: "workflow"; wf: Workflow }
  | { kind: "approval" }
  | { kind: "mission" } // projet prêt : se décide sur sa page
  | { kind: "broker"; effect: BrokerEffect };

interface Reply {
  status: number;
  body: unknown;
}

async function getJson(url: string): Promise<Reply> {
  const r = await fetch(url, { credentials: "same-origin" });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function postJson(url: string, body: unknown): Promise<Reply> {
  const r = await fetch(url, {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

const errorOf = (r: Reply): string => {
  const b = r.body as { error?: unknown } | null;
  return b && typeof b.error === "string" ? b.error : `Refusé (HTTP ${r.status})`;
};

const unreadable = (what: string): Error => new Error(`${what} illisible ou introuvable`);

/** Fiche serveur de la demande ; `null` si illisible : l'approbation reste alors bloquée. */
async function loadFiche(item: InboxItem): Promise<Fiche | null> {
  const r = await getJson(`/api/day/fiche/${encodeURIComponent(item.key)}`).catch(() => null);
  return r && r.status === 200 ? parseFiche(r.body, item.key) : null;
}

/**
 * Approuver un run agentique : action en attente avec son empreinte, fiche de cette même
 * confirmation, et ses arguments montrés (aperçu de la fiche) ; l'accord ne couvre que l'action vue.
 */
function agenticApprovable(d: Extract<Detail, { kind: "agentic_run" }>): boolean {
  return agenticDecidable(d.pending) && ficheReady(d.fiche, d.pending.id) && d.fiche !== null && d.fiche.apercu !== null;
}

async function loadDetail(item: InboxItem, questions: HumanQuestion[]): Promise<Detail> {
  const id = encodeURIComponent(item.ref);
  if (item.kind === "question") return { kind: "question", q: questions.find((q) => q.id === item.ref) ?? null };
  if (item.kind === "approval") return { kind: "approval" };
  if (item.kind === "mission") return { kind: "mission" };
  if (item.kind === "agentic_run") {
    const run = parseAgenticRun((await getJson(`/api/agentic/runs/${id}`)).body);
    if (!run) throw unreadable("Run");
    // Une panne de lecture n'est pas une confirmation expirée : elle se dit comme telle.
    const list = await getJson("/api/tools/pending");
    if (list.status !== 200 || !listReply(list.body, "pending")) throw new Error(`Confirmations d’outils illisibles (HTTP ${list.status})`);
    const pending = findPendingTool(list.body, run.confirm_id);
    return { kind: "agentic_run", run, pending, fiche: await loadFiche(item) };
  }
  if (item.kind === "engine_plan") {
    const run = parseEngineRun((await getJson(`/api/engine/runs/${id}`)).body);
    if (!run) throw unreadable("Mission");
    return { kind: "engine_plan", run, fiche: await loadFiche(item) };
  }
  if (item.kind === "workflow") {
    const wf = parseWorkflow((await getJson(`/api/workflows/${id}`)).body);
    if (!wf) throw unreadable("Proposition");
    if (!wf.checkpoint) return { kind: "workflow", wf };
    // Étape en pause : les arguments réellement signés viennent de sa confirmation.
    const list = await getJson("/api/tools/pending");
    const signed = list.status === 200 && listReply(list.body, "pending") ? findPendingTool(list.body, wf.checkpoint.confirm_id) : null;
    return { kind: "workflow", wf: { ...wf, checkpoint: verifyCheckpoint(wf.checkpoint, signed) } };
  }
  const effect = parseBrokerEffect((await getJson(`/api/broker/effects/${id}`)).body);
  if (!effect) throw unreadable("Proposition du courtier");
  return { kind: "broker", effect };
}

/** Résultat d'une décision : faite, ou refusée avec le détail à jour quand le serveur le renvoie. */
interface Outcome {
  done: boolean;
  error: string | null;
  detail: Detail | null;
  /** Route d'arrêt qui vaut « Annuler » : seulement si le serveur dit l'effet pas encore parti. */
  undo?: string | null;
}

const AGENTIC_STALE = "L’action a changé ou a expiré : relisez-la avant de décider.";

const RETRY_NOT_YET = "Pas encore possible : l’envoi précédent peut encore partir. Réessayez dans quelques minutes.";

async function sendDecision(item: InboxItem, d: Detail, decision: "approved" | "denied", answer: string): Promise<Outcome> {
  const id = encodeURIComponent(item.ref);
  const ok: Outcome = { done: true, error: null, detail: null };
  const okFrom = (r: Reply): Outcome => ({ ...ok, undo: undoRoute(item.kind, item.ref, decision, r.body) });
  if (d.kind === "question") {
    const res = await api.questions.answer(item.ref, answer.trim());
    return res.ok ? ok : { done: false, error: res.error, detail: null };
  }
  if (d.kind === "broker") {
    const r = await postJson(`/api/broker/effects/${id}/decision`, brokerDecisionBody(d.effect, decision));
    if (r.status === 200) return ok;
    // Empreinte ou version de rendu changée : l'aperçu courant est relu avant tout nouveau clic.
    const b = r.body as { error?: unknown } | null;
    const conflict = b !== null && b.error === "conflit";
    // « Refaire » refusé : l'ancienne tentative peut encore partir (le serveur ne publie pas quand) ; le dire, pas « a changé ».
    const error = conflict && brokerRetryable(d.effect) ? RETRY_NOT_YET : brokerError(r.body, r.status);
    return { done: false, error, detail: conflict ? await loadDetail(item, []) : null };
  }
  if (d.kind === "engine_plan") {
    const r = await postJson(`/api/engine/runs/${id}/approve-plan`, planDecisionBody(d.run, decision));
    const b = r.body as { ok?: unknown; code?: unknown } | null;
    if (b && b.ok === true) return okFrom(r);
    // Confirmation réémise ou sécurisée : le serveur renvoie le run à jour, à relire avant un second clic.
    const fresh = parseEngineRun(r.body);
    if (fresh) return { done: false, error: errorOf(r), detail: { kind: "engine_plan", run: fresh, fiche: await loadFiche(item) } };
    if (b && b.code === "PLAN_CONFIRM_STALE") return { done: false, error: errorOf(r), detail: await loadDetail(item, []) };
    return { done: false, error: errorOf(r), detail: null };
  }
  if (d.kind === "workflow") {
    const body = workflowDecisionBody(d.wf, decision);
    if (!body) return { done: false, error: "Détails de l’action indisponibles. Relisez la proposition.", detail: null };
    const r = await postJson(`/api/workflows/${id}/approve`, body);
    const b = r.body as { needs_human?: unknown } | null;
    // 202 : accord pris, puis arrêt sur une étape à confirmer. Le workflow reste listé (source
    // GET /api/workflows), relu avec l'étape exacte à confirmer.
    if (r.status === 202 || (b && b.needs_human)) return { done: false, error: null, detail: await loadDetail(item, []), undo: okFrom(r).undo };
    // Refus après accord consommé (exécution en échec : workflow « failed ») : le détail relu
    // n'offre plus de bouton, aucun second clic sur une confirmation déjà utilisée.
    return r.status < 300 ? okFrom(r) : { done: false, error: errorOf(r), detail: await loadDetail(item, []).catch(() => null) };
  }
  if (d.kind === "agentic_run" && d.pending && (agenticDecidable(d.pending) || (decision === "denied" && d.pending.status === "pending"))) {
    // Accord porté par la confirmation de la fiche affichée, jamais sans elle.
    if (decision === "approved" && !agenticApprovable(d)) return { done: false, error: "Fiche indisponible : approbation impossible ici", detail: null };
    const body = agenticDecidable(d.pending) ? agenticDecisionBody(d.pending, decision) : { decision, confirm_id: d.pending.id };
    const r = await postJson(`/api/agentic/runs/${id}/approve`, body);
    // Action changée, expirée ou déjà traitée : le détail est relu avant tout nouveau clic.
    if (agenticStale(r.body)) return { done: false, error: AGENTIC_STALE, detail: await loadDetail(item, []).catch(() => null) };
    if (r.status !== 200) return { done: false, error: errorOf(r), detail: null };
    // Repris puis arrêté sur une nouvelle action : relue, elle se décide à son tour.
    const b = r.body as { status?: unknown } | null;
    return b && b.status === "needs_confirm" ? { done: false, error: null, detail: await loadDetail(item, []), undo: okFrom(r).undo } : okFrom(r);
  }
  // Telegram : aucune décision depuis cet écran (aucun bouton ne mène ici).
  return { done: false, error: "Cette demande ne se décide pas ici.", detail: null };
}

interface TabsProps {
  tab: InboxTab;
  counts: Record<InboxTab, number>;
  where: "bar" | "list";
  onTab: (tab: InboxTab) => void;
}

const TABS: Array<[InboxTab, string]> = [["all", "Tout"], ["actions", "Actions"], ["questions", "Questions"]];

function Tabs(props: TabsProps): React.ReactElement {
  return (
    <div className={`v2av-seg v2av-seg--${props.where}`} role="tablist" aria-label="Filtrer les demandes">
      {TABS.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={props.tab === id} aria-controls="v2av-list" onClick={() => props.onTab(id)}>
          {label} <span className="v2av-seg__n">{props.counts[id]}</span>
        </button>
      ))}
    </div>
  );
}

const WHAT = "Ce qui va se passer";

interface FactsProps {
  facts: Fact[];
}

function Facts({ facts }: FactsProps): React.ReactElement | null {
  if (facts.length === 0) return null;
  return (
    <dl className="v2av-facts">
      {facts.map((f) => (
        <div key={f.label} className="v2av-fact">
          {/* Mobile : « Action », comme mobile.html. */}
          <dt>{f.label === WHAT ? <><span className="v2av-long">{WHAT}</span><span className="v2av-short">Action</span></> : f.label}</dt>
          <dd>
            {f.tone === "rev" ? <span className="v2av-rev"><Undo2 aria-hidden="true" />{f.value}</span>
              : f.tone === "irrev" ? <span className="v2av-irrev"><TriangleAlert aria-hidden="true" />{f.value}</span>
              : f.block ? <pre className="v2av-code v2av-apercu">{f.value}</pre>
              : f.value}
            {f.detail && <small>{f.detail}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface CrumbProps {
  context: string;
  requested: string;
  model: string | null;
}

function Crumb(props: CrumbProps): React.ReactElement {
  const look = props.model ? lookFor(props.model) : null;
  return (
    <p className="v2av-crumb">
      <span className="v2av-crumb__ctx">{props.context}</span>
      <span className="v2av-crumb__sep" aria-hidden="true">/</span>
      {look && <PixelAvatarsContext.Provider value={true}><AIAvatar id={look} /></PixelAvatarsContext.Provider>}
      <span>{props.requested}</span>
    </p>
  );
}

function crumbOf(item: InboxItem, d: Detail, now: Date): CrumbProps {
  const age = formatAge(item.at, now);
  if (d.kind === "question") return { context: "Question", requested: `posée ${age}`, model: null };
  if (d.kind === "agentic_run") {
    return { context: "Run agentique", requested: d.run.model ? `demandé par ${d.run.model} ${age}` : `demandé ${age}`, model: d.run.model };
  }
  if (d.kind === "engine_plan") {
    return {
      context: d.run.project_name ? `Mission, ${d.run.project_name}` : "Mission",
      requested: d.run.planned_by_council ? `plan préparé par le conseil ${age}` : `demandé ${age}`, model: null,
    };
  }
  if (d.kind === "workflow") return { context: "Proposition", requested: `créée ${age}`, model: null };
  if (d.kind === "approval") return { context: "Approbation", requested: `demandée ${age}`, model: null };
  if (d.kind === "mission") return { context: "Projet confié", requested: `prêt ${age}`, model: null };
  return { context: "Action externe", requested: `proposée ${age}`, model: null };
}

function factsOf(d: Detail): Fact[] {
  if (d.kind === "agentic_run" || d.kind === "engine_plan") return d.fiche ? ficheFacts(d.fiche) : [];
  if (d.kind === "workflow") return workflowFacts(d.wf);
  if (d.kind === "broker") return brokerFacts(d.effect);
  return [];
}

/** Refuser : la route de décision du type, sauf question (aucune route) et Telegram. */
function deniable(d: Detail): boolean {
  if (d.kind === "question" || d.kind === "approval" || d.kind === "mission") return false;
  if (d.kind === "agentic_run") return agenticDecidable(d.pending) || d.pending?.status === "pending";
  if (d.kind === "workflow") return d.wf.checkpoint !== null || d.wf.status === "pending_approval";
  if (d.kind === "engine_plan") return planPending(d.run);
  return d.kind !== "broker" || brokerDecidable(d.effect);
}

/** Libellé de l'action principale, `null` quand rien ne se décide ici. */
function primaryOf(d: Detail): string | null {
  // Sans le texte complet de la question (titre /api/day tronqué), pas de réponse.
  if (d.kind === "question") return d.q ? "Répondre" : null;
  // Run agentique : l'accord porte la confirmation et l'empreinte de l'action affichées.
  if (d.kind === "agentic_run") return agenticDecidable(d.pending) ? "Approuver" : null;
  if (d.kind === "engine_plan" && !planPending(d.run)) return null;
  if (d.kind === "engine_plan") return d.run.legacy_plan_upgrade_available ? "Sécuriser ce plan historique" : "Approuver le plan";
  if (d.kind === "workflow" && d.wf.checkpoint) return d.wf.checkpoint.verified ? "Approuver cette étape" : null;
  if (d.kind === "workflow") return d.wf.status === "pending_approval" ? "Approuver" : null;
  if (d.kind === "broker" && brokerApprovable(d.effect)) return "Approuver";
  if (d.kind === "broker" && brokerRetryable(d.effect)) return "Refaire";
  return null;
}

function noteOf(d: Detail): string {
  if (d.kind === "approval") return "Se décide sur Telegram";
  if (d.kind === "mission") return "Ouvrez le projet pour dire « C'est bon » ou demander un changement";
  if ((d.kind === "agentic_run" || d.kind === "engine_plan") && !ficheReady(d.fiche, d.run.confirm_id)) return "Fiche indisponible : approbation impossible ici";
  if (d.kind === "question" && !d.q) return "Question illisible pour l’instant : réponse impossible ici";
  if (d.kind === "agentic_run" && agenticDecidable(d.pending) && !agenticApprovable(d)) return "Arguments de l’appel illisibles : approbation impossible ici";
  if (d.kind === "agentic_run") return agenticDecidable(d.pending) ? validUntil(d.pending.expires_at) : "Se décide dans Runs agentiques";
  if (d.kind === "engine_plan" && !planPending(d.run)) return "Cette mission ne se décide plus ici";
  if (d.kind === "workflow") {
    if (d.wf.checkpoint) return d.wf.checkpoint.verified ? "Le workflow est en pause sur cette étape" : "Confirmation signée illisible : approbation impossible ici";
    return d.wf.status === "pending_approval" ? validUntil(d.wf.expires_at) : "Ce workflow ne se décide plus ici";
  }
  if (d.kind === "broker") {
    if (brokerRetryable(d.effect)) return "Envoi précédent incertain : refaire peut créer un doublon";
    if (d.effect.simulation && brokerDecidable(d.effect)) return "Simulation : rien ne partira";
    return brokerDecidable(d.effect) ? validUntil(d.effect.expires_at) : brokerStateLabel(d.effect);
  }
  return "";
}

interface PreviewProps {
  d: Detail;
  draft: string;
  editing: string | null;
  onDraft: (text: string) => void;
  onEdit: (text: string | null) => void;
  /** v3 : les réponses proposées sont dans la carte de décision (touches 1 2 3). */
  numbered?: boolean;
}

function Preview({ d, draft, editing, onDraft, onEdit, numbered }: PreviewProps): React.ReactElement {
  if (d.kind === "question") {
    return (
      <div className="v2av-preview">
        <div className="v2av-sec v2av-sec--answer"><h3>Votre réponse</h3></div>
        {d.q && d.q.options.length > 0 && !numbered && (
          <div className="v2av-opts" role="group" aria-label="Réponses proposées">
            {d.q.options.map((o) => (
              <button key={o} type="button" className="v2av-opt" aria-pressed={draft === o} onClick={() => onDraft(o)}>{o}</button>
            ))}
          </div>
        )}
        {numbered ? <Textarea aria-label="Votre réponse" className="w-full" maxLength={ANSWER_MAX_CHARS} onChange={(e) => onDraft(e.target.value)} placeholder="Ou écrivez votre réponse" value={draft} />
          : <textarea className="v2av-text" aria-label="Votre réponse" placeholder="Écrivez votre réponse" maxLength={ANSWER_MAX_CHARS}
          value={draft} onChange={(e) => onDraft(e.target.value)} />}
      </div>
    );
  }
  // v3, mode Simple : ni outil ni niveau de risque (règle 10) ; le fait métier est dans la fiche.
  if (d.kind === "agentic_run" && numbered && d.pending) return <></>;
  if (d.kind === "agentic_run") {
    return (
      <div className="v2av-preview">
        <div className="v2av-sec"><h3>L’appel tel qu’il partira</h3></div>
        {d.pending ? (
          <div className="v2av-box">
            <div className="v2av-box__head">
              <span>Outil</span><span className="v2av-mono">{d.pending.tool_id}</span>
              <span>Risque</span><span>{riskLabel(d.pending.risk_level)}</span>
            </div>
          </div>
        ) : (
          <p className="v2av-alert" role="alert">La confirmation de cet appel n’est plus en attente : expirée ou déjà traitée.</p>
        )}
      </div>
    );
  }
  if (d.kind === "engine_plan") {
    // Plan lisible : il figure dans la fiche, à la ligne « Aperçu ».
    if (!d.run.legacy_plan_upgrade_available && d.run.plan_preview) return <></>;
    return (
      <div className="v2av-preview">
        <div className="v2av-sec"><h3>Le plan à juger</h3></div>
        {d.run.legacy_plan_upgrade_available ? (
          <p className="v2av-alert">Plan historique signé : sécurisez d’abord sa cible, sans nouvel appel IA. Son contenu sera visible ensuite.</p>
        ) : numbered && d.run.plan_confirm_reissue_available ? (
          <p className="v2av-alert">Demande expirée : « Renouveler » réémet le même plan, sans l’approuver ni rappeler d’IA. Vous le lirez avant d’approuver.</p>
        ) : (
          <p className="v2av-alert" role="alert">Plan illisible : approbation bloquée. Refusez ou ouvrez la mission.</p>
        )}
      </div>
    );
  }
  if (d.kind === "workflow" && d.wf.checkpoint) {
    return (
      <div className="v2av-preview">
        <div className="v2av-sec"><h3>L’étape à confirmer</h3></div>
        {d.wf.checkpoint.verified ? (
          <div className="v2av-box">
            <div className="v2av-box__head"><span>Outil</span><span className="v2av-mono">{d.wf.checkpoint.tool_id}</span></div>
            <pre className="v2av-code">{prettyArgs(d.wf.checkpoint.args)}</pre>
          </div>
        ) : (
          <p className="v2av-alert" role="alert">La confirmation signée de cette étape n’a pas pu être relue : ses arguments réels sont inconnus.</p>
        )}
      </div>
    );
  }
  if (d.kind === "workflow") {
    return (
      <div className="v2av-preview">
        <div className="v2av-sec"><h3>Les étapes</h3></div>
        <ol className="v2av-box v2av-steps">
          {d.wf.steps.map((s, i) => (
            <li key={i}>
              <span>{s.description ?? s.tool_id}</span>
              {s.description && <small className="v2av-mono">{s.tool_id}</small>}
              <pre className="v2av-code v2av-steps__args">{prettyArgs(s.args)}</pre>
            </li>
          ))}
        </ol>
      </div>
    );
  }
  if (d.kind === "mission") return <p className="v2av-preview v2av-note">Votre projet est prêt. Ouvrez-le pour le voir, puis dites « C'est bon » ou ce que vous voulez changer.</p>;
  if (d.kind === "approval") {
    return <p className="v2av-preview v2av-note">Cette demande a été envoyée sur Telegram et se décide là-bas : aucune décision possible ici.</p>;
  }
  const e = d.effect;
  return (
    <div className="v2av-preview">
      {e.alertes.length > 0 && (
        <ul className="v2av-alerts">
          {e.alertes.map((a, i) => <li key={i}><TriangleAlert aria-hidden="true" />{alertLabel(a)}</li>)}
        </ul>
      )}
      {e.texte !== null && (
        <>
          <div className="v2av-sec">
            <h3>Le texte tel qu’il partira</h3>
            {brokerEditable(e) && editing === null && <button type="button" className="v2av-link" onClick={() => onEdit(e.texte)}>Modifier le texte</button>}
          </div>
          <div className="v2av-box">
            <div className="v2av-box__head">
              {e.depot && <><span>Dépôt</span><span>{e.depot}</span></>}
            </div>
            {editing === null ? (
              <div className="v2av-box__body">{e.texte}</div>
            ) : (
              numbered ? <Textarea aria-label="Texte modifié" className="min-h-50 w-full" onChange={(ev) => onEdit(ev.target.value)} value={editing} />
                : <textarea className="v2av-text v2av-text--box" aria-label="Texte modifié" value={editing} onChange={(ev) => onEdit(ev.target.value)} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

interface TakenProps {
  list: Takeover[];
  err: string | null;
  doing: string | null;
  now: Date;
  onDone: (id: string) => void;
}

/** « Pris en charge par vous » : demandes retirées de la file de l'IA, que l'utilisateur dit faites. */
function Taken(p: TakenProps): React.ReactElement | null {
  if (p.list.length === 0 && !p.err) return null;
  return (
    <section className="v2av-taken" aria-labelledby="v2av-taken-h">
      <h2 id="v2av-taken-h">Pris en charge par vous</h2>
      {p.err && <p className="v2av-alert" role="alert">{p.err}</p>}
      <ul>
        {p.list.map((t) => (
          <li key={t.id}>
            <b>{t.title}</b>
            <span>{takenLine(t, p.now)}</span>
            <button type="button" className="v2av-btn v2av-did" disabled={p.doing === t.id} onClick={() => p.onDone(t.id)}>
              <Check aria-hidden="true" />C’est fait
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface AValiderV2Props {
  onOpen: (target: DayTarget) => void;
  /** v3, Accueil : « Vous attendent », les demandes en pile de cartes, sans liste. */
  stack?: boolean;
}

/** Décision prise ici, repliée en une ligne (v3) ; `undo` tant que l'arrêt vaut encore « Annuler ». */
type Decided = { key: string; title: string; line: string; undo: string | null; refused?: boolean; undoing?: boolean };

/** Ligne de la demande affichée : un Entrée dessus ne fait que l'ouvrir, jamais l'approuver. */
const CURRENT_ROW = "[data-slot='list-row'][aria-current='true'], .v2av-row[aria-current='true']";

export function AValiderV2({ onOpen, stack = false }: AValiderV2Props): React.ReactElement {
  const v3 = useV3();
  const [decided, setDecided] = useState<Decided[]>([]);
  const card = useRef<HTMLElement>(null);
  // Carte à focaliser au prochain détail chargé (ligne choisie, décision prise) : `Entrée` décide.
  const focusCard = useRef(false);
  // Demande qui vient d'être décidée : le focus doit quitter sa carte (voir plus bas).
  const leaveCard = useRef<{ key: string; until: number } | null>(null);
  // Décision prise ici : sa ligne repliée est ramenée à l'écran (téléphone, §1.5).
  const reveal = useRef<string | null>(null);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [more, setMore] = useState(0);
  const [total, setTotal] = useState(0);
  const [questions, setQuestions] = useState<HumanQuestion[]>([]);
  const [err, setErr] = useState<string | null>(null);
  // Sources secondaires en panne : la liste (/api/day) reste complète, leur détail manque ; on le dit (seul le 404 de la gate courtier est attendu).
  const [missing, setMissing] = useState<string[]>([]);
  const [tab, setTab] = useState<InboxTab>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Détail chargé, lié à son élément : tant qu'il n'est pas celui de l'élément choisi, aucune
  // commande n'est rendue (pas de réponse ni de texte d'un élément appliqué à un autre).
  const [loaded, setLoaded] = useState<{ key: string; d: Detail } | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // Relecture forcée du détail (texte proposé à nouveau sous le même identifiant).
  const [reread, setReread] = useState(0);
  const [taken, setTaken] = useState<Takeover[]>([]);
  const [takenErr, setTakenErr] = useState<string | null>(null);
  const [doing, setDoing] = useState<string | null>(null);
  // « Je le fais moi-même » demandé : confirmation courte avant tout envoi.
  const [confirmTake, setConfirmTake] = useState(false);

  // Seule la dernière lecture écrit la liste : une plus ancienne ressusciterait une prise en charge dite faite.
  const takenGen = useRef(0);
  const loadTaken = useCallback(async () => {
    const mine = ++takenGen.current;
    const r = await getJson("/api/takeovers?status=taken").catch(() => null);
    if (mine !== takenGen.current) return;
    const list = r && r.status === 200 ? parseTakeovers(r.body) : null;
    if (list) setTaken(list);
    setTakenErr(list ? null : "Demandes prises en charge illisibles pour l’instant.");
  }, []);

  // Seule la dernière relecture lancée écrit la liste : une plus ancienne, arrivée après, ressusciterait une demande tranchée.
  const generation = useRef(0);
  // Élément dont un refus du serveur est affiché : gardé dans la liste (même si plus aucune source
  // ne le donne, ex. workflow « failed ») tant qu'on ne le quitte pas, pour que l'erreur reste lisible.
  const stick = useRef<InboxItem | null>(null);
  // Confirmation du run agentique affiché : sortie de la liste du serveur (expirée, traitée), le détail est relu.
  const agenticShown = useRef<string | null>(null);
  const load = useCallback(async () => {
    const mine = ++generation.current;
    if (!stack) void loadTaken(); // Accueil : les prises en charge ne s’y affichent pas
    try {
      // Relu à chaque fois (un réglage vite changé) : éteint, on n'interroge pas le courtier (sa route répond 404). Inconnu : on essaie.
      const askBroker = await api.settings().then((s) => s.brokerEnabled !== false).catch(() => true);
      const [day, qs, broker, workflows, pending] = await Promise.all([
        api.day(), api.questions.list({ status: "pending" }).catch(() => null), askBroker ? getJson("/api/broker/effects").catch(() => null) : null,
        getJson("/api/workflows?limit=500").catch(() => null), getJson("/api/tools/pending").catch(() => null),
      ]);
      if (mine !== generation.current) return;
      // Réponses externes validées avant usage : un élément mal formé est écarté, pas fatal.
      const tv = parseToValidate(day);
      if (!tv) {
        const e = (day as { error?: unknown }).error;
        setErr(typeof e === "string" ? e : "réponse illisible");
        return;
      }
      const qList = parseQuestions(qs);
      setQuestions(qList);
      const down: string[] = [];
      // Une source n'est disponible que si sa réponse a la forme attendue ; un 200 informe est une panne.
      const brokerOn = broker !== null && broker.status === 200 && listReply(broker.body, "effects");
      if (askBroker && !brokerOn && !(broker !== null && broker.status === 404)) down.push("les actions externes du courtier");
      if (!(workflows && listReply(workflows.body, "workflows") && pending && listReply(pending.body, "pending"))) down.push("les workflows en pause");
      if (!listReply(qs, "questions")) down.push("le détail des questions");
      setMissing(down);
      const fromDay = itemsFromDay(tv.items, qList);
      // La liste et le total sont ceux de /api/day (le badge) ; workflows en pause et courtier n'en complètent que le détail.
      const live = liveConfirmIds(pending ? pending.body : null);
      if (pending && listReply(pending.body, "pending") && agenticShown.current && !live.has(agenticShown.current)) setReread((n) => n + 1);
      const merged = withDetails(fromDay, [...pausedWorkflowItems(workflows ? workflows.body : null, live),
        ...(broker && broker.status === 200 ? brokerItems(broker.body) : [])]);
      const kept = stick.current;
      setItems(kept && !merged.some((i) => i.key === kept.key) ? mergeItems(merged, [kept]) : merged);
      setMore(Math.max(0, tv.total - tv.items.length));
      setTotal(tv.total);
      setErr(null);
    } catch {
      if (mine === generation.current) setErr("serveur injoignable");
    }
  }, [loadTaken, stack]);

  useEffect(() => {
    void load();
    setSlot(document.getElementById(TOOLBAR_SLOT));
    // Une demande arrivée ou tranchée côté serveur apparaît tout de suite (relecture regroupée) ;
    // en filet, toutes les 60 s, au retour sur l'onglet et après une coupure de la WebSocket.
    const refresh = coalesce(load);
    const timer = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    const offEvent = onServerEvent((e) => {
      if (liveTopic(e) === "to_validate") refresh();
    });
    const offReconnect = onServerReconnect(refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      offEvent();
      offReconnect();
      refresh.stop();
    };
  }, [load]);

  const visible = inTab(items ?? [], tab);
  const current = visible.find((i) => i.key === selected) ?? visible[0] ?? null;
  const currentKey = current ? current.key : null;
  // État de l'élément vu par la liste : s'il change (proposition devenue étape en pause, nouvelle
  // étape décidée ailleurs…), le détail est relu.
  const currentState = current ? `${current.summary}|${current.version ?? ""}` : null;
  // Question affichée sans son texte complet : relue dès que /api/questions la fournit.
  const questionKnown = current !== null && current.kind === "question" && questions.some((q) => q.id === current.ref);
  // Élément affiché à l'instant : une réponse arrivée après un changement d'élément n'y écrit rien.
  const shown = useRef<string | null>(null);
  shown.current = currentKey;

  const detail = loaded !== null && loaded.key === currentKey ? loaded.d : null;
  agenticShown.current = detail && detail.kind === "agentic_run" && detail.pending ? detail.pending.id : null;

  useEffect(() => {
    setLoaded(null);
    setDetailErr(null);
    setActionErr(null);
    setDraft("");
    setEditing(null);
    setConfirmTake(false);
    if (!current) return;
    let live = true;
    const key = current.key;
    loadDetail(current, questions).then(
      (d) => { if (live) setLoaded({ key, d }); },
      (e: unknown) => { if (live) setDetailErr(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
    // Relu à chaque changement d'élément, pas à chaque rendu de la liste.
  }, [currentKey, currentState, reread, questionKnown]);

  // Au mobile, un onglet vidé (dernière demande traitée ici ou ailleurs) ramène à la liste et à ses onglets.
  useEffect(() => {
    if (current === null && open) setOpen(false);
  }, [current, open]);

  const done = (key: string): void => {
    stick.current = null;
    // Jamais sur la carte de la demande suivante : un second Entrée l'approuverait sans lecture.
    focusCard.current = false;
    leaveCard.current = { key, until: Date.now() + 3000 };
    setSelected(nextKey(visible, key));
    setItems((list) => (list ?? []).filter((i) => i.key !== key));
    // Le total suit la liste tout de suite ; la relecture ci-dessous le resynchronise.
    setTotal((n) => Math.max(0, n - 1));
    window.dispatchEvent(new Event(DAY_CHANGED));
    // Liste plafonnée par /api/day : relue pour que les demandes masquées remontent.
    void load();
  };

  const decide = async (decision: "approved" | "denied", answer = draft): Promise<void> => {
    if (!current || !detail || busy) return;
    setBusy(true);
    setActionErr(null); setDecided((list) => list.map((x) => (x.key === current.key ? { ...x, undo: null } : x))); // nouvelle décision : l’ancien « Annuler » ne vaut plus
    try {
      const out = await sendDecision(current, detail, decision, answer);
      // Décidée (ou workflow approuvé puis en pause, encore annulable) : repliée en une ligne.
      if (out.done || out.undo) {
        const key = current.key;
        reveal.current = key;
        setDecided((list) => [{ key, title: current.title, line: decidedLine(detail.kind === "question" ? "answered" : decision, new Date()), undo: out.undo ?? null, refused: decision === "denied" },
          ...list.filter((x) => x.key !== key)].slice(0, 3));
        if (out.undo) setTimeout(() => setDecided((list) => list.map((x) => (x.key === key ? { ...x, undo: null } : x))), UNDO_MS);
      }
      if (out.done) done(current.key);
      // Workflow arrêté sur une étape : la liste relue le présente comme tel (source durable).
      else if (out.detail && out.detail.kind === "workflow" && out.detail.wf.checkpoint) void load();
      else if (v3 && out.detail && out.detail.kind === "engine_plan") void load(); // plan réémis : la ligne n'est plus « à renouveler »
      if (!out.done && shown.current === current.key) {
        stick.current = current;
        setActionErr(v3 && decision === "approved" && renewing && out.detail?.kind === "engine_plan" ? null : out.error); // réémission : attendue, pas une erreur
        if (out.detail) setLoaded({ key: current.key, d: out.detail });
      }
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Demande d'outil expirée (rien à approuver ni refuser) : la seule issue était de la laisser traîner. On l'abandonne.
  const expiredRun = detail !== null && detail.kind === "agentic_run" && !deniable(detail) ? detail.run.id : null;
  const abandon = async (): Promise<void> => {
    if (!current || !expiredRun || busy) return;
    setBusy(true);
    setActionErr(null);
    try {
      const r = await postJson(`/api/agentic/runs/${encodeURIComponent(expiredRun)}/stop`, {});
      if (r.status >= 200 && r.status < 300) done(current.key);
      else setActionErr(errorOf(r));
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const takeOver = async (): Promise<void> => {
    if (!current || busy) return;
    setBusy(true);
    setActionErr(null);
    try {
      const r = await postJson("/api/takeovers", { item_key: current.key, confirm_id: shownConfirmId(detail, current.version) });
      // 409 « déjà pris en charge » (autre onglet) : la demande a bien quitté la file, comme après un succès.
      if (r.status === 201 || (r.body as { already_taken?: unknown } | null)?.already_taken === true) {
        setConfirmTake(false);
        done(current.key);
      } else if (shown.current === current.key) {
        stick.current = current;
        setConfirmTake(false);
        setActionErr(errorOf(r));
        // Demande changée depuis son affichage : détail relu (message gardé), la tentative suivante vise la confirmation en cours.
        const key = current.key;
        void loadDetail(current, questions).then((d) => { if (shown.current === key) setLoaded({ key, d }); }, () => undefined);
        void load();
      }
    } catch (e) {
      setConfirmTake(false);
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const markDone = async (id: string): Promise<void> => {
    setDoing(id);
    takenGen.current++;
    try {
      const r = await postJson(`/api/takeovers/${encodeURIComponent(id)}/done`, {});
      // Une lecture partie pendant l'envoi a pu voir la prise en charge encore ouverte : écartée aussi.
      takenGen.current++;
      // 409 : déjà marquée faite (autre onglet) ; elle quitte la liste aussi.
      if (r.status === 200 || r.status === 409) setTaken((list) => list.filter((t) => t.id !== id));
      else setTakenErr(errorOf(r));
    } catch (e) {
      setTakenErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDoing(null);
    }
  };

  const saveEdit = async (): Promise<void> => {
    if (!current || !detail || detail.kind !== "broker" || editing === null || busy) return;
    setBusy(true);
    try {
      const r = await postJson(`/api/broker/effects/${encodeURIComponent(current.ref)}/edit`, { body: editing, csrf: detail.effect.csrf });
      if (r.status === 200) {
        // Nouvelle proposition, l'ancienne est remplacée : la liste est relue et la nouvelle montrée,
        // sans y retenir l'ancienne (gardée seulement pour l'erreur d'un refus précédent).
        stick.current = null;
        const fresh = (r.body as { effect_id?: unknown } | null) ?? {};
        setSelected(typeof fresh.effect_id === "string" ? `broker:${fresh.effect_id}` : null);
        setReread((n) => n + 1);
        await load();
      } else setActionErr(brokerError(r.body, r.status));
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // « Annuler » = la route d'arrêt existante (contrat #286) ; la ligne dit ce qui s'est passé.
  const undo = async (x: Decided): Promise<void> => {
    if (!x.undo || x.undoing) return;
    // Le bouton reste en place, occupé, jusqu'à la réponse ; le focus revient ensuite à la ligne (§1.3).
    setDecided((list) => list.map((y) => (y.key === x.key ? { ...y, undoing: true } : y)));
    const r = await postJson(x.undo, {}).catch(() => null);
    const line = stopLine(x.line, r ? r.status : 0, r ? r.body : null, new Date());
    setDecided((list) => list.map((y) => (y.key === x.key ? { ...y, line, undo: null, undoing: false } : y)));
    setTimeout(() => document.getElementById(`decided-${x.key}`)?.focus());
    void load();
  };

  // La demande affichée change sans que l'utilisateur l'ait choisie (la précédente vient d'être décidée) : la carte, réutilisée,
  // garderait le focus et un Entrée de plus approuverait la suivante sans lecture. Le focus passe à la ligne décidée, ou à la liste.
  const shownKey = useRef(currentKey);
  useEffect(() => {
    const was = shownKey.current;
    shownKey.current = currentKey;
    if (!v3 || !was || was === currentKey || focusCard.current || !card.current?.contains(document.activeElement)) return;
    leaveCard.current = { key: was, until: Date.now() + 3000 };
  }, [v3, currentKey]);
  // Après chaque rendu, tant qu'un départ est demandé : le focus va à la ligne décidée, sinon à la ligne de la demande affichée (jamais celle qui part).
  useEffect(() => {
    const left = leaveCard.current;
    if (!left) return;
    const target = document.getElementById(`decided-${left.key}`) ?? ((r) => (r && r.dataset.key !== left.key ? r : null))(document.querySelector<HTMLElement>(CURRENT_ROW));
    if (target) target.focus({ preventScroll: true });
    if (target || Date.now() > left.until) leaveCard.current = null;
  });
  useEffect(() => {
    if (v3 && currentKey && detail && focusCard.current) card.current?.focus({ preventScroll: true });
    if (v3 && reveal.current && (detail || !currentKey)) {
      document.getElementById(`decided-${reveal.current}`)?.scrollIntoView({ block: "nearest" });
      reveal.current = null;
    }
    if (!v3 || !currentKey || detail) focusCard.current = false;
  }, [v3, currentKey, detail]);

  // v3 : J/K et ↑/↓ passent d'une demande à l'autre (SYSTEME v3 §1.3) ; la carte prend le focus.
  const step = useRef({ keys: [] as string[], at: null as string | null });
  step.current = { keys: visible.map((i) => i.key), at: currentKey };
  useEffect(() => {
    if (!v3 || stack) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return; // flèches déjà prises par le filtre
      const d = stepKey(e.key, (e.target as HTMLElement).tagName, e.metaKey || e.ctrlKey || e.altKey);
      const next = d ? stepFrom(step.current.keys, step.current.at, d) : null;
      if (!d || !next) return;
      e.preventDefault();
      if (next === step.current.at) setTimeout(() => card.current?.focus()); // au bord : rien ne change, la carte reprend le focus
      else { stick.current = null; focusCard.current = true; }
      setSelected(next);
      setOpen(true); // téléphone : la carte choisie s'ouvre, pour que Entrée décide
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [v3, stack]);

  const counts = tabCounts(items ?? [], total);
  const pick = (t: InboxTab): void => {
    // Changer d'onglet, c'est quitter l'élément : son refus affiché ne le retient plus.
    stick.current = null;
    setTab(t);
    setSelected(null);
  };
  const now = new Date();
  const primary = detail ? primaryOf(detail) : null;
  const blocked = detail !== null && (
    (detail.kind === "question" && answerDraftError(draft) !== null) || (detail.kind === "engine_plan" && !planApprovable(detail.run))
    // Fiche obligatoire avant toute approbation, et celle de la confirmation affichée.
    || ((detail.kind === "agentic_run" || detail.kind === "engine_plan") && !ficheReady(detail.fiche, detail.run.confirm_id))
    || (detail.kind === "agentic_run" && !agenticApprovable(detail))
  );
  const canDeny = detail !== null && deniable(detail);
  const canEdit = detail !== null && detail.kind === "broker" && brokerEditable(detail.effect);
  const note = detail ? noteOf(detail) : "";
  // Plan expiré que le serveur réémet (même plan, sans approbation) : « Renouveler », sans aperçu requis.
  const renewing = detail !== null && detail.kind === "engine_plan" && planPending(detail.run) && detail.run.plan_confirm_reissue_available;
  const heading = current && current.kind === "question" && detail && detail.kind === "question" && detail.q ? detail.q.question : current?.title;
  const decidedLines = decided.map((x) => (
    <DecidedLine id={`decided-${x.key}`} key={x.key} line={x.line} onUndo={x.undo ? () => void undo(x) : undefined} refused={x.refused} title={x.title} undoing={x.undoing} />
  ));
  // v3 : contexte en langue métier (Claude, votre équipe d'IA), jamais l'identifiant du modèle.
  const look = detail && detail.kind === "agentic_run" && detail.run.model ? lookFor(detail.run.model) : null;
  const by = look ? LOOKS[look].name : detail && detail.kind === "engine_plan" && detail.run.planned_by_council ? "votre équipe d’IA" : null;
  const decisionCard = current && (
    <DecisionCard
      ref={(el) => { if (el) card.current = el; }} // la carte qui part (pile) ne l’efface pas
      titleId="v2av-h"
      meta={cardMeta(current.kind, by, formatAge(current.at, now))}
      title={heading}
      options={detail && detail.kind === "question" && detail.q ? detail.q.options : undefined}
      chosen={draft}
      onOption={(o) => { setDraft(o); void decide("approved", o); }}
      primary={editing === null ? (primary && renewing ? "Renouveler" : primary) : null}
      primaryDisabled={busy || (blocked && !renewing)}
      busy={busy}
      onPrimary={() => void decide("approved")}
      onDeny={canDeny ? () => void decide("denied") : undefined}
      note={hourText(note)}
      error={actionErr}
      folded={stack}
      // Accueil : une action (pas une question, dont tout est déjà à l'écran) ne s'approuve qu'une fois son détail ouvert.
      mustSee={stack && current.kind !== "question"}
      extra={<>
        {current.target && <Button variant="quiet" onClick={() => onOpen(current.target as DayTarget)}><ArrowUpRight aria-hidden="true" />Ouvrir</Button>}
        {canTakeOver(current.kind) && <Button variant="quiet" disabled={busy} onClick={() => setConfirmTake(true)}><Hand aria-hidden="true" />Je le fais moi-même</Button>}
        {expiredRun && <Button variant="quiet" disabled={busy} onClick={() => void abandon()}><X aria-hidden="true" />Abandonner cette demande</Button>}
        {stack && visible.length > 1 && /* une demande qui ne se décide pas ici ne bloque pas la pile */ (
          <Button variant="quiet" onClick={() => setSelected(visible[(visible.indexOf(current) + 1) % visible.length].key)}>Suivante</Button>)}
        {canEdit && (editing === null
          ? <Button onClick={() => setEditing(detail !== null && detail.kind === "broker" ? detail.effect.texte : null)}><Pencil aria-hidden="true" />Modifier</Button>
          : <Button disabled={busy} onClick={() => void saveEdit()}><Pencil aria-hidden="true" />Proposer ce texte</Button>)}
      </>}
      footer={confirmTake ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-meta text-ink-2">{TAKE_CONFIRM}</span>
          <Button variant="quiet" onClick={() => setConfirmTake(false)}>Annuler</Button>
          <Button variant="primary" loading={busy} onClick={() => void takeOver()}><Hand aria-hidden="true" />Je m’en occupe</Button>
        </div>
      ) : undefined}
    >
      {detail ? <><Facts facts={factsOf(detail)} /><Preview d={detail} draft={draft} editing={editing} onDraft={setDraft} onEdit={setEditing} numbered /></>
        : detailErr ? (
          <ErrorState className="min-h-0 p-2!" description={detailErr} title="Détail illisible pour l’instant.">
            <Button onClick={() => setReread((n) => n + 1)}>Réessayer</Button>
          </ErrorState>
        ) : <div aria-busy="true" className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton className="h-8" key={i} />)}</div>}
    </DecisionCard>
  );

  useEffect(() => { // Accueil : la demande lue reste devant quand une plus récente arrive
    if (stack && currentKey && selected !== currentKey) setSelected(currentKey);
  }, [stack, currentKey, selected]);

  if (stack) {
    // Accueil v3 : la demande courante devant, les autres en tranche derrière elle.
    const pile = current ? [current, ...visible.filter((i) => i !== current)] : [];
    return (
      <section aria-busy={items === null || undefined} aria-labelledby="v3-wait-h" className="flex max-w-[720px] min-w-0 flex-col gap-2" data-slot="waiting">
        <h2 className="m-0! text-section font-semibold text-ink-1" id="v3-wait-h">Vous attendent</h2>
        {err ? (
          <ErrorState className="min-h-0" description={err} title="Les demandes ne se lisent pas pour l’instant.">
            <Button onClick={() => void load()}>Réessayer</Button>
          </ErrorState>
        ) : items === null ? <Skeleton className="h-28 rounded-lg" /> : null}
        {decidedLines}
        {/* Plus rien en attente : le bouton du haut le dit (« Rien ne vous attend »). */}
        {pile.length > 0 && <CardStack getKey={(i) => i.key} items={pile} surfaceClassName={DECISION_SURFACE}>{(i) => (i.key === currentKey ? decisionCard : null)}</CardStack>}
      </section>
    );
  }

  if (v3) {
    const filters = [{ id: "all", label: `Tout ${counts.all}` }, { id: "actions", label: `Actions ${counts.actions}` },
      { id: "questions", label: `Questions ${counts.questions}` }] as const;
    // « Pris en charge par vous » en lignes v3 (titre de groupe en minuscules, action « C'est fait »).
    const takenList = (taken.length > 0 || takenErr) && (
      <section aria-labelledby="v3-taken-h" className="flex w-full flex-col gap-1 pt-3!">
        <h2 className="m-0! px-2! text-meta font-medium text-ink-3" id="v3-taken-h">pris en charge par vous</h2>
        {takenErr && <p className="m-0! px-2! text-meta text-danger" role="alert">{takenErr}</p>}
        <ul className="m-0! flex list-none flex-col p-0!">
          {taken.map((t) => (
            <li className="grid h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-2! text-left" data-slot="taken-row" key={t.id}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-ui font-medium text-ink-1">{t.title}</span>
                <span className="truncate text-meta text-ink-3">{takenLine(t, now)}</span>
              </span>
              <Button loading={doing === t.id} onClick={() => void markDone(t.id)} size="sm"><Check aria-hidden="true" />C’est fait</Button>
            </li>
          ))}
        </ul>
      </section>
    );
    return (
      <div className="grid h-full min-h-0 grid-cols-[360px_minmax(0,1fr)] bg-bg text-ui text-ink-1 max-[900px]:grid-cols-1" data-slot="a-valider">
        <h1 className="sr-only">À valider</h1>
        {items !== null && items.length === 0 && !err ? (
          // SYSTEME v3 §1.6 ; une erreur prime : jamais de fausse absence de demandes.
          <div className="col-span-full mx-auto! flex w-full max-w-[720px] flex-col justify-center gap-2 px-6! py-10!">
            {decidedLines}
            <EmptyState description="Les demandes des IA et les propositions de la surveillance autonome arrivent ici. Vous les recevez aussi sur Telegram si vous l’avez activé." title="Rien à valider.">
              <Button onClick={() => onOpen({ nav: "settings" })}>Régler les notifications</Button>
            </EmptyState>
            {takenList}
          </div>
        ) : (
          <>
            <div aria-busy={items === null || undefined} className={cn("flex min-h-0 flex-col gap-2 overflow-auto border-r border-line p-3!", open && "max-[900px]:hidden")}>
              <SegmentedControl aria-label="Filtrer les demandes" onChange={pick} options={filters} value={tab} />
              {err && (
                <ErrorState className="min-h-0" description={err} title="Les demandes ne se lisent pas pour l’instant.">
                  <Button onClick={() => void load()}>Réessayer</Button>
                </ErrorState>
              )}
              {missing.length > 0 && <p className="m-0! text-meta text-danger" role="alert">Liste complète, mais détail indisponible pour l’instant : {missing.join(", ")}.</p>}
              {items === null ? (err ? [] : [0, 1, 2]).map((i) => <Skeleton className="h-11 rounded-md" key={i} />)
                : visible.length === 0 ? (
                  <EmptyState className="min-h-0" title={tab === "questions" ? "Aucune question en attente." : "Aucune action en attente."}>
                    <Button onClick={() => pick("all")}>Tout voir</Button>
                  </EmptyState>
                ) : (
                  <ul aria-label="Demandes à valider" className="m-0! flex list-none flex-col p-0!" id="v2av-list">
                    {visible.map((it) => {
                      const st = rowState(it.kind, it.state === "to_renew");
                      return (
                        <li key={it.key}>
                          <button aria-current={it.key === currentKey ? "true" : undefined} data-key={it.key} data-slot="list-row" type="button"
                            className="grid h-11 w-full grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2! text-left font-ui! outline-none hover:bg-fill-hover focus-visible:shadow-(--focus) aria-[current=true]:bg-fill-active"
                            onClick={() => {
                              if (it.key === currentKey) setTimeout(() => card.current?.focus()); // même demande : la carte reprend le focus
                              else { stick.current = null; focusCard.current = true; }
                              setSelected(it.key); setOpen(true);
                            }}>
                            <span className="grid place-items-center"><StatusDot status={st.dot} /></span>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-ui font-medium text-ink-1">{it.title}</span>
                              <span className="truncate text-meta text-ink-3">{rowMeta(it)}</span>
                            </span>
                            <span className="flex flex-col items-end text-micro text-ink-3">
                              <span className={cn(st.dot === "paused" && "text-warn")}>{st.label}</span>
                              <time dateTime={it.at}>{shortAge(it.at, now)}</time>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              {more > 0 && <p className="m-0! p-2! text-meta text-ink-3">{more} demande{more > 1 ? "s" : ""} plus ancienne{more > 1 ? "s" : ""} non affichée{more > 1 ? "s" : ""}.</p>}
              {takenList}
            </div>
            <section aria-labelledby="v2av-h" className={cn("min-h-0 overflow-auto px-6! py-6! max-[900px]:px-4!", !open && "max-[900px]:hidden")}>
              <div className="mx-auto flex max-w-[720px] flex-col gap-2">
                <Button className="self-start min-[901px]:hidden" onClick={() => setOpen(false)} size="sm" variant="quiet"><ChevronLeft aria-hidden="true" />À valider</Button>
                {decidedLines}
                {decisionCard}
                {items === null && !err && <div aria-busy="true" className="grid gap-2"><Skeleton className="h-6 w-2/3" />{[0, 1, 2].map((i) => <Skeleton className="h-8" key={i} />)}</div>}
              </div>
            </section>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="v2av" data-open={open}>
      <h1 className="sr-only">À valider</h1>
      {slot && createPortal(<Tabs tab={tab} counts={counts} where="bar" onTab={pick} />, slot)}
      {/* Une erreur prime sur « Rien à valider » : jamais de fausse absence de demandes. */}
      {items !== null && items.length === 0 && !err ? (
        <div className="v2av-empty">
          <Inbox aria-hidden="true" />
          <p>{emptyMessage("to_validate")}</p>
          <Taken list={taken} err={takenErr} doing={doing} now={now} onDone={(id) => void markDone(id)} />
        </div>
      ) : (
        <>
          <div className="v2av-list">
            <Tabs tab={tab} counts={counts} where="list" onTab={pick} />
            {err && <p className="v2av-alert" role="alert">Impossible de charger les demandes : {err}</p>}
            {missing.length > 0 && <p className="v2av-alert" role="alert">Liste complète, mais détail indisponible pour l’instant : {missing.join(", ")}.</p>}
            {items === null ? <p className="v2av-note">Chargement…</p> : visible.length === 0 ? (
              <p className="v2av-note">{tab === "questions" ? "Aucune question en attente." : "Aucune action en attente."}</p>
            ) : (
              <ul id="v2av-list" aria-label="Demandes à valider">
                {visible.map((it) => (
                  <li key={it.key}>
                    <button type="button" className="v2av-row" data-key={it.key} aria-current={current !== null && it.key === current.key ? "true" : undefined}
                      onClick={() => { if (it.key !== currentKey) stick.current = null; focusCard.current = true; setSelected(it.key); setOpen(true); }}>
                      <b>{it.title}</b>
                      <span className="v2av-row__sum">{it.summary}</span>
                      <span className="v2av-row__foot">
                        {it.kind === "question" && <span className="v2av-kind"><CircleHelp aria-hidden="true" />Question</span>}
                        {it.kind === "engine_plan" && <span className="v2av-kind"><ListChecks aria-hidden="true" />Plan</span>}
                        <time dateTime={it.at}>{shortAge(it.at, now)}</time>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {more > 0 && <p className="v2av-note">{more} demande{more > 1 ? "s" : ""} plus ancienne{more > 1 ? "s" : ""} non affichée{more > 1 ? "s" : ""}.</p>}
            <Taken list={taken} err={takenErr} doing={doing} now={now} onDone={(id) => void markDone(id)} />
          </div>
          <section className="v2av-detail" aria-labelledby="v2av-h">
            {current && (
              <>
                <div className="v2av-body">
                  <button type="button" className="v2av-back" onClick={() => setOpen(false)}><ChevronLeft aria-hidden="true" />À valider</button>
                  {detail && <Crumb {...crumbOf(current, detail, now)} />}
                  <h2 id="v2av-h">{current.kind === "question" && detail && detail.kind === "question" && detail.q ? detail.q.question : current.title}</h2>
                  {detailErr && <p className="v2av-alert" role="alert">{detailErr}</p>}
                  {detail && (
                    <>
                      <Facts facts={factsOf(detail)} />
                      <Preview d={detail} draft={draft} editing={editing} onDraft={setDraft} onEdit={setEditing} />
                    </>
                  )}
                </div>
                {/* Détail illisible : la source reste ouvrable ; seules les décisions exigent le détail. */}
                {confirmTake && (
                  <div className="v2av-decide v2av-take">
                    <p className="v2av-decide__note v2av-take__ask">{TAKE_CONFIRM}</p>
                    <div className="v2av-decide__end">
                      <button type="button" className="v2av-btn v2av-btn--quiet v2av-take__no" onClick={() => setConfirmTake(false)}>Annuler</button>
                      <button type="button" className="v2av-btn v2av-btn--primary v2av-take__yes" disabled={busy} onClick={() => void takeOver()}>
                        <Hand aria-hidden="true" />Je m’en occupe
                      </button>
                    </div>
                  </div>
                )}
                {!confirmTake && (detail || current.target) && (
                  <div className="v2av-decide">
                    {actionErr && <p className="v2av-alert v2av-decide__err" role="alert">{actionErr}</p>}
                    {current.target && (
                      <button type="button" className="v2av-btn v2av-btn--quiet v2av-open" onClick={() => onOpen(current.target as DayTarget)}>
                        <ArrowUpRight aria-hidden="true" />Ouvrir
                      </button>
                    )}
                    {canTakeOver(current.kind) && (
                      <button type="button" className="v2av-btn v2av-btn--quiet v2av-self" aria-label="Je le fais moi-même" disabled={busy}
                        onClick={() => setConfirmTake(true)}>
                        <Hand aria-hidden="true" /><span className="v2av-long">Je le fais moi-même</span><span className="v2av-short">Moi-même</span>
                      </button>
                    )}
                    {expiredRun && (
                      <button type="button" className="v2av-btn v2av-btn--quiet v2av-btn--danger" disabled={busy} onClick={() => void abandon()}>
                        <X aria-hidden="true" />Abandonner cette demande
                      </button>
                    )}
                    {canDeny && (
                      <button type="button" className="v2av-btn v2av-btn--quiet v2av-btn--danger v2av-deny" disabled={busy} onClick={() => void decide("denied")}>
                        <X aria-hidden="true" />Refuser
                      </button>
                    )}
                    <div className="v2av-decide__end">
                      {note && <span className="v2av-decide__note">{note}</span>}
                      {canEdit && (editing === null ? (
                        <button type="button" className="v2av-btn v2av-edit" onClick={() => setEditing(detail !== null && detail.kind === "broker" ? detail.effect.texte : null)}>
                          <Pencil aria-hidden="true" />Modifier
                        </button>
                      ) : (
                        <button type="button" className="v2av-btn v2av-edit" disabled={busy} onClick={() => void saveEdit()}>
                          <Pencil aria-hidden="true" />Proposer ce texte
                        </button>
                      ))}
                      {primary && editing === null && (
                        <button type="button" className="v2av-btn v2av-btn--primary v2av-go" disabled={busy || blocked} onClick={() => void decide("approved")}>
                          {detail !== null && detail.kind === "question" ? <Send aria-hidden="true" /> : <Check aria-hidden="true" />}{primary}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
