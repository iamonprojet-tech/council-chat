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
import { LOOKS, lookFor, runs, type Frame, type Grid, type LookKey, type Pose } from "../../lib/pixel_avatars.ts";
import { PORTRAIT_H, SPRITE_H, SPRITE_W, portrait, sprite } from "../../lib/pixel_composer.ts";
import { avatarFigure, avatarPortrait, loadAvatar, randomAvatar, saveAvatar, HAIRS, SKINS, STYLES, TOPS, YOU_COLOR, type UserAvatar } from "../../lib/user_avatar.ts";
import { CHEF_SPOT, GRID, INTERN_SPOTS, NOEL_GRID, SEASON_LABEL, PRINT_MS, assignSpots, prints as prints_, pct, seasonOf, spriteBounds, spriteBox, SCENE_H, SCENE_W, type Place, type Spot } from "../../lib/office_scene.ts";
import { isWalking, moveTo, poseAt, type Motion } from "../../lib/bureau_actor.ts";
import { drawScene, pixelScale, sceneCache, sceneFps, type DrawAgent, type MakeLayer, type SceneCache, type SceneConfig } from "../../lib/office_draw.ts";
import {
  EMPTY_LIVE, activeProject, bindConvProject, botsAtWork, parseConvBots, deriveBureau, mergeConvProjects, liveMessages, missingRuns, parseAgentic, parseAgenticOne, parseConnectors, parseConvProjects, parseDay, parseEngine, parseProjects, parseQuotas, parseWorkflows,
  recentConversations, reduceLive, unknownConversation, type AgentView, type BureauView, type ConvBots, type ProjectLite, type Sources, type Task,
} from "../../lib/bureau_state.ts";
import { EMPTY_BUREAU_LIVE, actionIcon, actionText, currentAction, latestAction, movesAction, nextChange, nextStale, parseBureauActions, projectMessages, reduceBureauLive, runIn, shownAction, taskRuns, waitingRuns, VERBS, type BureauLive, type LiveAction } from "../../lib/bureau_live.ts";
import { HIDDEN_BUBBLE, bubbleBusy, bubbleFloor, bubbleText, bubbleTo, clampRect, guardText, placeBubbles, sceneContent, sceneWait, stepBubble, WAIT_VERBS, type BubbleAsk, type BubbleContent, type Rect } from "../../lib/bureau_bubbles.ts";
import { ICONS } from "../../lib/bureau_icons.ts";
import { internEnds, reduceInterns, seatInterns, subtasks, type Interns } from "../../lib/bureau_interns.ts";
import { EMPTY_SIGNALS, agentSignals, animated, nextFx, reduceSignals, type AgentSignals, type Signals, type SignalEvent } from "../../lib/bureau_signals.ts";
import { EMPTY_LINKS, YOU, linkKey, linkScope, linkVisible, mentions, reduceLinks, rememberKnown, type Known, type Link, type LinkScope } from "../../lib/bureau_links.ts";
import { envelopeAt, launch, type Envelope } from "../../lib/bureau_envelope.ts";
import { parseSpent, tipRows } from "../../lib/bureau_tip.ts";
import type { DayTarget } from "../../lib/my_day.ts";
import type { ConnectorInfo, ServerEvent } from "../../lib/types.ts";
import { useDrawerFocus } from "../../lib/useDrawerFocus.ts";
import { Money } from "../Money.tsx";
import { useMoney } from "../../lib/useMoney.tsx";

const REFRESH_MS = 30_000;
const BUREAU_GAP_MS = 8_000;
const QUOTAS_MS = 60_000;
const PAUSE_KEY = "boby.bureau.paused";
const EVENTS_KEY = "boby.bureau.events";
const VIEW_KEY = "boby.bureau.view";
const PROJECT_KEY = "boby.bureau.project";

