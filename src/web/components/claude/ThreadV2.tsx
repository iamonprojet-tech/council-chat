// Interface v2, fil de la discussion (maquette design-v2, conversation.html) :
// la demande à droite dans une bulle ; en mode conseil, la synthèse du juge en
// tête, la lecture de consensus, puis l'avis de chaque IA en onglets ; sinon
// les réponses à la suite. Chaque message garde sa bulle actuelle (Markdown,
// pensées, bannières), seule la mise en page change ; les actions (Copier,
// Repartir d'ici) sont dans une barre sous chaque réponse, une seule par
// réponse du conseil.

import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertTriangle, Check, CheckCheck, ChevronDown, Copy, GitBranch, Pencil, RotateCcw, Split, CircleHelp } from "lucide-react";
import { modelsForEstimate, useModelStore } from "../../store/modelStore.ts";
import type { ConnectorInfo, Message, Mode } from "../../lib/types.ts";
import { consensusCardFromMessage, type ConsensusCard } from "../../lib/consensus_card.ts";
import { consensusView, councilNote, councilRound, councilView, errorCause, failedReply, groupTurns, judgeName, messageTime, progressText, recordedCast, relaunchCost, roundBreak, type CouncilView, type RoundProgress, type Turn } from "../../lib/discuter_v2.ts";
import { useUIStore } from "../../store/uiStore.ts";
import { AIAvatar } from "../PixelAvatar.tsx";
import { QuestionBanner } from "../QuestionBanner.tsx";
import { SafeMessageBubble } from "../ChatThread.tsx";
import { MessageFiles, MessageFilesProvider } from "../MessageFiles.tsx";
import { MediaRequestCard } from "../MediaRequestCard.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { MissionDelivery } from "./MissionDelivery.tsx";
import { ScrollToEnd } from "./ScrollToEnd.tsx";

/** Choix de « Relancer avec… » : une autre IA, ou le débat de l'équipe. */
export interface RelaunchChoice {
  label: string;
  over: { mode: Mode; participantIds: string[] };
}

/** Actions des barres, stables d'un rendu à l'autre (les tours sont mémoïsés). */
interface Acts {
  fork?: (messageId: string) => void;
  relaunch?: (ask: Message, edit: boolean, over?: RelaunchChoice["over"]) => void;
  choices: () => RelaunchChoice[];
  /** Coût estimé de la relance de `ask` avec ce choix. */
  cost: (ask: Message, over: RelaunchChoice["over"]) => string | null;
}


/** Même seuil que ChatThread : au-delà, seuls les tours visibles sont montés. */
const VIRT_THRESHOLD = 50;
const TURN_GAP = 44;

export interface ThreadV2Props {
  connectors?: ConnectorInfo[];
  /** Jamais vide : l'état vide a son propre écran. */
  messages: Message[];
  onFork?: (messageId: string) => void;
  /** Relancer (`edit` faux) ou corriger (`edit` vrai) la demande d'un tour. */
  onRelaunch?: (userMessageId: string, text: string, edit: boolean, over?: RelaunchChoice["over"]) => void;
  relaunchWith?: RelaunchChoice[];
  /** Un tour tourne : ligne d'avancement sous la réponse en cours. */
  busy?: boolean;
  /** Dernier `round.start` du débat en cours, `null` hors débat. */
  progress?: RoundProgress | null;
}

