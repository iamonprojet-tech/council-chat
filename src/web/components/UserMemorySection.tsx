// Ce que boby retient de l'utilisateur d'une discussion à l'autre (« Retiens que… ») : voir, ajouter, oublier.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { confirm } from "../lib/confirm.ts";

interface Item { id: string; content: string; created_at: string }

export function UserMemorySection(): ReactElement {
  const [items, setItems] = useState<Item[] | null>(null);
  const [max, setMax] = useState(40);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/user-memory", { credentials: "same-origin" }).catch(() => null);
    if (r?.ok) {
      const body = (await r.json()) as { items: Item[]; max?: number };
      setItems(body.items);
      if (body.max) setMax(body.max);
    }
    else setNote("La mémoire n'a pas pu être lue. Réessayez dans un instant.");
  }, []);
  useEffect(() => { void load(); }, [load]);
  const add = async (): Promise<void> => {
    const r = await fetch("/api/user-memory", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text }) }).catch(() => null);
    if (r?.ok) { setText(""); setNote(null); void load(); }
    else setNote(((await r?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Ce texte n'a pas pu être enregistré.");
  };
  const forget = (i: Item): void => void confirm({
    title: "Oublier ce souvenir ?",
    description: `« ${i.content} » ne sera plus rappelé aux IA.`,
    confirmLabel: "Oublier", destructive: true,
    onConfirm: async () => {
      const res = await fetch(`/api/user-memory/${encodeURIComponent(i.id)}`, { method: "DELETE", credentials: "same-origin" }).catch(() => null);
      if (!res?.ok) {
        const body = await res?.json().catch(() => null);
        throw new Error(typeof body?.error === "string" ? body.error : "Le souvenir n’a pas pu être supprimé. Réessayez.");
      }
      await load();
    },
  });
  return (
    <section aria-labelledby="umem-title" className="mb-10! max-w-3xl">
      <h1 id="umem-title" className="m-0! text-2xl font-semibold">Ce que boby retient de vous</h1>
      <p className="mt-2! mb-5! text-ui text-ink-3">
        Écrivez « Retiens que… » dans une discussion : boby garde votre phrase et la rappelle aux IA dans toutes les suivantes. Vous pouvez aussi en ajouter une ici, ou en oublier.
      </p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(); }}>
        <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder="Exemple : mon fournisseur de bois s'appelle Maison Tavernier" aria-label="Phrase à retenir" className="min-w-0 flex-1" />
        <Button type="submit" variant="primary" disabled={!text.trim()}>Retenir</Button>
      </form>
      {items && <p className="mt-2! text-meta text-ink-3">{items.length} souvenir{items.length > 1 ? "s" : ""} sur {max} au plus. Quand c'est plein, oubliez-en un pour en ajouter un autre : boby n'efface jamais rien de lui-même.</p>}
      {note && <p role="alert" className="mt-2! text-ui text-ink-2">{note}</p>}
      {items && items.length === 0 && <p className="mt-4! text-ui text-ink-3">boby ne retient encore rien.</p>}
      {items && items.length > 0 && (
        <ul className="mt-4! flex list-none flex-col gap-2 p-0!">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3! py-2!">
              <span className="min-w-0 flex-1 text-ui text-ink-1">{i.content}</span>
              <span className="shrink-0 text-meta text-ink-3">{new Date(i.created_at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}</span>
              <Button variant="quiet" size="sm" onClick={() => forget(i)} aria-label={`Oublier : ${i.content}`}>Oublier</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
