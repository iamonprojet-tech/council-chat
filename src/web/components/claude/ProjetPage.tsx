// Page d'un projet confié : pendant le travail, frise des 4 étapes, phrase vivante, choix faits à votre
// place, points à tenir, aperçu ; à la fin, la carte finale et l'aperçu passent devant, le détail dessous. Relue à l'ouverture,
// et suivie en direct par l'événement `mission.updated`.
import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, CircleDashed, Wrench } from "lucide-react";
import { MISSION_STEPS, type Mission, type MissionState } from "../../../server/mission/types.ts";
import { api } from "../../lib/api.ts";
import { onServerEvent, onServerReconnect } from "../../lib/ws.ts";
import { cn } from "../../lib/cn.ts";
import { Button } from "../ui/button.tsx";
import { ErrorState } from "../ui/error-state.tsx";
import { SitePreview } from "../MessageFiles.tsx";
import { CarteMission } from "./CarteMission.tsx";

const EN_COURS: readonly MissionState[] = ["planning", "building", "reviewing", "fixing"];

const POINT = {
  tenu: ["Tenu", "text-ok"],
  non_tenu: ["Pas tenu", "text-danger"],
  non_teste: ["Non testé", "text-ink-3"],
} as const;

interface Props {
  id: string;
  /** Projet déjà connu (évite l'écran de chargement) ; relu de toute façon à l'ouverture. */
  initial?: Mission | null;
  onBack: () => void;
  /** Ouvre un autre projet (celui qui a remplacé celui-ci). */
  onOpen?: (id: string) => void;
}

/** Un état plus ancien ne remplace jamais un état plus récent (lecture tardive, réponse arrivée après un événement). */
export const plusRecent = (cur: Mission | null, m: Mission): Mission => {
  if (!cur || cur.id !== m.id) return m;
  const base = cur.updatedAt > m.updatedAt ? cur : m;
  // « Remplacé » ne se défait jamais : seule la lecture du projet le dit, un événement ne le porte pas.
  const remplace = cur.remplaceePar ?? m.remplaceePar;
  return remplace && base.remplaceePar !== remplace ? { ...base, remplaceePar: remplace } : base;
};
/** Un projet plus récent de la même discussion remplace celui-ci, sans attendre une relecture. */
export const remplacePar = (cur: Mission | null, autre: Mission): Mission | null =>
  cur && autre.id !== cur.id && autre.conversationId === cur.conversationId && autre.startedAt > cur.startedAt ? { ...cur, remplaceePar: autre.id } : cur;

/** Dite aux lecteurs d'écran quand le travail se termine (la zone reste en place, le texte change). */
const FIN: Partial<Record<MissionState, string>> = {
  ready: "Votre projet est prêt.", done: "Projet accepté.", stopped: "Projet arrêté.", failed: "Je n'ai pas pu terminer ce projet.", interrupted: "Le travail a été interrompu.",
};

