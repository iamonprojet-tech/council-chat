import React, { useEffect, useRef, useState } from "react";

interface ResultReference {
  result_id: string;
  tool_id: string;
  iteration: number;
  char_size: number;
  sha256: string;
}
interface Passage extends ResultReference {
  found: boolean;
  start: number;
  end: number;
  next_offset: number | null;
  text: string;
}

/** Lecture de preuves déjà observées : aucun outil extérieur n'est relancé. */
export function ToolResults({ runId, revision }: { runId: string; revision: string }): React.ReactElement {
  const [results, setResults] = useState<ResultReference[]>([]);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [passage, setPassage] = useState<Passage | null>(null);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, [runId]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setListError("");
    void fetch(`/api/agentic/runs/${encodeURIComponent(runId)}/results`).then(async (response) => {
      const body = await response.json();
      if (!active) return;
      if (!response.ok || body.ok === false || !Array.isArray(body.results)) throw new Error(body.error || "Résultats indisponibles");
      setResults(body.results);
    }).catch(() => { if (active) setListError("Impossible de charger les résultats conservés."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [runId, revision, refresh]);
  const read = async (id: string, offset: number, search: string): Promise<void> => {
    const current = ++request.current;
    setSelected(id);
    setBusy(true);
    setError("");
    setPassage(null);
    try {
      const params = new URLSearchParams({ offset: String(offset), query: search });
      const response = await fetch(`/api/agentic/runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(id)}?${params}`);
      const body = await response.json();
      if (current !== request.current) return;
      if (!response.ok || !body.ok || !body.data) throw new Error(body.error || "Lecture indisponible");
      setPassage(body.data);
    } catch (e) {
      if (current === request.current) setError(e instanceof Error ? e.message : "Lecture indisponible");
    } finally {
      if (current === request.current) setBusy(false);
    }
  };
  return (
    <section aria-label="Résultats conservés" style={{ marginTop: 12, fontFamily: "var(--font-sans, sans-serif)" }}>
      <strong>Résultats conservés</strong>
      <p>Extraits de données observées, sans garantie de véracité. Conservation temporaire d’une heure.</p>
      <button disabled={loading} onClick={() => setRefresh((value) => value + 1)}>Actualiser les résultats</button>
      {loading && <p role="status">Chargement des références…</p>}
      {listError && <p role="alert">{listError}</p>}
      {results.map((result) => (
        <button key={result.result_id} onClick={() => { setQuery(""); void read(result.result_id, 0, ""); }}
          aria-pressed={selected === result.result_id}>
          Consulter {result.tool_id} · étape {result.iteration}
        </button>
      ))}
      {results.length === 0 && !loading && !listError && <p>Aucun résultat long conservé pour cette mission.</p>}
      {selected && (
        <form onSubmit={(event) => { event.preventDefault(); void read(selected, 0, query); }}>
          <label>Rechercher dans le résultat <input value={query} maxLength={160}
            onChange={(event) => setQuery(event.target.value)} /></label>
          <button type="submit" disabled={busy}>Rechercher le passage</button>
        </form>
      )}
      {busy && <p role="status">Lecture du passage…</p>}
      {error && <p role="alert">{error}</p>}
      {passage && (
        <div>
          <p>{passage.found ? `Passage ${passage.start}–${passage.end} sur ${passage.char_size}` : "Aucune correspondance dans ce résultat."}</p>
          {passage.found && <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 280, overflow: "auto" }}>{passage.text}</pre>}
          <details><summary>Provenance du passage</summary>
            <p>Référence : <code>{passage.result_id}</code></p>
            <p>Empreinte du résultat conservé : <code style={{ overflowWrap: "anywhere" }}>{passage.sha256}</code></p>
          </details>
          {passage.next_offset !== null && <button disabled={busy}
            onClick={() => void read(selected, passage.next_offset as number, "")}>Passage suivant</button>}
        </div>
      )}
    </section>
  );
}
