// Éditeur de code "Cursor-in-boby" — première tranche.
// Arborescence (gauche) + éditeur de code (centre) + panneau IA (droite) branché sur le relais
// LLM de boby (/api/editor/ai-edit). Workspace cloisonné côté serveur.
//
// Coloration : textarea transparent superposé à un <pre> coloré par highlight.js (déjà dans le
// bundle via ChatThread). AUCUNE dépendance CDN (audit Codex 8-juin : Monaco-CDN = supply-chain
// HIGH sur une app authentifiée → remplacé par highlight.js local, langues chargées à la demande).

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Save, Sparkles, Check, X, File, Folder, FilePlus } from "lucide-react";
import hljs from "highlight.js/lib/core";
import "highlight.js/styles/github-dark.css";
import { AppDialog } from "./AppDialog.tsx";
import { renderSafeHighlight } from "../lib/safe_highlight.ts";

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
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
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

function CodeEditor({ value, language, label, onChange }: {
  value: string;
  language: string;
  label: string;
  onChange: (v: string) => void;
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

export function EditorPanel(props?: { embedded?: boolean }) {
  let embedded = false;
  if (props !== undefined && props.embedded !== undefined) embedded = props.embedded;
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [code, setCode] = useState<string>("// Ouvre un fichier à gauche, ou demande une modif à l'IA à droite.");
  const [language, setLanguage] = useState<string>("javascript");
  const [status, setStatus] = useState<string>("Prêt");
  const [dirty, setDirty] = useState(false);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProposal, setAiProposal] = useState<string | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("nouveau.ts");
  const [pendingOpenPath, setPendingOpenPath] = useState<string | null>(null);
  const aiInstructionId = useId();
  const newFilePathId = useId();

  const refreshTree = useCallback(async () => {
    try {
      const r = await api("/api/editor/tree");
      setTree(r.tree ?? []);
    } catch (e) { setStatus(`Arborescence KO : ${(e as Error).message}`); }
  }, []);

  useEffect(() => { refreshTree(); }, [refreshTree]);

  const openFile = useCallback(async (path: string) => {
    try {
      const r = await api(`/api/editor/file?path=${encodeURIComponent(path)}`);
      setCode(r.content ?? "");
      setLanguage(langFromPath(path));
      setOpenPath(path); setDirty(false); setAiProposal(null); setStatus(`Ouvert : ${path}`);
    } catch (e) { setStatus(`Ouverture KO : ${(e as Error).message}`); }
  }, []);

  const onChangeCode = useCallback((v: string) => { setCode(v); setDirty(true); }, []);

  const requestOpenFile = useCallback((path: string) => {
    if (path === openPath) return;
    if (dirty) {
      setPendingOpenPath(path);
      return;
    }
    void openFile(path);
  }, [dirty, openFile, openPath]);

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
    setNewFileOpen(true);
  }, []);

  const confirmCreateFile = useCallback(async () => {
    const path = newFilePath.trim();
    if (!path) return;
    setNewFileOpen(false);
    try {
      await api("/api/editor/file", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path, content: "" }),
      });
      await refreshTree();
      await openFile(path);
      setStatus(`Créé : ${path}`);
    } catch (e) {
      // Le serveur refuse les extensions non texte, les dotfiles et toute
      // sortie de workspace : on relaie sa raison telle quelle.
      setStatus(`Création KO : ${(e as Error).message}`);
    }
  }, [newFilePath, refreshTree, openFile]);

  const save = useCallback(async () => {
    if (!openPath) return;
    try {
      await api("/api/editor/file", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: openPath, content: code }),
      });
      setDirty(false); setStatus(`Sauvé : ${openPath}`); refreshTree();
    } catch (e) { setStatus(`Sauvegarde KO : ${(e as Error).message}`); }
  }, [openPath, code, refreshTree]);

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
    setCode(aiProposal); setAiProposal(null); setDirty(true); setStatus("Proposition IA appliquée (non sauvée).");
  }, [aiProposal]);

  return (
    <div className="editor-panel">
      {/* Arborescence */}
      <div className="editor-panel__tree">
        <div className="editor-panel__tree-head" style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          {embedded
            ? <h2 className="view-title">Éditeur boby</h2>
            : <h1 className="view-title">Éditeur boby</h1>}
          <button
            type="button"
            onClick={createFile}
            style={{ ...btn, marginLeft: "auto", padding: "3px 8px" }}
            title="Créer un fichier (chemin imbriqué accepté)"
          >
            <FilePlus size={14} /> Nouveau
          </button>
        </div>
        <FileTree nodes={tree} openPath={openPath} onOpen={requestOpenFile} />
      </div>

      {/* Éditeur */}
      <div className="editor-panel__main">
        <div className="editor-panel__toolbar" style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 10px", borderBottom: "1px solid var(--border)" }}>
          {/* Ce « — » se lisait comme un bouton non labellisé à gauche de
              Sauver (audit UI 2026-08-10, P2 #14). C'est le chemin du fichier
              ouvert : on nomme l'état vide au lieu d'afficher un tiret. */}
          {openPath ? (
            <span
              title={openPath}
              style={{ color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {openPath}
              {dirty ? " •" : ""}
            </span>
          ) : (
            <span style={{ color: "var(--fg-muted, #9aa1ad)", whiteSpace: "nowrap" }}>
              Aucun fichier ouvert
            </span>
          )}
          <button type="button" onClick={save} disabled={!openPath || !dirty} style={btn}>
            <Save size={16} /> Sauver
          </button>
          <span role="status" aria-live="polite" style={{ marginLeft: "auto", color: "var(--fg-muted, #9aa1ad)", fontSize: 12, whiteSpace: "nowrap" }}>{status}</span>
        </div>
        <CodeEditor
          value={code}
          language={language}
          label={openPath ? `Éditeur de code — ${openPath}` : "Éditeur de code — aucun fichier ouvert"}
          onChange={onChangeCode}
        />
      </div>

      {/* Panneau IA */}
      <div className="editor-panel__ai">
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
              <button type="button" onClick={applyAI} style={{ ...btn, color: "var(--success, var(--green))" }}><Check size={16} /> Appliquer</button>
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
              onChange={(e) => setNewFilePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void confirmCreateFile();
                else if (e.key === "Escape") setNewFileOpen(false);
              }}
              placeholder="nouveau.ts"
              style={{ width: "100%", background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: 8 }}
            />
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