export function ThreadV2({ connectors = [], messages, onFork, onRelaunch, relaunchWith, busy, progress }: ThreadV2Props): React.ReactElement {
  const selectedModels = useModelStore(s => s.models);
  const models = modelsForEstimate(selectedModels, connectors, connectors.map(c => c.id));
  const showThinking = useUIStore((s) => s.showThinking);
  const ref = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  // Références stables, comme dans ChatThread : le parent recrée ses rappels à
  // chaque chunk, ce qui cassait la mémoïsation de toutes les bulles.
  const latest = useRef({ onFork, onRelaunch, relaunchWith, messages });
  latest.current = { onFork, onRelaunch, relaunchWith, messages };
  const canFork = onFork !== undefined;
  const canRelaunch = onRelaunch !== undefined;
  // Les choix changent (une IA en échec écartée, puis rétablie) : les tours se redessinent.
  const choiceKey = (relaunchWith ?? []).map((c) => c.label).join("|");
  const acts = useMemo<Acts>(() => ({
    fork: canFork ? (id) => latest.current.onFork!(id) : undefined,
    relaunch: canRelaunch ? (ask, edit, over) => latest.current.onRelaunch!(ask.id, ask.content, edit, over) : undefined,
    choices: () => latest.current.relaunchWith ?? [],
    cost: (ask, over) => relaunchCost(latest.current.messages, ask, over, models),
  }), [canFork, canRelaunch, choiceKey, JSON.stringify(models)]);
  const last = messages[messages.length - 1];
  const turns = groupTurns(messages);
  const lastTurn = turns[turns.length - 1].key;
  // Une nouvelle demande (ou une discussion qu'on ouvre) se lit depuis son
  // début ; ensuite, le fil suit tout ce qui l'agrandit (chunks, fin de
  // réponse, questions posées) seulement si l'on était déjà au fond : on peut
  // relire plus haut pendant le streaming. « Au fond » se relève à chaque
  // défilement, donc AVANT qu'un ajout agrandisse le fil.
  const atBottom = useRef(false);
  const virt = messages.length >= VIRT_THRESHOLD;
  // Position du fil dans la zone qui défile (au-dessus : la marge de la colonne).
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const box = ref.current!.closest(".bclaude__scroll") as HTMLElement;
    setMargin(ref.current!.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop);
  }, []);
  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => (ref.current ? ref.current.closest(".bclaude__scroll") : null),
    estimateSize: () => 400,
    overscan: 3,
    scrollMargin: margin,
    getItemKey: (i) => turns[i].key,
    enabled: virt,
  });
  useEffect(() => {
    const box = ref.current!.closest(".bclaude__scroll") as HTMLElement;
    const onScroll = (): void => {
      atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
    };
    const grow = new ResizeObserver(() => {
      if (atBottom.current) box.scrollTop = box.scrollHeight;
    });
    box.addEventListener("scroll", onScroll);
    grow.observe(ref.current!);
    grow.observe(box); // Le composer grandit pendant la saisie et réduit la fenêtre du fil.
    return () => {
      box.removeEventListener("scroll", onScroll);
      grow.disconnect();
    };
  }, []);
  useEffect(() => {
    const box = ref.current!.closest(".bclaude__scroll") as HTMLElement;
    if (virt) {
      virtualizer.scrollToIndex(turns.length - 1, { align: "start" });
    } else {
      const all = ref.current!.querySelectorAll<HTMLElement>(".v2-turn");
      all[all.length - 1].scrollIntoView({ block: "start" });
    }
    // Un tour court tient dans la fenêtre sans défiler : il est déjà « au fond ».
    atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  }, [lastTurn]);
  return (
    <MessageFilesProvider messages={messages}>
    <div className="v2-thread" ref={ref}>
      {virt ? (
        <div className="v2-thread__window" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              className="v2-thread__item"
              style={{ transform: `translateY(${v.start - margin}px)`, paddingTop: v.index > 0 ? TURN_GAP : 0 }}
            >
              <MemoTurn turn={turns[v.index]} last={v.index === turns.length - 1} showThinking={showThinking} acts={acts} />
            </div>
          ))}
        </div>
      ) : (
        turns.map((turn, i) => <MemoTurn key={turn.key} turn={turn} last={i === turns.length - 1} showThinking={showThinking} acts={acts} />)
      )}
      {busy && (
        // Seul le texte s'annonce ; le décompte, chaque seconde, se tait.
        <p className="v2-progress">
          <span className="v2-live" aria-hidden="true" />
          <span><span role="status">{progressText(progress ?? null, turns[turns.length - 1].replies)}</span> · <Elapsed key={lastTurn} /></span>
        </p>
      )}
      <QuestionBanner key={last.conversation_id} conversationId={last.conversation_id} refreshKey={`${messages.length}:${last.status}`} />
      <div ref={end} className="v2-thread__end" />
      <ScrollToEnd end={end} />
    </div>
    </MessageFilesProvider>
  );
}

