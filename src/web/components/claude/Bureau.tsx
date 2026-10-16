// « Le bureau » (spec 023, interface v2) : vos IA dans un bureau en pixel art,
// chacune à l'endroit où son état réel la place, et la liste « Qui fait quoi »
// qui dit la même chose en texte. Une IA ne bouge que si son état change ; les
// validations restent dans « À valider ». Scène portée de la maquette
// (design-v2/assets/office.js), dessinée par boby.

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { CircleCheck, CircleDot, Circle, ExternalLink, Ghost, Info, LayoutGrid, List, Pause, Play, Square, TreePine } from "lucide-react";
import { api } from "../../lib/api.ts";
import { onServerEvent, onServerReconnect } from "../../lib/ws.ts";
import { coalesce, liveTopic } from "../../lib/live_refresh.ts";
import { AIAvatar } from "../PixelAvatar.tsx";
import { LOOKS, person, portrait, runs, type Grid, type LookKey } from "../../lib/pixel_avatars.ts";
import { avatarFigure, avatarPortrait, loadAvatar, randomAvatar, saveAvatar, HAIRS, SKINS, STYLES, TOPS, YOU_COLOR, type UserAvatar } from "../../lib/user_avatar.ts";
import { CHEF_SPOT, DESKS, SEASON_LABEL, assignSpots, deskSpot, isWalking, moveTo, pct, poseAt, seasonOf, spriteBox, SCENE_H, SCENE_W, type Motion, type Place, type Spot } from "../../lib/office_scene.ts";
import { drawScene, pixelScale, sceneCache, sceneFps, type DrawAgent, type MakeLayer, type SceneCache, type SceneConfig } from "../../lib/office_draw.ts";
import {
  EMPTY_LIVE, activeProject, bindConvProject, deriveBureau, mergeConvProjects, liveMessages, missingRuns, parseAgentic, parseAgenticOne, parseConnectors, parseConvProjects, parseDay, parseEngine, parseProjects, parseQuotas, parseWorkflows,
  recentConversations, reduceLive, unknownConversation, type AgentView, type BureauView, type ProjectLite, type Sources, type Task,
} from "../../lib/bureau_state.ts";
import { EMPTY_BUREAU_LIVE, actionIcon, actionText, currentAction, latestAction, movesAction, nextChange, nextStale, parseBureauActions, projectMessages, reduceBureauLive, runIn, shownAction, taskRuns, waitingRuns, VERBS, type BureauLive, type LiveAction } from "../../lib/bureau_live.ts";
import { HIDDEN_BUBBLE, bubbleBusy, bubbleFloor, bubbleText, bubbleTo, clampRect, resolveBubbleOverlaps, stepBubble, type BubbleContent, type Rect } from "../../lib/bureau_bubbles.ts";
import { ICONS } from "../../lib/bureau_icons.ts";
import { internEnds, reduceInterns, seatInterns, subtasks, type Interns } from "../../lib/bureau_interns.ts";
import { EMPTY_SIGNALS, agentSignals, animated, nextFx, reduceSignals, type AgentSignals, type Signals, type SignalEvent } from "../../lib/bureau_signals.ts";
import type { DayTarget } from "../../lib/my_day.ts";
import type { ConnectorInfo, ServerEvent } from "../../lib/types.ts";
import { useDrawerFocus } from "../../lib/useDrawerFocus.ts";
import { formatUsd } from "../../lib/shell_v2.ts";

const REFRESH_MS = 30_000;
const BUREAU_GAP_MS = 8_000;
const QUOTAS_MS = 60_000;
const PAUSE_KEY = "boby.bureau.paused";
const EVENTS_KEY = "boby.bureau.events";
const VIEW_KEY = "boby.bureau.view";
const PROJECT_KEY = "boby.bureau.project";

const PLACE_LABEL: Record<Place, string> = { desk: "à son poste", meeting: "salle de réunion", waiting: "à votre porte", kitchen: "cuisine" };

function readPref(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePref(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* quota */ }
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = (): void => setOn(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [query]);
  return on;
}

/** Thème sombre du shell (classe `dark` sur `.bclaude`) : le bureau passe au soir. */
function useDarkShell(ref: React.RefObject<HTMLElement | null>): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const shell = ref.current ? ref.current.closest(".bclaude") : null;
    if (!shell) return;
    const sync = (): void => setDark(shell.classList.contains("dark"));
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(shell, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, [ref]);
  return dark;
}

const settle = <T,>(p: Promise<unknown>, parse: (r: unknown) => T | null): Promise<T | null> => p.then(parse, () => null);

