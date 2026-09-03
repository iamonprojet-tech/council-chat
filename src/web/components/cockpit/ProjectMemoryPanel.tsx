// PR4 — Project Memory Panel : ajout / recherche / archive / supersede.
//
// Composant autonome. State local. Pas dans uiStore (limite surface).
// Affiche items active groupés par kind, badge source/confidence/status.
// Indique clairement "sera injecté dans les agents" pour les items active.
//
// Aucun affichage cross-projet : tous les fetch sont scopés à projectId.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AppDialog } from "../AppDialog.tsx";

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
const SOURCE_TYPES: SourceType[] = [
  "manual", "message", "conversation", "work_order", "patch", "audit", "system",
];

function isMemoryItem(value: unknown): value is MemoryItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<MemoryItem>;
  return typeof item.id === "string" && item.id.length > 0
    && typeof item.project_id === "string"
    && typeof item.kind === "string" && KINDS.includes(item.kind as Kind)
    && typeof item.title === "string"
    && typeof item.content === "string"
    && typeof item.source_type === "string" && SOURCE_TYPES.includes(item.source_type as SourceType)
    && (item.source_id === null || typeof item.source_id === "string")
    && typeof item.status === "string"
    && ["draft", "active", "superseded", "archived"].includes(item.status)
    && typeof item.confidence === "number" && Number.isFinite(item.confidence)
    && item.confidence >= 0 && item.confidence <= 1
    && (item.supersedes_id === null || typeof item.supersedes_id === "string")
    && typeof item.created_at === "string"
    && typeof item.updated_at === "string";
}

function parseMemoryItemsResponse(value: unknown): MemoryItem[] {
  if (!value || typeof value !== "object") throw new Error("réponse mémoire invalide");
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items) || !items.every(isMemoryItem)) {
    throw new Error("réponse mémoire invalide");
  }
  return items;
}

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
  const [sourceFilter, setSourceFilter] = useState<SourceType | "">("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{ kind: Kind; title: string; content: string }>({
    kind: "decision", title: "", content: "",
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [supersedeDraft, setSupersedeDraft] = useState<{ item: MemoryItem; title: string; content: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!projectId) { setItems([]); return; }
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "active") params.set("status", statusFilter);
      if (kindFilter) params.set("kind", kindFilter);
      if (sourceFilter) params.set("source", sourceFilter);
      if (query.trim()) {
        params.set("q", query.trim());
        const body = await api<unknown>(
          `/api/projects/${projectId}/memory/search?${params.toString()}`,
        );
        setItems(parseMemoryItemsResponse(body));
      } else {
        const body = await api<unknown>(
          `/api/projects/${projectId}/memory?${params.toString()}`,
        );
        setItems(parseMemoryItemsResponse(body));
      }
    } catch (e) {
      setErr(`Memory: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [projectId, query, statusFilter, kindFilter, sourceFilter]);

  useEffect(() => { void refresh(); }, [refresh]);

  const onCreate = useCallback(async () => {
    if (!form.title.trim() || !form.content.trim()) {
      setErr("title + content requis"); return;
    }
    setBusy("create");
    setErr(null);
    try {
      const response = await api<unknown>(`/api/projects/${projectId}/memory`, {
        method: "POST",
        body: JSON.stringify({
          kind: form.kind, title: form.title.trim(), content: form.content.trim(),
          sourceType: "manual",
        }),
      });
      if (!isMemoryItem(response)
        || response.project_id !== projectId
        || response.source_type !== "manual"
        || response.status !== "active") {
        throw new Error("réponse de création invalide");
      }
      setItems((current) => [response, ...current.filter((item) => item.id !== response.id)]);
      setCreating(false);
      setForm({ kind: "decision", title: "", content: "" });
      setQuery("");
      setStatusFilter("active");
      setKindFilter("");
      setSourceFilter("");
    } catch (e) {
      setErr(`Create: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [projectId, form]);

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

  const onSupersede = useCallback(async () => {
    const draft = supersedeDraft;
    if (!draft || !draft.title.trim() || !draft.content.trim()) return;
    setBusy(`sup:${draft.item.id}`);
    try {
      await api(`/api/memory/${draft.item.id}/supersede`, {
        method: "POST",
        body: JSON.stringify({
          newItem: {
            kind: draft.item.kind,
            title: draft.title.trim(),
            content: draft.content.trim(),
            sourceType: "manual",
          },
        }),
      });
      setSupersedeDraft(null);
      await refresh();
    } catch (e) {
      setErr(`Supersede: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [refresh, supersedeDraft]);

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
          aria-label="Filtrer la mémoire par statut"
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
          aria-label="Filtrer la mémoire par type"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as Kind | "")}
          className="text-[12px] px-2 h-8 rounded-md border"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
        >
          <option value="">tous types</option>
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <select
          aria-label="Filtrer la mémoire par source"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as SourceType | "")}
          className="text-[12px] px-2 h-8 rounded-md border"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
        >
          <option value="">toutes sources</option>
          {SOURCE_TYPES.map((source) => <option key={source} value={source}>{source}</option>)}
        </select>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="text-[12px] px-3 h-8 rounded-md border ring-primary lift"
          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
        >
          {creating ? "Annuler" : "+ Ajouter"}
        </button>
      </div>

      <input
        aria-label="Rechercher dans la mémoire du projet"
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
              aria-label="Type de la nouvelle mémoire"
              value={form.kind}
              onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as Kind }))}
              className="text-[12px] px-2 h-8 rounded-md border"
              style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            >
              {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <input
              aria-label="Titre de la nouvelle mémoire"
              type="text"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Titre"
              className="flex-1 text-[13px] px-3 h-8 rounded-md border"
              style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            />
          </div>
          <textarea
            aria-label="Contenu de la nouvelle mémoire"
            value={form.content}
            onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
            placeholder="Contenu (max 16000 chars)"
            rows={3}
            className="w-full text-[13px] px-3 py-2 rounded-md border mono"
            style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
          />
          <button
            type="button"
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
        <div role="alert" className="text-[12px] mb-3 p-2 rounded border" style={{ borderColor: "var(--border)", color: "#c00" }}>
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
                        type="button"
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
                          type="button"
                          onClick={() => setSupersedeDraft({ item: it, title: it.title, content: it.content })}
                          disabled={busy === `sup:${it.id}`}
                          className="text-[11px] px-2 h-7 rounded-md border ring-primary lift"
                          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        >
                          Supersede
                        </button>
                        <button
                          type="button"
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
      <AppDialog
        open={supersedeDraft !== null}
        title="Remplacer cette mémoire"
        description="La version actuelle restera traçable comme remplacée. La nouvelle version deviendra la référence active."
        confirmLabel="Créer la nouvelle version"
        busy={supersedeDraft !== null && busy === `sup:${supersedeDraft.item.id}`}
        confirmDisabled={!supersedeDraft?.title.trim() || !supersedeDraft?.content.trim()}
        onCancel={() => setSupersedeDraft(null)}
        onConfirm={() => void onSupersede()}
      >
        <label>
          Titre
          <input
            value={supersedeDraft?.title ?? ""}
            onChange={(event) => setSupersedeDraft((current) => current ? { ...current, title: event.target.value } : null)}
          />
        </label>
        <label>
          Contenu
          <textarea
            value={supersedeDraft?.content ?? ""}
            onChange={(event) => setSupersedeDraft((current) => current ? { ...current, content: event.target.value } : null)}
          />
        </label>
      </AppDialog>
    </section>
  );
}
