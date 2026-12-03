// Interface v2 : « Accueil » en tableau de bord. Données et libellés viennent
// de lib/dashboard.ts (sources réelles, rien d'inventé) ; ce fichier ne fait
// que les montrer et les rendre interactifs : filtres, panneau de détail,
// projets dépliables, info-bulles des jauges et de la courbe, clavier.
// Relu à chaque événement WebSocket qui le concerne (relecture regroupée) ;
// en filet de sécurité, tâches toutes les 30 s, le reste toutes les 60 s (le
// serveur limite chaque session à 240 requêtes par minute).

import { useContext, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowRight, ChevronDown, ChevronRight, CircleAlert, CirclePause, Hourglass, Sparkles, SquarePen, X } from "lucide-react";
import type { NavId } from "./NavDock.tsx";
import { AIAvatar, PixelAvatarsContext } from "./PixelAvatar.tsx";
import { WorkflowApprovalBanner } from "./WorkflowApprovalBanner.tsx";
import { AppDialog } from "./AppDialog.tsx";
import { Money } from "./Money.tsx";
import { useMoney } from "../lib/useMoney.tsx";
import { moneyDetail } from "../lib/money.ts";
import { estimateTurnCost } from "../lib/turn_estimate.ts";
import { api } from "../lib/api.ts";
import { coalesce, liveTopic } from "../lib/live_refresh.ts";
import { onServerEvent, onServerReconnect } from "../lib/ws.ts";
import type { DayTarget } from "../lib/my_day.ts";
import type { ServerEvent } from "../lib/types.ts";
import {
  TASK_FILTERS, assemble, filterCounts, filterTasks, formatDuration, progressLabel, projectTasksLabel,
  PENDING_SLOW, isProviderQuota, readFast, readSlow, slowWithQuotaUpdate, taskStateLabel, withEnginePhase, withQuotaUpdate,
  type ProviderQuotaInput, type CreditRow, type DashboardData, type DashProject, type DashTask, type FastReads, type SlowReads, type SpendWeek, type TaskFilter, type TaskSourceId,
} from "../lib/dashboard.ts";
import { canStop, loadTaskDetail, type TaskDetail } from "../lib/dashboard_detail.ts";
import { previewAsk, type AskSettings } from "../lib/home_ask.ts";
import { AValiderV2 } from "./claude/AValiderV2.tsx";
import { useV3 } from "./claude/useV3.ts";
import { AskSlot, takeRefocus } from "./claude/accueilSlots.ts";
import { Button } from "./ui/button.tsx";
import { EmptyState } from "./ui/empty-state.tsx";
import { MISSION_STEPS, type MissionState, type MissionSummary } from "../../server/mission/types.ts";

export type HomeEvent = Extract<ServerEvent, { type: "engine.phase" } | { type: "quota.update" }>;

export const FAST_MS = 30_000;
/** Les lectures lentes repartent une relecture rapide sur deux. */
const SLOW_EVERY = 2;
const ROUTINE_GAP_MS = 20_000;

const KIND_LABEL: Record<DashTask["kind"], string> = { agentic: "Run agentique", mission: "Mission", workflow: "Workflow", routine: "Routine" };
const SOURCE_OF: Record<DashTask["kind"], TaskSourceId> = { agentic: "agentic", mission: "missions", workflow: "workflows", routine: "routines" };
const SOURCE_LABEL: Record<TaskSourceId, string> = { agentic: "runs agentiques", missions: "missions", workflows: "workflows", routines: "routines" };

const plural = (n: number, one: string, many: string): string => `${n} ${n > 1 ? many : one}`;

interface Loaded { data: DashboardData | null; pending: boolean; reload: () => void }

/** Dernier événement appliqué : un remontage de l'accueil ne rejoue pas un événement déjà consommé. */
let applied: HomeEvent | null = null;

/** Dernière lecture, gardée d'une visite de l'accueil à l'autre : retour sans écran de chargement, lectures lentes pas refaites. */
const last: { data: DashboardData | null; slow: SlowReads | null; slowAt: number } = { data: null, slow: null, slowAt: 0 };

/**
 * Lectures rapides toutes les 30 s et à chaque événement, lentes une fois sur deux ; une relecture
 * en cours n'est jamais doublée (les demandes arrivées pendant sont fondues en une, à la suite).
 * Les tâches s'affichent dès leur lecture : les sections lentes suivent quand elles arrivent.
 */