export function ProjetPage({ id, initial = null, onBack, onOpen }: Props): React.ReactElement {
  const [mission, setMission] = useState<Mission | null>(initial);
  const [problem, setProblem] = useState<"gone" | "read" | null>(null);
  const [tries, setTries] = useState(0);
  const titre = useRef<HTMLHeadingElement>(null);
  const update = (m: Mission): void => setMission((cur) => plusRecent(cur, m));
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      void api.getMission(id).then((r) => {
        if (!alive) return;
        if (r.mission) { update(r.mission); setProblem(null); } else setProblem((r as { httpStatus?: number }).httpStatus === 404 ? "gone" : "read");
      }, () => { if (alive) setProblem("read"); });
    };
    read();
    const off = onServerEvent((e) => { if (e.type !== "mission.updated") return; if (e.mission.id === id) update(e.mission); else setMission((cur) => remplacePar(cur, e.mission)); });
    const offReconnect = onServerReconnect(read); // événements perdus pendant une coupure
    return () => { alive = false; off(); offReconnect(); };
  }, [id, tries]);
  // Le clavier repart du titre du projet ouvert, pas du haut de la page.
  const ouvert = mission !== null;
  useEffect(() => { if (ouvert) titre.current?.focus({ preventScroll: true }); }, [ouvert, id]);
  // Un geste (« C'est bon », « Arrêter », « Reprendre », « Envoyer »…) change l'état et retire le bouton touché :
  // si le focus est tombé sur la page, il revient au titre au lieu de repartir du haut.
  const etat = mission ? `${mission.state}|${mission.question ?? ""}` : null;
  const etatAvant = useRef(etat);
  useEffect(() => {
    const change = etatAvant.current !== null && etat !== etatAvant.current;
    etatAvant.current = etat;
    if (change && (!document.activeElement || document.activeElement === document.body)) titre.current?.focus({ preventScroll: true });
  }, [etat]);

  if (!mission) {
    return problem
      ? (
        <ErrorState title={problem === "gone" ? "Je ne retrouve pas ce projet." : "Je n'arrive pas à lire ce projet."} description={problem === "gone" ? "Il a peut-être été supprimé." : "Réessayez dans un instant."}>
          {problem === "read" && <Button variant="primary" onClick={() => { setProblem(null); setTries(tries + 1); }}>Réessayer</Button>}
          <Button onClick={onBack}>Revenir à l'accueil</Button>
        </ErrorState>
      )
      : <p className="p-6! text-ui text-ink-3" role="status">Lecture du projet…</p>;
  }
  const working = EN_COURS.includes(mission.state);
  const conv = `/api/conversations/${encodeURIComponent(mission.conversationId)}`;
  // Le projet gardé de la discussion est celui de la mission la plus récente : on ne le montre pas sous un ancien projet.
  const remplace = mission.remplaceePar;
  const vue = <SitePreview name={mission.title} src={`${conv}/project/preview?v=${mission.turns.used}-${mission.state}`} download={`${conv}/project/download`} storeKey={`boby.apercu.${mission.conversationId}.projet`} api={`${conv}/project`} data={`${conv}/donnees`} />;
  const remplacee = (
    <p className="m-0! text-body text-ink-2">
      Ce projet a été remplacé par un plus récent dans cette discussion.{onOpen && remplace && <> <Button variant="text" onClick={() => onOpen(remplace)}>Ouvrir le projet récent</Button></>}
    </p>
  );
  const apercu = remplace ? remplacee : mission.hasPreview && vue;
  const details = (
    <>
      <Frise mission={mission} working={working} />
      <p className="m-0! text-meta text-ink-3">{mission.estimate}</p>
      {mission.plan && mission.plan.choices.length > 0 && <Choix mission={mission} working={working} />}
      {mission.plan && mission.plan.criteria.length > 0 && <Points mission={mission} working={working} />}
    </>
  );
  return (
    <div className="mx-auto! flex w-full min-w-0 max-w-3xl flex-col gap-5 px-[clamp(16px,3vw,48px)]! py-6! font-ui text-ink-1">
      <header className="grid gap-1">
        <Button variant="text" className="self-start" onClick={onBack}><ArrowLeft aria-hidden="true" />Accueil</Button>
        <h1 ref={titre} tabIndex={-1} className="m-0! font-serif text-title font-medium outline-none [overflow-wrap:anywhere]">{mission.title}</h1>
        <p className="m-0! text-body text-ink-2 [overflow-wrap:anywhere]">{mission.plan?.goal ?? mission.request}</p>
      </header>

      {/* Zone d'annonce toujours en place : le début et la fin du travail sont dits, pas seulement les phrases du milieu. */}
      <p className={cn("m-0! text-body text-ink-1", !working && "sr-only")} role="status" aria-live="polite">{working ? mission.live : FIN[mission.state]}</p>
      {working ? (
        <>
          {details}
          {apercu}
          <Arreter id={mission.id} onUpdated={update} />
        </>
      ) : (
        // Fini : le résultat d'abord (carte, puis apercu), le détail du travail dessous.
        <>
          <CarteMission mission={mission} onUpdated={update} />
          {apercu}
          <details className="group grid gap-3">
            <summary className="flex h-8 w-fit cursor-pointer list-none items-center gap-1.5 text-ui text-ink-2 [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />Détails</summary>
            <div className="mt-3! grid gap-5">{details}</div>
          </details>
        </>
      )}
    </div>
  );
}

