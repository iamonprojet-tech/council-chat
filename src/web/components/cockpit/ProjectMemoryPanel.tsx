// PR4 — Project Memory Panel : ajout / recherche / archive / supersede.
//
// Composant autonome. State local. Pas dans uiStore (limite surface).
// Affiche items active groupés par kind, badge source/confidence/status.
// Indique clairement "sera injecté dans les agents" pour les items active.
//
// Aucun affichage cross-projet : tous les fetch sont scopés à projectId.

import React, { useCallback, useEffect, useMemo, useState } from "react";

type Kind = "decision" | "fact" | "convention" | "command" | "gotcha"
  | "stack" | "preference" | "risk" | "todo" | "summary";
type SourceType = "manual" | "message" | "conversation" | "work_order" | "patch" | "audit" | "system";
type Status = "draft" | "active" | "superseded" | "archived";

interface MemoryItem {
  id: string;
  project_id: string;
  kind: Kind;
  title: string;
  content: string;
  source_type: SourceType;
  source_id: string | null;
  confidence: number;
  status: Status;
  supersedes_id: string | null;
  created_at: string;
  updated_at: string;
}

const KINDS: Kind[] = [
  "decision", "convention", "stack", "command", "gotcha",
  "preference", "risk", "fact", "todo", "summary",
];

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`${r.status}: ${body || r.statusText}`);
  }
  return r.json() as Promise<T>;
}