function useDashboard(event: HomeEvent | null): Loaded {
  const [data, setData] = useState<DashboardData | null>(last.data);
  const [pending, setPending] = useState(last.slow === null);
  const reloadRef = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    // Relectures séparées : une lecture lente bloquée ne fige pas la relecture des tâches.
    let fast: FastReads | null = null;
    let tick = 0;
    // Dernière journée relue seule, et le début de sa lecture : une lecture lente partie avant ne la défait pas.
    let freshDay: SlowReads["day"] = null;
    let dayReadAt = 0;
    const show = (): void => {
      if (!fast) return;
      last.data = assemble(fast, last.slow ?? PENDING_SLOW, Date.now());
      if (alive) setData(last.data);
    };
    const runSlow = coalesce(async () => {
      const started = Date.now();
      const slow = await readSlow(api);
      // Accueil démonté : le cache partagé reste à l'instance suivante.
      if (!alive) return;
      last.slow = dayReadAt > started ? { ...slow, day: freshDay } : slow;
      last.slowAt = Date.now();
      show();
      if (alive) setPending(false);
    });
    const runFast = coalesce(async () => {
      const read = await readFast(api);
      if (!alive) return;
      fast = read;
      show();
    });
    const run = (withSlow: boolean): void => {
      if (withSlow) runSlow();
      runFast();
    };
    // La journée (demandes à valider) seule, sans refaire toutes les lectures lentes.
    const runDay = coalesce(async () => {
      const started = Date.now();
      const day = await api.day().catch(() => null);
      if (day === null || !alive) return;
      freshDay = day;
      dayReadAt = started;
      if (last.slow) last.slow = { ...last.slow, day };
      show();
    });
    reloadRef.current = () => run(true);
    const fresh = !last.slow || Date.now() - last.slowAt >= FAST_MS * SLOW_EVERY;
    run(fresh);
    // Retour sur l'accueil avec des lectures lentes récentes : la journée est relue tout de suite,
    // comme le fait la barre latérale.
    if (!fresh) runDay();
    const timer = setInterval(() => {
      tick += 1;
      run(tick % SLOW_EVERY === 0);
    }, FAST_MS);
    // Une routine relit toutes les lectures lentes (jusqu'à 25 requêtes) : au plus une fois toutes les 20 s.
    const routinesChanged = coalesce(async () => runSlow(), ROUTINE_GAP_MS);
    const offEvent = onServerEvent((e) => {
      const topic = liveTopic(e);
      if (topic === "tasks") runFast();
      else if (topic === "routines") routinesChanged();
      // À valider : la journée, et les tâches (une mission en attente d'accord en fait partie).
      else if (topic === "to_validate") {
        runDay();
        runFast();
      }
    });
    // Événements perdus pendant une coupure : tout est relu.
    const offReconnect = onServerReconnect(() => run(true));
    return () => {
      alive = false;
      clearInterval(timer);
      offEvent();
      offReconnect();
      for (const c of [runSlow, runFast, runDay, routinesChanged]) c.stop();
    };
  }, []);
  useEffect(() => {
    if (!event || event === applied) return;
    applied = event;
    if (event.type === "engine.phase") {
      setData((d) => (d ? withEnginePhase(d, event) : d));
      return;
    }
    // Trame WebSocket validée comme une réponse REST ; gardée aussi dans les lectures lentes.
    if (!isProviderQuota(event.provider)) return;
    if (last.slow) last.slow = slowWithQuotaUpdate(last.slow, event.provider);
    setData((d) => (d ? withQuotaUpdate(d, event.provider, Date.now()) : d));
  }, [event]);
  return { data, pending, reload: () => reloadRef.current() };
}

export interface HomeDashboardProps {
  office?: React.ReactNode;
  event: HomeEvent | null;
  /** Crée une conversation et y envoie le texte ; `cancelled` vrai = l'utilisateur a annulé avant le départ. */
  onAsk: (text: string, cancelled: () => boolean) => Promise<boolean>;
  /** Réglages qu'utilisera l'envoi, pour l'estimation affichée avant. */
  askSettings: AskSettings;
  onNav: (nav: NavId) => void;
  onOpenTask: (nav: NavId, conversationId: string | undefined) => void;
  onOpenDay: (target: DayTarget) => void;
  /** Interface v3 : mode Expert, qui montre tout l'Accueil sans « Tout voir ». */
  expert?: boolean;
  /** Interface v3 : ouvre la page d'un projet confié. */
  onOpenProject?: (id: string) => void;
}

