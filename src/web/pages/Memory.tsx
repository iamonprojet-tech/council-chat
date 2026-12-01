// PR-MEM-V2 — Page /memory : recherche, stats, timeline, reindex.
//
// UX :
//   - Header : total chunks + by_source + last_indexed + bouton reindex
//   - Search box (q + source filter) → liste chunks scorés
//   - Timeline (40 derniers chunks par source_ts desc)
//   - Toggle "Mémoire projet V2" (POST /api/memory/v2/toggle)

import { useCallback, useEffect, useMemo, useState } from "react";
import { Brain, Star } from "lucide-react";
import { api } from "../lib/api.ts";
import { SkillsSection } from "../components/SkillsSection.tsx";
import { UserMemorySection } from "../components/UserMemorySection.tsx";
import { useModelStore } from "../store/modelStore.ts";

type ChunkPreview = {
  id: string;
  source: string;
  source_path: string;
  title: string;
  content_preview: string;
  priority_boost: number;
  source_ts: string | null;
  indexed_at: string;
  score: number;
  bm25: number;
  recency: number;
};

type Stats = {
  enabled: boolean;
  fts_available: boolean;
  total_chunks: number;
  by_source: { source: string; n: number }[];
  last_indexed_at: string | null;
  indexing: boolean;
  last_run: { startedAt: string; stats: { duration_ms: number; indexed: number } } | null;
  repo_root: string;
};

type TimelineItem = {
  id: string;
  source: string;
  source_path: string;
  title: string;
  source_ts: string | null;
  indexed_at: string;
  priority_boost: number;
};

const SOURCES = ["", "code", "doc", "cdc", "git", "classroom", "conversation"];
const SOURCE_LABEL: Record<string, string> = {
  "": "Toutes",
  code: "Code",
  doc: "Docs",
  cdc: "CDC",
  git: "Git",
  classroom: "Atelier",
  conversation: "Conversations",
};

// Titre lisible : les chunks code ont souvent des titres type "</div>" ou "};" —
// dans ce cas on affiche le chemin du fichier (source_path) comme texte principal.
function displayTitle(item: { source: string; source_path: string; title: string }): string {
  const t = item.title || "";
  if (item.source === "code" || !/[a-zA-Z]{3}/.test(t)) {
    return item.source_path || t || "Sans titre";
  }
  return t || "Sans titre";
}