export function ProjectMemoryPanel({ projectId }: { projectId: string }): React.ReactElement {
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<Status | "all">("active");
  const [kindFilter, setKindFilter] = useState<Kind | "">("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{ kind: Kind; title: string; content: string }>({
    kind: "decision", title: "", content: "",
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!projectId) { setItems([]); return; }
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "active") params.set("status", statusFilter);
      if (kindFilter) params.set("kind", kindFilter);
      if (query.trim()) {
        const body = await api<{ items: MemoryItem[] }>(
          `/api/projects/${projectId}/memory/search?q=${encodeURIComponent(query)}${statusFilter !== "active" ? `&status=${statusFilter}` : ""}`,
        );
        setItems(body.items);
      } else {
        const body = await api<{ items: MemoryItem[] }>(
          `/api/projects/${projectId}/memory?${params.toString()}`,
        );
        setItems(body.items);
      }
    } catch (e) {
      setErr(`Memory: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [projectId, query, statusFilter, kindFilter]);

  useEffect(() => { void refresh(); }, [refresh]);

  const onCreate = useCallback(async () => {
    if (!form.title.trim() || !form.content.trim()) {
      setErr("title + content requis"); return;
    }
    setBusy("create");
    setErr(null);
    try {
      await api(`/api/projects/${projectId}/memory`, {
        method: "POST",
        body: JSON.stringify({
          kind: form.kind, title: form.title.trim(), content: form.content.trim(),
          sourceType: "manual",
        }),
      });
      setCreating(false);
      setForm({ kind: "decision", title: "", content: "" });
      await refresh();
    } catch (e) {
      setErr(`Create: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [projectId, form, refresh]);

  const onArchive = useCallback(async (id: string) => {
    setBusy(`arch:${id}`);
    try {
      await api(`/api/memory/${id}/archive`, { method: "POST", body: "{}" });
      await refresh();
    } catch (e) {
      setErr(`Archive: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const onActivate = useCallback(async (id: string) => {
    setBusy(`act:${id}`);
    try {
      await api(`/api/memory/${id}/activate`, { method: "POST", body: "{}" });
      await refresh();
    } catch (e) {
      setErr(`Activate: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const onSupersede = useCallback(async (item: MemoryItem) => {
    const newTitle = prompt(`Remplacer "${item.title}" par (nouveau titre) :`, item.title);
    if (!newTitle) return;
    const newContent = prompt("Nouveau contenu :", item.content);
    if (!newContent) return;
    setBusy(`sup:${item.id}`);
    try {
      await api(`/api/memory/${item.id}/supersede`, {
        method: "POST",
        body: JSON.stringify({
          newItem: {
            kind: item.kind, title: newTitle, content: newContent, sourceType: "manual",
          },
        }),
      });
      await refresh();
    } catch (e) {
      setErr(`Supersede: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const grouped = useMemo(() => {
    const byKind = new Map<Kind, MemoryItem[]>();
    for (const it of items) {
      const arr = byKind.get(it.kind) ?? [];
      arr.push(it);
      byKind.set(it.kind, arr);
    }
    return KINDS
      .map((k) => ({ kind: k, items: byKind.get(k) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [items]);

  const activeCount = useMemo(
    () => items.filter((i) => i.status === "active").length,
    [items],
  );

  return (
    <section
      className="rounded-lg border p-4 md:p-5 mb-7"
      style={{ borderColor: "var(--border)" }}
      data-testid="project-memory-panel"
    >
      <div className="flex items-center gap-3 flex-wrap mb-3">
        <h2 className="serif text-lg font-medium">Mémoire projet</h2>
        <span className="mono text-[10px] px-1.5 py-0.5 rounded" style={{ background: "rgba(0,180,0,0.15)", color: "var(--fg)" }}>
          {activeCount} active → injecté dans les agents
        </span>
        <div className="flex-1" />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as Status | "all")}
          className="text-[12px] px-2 h-8 rounded-md border"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
        >
          <option value="active">active</option>
          <option value="draft">draft</option>
          <option value="archived">archived</option>
          <option value="superseded">superseded</option>
          <option value="all">all</option>
        </select>
        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as Kind | "")}
          className="text-[12px] px-2 h-8 rounded-md border"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
        >
          <option value="">tous types</option>
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <button
          onClick={() => setCreating((v) => !v)}
          className="text-[12px] px-3 h-8 rounded-md border ring-primary lift"
          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
        >
          {creating ? "Annuler" : "+ Ajouter"}
        </button>
      </div>

      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Rechercher (title/content)..."
        className="w-full text-[13px] px-3 h-8 rounded-md border mb-3"
        style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
      />

      {creating && (
        <div className="border rounded-md p-3 mb-3 space-y-2" style={{ borderColor: "var(--border)" }}>
          <div className="flex gap-2">
            <select
              value={form.kind}
              onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as Kind }))}
              className="text-[12px] px-2 h-8 rounded-md border"
              style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            >
              {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <input
              type="text"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Titre"
              className="flex-1 text-[13px] px-3 h-8 rounded-md border"
              style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            />
          </div>
          <textarea
            value={form.content}
            onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
            placeholder="Contenu (max 16000 chars)"
            rows={3}
            className="w-full text-[13px] px-3 py-2 rounded-md border mono"
            style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
          />
          <button
            onClick={onCreate}
            disabled={busy === "create"}
            className="text-[12px] px-3 h-8 rounded-md border ring-primary lift"
            style={{ borderColor: "var(--border)", color: "var(--fg)" }}
          >
            {busy === "create" ? "…" : "Créer (active)"}
          </button>
          <span className="text-[11px] ml-2" style={{ color: "var(--fg-subtle)" }}>
            sourceType=manual → sera injecté direct dans les agents
          </span>
        </div>
      )}

      {err && (
        <div className="text-[12px] mb-3 p-2 rounded border" style={{ borderColor: "var(--border)", color: "#c00" }}>
          {err}
        </div>
      )}

      {grouped.length === 0 && !err && (
        <div className="text-[12px]" style={{ color: "var(--fg-subtle)" }}>
          Aucune mémoire pour ce projet.
        </div>
      )}

      <div className="space-y-4">
        {grouped.map(({ kind, items: kindItems }) => (
          <div key={kind}>
            <h3 className="text-[11px] uppercase tracking-wider mb-2 mono" style={{ color: "var(--fg-muted)" }}>
              {kind} ({kindItems.length})
            </h3>
            <ul className="space-y-2">
              {kindItems.map((it) => (
                <li
                  key={it.id}
                  className="border rounded-md p-3"
                  style={{ borderColor: "var(--border)" }}
                  data-testid={`memory-item-${it.id}`}
                >
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className="font-medium text-[13px]">{it.title}</span>
                    <span
                      className="mono text-[10px] px-1.5 py-0.5 rounded"
                      style={{
                        background: it.status === "active" ? "rgba(0,180,0,0.15)" :
                                    it.status === "draft" ? "rgba(250,180,0,0.15)" :
                                    it.status === "superseded" ? "rgba(120,120,200,0.15)" :
                                    "rgba(180,180,180,0.15)",
                        color: "var(--fg)",
                      }}
                    >
                      {it.status}
                    </span>
                    <span className="mono text-[10px] px-1.5 py-0.5 rounded" style={{ background: "rgba(0,0,0,0.05)" }}>
                      {it.source_type}{it.source_id ? `:${it.source_id.slice(0, 8)}` : ""}
                    </span>
                    {it.confidence < 1.0 && (
                      <span className="mono text-[10px]" style={{ color: "var(--fg-subtle)" }}>
                        conf {it.confidence.toFixed(2)}
                      </span>
                    )}
                    <span className="text-[11px] ml-auto" style={{ color: "var(--fg-subtle)" }}>
                      {new Date(it.updated_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="text-[12px] whitespace-pre-wrap mb-2" style={{ color: "var(--fg-muted)" }}>
                    {it.content.length > 240 ? it.content.slice(0, 240) + "…" : it.content}
                  </div>
                  <div className="flex gap-1.5 flex-wrap">
                    {it.status === "draft" && (
                      <button
                        onClick={() => void onActivate(it.id)}
                        disabled={busy === `act:${it.id}`}
                        className="text-[11px] px-2 h-7 rounded-md border ring-primary lift"
                        style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                      >
                        Activer
                      </button>
                    )}
                    {(it.status === "draft" || it.status === "active") && (
                      <>
                        <button
                          onClick={() => void onSupersede(it)}
                          disabled={busy === `sup:${it.id}`}
                          className="text-[11px] px-2 h-7 rounded-md border ring-primary lift"
                          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        >
                          Supersede
                        </button>
                        <button
                          onClick={() => void onArchive(it.id)}
                          disabled={busy === `arch:${it.id}`}
                          className="text-[11px] px-2 h-7 rounded-md border ring-primary lift"
                          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        >
                          Archive
                        </button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