export function HomeDashboard(props: HomeDashboardProps): React.ReactElement {
  const { data, pending, reload } = useDashboard(props.event);
  const v3 = useV3();
  const waited = useRef(false); // monté dès qu'une demande attend, gardé ensuite (ligne « Approuvé · Annuler »)
  if ((data?.to_validate ?? 0) > 0) waited.current = true;
  const [selected, setSelected] = useState<DashTask | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const select = (task: DashTask): void => {
    returnFocus.current = document.activeElement as HTMLElement;
    setSelected(task);
  };
  const close = (): void => {
    setSelected(null);
    if (returnFocus.current) returnFocus.current.focus();
  };
  const open = (task: DashTask): void => {
    if (task.open.nav === "workflows") select(task);
    else props.onOpenTask(task.open.nav, task.open.conversation_id);
  };
  const tasks = data && data.tasks ? data.tasks.items : [];
  const live = selected ? tasks.find((t) => t.id === selected.id) : undefined;
  // Absente d'une source illisible : état inconnu, pas « terminée ».
  const gone = !!selected && !live && !!data && !!data.tasks && !data.tasks.missing.includes(SOURCE_OF[selected.kind]);

  // Interface v3, mode Simple : un bouton, ce qui attend, les projets ; le reste derrière « Tout voir ».
  const simple = v3 && props.expert !== true;
  const everything = (
    <>
      {props.office}
      {!data ? (
        <p className="v2h-muted v2h__loading" role="status">Lecture du tableau de bord…</p>
      ) : (
        <>
          <div className="v2h__main">
            {v3 && !simple && waited.current && <AValiderV2 onOpen={props.onOpenDay} stack /> /* v3 : on décide sur place (§1.2), dans la colonne principale */}
            <TasksSection tasks={data.tasks} onSelect={select} onOpen={open} />
            {pending ? <p className="v2h-muted" role="status">Lecture des projets et de la nuit…</p> : (
              <>
                <ProjectsSection projects={data.projects} tasks={tasks} onSelect={select} onAll={() => props.onNav("projects")} />
                <NightSection night={data.night} onOpen={props.onOpenDay} />
              </>
            )}
          </div>
          <aside className="v2h__side" aria-label="Crédits, dépenses et routines">
            {pending ? <p className="v2h-muted" role="status">Lecture des crédits, dépenses et routines…</p> : (
              <>
                <CreditsSection credits={data.credits} onConnectors={() => props.onNav("connectors")} />
                <SpendSection spend={data.spend} />
                <RoutinesSection routines={data.routines_today} onRoutines={() => props.onNav("routines")} />
              </>
            )}
          </aside>
        </>
      )}
    </>
  );
  return (
    <PixelAvatarsContext.Provider value={true}>
      <div className={simple ? "v2h v2h--simple" : "v2h"}>
        <h1 className="sr-only">Tableau de bord</h1>
        {!simple && (
          <div className="v2h__top">
            {!v3 && <AskBar onAsk={props.onAsk} settings={props.askSettings} />}
            <WaitButton count={data ? data.to_validate : null} onClick={() => props.onNav("inbox")} />
          </div>
        )}
        {simple ? (
          <HomeSimple waiting={waited.current ? <AValiderV2 onOpen={props.onOpenDay} stack /> : null} onOpenProject={props.onOpenProject}>{everything}</HomeSimple>
        ) : (
          <>
            {/* Expert : la grille de l'Accueil a deux colonnes ; ces deux blocs prennent toute la largeur. */}
            {v3 && <div className="col-span-full flex flex-col gap-4"><ConfierBlock /><ProjetsBlock onOpen={props.onOpenProject} /></div>}
            {everything}
          </>
        )}
        {selected && (
          <TaskPanel
            task={live ?? selected}
            gone={gone}
            tick={data}
            onClose={close}
            onOpen={(t) => props.onOpenTask(t.open.nav as NavId, t.open.conversation_id)}
            onStopped={reload}
          />
        )}
      </div>
    </PixelAvatarsContext.Provider>
  );
}

// --- Accueil v3 : confier un projet ----------------------------------------------

/** Mode Simple : au plus trois blocs (bouton, ce qui attend, projets), puis « Tout voir ». */
export function HomeSimple({ waiting, onOpenProject, children }: { waiting: React.ReactNode; onOpenProject?: (id: string) => void; children: React.ReactNode }): React.ReactElement {
  return (
    <>
      <ConfierBlock withAsk />
      {waiting}
      <ProjetsBlock onOpen={onOpenProject} />
      <details className="group min-w-0">
        <summary className="flex h-8 w-fit cursor-pointer list-none items-center gap-1.5 font-ui text-ui text-ink-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />Tout voir
        </summary>
        <div className="v2h mt-4!">{children}</div>
      </details>
    </>
  );
}

/** Un seul événement : la fenêtre « Confier un projet » (ConfierDialog) l'écoute. Mode Simple : la zone de saisie
 *  d'une simple question vient dessous (posée ici par la coquille), le bouton reste l'action principale. */
function ConfierBlock({ withAsk = false }: { withAsk?: boolean }): React.ReactElement {
  const slot = useContext(AskSlot);
  const bouton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (takeRefocus()) bouton.current?.focus(); }, []);
  return (
    <section aria-label="Confier un projet" className="grid max-w-[720px] gap-2">
      <Button ref={bouton} variant="primary" size="lg" className="h-14! w-full text-body!" onClick={() => window.dispatchEvent(new CustomEvent("boby:confier"))}>
        <Sparkles aria-hidden="true" />Confier un projet
      </Button>
      <p className="m-0! text-meta text-ink-3">Décrivez ce que vous voulez en une phrase. Je m'en occupe et je reviens vers vous pour valider.</p>
      {withAsk && <div ref={slot} className="mt-2!" />}
    </section>
  );
}

const ETAT: Record<Exclude<MissionState, "planning" | "building" | "reviewing" | "fixing">, string> = {
  ready: "Prêt : à vous de valider", done: "Accepté", stopped: "Arrêté", failed: "Pas terminé", interrupted: "Interrompu",
};
const ACTIFS: readonly MissionState[] = ["planning", "building", "reviewing", "fixing"];