interface TurnProps {
  turn: Turn;
  /** Dernier tour : ses actions restent visibles sans survol. */
  last: boolean;
  showThinking: boolean;
  acts: Acts;
}

function TurnV2({ turn, last, showThinking, acts }: TurnProps): React.ReactElement {
  const council = councilView(turn.replies);
  return (
    <div className="v2-turn" data-last={last || undefined}>
      {turn.user && (
        <div className="v2-umsg" data-author="user">
          <div className="v2-umsg__bubble">{turn.user.content}</div>
          <MessageFiles message={turn.user} />
          <p className="v2-umsg__meta">Vous, {messageTime(turn.user.created_at)}</p>
        </div>
      )}
      {council ? (
        <CouncilAnswer view={council} ask={turn.user} showThinking={showThinking} acts={acts} />
      ) : (
        turn.replies.map((m, i) => (
          <Fragment key={m.id}>
            {roundBreak(turn.replies, i) && <div className="round-sep">{councilRound(m.round)}</div>}
            {failedReply(m) ? <ErrorCard m={m} ask={turn.user} acts={acts} /> : <Reply m={m} showThinking={showThinking} />}
            {typeof m.meta.engine_run_id === "string" && m.status === "done" && <MissionDelivery runId={m.meta.engine_run_id} />}
            {m.meta.media_request != null && m.status === "done" && <MediaRequestCard m={m} />}
            {m.role !== "system" && !failedReply(m) && <MessageActions m={m} ask={turn.user} acts={acts} />}
          </Fragment>
        ))
      )}
    </div>
  );
}

/** Un tour ne se redessine que si l'un de ses messages a changé (le streaming
 * ne touche que le dernier). */
const MemoTurn = memo(TurnV2, (a, b) =>
  a.last === b.last && a.showThinking === b.showThinking && a.acts === b.acts && a.turn.user === b.turn.user &&
  a.turn.replies.length === b.turn.replies.length && a.turn.replies.every((m, i) => m === b.turn.replies[i]));

interface MessageActionsProps {
  /** Le message copié, et le point de départ de « Repartir d'ici ». */
  m: Message;
  /** La demande du tour : ce que Relancer renvoie et Corriger pré-remplit. */
  ask: Message | null;
  acts: Acts;
}

/**
 * Barre d'actions d'une réponse : révélée au survol et au focus, toujours
 * visible sur la dernière réponse et au tactile (v2.css). Pendant l'écriture,
 * sa hauteur est déjà réservée : le fil ne saute pas quand elle apparaît.
 * Idée reprise de LibreChat (client/src/components/Chat/Messages/styles.ts).
 */
