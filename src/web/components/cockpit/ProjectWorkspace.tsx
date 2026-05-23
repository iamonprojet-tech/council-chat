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
import { ProjectMemoryPanel } from "./ProjectMemoryPanel.tsx";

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

interface SandboxStatus {
  optIn: boolean;
  dockerAvailable: boolean;
  dockerReason?: string;
  dockerRootless: boolean;
  dockerEndpoint?: string;
  workspaceImageAvailable: boolean;
  realWorkspaceSandboxWired: boolean;
  /** True UNIQUEMENT si optIn + docker + rootless + image + wired. */
  writeEnabled: boolean;
}

interface CommandResult {
  ok: boolean;
  commandKey: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
}

interface ReviewSummary {
  verdict: "PASS" | "WARN" | "BLOCK" | "ERROR";
  sessionId: string;
  summary: string;
  votes: Array<{ agent: string; verdict: string; findings: unknown[] }>;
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

  // PR3 : commands, review, apply
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null);
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [commandOutput, setCommandOutput] = useState<CommandResult | null>(null);
  const [reviewByPatch, setReviewByPatch] = useState<Record<string, ReviewSummary>>({});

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

  // PR3 : load sandbox status (au mount + à chaque change projet)
  useEffect(() => {
    void jsonFetch<SandboxStatus>("/api/sandbox/status")
      .then(setSandbox)
      .catch(() => { /* silent */ });
  }, [currentId]);

  // PR3 : load command allowlist quand projet change
  useEffect(() => {
    if (!currentId) { setAllowlist([]); return; }
    void jsonFetch<{ allowlist: string[] }>(`/api/projects/${currentId}/commands`)
      .then((r) => setAllowlist(r.allowlist))
      .catch(() => setAllowlist([]));
  }, [currentId]);

  const onRunCommand = useCallback(async (commandKey: string) => {
    if (!currentId) return;
    setBusy(`cmd:${commandKey}`);
    setCommandOutput(null);
    setErr(null);
    try {
      const r = await fetch(`/api/projects/${currentId}/commands`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commandKey }),
      });
      if (r.status === 403) {
        const body = await r.json() as { error: string };
        setErr(`Refusé: ${body.error}`);
        return;
      }
      if (!r.ok) {
        const t = await r.text();
        setErr(`Command: ${r.status} ${t}`);
        return;
      }
      setCommandOutput(await r.json() as CommandResult);
    } catch (e) {
      setErr(`Command: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, [currentId]);

  const onReview = useCallback(async (patchId: string) => {
    setBusy(`review:${patchId}`);
    setErr(null);
    try {
      const r = await fetch(`/api/patches/${patchId}/review`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!r.ok) {
        const body = await r.json() as { error: string };
        setErr(`Review: ${body.error}`);
        return;
      }
      const summary = await r.json() as ReviewSummary;
      setReviewByPatch((prev) => ({ ...prev, [patchId]: summary }));
    } catch (e) {
      setErr(`Review: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }, []);

  const onApply = useCallback(async (patchId: string) => {
    if (!confirm("Appliquer ce patch ? Cette action est irréversible (commit Git).")) return;
    setBusy(`apply:${patchId}`);
    setErr(null);
    try {
      const r = await fetch(`/api/patches/${patchId}/apply`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await r.json() as Record<string, unknown>;
      if (!r.ok) {
        setErr(`Apply: ${body.error ?? r.status} — ${JSON.stringify(body.detail ?? "")}`);
        return;
      }
      if (currentId) await refreshProjectData(currentId);
    } catch (e) {
      setErr(`Apply: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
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
          <div className="text-[12px] mb-3 flex flex-wrap gap-x-3 gap-y-1" style={{ color: "var(--fg-muted)" }}>
            <span><code className="mono">slug:</code> {current.slug ?? "—"}</span>
            <span><code className="mono">repo:</code> {current.repo_path ?? "—"}</span>
            {diff?.head && <span><code className="mono">HEAD:</code> {diff.head.slice(0, 8)}</span>}
            {sandbox && (
              <span
                className="mono text-[10px] px-1.5 py-0.5 rounded"
                style={{
                  background: sandbox.writeEnabled ? "rgba(0,180,0,0.15)" : "rgba(200,100,0,0.15)",
                  color: "var(--fg)",
                }}
                title={[
                  `optIn: ${sandbox.optIn}`,
                  `docker: ${sandbox.dockerAvailable}${sandbox.dockerReason ? ` (${sandbox.dockerReason})` : ""}`,
                  `dockerRootless: ${sandbox.dockerRootless}${sandbox.dockerEndpoint ? ` (${sandbox.dockerEndpoint})` : ""}`,
                  `imageAvailable: ${sandbox.workspaceImageAvailable}`,
                  `wired: ${sandbox.realWorkspaceSandboxWired}`,
                  `→ writeEnabled: ${sandbox.writeEnabled}`,
                ].join("\n")}
              >
                write: {sandbox.writeEnabled ? "ENABLED" : "DISABLED"}
                {!sandbox.writeEnabled && (
                  <>
                    {" — "}
                    {!sandbox.optIn && "opt-in env manquant"}
                    {sandbox.optIn && !sandbox.dockerAvailable && "Docker injoignable"}
                    {sandbox.optIn && sandbox.dockerAvailable && !sandbox.dockerRootless && "Docker rootful refusé"}
                    {sandbox.optIn && sandbox.dockerAvailable && sandbox.dockerRootless && !sandbox.workspaceImageAvailable && "image workspace absente"}
                    {sandbox.optIn && sandbox.dockerAvailable && sandbox.dockerRootless && sandbox.workspaceImageAvailable && !sandbox.realWorkspaceSandboxWired && "executor not wired yet"}
                  </>
                )}
              </span>
            )}
          </div>

          {/* PR3 — commandes allowlistées */}
          {allowlist.length > 0 && (
            <div className="mb-4">
              <div className="text-[13px] mb-2" style={{ color: "var(--fg-muted)" }}>
                Commandes allowlistées ({allowlist.length})
                {sandbox && !sandbox.writeEnabled && (
                  <span className="ml-2 text-[11px]" style={{ color: "var(--fg-subtle)" }}>
                    — write bloqué tant que sandbox inactive
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {allowlist.map((key) => (
                  <button
                    key={key}
                    onClick={() => void onRunCommand(key)}
                    disabled={busy === `cmd:${key}` || (sandbox?.writeEnabled === false)}
                    className="text-[11px] px-2 h-7 rounded-md border ring-primary lift mono"
                    style={{ borderColor: "var(--border)", color: "var(--fg)", opacity: sandbox?.writeEnabled === false ? 0.5 : 1 }}
                    title={sandbox?.writeEnabled === false ? "Write disabled — voir badge sandbox pour la raison" : key}
                  >
                    {busy === `cmd:${key}` ? "…" : key}
                  </button>
                ))}
              </div>
              {commandOutput && (
                <details open className="mt-2">
                  <summary className="text-[12px] cursor-pointer" style={{ color: "var(--fg-muted)" }}>
                    {commandOutput.commandKey} · exit={commandOutput.exitCode ?? "?"} · {commandOutput.durationMs}ms
                    {commandOutput.timedOut && " · TIMEOUT"}
                  </summary>
                  {commandOutput.stdout && (
                    <pre className="mono text-[11px] mt-1 p-2 rounded max-h-48 overflow-auto" style={{ background: "var(--bg-elev, rgba(0,0,0,0.04))" }}>
                      {commandOutput.stdout}{commandOutput.stdoutTruncated ? "\n…(truncated)" : ""}
                    </pre>
                  )}
                  {commandOutput.stderr && (
                    <pre className="mono text-[11px] mt-1 p-2 rounded max-h-48 overflow-auto" style={{ background: "rgba(200,40,40,0.08)" }}>
                      {commandOutput.stderr}{commandOutput.stderrTruncated ? "\n…(truncated)" : ""}
                    </pre>
                  )}
                </details>
              )}
            </div>
          )}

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

          {/* PR4 — Mémoire projet (panel séparé) */}
          <ProjectMemoryPanel projectId={current.id} />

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
                    {reviewByPatch[p.id] && (
                      <div className="text-[11px] mt-1 flex items-center gap-2">
                        <span
                          className="mono px-1.5 py-0.5 rounded"
                          style={{
                            background: reviewByPatch[p.id].verdict === "PASS" ? "rgba(0,180,0,0.15)" :
                                        reviewByPatch[p.id].verdict === "WARN" ? "rgba(250,180,0,0.15)" :
                                        reviewByPatch[p.id].verdict === "BLOCK" ? "rgba(200,40,40,0.15)" :
                                        "rgba(120,120,120,0.15)",
                            color: "var(--fg)",
                          }}
                        >
                          council: {reviewByPatch[p.id].verdict}
                        </span>
                        <span style={{ color: "var(--fg-subtle)" }}>{reviewByPatch[p.id].summary}</span>
                      </div>
                    )}
                    <div className="flex gap-2 mt-2 flex-wrap">
                      {p.status === "pending" && (
                        <>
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
                        </>
                      )}
                      <button
                        onClick={() => void onReview(p.id)}
                        disabled={busy === `review:${p.id}`}
                        className="text-[12px] px-3 h-7 rounded-md border ring-primary lift"
                        style={{ borderColor: "var(--border)", color: "var(--fg)" }}
                        title="Council Claude+Codex review du diff"
                      >
                        {busy === `review:${p.id}` ? "…" : "Council review"}
                      </button>
                      {p.status === "approved" && (
                        <button
                          onClick={() => void onApply(p.id)}
                          disabled={busy === `apply:${p.id}` || (sandbox?.writeEnabled === false)}
                          className="text-[12px] px-3 h-7 rounded-md border ring-primary lift"
                          style={{
                            borderColor: "var(--border)",
                            color: "var(--fg)",
                            opacity: sandbox?.writeEnabled === false ? 0.5 : 1,
                          }}
                          title={sandbox?.writeEnabled === false ? "Write disabled — voir badge sandbox pour la raison" : "git apply + commit"}
                        >
                          {busy === `apply:${p.id}` ? "…" : "Apply (commit)"}
                        </button>
                      )}
                    </div>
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
