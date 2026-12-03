// Page d'un projet confié : une seule page suit l'avancement (frise des 4 étapes, phrase vivante,
// choix faits à votre place, points à tenir, aperçu), puis la carte finale. Relue à l'ouverture,
// et suivie en direct par l'événement `mission.updated`.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, CircleDashed, Wrench } from "lucide-react";
import { MISSION_STEPS, type Mission, type MissionState } from "../../../server/mission/types.ts";
import { api } from "../../lib/api.ts";
import { onServerEvent, onServerReconnect } from "../../lib/ws.ts";
import { cn } from "../../lib/cn.ts";
import { Button } from "../ui/button.tsx";
import { ErrorState } from "../ui/error-state.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { SitePreview } from "../MessageFiles.tsx";
import { CarteMission, answer } from "./CarteMission.tsx";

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
}

export function ProjetPage({ id, initial = null, onBack }: Props): React.ReactElement {
  const [mission, setMission] = useState<Mission | null>(initial);
  const [lost, setLost] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      void api.getMission(id).then((r) => {
        if (!alive) return;
        if (r.mission) { setMission(r.mission); setLost(false); } else setLost(true);
      }, () => { if (alive) setLost(true); });
    };
    read();
    const off = onServerEvent((e) => { if (e.type === "mission.updated" && e.mission.id === id) setMission(e.mission); });
    const offReconnect = onServerReconnect(read); // événements perdus pendant une coupure
    return () => { alive = false; off(); offReconnect(); };
  }, [id]);

  if (!mission) {
    return lost
      ? <ErrorState title="Je ne retrouve pas ce projet." description="Il a peut-être été supprimé."><Button onClick={onBack}>Revenir à l'accueil</Button></ErrorState>
      : <p className="p-6! text-ui text-ink-3" role="status">Lecture du projet…</p>;
  }
  const working = EN_COURS.includes(mission.state);
  const final = !working;
  const conv = `/api/conversations/${encodeURIComponent(mission.conversationId)}`;
  // La mise en ligne reste celle de l'aperçu, qui demande déjà confirmation.
  const publish = (): void => preview.current?.querySelector<HTMLButtonElement>(".site-preview__btn--main")?.click();
  return (
    <div className="mx-auto! flex w-full min-w-0 max-w-3xl flex-col gap-5 px-[clamp(16px,3vw,48px)]! py-6! font-ui text-ink-1">
      <header className="grid gap-1">
        <Button variant="text" className="self-start" onClick={onBack}><ArrowLeft aria-hidden="true" />Accueil</Button>
        <h1 className="m-0! font-serif text-title font-medium [overflow-wrap:anywhere]">{mission.title}</h1>
        <p className="m-0! text-body text-ink-2 [overflow-wrap:anywhere]">{mission.plan?.goal ?? mission.request}</p>
      </header>

      <Frise mission={mission} />
      {working && <p className="m-0! text-body text-ink-1" role="status" aria-live="polite">{mission.live}</p>}
      <p className="m-0! text-meta text-ink-3">{mission.estimate}</p>

      {mission.plan && mission.plan.choices.length > 0 && <Choix mission={mission} onUpdated={setMission} />}
      {mission.plan && mission.plan.criteria.length > 0 && (
        <section aria-label="Ce qui doit marcher" className="grid gap-2">
          <h2 className="m-0! text-section font-semibold">Ce qui doit marcher</h2>
          <ul className="m-0! grid list-none gap-1.5 p-0!">
            {mission.plan.criteria.map((c) => {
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
      )}

      {mission.hasPreview && (
        <div ref={preview} className="min-w-0">
          <SitePreview name={mission.title} src={`${conv}/project/preview?v=${mission.turns.used}-${mission.state}`} download={`${conv}/project/download`} storeKey={`boby.apercu.${mission.conversationId}.projet`} api={`${conv}/project`} data={`${conv}/donnees`} />
        </div>
      )}

      {final && <CarteMission mission={mission} onUpdated={setMission} onPublish={mission.hasPreview && (mission.state === "ready" || mission.state === "done") ? publish : undefined} />}
      {working && <Arreter id={mission.id} onUpdated={setMission} />}
    </div>
  );
}

/** Les 4 étapes en mots simples ; l'étape en cours est marquée, les précédentes cochées. */
function Frise({ mission }: { mission: Mission }): React.ReactElement {
  const fini = mission.state === "ready" || mission.state === "done";
  return (
    <ol aria-label="Avancement" className="m-0! grid list-none grid-cols-2 gap-2 p-0! min-[560px]:grid-cols-4">
      {MISSION_STEPS.map((nom, i) => {
        const n = i + 1;
        const fait = fini || n < mission.step;
        const ici = !fini && n === mission.step;
        return (
          <li key={nom} aria-current={ici ? "step" : undefined} className={cn("flex min-w-0 items-center gap-2 rounded-md border px-2.5! py-1.5! text-ui", ici ? "border-accent bg-accent-tint text-ink-1" : "border-line text-ink-3")}>
            {fait ? <Check aria-hidden="true" className="size-4 shrink-0 text-ok" /> : <span aria-hidden="true" className="w-4 shrink-0 text-center text-meta">{n}</span>}
            <span className="min-w-0">{nom}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Choix faits pour vous : « Changer » ouvre un champ, sans rien bloquer ni mettre en attente. */
function Choix({ mission, onUpdated }: { mission: Mission; onUpdated: (m: Mission) => void }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const envoyer = async (): Promise<void> => {
    setBusy(true);
    const r = await answer(mission.id, { kind: "change", text: text.trim() });
    setBusy(false);
    if ("mission" in r) { setOpen(false); setText(""); setError(null); onUpdated(r.mission); } else setError(r.error);
  };
  return (
    <section aria-label="Choix faits pour vous" className="grid gap-2">
      <h2 className="m-0! flex items-baseline gap-3 text-section font-semibold">
        Choix faits pour vous
        <Button variant="text" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>Changer</Button>
      </h2>
      <ul className="m-0! list-disc pl-5! text-ui text-ink-2">
        {mission.plan!.choices.map((c) => <li key={c} className="[overflow-wrap:anywhere]">{c}</li>)}
      </ul>
      {open && (
        <div className="grid gap-2">
          <Textarea rows={2} aria-label="Ce que vous voulez à la place" placeholder="Dites ce que vous voulez à la place. Le travail continue pendant ce temps." value={text} onChange={(e) => setText(e.target.value)} />
          {error && <p className="m-0! text-meta text-danger" role="alert">{error}</p>}
          <div className="flex justify-end"><Button variant="primary" disabled={!text.trim()} loading={busy} onClick={() => void envoyer()}>Envoyer</Button></div>
        </div>
      )}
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