/** Vraies données : relues à chaque événement qui les touche, en filet toutes les 30 s (quotas : 60 s). */
/** `chosen` : projet choisi (`null` : tous) ; appliqué une fois la liste des projets lue, s'il y figure. */
function useBureauData(connectorList: ConnectorInfo[], chosen: string | null): {
  view: BureauView; reload: () => void; actions: Map<string, LiveAction>; doingNow: Map<string, LiveAction>; interns: Interns; signals: Map<string, AgentSignals>; projects: ProjectLite[] | null; project: string | null;
} {
  const [live, dispatch] = useReducer((s: typeof EMPTY_LIVE, e: Parameters<typeof reduceLive>[1]) => reduceLive(s, e, Date.now()), EMPTY_LIVE);
  // Action en cours de chaque IA : appliquée dès l'événement, sans attendre la scène.
  // `bureau.replay` : action relue de l'instantané du serveur, rejouée à sa date d'origine.
  const [acts, dispatchAct] = useReducer((s: BureauLive, e: Parameters<typeof reduceBureauLive>[1] | { type: "bureau.replay"; event: ServerEvent; at: number }) =>
    (e.type === "bureau.replay" ? reduceBureauLive(s, e.event, e.at) : reduceBureauLive(s, e, Date.now())), EMPTY_BUREAU_LIVE);
  // Sous-tâches ouvertes (stagiaires), relues à part dans l'instantané : sans péremption, jusqu'à leur fin.
  const [interns, dispatchIntern] = useReducer((s: Interns, e: Parameters<typeof reduceInterns>[1] | { type: "bureau.replay"; event: ServerEvent; at: number }) =>
    (e.type === "bureau.replay" ? reduceInterns(s, e.event, e.at) : reduceInterns(s, e, Date.now())), {});
  // Signaux au poste : travail en cours observé, garde-fous, fins réelles (bureau_signals).
  const [sig, dispatchSig] = useReducer((s: Signals, e: SignalEvent) => reduceSignals(s, e, Date.now()), EMPTY_SIGNALS);
  // Début de la dernière relecture complète : une action plus récente l'emporte sur l'état relu.
  const [polledAt, setPolledAt] = useState(0);
  const [snap, setSnap] = useState<Omit<Sources, "live" | "now" | "connectors" | "project">>({ agentic: null, engine: null, workflows: null, day: null, quotas: null, convProjects: null });
  const [projects, setProjects] = useState<ProjectLite[] | null>(null);
  const convs = useRef(snap.convProjects ?? null);
  // Rattachements reçus en direct (`conversation.project_bound`).
  const bound = useRef<Record<string, string>>({});
  convs.current = snap.convProjects ?? null;
  // Connecteurs : ceux que l'application tient déjà à jour (événements de pause compris). Les relire
  // ici toutes les 8 s relancerait les sondes de santé des CLI à chaque fois.
  const connectors = useMemo(() => parseConnectors({ connectors: connectorList }), [connectorList]);
  const [now, setNow] = useState(() => Date.now());
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // Une réponse commencée avant l'ouverture, ou pendant une coupure, n'a laissé aucun événement :
    // on oublie les discussions suivies et on relit les conversations récentes.
    // Fins observées pendant la relecture : une réponse ou un tour déjà terminé n'est pas rejoué.
    let ended: Set<string> | null = null;
    // Runs dont un événement direct est arrivé pendant la relecture des actions en cours : il prime.
    let moved: Set<string> | null = null;
    // Sous-tâches (ou runs, `run\n`) finies pendant la relecture : l'instantané ne les rouvre pas.
    let gone: Set<string> | null = null;
    // Relectures numérotées : la réponse d'une relecture dépassée par une reconnexion n'est pas rejouée.
    let hydrations = 0;
    const hydrate = async (): Promise<void> => {
      const seq = ++hydrations;
      const seen = new Set<string>();
      ended = seen;
      const runs = new Set<string>();
      moved = runs;
      const ends = new Set<string>();
      gone = ends;
      dispatch({ type: "bureau.reset" });
      dispatchAct({ type: "bureau.reset" });
      dispatchIntern({ type: "bureau.reset" });
      dispatchSig({ type: "bureau.reset" });
      // Outils et attentes commencés avant l'ouverture, ou pendant une coupure (instantané du serveur).
      const snapshot = await api.bureau.actions().catch(() => null);
      for (const { event, at } of seq === hydrations ? parseBureauActions(snapshot, Date.now()) : []) {
        if (!runs.has((event as { runId: string }).runId)) { dispatchAct({ type: "bureau.replay", event, at }); dispatchSig(event); }
      }
      const tasks = seq === hydrations ? parseBureauActions({ events: (snapshot as { tasks?: unknown } | null)?.tasks }, Date.now()) : [];
      for (const { event, at } of tasks) {
        const { runId, toolUseId } = event as { runId: string; toolUseId?: string };
        if (!ends.has(`${runId}\n`) && !ends.has(`${runId}\n${toolUseId}`)) dispatchIntern({ type: "bureau.replay", event, at });
      }
      if (moved === runs) moved = null;
      if (gone === ends) gone = null;
      const ids = recentConversations(await api.listConversations("active").catch(() => null), Date.now());
      for (const id of ids) {
        for (const e of liveMessages(await api.conversation(id).catch(() => null))) {
          const m = (e as { message: { id: string; conversation_id: string } }).message;
          if (!seen.has(m.id) && !seen.has(m.conversation_id)) { dispatch(e); dispatchAct(e); }
        }
      }
      if (ended === seen) ended = null;
      setNow(Date.now());
    };
    void hydrate();
    const offEvent = onServerEvent((e) => {
      if (ended && e.type === "message.done") ended.add(e.messageId);
      if (ended && (e.type === "turn.complete" || e.type === "discussion.stopped")) ended.add(e.conversationId);
      const run = moved && movesAction(e);
      if (moved && run) moved.add(run);
      const end = gone && internEnds(e);
      if (gone && end) gone.add(end);
      dispatch(e);
      dispatchAct(e);
      dispatchIntern(e);
      dispatchSig(e);
      setNow(Date.now());
    });
    const offReconnect = onServerReconnect(() => void hydrate());
    return () => { offEvent(); offReconnect(); };
  }, []);
  useEffect(() => {
    let alive = true;
    // Lectures numérotées : une lecture plus ancienne, finie après une plus récente, n'écrase rien.
    let started = 0;
    let shown = 0;
    const load = async (): Promise<void> => {
      const seq = ++started;
      const asked = Date.now();
      const [agentic, engine, workflows, day, convProjects, projectList] = await Promise.all([
        // Seuls les runs actifs comptent : filtrés côté serveur, aucun n'est caché par l'historique.
        Promise.all([settle(api.bureau.agenticRuns("running"), parseAgentic), settle(api.bureau.agenticRuns("needs_confirm"), parseAgentic)])
          .then(([a, b]) => (a && b ? [...a, ...b] : null)),
        settle(api.bureau.engineRuns(), parseEngine), settle(api.bureau.workflows(), parseWorkflows), settle(api.day(), parseDay),
        // Projet des discussions (conversation rattachée) et projets proposés au choix.
        settle(api.listConversations("active"), parseConvProjects), settle(api.listProjects(), parseProjects),
      ]);
      // Une mission qui vérifie ou livre garde l'IA de son run agentique, même terminé.
      const linkedRuns = [];
      for (const id of missingRuns(engine, agentic)) linkedRuns.push(await settle(api.bureau.agenticRun(id), parseAgenticOne));
      if (!alive || seq < shown) return;
      shown = seq;
      const runs = agentic ? [...agentic, ...linkedRuns.filter((r): r is NonNullable<typeof r> => r !== null)] : null;
      // Une lecture qui échoue garde la dernière valeur connue de sa source.
      setSnap((s) => ({
        ...s, agentic: runs ?? s.agentic, engine: engine ?? s.engine,
        // Rattachements gardés : une conversation archivée pendant une réponse reste dans son projet.
        workflows: workflows ?? s.workflows, day: day ?? s.day, convProjects: mergeConvProjects(s.convProjects ?? null, convProjects, bound.current),
      }));
      if (projectList) setProjects(projectList);
      if (runs && engine && workflows && day) setPolledAt(asked);
      setNow(Date.now());
    };
    const loadQuotas = async (): Promise<void> => {
      const quotas = await settle(api.usageQuotas(), parseQuotas);
      if (!alive) return;
      if (!quotas) return;
      setSnap((s) => ({ ...s, quotas }));
      // Un relevé frais remplace les mises à jour reçues avant lui.
      dispatch({ type: "bureau.quotas" });
    };
    // Une lecture lente ne se superpose pas à la suivante : les demandes arrivées pendant sont fondues en une.
    // Une lecture coûte cinq requêtes et plus : au plus une toutes les 8 s, le rythme de relecture d'avant le temps réel.
    const refresh = coalesce(load, BUREAU_GAP_MS);
    const refreshQuotas = coalesce(loadQuotas);
    // Lecture d'ouverture hors regroupement : le premier événement qui suit est relu sans attendre l'écart.
    void load();
    void loadQuotas();
    const t1 = setInterval(refresh, REFRESH_MS);
    const t2 = setInterval(refreshQuotas, QUOTAS_MS);
    // Run, mission, workflow ou demande à valider changé côté serveur : relu sans attendre. Conversation
    // rattachée à un projet : appliqué aussitôt ; réponse dans une conversation pas encore lue : relue.
    const offEvent = onServerEvent((e) => {
      const topic = liveTopic(e);
      if (topic === "tasks" || topic === "to_validate" || unknownConversation(convs.current, e)) refresh();
      // Gardé aussi pour les relectures à venir (une réponse partie avant l'événement ne l'efface pas).
      if (e.type === "conversation.project_bound") { bound.current[e.conversationId] = e.projectId; setSnap((s) => ({ ...s, convProjects: bindConvProject(s.convProjects ?? null, e) })); }
    });
    const offReconnect = onServerReconnect(refresh);
    return () => { alive = false; clearInterval(t1); clearInterval(t2); offEvent(); offReconnect(); refresh.stop(); refreshQuotas.stop(); };
  }, [tick]);
  // Bulle en attente de son tour (1,5 s par IA), ou action bientôt périmée : on revient à l'heure.
  useEffect(() => {
    const at = Date.now();
    const waits = [nextChange(acts, at), nextStale(acts, at), nextFx(sig, at)].filter((d): d is number => d !== null);
    if (!waits.length) return;
    const wait = Math.min(...waits);
    const t = setTimeout(() => setNow(Date.now()), wait + 10);
    return () => clearTimeout(t);
  }, [acts, sig, now]);
  const project = activeProject(chosen, projects);
  // Filtre sur les données déjà lues : changer de projet ne relit rien.
  const view = useMemo(() => deriveBureau({ ...snap, connectors, live, now, project }), [snap, connectors, live, now, project]);
  useEffect(() => dispatchSig({ type: "bureau.view", agents: view.agents }), [view]);
  // Vue d'un projet : seule une action née d'un run de ce projet (ou du run qu'il pilote), ou d'une réponse
  // dans une de ses conversations, s'y montre.
  const runsOf = useMemo(() => {
    const msgs = project === null ? [] : projectMessages(live.msgConv, snap.convProjects, project);
    return new Map(view.agents.map((a) => [a.key, [...taskRuns(a.tasks, snap.engine), ...msgs]]));
  }, [view, snap.engine, snap.convProjects, live.msgConv, project]);
  const inView = (key: string, run: string, parent: string | undefined): boolean => project === null || runIn(run, parent, runsOf.get(key) ?? []);
  // Bulles : au rythme de 1,5 s par IA ; « Qui fait quoi » : l'action réelle, tout de suite. Action d'un autre
  // projet : on se replie sur la plus récente de ce projet.
  const shown = (of: typeof currentAction): Map<string, LiveAction> => new Map(view.agents.flatMap((a) => {
    const keep = (x: LiveAction): boolean => inView(a.key, x.run, x.parent);
    const raw = of(acts, a.key, now);
    const act = shownAction(raw === null || keep(raw) ? raw : latestAction(acts, a.key, now, keep), { status: a.status, waitingRuns: waitingRuns(a.tasks, snap.engine) }, polledAt);
    return act && keep(act) ? [[a.key, act] as const] : [];
  }));
  const actions = useMemo(() => shown(currentAction), [view, acts, now, polledAt, snap.engine, runsOf]);
  const doingNow = useMemo(() => shown(latestAction), [view, acts, now, polledAt, snap.engine, runsOf]);
  const shownInterns = useMemo(() => (project === null ? interns
    : Object.fromEntries(Object.entries(interns).filter(([key, i]) => inView(i.agent, key.split("\n")[0], i.parent)))), [interns, runsOf, project]);
  const signals = useMemo(() => new Map(view.agents.map((a) => [a.key, agentSignals(a, doingNow.get(a.key), sig, snap, now)])), [view, doingNow, sig, snap, now]);
  // Arrêt par le garde-fou montré : retenu au-delà de la fin du run (la relecture ne le montre plus).
  useEffect(() => {
    for (const a of view.agents) { const h = signals.get(a.key)?.halted ?? []; if (h.length && !sig.stopped[a.key]) dispatchSig({ type: "bureau.stopped", key: a.key, tasks: h }); }
  }, [signals]);
  return { view, reload: () => setTick((n) => n + 1), actions, doingNow, interns: shownInterns, signals, projects, project };
}

