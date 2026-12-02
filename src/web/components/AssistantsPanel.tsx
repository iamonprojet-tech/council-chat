// Assistants personnels : un nom, un rôle, l'IA qui le fait tourner et un carnet que vous
// tenez. « Lui parler » ouvre une conversation où le serveur impose son IA, son rôle et son carnet.
import { useEffect, useState } from "react";
import { Clock, MessageSquare, Play, Trash2 } from "lucide-react";
import { api, type Assistant, type Routine } from "../lib/api.ts";
import { confirm } from "../lib/confirm.ts";
import { isConnectorSelectable } from "../lib/connector_selection.ts";
import { ROUTINE_DAYS, describeRoutineSchedule, formatRoutineDate, routineCron } from "../lib/routineSchedule.ts";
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
  // Horaires : les routines de type « assistant », et l'interrupteur général des routines.
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [schedulesOn, setSchedulesOn] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [ai, setAi] = useState("");
  const aiId = ai || usable[0]?.id || "";
  const aiName = (id: string): string => connectors.find((c) => c.id === id)?.displayName ?? id;

  const load = async (): Promise<void> => {
    try {
      // Une réponse d'erreur (limite de débit, session expirée) n'a pas de liste : sans ce contrôle, tout l'écran plantait.
      const lus = await api.listAssistants();
      if (!Array.isArray(lus.assistants)) throw new Error((lus as { error?: string }).error ?? "Lecture impossible.");
      setList(lus.assistants); setErr(null);
      const r = await api.routines.list();
      if (r.ok) { setRoutines(r.routines); setSchedulesOn(r.enabled); }
    }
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
  /** Enregistre rôle/carnet. Si l'autre fenêtre est passée avant (409), rend l'état actuel au lieu de l'écraser. */
  const save = async (id: string, fields: { role?: string; notes?: string }, expected: { role: string; notes: string }): Promise<SaveResult> => {
    setBusy(true); setErr(null);
    try {
      const r = await api.updateAssistant(id, { ...fields, expected });
      if (r.ok && r.assistant) { await load(); onChanged(); return { saved: r.assistant }; }
      if (r.httpStatus === 409 && r.assistant) return { conflict: r.assistant };
      setErr(r.error ?? "Refusé.");
    } catch (e) { setErr(e instanceof Error ? e.message : "Échec."); }
    finally { setBusy(false); }
    return {};
  };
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
          Un assistant a un nom, un rôle, un carnet que vous tenez, et des horaires où il travaille seul.
          Il discute, répond, et peut construire des fichiers si vous le lui permettez. Les mails viendront ensuite.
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
            routines={routines.filter((r) => r.action.kind === "assistant_prompt" && r.action.assistantId === a.id)}
            schedulesOn={schedulesOn}
            onEnableSchedules={() => act(() => api.routines.setEnabled(true))}
            onAddSchedule={(cron, prompt) => act(() => api.routines.create({ name: prompt.slice(0, 60), cron, action: { kind: "assistant_prompt", assistantId: a.id, prompt } }))}
            onRunSchedule={(id) => act(() => api.routines.run(id))}
            onRemoveSchedule={(id) => act(() => api.routines.remove(id))}
            onOpen={onTalk}
            onToggleBuild={() => act(() => api.updateAssistant(a.id, { canBuild: a.can_build !== 1 }))}
            onTalk={() => void talk(a)}
            onSave={(fields, expected) => save(a.id, fields, expected)}
            onDelete={() => void remove(a)}
          />
        ))}
    </div>
  );
}

type SaveResult = { saved?: Assistant; conflict?: Assistant };

interface CardProps {
  a: Assistant;
  aiName: string;
  busy: boolean;
  onTalk: () => void;
  onSave: (f: { role?: string; notes?: string }, expected: { role: string; notes: string }) => Promise<SaveResult>;
  onDelete: () => void;
  routines: Routine[];
  schedulesOn: boolean;
  onEnableSchedules: () => Promise<boolean>;
  onAddSchedule: (cron: string, prompt: string) => Promise<boolean>;
  onRunSchedule: (id: string) => Promise<boolean>;
  onRemoveSchedule: (id: string) => Promise<boolean>;
  onOpen: (conversationId: string) => void;
  onToggleBuild: () => Promise<boolean>;
}