function MessageActions({ m, ask, acts }: MessageActionsProps): React.ReactElement {
  // Retour de la copie, affiché deux secondes : réussie, ou refusée par le navigateur.
  const [copied, setCopied] = useState<"Copié" | "Copie impossible" | null>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  // Seule l'écriture réserve la place ; une réponse arrêtée ou en échec garde ses actions.
  if (m.status === "pending" || m.status === "streaming") return <div className="v2-actions" aria-hidden="true" />;
  const copy = (): void => {
    // `clipboard` manque hors contexte sécurisé : l'appel lève avant toute promesse.
    Promise.resolve().then(() => navigator.clipboard.writeText(m.content))
      .then(() => setCopied("Copié"), () => setCopied("Copie impossible"));
  };
  return (
    <div className="v2-actions" role="group" aria-label={`Actions sur la réponse de ${m.author_name}`}>
      {m.content.trim() && (
        <button type="button" className="v2-quiet v2-quiet--sm" onClick={copy}>
          {copied === "Copié" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied ?? "Copier"}</span>
        </button>
      )}
      {/* Une sortie locale (/search) n'est pas en base : ni relance ni reprise. */}
      {acts.relaunch && ask && !m.meta?.local && (
        <>
          <button type="button" className="v2-quiet v2-quiet--sm" onClick={() => acts.relaunch!(ask, false)}>
            <RotateCcw aria-hidden="true" /><span>Relancer</span>
          </button>
          <span className="v2-actions__more">
            <button type="button" className="v2-quiet v2-quiet--sm v2-tip" data-tip="Relancer avec…" aria-haspopup="menu" aria-expanded={menu} aria-label="Relancer avec…" onClick={() => setMenu((v) => !v)}>
              <ChevronDown aria-hidden="true" />
            </button>
            {menu && <RelaunchMenu choices={acts.choices()} cost={(over) => acts.cost(ask, over)} onPick={(over) => { setMenu(false); acts.relaunch!(ask, false, over); }} onClose={() => setMenu(false)} />}
          </span>
          <button type="button" className="v2-quiet v2-quiet--sm" onClick={() => acts.relaunch!(ask, true)}>
            <Pencil aria-hidden="true" /><span>Corriger la demande</span>
          </button>
        </>
      )}
      {acts.fork && !m.meta?.local && (
        <button type="button" className="v2-quiet v2-quiet--sm" onClick={() => acts.fork!(m.id)}>
          <GitBranch aria-hidden="true" /><span>Repartir d’ici</span>
        </button>
      )}
    </div>
  );
}

interface RelaunchMenuProps {
  choices: RelaunchChoice[];
  /** Coût estimé d'une relance avec ce choix. */
  cost: (over: RelaunchChoice["over"]) => string | null;
  /** Texte du menu sans choix. */
  empty?: string;
  onPick: (over: RelaunchChoice["over"]) => void;
  onClose: () => void;
}

/**
 * Menu « Relancer avec… » : flèches pour se déplacer ; Échap (où qu'il soit
 * pressé), un clic dehors ou le focus qui le quitte le ferment. Chaque choix
 * dit ce qu'il coûtera avant d'être pris.
 */
function RelaunchMenu({ choices, cost, empty = "Aucune IA disponible.", onPick, onClose }: RelaunchMenuProps): React.ReactElement {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Menu vide : c'est lui qui prend le focus, pour qu'Échap le ferme.
    (box.current!.querySelector<HTMLElement>("[role=menuitem]") ?? box.current!).focus();
    const onDown = (e: MouseEvent): void => {
      if (!box.current!.parentElement!.contains(e.target as Node)) onClose();
    };
    // Au niveau du document : tant que le menu est là, la zone de saisie ignore Échap.
    const onEsc = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      onClose();
      (box.current!.previousElementSibling as HTMLElement).focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, []);
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...box.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length > 0) {
      e.preventDefault();
      items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  };
  // Tab ou un clic ailleurs : le menu se ferme (son bouton, lui, le referme au clic).
  const onBlur = (e: React.FocusEvent<HTMLDivElement>): void => {
    if (!box.current!.parentElement!.contains(e.relatedTarget as Node | null)) onClose();
  };
  return (
    <div ref={box} className="v2-menu" role="menu" aria-label="Relancer avec" tabIndex={-1} onKeyDown={onKey} onBlur={onBlur}>
      {choices.length === 0 && <p className="v2-menu__empty">{empty}</p>}
      {choices.map((c) => (
        <button key={c.label} type="button" role="menuitem" className="v2-menu__item" tabIndex={-1} onClick={() => onPick(c.over)}>
          {c.label} <span className="v2-menu__cost">{cost(c.over)}</span>
        </button>
      ))}
    </div>
  );
}