function PixelSvg({ grid, w, h }: { grid: Grid; w: number; h: number }): React.ReactElement {
  const rects = useMemo(() => runs(grid), [grid]);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} shapeRendering="crispEdges" aria-hidden="true">
      {rects.map((r) => <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={r.fill} />)}
    </svg>
  );
}

interface FaceProps {
  look: LookKey | null;
  connectorId: string;
}

/** Portrait pixel du personnage ; logo de l'IA si elle n'en a pas. */
function Face({ look, connectorId }: FaceProps): React.ReactElement {
  if (!look) return <AIAvatar id={connectorId} />;
  return <span className="v2-av" style={{ "--ai": LOOKS[look].color } as CSSProperties}><PixelSvg grid={portrait(look)} w={14} h={15} /></span>;
}

// ── Scène ────────────────────────────────────────────────────────────────

interface SceneProps {
  view: BureauView;
  actions: Map<string, LiveAction>;
  interns: Interns;
  signals: Map<string, AgentSignals>;
  avatar: UserAvatar;
  night: boolean;
  season: SceneConfig["season"];
  frozen: boolean;
  selected: string | null;
  onSelect: (key: string) => void;
  onChef: () => void;
  /** Projet choisi (`null` : tous) ; noms des projets connus. */
  project: string | null;
  projectNames: ReadonlyMap<string, string>;
}

const makeLayer: MakeLayer = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return { ctx: c.getContext("2d") as CanvasRenderingContext2D, image: c };
};

function sceneLabel(a: AgentView): string {
  return `${a.name}, ${PLACE_LABEL[a.place]} : ${a.line}`;
}

/** Projets d'une IA d'après ses travaux réels, dans l'ordre. */
const projectsOf = (a: AgentView): string[] => [...new Set(a.tasks.flatMap((t) => t.projects ?? []))];
/** Nom d'un projet ; inconnu s'il n'est pas (ou plus) dans la liste des projets actifs. */
const projectName = (names: ReadonlyMap<string, string>, id: string): string => names.get(id) ?? "projet inconnu";
/**
 * Plaque à côté du nom : en vue « Tous », le premier projet de l'IA (« +n » pour les autres) ; sinon « au repos »
 * pour une IA sans travail ni action (D4 ; sans bulle, point de contrôle 1) ; rien sinon.
 */
const plaque = (a: AgentView, names: ReadonlyMap<string, string>, all: boolean, acting: boolean): string | null => {
  const ids = all ? projectsOf(a) : [];
  if (ids.length) return `${projectName(names, ids[0])}${ids.length > 1 ? ` +${ids.length - 1}` : ""}`;
  return a.status === "idle" && !acting ? "au repos" : null;
};

const subtasksText = (n: number): string => `${n} sous-tâche${n > 1 ? "s" : ""} en cours`;
/** Bulle d'un stagiaire : verbe fixe de la liste fermée, jamais le texte de la sous-tâche. */
const INTERN_BUBBLE: BubbleContent = { text: VERBS.travaille[0], icon: VERBS.travaille[2] };

