// Éditeur de code "Cursor-in-boby" — première tranche.
// Arborescence (gauche) + éditeur de code (centre) + panneau IA (droite) branché sur le relais
// LLM de boby (/api/editor/ai-edit). Workspace cloisonné côté serveur.
//
// Coloration : textarea transparent superposé à un <pre> coloré par highlight.js (déjà dans le
// bundle via ChatThread). AUCUNE dépendance CDN (audit Codex 8-juin : Monaco-CDN = supply-chain
// HIGH sur une app authentifiée → remplacé par highlight.js local, langues chargées à la demande).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, ReactNode, SetStateAction } from "react";
import { Save, Sparkles, Check, X, File, Folder, FilePlus } from "lucide-react";
import hljs from "highlight.js/lib/core";
import "highlight.js/styles/github-dark.css";
import { AppDialog } from "./AppDialog.tsx";
import { renderSafeHighlight } from "../lib/safe_highlight.ts";

import { useEditorSession } from "../lib/editor_session.ts";

type TreeNode = { name: string; path: string; type: "file" | "dir"; children?: TreeNode[] };

// --- highlight.js : langues chargées à la demande (un chunk async par grammaire, dédupé par Vite) ---
const LANG_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  javascript: () => import("highlight.js/lib/languages/javascript"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  python: () => import("highlight.js/lib/languages/python"),
  bash: () => import("highlight.js/lib/languages/bash"),
  json: () => import("highlight.js/lib/languages/json"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  xml: () => import("highlight.js/lib/languages/xml"),
  css: () => import("highlight.js/lib/languages/css"),
  scss: () => import("highlight.js/lib/languages/scss"),
  sql: () => import("highlight.js/lib/languages/sql"),
  rust: () => import("highlight.js/lib/languages/rust"),
  go: () => import("highlight.js/lib/languages/go"),
  java: () => import("highlight.js/lib/languages/java"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  c: () => import("highlight.js/lib/languages/c"),
  php: () => import("highlight.js/lib/languages/php"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  ini: () => import("highlight.js/lib/languages/ini"),
};

const langPromises = new Map<string, Promise<boolean>>();

function ensureLanguage(lang: string): Promise<boolean> {
  if (!lang) return Promise.resolve(false);
  if (hljs.getLanguage(lang)) return Promise.resolve(true);
  const loader = LANG_LOADERS[lang];
  if (!loader) return Promise.resolve(false);
  let p = langPromises.get(lang);
  if (!p) {
    p = loader()
      .then((mod) => {
        hljs.registerLanguage(lang, mod.default as Parameters<typeof hljs.registerLanguage>[1]);
        return true;
      })
      .catch(() => false);
    langPromises.set(lang, p);
  }
  return p;
}

function langFromPath(p: string): string {
  const ext = p.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    json: "json", md: "markdown", css: "css", scss: "scss", html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml",
    py: "python", sh: "bash", yml: "yaml", yaml: "yaml", sql: "sql", go: "go", rs: "rust", java: "java",
    c: "c", h: "c", cpp: "cpp", php: "php", rb: "ruby", toml: "ini", ini: "ini", conf: "ini", dockerfile: "dockerfile",
  };
  return map[ext] ?? "";
}

async function api(path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(path, { credentials: "include", ...init });
  if (!res.ok) {
    const failure = await res.json().catch(() => ({}));
    throw Object.assign(new Error(failure.message ?? failure.error ?? `HTTP ${res.status}`), { status: res.status });
  }
  return res.json();
}

// Métriques partagées entre le <textarea> (saisie) et le <pre> (coloration) : elles DOIVENT
// être identiques sinon le texte coloré se décale sous le curseur.
const SHARED: CSSProperties = {
  margin: 0, border: "none", padding: 10, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 13, lineHeight: "1.5", tabSize: 2, whiteSpace: "pre", overflowWrap: "normal", letterSpacing: "normal",
};

// Thème CLAIR pour l'éditeur. `github-dark.css` est importé globalement (tokens clairs sur
// fond sombre) → sur le fond ivoire de l'app ce serait illisible. On surcharge donc les classes
// `.hljs-*` UNIQUEMENT dans le scope de l'éditeur (`.boby-editor-light`) avec des couleurs
// sombres lisibles sur clair. Couleurs alignées sur le brief (commentaires #6E6B64,
// mots-clés var(--primary), strings #5E8F6E).
const EDITOR_LIGHT_CSS = `
.boby-editor-light .hljs { color: var(--fg); background: transparent; }
.boby-editor-light .hljs-comment,
.boby-editor-light .hljs-quote { color: #6E6B64; font-style: italic; }
.boby-editor-light .hljs-keyword,
.boby-editor-light .hljs-selector-tag,
.boby-editor-light .hljs-literal,
.boby-editor-light .hljs-section,
.boby-editor-light .hljs-link,
.boby-editor-light .hljs-meta,
.boby-editor-light .hljs-meta-keyword { color: var(--primary); }
.boby-editor-light .hljs-string,
.boby-editor-light .hljs-regexp,
.boby-editor-light .hljs-meta .hljs-string { color: #5E8F6E; }
.boby-editor-light .hljs-number,
.boby-editor-light .hljs-symbol,
.boby-editor-light .hljs-bullet { color: #9A5B2E; }
.boby-editor-light .hljs-title,
.boby-editor-light .hljs-title.function_,
.boby-editor-light .hljs-built_in,
.boby-editor-light .hljs-name { color: #4A6FA5; }
.boby-editor-light .hljs-attr,
.boby-editor-light .hljs-attribute,
.boby-editor-light .hljs-variable,
.boby-editor-light .hljs-template-variable,
.boby-editor-light .hljs-params,
.boby-editor-light .hljs-property { color: #7A4FA0; }
.boby-editor-light .hljs-type,
.boby-editor-light .hljs-class .hljs-title,
.boby-editor-light .hljs-selector-id,
.boby-editor-light .hljs-selector-class,
.boby-editor-light .hljs-doctag,
.boby-editor-light .hljs-tag { color: var(--fg); }
.boby-editor-light .hljs-deletion { color: var(--danger); }
.boby-editor-light .hljs-addition { color: var(--success); }
.boby-editor-light .hljs-emphasis { font-style: italic; }
.boby-editor-light .hljs-strong { font-weight: 600; }
`;

function CodeEditor({ value, language, label, onChange, readOnly }: {
  value: string;
  language: string;
  label: string;
  onChange: (v: string) => void;
  readOnly: boolean;
}) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const [highlighted, setHighlighted] = useState<ReactNode>(value);

  useEffect(() => {
    let alive = true;
    const render = () => {
      let out: ReactNode;
      try {
        out = language && hljs.getLanguage(language)
          ? renderSafeHighlight(hljs.highlight(value, { language }), value)
          : value;
      } catch {
        out = value;
      }
      if (alive) setHighlighted(out);
    };
    render();
    if (language && !hljs.getLanguage(language)) ensureLanguage(language).then((ok) => { if (ok) render(); });
    return () => { alive = false; };
  }, [value, language]);

  const syncScroll = useCallback(() => {
    if (preRef.current && taRef.current) {
      preRef.current.scrollTop = taRef.current.scrollTop;
      preRef.current.scrollLeft = taRef.current.scrollLeft;
    }
  }, []);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const { selectionStart: s, selectionEnd: en } = ta;
      const next = value.slice(0, s) + "  " + value.slice(en);
      onChange(next);
      requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2; });
    }
  }, [value, onChange]);

  return (
    <div className="boby-editor-light" style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden", background: "var(--surface)" }}>
      {/* Tokens de coloration adaptés au fond clair, scopés `.boby-editor-light` (cf. EDITOR_LIGHT_CSS). */}
      <style>{EDITOR_LIGHT_CSS}</style>
      <pre
        ref={preRef}
        aria-hidden
        style={{ ...SHARED, position: "absolute", inset: 0, overflow: "auto", pointerEvents: "none", color: "var(--fg)" }}
      >
        <code className="hljs" style={{ background: "transparent", padding: 0 }}>
          {highlighted}{"\n"}
        </code>
      </pre>
      <textarea
        ref={taRef}
        aria-label={label}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        onScroll={syncScroll}
        onKeyDown={onKeyDown}
        spellCheck={false}
        wrap="off"
        style={{
          ...SHARED, position: "absolute", inset: 0, overflow: "auto", resize: "none", outline: "none",
          background: "transparent", color: "transparent", caretColor: "var(--fg)",
        }}
      />
    </div>
  );
}

