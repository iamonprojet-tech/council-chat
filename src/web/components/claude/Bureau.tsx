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
import { CHEF_SPOT, GRID, NOEL_GRID, SEASON_LABEL, assignSpots, pct, seasonOf, spriteBox, SCENE_H, SCENE_W, type Place, type Spot } from "../../lib/office_scene.ts";
import { isWalking, moveTo, poseAt, type Motion } from "../../lib/bureau_actor.ts";
import { drawScene, pixelScale, sceneCache, sceneFps, type DrawAgent, type MakeLayer, type SceneCache, type SceneConfig } from "../../lib/office_draw.ts";
import {
  EMPTY_LIVE, deriveBureau, liveMessages, missingRuns, parseAgentic, parseAgenticOne, parseConnectors, parseDay, parseEngine, parseQuotas, parseWorkflows, recentConversations, reduceLive,
  type AgentView, type BureauView, type Sources, type Task,
} from "../../lib/bureau_state.ts";
import { EMPTY_BUREAU_LIVE, actionIcon, actionText, currentAction, latestAction, nextChange, nextStale, reduceBureauLive, shownAction, waitingRuns, type BureauLive, type LiveAction } from "../../lib/bureau_live.ts";
import { HIDDEN_BUBBLE, bubbleBusy, bubbleFloor, bubbleText, bubbleTo, clampRect, resolveBubbleOverlaps, stepBubble, type BubbleContent, type Rect } from "../../lib/bureau_bubbles.ts";
import { ICONS } from "../../lib/bureau_icons.ts";
import { EMPTY_LINKS, YOU, mentions, reduceLinks, type Link } from "../../lib/bureau_links.ts";
import { envelopeAt, launch, type Envelope } from "../../lib/bureau_envelope.ts";
import { parseSpent, tipRows } from "../../lib/bureau_tip.ts";
import type { DayTarget } from "../../lib/my_day.ts";
import type { ConnectorInfo } from "../../lib/types.ts";
import { useDrawerFocus } from "../../lib/useDrawerFocus.ts";
import { formatUsd } from "../../lib/shell_v2.ts";

const REFRESH_MS = 30_000;
const BUREAU_GAP_MS = 8_000;
const QUOTAS_MS = 60_000;
const PAUSE_KEY = "boby.bureau.paused";
const EVENTS_KEY = "boby.bureau.events";
const VIEW_KEY = "boby.bureau.view";