const WAIT_VERBS = new Set(["feuvert", "question"]);
const sceneWait = (a: AgentView, act: LiveAction | undefined): boolean => (act ? WAIT_VERBS.has(act.verb) : a.status === "waiting");
/** Garde-fou dit en clair (bulle, liste, description de la scène) : le glyphe seul ne suffit pas. */
const guardText = (sg: AgentSignals | undefined): string | null => (sg?.glyph === "arret" ? "garde-fou : travail arrêté" : sg?.glyph === "freine" ? "garde-fou : travail freiné" : null);
/**
 * Une attente d'accord passe avant tout ; puis « livré », le garde-fou, l'action en cours, l'état relu.
 * Au repos, une IA est au repos (spec 023 §A.3, ligne 15) : sans tâche suivie ni action, pas de bulle.
 */
const sceneContent = (a: AgentView, act: LiveAction | undefined, sg: AgentSignals | undefined): BubbleContent | null =>
  (!sceneWait(a, act) && sg?.cheer != null ? { text: "livré", icon: "livrer" }
    : !sceneWait(a, act) && guardText(sg) ? { text: guardText(sg) as string, icon: null }
      : act ? { text: actionText(act), icon: actionIcon(act) } : a.status === "idle" ? null : { text: a.bubble, icon: null });