function Points({ mission, working }: { mission: Mission; working: boolean }): React.ReactElement {
  return (
    <section aria-label="Ce qui doit marcher" className="grid gap-2">
      <h2 className="m-0! text-section font-semibold">Ce qui doit marcher</h2>
      <ul className="m-0! grid list-none gap-1.5 p-0!">
        {mission.plan!.criteria.map((c) => {
          const [mot, couleur] = POINT[c.status];
          const encours = working && c.status === "non_tenu";
          return (
            <li key={c.id} className="flex min-w-0 items-start gap-2 text-ui">
              <span className={cn("mt-0.5 shrink-0", encours ? "text-warn" : couleur)} aria-hidden="true">
                {c.status === "tenu" ? <Check className="size-4" /> : encours ? <Wrench className="size-4" /> : <CircleDashed className="size-4" />}
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {c.text} <span className={cn("text-meta", encours ? "text-warn" : couleur)}>{encours ? "En correction" : mot}</span>
                {c.note && <span className="block text-meta text-ink-3">{c.note}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Les 4 étapes en mots simples ; l'étape en cours est marquée, les précédentes cochées. */
function Frise({ mission, working }: { mission: Mission; working: boolean }): React.ReactElement {
  const fini = mission.state === "ready" || mission.state === "done";
  return (
    <ol aria-label="Avancement" className="m-0! grid list-none grid-cols-2 gap-2 p-0! min-[560px]:grid-cols-4">
      {MISSION_STEPS.map((nom, i) => {
        const n = i + 1;
        const fait = fini || n < mission.step;
        const ici = working && n === mission.step; // arrêté, en échec ou interrompu : plus d'étape « en cours »
        return (
          <li key={nom} aria-current={ici ? "step" : undefined} className={cn("flex min-w-0 items-center gap-2 rounded-md border px-2.5! py-1.5! text-ui", ici ? "border-accent bg-accent-tint text-ink-1" : "border-line text-ink-3")}>
            {fait ? <Check aria-hidden="true" className="size-4 shrink-0 text-ok" /> : <span aria-hidden="true" className="w-4 shrink-0 text-center text-meta">{n}</span>}
            <span className="min-w-0">{nom}{!ici && <span className="sr-only">{fait ? " (terminé)" : working ? " (à venir)" : " (non terminé)"}</span>}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Choix faits pour vous : le serveur refuse un changement pendant le travail ; « Changer » est donc grisé, et dit pourquoi. */
function Choix({ mission, working }: { mission: Mission; working: boolean }): React.ReactElement {
  const note = useId();
  return (
    <section aria-label="Choix faits pour vous" className="grid gap-2">
      <div className="flex items-baseline gap-3">
        <h2 className="m-0! text-section font-semibold">Choix faits pour vous</h2>
        {working /* fini : « Je veux changer quelque chose » suffit */ && <Button variant="text" size="sm" disabled aria-describedby={note}>Changer</Button>}
      </div>
      {working && <p id={note} className="m-0! text-meta text-ink-3">Vous pourrez changer un choix quand le travail sera fini, avec « Je veux changer quelque chose ».</p>}
      <ul className="m-0! list-disc pl-5! text-ui text-ink-2">
        {mission.plan!.choices.map((c) => <li key={c} className="[overflow-wrap:anywhere]">{c}</li>)}
      </ul>
    </section>
  );
}

/** Arrêt discret, seulement pendant le travail. */
function Arreter({ id, onUpdated }: { id: string; onUpdated: (m: Mission) => void }): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const arreter = async (): Promise<void> => {
    setBusy(true);
    const r = (await api.stopMission(id).catch(() => null)) as { mission?: Mission; error?: string } | null;
    setBusy(false);
    if (r?.mission) onUpdated(r.mission); else setError(r?.error ?? "Je n'arrive pas à joindre Boby. Réessayez dans un instant.");
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="quiet" size="sm" loading={busy} onClick={() => void arreter()}>Arrêter</Button>
      {error && <span className="text-meta text-danger" role="alert">{error}</span>}
    </div>
  );
}