const interrupted = (m: Message): boolean => m.status === "error" && m.meta?.user_aborted === true;

/**
 * Réponse en erreur : distincte d'une réponse, la cause en une phrase (le
 * détail technique replié), et deux reprises : Relancer la demande, ou la
 * demander à une autre IA.
 */
function ErrorCard({ m, ask, acts }: MessageActionsProps): React.ReactElement {
  const [menu, setMenu] = useState(false);
  const { cause, detail } = errorCause(m.content);
  // Sans l'IA qui a échoué : ni seule, ni dans le débat (qui n'a de sens qu'à deux au moins).
  const others = (): RelaunchChoice[] => acts.choices().flatMap((c): RelaunchChoice[] => {
    const ids = c.over.participantIds.filter((id) => id !== m.author_id);
    if (ids.length === 0 || (c.over.mode === "debate" && ids.length < 2)) return [];
    return [c.over.mode === "debate" ? { label: `Le débat (${ids.length} IA)`, over: { mode: "debate", participantIds: ids } } : c];
  });
  // Une IA en échec est écartée tant qu'un test ne l'a pas rétablie : Relancer, qui rejoue
  // l'équipe de la demande, serait refusé si l'une d'elles n'est plus choisissable.
  const ready = new Set(acts.choices().flatMap((c) => (c.over.mode === "direct" ? c.over.participantIds : [])));
  const cast = recordedCast(ask ?? undefined, (id) => ready.has(id));
  const retry = cast ? cast.unavailable.length === 0 : ready.has(m.author_id);
  return (
    <section className="v2-error" aria-label={`Erreur de ${m.author_name}`}>
      <p className="v2-error__head"><AlertTriangle aria-hidden="true" />{m.author_name} n’a pas pu répondre</p>
      <p className="v2-error__cause">{cause}</p>
      {detail && (
        <details className="v2-error__detail">
          <summary>Détail technique</summary>
          <code>{detail}</code>
        </details>
      )}
      {acts.relaunch && ask && (
        <div className="v2-error__acts">
          {retry && (
            <button type="button" className="v2-btn" onClick={() => acts.relaunch!(ask, false)}>
              <RotateCcw aria-hidden="true" /> Relancer
            </button>
          )}
          <span className="v2-actions__more">
            <button type="button" className="v2-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
              Demander à une autre IA
            </button>
            {menu && <RelaunchMenu choices={others()} cost={(over) => acts.cost(ask, over)} empty="Aucune autre IA disponible." onPick={(over) => { setMenu(false); acts.relaunch!(ask, false, over); }} onClose={() => setMenu(false)} />}
          </span>
        </div>
      )}
    </section>
  );
}

interface ReplyProps {
  m: Message;
  showThinking: boolean;
}

/** Réponse d'une IA, message système, ou verdict de la porte de consensus. */
function Reply({ m, showThinking }: ReplyProps): React.ReactElement {
  const card = consensusCardFromMessage(m);
  if (card) return <ConsensusV2 card={card} />;
  return <SafeMessageBubble m={m} showThinking={showThinking} />;
}

interface ConsensusV2Props {
  card: ConsensusCard;
}

function ConsensusV2({ card }: ConsensusV2Props): React.ReactElement {
  const v = consensusView(card);
  const Icon = card.tone === "agree" ? CheckCheck : card.tone === "disagree" ? Split : CircleHelp;
  return (
    <section className="v2-consensus" aria-label={card.title}>
      <h3><Icon aria-hidden="true" />{v.heading}</h3>
      {v.points.length > 0 && <ul>{v.points.map((p, i) => <li key={`${i}-${p}`}>{p}</li>)}</ul>}
      <p className="v2-consensus__who">
        {v.verdicts.map((r, i) => (
          <span key={`${r.id}-${i}`}><span className="v2-avatar v2-avatar--16"><AIAvatar id={r.id} /></span>{r.text}</span>
        ))}
      </p>
    </section>
  );
}