/** Bulle d'un personnage : fondu, « … » animé et attente après une action (`live` : action en cours). */
function SceneBubble({ content, live, wait, instant, bubRef, onLayout }: {
  content: BubbleContent | null; live: boolean; wait: boolean; instant: boolean; bubRef: (el: HTMLElement | null) => void; onLayout: () => void;
}): React.ReactElement {
  const [b, setB] = useState(HIDDEN_BUBBLE);
  const wasLive = useRef(false);
  useEffect(() => {
    // Fin d'une action : elle s'attarde 1,2 s et s'efface avant l'état relu.
    setB((cur) => bubbleTo(cur, content, { instant, after: wasLive.current && !live }));
    wasLive.current = live;
  }, [content?.text, content?.icon, live, instant]);
  const busy = !instant && bubbleBusy(b);
  useEffect(() => {
    if (!busy) return;
    let raf = 0, last = performance.now();
    const tick = (now: number): void => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setB((cur) => stepBubble(cur, dt));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [busy]);
  const text = bubbleText(b, instant);
  const hidden = b.state === "hidden";
  useLayoutEffect(onLayout, [text, hidden, b.content?.icon]);
  const icon = b.content?.icon ? ICONS[b.content.icon] : null;
  const shownWait = !!content && b.content?.text === content.text && wait;
  return (
    <span ref={bubRef} className={`v2-obub${shownWait ? " v2-obub--wait" : ""}`} hidden={hidden} style={{ opacity: b.alpha }} aria-hidden="true">
      {icon && <span className="v2-obub__ic"><PixelSvg grid={icon} w={9} h={9} /></span>}
      {text}
    </span>
  );
}

function OfficeScene(props: SceneProps): React.ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef(new Map<string, { tag: HTMLElement | null; bub: HTMLElement | null }>());
  const motions = useRef(new Map<LookKey, Motion>());
  const prevPlaces = useRef(new Map<LookKey, { place: Place; spot: Spot }>());
  const cache = useRef<SceneCache | null>(null);
  // `floor` : bas des bulles, au-dessus de l'écran du poste ou de la tête (point de contrôle 1).
  const anchors = useRef(new Map<string, { x: number; y: number; floor: number }>());
  const latest = useRef(props);
  latest.current = props;
  const onScene = props.view.agents.filter((a) => a.look !== null);
  // Stagiaires : sur la chaise d'un poste dont l'IA n'est pas à son bureau ; au-delà, « +n ». Apparition immédiate.
  const seats = useRef(new Map<string, number>());
  const atDesk = new Set(onScene.map((a) => (a.place === "desk" ? deskSpot(a.look as LookKey).desk : undefined)));
  const looks = new Map(onScene.map((a) => [a.key, a.look as LookKey]));
  const seated = seatInterns(Object.values(props.interns).filter((i) => looks.has(i.agent)), DESKS.map((_, d) => d).filter((d) => !atDesk.has(d)), seats.current);
  seats.current = seated.seats;
  const interns = [...seated.seats].map(([key, d]) => {
    const agent = (props.interns[key] as { agent: string }).agent;
    return { key, agent, x: DESKS[d][0] + 21 + (d % 2 ? 6 : -4), y: DESKS[d][1] + 24, color: LOOKS[looks.get(agent) as LookKey].color };
  });
  const internsAt = useRef(interns);
  const more = useRef<HTMLSpanElement>(null);
  internsAt.current = interns;
  const counts = subtasks(props.interns);

  // Places : recalculées à chaque nouvel état ; un changement de place lance la marche,
  // sauf au changement de projet : la vue change d'un coup, sans marche.
  const shownProject = useRef(props.project);
  useEffect(() => {
    const jump = shownProject.current !== latest.current.project;
    shownProject.current = latest.current.project;
    const list = onScene.map((a) => ({ key: a.look as LookKey, place: a.place }));
    const spots = assignSpots(list, prevPlaces.current);
    const t = performance.now();
    const next = new Map<LookKey, Motion>();
    const places = new Map<LookKey, { place: Place; spot: Spot }>();
    for (const { key, place } of list) {
      const spot = spots.get(key) as Spot;
      next.set(key, moveTo(motions.current.get(key), spot, t, !latest.current.frozen && !jump));
      places.set(key, { place, spot });
    }
    motions.current = next;
    prevPlaces.current = places;
  });

  // Boucle unique : une image à chaque changement d'état, puis 30 images/s en marche, 12 pour ce qui
  // bouge de soi-même (frappe, vapeur du café, guirlande de Noël), 0 sinon. Rien onglet caché (reprise
  // au retour), en vue liste (scène démontée), en pause ou en mouvement réduit.
  const kick = useRef<() => void>(() => {});
  useEffect(() => kick.current());
  useEffect(() => {
    const cv = canvas.current as HTMLCanvasElement;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let last = -Infinity;
    let dirty = true;
    let walked = false;
    const frame = (now: number): void => {
      raf = 0;
      if (document.hidden) return;
      const p = latest.current;
      const t = p.frozen ? null : now;
      const walking = t !== null && [...motions.current.values()].some((m) => isWalking(m, t));
      const sigs = [...p.signals.values()];
      const lively = p.season === "noel" || p.view.agents.some((a) => a.status === "cooldown") || sigs.some(animated);
      // Confettis : 30 images/s, comme une marche.
      const fps = sceneFps(p.frozen, walking || sigs.some((g) => g.cheer !== null), lively);
      // Fin de marche : l'image d'arrivée est dessinée même si plus rien ne bouge ensuite.
      if (walked && !walking) dirty = true;
      walked = walking;
      if (dirty || (fps > 0 && now - last >= 1000 / fps - 4)) {
        dirty = false;
        last = now;
        // Écran dense : échelle entière, chaque pixel de la scène reste net.
        const k = pixelScale(window.devicePixelRatio);
        if (cv.width !== SCENE_W * k) { cv.width = SCENE_W * k; cv.height = SCENE_H * k; cache.current = null; }
        ctx.setTransform(k, 0, 0, k, 0, 0);
        draw.current(ctx, p, t);
      }
      if (fps > 0) raf = requestAnimationFrame(frame);
    };
    const onVisible = (): void => { if (!document.hidden) kick.current(); };
    kick.current = () => { dirty = true; if (!raf) frame(performance.now()); };
    // Changement de densité (autre écran, zoom) même boucle arrêtée : l'échelle suit aussitôt.
    let dpr: MediaQueryList | null = null;
    const onDpr = (): void => { watchDpr(); kick.current(); };
    const watchDpr = (): void => {
      dpr?.removeEventListener("change", onDpr);
      dpr = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dpr.addEventListener("change", onDpr);
    };
    watchDpr();
    document.addEventListener("visibilitychange", onVisible);
    kick.current();
    return () => { cancelAnimationFrame(raf); kick.current = () => {}; document.removeEventListener("visibilitychange", onVisible); dpr?.removeEventListener("change", onDpr); };
  }, []);

  const render = (ctx: CanvasRenderingContext2D, p: SceneProps, t: number | null): void => {
    const agents: DrawAgent[] = [];
    const occupied: number[] = [];
    const screens: SceneConfig["screens"] = [null, null, null, null, null, null];
    const meetSouth: number[] = [];
    const place = (key: string, x: number, y: number, below: number, floor = y): void => {
      const el = tags.current.get(key);
      if (!el) return;
      if (el.tag) Object.assign(el.tag.style, pct(x + 8, y + below));
      anchors.current.set(key, { x: x + 8, y: y - 1, floor: floor - 1 });
    };
    for (const a of p.view.agents) {
      const look = a.look;
      const m = look ? motions.current.get(look) : undefined;
      if (!look || !m) continue;
      const sg = p.signals.get(a.key);
      // Frappe seulement pendant une écriture ou une commande réelle.
      const pose = poseAt(m, sg?.screen === "frappe", t);
      const s = m.spot;
      if (!pose.walking && s.desk !== undefined) {
        occupied.push(s.desk);
        screens[s.desk] = sg?.screen ?? null;
      }
      if (!pose.walking && s.south !== undefined) meetSouth.push(s.south);
      const box = spriteBox(s, pose);
      agents.push({
        id: a.key, color: LOOKS[look].color, sprite: (po, fr) => person(look, po, fr),
        x: pose.x, y: pose.y, pose: pose.pose, frame: pose.frame, h: box.h,
        chairBack: pose.seated && pose.pose === "back", mug: !pose.walking && s.mug === true, hourglass: !pose.walking && s.hourglass === true,
        selected: p.selected === a.key, dim: a.status === "unknown",
        breathe: !pose.walking && !!sg?.screen, glyph: sg?.glyph ?? undefined, cheer: sg?.cheer != null ? Date.now() - sg.cheer : undefined,
      });
      place(a.key, pose.x, pose.y, box.below, bubbleFloor(s, pose));
    }
    const chef = poseAt({ spot: CHEF_SPOT, path: null, start: 0 }, false, null);
    agents.push({
      id: `vous:${JSON.stringify(p.avatar)}`, color: YOU_COLOR, sprite: (po, fr) => avatarFigure(p.avatar, po, fr), x: chef.x, y: chef.y, pose: chef.pose, frame: chef.frame,
      h: spriteBox(CHEF_SPOT, chef).h, chairBack: false, mug: false, hourglass: false, selected: false, dim: false,
    });
    place("vous", chef.x, chef.y, spriteBox(CHEF_SPOT, chef).below);
    for (const k of anchors.current.keys()) if (k.startsWith("intern:")) anchors.current.delete(k);
    for (const i of internsAt.current) anchors.current.set(`intern:${i.key}`, { x: i.x + 5, y: i.y - 1, floor: i.y - 1 });
    layoutBubbles();
    drawScene(ctx, { night: p.night, season: p.season, screens, occupied, meetSouth, agents, interns: internsAt.current }, t, cache.current ??= sceneCache(makeLayer));
  };
  const draw = useRef(render);
  draw.current = render;

  // Bulles : au-dessus de leur personnage, bornées dans la scène, sans chevauchement.
  const layoutBubbles = (): void => {
    const items: Array<{ el: HTMLElement; r: Rect; intern: boolean }> = [];
    // Personnages, plaques et « +n » : une bulle de stagiaire ne les couvre pas.
    const taken: Rect[] = [];
    const sceneRect = (el: HTMLElement, cx: boolean, cy: boolean): Rect | null => {
      const box = el.offsetParent as HTMLElement | null;
      if (!box) return null;
      const k = SCENE_W / Math.max(1, box.offsetWidth), w = el.offsetWidth * k, h = el.offsetHeight * k;
      return { x: el.offsetLeft * k - (cx ? w / 2 : 0), y: el.offsetTop * k - (cy ? h / 2 : 0), w, h };
    };
    for (const el of [more.current, ...[...tags.current.values()].map((t) => t.tag)]) {
      const r = el && sceneRect(el, true, el === more.current);
      if (r) taken.push(r);
    }
    for (const [key, at] of anchors.current) {
      const intern = key.startsWith("intern:");
      if (!intern) taken.push({ x: at.x - 8, y: at.y + 1, w: 16, h: 24 });
      const el = tags.current.get(key)?.bub;
      const box = el?.offsetParent as HTMLElement | null | undefined;
      if (!el || !box || el.hidden) continue;
      const k = SCENE_W / Math.max(1, box.offsetWidth);
      const w = el.offsetWidth * k, h = el.offsetHeight * k;
      items.push({ el, r: clampRect({ x: at.x - w / 2, y: at.floor - h * 1.33, w, h }, SCENE_W, SCENE_H), intern });
    }
    const main = items.filter((i) => !i.intern);
    const lifts = resolveBubbleOverlaps(main.map((i) => i.r));
    main.forEach(({ el, r }, i) => { Object.assign(el.style, pct(r.x, r.y - lifts[i])); taken.push({ ...r, y: r.y - lifts[i] }); });
    // Plaques à côté des noms : elles cèdent à une bulle, au nom d'une autre IA ou à une plaque déjà posée
    // (le projet reste dit dans la liste et le nom accessible).
    const labels = canvas.current?.parentElement;
    const shown = [...main.map(({ el }) => el), ...(labels?.querySelectorAll<HTMLElement>(".v2-otag") ?? [])].map((el) => el.getBoundingClientRect());
    for (const pl of labels?.querySelectorAll<HTMLElement>(".v2-oproj") ?? []) {
      const r = pl.getBoundingClientRect();
      const hit = shown.some((b) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top);
      pl.style.visibility = hit ? "hidden" : "";
      if (!hit) shown.push(r);
    }
    // Stagiaires : leur bulle cède toujours (masquée si elle touche une autre bulle ou un personnage), sans rien pousser.
    for (const { el, r } of items.filter((i) => i.intern)) {
      const free = !taken.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);
      Object.assign(el.style, pct(r.x, r.y), { visibility: free ? "" : "hidden" });
      if (free) taken.push(r);
    }
  };

  const onClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * SCENE_W, y = ((e.clientY - r.top) / r.height) * SCENE_H;
    const hit = onScene.find((a) => {
      const m = motions.current.get(a.look as LookKey);
      return m !== undefined && x >= m.spot.x - 4 && x <= m.spot.x + 20 && y >= m.spot.y - 2 && y <= m.spot.y + 26;
    });
    if (hit) props.onSelect(hit.key);
    else if (x >= CHEF_SPOT.x - 4 && x <= CHEF_SPOT.x + 20 && y >= CHEF_SPOT.y && y <= CHEF_SPOT.y + 24) props.onChef();
  };

  const ref = (key: string, part: "tag" | "bub") => (el: HTMLElement | null): void => {
    const cur = tags.current.get(key) ?? { tag: null, bub: null };
    cur[part] = el;
    // Stagiaire parti (identifiants jamais réutilisés) : son entrée part aussi.
    if (cur.tag || cur.bub) tags.current.set(key, cur);
    else tags.current.delete(key);
  };
  const desc = `Plan du bureau. ${onScene.map((a) => [sceneLabel(a), counts.has(a.key) ? subtasksText(counts.get(a.key) as number) : null, guardText(props.signals.get(a.key))].filter(Boolean).join(", ")).join(". ")}.`;
  return (
    <div className="v2-office" data-frozen={props.frozen}>
      <canvas ref={canvas} width={SCENE_W} height={SCENE_H} role="img" aria-label={desc} onClick={onClick} />
      <div className="v2-office__labels">
        {onScene.map((a) => (
          <span key={a.key}>
            <SceneBubble
              content={sceneContent(a, props.actions.get(a.key), props.signals.get(a.key))}
              live={props.actions.has(a.key) || props.signals.get(a.key)?.cheer != null || guardText(props.signals.get(a.key)) !== null}
              wait={sceneWait(a, props.actions.get(a.key))}
              instant={props.frozen}
              bubRef={ref(a.key, "bub")}
              onLayout={layoutBubbles}
            />
            <span ref={ref(a.key, "tag")} className="v2-otag-at" style={{ "--ai": LOOKS[a.look as LookKey].color } as CSSProperties}>
              <button
                type="button"
                className="v2-otag"
                aria-pressed={props.selected === a.key}
                aria-label={sceneLabel(a) + (props.project === null && projectsOf(a).length ? `, projet ${projectsOf(a).map((id) => projectName(props.projectNames, id)).join(", ")}` : "")}
                data-agent={a.key}
                data-status={a.status}
                onClick={() => props.onSelect(a.key)}
              >
                {a.name}
              </button>
              {plaque(a, props.projectNames, props.project === null, props.actions.has(a.key)) && <span className="v2-oproj" aria-hidden="true">{plaque(a, props.projectNames, props.project === null, props.actions.has(a.key))}</span>}
            </span>
          </span>
        ))}
        {interns.map((i) => (
          <span key={`intern:${i.key}`} data-intern={i.agent}>
            <SceneBubble content={INTERN_BUBBLE} live wait={false} instant={props.frozen} bubRef={ref(`intern:${i.key}`, "bub")} onLayout={layoutBubbles} />
          </span>
        ))}
        {seated.more > 0 && <span ref={more} className="v2-obub v2-obub--more" style={pct(320, 348)}>+{seated.more} sous-tâche{seated.more > 1 ? "s" : ""}</span>}
        <span ref={ref("vous", "tag")} className="v2-otag-at">
          <button type="button" className="v2-otag v2-otag--you" onClick={props.onChef} aria-label="Vous, à votre bureau : modifier mon avatar">Vous</button>
        </span>
      </div>
    </div>
  );
}