/** Liens réels d'un même événement (`seq` croissant) : enveloppes, ou mention en mouvement réduit. */
interface LinkBatch { seq: number; at: number; links: Link[] }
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
/** Vraies données ; `settled` : première lecture faite et aucune relecture des discussions en cours (aucune marche avant). */
function useBureauData(connectorList: ConnectorInfo[]): { view: BureauView; reload: () => void; actions: Map<string, LiveAction>; doingNow: Map<string, LiveAction>; spent: Map<string, number> | null; settled: boolean; links: LinkBatch[] } {
  const [live, dispatch] = useReducer((s: typeof EMPTY_LIVE, e: Parameters<typeof reduceLive>[1]) => reduceLive(s, e, Date.now()), EMPTY_LIVE);
  // Action en cours de chaque IA : appliquée dès l'événement, sans attendre la scène.
  const [acts, dispatchAct] = useReducer((s: BureauLive, e: Parameters<typeof reduceBureauLive>[1]) => reduceBureauLive(s, e, Date.now()), EMPTY_BUREAU_LIVE);
  // Début de la dernière relecture complète : une action plus récente l'emporte sur l'état relu.
  const [polledAt, setPolledAt] = useState(0);
  const [snap, setSnap] = useState<Omit<Sources, "live" | "now" | "connectors">>({ agentic: null, engine: null, workflows: null, day: null, quotas: null });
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
  const known = useRef(snap);
  known.current = snap;
  const linkMemory = useRef(EMPTY_LINKS);
  const [links, setLinks] = useState<LinkBatch[]>([]);
  useEffect(() => {
    // Une réponse commencée avant l'ouverture, ou pendant une coupure, n'a laissé aucun événement :
    // on oublie les discussions suivies et on relit les conversations récentes.
    // Fins observées pendant la relecture : une réponse ou un tour déjà terminé n'est pas rejoué.
    let ended: Set<string> | null = null;
    const hydrate = async (): Promise<void> => {
      const seen = new Set<string>();
      ended = seen;
      setHydrating(true);
      // Des phases ont pu passer pendant la coupure : aucun relais depuis les meneurs d'avant.
      linkMemory.current = EMPTY_LINKS;
      dispatch({ type: "bureau.reset" });
      dispatchAct({ type: "bureau.reset" });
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
      dispatch(e);
      dispatchAct(e);
      const r = reduceLinks(linkMemory.current, e, known.current);
      linkMemory.current = r.memory;
      if (r.links.length) setLinks((l) => [...l.slice(-7), { seq: (l.at(-1)?.seq ?? 0) + 1, at: Date.now(), links: r.links }]);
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
      const [agentic, engine, workflows, day] = await Promise.all([
        // Seuls les runs actifs comptent : filtrés côté serveur, aucun n'est caché par l'historique.
        Promise.all([settle(api.bureau.agenticRuns("running"), parseAgentic), settle(api.bureau.agenticRuns("needs_confirm"), parseAgentic)])
          .then(([a, b]) => (a && b ? [...a, ...b] : null)),
        settle(api.bureau.engineRuns(), parseEngine), settle(api.bureau.workflows(), parseWorkflows), settle(api.day(), parseDay),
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
        workflows: workflows ?? s.workflows, day: day ?? s.day,
      }));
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
    // Run, mission, workflow ou demande à valider changé côté serveur : relu sans attendre.
    const offEvent = onServerEvent((e) => {
      const topic = liveTopic(e);
      if (topic === "tasks" || topic === "to_validate") refresh();
    });
    const offReconnect = onServerReconnect(() => { freshFrom = started + 1; setLoaded(false); refresh(); });
    return () => { alive = false; clearInterval(t1); clearInterval(t2); offEvent(); offReconnect(); refresh.stop(); refreshQuotas.stop(); };
  }, [tick]);
  // Bulle en attente de son tour (1,5 s par IA), ou action bientôt périmée : on revient à l'heure.
  useEffect(() => {
    const at = Date.now();
    const waits = [nextChange(acts, at), nextStale(acts, at)].filter((d): d is number => d !== null);
    if (!waits.length) return;
    const wait = Math.min(...waits);
    const t = setTimeout(() => setNow(Date.now()), wait + 10);
    return () => clearTimeout(t);
  }, [acts, now]);
  const view = useMemo(() => deriveBureau({ ...snap, connectors, live, now }), [snap, connectors, live, now]);
  // Bulles : au rythme de 1,5 s par IA ; « Qui fait quoi » : l'action réelle, tout de suite.
  const shown = (of: typeof currentAction): Map<string, LiveAction> => new Map(view.agents.flatMap((a) => {
    const act = shownAction(of(acts, a.key, now), { status: a.status, waitingRuns: waitingRuns(a.tasks, snap.engine) }, polledAt);
    return act ? [[a.key, act] as const] : [];
  }));
  const actions = useMemo(() => shown(currentAction), [view, acts, now, polledAt, snap.engine]);
  const doingNow = useMemo(() => shown(latestAction), [view, acts, now, polledAt, snap.engine]);
  return { view, reload: () => setTick((n) => n + 1), actions, doingNow, spent, settled: loaded && !hydrating, links };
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
  onSelect: (key: string) => void;
  onChef: () => void;
}

const makeLayer: MakeLayer = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return { ctx: c.getContext("2d") as CanvasRenderingContext2D, image: c };
};

function sceneLabel(a: AgentView): string {
  return `${a.name}, ${PLACE_LABEL[a.place]} : ${a.line}`;
}

