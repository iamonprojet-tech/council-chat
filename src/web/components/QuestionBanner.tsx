// Spec 006 — bannière des questions ouvertes d'une conversation, sous le
// dernier message : la question (texte brut, jamais interprétée), ses options
// en boutons, un champ de réponse libre. La réponse est posée côté serveur
// comme message utilisateur et arrive par la WebSocket comme tout message.

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { errorMessage } from "../lib/api_error.ts";
import { ANSWER_MAX_CHARS, answerDraftError, askedAgo, type HumanQuestion } from "../lib/ask_human.ts";
import { decidedLine } from "../lib/decision_card.ts";
import { CardStack } from "./ui/card-stack.tsx";
import { DECISION_SURFACE, DecidedLine, DecisionCard } from "./ui/decision-card.tsx";
import { Textarea } from "./ui/textarea.tsx";
import { useV3 } from "./claude/useV3.ts";
import { coalesce, liveTopic } from "../lib/live_refresh.ts";
import { onServerEvent, onServerReconnect } from "../lib/ws.ts";

/** Carte d'une question : présentation pure, rendue aussi côté SSR (laboratoire UI). */
export function QuestionCard(props: {
  question: HumanQuestion;
  draft: string;
  busy: boolean;
  error: string | null;
  onDraft: (text: string) => void;
  onAnswer: (text: string) => void;
  now?: number;
}): React.ReactElement {
  const { question, draft, busy, error, onDraft, onAnswer } = props;
  return (
    <section className="wf-banner wf-banner--pending question-banner" aria-label="Question en attente de ta réponse">
      <div className="wf-banner__head">
        <span className="wf-banner__title">❓ Une IA te pose une question</span>
        <span className="wf-banner__ttl">posée {askedAgo(question.created_at, props.now)}</span>
      </div>
      <p className="question-banner__text">{question.question}</p>
      {question.options.length > 0 && (
        <div className="wf-banner__actions question-banner__options" role="group" aria-label="Options proposées">
          {question.options.map((option, index) => (
            <button
              key={`${index}-${option}`}
              type="button"
              className="btn btn--xs"
              disabled={busy}
              onClick={() => onAnswer(option)}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="question-banner__form"
        onSubmit={(e) => { e.preventDefault(); onAnswer(draft); }}
      >
        <textarea
          className="question-banner__input"
          aria-label="Ta réponse"
          placeholder="Réponse libre…"
          rows={2}
          maxLength={ANSWER_MAX_CHARS}
          value={draft}
          disabled={busy}
          onChange={(e) => onDraft(e.target.value)}
        />
        <button type="submit" className="wf-banner__btn-approve" disabled={busy || answerDraftError(draft) !== null}>
          {busy ? "…" : "Répondre"}
        </button>
      </form>
      {error && <div className="wf-banner__err" role="alert">{error}</div>}
    </section>
  );
}

export function QuestionBanner(props: {
  conversationId: string;
  /** Change quand le fil bouge (nouveau message, fin de tour) : on relit la liste. */
  refreshKey: string;
}): React.ReactElement | null {
  const { conversationId, refreshKey } = props;
  const [questions, setQuestions] = useState<HumanQuestion[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const v3 = useV3();
  const [answered, setAnswered] /* v3 : repliées en « Répondu à 16 h 20 » */ = useState<Array<{ id: string; title: string; line: string }>>([]);

  // Un chargement n'est appliqué que s'il est encore le dernier demandé : au
  // changement de fil ou de refreshKey, la réponse tardive du précédent est
  // ignorée (sinon les questions du fil A pouvaient s'afficher sous le fil B).
  const load = useCallback(async (stale: () => boolean = () => false) => {
    const r = await api.questions.list({ status: "pending", conversationId });
    if (stale() || !r.ok) return;
    setQuestions(r.questions.filter((q) => q.conversation_id === conversationId));
  }, [conversationId]);

  useEffect(() => {
    let stale = false;
    load(() => stale).catch(() => { /* la bannière n'est qu'un confort : silence */ });
    return () => { stale = true; };
  }, [load, refreshKey]);

  // Une question posée en cours de réponse (ex. accord avant un clic du navigateur) n'ajoute aucun message au fil : on l'apprend par l'événement.
  useEffect(() => {
    const refresh = coalesce(() => load());
    const off = onServerEvent((e) => { if (liveTopic(e) === "to_validate") refresh(); });
    const offReconnect = onServerReconnect(refresh);
    return () => { off(); offReconnect(); refresh.stop(); };
  }, [load]);

  const answer = useCallback(async (q: HumanQuestion, text: string) => {
    const problem = answerDraftError(text);
    if (problem) {
      setErrors((e) => ({ ...e, [q.id]: problem }));
      return;
    }
    setBusyId(q.id);
    try {
      const r = await api.questions.answer(q.id, text.trim());
      if (!r.ok) {
        setErrors((e) => ({ ...e, [q.id]: r.error ?? "réponse refusée" }));
        // 409 : déjà répondue ailleurs (Telegram) → la bannière se rafraîchit.
        await load();
        return;
      }
      setQuestions((list) => list.filter((x) => x.id !== q.id));
      setAnswered((list) => [{ id: q.id, title: q.question, line: decidedLine("answered", new Date()) }, ...list].slice(0, 3));
      setDrafts((d) => { const next = { ...d }; delete next[q.id]; return next; });
      setErrors((e) => { const next = { ...e }; delete next[q.id]; return next; });
    } catch (err) {
      setErrors((e) => ({ ...e, [q.id]: errorMessage(err) }));
    } finally {
      setBusyId(null);
    }
  }, [load]);

  if (v3) {
    return questions.length === 0 && answered.length === 0 ? null : (
      <div className="mx-auto! my-3! flex w-full max-w-[720px] flex-col gap-2" data-slot="thread-decisions">
        {answered.map((a) => <DecidedLine key={a.id} line={a.line} title={a.title} />)}
        <CardStack getKey={(q) => q.id} items={[...questions].sort((a, b) => a.created_at.localeCompare(b.created_at))} surfaceClassName={DECISION_SURFACE}>
          {(q) => {
            const [draft, busy] = [drafts[q.id] ?? "", busyId === q.id];
            return (
              <DecisionCard busy={busy} error={errors[q.id] ?? null} meta={`Question · posée ${askedAgo(q.created_at)}`}
                onOption={(o) => void answer(q, o)} onPrimary={() => void answer(q, draft)} options={q.options}
                primary="Répondre" primaryDisabled={busy || answerDraftError(draft) !== null} title={q.question}>
                <Textarea aria-label="Votre réponse" className="w-full" disabled={busy} maxLength={ANSWER_MAX_CHARS}
                  onChange={(e) => setDrafts((d) => ({ ...d, [q.id]: e.target.value }))} placeholder="Ou écrivez votre réponse" rows={2} value={draft} />
              </DecisionCard>
            );
          }}
        </CardStack>
      </div>
    );
  }

  if (questions.length === 0) return null;

  return (
    <div className="question-banners">
      {questions.map((q) => (
        <QuestionCard
          key={q.id}
          question={q}
          draft={drafts[q.id] ?? ""}
          busy={busyId === q.id}
          error={errors[q.id] ?? null}
          onDraft={(text) => setDrafts((d) => ({ ...d, [q.id]: text }))}
          onAnswer={(text) => void answer(q, text)}
        />
      ))}
    </div>
  );
}
