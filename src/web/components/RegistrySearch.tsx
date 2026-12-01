import React, { useState } from "react";
import { api, type RegistryHit } from "../lib/api.ts";
import { shownName } from "../lib/registry_name.ts";
import { connectService, openAuthorizePage, waitForConnection } from "../lib/connect_service.ts";
import { errorMessage } from "../lib/api_error.ts";
import { useModelStore } from "../store/modelStore.ts";
import { Search } from "lucide-react";

const host = (url: string): string => { try { return new URL(url).host; } catch { return ""; } };

/** Recherche dans l'annuaire public des services d'outils pour IA (interrogé par le serveur de Boby). */
export function RegistrySearch({ onNeedsKey }: { onNeedsKey?: (url: string) => void }): React.ReactElement {
  const expert = useModelStore((st) => st.expert);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<RegistryHit[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [lastQ, setLastQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reopen, setReopen] = useState<Record<string, string>>({}); // page de connexion à rouvrir si l'onglet a été bloqué
  const [done, setDone] = useState<Set<string>>(() => new Set());
  const note = (url: string, text: string) => setNotes((n) => ({ ...n, [url]: text }));
  const markDone = (url: string) => setDone((d) => new Set(d).add(url));

  const search = async (cursor?: string) => {
    const query = cursor ? lastQ : q.trim();
    if (query.length < 2) return;
    setLoading(true);
    try {
      const res = await api.searchMcpRegistry(query, cursor);
      if (res.ok && res.hits) {
        setOffline(false);
        setLastQ(query);
        setHits(cursor ? [...(hits ?? []), ...res.hits] : res.hits);
        setNext(res.next_cursor ?? null);
      } else {
        setOffline(true);
      }
    } catch {
      setOffline(true);
    } finally {
      setLoading(false);
    }
  };

  const add = async (hit: RegistryHit) => {
    note(hit.url, "Vérification en cours…");
    try {
      const out = await connectService(shownName(hit), hit.url);
      if (out.kind === "added") { markDone(hit.url); note(hit.url, "Ajouté : retrouvez-le dans « Services connectés »."); }
      else if (out.kind === "key") note(hit.url, "Ce service demande une clé d'accès : elle se colle dans la boîte « Ajouter un service ».");
      else if (out.kind === "error") note(hit.url, out.message);
      else {
        openAuthorizePage(out.url);
        setReopen((r) => ({ ...r, [hit.url]: out.url }));
        note(hit.url, "Autorisez Boby sur la page du service, ouverte dans un autre onglet…");
        const end = await waitForConnection(out.serverId);
        setReopen((r) => { const { [hit.url]: _gone, ...rest } = r; return rest; });
        if (end === "ready") markDone(hit.url);
        note(hit.url, end === "ready" ? "Connecté : retrouvez-le dans « Services connectés »." : "La connexion n'a pas abouti. Vous pouvez recommencer.");
      }
    } catch (e) {
      note(hit.url, errorMessage(e));
    }
  };

  return (
    <section className="space-y-3" aria-labelledby="registry-title">
      <h2 id="registry-title" className="text-lg font-bold text-text">Chercher parmi des milliers de services</h2>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input
          className="bg-panel border border-border rounded-lg px-3! py-2! text-sm flex-1 text-text"
          type="search"
          aria-label="Chercher un service dans l'annuaire public"
          placeholder="Un nom ou un sujet : documentation, agenda, base de données…"
          maxLength={80}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="btn inline-flex items-center gap-2 whitespace-nowrap" disabled={loading || q.trim().length < 2}>
          <Search size={14} /> {loading ? "Recherche…" : "Chercher"}
        </button>
      </form>
      {offline && (
        <div className="text-sm text-muted" role="status">
          Impossible de joindre l'annuaire pour le moment. Le reste du catalogue reste disponible.
        </div>
      )}
      {hits && !offline && hits.length === 0 && <div className="text-sm text-muted" role="status">Aucun service connectable trouvé pour « {lastQ} ».</div>}
      {hits && hits.length > 0 && (
        <ul className="list-none p-0! space-y-2">
          {hits.map((h) => (
            <li key={h.url} className="border border-border rounded-xl p-3! bg-panel flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-bold text-text break-words">{shownName(h)}</div>
                {h.description !== shownName(h) && <p className="text-xs text-muted line-clamp-2">{h.description}</p>}
                <div className="text-[11px] text-muted-dim mt-1!">
                  {host(h.url)}{h.needs_key ? " · peut demander une clé" : ""}
                </div>
                {notes[h.url] && (
                  <div className="text-xs text-text mt-1! break-words" role="status">
                    {notes[h.url]}
                    {reopen[h.url] && /^https:\/\//i.test(reopen[h.url]!) && <>{" "}<a className="underline" href={reopen[h.url]} target="_blank" rel="noopener noreferrer">Rouvrir la page de connexion</a></>}
                    {onNeedsKey && notes[h.url]!.startsWith("Ce service demande une clé") && <>{" "}<button type="button" className="underline" onClick={() => onNeedsKey(h.url)}>Ouvrir la boîte d'ajout</button></>}
                  </div>
                )}
              </div>
              <button type="button" className="btn btn--sm shrink-0" disabled={done.has(h.url)} onClick={() => void add(h)} aria-label={done.has(h.url) ? `${shownName(h)} : déjà ajouté` : `Ajouter ${shownName(h)}`}>{done.has(h.url) ? "Déjà ajouté" : "Ajouter"}</button>
            </li>
          ))}
        </ul>
      )}
      {next && <button type="button" className="btn btn--sm" disabled={loading} onClick={() => void search(next)}>Voir plus</button>}
      <p className="text-[11px] text-muted-dim">
        {expert ? "Données issues du registre MCP officiel." : "Données issues de l'annuaire public des services d'outils pour IA."}{" "}
        Ces services sont proposés par des tiers et ne sont pas vérifiés : vos IA demandent votre accord avant chaque action.
      </p>
    </section>
  );
}