const WAIT_VERBS = new Set(["feuvert", "question"]);
// Au repos, une IA est au repos (spec 023 §A.3, ligne 15) : sans tâche suivie ni action, pas de bulle.
const sceneContent = (a: AgentView, act: LiveAction | undefined): BubbleContent | null =>
  (act ? { text: actionText(act), icon: actionIcon(act) } : a.status === "idle" ? null : { text: a.bubble, icon: null });
const sceneWait = (a: AgentView, act: LiveAction | undefined): boolean => (act ? WAIT_VERBS.has(act.verb) : a.status === "waiting");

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
  const onScene = props.view.agents.filter((a) => a.look !== null);
  // Seule une IA encore dans la scène a une info-bulle (une plaque retirée ne prévient pas toujours).
  const tip = hushed ? null : [hover, focused].find((k) => k !== null && onScene.some((a) => a.key === k)) ?? null;
  // Une IA qui quitte la scène n'emporte ni survol ni focus (son nœud retiré ne prévient pas toujours).
  const present = onScene.map((a) => a.key).join(" ");
  useEffect(() => {
    const keys = present.split(" ");
    setHover((h) => (h && keys.includes(h) ? h : null));
    setFocused((f) => (f && keys.includes(f) ? f : null));
  }, [present]);

  // Places : recalculées à chaque nouvel état ; un changement de place lance la marche, sauf pendant
  // le chargement (rendu précédent compris : la première lecture n'est pas un changement d'état).
  const wasSettled = useRef(false);
  useEffect(() => {
    const animate = !latest.current.frozen && latest.current.settled && wasSettled.current;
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
      const key = id === YOU ? "vous" : onScene.find((a) => a.connectorId === id)?.key;
      const p = key ? anchors.current.get(key) : undefined;
      return p && { x: p.x, y: p.y + 6 };
    };
    const t = performance.now();
    for (const l of fresh.flatMap((b) => b.links)) {
      const a = at(l.from), b = at(l.to);
      if (a && b) flying.current = launch(flying.current, a, b, l.kind, t);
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
      // Une enveloppe en vol bouge comme une marche : 30 images/s.
      const walking = t !== null && ([...motions.current.values()].some((m) => isWalking(m, t)) || flying.current.length > 0);
      const lively = p.season === "noel" || p.view.agents.some((a) => (a.status === "working" && !a.stale) || a.status === "cooldown");
      const fps = sceneFps(p.frozen, walking, lively);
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
      const working = a.status === "working" && !a.stale;
      const pose = poseAt(m, working, t);
      const s = m.spot;
      if (!pose.walking && s.desk !== undefined) {
        occupied.push(s.desk);
        if (working) screens[s.desk] = "doc";
      }
      if (!pose.walking && s.south !== undefined) meetSouth.push(s.south);
      const box = spriteBox(s, pose);
      agents.push({
        id: a.key, color: LOOKS[look].color, sprite: (po, fr) => person(look, po, fr),
        x: pose.x, y: pose.y, pose: pose.pose, frame: pose.frame, h: box.h,
        chairBack: pose.seated && pose.pose === "back", mug: !pose.walking && s.mug === true, hourglass: !pose.walking && s.hourglass === true,
        selected: p.selected === a.key, dim: a.status === "unknown",
      });
      place(a.key, pose.x, pose.y, box.below, bubbleFloor(s, pose));
    }
    const chef = poseAt({ spot: CHEF_SPOT, path: null, start: 0, ms: 0 }, false, null);
    agents.push({
      id: `vous:${JSON.stringify(p.avatar)}`, color: YOU_COLOR, sprite: (po, fr) => avatarFigure(p.avatar, po, fr), x: chef.x, y: chef.y, pose: chef.pose, frame: chef.frame,
      h: spriteBox(CHEF_SPOT, chef).h, chairBack: false, mug: false, hourglass: false, selected: false, dim: false,
    });
    place("vous", chef.x, chef.y, spriteBox(CHEF_SPOT, chef).below);
    layoutBubbles();
    const envelopes = t === null ? [] : flying.current.map((e) => envelopeAt(e, t));
    flying.current = flying.current.filter((_, i) => envelopes[i] !== null);
    if (pointer.current) {
      const k = agentAt(p.view.agents, pointer.current)?.key ?? null;
      if (k !== hover) hoverTo(k);
    }
    drawScene(ctx, { night: p.night, season: p.season, screens, occupied, meetSouth, agents, envelopes: envelopes.filter((f) => f !== null) }, t, cache.current ??= sceneCache(makeLayer));
  };
  const draw = useRef(render);
  draw.current = render;

  // Bulles : au-dessus de leur personnage, bornées dans la scène, sans chevauchement entre elles ni sur plaques et personnages.
  const layoutBubbles = (): void => {
    const items: Array<{ el: HTMLElement; r: Rect; head: Rect }> = [];
    const plates: Rect[] = [];
    for (const { tag } of tags.current.values()) {
      const box = tag?.offsetParent, plate = tag?.firstElementChild;
      if (!box || !plate) continue;
      const b = box.getBoundingClientRect(), r = plate.getBoundingClientRect(), k = SCENE_W / Math.max(1, b.width);
      plates.push({ x: (r.left - b.left) * k, y: (r.top - b.top) * k, w: r.width * k, h: r.height * k });
    }
    // Les personnages aussi : une bulle ne cache ni le nom ni la silhouette d'une autre IA.
    for (const [key, at] of anchors.current) if (tags.current.get(key)?.tag) plates.push({ x: at.x - 8, y: at.y + 1, w: 16, h: 22 });
    for (const [key, at] of anchors.current) {
      const el = tags.current.get(key)?.bub;
      const box = el?.offsetParent as HTMLElement | null | undefined;
      if (!el || !box || el.hidden) continue;
      const k = SCENE_W / Math.max(1, box.offsetWidth);
      const w = el.offsetWidth * k, h = el.offsetHeight * k;
      const above = (y: number): Rect => clampRect({ x: at.x - w / 2, y: y - h * 1.33, w, h }, SCENE_W, SCENE_H);
      items.push({ el, r: above(at.floor), head: above(at.y) });
    }
    const far = (r: Rect, lift: number): boolean => Math.abs(lift) > r.h + 2;
    let lifts = resolveBubbleOverlaps(items.map((i) => i.r), 2, 1, plates);
    // Pas de place au-dessus de l'écran du poste : la bulle revient au-dessus de la tête plutôt que de s'effacer.
    if (items.some((it, i) => far(it.r, lifts[i]))) {
      items.forEach((it, i) => { if (far(it.r, lifts[i])) it.r = it.head; });
      lifts = resolveBubbleOverlaps(items.map((i) => i.r), 2, 1, plates);
    }
    // Une bulle chassée à plus d'une hauteur de bulle pointerait vers une autre IA : elle s'efface
    // (son texte reste dans « Qui fait quoi » et dans l'info-bulle).
    items.forEach(({ el, r }, i) => Object.assign(el.style, pct(r.x, r.y - lifts[i]), { visibility: far(r, lifts[i]) ? "hidden" : "" }));
  };

  const toScene = (e: React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SCENE_W, y: ((e.clientY - r.top) / r.height) * SCENE_H };
  };
  // Position dessinée (en marche comprise), pas la place d'arrivée.
  const agentAt = (agents: AgentView[], { x, y }: { x: number; y: number }): AgentView | undefined => agents.find((a) => {
    const at = a.look ? anchors.current.get(a.key) : undefined;
    return at !== undefined && x >= at.x - 12 && x <= at.x + 12 && y >= at.y - 1 && y <= at.y + 27;
  });
  const onClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const pt = toScene(e);
    const hit = agentAt(onScene, pt);
    if (hit) props.onSelect(hit.key);
    else if (pt.x >= CHEF_SPOT.x - 4 && pt.x <= CHEF_SPOT.x + 20 && pt.y >= CHEF_SPOT.y && pt.y <= CHEF_SPOT.y + 24) props.onChef();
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
    tags.current.set(key, cur);
  };
  const desc = `Plan du bureau. ${onScene.map(sceneLabel).join(". ")}.`;
  const chosen = onScene.find((a) => a.key === props.selected);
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
            <SceneBubble
              content={sceneContent(a, props.actions.get(a.key))}
              live={props.actions.has(a.key)}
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
                aria-label={sceneLabel(a)}
                aria-describedby={`v2-otip-${a.key}`}
                data-agent={a.key}
                data-status={a.status}
                onClick={() => props.onSelect(a.key)}
                onFocus={() => { setFocused(a.key); setHushed(false); }}
                onBlur={() => setFocused(null)}
              >
                {a.name}
              </button>
              <span role="tooltip" id={`v2-otip-${a.key}`} className="v2-otip" hidden={tip !== a.key}>
                <b>{a.name}</b>
                {(props.tips.get(a.key) ?? []).map(([k, v]) => <span key={k}><span>{k}</span>{v}</span>)}
              </span>
            </span>
          </span>
        ))}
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
  onOpen: (t: DayTarget) => void;
  onCancelled: () => void;
}

