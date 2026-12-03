// « Confier un projet » : une phrase, un bouton. Ni réglage, ni choix d'IA, ni mode.
// Ouvert par l'événement `boby:confier` (voir V3ConfierHost dans ShellV3.tsx).
import { useEffect, useRef, useState } from "react";
import { MISSION_ESTIMATE, type Mission } from "../../../server/mission/types.ts";
import { api } from "../../lib/api.ts";
import { useModelStore } from "../../store/modelStore.ts";
import { Button } from "../ui/button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/dialog.tsx";
import { Textarea } from "../ui/textarea.tsx";

const EXEMPLES = [
  "Un site pour mon salon de coiffure : présentation, tarifs, horaires et un formulaire de contact.",
  "Un petit logiciel pour suivre mes clients et mes rendez-vous.",
];

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (mission: Mission) => void;
}

export function ConfierDialog({ open, onClose, onCreated }: Props): React.ReactElement {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const created = useRef(false);
  const champ = useRef<HTMLTextAreaElement>(null);
  // Fenêtre fermée : l'ancien refus ne revient pas à la réouverture. Refus reçu : le champ reprend le focus (il était grisé pendant l'envoi).
  useEffect(() => { if (!open) setError(null); }, [open]);
  useEffect(() => { if (error) champ.current?.focus(); }, [error]);
  const send = async (): Promise<void> => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    // jpost ne lève pas sur un refus (409, 503) : la phrase du serveur est dans `error`, dite telle quelle.
    const r = (await api.createMission({ request: text.trim(), models: useModelStore.getState().models }).catch(() => null)) as { mission?: Mission; error?: string } | null;
    setBusy(false);
    if (r?.mission) {
      setText("");
      created.current = true;
      onCreated(r.mission);
    } else setError(r?.error ?? "Je n'arrive pas à joindre Boby. Réessayez dans un instant.");
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      {/* Projet créé : le bouton d'origine a disparu avec l'Accueil, la page du projet reprend le focus. */}
      <DialogContent className="w-[min(600px,calc(100vw-32px))]" onCloseAutoFocus={(e) => { if (created.current) { e.preventDefault(); created.current = false; } }}>
        <DialogTitle>Confier un projet</DialogTitle>
        <DialogDescription>Décrivez ce que vous voulez, comme à un prestataire. Je m'en occupe et je reviens vers vous quand c'est prêt.</DialogDescription>
        <Textarea
          ref={champ}
          className="mt-4!"
          rows={6}
          aria-label="Ce que vous voulez"
          placeholder="Par exemple : un site pour mon commerce, avec mes horaires et un moyen de me contacter."
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(); }}
        />
        <div className="mt-3! flex flex-wrap gap-2" role="group" aria-label="Exemples">
          {EXEMPLES.map((ex) => (
            <Button key={ex} size="sm" disabled={busy} className="h-auto! min-w-0 py-1! whitespace-normal! text-left" onClick={() => setText(ex)}>{ex}</Button>
          ))}
        </div>
        {error && <p className="mt-3! mb-0! text-ui text-danger" role="alert">{error}</p>}
        <p className="mt-4! mb-0! text-meta text-ink-3">{`${MISSION_ESTIMATE[0]!.toUpperCase()}${MISSION_ESTIMATE.slice(1)}.`}</p>
        <DialogFooter>
          <Button variant="quiet" disabled={busy} onClick={onClose}>Annuler</Button>
          <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={() => void send()}>Confier à Boby</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
