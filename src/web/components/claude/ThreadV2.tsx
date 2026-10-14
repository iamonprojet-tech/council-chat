// Interface v2, fil de la discussion (maquette design-v2, conversation.html) :
// la demande à droite dans une bulle ; en mode conseil, la synthèse du juge en
// tête, la lecture de consensus, puis l'avis de chaque IA en onglets ; sinon
// les réponses à la suite. Chaque message garde sa bulle actuelle (Markdown,
// pensées, bannières, « Repartir d'ici »), seule la mise en page change.

import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CheckCheck, Split, CircleHelp } from "lucide-react";
import type { Message } from "../../lib/types.ts";
import { consensusCardFromMessage, type ConsensusCard } from "../../lib/consensus_card.ts";
import { councilView, consensusView, groupTurns, judgeName, messageTime, roundBreak, type CouncilView, type Turn } from "../../lib/discuter_v2.ts";
import { useUIStore } from "../../store/uiStore.ts";
import { AIAvatar } from "../PixelAvatar.tsx";
import { QuestionBanner } from "../QuestionBanner.tsx";
import { ROUND_LABELS, SafeMessageBubble } from "../ChatThread.tsx";

type Fork = ((messageId: string) => void) | undefined;

const roundLabel = (round: number): string => ROUND_LABELS[round] ?? `Round ${round}`;

export interface ThreadV2Props {
  /** Jamais vide : l'état vide a son propre écran. */
  messages: Message[];
  onFork?: (messageId: string) => void;
}

export function ThreadV2({ messages, onFork }: ThreadV2Props): React.ReactElement {
  const showThinking = useUIStore((s) => s.showThinking);
  const ref = useRef<HTMLDivElement>(null);
  // Référence stable, comme dans ChatThread : le parent recrée `onFork` à
  // chaque chunk, ce qui cassait la mémoïsation de toutes les bulles.
  const forkRef = useRef(onFork);
  forkRef.current = onFork;
  const stableFork = useCallback((id: string) => (forkRef.current as (messageId: string) => void)(id), []);
  const fork = onFork ? stableFork : undefined;
  const last = messages[messages.length - 1];
  const turns = groupTurns(messages);
  const lastTurn = turns[turns.length - 1].key;
  // Une nouvelle demande (ou une discussion qu'on ouvre) se lit depuis son
  // début ; ensuite, le fil ne suit les réponses que si l'on est déjà au fond
  // (on peut relire plus haut pendant le streaming).
  // « Au fond » se relève à chaque défilement, donc AVANT qu'un chunk agrandisse
  // le fil : un gros ajout ne fait pas décrocher le suivi.
  const seen = useRef<string | null>(null);
  const atBottom = useRef(false);
  useEffect(() => {
    const box = ref.current!.closest(".bclaude__scroll") as HTMLElement;
    const onScroll = (): void => {
      atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
    };
    box.addEventListener("scroll", onScroll);
    return () => box.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    const box = ref.current!.closest(".bclaude__scroll") as HTMLElement;
    if (seen.current !== lastTurn) {
      seen.current = lastTurn;
      const all = ref.current!.querySelectorAll<HTMLElement>(".v2-turn");
      all[all.length - 1].scrollIntoView({ block: "start" });
      // Un tour court tient dans la fenêtre sans défiler : il est déjà « au fond ».
      atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
      return;
    }
    if (atBottom.current) box.scrollTop = box.scrollHeight;
  }, [lastTurn, messages.length, last.content.length]);
  return (
    <div className="v2-thread" ref={ref}>
      {turns.map((turn) => (
        <TurnV2 key={turn.key} turn={turn} showThinking={showThinking} onFork={fork} />
      ))}
      <QuestionBanner key={last.conversation_id} conversationId={last.conversation_id} refreshKey={`${messages.length}:${last.status}`} />
    </div>
  );
}

interface TurnProps {
  turn: Turn;
  showThinking: boolean;
  onFork: Fork;
}

function TurnV2({ turn, showThinking, onFork }: TurnProps): React.ReactElement {
  const council = councilView(turn.replies);
  return (
    <div className="v2-turn">
      {turn.user && (
        <div className="v2-umsg" data-author="user">
          <div className="v2-umsg__bubble">{turn.user.content}</div>
          <p className="v2-umsg__meta">
            Vous, {messageTime(turn.user.created_at)}
            {onFork && turn.user.status === "done" && <ForkButton id={turn.user.id} onFork={onFork} />}
          </p>
        </div>
      )}
      {council ? (
        <CouncilAnswer view={council} showThinking={showThinking} onFork={onFork} />
      ) : (
        turn.replies.map((m, i) => (
          <Fragment key={m.id}>
            {roundBreak(turn.replies, i) && <div className="round-sep">{roundLabel(m.round)}</div>}
            <Reply m={m} showThinking={showThinking} onFork={onFork} />
          </Fragment>
        ))
      )}
    </div>
  );
}

interface ForkButtonProps {
  id: string;
  onFork: (messageId: string) => void;
}

function ForkButton({ id, onFork }: ForkButtonProps): React.ReactElement {
  return (
    <button type="button" className="v2-link" onClick={() => onFork(id)} title="Nouvelle conversation reprenant le fil jusqu'à ce message">
      Repartir d’ici
    </button>
  );
}

interface ReplyProps {
  m: Message;
  showThinking: boolean;
  onFork: Fork;
}

/** Réponse d'une IA, message système, ou verdict de la porte de consensus. */
function Reply({ m, showThinking, onFork }: ReplyProps): React.ReactElement {
  const card = consensusCardFromMessage(m);
  if (card) return <ConsensusV2 card={card} />;
  return <SafeMessageBubble m={m} showThinking={showThinking} onFork={onFork} />;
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
  showThinking: boolean;
  onFork: Fork;
}

function CouncilAnswer({ view, showThinking, onFork }: CouncilProps): React.ReactElement {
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
            <h2>Synthèse de {opinions.length} IA</h2>
            <span className="v2-avs">
              {opinions.map((o) => <span key={o.authorId} className="v2-avatar v2-avatar--20"><AIAvatar id={o.authorId} /></span>)}
            </span>
            <span className="v2-muted">par {judgeName(synthesis)}, juge</span>
          </div>
          <div className="v2-answer__lead">
            <SafeMessageBubble m={synthesis} showThinking={showThinking} onFork={onFork} />
          </div>
        </>
      )}
      {note && (
        <p className="v2-consensus__note">
          {note.content}
          {onFork && note.status === "done" && <ForkButton id={note.id} onFork={onFork} />}
        </p>
      )}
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
                {current.messages.length > 1 && <p className="v2-opinion__round">{roundLabel(m.round)}</p>}
                <SafeMessageBubble m={m} showThinking={showThinking} onFork={onFork} />
              </Fragment>
            ))}
          </div>
        </div>
      )}
      {view.rest.map((m) => <Reply key={m.id} m={m} showThinking={showThinking} onFork={onFork} />)}
    </article>
  );
}
