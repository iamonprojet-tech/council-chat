// PR2 — Project Workspace minimal (switcher + diff + patches approval).
//
// Composant autonome : state local (pas dans uiStore pour limiter la
// surface). Fetch les endpoints PR2 du serveur et propose les actions :
//  - sélection projet (ou création)
//  - lecture du diff actuel (read-only)
//  - liste des patch proposals avec approve/reject
//
// Aucun write workspace : Bibi ne peut PAS modifier le repo depuis l'UI.

import React, { useCallback, useEffect, useMemo, useState } from "react";

interface Project {
  id: string;
  name: string;
  slug: string | null;
  repo_path: string | null;
  color: string;
}

interface PatchProposal {
  id: string;
  project_id: string;
  title: string;
  diff_text: string;
  status: "pending" | "approved" | "rejected";
  author: string;
  created_at: string;
  decided_at: string | null;
  decision_reason: string | null;
}

interface DiffResponse {
  head: string | null;
  diff: string;
  repoPath: string;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`${r.status} ${r.statusText}${body ? ` — ${body}` : ""}`);
  }
  return r.json() as Promise<T>;
}

export function ProjectWorkspace(): React.ReactElement {
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [patches, setPatches] = useState<PatchProposal[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const current = useMemo(
    () => projects.find((p) => p.id === currentId) ?? null,
    [projects, currentId],
  );

  // 1. Load projects au mount
  const refreshProjects = useCallback(async () => {
    try {
      const { projects: ps } = await jsonFetch<{ projects: Project[] }>("/api/projects");
      setProjects(ps);
      if (!currentId && ps.length > 0) setCurrentId(ps[0].id);
    } catch (e) {
      setErr(`Projects: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [currentId]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  // 2. Quand current change : fetch diff + patches
  const refreshProjectData = useCallback(async (pid: string) => {
    setErr(null);
    try {
      const [d, ps] = await Promise.all([
        jsonFetch<DiffResponse>(`/api/projects/${pid}/diff`).catch(() => null),
        jsonFetch<{ patches: PatchProposal[] }>(`/api/projects/${pid}/patches`),
      ]);
      setDiff(d);
      setPatches(ps.patches);
    } catch (e) {
      setErr(`Project data: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  useEffect(() => {
    if (currentId) void refreshProjectData(currentId);
    else { setDiff(null); setPatches([]); }
  }, [currentId, refreshProjectData]);

  const onCreate = useCallback(async () => {
    if (!newName.trim()) { setErr("Nom requis"); return; }
    setBusy("create");
    setErr(null);
    try {
      const body: { name: string; slug?: string } = { name: newName.trim() };
      if (newSlug.trim()) body.slug = newSlug.trim();
      const p = await jsonFetch<Project>("/api/projects", {
        method: "POST",
        body: JSON.stringify(body),
      });
      await refreshProjects();
      setCurrentId(p.id);
      setCreating(false);
      setNewName("");
      setNewSlug("");
    } catch (e) {
      setErr(`Create: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [newName, newSlug, refreshProjects]);

  const onDecide = useCallback(async (patchId: string, decision: "approve" | "reject") => {
    setBusy(`${decision}:${patchId}`);
    setErr(null);
    try {
      await jsonFetch(`/api/patches/${patchId}/${decision}`, {
        method: "POST",
        body: JSON.stringify({ reason: null }),
      });
      if (currentId) await refreshProjectData(currentId);
    } catch (e) {
      setErr(`${decision}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [currentId, refreshProjectData]);

  return (
    <section
      className="rounded-lg border p-4 md:p-5 mb-7"
      style={{ borderColor: "var(--border)", background: "var(--bg-soft, transparent)" }}
      data-testid="project-workspace"
    >
      <div className="flex items-center gap-3 flex-wrap mb-3">
        <h2 className="serif text-lg font-medium">Workspace</h2>
        <div className="flex-1" />
        <select
          value={currentId ?? ""}
          onChange={(e) => setCurrentId(e.target.value || null)}
          className="text-[13px] px-3 h-8 rounded-md border ring-primary"
          style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
          aria-label="Sélection projet"
        >
          <option value="">— aucun —</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}{p.slug ? ` (${p.slug})` : ""}
            </option>
          ))}
        </select>
        <button
          className="shrink-0 text-[12px] md:text-[13px] px-3 h-8 rounded-md border ring-primary lift"
          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
          onClick={() => setCreating((v) => !v)}
        >
          {creating ? "Annuler" : "+ Nouveau"}
        </button>
      </div>

      {creating && (
        <div className="flex gap-2 mb-3 flex-wrap items-center">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Nom (ex: Site Vitrine)"
            className="text-[13px] px-3 h-8 rounded-md border"
            style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            disabled={busy === "create"}
          />
          <input
            type="text"
            value={newSlug}
            onChange={(e) => setNewSlug(e.target.value)}
            placeholder="slug (optionnel)"
            className="text-[13px] px-3 h-8 rounded-md border"
            style={{ borderColor: "var(--border)", color: "var(--fg)", background: "transparent" }}
            disabled={busy === "create"}
          />
          <button
            onClick={onCreate}
            disabled={busy === "create"}
            className="text-[12px] md:text-[13px] px-3 h-8 rounded-md border ring-primary lift"
            style={{ borderColor: "var(--border)", color: "var(--fg)" }}
          >
            {busy === "create" ? "Création…" : "Créer + git init"}
          </button>
        </div>
      )}

      {err && (
        <div className="text-[12px] mb-3 p-2 rounded border" style={{ borderColor: "var(--border)", color: "var(--danger, #c00)" }}>
          {err}
        </div>
      )}

      {current && (
        <>
          <div className="text-[12px] mb-3" style={{ color: "var(--fg-muted)" }}>
            <code className="mono">slug:</code> {current.slug ?? "—"} ·{" "}
            <code className="mono">repo:</code> {current.repo_path ?? "—"}
            {diff?.head && <> · <code className="mono">HEAD:</code> {diff.head.slice(0, 8)}</>}
          </div>

          <details open className="mb-3">
            <summary className="text-[13px] cursor-pointer" style={{ color: "var(--fg-muted)" }}>
              Diff actuel ({diff?.diff.length ?? 0} octets)
            </summary>
            <pre
              className="mono text-[11px] mt-2 p-3 rounded overflow-auto max-h-72"
              style={{ background: "var(--bg-elev, rgba(0,0,0,0.04))", color: "var(--fg)" }}
            >
              {diff?.diff || "(aucun changement)"}
            </pre>
          </details>

          <div>
            <div className="text-[13px] mb-2" style={{ color: "var(--fg-muted)" }}>
              Patch proposals ({patches.length})
            </div>
            {patches.length === 0 ? (
              <div className="text-[12px]" style={{ color: "var(--fg-subtle)" }}>
                Aucun patch en attente.
              </div>
            ) : (
              <ul className="space-y-2">
                {patches.map((p) => (
                  <li
                    key={p.id}
                    className="border rounded-md p-3"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="font-medium text-[13px]">{p.title}</span>
                      <span
                        className="mono text-[10px] px-1.5 py-0.5 rounded"
                        style={{
                          background: p.status === "pending" ? "rgba(250,180,0,0.15)" :
                                      p.status === "approved" ? "rgba(0,180,0,0.15)" :
                                      "rgba(200,40,40,0.15)",
                          color: "var(--fg)",
                        }}
                      >
                        {p.status}
                      </span>
                      <span className="text-[11px]" style={{ color: "var(--fg-subtle)" }}>
                        by {p.author} · {new Date(p.created_at).toLocaleString()}
                      </span>
                    </div>
                    {p.status === "pending" && (
                      <div className="flex gap-2 mt-2">
                        <button
                          onClick={() => void onDecide(p.id, "approve")}
                          disabled={busy === `approve:${p.id}`}
                          className="text-[12px] px-3 h-7 rounded-md border ring-primary lift"
                          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        >
                          {busy === `approve:${p.id}` ? "…" : "Approve"}
                        </button>
                        <button
                          onClick={() => void onDecide(p.id, "reject")}
                          disabled={busy === `reject:${p.id}`}
                          className="text-[12px] px-3 h-7 rounded-md border ring-primary lift"
                          style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        >
                          {busy === `reject:${p.id}` ? "…" : "Reject"}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