async function apiGet<T>(path: string): Promise<T> {
  const r = await fetch(path, { credentials: "include" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  // Sans corps, on N'ENVOIE PAS `Content-Type: application/json` : Fastify
  // rejette sinon la requête en 400 FST_ERR_CTP_EMPTY_JSON_BODY avant même
  // d'atteindre le handler. C'était la cause du « Réindexer » en 400 alors que
  // le même appel en curl avec un corps correct renvoyait 202 — le correctif
  // posé sur `jpost` (lib/api.ts) avait manqué CE helper dupliqué.
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

export function MemoryPage(): React.ReactElement {
  const [stats, setStats] = useState<Stats | null>(null);
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [results, setResults] = useState<ChunkPreview[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedContent, setExpandedContent] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const s = await apiGet<Stats>("/api/memory/v2/stats");
      setStats(s);
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  const loadTimeline = useCallback(async () => {
    try {
      const t = await apiGet<{ items: TimelineItem[] }>("/api/memory/v2/timeline?limit=40");
      setTimeline(t.items);
    } catch (e) {
      // Erreur affichée dans le bandeau (plus de catch silencieux)
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    void loadStats();
    void loadTimeline();
  }, [loadStats, loadTimeline]);

  useEffect(() => {
    if (!reindexing) return;
    const id = setInterval(async () => {
      const s = await apiGet<Stats>("/api/memory/v2/stats");
      setStats(s);
      if (!s.indexing) {
        setReindexing(false);
        await loadTimeline();
      }
    }, 1500);
    return () => clearInterval(id);
  }, [reindexing, loadTimeline]);

  const search = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      const url = new URL("/api/memory/v2/search", window.location.origin);
      url.searchParams.set("q", q);
      url.searchParams.set("k", "20");
      if (source) url.searchParams.set("source", source);
      const r = await apiGet<{ results: ChunkPreview[] }>(url.pathname + url.search);
      setResults(r.results);
      setHasSearched(true);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }, [q, source]);

  const reindex = useCallback(async () => {
    setErr(null);
    try {
      await apiPost("/api/memory/v2/reindex");
      setReindexing(true);
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  const toggleEnabled = useCallback(async () => {
    if (!stats) return;
    const next = !stats.enabled;
    try {
      await apiPost<{ enabled: boolean }>("/api/memory/v2/toggle", { enabled: next });
      await loadStats();
    } catch (e) {
      setErr(String(e));
    }
  }, [stats, loadStats]);

  const openChunk = useCallback(async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      setExpandedContent(null);
      return;
    }
    try {
      const c = await apiGet<{ content: string }>(`/api/memory/v2/chunk/${id}`);
      setExpandedId(id);
      setExpandedContent(c.content);
    } catch (e) {
      setErr(String(e));
    }
  }, [expandedId]);

  const totalBySource = useMemo(() => {
    if (!stats) return 0;
    return stats.by_source.reduce((acc, s) => acc + s.n, 0);
  }, [stats]);

  const expert = useModelStore((st) => st.expert);
  return (
    <div style={{
      padding: "20px 28px",
      fontFamily: "var(--sans)", // le thème (clair claude.ai ou legacy sombre) décide de la police
      color: "var(--text)",
      background: "var(--bg)",
      minHeight: "100vh",
      overflowY: "auto",
    }}>
      <UserMemorySection />
      {/* Mode Simple : ce que la personne a confié à boby, rien de la machinerie d'indexation. */}
      {expert && <>
      <header style={{ marginBottom: 24 }}>
        <h2 style={{
          fontSize: 24, fontWeight: 600, margin: 0,
          display: "flex", alignItems: "center", gap: 10,
        }}>
          <Brain size={20} strokeWidth={1.75} style={{ color: "var(--muted)" }} aria-hidden="true" />
          Mémoire des projets
        </h2>
        <p style={{ color: "var(--muted)", fontSize: 13, margin: "6px 0 0 0" }}>
          boby relit vos projets et glisse les dix passages les plus utiles dans chaque demande.
        </p>
      </header>

      {err && (
        <div style={{
          background: "var(--panel-2)", border: "1px solid var(--red)",
          padding: "8px 12px", borderRadius: 6, color: "var(--red)",
          marginBottom: 16, fontSize: 12,
        }}>
          {err}
        </div>
      )}

      <section style={{
        display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
        gap: 12, marginBottom: 20,
      }}>
        <StatCard label="Passages retenus" value={stats?.total_chunks ?? "—"} />
        {/* « En attente » s'affichait dès que l'indexeur n'était pas en train
            de tourner — c'est-à-dire presque toujours, index complet compris
            (audit UI 2026-08-10, P4 #27). On dit maintenant l'état réel. */}
        <StatCard label="Statut" value={memoryStatusLabel(stats)} />
        <StatCard label="Recherche rapide" value={stats?.fts_available ? "active" : "simplifiée"} />
        <StatCard label="Mémoire des projets" value={stats?.enabled ? "activée" : "arrêtée"} onClick={toggleEnabled} />
        <StatCard
          label="Dernière lecture"
          value={stats?.last_indexed_at
            ? new Date(stats.last_indexed_at).toLocaleString("fr-FR")
            : "—"}
        />
      </section>

      <section style={{
        display: "flex", gap: 8, marginBottom: 20, alignItems: "center", flexWrap: "wrap",
      }}>
        <input
          type="search"
          aria-label="Rechercher dans la mémoire"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setResults([]);
            setHasSearched(false);
          }}
          onKeyDown={(e) => e.key === "Enter" && q.trim() && search()}
          placeholder="Recherche dans la mémoire (ex: PRs mergées cette semaine)"
          style={{
            flex: "1 1 280px",
            background: "var(--panel)", border: "1px solid var(--border)",
            color: "var(--text)", padding: "8px 12px", borderRadius: 6, fontSize: 14,
          }}
        />
        <select
          aria-label="Filtrer par source"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setResults([]);
            setHasSearched(false);
          }}
          style={{
            background: "var(--panel)", border: "1px solid var(--border)",
            color: "var(--text)", padding: "8px 12px", borderRadius: 6, fontSize: 14,
          }}
        >
          {SOURCES.map((s) => (
            <option key={s || "all"} value={s}>{SOURCE_LABEL[s] ?? s}</option>
          ))}
        </select>
        <button onClick={search} disabled={busy || !q.trim()} style={btnPrimary}>
          {busy ? "…" : "Chercher"}
        </button>
        <button onClick={reindex} disabled={reindexing || stats?.indexing} style={btnSecondary}>
          {reindexing || stats?.indexing ? "Relecture en cours…" : "Relire les projets"}
        </button>
      </section>

      <section style={{ marginBottom: 28 }}>
        {results.length > 0 && (
          <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>
            Résultats ({results.length})
          </h2>
        )}
        {results.length === 0 && !busy && (
          <p role="status" style={{ color: "var(--muted)", fontSize: 13 }}>
            {hasSearched
              ? `Aucun résultat pour « ${q.trim()} ». Essaie un autre terme ou une autre source.`
              : "Saisissez une requête puis lancez la recherche pour explorer la mémoire."}
          </p>
        )}
        {results.map((c) => (
          <div key={c.id} style={chunkRow} onClick={() => openChunk(c.id)}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  <span style={sourceTag(c.source)}>{c.source}</span>
                  <span style={{ marginLeft: 8 }}>{c.source_path}</span>
                  {c.priority_boost > 0 && (
                    <span style={{
                      marginLeft: 8, color: "var(--muted)",
                      display: "inline-flex", alignItems: "center", gap: 4,
                      verticalAlign: "middle",
                    }}>
                      <Star size={11} strokeWidth={1.75} aria-hidden="true" />
                      boost {c.priority_boost.toFixed(1)}
                    </span>
                  )}
                </div>
                <div style={{
                  fontWeight: 600, fontSize: 14, marginTop: 4,
                  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                }}>{displayTitle(c)}</div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, whiteSpace: "pre-wrap" }}>
                  {c.content_preview}
                </div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0, fontSize: 11, color: "var(--muted)" }}>
                <div>score {c.score.toFixed(2)}</div>
                <div>bm25 {c.bm25.toFixed(2)}</div>
                <div>rec {c.recency.toFixed(2)}</div>
              </div>
            </div>
            {expandedId === c.id && expandedContent && (
              <pre style={{
                marginTop: 12, padding: 12, background: "var(--bg)",
                border: "1px solid var(--border-soft)", borderRadius: 4,
                color: "var(--text)", fontSize: 11, overflow: "auto",
                whiteSpace: "pre-wrap", maxHeight: 360,
              }}>{expandedContent}</pre>
            )}
          </div>
        ))}
      </section>

      <section>
        <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Activité récente (40 derniers)</h2>
        <div style={{ fontSize: 12, color: "var(--muted)" }}>
          {timeline.length === 0 ? "Aucune entrée pour le moment." : null}
          {timeline.map((t) => (
            <div key={t.id} style={{
              padding: "6px 0", borderBottom: "1px solid var(--border-soft)",
              display: "flex", gap: 12, alignItems: "center",
            }}>
              <span style={sourceTag(t.source)}>{t.source}</span>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {displayTitle(t)}
              </span>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>
                {t.source_ts ? new Date(t.source_ts).toLocaleDateString("fr-FR") : "—"}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Spec 009 — bibliothèque de skills (procédures d'instance). */}
      <SkillsSection />
      </>}
    </div>
  );
}

/**
 * État réel de l'index mémoire. `indexing` ne dit que « l'indexeur tourne en ce
 * moment » : l'afficher comme « En attente » le reste du temps laissait croire
 * que rien n'était indexé, alors que FTS5 servait déjà des milliers de chunks
 * (audit UI 2026-08-10, P4 #27).
 */
export function memoryStatusLabel(stats: Stats | null): string {
  if (!stats) return "—";
  if (stats.indexing) return "Indexation…";
  if (!stats.enabled) return "Désactivée";
  if (stats.total_chunks > 0) return "Indexé";
  return "Vide — jamais indexé";
}

function StatCard({ label, value, onClick }: {
  label: string;
  value: React.ReactNode;
  onClick?: () => void;
}): React.ReactElement {
  return (
    <div
      onClick={onClick}
      style={{
        background: "var(--panel)",
        border: "1px solid var(--border)",
        padding: "12px 14px",
        borderRadius: 6,
        cursor: onClick ? "pointer" : "default",
      }}
    >
      <div style={{ fontSize: 11, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.6 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>{value}</div>
    </div>
  );
}

const btnPrimary: React.CSSProperties = {
  // Blanc sur l'accent : 2,6:1 en thème sombre, où l'accent est clair. Le token
  // prévu pour ça donne 7,3:1 (audit ticket unique 2026-08-10, P3 #43).
  background: "var(--accent)", color: "var(--primary-fg, #fff)", border: "none", padding: "8px 14px",
  borderRadius: 6, fontSize: 14, cursor: "pointer", fontWeight: 600,
};
const btnSecondary: React.CSSProperties = {
  background: "transparent", color: "var(--text)", border: "1px solid var(--border)",
  padding: "8px 14px", borderRadius: 6, fontSize: 14, cursor: "pointer",
};
const chunkRow: React.CSSProperties = {
  background: "var(--panel)", border: "1px solid var(--border-soft)",
  padding: 12, borderRadius: 6, marginBottom: 8, cursor: "pointer",
};
function sourceTag(src: string): React.CSSProperties {
  // Tokens du thème (clair/sombre) plutôt que hex hardcodés
  const colors: Record<string, string> = {
    code: "var(--accent)", doc: "var(--green)", cdc: "var(--amber)",
  };
  const token = colors[src] || "var(--muted)";
  return {
    // Fond translucide via color-mix (le suffixe alpha "33" ne marche qu'avec des hex)
    background: `color-mix(in oklch, ${token} 18%, transparent)`,
    color: token,
    padding: "2px 6px",
    borderRadius: 3,
    fontSize: 10,
    fontWeight: 600,
    textTransform: "uppercase",
  };
}