function ProjetsBlock({ onOpen }: { onOpen?: (id: string) => void }): React.ReactElement {
  const [list, setList] = useState<MissionSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let alive = true;
    // Lecture regroupée : un projet qui avance ne déclenche pas une lecture par phrase.
    const read = coalesce(async () => {
      const r = await api.listMissions().catch(() => null);
      if (!alive) return;
      // Un refus du serveur n'efface pas la liste déjà lue : « Aucun projet » serait faux.
      if (Array.isArray(r?.missions)) { setList(r.missions); setFailed(false); } else setFailed(true);
    });
    read();
    const off = onServerEvent((e) => { if (e.type === "mission.updated") read(); });
    const offReconnect = onServerReconnect(read);
    return () => { alive = false; off(); offReconnect(); read.stop(); };
  }, [tries]);
  const shown = list && !all ? list.slice(0, 6) : list;
  return (
    <section aria-label="Projets confiés" className="grid max-w-[720px] gap-2">
      <h2 className="m-0! text-section font-semibold">Projets confiés</h2>
      {failed && (
        <p className="v2h-muted m-0!" role="status">
          Je n'arrive pas à lire vos projets pour l'instant.{" "}
          <Button variant="text" size="sm" onClick={() => { setFailed(false); setTries(tries + 1); }}>Réessayer</Button>
        </p>
      )}
      {list === null ? (failed ? null : <p className="v2h-muted" role="status">Lecture des projets…</p>) : list.length === 0 ? (
        !failed && <EmptyState className="min-h-0 rounded-lg border border-line" title="Aucun projet pour l'instant." description="Confiez-en un en une phrase : un site, un petit logiciel." />
      ) : (
        <>
          <ul className="m-0! grid list-none gap-1.5 p-0!">
            {shown!.map((m) => (
              <li key={m.id}>
                <button type="button" onClick={() => onOpen?.(m.id)} className="flex w-full min-w-0 flex-col gap-0.5 rounded-lg border border-line bg-surface px-3.5! py-2.5! text-left font-ui! outline-none hover:bg-fill-hover focus-visible:shadow-(--focus)">
                  <span className="truncate text-ui font-semibold text-ink-1">{m.title}</span>
                  <span className="text-meta text-ink-3 [overflow-wrap:anywhere]">
                    {m.state in ETAT ? ETAT[m.state as keyof typeof ETAT] : MISSION_STEPS[m.step - 1]}
                    {m.live && ACTIFS.includes(m.state) && ` · ${m.live}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {list.length > 6 && <Button variant="text" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Voir moins" : `Voir les ${list.length - 6} autres`}</Button>}
        </>
      )}
    </section>
  );
}

// --- Haut : nouvelle demande, demandes en attente ---------------------------------

function AskBar({ onAsk, settings }: { onAsk: HomeDashboardProps["onAsk"]; settings: AskSettings }): React.ReactElement {
  const [text, setText] = useState("");
  const estimate = estimateTurnCost({ ...settings, promptChars: text.trim().length, historyChars: 0 });
  const [confirm, setConfirm] = useState<string | null>(null);
  // null : rien en cours ; false : création en cours ; true : annulée, la création se termine sans rien ouvrir.
  const [sending, setSending] = useState<boolean | null>(null);
  const busy = useRef(false);
  const cancelled = useRef(false);
  const go = (t: string): void => {
    busy.current = true;
    cancelled.current = false;
    setSending(false);
    // Création refusée ou annulée : la demande reste dans la barre pour être relancée.
    void onAsk(t, () => cancelled.current).then((ok) => {
      busy.current = false;
      setSending(null);
      if (ok) setText("");
    });
  };
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const t = text.trim();
    // Une seule création à la fois : un second Entrée pendant la première ne double pas la conversation.
    if (!t || busy.current) return;
    const { confirm: question } = previewAsk(t, settings);
    if (question) setConfirm(question);
    else go(t);
  };
  return (
    <>
      <form className="v2h-ask" onSubmit={submit} role="search" aria-label="Nouvelle demande">
        <SquarePen aria-hidden="true" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          readOnly={sending !== null}
          aria-label="Nouvelle demande"
          placeholder="Nouvelle demande : décrivez le résultat voulu"
        />
        {text.trim() && (
          <span className="v2h-ask__cost v2h-muted">
            {sending === null ? settings.participantIds.length && estimate.usd !== null ? <>Repère API : <Money amount={estimate.usd} estimated precision={4} /> · facture inconnue{estimate.subscription && " · abonnement/API"}</> : previewAsk(text, settings).cost : sending ? "Annulation…" : "Envoi…"}
          </span>
        )}
        {sending === null ? (
          <button type="submit" className="v2h-ask__go" aria-label="Envoyer cette demande" disabled={!text.trim()}>
            <ArrowRight aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="v2h-ask__cancel" disabled={sending} onClick={() => { cancelled.current = true; setSending(true); }}>
            Annuler
          </button>
        )}
      </form>
      <AppDialog
        open={confirm !== null}
        title="Confirmer le coût estimé"
        description={confirm ?? undefined}
        confirmLabel="Envoyer"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); go(text.trim()); }}
      />
    </>
  );
}

function WaitButton({ count, onClick }: { count: number | null; onClick: () => void }): React.ReactElement {
  const n = count === null ? 0 : count;
  const label = count === null ? "À valider" : n === 0 ? "Rien ne vous attend" : n === 1 ? "1 demande vous attend" : `${n} demandes vous attendent`;
  return (
    <button type="button" className={`v2h-wait${n > 0 ? " v2h-wait--on" : ""}`} onClick={onClick} aria-label={label}>
      {n > 0 && <span className="v2-count">{n > 99 ? "99+" : n}</span>}
      <span>{n > 0 ? label.slice(String(n).length + 1) : label}</span>
      <ArrowRight aria-hidden="true" />
    </button>
  );
}

// --- En cours maintenant ---------------------------------------------------------

function Avatars({ ais }: { ais: string[] }): React.ReactElement {
  return (
    <span className="v2h-avs" aria-hidden="true">
      {ais.slice(0, 3).map((a) => <span key={a} className="v2h-av"><AIAvatar id={a} /></span>)}
    </span>
  );
}

function Gauge({ pct, tone }: { pct: number; tone: string }): React.ReactElement {
  return <span className={`v2h-gauge v2h-gauge--${tone}`}><i style={{ width: `${pct}%` }} /></span>;
}

function StateLabel({ task }: { task: DashTask }): React.ReactElement {
  if (task.state === "running") {
    return (
      <span className="v2h-run__step">
        <span>{taskStateLabel(task)}</span>
        {task.step && task.step.pct !== null && <Gauge pct={task.step.pct} tone="thin" />}
      </span>
    );
  }
  const Icon = task.state === "wait" ? Hourglass : task.state === "paused" ? CirclePause : CircleAlert;
  return <span className={`v2h-state v2h-state--${task.state}`}><Icon aria-hidden="true" />{taskStateLabel(task)}</span>;
}

interface TasksProps { tasks: DashboardData["tasks"]; onSelect: (t: DashTask) => void; onOpen: (t: DashTask) => void }

function TasksSection({ tasks, onSelect, onOpen }: TasksProps): React.ReactElement {
  const money = useMoney();
  const cost = (amount: number, estimated = false): string => {
    const shown = money.show(amount);
    return `${shown.text}${estimated || shown.estimate ? " estimé" : ""}${shown.unconverted ? " · taux indisponible" : ""}`;
  };
  const [filter, setFilter] = useState<TaskFilter>("all");
  const items = tasks ? tasks.items : [];
  const counts = filterCounts(items);
  const shown = filterTasks(items, filter);
  const withCost = items.some((t) => t.cost_usd !== null);
  return (
    <section className="v2h-sec" aria-labelledby="v2h-run-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-run-h">En cours maintenant</h2>
        <span className="v2h-muted">{items.length === 0 ? "rien en cours" : plural(items.length, "tâche", "tâches")}</span>
        <div className="v2h-seg" role="group" aria-label="Filtrer les tâches">
          {TASK_FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label} <span className="v2h-seg__n">{counts[f.id]}</span>
            </button>
          ))}
        </div>
      </div>
      {!tasks && <p className="v2h-muted">Lecture des tâches impossible pour le moment.</p>}
      {tasks && tasks.missing.length > 0 && (
        <p className="v2h-note">Liste peut-être incomplète : {tasks.missing.map((m) => SOURCE_LABEL[m]).join(", ")} illisibles ou lus jusqu’au plafond.</p>
      )}
      {tasks && shown.length === 0 && (
        <p className="v2h-muted v2h-empty">{filter === "mine" ? "Rien ne vous attend." : "Aucune tâche en cours."}</p>
      )}
      {shown.length > 0 && (
        <ul className={`v2h-runs${withCost ? " v2h-runs--cost" : ""}`}>
          {shown.map((t) => (
            <li key={t.id} className={`v2h-run v2h-run--${t.state}`}>
              <button type="button" className="v2h-run__main" aria-haspopup="dialog" onClick={() => onSelect(t)}>
                <Avatars ais={t.ais} />
                <span className="v2h-run__t"><b>{t.title}</b><span>{t.project ?? KIND_LABEL[t.kind]}{t.ais.length === 0 && " · sans IA identifiée"}</span></span>
                <StateLabel task={t} />
                <span className="v2h-run__time num" aria-label={`depuis ${formatDuration(t.since_ms)}`}>{formatDuration(t.since_ms)}</span>
                {withCost && <span className="v2h-run__cost num">{t.cost_usd === null ? "" : cost(t.cost_usd, t.cost_estimated)}</span>}
              </button>
              <span className="v2h-run__end">
                {t.state === "wait"
                  ? <button type="button" className="v2h-btn" onClick={() => onOpen(t)} aria-label={`Voir : ${t.title}`}>Voir</button>
                  : <ChevronRight aria-hidden="true" />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- Projets -----------------------------------------------------------------------

interface ProjectsProps { projects: DashboardData["projects"]; tasks: DashTask[]; onSelect: (t: DashTask) => void; onAll: () => void }

function ProjectsSection({ projects, tasks, onSelect, onAll }: ProjectsProps): React.ReactElement {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section className="v2h-sec" aria-labelledby="v2h-proj-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-proj-h">Projets</h2>
        {projects && <span className="v2h-muted">{`${projects.items.length} sur ${projects.total}`}</span>}
        <button type="button" className="v2h-link" onClick={onAll}>Tous les projets</button>
      </div>
      {!projects && <p className="v2h-muted">Lecture des projets impossible pour le moment.</p>}
      {projects && projects.items.length === 0 && <p className="v2h-muted v2h-empty">Aucun projet actif.</p>}
      {projects && projects.items.length > 0 && (
        <ul className="v2h-projs">
          <li className="v2h-proj v2h-proj--head" aria-hidden="true">
            <span>Projet</span><span>Avancement</span><span>Tâches</span><span>Prochaine étape</span>
          </li>
          {projects.items.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              tasks={tasks.filter((t) => t.project_id === p.id)}
              open={openId === p.id}
              onToggle={() => setOpenId(openId === p.id ? null : p.id)}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface ProjectRowProps { project: DashProject; tasks: DashTask[]; open: boolean; onToggle: () => void; onSelect: (t: DashTask) => void }

function ProjectRow({ project: p, tasks, open, onToggle, onSelect }: ProjectRowProps): React.ReactElement {
  const id = useId();
  const pct = p.progress ? Math.round((p.progress.done / Math.max(1, p.progress.total)) * 100) : null;
  return (
    <li className={`v2h-proj${open ? " v2h-proj--open" : ""}`}>
      <button type="button" className="v2h-proj__row" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="v2h-proj__name">
          {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          <b>{p.name}</b>
        </span>
        <span className="v2h-proj__prog">
          {pct !== null && <Gauge pct={pct} tone={pct === 100 ? "done" : "plain"} />}
          <span className="num">{progressLabel(p)}</span>
        </span>
        <span className={(p.waiting ?? 0) > 0 ? "v2h-proj__wait" : undefined}>{projectTasksLabel(p)}</span>
        <span className="v2h-proj__next">{p.next ?? "—"}</span>
      </button>
      <div id={id} className="v2h-proj__more" hidden={!open}>
        {tasks.length === 0 ? <p className="v2h-muted">Aucune tâche en cours sur ce projet.</p> : (
          <ul>
            {tasks.map((t) => (
              <li key={t.id}>
                <button type="button" className="v2h-link" aria-haspopup="dialog" onClick={() => onSelect(t)}>{t.title}</button>
                <span className="v2h-muted"> · {taskStateLabel(t)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="v2h-muted">{p.last_mission ?? "Aucune mission sur ce projet."}</p>
        {p.spent_usd !== null && <p className="v2h-muted">Dépensé : <Money amount={p.spent_usd} estimated={p.spent_estimated} /></p>}
      </div>
    </li>
  );
}

// --- Fini cette nuit -----------------------------------------------------------

function NightSection({ night, onOpen }: { night: DashboardData["night"]; onOpen: (t: DayTarget) => void }): React.ReactElement {
  return (
    <section className="v2h-sec" aria-labelledby="v2h-night-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-night-h">Terminé depuis hier soir</h2>
        <span className="v2h-muted">depuis 20 h hier</span>
      </div>
      {!night && <p className="v2h-muted">Lecture de la journée impossible pour le moment.</p>}
      {night && night.items.length === 0 && <p className="v2h-muted v2h-empty">Rien de terminé depuis 20 h hier.</p>}
      {night && night.items.length > 0 && (
        <ul className="v2h-nights">
          {night.items.map((n) => (
            <li key={n.id}>
              {/* Un travail suivi sur Telegram n'a pas d'écran ici : ligne non cliquable, comme dans Ma journée. */}
              {n.target.nav === "telegram" ? (
                <div className="v2h-night">
                  <b>{n.title}</b><span className="v2h-muted num">{`terminé à ${n.time_label}, suivi sur Telegram`}</span>
                </div>
              ) : (
                <button type="button" className="v2h-night" onClick={() => onOpen(n.target)}>
                  <b>{n.title}</b><span className="v2h-muted num">{`terminé à ${n.time_label}`}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {night && night.partial && <p className="v2h-note">Liste peut-être incomplète : la journée ne remonte que les 20 derniers éléments des dernières 24 h.</p>}
    </section>
  );
}

// --- Crédits et abonnements ------------------------------------------------------------

const GAUGE_TONE: Record<CreditRow["level"], string> = { ok: "plain", bas: "low", vide: "empty", inconnu: "plain" };

function CreditLine({ row, provider, onConnectors }: { row: CreditRow; provider: ProviderQuotaInput; onConnectors: () => void }): React.ReactElement {
  const monetary = provider.mode !== "locale" && provider.windows.length === 0;
  const counted = monetary && !provider.balance && provider.source === "compte";
  const amount = monetary && provider.balance ? (provider.balance.amount > 0 ? provider.balance : null) : counted && provider.spent_month_usd !== null ? { amount: provider.spent_month_usd, currency: "USD" } : null;
  const tip = useId();
  return (
    <li className={`v2h-crow v2h-crow--${row.level}`}>
      <span className="v2h-av" aria-hidden="true">{row.ai && <AIAvatar id={row.ai} />}</span>
      <div className="v2h-crow__main">
        <div className="v2h-crow__head">
          <b>{row.name}</b><span className="v2h-crow__plan">{row.plan}</span><span className="v2h-crow__val num">{amount ? <Money amount={amount.amount} from={amount.currency} estimated={provider.source === "compte"} /> : row.value_label}</span>
        </div>
        {row.pct !== null && (
          <span
            className="v2h-tipwrap"
            tabIndex={0}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(row.pct)}
            aria-label={`${row.name}, ${row.value_label}`}
            aria-describedby={tip}
          >
            <Gauge pct={row.pct} tone={GAUGE_TONE[row.level]} />
            <span className="v2h-tip" role="tooltip" id={tip}>
              {[row.line, ...row.detail_lines, row.source_label].map((l) => <span key={l}>{l}</span>)}
            </span>
          </span>
        )}
        <p>
          {row.line}
          {row.action && <> <button type="button" className="v2h-link" onClick={onConnectors}>{row.action}</button></>}
        </p>
        {row.pct === null && row.detail_lines.map((l, i) => <p key={l}>{counted && provider.spent_today_usd !== null && i === 0 ? <>Aujourd’hui : <Money amount={provider.spent_today_usd} estimated /></> : l}</p>)}
        <p className="v2h-crow__src">{row.source_label}</p>
      </div>
    </li>
  );
}

function CreditsSection({ credits, onConnectors }: { credits: DashboardData["credits"]; onConnectors: () => void }): React.ReactElement {
  return (
    <section className="v2h-sec" aria-labelledby="v2h-cred-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-cred-h">Crédits et abonnements</h2>
        <button type="button" className="v2h-link" onClick={onConnectors}>Gérer</button>
      </div>
      {!credits ? <p className="v2h-muted">Lecture des crédits impossible pour le moment.</p> : (
        <>
          <ul className="v2h-creds">
            {credits.rows.map((r) => <CreditLine key={r.id} row={r} provider={credits.quotas.providers.find((p) => p.id === r.id)!} onConnectors={onConnectors} />)}
          </ul>
          <p className="v2h-month">Ce mois : <Money amount={credits.quotas.month.spent_usd} estimated /> comptés par boby{credits.quotas.month.budget_usd ? ` · budget serveur ${credits.quotas.month.budget_usd} USD` : ""}</p>
          <p className="v2h-muted v2h-small">Aujourd’hui : <Money amount={credits.quotas.today.spent_usd} estimated /></p>
          {credits.summary.cap_label && <p className="v2h-muted v2h-small">{credits.summary.cap_label} (devise serveur : USD)</p>}
        </>
      )}
    </section>
  );
}

// --- Dépenses sur 7 jours -----------------------------------------------------------

/** Ordonnée de la courbe, marges de 2 sur une hauteur de 30. */
const yOf = (y: number): number => 28 - y * 26;

function SpendSection({ spend }: { spend: SpendWeek | null }): React.ReactElement {
  const money = useMoney();
  const pointAmount = (amount: number): string => {
    const shown = money.show(amount);
    return [shown.text, moneyDetail(shown)].filter(Boolean).join(" · ");
  };
  const tip = useId();
  const [active, setActive] = useState<number | null>(null);
  const last = spend ? spend.points.length - 1 : 0;
  const onKey = (e: KeyboardEvent): void => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -last, End: last };
    if (!(e.key in keys)) return;
    e.preventDefault();
    setActive((i) => Math.min(last, Math.max(0, (i === null ? last : i) + keys[e.key]!)));
  };
  const onMove = (e: MouseEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(last, Math.max(0, Math.round(((e.clientX - r.left) / Math.max(1, r.width)) * last))));
  };
  const point = spend && active !== null ? spend.points[active]! : null;
  return (
    <section className="v2h-sec" aria-labelledby="v2h-spend-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-spend-h">Dépenses sur 7 jours</h2>
        {spend && <span className="v2h-muted num"><Money amount={spend.total_usd} estimated /> sur 7 jours</span>}
      </div>
      {!spend ? <p className="v2h-muted">Lecture des dépenses impossible pour le moment.</p> : (
        <>
          <div
            className="v2h-spark"
            tabIndex={0}
            role="group"
            aria-label="Courbe des dépenses, flèches gauche et droite pour lire chaque jour"
            aria-describedby={tip}
            onKeyDown={onKey}
            onFocus={() => setActive(last)}
            onBlur={() => setActive(null)}
            onMouseMove={onMove}
            onMouseLeave={() => setActive(null)}
          >
            <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
              <polyline points={spend.points.map((p) => `${p.x * 100},${yOf(p.y)}`).join(" ")} vectorEffect="non-scaling-stroke" />
            </svg>
            {point && <span className="v2h-spark__dot" style={{ left: `${point.x * 100}%`, top: `${(yOf(point.y) / 30) * 100}%` }} />}
            <span className="v2h-tip v2h-spark__tip" id={tip} role="status" data-show={point !== null}>
              {point ? `${point.day_label} : ${pointAmount(point.usd)} estimés pour vos conversations${point.agent_usd === null ? "" : `, ${pointAmount(point.agent_usd)} pour les agents`}` : ""}
            </span>
          </div>
          <p className="v2h-muted v2h-small">{spend.note}</p>
        </>
      )}
    </section>
  );
}

// --- Routines prévues aujourd'hui ----------------------------------------------------

function RoutinesSection({ routines, onRoutines }: { routines: DashboardData["routines_today"]; onRoutines: () => void }): React.ReactElement {
  return (
    <section className="v2h-sec" aria-labelledby="v2h-today-h">
      <div className="v2h-sec__head">
        <h2 id="v2h-today-h">Routines prévues aujourd’hui</h2>
        <button type="button" className="v2h-link" onClick={onRoutines}>Routines</button>
      </div>
      {!routines && <p className="v2h-muted">Lecture des routines impossible pour le moment.</p>}
      {routines && !routines.scheduler_on && <p className="v2h-muted">Routines désactivées : rien ne partira aujourd’hui.</p>}
      {routines && routines.scheduler_on && routines.items.length === 0 && <p className="v2h-muted">Aucune routine prévue aujourd’hui.</p>}
      {routines && routines.items.length > 0 && (
        <dl className="v2h-agenda">
          {routines.items.map((r) => (
            <div key={r.id}>
              <dt className="num">{r.time_label}</dt>
              <dd><b>{r.name}</b><Avatars ais={r.ais} /></dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

// --- Panneau de détail -----------------------------------------------------------------

const STEP_TEXT: Record<string, string> = { done: "faite", current: "en cours", todo: "à venir", failed: "en échec" };

interface PanelProps {
  task: DashTask;
  /** La tâche a quitté la liste (terminée, arrêtée) depuis son ouverture. */
  gone: boolean;
  /** Change à chaque relecture : le détail suit. */
  tick: DashboardData | null;
  onClose: () => void;
  onOpen: (t: DashTask) => void;
  onStopped: () => void;
}

function TaskPanel({ task, gone, tick, onClose, onOpen, onStopped }: PanelProps): React.ReactElement {
  const heading = useRef<HTMLHeadingElement>(null);
  const [detail, setDetail] = useState<{ id: string; value: TaskDetail | null } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [stopMsg, setStopMsg] = useState<string | null>(null);
  useEffect(() => {
    heading.current!.focus();
    setConfirming(false);
    setStopMsg(null);
  }, [task.id]);
  useEffect(() => {
    let alive = true;
    void loadTaskDetail(api, task).then((value) => {
      if (alive) setDetail({ id: task.id, value });
    });
    return () => {
      alive = false;
    };
    // Relu à chaque relecture du tableau de bord, pas à chaque rendu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, tick]);
  /** La confirmation se referme : le focus revient au titre du panneau, pas sur la page. */
  const endConfirm = (): void => {
    setConfirming(false);
    heading.current!.focus();
  };
  // Un seul arrêt envoyé : un double clic ne remplace pas le succès par un refus.
  const stopping = useRef(false);
  const stop = async (): Promise<void> => {
    if (stopping.current) return;
    stopping.current = true;
    const r = await api.cancelWorkflow(task.open.id).catch(() => ({ ok: false, error: "réseau injoignable" }));
    stopping.current = false;
    endConfirm();
    setStopMsg(r.ok ? "Workflow arrêté." : `Arrêt impossible : ${r.error ?? "le serveur a refusé"}.`);
    if (r.ok) onStopped();
  };
  const shown = detail && detail.id === task.id ? detail : null;
  return (
    <section
      className="v2h-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="v2h-panel-h"
      onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
    >
      <div className="v2h-panel__head">
        <h2 id="v2h-panel-h" ref={heading} tabIndex={-1}>{task.title}</h2>
        <button type="button" className="v2h-icon" aria-label="Fermer le détail" onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      <p className="v2h-muted">
        {`${task.project ?? KIND_LABEL[task.kind]} · ${taskStateLabel(task)} · depuis ${formatDuration(task.since_ms)}`}
        {task.cost_usd !== null && <> · <Money amount={task.cost_usd} estimated={task.cost_estimated} /></>}
      </p>
      {gone && <p className="v2h-note" role="status">Cette tâche n’est plus en cours.</p>}
      {!shown && <p className="v2h-muted" role="status">Lecture du détail…</p>}
      {shown && !shown.value && (
        <p className="v2h-muted">{task.kind === "routine" ? "Le détail d’une routine se lit dans l’écran Routines." : "Détail indisponible pour le moment."}</p>
      )}
      {shown && shown.value && shown.value.steps.length > 0 && (
        <>
          <h3>Étapes</h3>
          <ol className="v2h-steps">
            {shown.value.steps.map((s, i) => (
              <li key={i} data-state={s.state}>
                <span>{s.label}</span><span className="sr-only">{`, ${STEP_TEXT[s.state]}`}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {shown && shown.value && (
        <>
          <h3>Journal récent</h3>
          {shown.value.journal.length === 0 ? <p className="v2h-muted">Rien à signaler pour l’instant.</p> : (
            <ul className="v2h-journal">
              {shown.value.journal.map((l) => (
                <li key={l.id} data-failed={l.failed}>
                  <span className="num v2h-muted">{l.time_label}</span><span>{l.text}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {/* Point de contrôle d'un workflow : la décision se prend avec le bandeau d'approbation existant. */}
      {task.kind === "workflow" && task.state === "wait" && task.open.nav === "workflows" && (
        <WorkflowApprovalBanner meta={{ workflow_id: task.open.id }} onUpdated={onStopped} />
      )}
      <div className="v2h-panel__actions">
        {task.open.nav !== "workflows" && <button type="button" className="v2h-btn" onClick={() => onOpen(task)}>Ouvrir</button>}
        {canStop(task) && !gone && !confirming && (
          <button type="button" className="v2h-btn v2h-btn--danger" onClick={() => setConfirming(true)}>Arrêter</button>
        )}
      </div>
      {confirming && (
        <div className="v2h-confirm" role="alertdialog" aria-label="Confirmer l’arrêt">
          <p>Arrêter ce workflow ? Les étapes déjà faites restent faites, les suivantes ne partiront pas.</p>
          <button type="button" className="v2h-btn v2h-btn--danger" onClick={() => void stop()}>Oui, arrêter</button>
          <button type="button" className="v2h-btn" onClick={endConfirm} autoFocus>Annuler</button>
        </div>
      )}
      {stopMsg && <p className="v2h-note" role="status">{stopMsg}</p>}
    </section>
  );
}