// ── Liste « Qui fait quoi » ──────────────────────────────────────────────

interface TaskBlockProps {
  task: Task;
  /** Vue « Tous » : noms des projets, pour dire celui du travail ; `null` dans la vue d'un projet. */
  projectNames: ReadonlyMap<string, string> | null;
  onOpen: (t: DayTarget) => void;
  onCancelled: () => void;
}

function TaskBlock({ task, projectNames, onOpen, onCancelled }: TaskBlockProps): React.ReactElement {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async (): Promise<void> => {
    const r = await api.bureau.cancelWorkflow(task.cancelId as string).catch(() => ({ ok: false, error: "réseau" }));
    setConfirm(false);
    if (r.ok) onCancelled();
    else setError("L'arrêt n'a pas abouti. Réessayez depuis l'écran du travail.");
  };
  return (
    <div className="v2-focus">
      <h3>{task.title}</h3>
      {task.steps.length > 0 && (
        <ol className="v2-steps">
          {task.steps.map((s, i) => {
            const Icon = s.state === "done" ? CircleCheck : s.state === "now" ? CircleDot : Circle;
            return <li key={i} className={`v2-steps__${s.state}`}><Icon aria-hidden="true" />{s.label}</li>;
          })}
        </ol>
      )}
      <div className="v2-focus__meta">
        <span>{task.status.charAt(0).toUpperCase() + task.status.slice(1)}</span>
        {projectNames && task.projects?.length ? <span>{task.projects.length > 1 ? "Projets" : "Projet"} {task.projects.map((id) => projectName(projectNames, id)).join(", ")}</span> : null}
        {task.detail && <span>{task.detail}</span>}
        {task.costUsd !== null && <span>Coût de la tâche <b className="num">{formatUsd(task.costUsd)}</b>{task.costEstimated && " (estimé)"}</span>}
      </div>
      <div className="v2-focus__btns">
        {task.target && <button type="button" className="v2-btn" onClick={() => onOpen(task.target as DayTarget)}><ExternalLink aria-hidden="true" />Ouvrir le travail</button>}
        {task.cancelId && !confirm && <button type="button" className="v2-btn v2-btn--danger" onClick={() => setConfirm(true)}><Square aria-hidden="true" />Arrêter</button>}
        {confirm && (
          <span className="v2-focus__confirm" role="group" aria-label="Confirmer l'arrêt">
            <span>Arrêter ce travail ?</span>
            <button type="button" className="v2-btn v2-btn--danger" onClick={() => void stop()}>Oui, arrêter</button>
            <button type="button" className="v2-btn" onClick={() => setConfirm(false)}>Annuler</button>
          </span>
        )}
      </div>
      {error && <p className="v2-focus__err" role="alert">{error}</p>}
    </div>
  );
}

interface RosterProps {
  view: BureauView;
  projectNames: ReadonlyMap<string, string> | null;
  /** Vue d'un projet : son nom ; `null` dans « Tous ». */
  projectLabel: string | null;
  onAllProjects: () => void;
  actions: Map<string, LiveAction>;
  subtasks: Map<string, number>;
  signals: Map<string, AgentSignals>;
  selected: string | null;
  onSelect: (key: string) => void;
  onOpen: (t: DayTarget) => void;
  onInbox: () => void;
  onChanged: () => void;
}