function AssistantCard(p: CardProps): React.ReactElement {
  const [day, setDay] = useState<string>("*");
  const [time, setTime] = useState("08:00");
  const [ask, setAsk] = useState("");
  const cron = routineCron(day, time);
  // `base` = ce que cette carte a lu du serveur ; la saisie est comparée à elle, et seuls les champs
  // modifiés partent, avec `base` : l'autre fenêtre n'est jamais écrasée sans qu'on le sache.
  const [base, setBase] = useState({ role: p.a.role, notes: p.a.notes });
  const [role, setRole] = useState(p.a.role);
  const [notes, setNotes] = useState(p.a.notes);
  type Field = "role" | "notes";
  const [conflict, setConflict] = useState<{ latest: Assistant; fields: Field[] } | null>(null);
  const [choices, setChoices] = useState<Partial<Record<Field, "mine" | "latest">>>({});
  const dirty = role !== base.role || notes !== base.notes;
  const adopt = (a: Assistant): void => { setBase({ role: a.role, notes: a.notes }); setRole(a.role); setNotes(a.notes); setConflict(null); };
  // La liste a été relue (autre action, autre fenêtre) : une carte sans saisie en cours se met à jour.
  useEffect(() => { if (!dirty) adopt(p.a); }, [p.a.role, p.a.notes]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (values = { role, notes }): Promise<void> => {
    const edits = { ...(values.role !== base.role && { role: values.role }), ...(values.notes !== base.notes && { notes: values.notes }) };
    if (conflict && Object.keys(edits).length === 0) { adopt(conflict.latest); return; }
    const result = await p.onSave(edits, base);
    if (result.saved) { adopt(result.saved); return; }
    const latest = result.conflict;
    if (!latest) return;
    const fields = (["role", "notes"] as const).filter(key => key in edits && latest[key] !== base[key] && latest[key] !== values[key]);
    setBase({ role: latest.role, notes: latest.notes });
    setRole(edits.role ?? latest.role);
    setNotes(edits.notes ?? latest.notes);
    setChoices({});
    setConflict({ latest, fields });
  };
  return (
    <section className="grid gap-3 rounded-md border border-line-strong p-4!" aria-label={`Assistant ${p.a.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-ui text-ink-1">{p.a.name}</strong>
        <span className="text-meta text-ink-3">{p.aiName}</span>
        <span className="ml-auto flex gap-6">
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
      {conflict && (
        <div role="alert" className="grid gap-2 rounded-md border border-line-strong p-3! text-ui text-ink-1">
          <p>Cet assistant a été modifié dans une autre fenêtre. Votre saisie est conservée ci-dessus ; rien n'a été écrasé.</p>
          {conflict.fields.map(key => {
            const label = key === "role" ? "Son rôle" : "Son carnet";
            return <fieldset key={key}><legend>{label}</legend>
              {(["mine", "latest"] as const).map(choice => <label key={choice} className="block">
                <input type="radio" name={p.a.id + "-" + key} checked={choices[key] === choice}
                  aria-label={label + (choice === "mine" ? " : garder ma saisie" : " : prendre la version enregistrée")}
                  onChange={() => setChoices(previous => ({ ...previous, [key]: choice }))} />
                {choice === "mine" ? "Ma saisie" : "Version enregistrée"} · {(choice === "mine" ? (key === "role" ? role : notes) : conflict.latest[key]) || "(vide)"}
              </label>)}
            </fieldset>;
          })}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={p.busy || conflict.fields.some(key => !choices[key])}
              onClick={() => void save({ role: choices.role === "latest" ? conflict.latest.role : role, notes: choices.notes === "latest" ? conflict.latest.notes : notes })}>Enregistrer la résolution</Button>
            <Button size="sm" disabled={p.busy} onClick={() => adopt(conflict.latest)}>Reprendre la version enregistrée</Button>
          </div>
        </div>
      )}
      {dirty && !conflict && <div><Button size="sm" disabled={p.busy} onClick={() => void save()}>Enregistrer</Button></div>}

      <label className="flex items-start gap-2 border-t border-line-strong pt-3! text-ui text-ink-1">
        <input type="checkbox" className="mt-0.5!" checked={p.a.can_build === 1} disabled={p.busy} onChange={() => void p.onToggleBuild()} />
        <span>
          Il peut construire des fichiers
          <span className="block text-meta text-ink-3">
            Dans sa conversation, « Construire » lance le mode Projet : son IA prépare le travail, les autres le relisent,
            et rien n'est écrit dans un projet sans votre validation. Demande les deux interrupteurs de Réglages, IA.
          </span>
        </span>
      </label>

      <div className="grid gap-2 border-t border-line-strong pt-3!">
        <strong className="flex items-center gap-1.5 text-ui text-ink-1"><Clock size={14} aria-hidden="true" /> Ses horaires</strong>
        {!p.schedulesOn && (
          <p className="flex flex-wrap items-center gap-2 text-meta text-ink-2">
            Les horaires sont éteints : rien ne tourne tout seul pour l'instant.
            <Button size="sm" disabled={p.busy} onClick={() => void p.onEnableSchedules()}>Activer les horaires</Button>
          </p>
        )}
        {p.routines.map((r) => r.action.kind === "assistant_prompt" && (
          <div key={r.id} className="grid gap-1 rounded-md bg-fill-hover p-2!">
            <span className="text-ui text-ink-1">{describeRoutineSchedule(r.cron)} : {r.action.prompt}</span>
            <span className="text-meta text-ink-3">Prochain passage : {r.enabled && p.schedulesOn ? formatRoutineDate(r.nextRunAt, r.tz) : "aucun"}</span>
            <span className="flex flex-wrap gap-2">
              <Button size="sm" disabled={p.busy || !p.schedulesOn} onClick={() => void p.onRunSchedule(r.id)}><Play aria-hidden="true" /> Lancer maintenant</Button>
              {r.action.conversationId && <Button size="sm" variant="quiet" onClick={() => p.onOpen((r.action as { conversationId: string }).conversationId)}>Voir ses réponses</Button>}
              <Button size="sm" variant="danger" disabled={p.busy} aria-label="Supprimer cet horaire" onClick={() => void p.onRemoveSchedule(r.id)}><Trash2 aria-hidden="true" /></Button>
            </span>
          </div>
        ))}
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (cron) void p.onAddSchedule(cron, ask.trim()).then((ok) => { if (ok) setAsk(""); }); }}>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Jours" className={`${controlVariants()} h-9 w-auto!`} value={day} onChange={(e) => setDay(e.target.value)}>
              {ROUTINE_DAYS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <input aria-label="Heure" type="time" className={`${controlVariants()} h-9 w-auto!`} value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <Textarea aria-label="Ce qu'il doit faire à cette heure" value={ask} rows={2} maxLength={4000} placeholder="Exemple : fais-moi le point sur les devis à relancer cette semaine." onChange={(e) => setAsk(e.target.value)} />
          <div><Button type="submit" size="sm" disabled={p.busy || !cron || ask.trim() === ""}>Ajouter cet horaire</Button></div>
        </form>
      </div>
    </section>
  );
}
