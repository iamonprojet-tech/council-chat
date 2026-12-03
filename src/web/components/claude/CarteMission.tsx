// Carte finale d'un projet confié : une seule carte pour « prêt », « accepté », « arrêté »,
// « échec » et « interrompu ». Trois lignes honnêtes, deux gestes (« C'est bon », « Je veux changer
// quelque chose »), la question éventuelle jointe (réponse facultative), et « Reprendre » ou « Réessayer »
// quand le travail s'est arrêté.
import { useRef, useState, type KeyboardEvent } from "react";
import type { Mission, MissionAnswer } from "../../../server/mission/types.ts";
import { api } from "../../lib/api.ts";
import { useModelStore } from "../../store/modelStore.ts";
import { Button } from "../ui/button.tsx";
import { DecisionCard } from "../ui/decision-card.tsx";
import { EmptyState } from "../ui/empty-state.tsx";
import { ErrorState } from "../ui/error-state.tsx";
import { Textarea } from "../ui/textarea.tsx";

const PANNE = "Je n'arrive pas à joindre Boby. Réessayez dans un instant.";

/** Envoie une réponse ; renvoie le projet à jour, ou la phrase du serveur telle quelle. */
export async function answer(id: string, a: MissionAnswer): Promise<{ mission: Mission } | { error: string }> {
  // jpost ne lève pas sur un refus : la réponse porte alors `error`.
  // Les modèles choisis dans l'interface suivent la réponse (le serveur ignore un choix périmé).
  const r = (await api.answerMission(id, a, useModelStore.getState().models).catch(() => null)) as { mission?: Mission; error?: string } | null;
  if (r?.mission) return { mission: r.mission };
  return { error: r?.error ?? PANNE };
}

const LIGNES = [["done", "Ce que j'ai fait"], ["fixed", "Ce que la relecture a fait corriger"], ["untested", "Ce que j'ai contrôlé, et ses limites"]] as const;

/** Ctrl/Cmd+Entrée dans un champ de la carte envoie ce champ, et ne décide rien d'autre (la carte accepterait le projet). */
const surEntree = (envoyer: () => void) => (e: KeyboardEvent): void => {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  e.stopPropagation();
  envoyer();
};

/** Phrase du serveur pour l'écran : sans le texte brut de l'IA (entre parenthèses) ni la consigne « écrivez continue » (le bouton suffit). */
export const phraseLisible = (s: string): string =>
  s.replace(/\s*\(.*\)(?=\. Votre projet)/, "").replace(/\s*;?\s*écrivez\s*«\s*continue\s*»[^.]*\./g, ".").replace(/\.{2,}/g, ".");

/** Phrase humaine pour un travail arrêté, en échec ou interrompu. */
const PHRASE: Partial<Record<Mission["state"], string>> = {
  stopped: "Vous avez arrêté ce projet. Ce qui était fait est gardé.",
  failed: "Je n'ai pas pu terminer ce projet.",
  interrupted: "Boby a été fermé pendant le travail. Je peux reprendre là où j'en étais.",
};

interface Props {
  mission: Mission;
  onUpdated: (m: Mission) => void;
}

export function CarteMission({ mission, onUpdated }: Props): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState("");
  const [reply, setReply] = useState("");
  const changer = useRef<HTMLButtonElement>(null);
  const send = async (a: MissionAnswer): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await answer(mission.id, a);
    setBusy(false);
    if ("mission" in r) {
      setChanging(false);
      setText("");
      onUpdated(r.mission);
    } else setError(r.error);
  };

  if (mission.state in PHRASE) {
    const phrase = mission.error ? phraseLisible(mission.error) : PHRASE[mission.state] as string;
    const Etat = mission.state === "stopped" ? EmptyState : ErrorState;
    // « Réessayer » après un échec, « Reprendre » quand le travail s'est seulement arrêté.
    const geste = mission.state === "failed" ? "Réessayer" : "Reprendre";
    return (
      <Etat title={phrase} description={mission.state === "failed" && !mission.error ? "Ce qui était fait est gardé. Je peux réessayer." : undefined}>
        <Button variant="primary" loading={busy} onClick={() => void send({ kind: "change", text: "continue" })}>{geste}</Button>
        {error && <p className="m-0! w-full text-meta text-danger" role="alert">{error}</p>}
      </Etat>
    );
  }

  const repondre = (): Promise<void> => send({ kind: "reply", text: reply.trim() || "Choisis à ma place" });
  const ready = mission.state === "ready";
  const lignes = mission.summary ? LIGNES.filter(([k]) => mission.summary![k]) : [];
  return (
    <DecisionCard
      title={ready ? "Votre projet est prêt" : "Projet accepté"}
      primary={ready ? "C'est bon" : null}
      onPrimary={() => void send({ kind: "ok" })}
      busy={busy}
      error={error}
      extra={
        <>
          {ready && <Button ref={changer} aria-expanded={changing} onClick={() => setChanging(true)}>Je veux changer quelque chose</Button>}
        </>
      }
    >
      <dl className="m-0! grid gap-2.5">
        {lignes.map(([k, titre]) => (
          <div key={k}>
            <dt className="text-meta font-semibold text-ink-3">{titre}</dt>
            <dd className="m-0! [overflow-wrap:anywhere]">{mission.summary![k]}</dd>
          </div>
        ))}
      </dl>
      {ready && mission.question && (
        <div className="mt-3! grid gap-2">
          <p className="m-0! font-semibold text-ink-1 [overflow-wrap:anywhere]">{mission.question}</p>
          <Textarea rows={2} aria-label="Votre réponse" placeholder="Votre réponse, si vous voulez. Sinon je choisis à votre place." value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={surEntree(() => void repondre())} />
          <div className="flex justify-end"><Button loading={busy} onClick={() => void repondre()}>Répondre</Button></div>
        </div>
      )}
      {changing && (
        <div className="mt-3! grid gap-2">
          <Textarea autoFocus rows={3} aria-label="Ce que vous voulez changer" placeholder="Dites ce que vous voulez changer, comme à un prestataire." value={text} onChange={(e) => setText(e.target.value)} onKeyDown={surEntree(() => text.trim() && void send({ kind: "change", text: text.trim() }))} />
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => { setChanging(false); changer.current?.focus(); }}>Annuler</Button>
            <Button variant="primary" disabled={!text.trim()} loading={busy} onClick={() => void send({ kind: "change", text: text.trim() })}>Envoyer</Button>
          </div>
        </div>
      )}
    </DecisionCard>
  );
}