const superseded = (a: AgentView, act: LiveAction | undefined): boolean => !!act && (a.status === "idle" || a.status === "cooldown" || (a.status === "waiting" && !WAIT_VERBS.has(act.verb)));
const rosterAction = (act: LiveAction): string => `En ce moment : ${act.verb === "reflechit" ? "réfléchit" : actionText(act)}`;

function waitingText(n: number): string {
  return n === 0 ? "personne ne vous attend" : `${n} vous attend${n > 1 ? "ent" : ""}`;
}

function Roster(props: RosterProps): React.ReactElement {
  const { view } = props;
  const waiting = view.agents.filter((a) => a.status === "waiting").length;
  const label = props.projectLabel;
  // « Rien en cours » seulement si c'est établi : travaux lus, aucune tâche, toutes les IA connues au repos.
  const nothing = view.tasksKnown && view.unattributed.length === 0 && view.agents.length > 0 && view.agents.every((a) => a.status === "idle" && a.tasks.length === 0);
  const elsewhere = view.waitingElsewhere;
  return (
    <aside className="v2-roster" aria-labelledby="v2-roster-h">
      <div className="v2-roster__head">
        <h2 id="v2-roster-h">Qui fait quoi</h2>
        {label === null && <span>{waitingText(waiting)}</span>}
      </div>
      {label !== null && (
        <p className="v2-roster__note v2-roster__scope">
          <b>{nothing ? `Rien en cours dans ${label}.` : `Vue du projet ${label} :`}</b>{" "}
          {nothing ? "Les IA connectées y sont au repos." : "seules les IA qui y travaillent sont à l'œuvre."}{" "}
          {view.waitingHere === 0 ? "Personne ne vous y attend" : `${view.waitingHere} demande${view.waitingHere > 1 ? "s attendent" : " attend"} votre accord ici`}
          {elsewhere > 0 && ` ; ${elsewhere} demande${elsewhere > 1 ? "s attendent" : " attend"} votre accord hors de ce projet`}.{" "}
          <button type="button" className="v2-link" onClick={props.onAllProjects}>Voir tous les projets</button>
        </p>
      )}
      {view.agents.length === 0 && <p className="v2-roster__empty">{view.known ? "Aucune IA connectée pour le moment." : "Lecture de l'état des IA…"}</p>}
      {view.agents.map((a) => {
        const open = props.selected === a.key;
        return (
          <div key={a.key} className="v2-rrow-wrap">
            <button
              type="button"
              className={`v2-rrow v2-rrow--${a.status}`}
              aria-expanded={open}
              data-agent={a.key}
              onClick={() => props.onSelect(a.key)}
            >
              <span className="v2-rrow__av"><Face look={a.look} connectorId={a.connectorId} /></span>
              <span className="v2-rrow__txt">
                <b>{a.name}<span>{PLACE_LABEL[a.place]}{props.projectNames && projectsOf(a).length > 0 && ` · ${projectsOf(a).map((id) => projectName(props.projectNames as ReadonlyMap<string, string>, id)).join(", ")}`}</span></b>
                {/* La ligne relue (« Aucune tâche suivie… », pause, attente reprise) ne contredit pas l'action en cours (point de contrôle 1). */}
                {!superseded(a, props.actions.get(a.key)) && <span className="v2-rrow__line">{a.line}</span>}
                {props.actions.has(a.key) && <span className="v2-rrow__now">{rosterAction(props.actions.get(a.key) as LiveAction)}</span>}
                {props.subtasks.has(a.key) && <span className="v2-rrow__now">{subtasksText(props.subtasks.get(a.key) as number)}</span>}
                {guardText(props.signals.get(a.key)) && <span className="v2-rrow__now">{(guardText(props.signals.get(a.key)) as string).replace("g", "G")}</span>}
              </span>
            </button>
            {open && a.tasks.map((t) => <TaskBlock key={t.id} task={t} projectNames={props.projectNames} onOpen={props.onOpen} onCancelled={props.onChanged} />)}
            {open && a.tasks.length === 0 && <p className="v2-focus v2-focus__none">Aucune tâche en cours.</p>}
            {a.status === "waiting" && <button type="button" className="v2-link v2-rrow__inbox" onClick={props.onInbox}>Voir dans À valider</button>}
          </div>
        );
      })}
      {(view.unattributed.length > 0 || view.pendingOther > 0) && (
        <div className="v2-roster__group">
          <h3>Sans IA identifiée</h3>
          {view.unattributed.map((t) => {
            const open = props.selected === t.id;
            return (
              <div key={t.id} className="v2-rrow-wrap">
                <button type="button" className="v2-rrow v2-rrow--task" aria-expanded={open} onClick={() => props.onSelect(t.id)}>
                  <span className="v2-rrow__txt"><b>{t.title}<span>{t.status}</span></b></span>
                </button>
                {open && <TaskBlock task={t} projectNames={props.projectNames} onOpen={props.onOpen} onCancelled={props.onChanged} />}
              </div>
            );
          })}
          {view.pendingOther > 0 && (
            <p className="v2-roster__note">
              {view.pendingOther} demande{view.pendingOther > 1 ? "s" : ""} à valider sans IA identifiée.{" "}
              <button type="button" className="v2-link" onClick={props.onInbox}>Voir dans À valider</button>
            </p>
          )}
        </div>
      )}
      {view.offline.length > 0 && (
        <div className="v2-roster__group">
          <h3>Non connectées</h3>
          <p className="v2-roster__note">{view.offline.map((o) => o.name).join(", ")}</p>
        </div>
      )}
    </aside>
  );
}

// ── Avatar de l'utilisateur ──────────────────────────────────────────────

interface AvatarEditorProps {
  initial: UserAvatar;
  onSave: (a: UserAvatar) => void;
  onClose: () => void;
}