function FileTree({ nodes, openPath, onOpen, depth = 0 }: {
  nodes: TreeNode[]; openPath: string | null; onOpen: (p: string) => void; depth?: number;
}): ReactNode {
  return (
    <ul style={{ listStyle: "none", margin: 0, paddingLeft: depth === 0 ? 0 : 12 }}>
      {nodes.map((n) => (
        <li key={n.path}>
          {n.type === "dir" ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "2px 6px", color: "var(--fg-muted, #9aa1ad)" }}>
                <Folder size={16} style={{ flexShrink: 0 }} /> {n.name}
              </div>
              {n.children && <FileTree nodes={n.children} openPath={openPath} onOpen={onOpen} depth={depth + 1} />}
            </>
          ) : (
            <button
              type="button"
              className="editor-panel__file"
              onClick={() => onOpen(n.path)}
              aria-current={openPath === n.path ? "page" : undefined}
              style={{
                display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "2px 6px", cursor: "pointer", borderRadius: 4,
                border: 0, textAlign: "left",
                color: "var(--text)",
                background: openPath === n.path ? "var(--accent-dim)" : "transparent",
              }}
            ><File size={16} style={{ flexShrink: 0, color: "var(--fg-muted, #9aa1ad)" }} /> {n.name}</button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function EditorPanel(props?: { embedded?: boolean; project?: { id: string; name: string } | null; conversationId?: string | null }) {
  const { project, conversationId } = props ?? {};
  const apiBase = project ? `/api/projects/${encodeURIComponent(project.id)}/editor` : "/api/editor";
  const { value: session, update: updateSession } = useEditorSession(apiBase);
  const revision = session.revision;
  const setRevision = useCallback((value: SetStateAction<Record<string, unknown>>) => updateSession("revision", value), [updateSession]);
  const [proposals, setProposals] = useState<Array<{ id: string; title: string; status: string; verification: string; diff_text: string; verified_patch_id?: string | null }>>([]);
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);
  const [appliedProposals, setAppliedProposals] = useState<Record<string,string>>({});
  const [reviewId, setReviewId] = useState<string | null>(null);
  const saving = session.saving;
  const setSaving = useCallback((value: SetStateAction<boolean>) => updateSession("saving", value), [updateSession]);
  const conflict = session.conflict;
  const setConflict = useCallback((value: SetStateAction<{ original: string; current: string | null } | null>) => updateSession("conflict", value), [updateSession]);
  const sourceUnavailable = conflict !== null && conflict.current === null;
  const [draftPaths, setDraftPaths] = useState<string[]>([]);
  const refreshProposals = useCallback(async () => {
    if (!project) return;
    const result = await api(apiBase + "/proposals");
    setProposals(result.proposals);
  }, [apiBase, project]);
  let embedded = false;
  if (props !== undefined && props.embedded !== undefined) embedded = props.embedded;
  const [tree, setTree] = useState<TreeNode[]>([]);
  const openPath = session.openPath;
  const setOpenPath = useCallback((value: SetStateAction<string | null>) => updateSession("openPath", value), [updateSession]);
  const code = session.code;
  const setCode = useCallback((value: SetStateAction<string>) => updateSession("code", value), [updateSession]);
  const language = session.language;
  const setLanguage = useCallback((value: SetStateAction<string>) => updateSession("language", value), [updateSession]);
  const status = session.status;
  const setStatus = useCallback((value: SetStateAction<string>) => updateSession("status", value), [updateSession]);
  const dirty = session.dirty;
  const setDirty = useCallback((value: SetStateAction<boolean>) => updateSession("dirty", value), [updateSession]);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProposal, setAiProposal] = useState<string | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("nouveau.ts");
  // Le serveur refuse de créer un fichier qui existe déjà : la fenêtre reste ouverte et propose de l'ouvrir.
  const [newFileExists, setNewFileExists] = useState<string | null>(null);
  const [pendingOpenPath, setPendingOpenPath] = useState<string | null>(null);
  const [pendingDiscard, setPendingDiscard] = useState<{ path: string; version: number } | null>(null);
  const aiInstructionId = useId();
  const newFilePathId = useId();

  const refreshTree = useCallback(async () => {
    try {
      const r = await api(apiBase + "/tree");
      setTree(r.tree ?? []);
      setDraftPaths(r.draft_paths ?? []);
      if (r.tree_error) setStatus(r.tree_error);
    } catch (e) { setStatus(`Arborescence KO : ${(e as Error).message}`); }
  }, [apiBase]);

  useEffect(() => { refreshTree(); refreshProposals().catch(e => setStatus(e.message)); }, [refreshTree, refreshProposals]);

  const fileReadVersion = useRef(0);
  useEffect(() => () => { fileReadVersion.current++; }, [apiBase]);

  const openFile = useCallback(async (path: string) => {
    const version = ++fileReadVersion.current;
    try {
      const r = await api(`${apiBase}/file?path=${encodeURIComponent(path)}`);
      if (version !== fileReadVersion.current) return;
      setRevision({ base_revision: r.base_revision, base_ref: r.base_ref, draft_version: r.draft_version });
      setCode(r.content ?? "");
      setConflict(r.conflict ? { original: r.draft_original, current: r.current_content } : null);
      setLanguage(langFromPath(path));
      setOpenPath(path); setDirty(false); setAiProposal(null); setStatus(r.source_unavailable ? "Source indisponible. Ton brouillon est conservé et reste copiable." : r.conflict ? "Le dépôt a changé. Compare les versions puis conserve ta résolution." : `Ouvert : ${path}`);
    } catch (e) { if (version === fileReadVersion.current) setStatus(`Ouverture KO : ${(e as Error).message}`); }
  }, [apiBase]);

  const onChangeCode = useCallback((v: string) => {
    if (saving) return;
    fileReadVersion.current++; setCode(v); setDirty(true);
  }, [setCode, setDirty, saving]);

  const requestOpenFile = useCallback((path: string, reload = false) => {
    if (saving || (path === openPath && !reload)) return;
    if (dirty) {
      setPendingOpenPath(path);
      return;
    }
    void openFile(path);
  }, [dirty, openFile, openPath, saving]);

  const discardAndOpen = useCallback(() => {
    const path = pendingOpenPath;
    setPendingOpenPath(null);
    if (path) void openFile(path);
  }, [openFile, pendingOpenPath]);

  // Création de fichier (audit UI 2026-08-10, P4 #24). Le backend accepte déjà
  // un chemin imbriqué (« src/lib/util.ts ») et crée les dossiers manquants,
  // donc un simple champ de chemin suffit à construire une arborescence.
  //
  // La saisie passe par une modale du panneau, PLUS par window.prompt() : le
  // dialogue natif gelait toute l'application (rendu, WebSocket, streaming en
  // cours) tant qu'on n'y avait pas répondu. L'avertissement « modifications
  // non sauvées » est intégré à la même modale, ce qui supprime au passage le
  // second dialogue bloquant (window.confirm).
  const createFile = useCallback(() => {
    setNewFilePath("nouveau.ts");
    setNewFileExists(null);
    setNewFileOpen(true);
  }, []);

  const confirmCreateFile = useCallback(async () => {
    const path = newFilePath.trim();
    if (!path) return;
    try {
      await api("/api/editor/file", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path, content: "" }),
      });
      setNewFileOpen(false);
      await refreshTree();
      await openFile(path);
      setStatus(`Créé : ${path}`);
    } catch (e) {
      if ((e as { status?: number }).status === 409) { setNewFileExists(path); return; }
      // Le serveur ne dit que « chemin invalide » : on liste ce qu'il refuse (extension non texte, nom caché, sortie du dossier).
      setNewFileOpen(false);
      setStatus(`Création refusée : ${(e as Error).message}. Il faut un nom de fichier texte (.md, .txt, .ts, .json…), qui ne commence pas par un point et reste dans le dossier de l'éditeur.`);
    }
  }, [newFilePath, refreshTree, openFile]);

  const save = useCallback(async (reconcile = false) => {
    if (!openPath || saving || (!dirty && !reconcile)) return;
    if (sourceUnavailable && (project || !reconcile)) return;
    if (conflict && !reconcile) return;
    setSaving(true);
    try {
      const result = await api(apiBase + (reconcile && project ? "/file/reconcile" : "/file"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(sourceUnavailable && !project ? {} : revision), path: openPath, content: code }),
      });
      if (project) setRevision(r => ({ ...r, draft_version: result.draft_version }));
      else setRevision({ base_revision: result.base_revision });
      setDirty(false); setConflict(null); setStatus(`${reconcile && project ? "Résolution conservée dans le brouillon" : project ? "Brouillon enregistré" : "Sauvé"} : ${openPath}`); refreshTree();
    } catch (e) {
      if (!project && (e as { status?: number }).status === 409) {
        // Une autre fenêtre a modifié le fichier : rien n'est écrasé, la saisie reste, la version du disque est montrée.
        try {
          const disk = await api(`${apiBase}/file?path=${encodeURIComponent(openPath)}`);
          setConflict({ original: code, current: disk.content ?? "" });
          setRevision({ base_revision: disk.base_revision });
          setStatus("Ce fichier a été modifié ailleurs. Rien n'a été écrasé : choisissez quelle version garder.");
        } catch (e2) {
          if ((e2 as { status?: number }).status === 404) {
            setConflict({ original: code, current: null });
            setStatus("Ce fichier a été supprimé ou renommé. Votre brouillon est conservé.");
          } else setStatus(`Sauvegarde KO : ${(e2 as Error).message}`);
        }
      } else setStatus(`Sauvegarde KO : ${(e as Error).message}`);
    }
    finally { setSaving(false); }
  }, [openPath, code, refreshTree, apiBase, project, revision, saving, conflict, sourceUnavailable, dirty]);

  const discardDraft = async () => {
    if (!pendingDiscard || saving) return;
    setSaving(true);
    try {
      await api(apiBase + "/file/discard", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: pendingDiscard.path, draft_version: pendingDiscard.version }) });
      setPendingDiscard(null); setOpenPath(null); setRevision({}); setConflict(null);
      setCode(""); setDirty(false); setAiProposal(null);
      await refreshTree();
      setStatus("Brouillon supprimé. Le fichier du dépôt reste inchangé.");
    } catch (e) { setPendingDiscard(null); setStatus(`Suppression refusée : ${(e as Error).message}`); }
    finally { setSaving(false); }
  };

  const propose = async () => {
    if (!project || dirty || saving || conflict) return;
    setSaving(true);
    try {
      const result = await api(apiBase + "/proposals", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Modifications de l’éditeur", conversation_id: conversationId ?? null }) });
      setReviewId(result.patch.id);
      await refreshProposals();
      await refreshTree();
      if (openPath) await openFile(openPath);
      setStatus("Proposition conservée — tests et revue requis avant application.");
    } catch (e) { setStatus((e as Error).message); }
    finally { setSaving(false); }
  };

  const rejectProposal = async (id: string) => {
    try {
      await api(`/api/patches/${id}/reject`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Refus depuis le Studio" }) });
      await refreshProposals(); setStatus("Proposition refusée. Décision conservée.");
    } catch (e) { setStatus((e as Error).message); }
  };

  const actOnProposal = async (id: string, action: "verify" | "approve" | "apply") => {
    if (proposalBusy) return;
    setProposalBusy(id);
    setStatus(action === "verify" ? "Vérification dans l’espace de test…" : action === "approve" ? "Enregistrement de l’approbation…" : "Application des changements approuvés…");
    try {
      const url = action === "verify" ? `${apiBase}/proposals/${encodeURIComponent(id)}/verify` : `/api/patches/${encodeURIComponent(id)}/${action}`;
      const result = await api(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (action === "verify") setReviewId(result.patch.id);
      if (action === "apply") {
        setAppliedProposals(previous => ({ ...previous, [id]: result.commitSha }));
        await refreshTree();
        // Preserve any open unsaved text. Reopening explicitly exposes drift.
      }
      await refreshProposals();
      setStatus(action === "verify" ? "Vérification réussie. Relis la copie vérifiée avant de l’approuver." : action === "approve" ? "Approbation conservée. Tu peux maintenant appliquer ces changements." : "Changements appliqués. Les fichiers déjà ouverts peuvent être rechargés.");
    } catch (e) { setStatus(`${action === "verify" ? "Vérification" : action === "approve" ? "Approbation" : "Application"} refusée : ${(e as Error).message}`); }
    finally { setProposalBusy(null); }
  };

  const askAI = useCallback(async () => {
    if (!aiInstruction.trim()) return;
    setAiBusy(true); setAiProposal(null); setStatus("IA boby au travail…");
    try {
      const r = await api("/api/editor/ai-edit", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: openPath ?? "sans-titre", content: code, instruction: aiInstruction }),
      });
      setAiProposal(r.edited ?? ""); setStatus("Proposition IA prête — relis puis Applique.");
    } catch (e) { setStatus(`IA KO : ${(e as Error).message}`); }
    finally { setAiBusy(false); }
  }, [aiInstruction, openPath, code]);

  const applyAI = useCallback(() => {
    if (aiProposal == null) return;
    onChangeCode(aiProposal); setAiProposal(null); setStatus("Proposition IA appliquée (non sauvée).");
  }, [aiProposal, onChangeCode]);

  return (
    <div className="editor-panel" onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault(); void save();
      }
    }}>
      {/* Arborescence */}
      <div className="editor-panel__tree">
        <div className="editor-panel__tree-head" style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          {embedded
            ? <h2 className="view-title">Éditeur boby</h2>
            : <h1 className="view-title">Éditeur boby</h1>}
          <button
            type="button"
            onClick={createFile}
            disabled={Boolean(project)}
            style={{ ...btn, marginLeft: "auto", padding: "3px 8px" }}
            title={project ? "Cette première tranche prépare les modifications de fichiers existants." : "Créer un fichier (chemin imbriqué accepté)"}
          >
            <FilePlus size={14} /> Nouveau
          </button>
        </div>
        {project && <p role="note">{project.name} · Brouillons à relire</p>}
        <FileTree nodes={tree} openPath={openPath} onOpen={requestOpenFile} />
        {project && draftPaths.length > 0 && <section aria-label="Brouillons conservés">
          <h3>Brouillons conservés</h3>
          {draftPaths.map(path => <button key={path} type="button" style={{ ...btn, display: "block", maxWidth: "100%", overflowWrap: "anywhere" }} onClick={() => requestOpenFile(path)}>{path}</button>)}
        </section>}
      </div>

      {/* Éditeur */}
      <div className="editor-panel__main">
        <div className="editor-panel__toolbar" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "6px 10px", borderBottom: "1px solid var(--border)" }}>
          {/* Ce « — » se lisait comme un bouton non labellisé à gauche de
              Sauver (audit UI 2026-08-10, P2 #14). C'est le chemin du fichier
              ouvert : on nomme l'état vide au lieu d'afficher un tiret. */}
          {openPath ? (
            <span
              title={openPath}
              style={{ color: "var(--text)", minWidth: 70, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {openPath}
              {dirty ? " •" : ""}
            </span>
          ) : (
            <span style={{ color: "var(--fg-muted, #9aa1ad)", whiteSpace: "nowrap" }}>
              Aucun fichier ouvert
            </span>
          )}
          <button type="button" onClick={() => void save()} disabled={!openPath || !dirty || saving || Boolean(conflict)} style={btn}>
            <Save size={16} /> {project ? "Enregistrer le brouillon" : "Sauver"}
          </button>
          {project && <button type="button" onClick={propose} disabled={dirty || saving || Boolean(conflict)} style={btn}>Préparer la revue</button>}
          {project && openPath && <button type="button" onClick={() => requestOpenFile(openPath, true)} disabled={saving} style={btn}>Comparer avec le dépôt</button>}
          {project && openPath && Number(revision.draft_version) > 0 && <button type="button" disabled={dirty || saving} style={btn}
            onClick={() => setPendingDiscard({ path: openPath, version: Number(revision.draft_version) })}>Supprimer ce brouillon</button>}
          <span role="status" aria-live="polite" style={{ marginLeft: "auto", flexBasis: project ? "100%" : undefined, color: "var(--fg-muted, #9aa1ad)", fontSize: 12 }}>{status}</span>
        </div>
        {conflict && !project && sourceUnavailable && <section role="alert" style={{ padding: 12 }}>
          <p>Le chemin est absent. Vous pouvez copier votre brouillon ou recréer ce fichier.</p>
          <button type="button" style={btn} disabled={saving} onClick={() => void save(true)}>Recréer ce fichier avec mon brouillon</button>
        </section>}
        {conflict && !project && !sourceUnavailable && <section role="alert" aria-label="Fichier modifié ailleurs" style={{ padding: 12, maxHeight: "40vh", overflow: "auto", borderBottom: "1px solid var(--border)" }}>
          <h3>Ce fichier a été modifié dans une autre fenêtre</h3>
          <p>Votre texte est conservé dans l’éditeur. Rien n’a été écrasé.</p>
          <details open><summary>Version actuellement enregistrée</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{conflict.current}</pre></details>
          <button type="button" style={btn} disabled={saving} onClick={() => void save(true)}>Garder ma version (remplace l’autre)</button>{" "}
          <button type="button" style={btn} disabled={saving} onClick={() => { setCode(conflict.current ?? ""); setConflict(null); setDirty(false); }}>Prendre la version enregistrée</button>
        </section>}
        {conflict && project && <section aria-label="Résolution du conflit" style={{ padding: 12, maxHeight: "40vh", overflow: "auto", borderBottom: "1px solid var(--border)" }}>
          <h3>{conflict.current === null ? "Le fichier source est indisponible" : "Le fichier a changé dans le dépôt"}</h3>
          <p>{conflict.current === null ? "Ton brouillon est conservé et copiable. Restaure le fichier source dans le dépôt, puis utilise « Comparer avec le dépôt ». La sauvegarde et la revue restent bloquées." : "Ton brouillon est conservé dans l’éditeur. Ajuste-le après comparaison, puis confirme la résolution. Le fichier du dépôt restera intact."}</p>
          <details><summary>Base de ton brouillon</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{conflict.original}</pre></details>
          <details open><summary>Version actuelle du dépôt</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{conflict.current ?? "Fichier absent, renommé ou accès refusé."}</pre></details>
          <button type="button" style={btn} disabled={saving || conflict.current === null} onClick={() => void save(true)}>Conserver cette résolution</button>
        </section>}
        <CodeEditor
          value={code}
          readOnly={sourceUnavailable}
          language={language}
          label={openPath ? `Éditeur de code — ${openPath}` : "Éditeur de code — aucun fichier ouvert"}
          onChange={sourceUnavailable ? () => {} : onChangeCode}
        />
      </div>

      {/* Panneau IA */}
      <div className="editor-panel__ai">
        {project && <section aria-label="Propositions du projet">
          <h3>Revue des changements</h3>
          <p>Les brouillons sont conservés séparément du dépôt. L’application reste soumise aux tests et aux contrôles du projet.</p>
          {proposals.length === 0 && <p>Aucune proposition préparée.</p>}
          {proposals.map(p => <div key={p.id}>
            <button style={btn} type="button" onClick={() => setReviewId(reviewId === p.id ? null : p.id)}>{p.title} · {p.status === "rejected" ? "refusée" : p.status === "pending" ? "à relire" : p.status}</button>
            {reviewId === p.id && <><p>Vérification : {p.verification === "unverified" ? "tests non exécutés" : p.verification === "verified" ? "réussie dans l’espace de test" : p.verification}</p><pre style={{ maxHeight: 250, overflow: "auto", whiteSpace: "pre-wrap" }}>{p.diff_text}</pre>
              {p.verified_patch_id ? <button type="button" style={btn} onClick={() => setReviewId(p.verified_patch_id!)}>Ouvrir la copie vérifiée</button> : <>
                {p.status === "pending" && p.verification === "unverified" && <button type="button" style={btn} disabled={proposalBusy !== null} onClick={() => actOnProposal(p.id,"verify")}>{proposalBusy === p.id ? "Vérification en cours…" : "Vérifier cette proposition"}</button>}
                {p.status === "pending" && p.verification === "verified" && <button type="button" style={btn} disabled={proposalBusy !== null} onClick={() => actOnProposal(p.id,"approve")}>Approuver ces changements</button>}
                {p.status === "approved" && p.verification === "verified" && !appliedProposals[p.id] && <button type="button" style={btn} disabled={proposalBusy !== null} onClick={() => actOnProposal(p.id,"apply")}>Appliquer les changements approuvés</button>}
                {p.status === "pending" && <button type="button" style={btn} disabled={proposalBusy !== null} onClick={() => rejectProposal(p.id)}>Refuser cette proposition</button>}
              </>}
              {appliedProposals[p.id] && <p>Application réussie · commit {appliedProposals[p.id].slice(0,12)}</p>}
            </>}
          </div>)}
        </section>}
        <label htmlFor={aiInstructionId} style={{ fontWeight: 600, fontSize: 14 }}>IA boby — édite ce fichier</label>
        <textarea
          id={aiInstructionId}
          value={aiInstruction} onChange={(e) => setAiInstruction(e.target.value)}
          placeholder="Ex : ajoute une fonction qui additionne deux nombres + un test"
          style={{ height: 90, resize: "vertical", background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: 8 }}
        />
        <button type="button" onClick={askAI} disabled={aiBusy || !aiInstruction.trim()} style={btnPrimary}>
          <Sparkles size={16} /> {aiBusy ? "En cours…" : "Demander à l'IA"}
        </button>
        {aiProposal != null && (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, gap: 6 }}>
            <div style={{ color: "var(--fg-muted, #9aa1ad)" }}>Proposition (relis avant d'appliquer) :</div>
            <pre style={{ flex: 1, overflow: "auto", background: "var(--panel-2)", border: "1px solid var(--border)", borderRadius: 6, padding: 8, margin: 0, fontSize: 12, whiteSpace: "pre-wrap" }}>{aiProposal}</pre>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={applyAI} disabled={saving} style={{ ...btn, color: "var(--success, var(--green))" }}><Check size={16} /> Appliquer</button>
              <button type="button" onClick={() => setAiProposal(null)} style={btn}><X size={16} /> Ignorer</button>
            </div>
          </div>
        )}
      </div>

      {newFileOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-cc-bg-deep/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Nouveau fichier"
        >
          <div className="bg-panel border border-border rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-lg font-semibold">Nouveau fichier</h3>
            <p className="text-sm text-muted">
              Les dossiers manquants sont créés. Un chemin imbriqué est accepté
              (« src/lib/util.ts »).
            </p>
            <label htmlFor={newFilePathId} className="text-sm font-medium">Chemin du fichier</label>
            <input
              id={newFilePathId}
              autoFocus
              value={newFilePath}
              onChange={(e) => { setNewFilePath(e.target.value); setNewFileExists(null); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void confirmCreateFile();
                else if (e.key === "Escape") setNewFileOpen(false);
              }}
              placeholder="nouveau.ts"
              style={{ width: "100%", background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: 8 }}
            />
            {newFileExists && (
              <p role="alert" className="text-sm" style={{ color: "var(--danger, #c0392b)" }}>
                « {newFileExists} » existe déjà : il n'a pas été touché.{" "}
                <button type="button" className="btn" onClick={() => { const p = newFileExists; setNewFileOpen(false); requestOpenFile(p); }}>Ouvrir ce fichier</button>
              </p>
            )}
            {dirty && (
              <p className="text-sm" style={{ color: "var(--warning, #e0a63c)" }}>
                Le fichier ouvert a des modifications non sauvées : ouvrir un
                nouveau fichier les abandonnera.
              </p>
            )}
            <div className="flex gap-3 pt-2">
              <button type="button" className="btn flex-1" onClick={() => setNewFileOpen(false)}>Annuler</button>
              <button
                type="button"
                className="btn btn--primary flex-1"
                disabled={!newFilePath.trim()}
                onClick={() => void confirmCreateFile()}
              >
                Créer
              </button>
            </div>
          </div>
        </div>
      )}

      <AppDialog
        open={pendingDiscard !== null}
        title="Supprimer ce brouillon ?"
        description={pendingDiscard ? `Le texte enregistré pour « ${pendingDiscard.path} » sera supprimé. Le fichier du dépôt reste inchangé. Copie d’abord le texte si tu veux le conserver.` : undefined}
        confirmLabel="Supprimer le brouillon"
        danger
        busy={saving}
        onConfirm={() => void discardDraft()}
        onCancel={() => setPendingDiscard(null)}
      />
      <AppDialog
        open={pendingOpenPath !== null}
        title="Abandonner les modifications ?"
        description={pendingOpenPath
          ? `Le fichier courant contient des changements non sauvés. Ouvrir « ${pendingOpenPath} » les abandonnera.`
          : undefined}
        confirmLabel="Abandonner et ouvrir"
        danger
        onConfirm={discardAndOpen}
        onCancel={() => setPendingOpenPath(null)}
      />
    </div>
  );
}

const btn: CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6,
  padding: "4px 10px", cursor: "pointer", fontSize: 13, fontWeight: 500,
};

// Bouton primaire : fond accent (en scope .bclaude, `--accent` pointe sur le corail claude.ai
// moins saturé ; en thème legacy il reste l'accent indigo). Padding contenu pour ne pas le
// rendre massif, poids ≤600. Inline pour rester correct dans les DEUX thèmes (la classe
// `.btn--primary` est scopée `.bclaude` uniquement et ne couvrirait pas le thème legacy).
const btnPrimary: CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: "var(--accent)", color: "#fff", border: "1px solid var(--accent)", borderRadius: 6,
  padding: "5px 12px", cursor: "pointer", fontSize: 13, fontWeight: 500,
};
