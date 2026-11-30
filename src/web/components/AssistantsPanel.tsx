// Assistants personnels : un nom, un rôle, l'IA qui le fait tourner et un carnet que vous
// tenez. « Lui parler » ouvre une conversation où le serveur impose son IA, son rôle et son carnet.
import { useEffect, useState } from "react";
import { MessageSquare, Trash2 } from "lucide-react";
import { api, type Assistant } from "../lib/api.ts";
import { confirm } from "../lib/confirm.ts";
import { isConnectorSelectable } from "../lib/connector_selection.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { Button } from "./ui/button.tsx";
import { controlVariants } from "./ui/control.ts";
import { Input } from "./ui/input.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface Props {
  connectors: ConnectorInfo[];
  /** Ouvre la conversation tout juste créée avec un assistant. */
  onTalk: (conversationId: string) => void;
  /** La liste a changé : l'application recharge la sienne (étiquette de la zone de saisie). */
  onChanged: () => void;
}

export function AssistantsPanel({ connectors, onTalk, onChanged }: Props): React.ReactElement {
  // Même règle que le chat : seulement les IA activées et prêtes à répondre.
  const usable = connectors.filter((c) => c.enabled && isConnectorSelectable(c));
  const [list, setList] = useState<Assistant[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [ai, setAi] = useState("");
  const aiId = ai || usable[0]?.id || "";
  const aiName = (id: string): string => connectors.find((c) => c.id === id)?.displayName ?? id;

  const load = async (): Promise<void> => {
    try { setList((await api.listAssistants()).assistants); setErr(null); }
    catch (e) { setErr(e instanceof Error ? e.message : "Lecture impossible."); }
  };
  useEffect(() => { void load(); }, []);

  /** Une action, puis la liste relue ; le refus du serveur s'affiche tel quel. */
  const act = async (fn: () => Promise<{ ok?: boolean; error?: string }>): Promise<boolean> => {
    setBusy(true); setErr(null);
    try {
      const r = await fn();
      if (r.ok === false) { setErr(r.error ?? "Refusé."); return false; }
      await load(); onChanged();
      return true;
    } catch (e) { setErr(e instanceof Error ? e.message : "Échec."); return false; }
    finally { setBusy(false); }
  };

  const create = async (): Promise<void> => {
    if (await act(() => api.createAssistant({ name, role, connectorId: aiId }))) { setName(""); setRole(""); }
  };
  const remove = (a: Assistant): Promise<boolean> => confirm({
    title: `Supprimer l'assistant « ${a.name} » ?`,
    description: "Son rôle et son carnet seront supprimés. Ses conversations restent dans la liste, comme des discussions ordinaires.",
    confirmLabel: "Supprimer", doneLabel: "Supprimé", destructive: true,
    onConfirm: async () => {
      const result = await api.deleteAssistant(a.id);
      if (result.ok !== true) throw new Error(result.error ?? "L'assistant n'a pas été supprimé.");
      await load(); onChanged();
    },
  });
  const talk = async (a: Assistant): Promise<void> => {
    setBusy(true); setErr(null);
    try { onTalk((await api.talkToAssistant(a.id)).id); }
    catch (e) { setErr(e instanceof Error ? e.message : "Ouverture impossible."); }
    finally { setBusy(false); }
  };

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-6!">
      <header className="grid gap-1">
        <h2 className="text-lg font-medium text-ink-1">Assistants</h2>
        <p className="text-ui text-ink-2">
          Un assistant a un nom, un rôle et un carnet que vous tenez. Pour l'instant il ne fait que discuter :
          les fichiers, les horaires et les mails viendront ensuite.
        </p>
      </header>

      {err && <p role="alert" className="text-ui text-danger">{err}</p>}

      <form className="grid gap-3 rounded-md border border-line-strong p-4!" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <strong className="text-ui text-ink-1">Créer un assistant</strong>
        <label className="grid gap-1 text-meta text-ink-2">Nom
          <Input value={name} maxLength={60} placeholder="Exemple : Léa" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid gap-1 text-meta text-ink-2">Son rôle, en quelques phrases
          <Textarea value={role} rows={3} maxLength={4000} placeholder="Exemple : tu m'aides à préparer mes devis, tu poses une question quand il manque une information." onChange={(e) => setRole(e.target.value)} />
        </label>
        <label className="grid gap-1 text-meta text-ink-2">L'IA qui le fait tourner
          <select className={`${controlVariants()} h-9`} value={aiId} onChange={(e) => setAi(e.target.value)}>
            {usable.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
          </select>
        </label>
        <div><Button type="submit" variant="primary" loading={busy} disabled={name.trim() === "" || aiId === ""}>Créer</Button></div>
      </form>

      {list === null ? <p className="text-ui text-ink-3">Lecture de la liste…</p>
        : list.length === 0 ? <p className="text-ui text-ink-3">Aucun assistant pour l'instant.</p>
        : list.map((a) => (
          <AssistantCard key={a.id} a={a} aiName={aiName(a.connector_id)} busy={busy}
            onTalk={() => void talk(a)}
            onSave={(fields) => act(() => api.updateAssistant(a.id, fields))}
            onDelete={() => void remove(a)}
          />
        ))}
    </div>
  );
}

function AssistantCard(p: { a: Assistant; aiName: string; busy: boolean; onTalk: () => void; onSave: (f: { role: string; notes: string }) => Promise<boolean>; onDelete: () => void }): React.ReactElement {
  const [role, setRole] = useState(p.a.role);
  const [notes, setNotes] = useState(p.a.notes);
  const dirty = role !== p.a.role || notes !== p.a.notes;
  return (
    <section className="grid gap-3 rounded-md border border-line-strong p-4!" aria-label={`Assistant ${p.a.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-ui text-ink-1">{p.a.name}</strong>
        <span className="text-meta text-ink-3">{p.aiName}</span>
        <span className="ml-auto flex gap-2">
          <Button variant="primary" size="sm" disabled={p.busy} onClick={p.onTalk}><MessageSquare aria-hidden="true" /> Lui parler</Button>
          <Button variant="danger" size="sm" disabled={p.busy} aria-label={`Supprimer ${p.a.name}`} onClick={p.onDelete}><Trash2 aria-hidden="true" /></Button>
        </span>
      </div>
      <label className="grid gap-1 text-meta text-ink-2">Son rôle
        <Textarea value={role} rows={3} maxLength={4000} onChange={(e) => setRole(e.target.value)} />
      </label>
      <label className="grid gap-1 text-meta text-ink-2">Son carnet : ce qu'il doit savoir, dans toutes ses conversations
        <Textarea value={notes} rows={4} maxLength={8000} placeholder="Exemple : mon client principal est Dupont, je facture en fin de mois." onChange={(e) => setNotes(e.target.value)} />
      </label>
      {dirty && <div><Button size="sm" disabled={p.busy} onClick={() => void p.onSave({ role, notes })}>Enregistrer</Button></div>}
    </section>
  );
}