interface CouncilProps {
  view: CouncilView;
  ask: Message | null;
  showThinking: boolean;
  acts: Acts;
}

function CouncilAnswer({ view, ask, showThinking, acts }: CouncilProps): React.ReactElement {
  const [picked, setPicked] = useState<string | null>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const { synthesis, note, opinions } = view;
  const current = opinions.find((o) => o.authorId === picked) ?? opinions.find((o) => o.authorId === view.current);
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const at = opinions.findIndex((o) => o === current);
    const next = (at + (e.key === "ArrowRight" ? 1 : opinions.length - 1)) % opinions.length;
    setPicked(opinions[next].authorId);
    tabs.current[next]!.focus();
  };
  return (
    <article className="v2-answer" aria-label="Réponse de boby">
      {synthesis && (
        <>
          <div className="v2-answer__head">
            <img src="/favicon.svg" alt="" width={22} height={22} />
            <h2>Synthèse par {judgeName(synthesis)}</h2>
            <span className="v2-avs">
              {opinions.map((o) => <span key={o.authorId} className="v2-avatar v2-avatar--20"><AIAvatar id={o.authorId} /></span>)}
            </span>
          </div>
          <div className="v2-answer__lead">
            {failedReply(synthesis) ? <ErrorCard m={synthesis} ask={ask} acts={acts} /> : <SafeMessageBubble m={synthesis} showThinking={showThinking} />}
          </div>
        </>
      )}
      {note && <p className="v2-consensus__note">{councilNote(note.content)}</p>}
      {/* La barre ferme la synthèse, après sa ligne de verdict ; une synthèse en échec n'a que sa carte. */}
      {synthesis && !failedReply(synthesis) && <MessageActions m={synthesis} ask={ask} acts={acts} />}
      {current && (
        <div className="v2-opinions">
          <h3 className="v2-h2">L’avis de chaque IA</h3>
          <div className="v2-tabs" role="tablist" aria-label="Avis par IA" onKeyDown={onKey}>
            {opinions.map((o, i) => (
              <button
                key={o.authorId}
                ref={(el) => { tabs.current[i] = el; }}
                type="button"
                role="tab"
                id={`v2-tab-${o.messages[0].id}`}
                className="v2-tab"
                aria-selected={o === current}
                aria-controls={`v2-panel-${o.messages[0].id}`}
                tabIndex={o === current ? 0 : -1}
                onClick={() => setPicked(o.authorId)}
              >
                <span className="v2-avatar v2-avatar--20"><AIAvatar id={o.authorId} /></span>
                {o.name}
                {o.judge && <small>juge</small>}
              </button>
            ))}
          </div>
          <div className="v2-opinion" role="tabpanel" id={`v2-panel-${current.messages[0].id}`} aria-labelledby={`v2-tab-${current.messages[0].id}`}>
            {current.messages.map((m) => (
              <Fragment key={m.id}>
                {current.messages.length > 1 && <p className="v2-opinion__round">{councilRound(m.round)}</p>}
                {failedReply(m) ? <ErrorCard m={m} ask={ask} acts={acts} /> : <SafeMessageBubble m={m} showThinking={showThinking} />}
              </Fragment>
            ))}
            {/* Sans synthèse (débat arrêté avant le juge), la barre suit l'avis affiché. */}
            {!synthesis && !failedReply(current.messages[current.messages.length - 1]) && <MessageActions key={current.messages[current.messages.length - 1].id} m={current.messages[current.messages.length - 1]} ask={ask} acts={acts} />}
          </div>
        </div>
      )}
      {view.rest.map((m) => (
        <Fragment key={m.id}>
          <Reply m={m} showThinking={showThinking} />
          {/* Hors tour : rien à relancer, la demande du tour est celle du conseil. */}
          {m.role !== "system" && <MessageActions m={m} ask={null} acts={acts} />}
        </Fragment>
      ))}
    </article>
  );
}