/** Liens réels d'un même événement (`seq` croissant) : enveloppes, ou mention en mouvement réduit. */
interface LinkBatch { seq: number; at: number; links: Link[]; scope: LinkScope | null }
const MENTION_MS = 8_000;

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
  view: BureauView; reload: () => void; actions: Map<string, LiveAction>; doingNow: Map<string, LiveAction>; interns: Interns; signals: Map<string, AgentSignals>; spent: Map<string, number> | null; settled: boolean; links: LinkBatch[]; prints: (e: ServerEvent) => boolean; projects: ProjectLite[] | null; project: string | null;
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
  const [bots, setBots] = useState<ConvBots | null>(null);
  const convs = useRef(snap.convProjects ?? null);
  // Rattachements reçus en direct (`conversation.project_bound`).
  const bound = useRef<Record<string, string>>({});
  convs.current = snap.convProjects ?? null;
  // Dépense du jour de chaque IA (info-bulle) : `null` tant que le relevé n'est pas lu.
  const [spent, setSpent] = useState<Map<string, number> | null>(null);
  // Connecteurs : ceux que l'application tient déjà à jour (événements de pause compris). Les relire
  // ici toutes les 8 s relancerait les sondes de santé des CLI à chaque fois.
  const connectors = useMemo(() => parseConnectors({ connectors: connectorList }), [connectorList]);
  const [now, setNow] = useState(() => Date.now());
  const [tick, setTick] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [hydrating, setHydrating] = useState(true);
  // Liens réels (enveloppes) : IA des runs lues dans la dernière relecture ; les 8 derniers événements gardés.
  const known = useRef<Known>(snap);
  known.current = rememberKnown(known.current, snap);
  const linkMemory = useRef(EMPTY_LINKS);
  const [links, setLinks] = useState<LinkBatch[]>([]);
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
      setHydrating(true);
      // Des phases ont pu passer pendant la coupure : aucun relais depuis les meneurs d'avant.
      linkMemory.current = EMPTY_LINKS;
      dispatch({ type: "bureau.reset" });
      dispatchAct({ type: "bureau.reset" });
      dispatchIntern({ type: "bureau.reset" });
      dispatchSig({ type: "bureau.reset" });
      // Outils et attentes commencés avant l'ouverture, ou pendant une coupure (instantané du serveur).
      const requestedAt = Date.now();
      const snapshot = await api.bureau.actions().catch(() => null);
      for (const { event, at } of seq === hydrations ? parseBureauActions(snapshot, requestedAt) : []) {
        if (!runs.has((event as { runId: string }).runId)) { dispatchAct({ type: "bureau.replay", event, at }); dispatchSig(event); }
      }
      const tasks = seq === hydrations ? parseBureauActions({ events: (snapshot as { tasks?: unknown } | null)?.tasks }, requestedAt) : [];
      const rawTasks = (snapshot as { tasks?: Array<{ event?: { toolUseId?: string }; bg?: boolean }> } | null)?.tasks;
      const background = new Set((Array.isArray(rawTasks) ? rawTasks : []).filter((x) => x?.bg === true).map((x) => x.event?.toolUseId));
      for (const { event, at } of tasks) {
        const { runId, toolUseId } = event as { runId: string; toolUseId?: string };
        if (ends.has(`${runId}\n`) || ends.has(`${runId}\n${toolUseId}`)) continue;
        dispatchIntern({ type: "bureau.replay", event, at });
        // Lancé en arrière-plan : il doit survivre à la fin de la réponse de son IA, comme en direct.
        if (background.has(toolUseId)) dispatchIntern({ type: "bureau.replay", event: { ...event, event: "PostToolUse", background: true } as ServerEvent, at });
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
      if (ended === seen) { ended = null; setHydrating(false); }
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
      const r = reduceLinks(linkMemory.current, e, known.current);
      linkMemory.current = r.memory;
      if (r.links.length) setLinks((l) => [...l.slice(-7), { seq: (l.at(-1)?.seq ?? 0) + 1, at: Date.now(), links: r.links, scope: linkScope(e) }]);
      setNow(Date.now());
    });
    const offReconnect = onServerReconnect(() => void hydrate());
    return () => { offEvent(); offReconnect(); };
  }, []);
  useEffect(() => {
    let alive = true;
    // Lectures numérotées : une lecture plus ancienne, finie après une plus récente, n'écrase rien.
    let started = 0;
    // Après une coupure, seule une lecture partie après la reconnexion rend les données à jour.
    let freshFrom = 0;
    let shown = 0;
    const load = async (): Promise<void> => {
      const seq = ++started;
      const asked = Date.now();
      void Promise.all([api.listConversations("active").catch(() => null), api.listAssistants().catch(() => null)]).then(([c, a]) => { const b = parseConvBots(c, a); if (alive && b) setBots(b); });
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
      // Une lecture en partie échouée ne rend pas les données à jour (le rattrapage suivant ne doit pas marcher).
      if (seq >= freshFrom && runs && engine && workflows && day) setLoaded(true);
      setNow(Date.now());
    };
    const loadQuotas = async (): Promise<void> => {
      const raw = await api.usageQuotas().catch(() => null);
      const quotas = parseQuotas(raw);
      if (!alive) return;
      if (!quotas) return;
      setSnap((s) => ({ ...s, quotas }));
      setSpent(parseSpent(raw));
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
    const offReconnect = onServerReconnect(() => { freshFrom = started + 1; setLoaded(false); refresh(); });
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
  const allView = useMemo(() => deriveBureau({ ...snap, connectors, live, now, project: null }), [snap, connectors, live, now]);
  useEffect(() => dispatchSig({ type: "bureau.view", agents: allView.agents }), [allView]);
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
  // Assistants (bots) qui répondent : au bureau des stagiaires, avec les sous-agents, sous leur nom.
  const withBots = useMemo((): Interns => ({ ...interns, ...Object.fromEntries(botsAtWork(live, bots).map((b) => [b.key, { key: b.key, agent: lookFor(b.agent) ?? b.agent, at: b.at, name: b.name }])) }), [interns, live, bots]);
  const shownInterns = useMemo(() => (project === null ? withBots
    : Object.fromEntries(Object.entries(withBots).filter(([key, i]) => i.name !== undefined || inView(i.agent, key.split("\n")[0], i.parent)))), [withBots, runsOf, project]);
  const signals = useMemo(() => new Map(view.agents.map((a) => [a.key, agentSignals(a, doingNow.get(a.key), sig, snap, now, project)])), [view, doingNow, sig, snap, now, project]);
  // Arrêt par le garde-fou montré : retenu au-delà de la fin du run (la relecture ne le montre plus).
  useEffect(() => {
    for (const a of allView.agents) { const h = agentSignals(a, undefined, sig, snap, now).halted; if (h.length && !sig.stopped[a.key]) dispatchSig({ type: "bureau.stopped", key: a.key, tasks: h, projects: [...new Set(a.tasks.filter((t) => h.includes(t.id)).flatMap((t) => t.projects ?? []))] }); }
  }, [allView, sig, snap, now]);
  // Projet d'un run connu AVANT son retrait des listes actives (sa fin arrive quand il n'y est plus).
  const prints = (e: ServerEvent): boolean => prints_(e, known.current, project);
  // Dans un projet, seuls les liens de ses runs ; les autres gardent leur numéro (rien ne vole en retard au retour) mais sans lien.
  const shownLinks = useMemo(() => links.map((b) => (linkVisible(b.scope, known.current, project) ? b : { ...b, links: [] })), [links, snap, project]);
  return { view, reload: () => setTick((n) => n + 1), actions, doingNow, interns: shownInterns, signals, spent, settled: loaded && !hydrating, links: shownLinks, prints, projects, project };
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
  return <span className="v2-av" style={{ "--ai": LOOKS[look].color } as CSSProperties}><PixelSvg grid={portrait(look)} w={SPRITE_W} h={PORTRAIT_H} /></span>;
}

// ── Scène ────────────────────────────────────────────────────────────────

interface SceneProps {
  view: BureauView;
  actions: Map<string, LiveAction>;
  interns: Interns;
  signals: Map<string, AgentSignals>;
  /** Info-bulle de chaque IA : lignes [libellé, valeur]. */
  tips: Map<string, Array<[string, string]>>;
  avatar: UserAvatar;
  night: boolean;
  season: SceneConfig["season"];
  frozen: boolean;
  /** Données à jour : avant (ouverture, relecture après coupure), chacun est posé à sa place sans marcher. */
  settled: boolean;
  selected: string | null;
  /** Liens réels reçus : une enveloppe par lien, sauf scène figée. */
  links: LinkBatch[];
  /** Cette fin de run, de mission ou de workflow fait-elle imprimer (livraison réelle du projet affiché) ? */
  prints: (e: ServerEvent) => boolean;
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
  const ring = useRef<HTMLSpanElement>(null);
  // Info-bulle : IA survolée (toile ou plaque), sinon plaque qui a le focus ; `Échap` la ferme.
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [hushed, setHushed] = useState(false);
  const latest = useRef(props);
  latest.current = props;
  const flying = useRef<Envelope[]>([]);
  // Liens arrivés avant l'ouverture de la scène : déjà passés, rien ne vole.
  const flown = useRef(props.links.at(-1)?.seq ?? 0);
  // Livraison réelle (run, mission ou workflow terminé) : l'imprimante sort une feuille pendant PRINT_MS.
  const [printing, setPrinting] = useState<number | null>(null);
  const printingRef = useRef<number | null>(null);
  printingRef.current = printing;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onServerEvent((e) => {
      if (!latest.current.prints(e)) return;
      setPrinting(performance.now());
      clearTimeout(timer);
      timer = setTimeout(() => setPrinting(null), PRINT_MS);
    });
    return () => { off(); clearTimeout(timer); };
  }, []);
  const onScene = props.view.agents.filter((a) => a.look !== null);
  // Stagiaires (sous-agents et assistants) : chacun à un poste du bureau des stagiaires ; au-delà, « +n ». Apparition immédiate.
  const seats = useRef(new Map<string, number>());
  const looks = new Map(onScene.map((a) => [a.key, a.look as LookKey]));
  const seated = seatInterns(Object.values(props.interns).filter((i) => looks.has(i.agent)), INTERN_SPOTS.map((_, d) => d), seats.current);
  seats.current = seated.seats;
  const interns = [...seated.seats].map(([key, d]) => {
    const agent = (props.interns[key] as { agent: string }).agent;
    const look = LOOKS[looks.get(agent) as LookKey];
    const lk = looks.get(agent) as LookKey;
    return { key, agent, x: INTERN_SPOTS[d].x, y: INTERN_SPOTS[d].y - 1, color: look.color, dots: !props.interns[key]?.name, id: lk, sprite: (po: Pose, fr: Frame) => sprite(lk, po, fr) };
  });
  const internsAt = useRef(interns);
  const more = useRef<HTMLSpanElement>(null);
  internsAt.current = interns;
  const counts = subtasks(props.interns);

  // Seule une IA encore dans la scène a une info-bulle (une plaque retirée ne prévient pas toujours).
  const tip = hushed ? null : [hover, focused].find((k) => k !== null && onScene.some((a) => a.key === k)) ?? null;
  // Une IA qui quitte la scène n'emporte ni survol ni focus (son nœud retiré ne prévient pas toujours).
  const present = onScene.map((a) => a.key).join(" ");
  useEffect(() => {
    const keys = present.split(" ");
    setHover((h) => (h && keys.includes(h) ? h : null));
    setFocused((f) => (f && keys.includes(f) ? f : null));
  }, [present]);

  // Places : recalculées à chaque nouvel état ; un changement de place lance la marche, sauf pendant le
  // chargement (rendu précédent compris : la première lecture n'est pas un changement d'état) et au
  // changement de projet : la vue change d'un coup, sans marche.
  const wasSettled = useRef(false);
  const shownProject = useRef(props.project);
  useEffect(() => {
    const jump = shownProject.current !== latest.current.project;
    shownProject.current = latest.current.project;
    if (jump) {
      flying.current = [];
      flown.current = latest.current.links.at(-1)?.seq ?? flown.current;
      printingRef.current = null;
      setPrinting(null);
    }
    const animate = !latest.current.frozen && latest.current.settled && wasSettled.current && !jump;
    wasSettled.current = latest.current.settled;
    const list = onScene.map((a) => ({ key: a.look as LookKey, place: a.place }));
    const spots = assignSpots(list, prevPlaces.current);
    const t = performance.now();
    const next = new Map<LookKey, Motion>();
    const places = new Map<LookKey, { place: Place; spot: Spot }>();
    // Collègues immobiles (même place, arrivés) : les trajets les contournent quand c'est possible.
    const idle = list.flatMap(({ key }) => {
      const m = motions.current.get(key);
      const spot = spots.get(key) as Spot;
      return m && m.spot.x === spot.x && m.spot.y === spot.y && !isWalking(m, t) ? [spot] : [];
    });
    for (const { key, place } of list) {
      const spot = spots.get(key) as Spot;
      next.set(key, moveTo(motions.current.get(key), spot, t, animate, idle, latest.current.season === "noel" ? NOEL_GRID : GRID));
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
  // Nouveaux liens : une enveloppe de chaque expéditeur vers chaque destinataire présent dans la scène.
  useEffect(() => {
    const fresh = props.links.filter((b) => b.seq > flown.current);
    if (!fresh.length) return;
    flown.current = fresh[fresh.length - 1].seq;
    if (props.frozen) return;
    const at = (id: string): { x: number; y: number } | undefined => {
      const key = id === YOU ? "vous" : onScene.find((a) => a.key === linkKey(id))?.key;
      const p = key ? anchors.current.get(key) : undefined;
      return p && { x: p.x, y: p.y + 6 };
    };
    const t = performance.now();
    for (const l of fresh.flatMap((b) => b.links)) {
      const a = at(l.from), b = at(l.to);
      if (a && b && linkKey(l.from) !== linkKey(l.to)) flying.current = launch(flying.current, a, b, l.kind, t);
    }
    kick.current();
  }, [props.links]);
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
      const walking = t !== null && ([...motions.current.values()].some((m) => isWalking(m, t)) || flying.current.length > 0);
      const sigs = [...p.signals.values()];
      const lively = p.season === "noel" || printingRef.current !== null || p.view.agents.some((a) => a.status === "cooldown") || sigs.some(animated);
      // Confettis et enveloppes en vol : 30 images/s, comme une marche.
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
    const resize = new ResizeObserver(() => kick.current());
    resize.observe(cv);
    document.addEventListener("visibilitychange", onVisible);
    // Horloge murale : une image à chaque nouvelle minute, même boucle arrêtée.
    let minute: ReturnType<typeof setTimeout> | undefined;
    const nextMinute = (): void => { minute = setTimeout(() => { kick.current(); nextMinute(); }, 60_000 - (Date.now() % 60_000) + 50); };
    nextMinute();
    kick.current();
    return () => { resize.disconnect(); cancelAnimationFrame(raf); clearTimeout(minute); kick.current = () => {}; document.removeEventListener("visibilitychange", onVisible); dpr?.removeEventListener("change", onDpr); };
  }, []);

  const render = (ctx: CanvasRenderingContext2D, p: SceneProps, t: number | null): void => {
    const agents: DrawAgent[] = [];
    const occupied: number[] = [];
    const screens: SceneConfig["screens"] = [null, null, null, null, null, null];
    const meetSouth: number[] = [];
    const place = (key: string, x: number, y: number, below: number, floor = y): void => {
      const el = tags.current.get(key);
      if (!el) return;
      if (el.tag) {
        Object.assign(el.tag.style, pct(x + 8, y + below));
        // L'info-bulle s'ouvre vers l'intérieur de la scène, sans dépasser son bord.
        const left = x + 8 > SCENE_W / 2;
        el.tag.dataset.tipX = left ? "l" : "r";
        el.tag.dataset.tipY = y > SCENE_H / 2 ? "u" : "d";
        // Place de ce côté, en part de la largeur de la scène : la borne suit la scène redimensionnée (CSS).
        el.tag.style.setProperty("--room", String((left ? x + 8 : SCENE_W - x - 8) / SCENE_W));
      }
      if (key === p.selected && ring.current) Object.assign(ring.current.style, pct(x - 6, y - 2));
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
        id: a.key, color: LOOKS[look].color, sprite: (po, fr) => sprite(look, po, fr),
        x: pose.x, y: pose.y, pose: pose.pose, frame: pose.frame, h: box.h,
        chairBack: pose.seated && pose.pose === "back", mug: !pose.walking && s.mug === true, hourglass: !pose.walking && s.hourglass === true,
        selected: p.selected === a.key, dim: a.status === "unknown",
        breathe: !pose.walking && !!sg?.screen, glyph: sg?.glyph ?? undefined, cheer: sg?.cheer != null ? Date.now() - sg.cheer : undefined,
      });
      place(a.key, pose.x, pose.y, box.below, bubbleFloor(s, pose));
    }
    const chef = poseAt({ spot: CHEF_SPOT, path: null, start: 0, ms: 0 }, false, null);
    agents.push({
      id: `vous:${JSON.stringify(p.avatar)}`, color: YOU_COLOR, sprite: (po, fr) => avatarFigure(p.avatar, po, fr), x: chef.x, y: chef.y, pose: chef.pose, frame: chef.frame,
      h: spriteBox(CHEF_SPOT, chef).h, chairBack: false, mug: false, hourglass: false, selected: false, dim: false,
    });
    place("vous", chef.x, chef.y, spriteBox(CHEF_SPOT, chef).below);
    for (const k of anchors.current.keys()) if (k.startsWith("intern:")) anchors.current.delete(k);
    for (const i of internsAt.current) anchors.current.set(`intern:${i.key}`, { x: i.x + 8, y: i.y - 1, floor: i.y - 1 });
    layoutBubbles();
    const envelopes = t === null ? [] : flying.current.map((e) => envelopeAt(e, t));
    flying.current = flying.current.filter((_, i) => envelopes[i] !== null);
    if (pointer.current) {
      const k = agentAt(p.view.agents, pointer.current)?.key ?? null;
      if (k !== hover) hoverTo(k);
    }
    drawScene(ctx, { night: p.night, season: p.season, screens, occupied, meetSouth, agents, interns: internsAt.current, printing: printingRef.current, envelopes: envelopes.filter((f) => f !== null) }, t, cache.current ??= sceneCache(makeLayer));
  };
  const draw = useRef(render);
  draw.current = render;

  // Bulles : au-dessus de leur personnage, bornées dans la scène, sans chevauchement entre elles ni sur plaques et personnages.
  const layoutBubbles = (): void => {
    const items: Array<{ el: HTMLElement; r: Rect; intern: boolean }> = [];
    const main: Array<{ el: HTMLElement; ask: BubbleAsk }> = [];
    // Plaques, personnages et « +n » : aucune bulle ne les couvre.
    const plates: Rect[] = [];
    for (const { tag } of tags.current.values()) {
      const box = tag?.offsetParent, plate = tag?.firstElementChild;
      if (!box || !plate) continue;
      const b = box.getBoundingClientRect(), r = plate.getBoundingClientRect(), k = SCENE_W / Math.max(1, b.width);
      plates.push({ x: (r.left - b.left) * k, y: (r.top - b.top) * k, w: r.width * k, h: r.height * k });
    }
    for (const [key, at] of anchors.current) if (tags.current.get(key)?.tag) plates.push(spriteBounds({ x: at.x - 8, y: at.y + 1 }, 24));
    const moreEl = more.current, moreBox = moreEl?.offsetParent as HTMLElement | null | undefined;
    if (moreEl && moreBox) {
      const k = SCENE_W / Math.max(1, moreBox.offsetWidth), w = moreEl.offsetWidth * k, h = moreEl.offsetHeight * k;
      plates.push({ x: moreEl.offsetLeft * k - w / 2, y: moreEl.offsetTop * k - h / 2, w, h });
    }
    for (const [key, at] of anchors.current) {
      const intern = key.startsWith("intern:");
      const el = tags.current.get(key)?.bub;
      const box = el?.offsetParent as HTMLElement | null | undefined;
      if (!el || !box || el.hidden) continue;
      const k = SCENE_W / Math.max(1, box.offsetWidth);
      const w = el.offsetWidth * k, h = el.offsetHeight * k;
      const above = (y: number): Rect => clampRect({ x: at.x - w / 2, y: y - h * 1.33, w, h }, SCENE_W, SCENE_H);
      if (intern) items.push({ el, r: above(at.floor), intern });
      else main.push({ el, ask: { w, h, x: at.x, floor: at.floor } });
    }
    // Bulles des IA : à leur place, ou glissées de côté, ou montées d'un cran ; sinon effacées (leur texte reste dans
    // « Qui fait quoi » et l'info-bulle). Jamais sur une tête, une plaque, un personnage ni une autre bulle.
    const spots = placeBubbles(main.map((m) => m.ask), SCENE_W, SCENE_H, plates);
    const placed: HTMLElement[] = [];
    main.forEach(({ el }, i) => {
      const r = spots[i];
      if (r) { Object.assign(el.style, pct(r.x, r.y), { visibility: "" }); placed.push(el); plates.push(r); }
      else el.style.visibility = "hidden";
    });
    // Plaques à côté des noms : elles cèdent à une bulle, au nom d'une autre IA ou à une plaque déjà posée
    // (le projet reste dit dans la liste et le nom accessible).
    const labels = canvas.current?.parentElement;
    const shown = [...placed, ...(labels?.querySelectorAll<HTMLElement>(".v2-otag") ?? [])].map((el) => el.getBoundingClientRect());
    for (const pl of labels?.querySelectorAll<HTMLElement>(".v2-oproj") ?? []) {
      const r = pl.getBoundingClientRect();
      const hit = shown.some((b) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top);
      pl.style.visibility = hit ? "hidden" : "";
      if (!hit) shown.push(r);
    }
    // Stagiaires : leur bulle cède toujours (masquée si elle touche une autre bulle ou un personnage), sans rien pousser.
    for (const { el, r } of items) {
      const free = !plates.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);
      Object.assign(el.style, pct(r.x, r.y), { visibility: free ? "" : "hidden" });
      if (free) plates.push(r);
    }
  };

  const toScene = (e: React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SCENE_W, y: ((e.clientY - r.top) / r.height) * SCENE_H };
  };
  // Position dessinée (en marche comprise), pas la place d'arrivée.
  const agentAt = (agents: AgentView[], { x, y }: { x: number; y: number }): AgentView | undefined => agents.find((a) => {
    const at = a.look ? anchors.current.get(a.key) : undefined;
    return at !== undefined && x >= at.x - 12 && x <= at.x + 12 && y >= at.y - 9 && y <= at.y + 27;
  });
  const onClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const pt = toScene(e);
    const hit = agentAt(onScene, pt);
    if (hit) props.onSelect(hit.key);
    else if (pt.x >= CHEF_SPOT.x - 4 && pt.x <= CHEF_SPOT.x + 20 && pt.y >= CHEF_SPOT.y - 9 && pt.y <= CHEF_SPOT.y + 24) props.onChef();
  };
  // Échap vaut jusqu'au prochain focus ou à la prochaine IA survolée, pas à la sortie du pointeur.
  const hoverTo = (key: string | null): void => { setHover(key); if (key !== null) setHushed(false); };
  // Dernière position du pointeur sur la toile : une IA qui arrive dessous, ou qui s'en va, change le survol.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  // Échap ferme l'info-bulle ouverte, au survol comme au focus, avant tout autre usage de la touche.
  useEffect(() => {
    if (!tip) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || document.activeElement?.closest("[role='dialog']")) return;
      e.stopPropagation();
      setHushed(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [tip]);

  const ref = (key: string, part: "tag" | "bub") => (el: HTMLElement | null): void => {
    const cur = tags.current.get(key) ?? { tag: null, bub: null };
    cur[part] = el;
    // Stagiaire parti (identifiants jamais réutilisés) : son entrée part aussi.
    if (cur.tag || cur.bub) tags.current.set(key, cur);
    else tags.current.delete(key);
  };
  const desc = `Plan du bureau. ${onScene.map((a) => [sceneLabel(a), counts.has(a.key) ? subtasksText(counts.get(a.key) as number) : null, guardText(props.signals.get(a.key))].filter(Boolean).join(", ")).join(". ")}.`;
  const chosen = onScene.find((a) => a.key === props.selected);
  // Plusieurs IA attendent : chaque bulle d'accord porte le nom de son IA.
  const waiters = onScene.filter((a) => sceneWait(a, props.actions.get(a.key))).length;
  return (
    <div className="v2-office" data-frozen={props.frozen}>
      <canvas
        ref={canvas} width={SCENE_W} height={SCENE_H} role="img" aria-label={desc} onClick={onClick}
        onMouseMove={(e) => { pointer.current = toScene(e); const k = agentAt(onScene, pointer.current)?.key ?? null; if (k !== hover) hoverTo(k); }}
        onMouseLeave={() => { pointer.current = null; hoverTo(null); }}
      />
      <div className="v2-office__labels">
        <span ref={ring} className="v2-oring" hidden={!chosen} style={{ "--ai": chosen ? LOOKS[chosen.look as LookKey].color : undefined } as CSSProperties} />
        {onScene.map((a) => (
          <span key={a.key}>
            <SceneBubble key={props.project ?? ""}
              content={sceneContent(a, props.actions.get(a.key), props.signals.get(a.key), waiters > 1, counts.get(a.key) ?? 0)}
              live={props.actions.has(a.key) || props.signals.get(a.key)?.cheer != null || guardText(props.signals.get(a.key)) !== null}
              wait={sceneWait(a, props.actions.get(a.key))}
              instant={props.frozen}
              bubRef={ref(a.key, "bub")}
              onLayout={layoutBubbles}
            />
            <span
              ref={ref(a.key, "tag")} className={`v2-otag-at${tip === a.key ? " v2-otag-at--tip" : ""}`} style={{ "--ai": LOOKS[a.look as LookKey].color } as CSSProperties}
              onMouseEnter={() => hoverTo(a.key)} onMouseLeave={() => hoverTo(null)}
            >
              <button
                type="button"
                className="v2-otag"
                aria-pressed={props.selected === a.key}
                aria-label={sceneLabel(a) + (props.project === null && projectsOf(a).length ? `, projet ${projectsOf(a).map((id) => projectName(props.projectNames, id)).join(", ")}` : "")}
                aria-describedby={`v2-otip-${a.key}`}
                data-agent={a.key}
                data-status={a.status}
                onClick={() => props.onSelect(a.key)}
                onFocus={() => { setFocused(a.key); setHushed(false); }}
                onBlur={() => setFocused(null)}
              >
                {a.name.split(" (")[0]}<span className="v2-otag__more">{a.name.slice(a.name.split(" (")[0].length)}</span>
              </button>
              {plaque(a, props.projectNames, props.project === null, props.actions.has(a.key)) && <span className="v2-oproj" aria-hidden="true">{plaque(a, props.projectNames, props.project === null, props.actions.has(a.key))}</span>}
              <span role="tooltip" id={`v2-otip-${a.key}`} className="v2-otip" hidden={tip !== a.key}>
                <b>{a.name}</b>
                {(props.tips.get(a.key) ?? []).map(([k, v]) => <span key={k}><span>{k}</span>{v}</span>)}
              </span>
            </span>
          </span>
        ))}
        {/* Un sous-agent anonyme n'a pas de bulle (trois « travaille » côte à côte se masquaient) : il tape, trois points au-dessus de lui. */}
        {interns.map((i) => (
          <span key={`intern:${i.key}`} data-intern={i.agent}>
            <SceneBubble content={props.interns[i.key]?.name ? { text: props.interns[i.key].name as string, icon: INTERN_BUBBLE.icon } : null} live wait={false} instant={props.frozen} bubRef={ref(`intern:${i.key}`, "bub")} onLayout={layoutBubbles} />
          </span>
        ))}
        {seated.more > 0 && <span ref={more} className="v2-obub v2-obub--more" style={pct(597, 348)}>+{seated.more} sous-tâche{seated.more > 1 ? "s" : ""}</span>}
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
  const money = useMoney();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async (): Promise<void> => {
    const id = task.cancelId as string;
    const r = await (task.surface === "agentic" || task.surface === "engine" ? api.stopRun(task.surface, id) : api.bureau.cancelWorkflow(id)).catch(() => ({ ok: false, error: "réseau" }));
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
        {task.costUsd !== null && <span>Coût de la tâche <b className="num"><Money amount={task.costUsd} /></b>{task.costEstimated && !money.show(task.costUsd).estimate && " (estimé)"}</span>}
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
  const nothing = view.waitingHere === 0 && view.tasksKnown && view.unattributed.length === 0 && view.agents.length > 0 && view.agents.every((a) => a.status === "idle" && a.tasks.length === 0);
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
          {elsewhere > 0 && ` ; ${elsewhere} demande${elsewhere > 1 ? "s attendent" : " attend"} votre accord hors de ce projet`}{view.waitingUnknown > 0 && ` ; ${view.waitingUnknown} demande${view.waitingUnknown > 1 ? "s" : ""} sans projet connu`}.{" "}
          <button type="button" className="v2-link" onClick={props.onAllProjects}>Voir tous les projets</button>
        </p>
      )}
      {view.agents.length === 0 && <p className="v2-roster__empty">{view.known ? "Aucune IA connectée pour le moment." : "Lecture de l'état des IA…"}</p>}
      {view.agents.map((a) => {
        const open = props.selected === a.key;
        return (
          <div key={a.key} className={`v2-rrow-wrap${a.status === "waiting" ? " v2-rrow-wrap--waiting" : ""}`}>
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
                {props.actions.has(a.key) && !(props.subtasks.has(a.key) && props.actions.get(a.key)?.verb === "termine") && <span className="v2-rrow__now">{rosterAction(props.actions.get(a.key) as LiveAction)}</span>}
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
                  <span className="v2-rrow__av" />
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
          <div className="v2-av-ed__preview"><PixelSvg grid={avatarFigure(a, "front", 0)} w={SPRITE_W} h={SPRITE_H} /></div>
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
  /** Posé dans une autre page (accueil) : la scène seule, sans la barre de réglages du bureau. */
  embedded?: boolean;
}

export default function Bureau({ connectors, onOpen, onInbox, embedded }: BureauProps): React.ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const [chosenProject, setChosenProject] = useState(() => readPref(PROJECT_KEY) || null);
  const { view, reload, actions: doing, doingNow, interns, signals, spent, settled, links, prints, projects, project } = useBureauData(connectors, chosenProject);
  const projectNames = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p.name])), [projects]);
  const pickProject = (id: string): void => { setChosenProject(id || null); writePref(PROJECT_KEY, id); };
  const tips = new Map(view.agents.map((a) => [a.key, tipRows({ ...a, place: PLACE_LABEL[a.place] }, doingNow.get(a.key) ?? null, spent?.get(a.connectorId))]));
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
  // Scène figée (même en plein vol) : pas de vol, une mention courte du dernier lien réel encore récent.
  const [mention, setMention] = useState<string[]>([]);
  const lastLinks = links.findLast((b) => b.links.length > 0);
  useEffect(() => {
    const left = lastLinks ? lastLinks.at + MENTION_MS - Date.now() : 0;
    if (!lastLinks || !frozen || left <= 0) { setMention([]); return; }
    const name = (id: string): string | null => (id === YOU ? "Vous" : view.agents.find((a) => a.key === linkKey(id))?.name ?? null);
    setMention(mentions(lastLinks.links, name).slice(0, 3));
    const t = setTimeout(() => setMention([]), left);
    return () => clearTimeout(t);
  }, [lastLinks?.seq, frozen]);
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
        onClick={() => { setPaused(!paused); writePref(PAUSE_KEY, paused ? "0" : "1"); }}
      >
        {frozen ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        <span>{reduced ? "Animations réduites par votre appareil" : frozen ? "Reprendre les animations" : "Mettre en pause les animations"}</span>
      </button>
      <button type="button" className="v2-qbtn" aria-pressed={season !== null && eventsOn} onClick={() => { setEventsOn(!eventsOn); writePref(EVENTS_KEY, eventsOn ? "0" : "1"); }}>
        <SeasonIcon aria-hidden="true" /><span>{seasonText}</span>
      </button>
    </div>
  );

  return (
    <div ref={root} className={`v2-bureau v2-bureau--${mode}`}>
      {/* v3 : les commandes restent sous les onglets de l'espace, pas au-dessus. */}
      {embedded ? null : slot && !narrow && !document.documentElement.classList.contains("v3") ? createPortal(actions, slot) : actions}
      <div className="v2-bureau__wrap">
        {mode === "scene" && (
          <div className="v2-bureau__scene">
            <OfficeScene
              actions={doing}
              interns={interns}
              signals={signals}
              tips={tips}
              view={view}
              avatar={avatar}
              night={night}
              season={eventsOn ? season : null}
              frozen={frozen}
              settled={settled}
              selected={selected}
              links={links}
              prints={prints}
              onSelect={pick}
              onChef={() => setEditing(true)}
              project={project}
              projectNames={projectNames}
            />
            {frozen && <p className="v2-office-link" aria-live="polite">{mention.map((m) => <span key={`${lastLinks?.seq} ${m}`}>{m}</span>)}</p>}
            <p className="v2-office-note">
              <Info aria-hidden="true" />
              <span>Les IA ne bougent que sur un vrai événement de leur travail. Les validations se font dans À valider, jamais depuis la scène.</span>
              <button type="button" className="v2-link" onClick={() => setEditing(true)}>Modifier mon avatar</button>
            </p>
          </div>
        )}
        <Roster view={view} projectNames={project === null ? projectNames : null} projectLabel={project === null ? null : projectName(projectNames, project)} onAllProjects={() => pickProject("")} actions={doingNow} signals={signals} subtasks={subtasks(interns)} selected={selected} onSelect={pick} onOpen={onOpen} onInbox={onInbox} onChanged={reload} />
        {mode === "list" && (
          <p className="v2-office-note v2-office-note--list">
            <span className="v2-me-av" aria-hidden="true"><PixelSvg grid={avatarPortrait(avatar)} w={SPRITE_W} h={PORTRAIT_H} /></span>
            <span>Vous êtes le chef de ce bureau.</span>
            <button type="button" className="v2-link" onClick={() => setEditing(true)}>Modifier mon avatar</button>
          </p>
        )}
      </div>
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