function AvatarEditor({ initial, onSave, onClose }: AvatarEditorProps): React.ReactElement {
  const [a, setA] = useState(initial);
  const box = useRef<HTMLDivElement>(null);
  useDrawerFocus(box, onClose);
  const swatches = (label: string, colors: ReadonlyArray<readonly [string, string]>, value: number, set: (i: number) => void): React.ReactElement => (
    <fieldset className="v2-av-ed__row">
      <legend>{label}</legend>
      {colors.map(([c], i) => (
        <button key={c} type="button" className="v2-swatch" aria-pressed={value === i} aria-label={`${label} ${i + 1}`} onClick={() => set(i)}>
          <span style={{ background: c }} />
        </button>
      ))}
    </fieldset>
  );
  return (
    <div className="v2-av-ed__scrim">
      <div ref={box} className="v2-av-ed" role="dialog" aria-modal="true" aria-labelledby="v2-av-ed-h">
        <h2 id="v2-av-ed-h">Modifier mon avatar</h2>
        <div className="v2-av-ed__body">
          <div className="v2-av-ed__preview"><PixelSvg grid={avatarFigure(a, "front", 0)} w={16} h={24} /></div>
          <div>
            {swatches("Teint", SKINS, a.skin, (skin) => setA({ ...a, skin }))}
            {swatches("Cheveux", HAIRS, a.hair, (hair) => setA({ ...a, hair }))}
            <fieldset className="v2-av-ed__row">
              <legend>Coiffure</legend>
              {STYLES.map((s) => <button key={s.id} type="button" className="v2-chip" aria-pressed={a.style === s.id} onClick={() => setA({ ...a, style: s.id })}>{s.label}</button>)}
            </fieldset>
            {swatches("Haut", TOPS, a.top, (top) => setA({ ...a, top }))}
            <fieldset className="v2-av-ed__row">
              <legend>Lunettes</legend>
              <button type="button" className="v2-chip" aria-pressed={a.glasses} onClick={() => setA({ ...a, glasses: !a.glasses })}>{a.glasses ? "Avec lunettes" : "Sans lunettes"}</button>
            </fieldset>
          </div>
        </div>
        <p className="v2-av-ed__note">Votre avatar reste dans ce navigateur. Il est dessiné par boby, sans photo.</p>
        <div className="v2-av-ed__btns">
          <button type="button" className="v2-btn" onClick={() => setA(randomAvatar(Math.random))}>Au hasard</button>
          <span />
          <button type="button" className="v2-btn" onClick={onClose}>Annuler</button>
          <button type="button" className="v2-btn v2-btn--primary" onClick={() => onSave(a)}>Enregistrer</button>
        </div>
      </div>
    </div>
  );
}

// ── Écran ────────────────────────────────────────────────────────────────

export interface BureauProps {
  connectors: ConnectorInfo[];
  onOpen: (t: DayTarget) => void;
  onInbox: () => void;
}

export default function Bureau({ connectors, onOpen, onInbox }: BureauProps): React.ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const [chosenProject, setChosenProject] = useState(() => readPref(PROJECT_KEY) || null);
  const { view, reload, actions: doing, doingNow, interns, signals, projects, project } = useBureauData(connectors, chosenProject);
  const projectNames = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p.name])), [projects]);
  const pickProject = (id: string): void => { setChosenProject(id || null); writePref(PROJECT_KEY, id); };
  const narrow = useMedia("(max-width: 900px)");
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const night = useDarkShell(root);
  const [mode, setMode] = useState<"scene" | "list">(() => (readPref(VIEW_KEY) === "list" || window.matchMedia("(max-width: 639px)").matches ? "list" : "scene"));
  const [paused, setPaused] = useState(() => readPref(PAUSE_KEY) === "1");
  const [eventsOn, setEventsOn] = useState(() => readPref(EVENTS_KEY) !== "0");
  const [avatar, setAvatar] = useState(() => loadAvatar(localStorage));
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<{ key: string | null } | null>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => setSlot(document.querySelector(".v2-tbar__slot")), []);

  const season = seasonOf(new Date());
  const frozen = paused || reduced;
  // Tant que vous n'avez rien choisi, le détail ouvert est celui de la première IA au travail.
  const busy = view.agents.find((a) => a.status === "working") ?? view.agents.find((a) => a.tasks.length > 0);
  const selected = chosen ? chosen.key : busy ? busy.key : null;
  const pick = (key: string): void => setChosen({ key: selected === key ? null : key });
  const choose = (m: "scene" | "list"): void => { setMode(m); writePref(VIEW_KEY, m); };
  const SeasonIcon = season === "noel" ? TreePine : Ghost;
  const seasonText = season === null ? "Décor de saison" : eventsOn ? `Décor ${season === "noel" ? "de Noël" : SEASON_LABEL[season]} activé` : `Décor ${season === "noel" ? "de Noël" : SEASON_LABEL[season]} désactivé`;

  const actions = (
    <div className="v2-bureau__actions">
      <label className="v2-bureau__proj">
        <span>Projet</span>
        <select value={project ?? ""} onChange={(e) => pickProject(e.target.value)}>
          <option value="">Tous les projets</option>
          {(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="v2-seg" role="group" aria-label="Affichage du bureau">
        <button type="button" aria-pressed={mode === "scene"} onClick={() => choose("scene")}><LayoutGrid aria-hidden="true" />Scène</button>
        <button type="button" aria-pressed={mode === "list"} onClick={() => choose("list")}><List aria-hidden="true" />Liste</button>
      </div>
      <button
        type="button"
        className="v2-qbtn"
        aria-pressed={frozen}
        disabled={reduced}
        title={reduced ? "Votre appareil demande moins d'animations : la scène reste figée." : undefined}
        onClick={() => { setPaused(!paused); writePref(PAUSE_KEY, paused ? "0" : "1"); }}
      >
        {frozen ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        <span>{frozen ? "Reprendre les animations" : "Mettre en pause les animations"}</span>
      </button>
      <button type="button" className="v2-qbtn" aria-pressed={season !== null && eventsOn} onClick={() => { setEventsOn(!eventsOn); writePref(EVENTS_KEY, eventsOn ? "0" : "1"); }}>
        <SeasonIcon aria-hidden="true" /><span>{seasonText}</span>
      </button>
    </div>
  );

  return (
    <div ref={root} className={`v2-bureau v2-bureau--${mode}`}>
      {slot && !narrow ? createPortal(actions, slot) : actions}
      <div className="v2-bureau__wrap">
        {mode === "scene" && (
          <div className="v2-bureau__scene">
            <OfficeScene
              actions={doing}
              interns={interns}
              signals={signals}
              view={view}
              avatar={avatar}
              night={night}
              season={eventsOn ? season : null}
              frozen={frozen}
              selected={selected}
              onSelect={pick}
              onChef={() => setEditing(true)}
              project={project}
              projectNames={projectNames}
            />
            <p className="v2-office-note">
              <Info aria-hidden="true" />
              <span>Les IA ne bougent que sur un vrai événement de leur travail. Les validations se font dans À valider, jamais depuis la scène.</span>
              <button type="button" className="v2-link" onClick={() => setEditing(true)}>Modifier mon avatar</button>
            </p>
          </div>
        )}
        <Roster view={view} projectNames={project === null ? projectNames : null} projectLabel={project === null ? null : projectName(projectNames, project)} onAllProjects={() => pickProject("")} actions={doingNow} signals={signals} subtasks={subtasks(interns)} selected={selected} onSelect={pick} onOpen={onOpen} onInbox={onInbox} onChanged={reload} />
      </div>
      {mode === "list" && (
        <p className="v2-office-note v2-office-note--list">
          <span className="v2-me-av" aria-hidden="true"><PixelSvg grid={avatarPortrait(avatar)} w={14} h={15} /></span>
          <span>Vous êtes le chef de ce bureau.</span>
          <button type="button" className="v2-link" onClick={() => setEditing(true)}>Modifier mon avatar</button>
        </p>
      )}
      {editing && (
        <AvatarEditor
          initial={avatar}
          onClose={() => setEditing(false)}
          onSave={(a) => { saveAvatar(localStorage, a); setAvatar(a); setEditing(false); }}
        />
      )}
    </div>
  );
}