function TaskBlock({ task, onOpen, onCancelled }: TaskBlockProps): React.ReactElement {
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
  actions: Map<string, LiveAction>;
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
  return (
    <aside className="v2-roster" aria-labelledby="v2-roster-h">
      <div className="v2-roster__head">
        <h2 id="v2-roster-h">Qui fait quoi</h2>
        <span>{waitingText(waiting)}</span>
      </div>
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
                <b>{a.name}<span>{PLACE_LABEL[a.place]}</span></b>
                {/* La ligne relue (« Aucune tâche suivie… », pause, attente reprise) ne contredit pas l'action en cours (point de contrôle 1). */}
                {!superseded(a, props.actions.get(a.key)) && <span className="v2-rrow__line">{a.line}</span>}
                {props.actions.has(a.key) && <span className="v2-rrow__now">{rosterAction(props.actions.get(a.key) as LiveAction)}</span>}
              </span>
            </button>
            {open && a.tasks.map((t) => <TaskBlock key={t.id} task={t} onOpen={props.onOpen} onCancelled={props.onChanged} />)}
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
                {open && <TaskBlock task={t} onOpen={props.onOpen} onCancelled={props.onChanged} />}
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
  const { view, reload, actions: doing, doingNow, spent, settled, links } = useBureauData(connectors);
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
  const lastLinks = links.at(-1);
  useEffect(() => {
    const left = lastLinks ? lastLinks.at + MENTION_MS - Date.now() : 0;
    if (!lastLinks || !frozen || left <= 0) { setMention([]); return; }
    const name = (id: string): string | null => (id === YOU ? "Vous" : view.agents.find((a) => a.connectorId === id)?.name ?? null);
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
      {slot && !narrow ? createPortal(actions, slot) : actions}
      <div className="v2-bureau__wrap">
        {mode === "scene" && (
          <div className="v2-bureau__scene">
            <OfficeScene
              actions={doing}
              tips={tips}
              view={view}
              avatar={avatar}
              night={night}
              season={eventsOn ? season : null}
              frozen={frozen}
              settled={settled}
              selected={selected}
              links={links}
              onSelect={pick}
              onChef={() => setEditing(true)}
            />
            {frozen && <p className="v2-office-link" aria-live="polite">{mention.map((m) => <span key={`${lastLinks?.seq} ${m}`}>{m}</span>)}</p>}
            <p className="v2-office-note">
              <Info aria-hidden="true" />
              <span>Les IA ne bougent que sur un vrai événement de leur travail. Les validations se font dans À valider, jamais depuis la scène.</span>
              <button type="button" className="v2-link" onClick={() => setEditing(true)}>Modifier mon avatar</button>
            </p>
          </div>
        )}
        <Roster view={view} actions={doingNow} selected={selected} onSelect={pick} onOpen={onOpen} onInbox={onInbox} onChanged={reload} />
        {mode === "list" && (
          <p className="v2-office-note v2-office-note--list">
            <span className="v2-me-av" aria-hidden="true"><PixelSvg grid={avatarPortrait(avatar)} w={14} h={15} /></span>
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
