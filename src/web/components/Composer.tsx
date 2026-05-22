import { useState, useRef, useEffect } from "react";
import type { ConnectorInfo, Mode } from "../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onJudge: (id: string) => void;
  onSend: (text: string) => void;
  onMaxRounds: (n: number) => void;
  onStop: () => void;
  onSetContext?: (path: string) => Promise<void>;
  onCommand?: (cmd: string, args?: string) => void;
  dailyCost?: number;
  dailyBudget?: number;
  onSetBudget?: () => void;
}

const COMMANDS = [
  { id: "wo", name: "/wo", desc: "Générer un Work Order (ex: /wo corriger le bug)", icon: "⚙️" },
  { id: "search", name: "/search", desc: "Recherche web Perplexity (ex: /search prix BTC)", icon: "🔍" },
  { id: "clear", name: "/clear", desc: "Démarrer une conversation propre", icon: "🧹" },
  { id: "verify", name: "/verify", desc: "Activer/désactiver l'auto-vérification", icon: "🧪" },
  { id: "cost", name: "/cost", desc: "Estimer le coût cumulé de la conversation", icon: "💰" },
  { id: "test-push", name: "/test-push", desc: "Tester les notifications push système", icon: "🔔" },
];

export function Composer(props: Props): React.ReactElement {
  const {
    connectors,
    selected,
    mode,
    judgeId,
    busy,
    maxRounds,
    dailyCost = 0,
    dailyBudget = 5.00,
    onSetBudget,
  } = props;
  const [text, setText] = useState("");
  const [menuType, setMenuType] = useState<"mention" | "command" | null>(null);
  const [menuSearch, setMenuSearch] = useState("");
  const [menuIndex, setMenuIndex] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const mentions = [
    { id: "tous", name: "@Tous", desc: "Sélectionner tous les participants", icon: "👥", connectorId: null },
    ...connectors.map((c) => ({
      id: c.id,
      name: `@${c.displayName}`,
      desc: c.health?.detail || "connecteur IA",
      icon: "🤖",
      connectorId: c.id,
    })),
  ];

  const filteredSuggestions = menuType === "command"
    ? COMMANDS.filter(cmd => cmd.name.toLowerCase().includes(menuSearch.toLowerCase()))
    : menuType === "mention"
    ? mentions.filter(m => m.name.toLowerCase().includes(`@${menuSearch.toLowerCase()}`))
    : [];

  type Suggestion =
    | { id: string; name: string; desc: string; icon: string; connectorId?: never }
    | { id: string; name: string; desc: string; icon: string; connectorId: string | null };

  const selectSuggestion = (item: Suggestion) => {
    const cursor = textareaRef.current?.selectionStart ?? 0;
    const textBeforeCursor = text.slice(0, cursor);
    const textAfterCursor = text.slice(cursor);
    
    if (menuType === "command") {
      if (item.id === "clear" || item.id === "verify" || item.id === "cost" || item.id === "test-push") {
        if (props.onCommand) {
          props.onCommand(item.id);
        }
        setText("");
      } else {
        setText(`${item.name} ` + textAfterCursor);
      }
    } else if (menuType === "mention") {
      const lastWordIndex = textBeforeCursor.lastIndexOf("@");
      const beforeMention = text.slice(0, lastWordIndex);
      const newText = beforeMention + item.name + " " + textAfterCursor;
      setText(newText);
      
      if (item.connectorId) {
        if (!selected.includes(item.connectorId)) {
          props.onToggle(item.connectorId);
        }
      } else if (item.id === "tous") {
        props.onSelectAll();
      }
    }
    setMenuType(null);
    setTimeout(() => textareaRef.current?.focus(), 10);
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setText(val);
    
    const cursor = e.target.selectionStart ?? 0;
    const textBeforeCursor = val.slice(0, cursor);
    
    if (textBeforeCursor.startsWith("/") && !textBeforeCursor.includes("\n") && !textBeforeCursor.slice(1).includes(" ")) {
      setMenuType("command");
      setMenuSearch(textBeforeCursor.slice(1));
      setMenuIndex(0);
    } else {
      const lastWordMatch = textBeforeCursor.match(/@(\w*)$/);
      if (lastWordMatch) {
        setMenuType("mention");
        setMenuSearch(lastWordMatch[1]);
        setMenuIndex(0);
      } else {
        setMenuType(null);
      }
    }
  };

  const send = (): void => {
    const t = text.trim();
    if (!t || busy) return;
    
    if (t.startsWith("/")) {
      const parts = t.split(" ");
      const cmd = parts[0].slice(1);
      const args = parts.slice(1).join(" ");
      if (props.onCommand) {
        props.onCommand(cmd, args);
      }
      setText("");
      return;
    }

    if (selected.length === 0) return;
    props.onSend(t);
    setText("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuType && filteredSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMenuIndex((prev) => (prev + 1) % filteredSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMenuIndex((prev) => (prev - 1 + filteredSuggestions.length) % filteredSuggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectSuggestion(filteredSuggestions[menuIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuType(null);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    
    const textData = e.dataTransfer.getData("text/plain")?.trim();
    if (textData && (textData.startsWith("/") || textData.includes("\\") || textData.includes("/"))) {
      if (props.onSetContext) {
        void props.onSetContext(textData);
      }
      return;
    }
    
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      alert(`Fichier détecté : ${file.name}. Veuillez copier-coller son chemin absolu pour le configurer en contexte.`);
    }
  };

  const allOn = connectors.length > 0 && connectors.every((c) => selected.includes(c.id));
  const selectedConnectors = connectors.filter((c) => selected.includes(c.id));

  return (
    <div
      className={`composer flex flex-col relative w-full px-3 md:px-8 pb-[calc(env(safe-area-inset-bottom)+12px)] md:pb-4 pt-2 ${
        dragActive ? "composer--drag-active" : ""
      }`}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={handleDrag}
      onDrop={handleDrop}
      style={{
        background: "linear-gradient(to top, var(--bg) 0%, var(--bg) 90%, transparent 100%)",
        borderTop: "none",
      }}
    >
      {dragActive && (
        <div className="composer__drag-overlay absolute inset-0 z-50 flex items-center justify-center rounded-2xl bg-[rgba(10,11,16,0.9)] backdrop-blur-sm">
          <div className="composer__drag-message border-2 border-dashed border-[var(--primary)] text-[var(--primary)] font-semibold p-5 rounded-xl">
            📂 Déposez un dossier ou un fichier ici pour le définir comme contexte
          </div>
        </div>
      )}

      {/* Dropdown autocomplétion flottant */}
      {menuType && filteredSuggestions.length > 0 && (
        <div
          className="absolute bottom-full left-3 right-3 md:left-8 md:right-8 mb-2 border rounded-xl shadow-xl max-h-[200px] overflow-y-auto z-50 p-1.5 flex flex-col gap-0.5"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          {filteredSuggestions.map((item, idx) => (
            <div
              key={item.id}
              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg cursor-pointer text-[13px] transition-colors ${
                idx === menuIndex ? "font-medium" : ""
              }`}
              style={{
                background: idx === menuIndex ? "var(--surface-2)" : "transparent",
                color: idx === menuIndex ? "var(--fg)" : "var(--fg-muted)",
              }}
              onClick={() => selectSuggestion(item)}
              onMouseEnter={() => setMenuIndex(idx)}
            >
              <span className="text-base">{item.icon}</span>
              <div className="flex flex-col min-w-0">
                <span className="font-medium truncate">{item.name}</span>
                {item.desc && (
                  <span className="text-[11px] opacity-75 truncate" style={{ color: "var(--fg-subtle)" }}>
                    {item.desc}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Participants scrollable row */}
      <div
        className="flex gap-2 overflow-x-auto scrollbar-thin mask-fade-r pb-2 px-1 mb-2"
        style={{ scrollSnapType: "x proximity", WebkitOverflowScrolling: "touch" }}
      >
        <button
          onClick={props.onSelectAll}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 h-8 rounded-full text-[12px] font-medium border ring-primary lift transition-colors"
          style={{
            background: allOn ? "var(--surface)" : "transparent",
            borderColor: allOn ? "var(--primary)" : "var(--border)",
            color: allOn ? "var(--fg)" : "var(--fg-muted)",
          }}
        >
          <span>@Tous</span>
        </button>
        {connectors.map((c) => {
          const on = selected.includes(c.id);
          const ko = c.health ? !c.health.ok : false;
          const status = ko ? ("error" as const) : ("live" as const);
          return (
            <button
              key={c.id}
              onClick={() => props.onToggle(c.id)}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 h-8 rounded-full text-[12px] font-medium border ring-primary lift transition-colors"
              style={{
                background: on ? "var(--surface)" : "transparent",
                borderColor: on ? "var(--primary)" : "var(--border)",
                color: on ? "var(--fg)" : "var(--fg-muted)",
                scrollSnapAlign: "start",
                opacity: ko ? 0.65 : 1,
              }}
              title={c.health?.detail ?? "santé non vérifiée"}
            >
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${status === "live" ? "pulse-dot" : ""}`}
                style={{ background: status === "live" ? "var(--success)" : "var(--danger)" }}
              />
              <span>@{c.displayName}</span>
            </button>
          );
        })}
      </div>

      {/* Inline settings controls */}
      {(mode === "debate" || mode === "discussion") && (
        <div
          className="flex flex-wrap items-center gap-4 px-3 py-2 mb-2 rounded-xl border text-[12px] transition-colors"
          style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}
        >
          {mode === "debate" && selectedConnectors.length > 0 && (
            <div className="flex items-center gap-2">
              <span style={{ color: "var(--fg-muted)" }}>Juge (synthèse round 3) :</span>
              <select
                value={judgeId}
                onChange={(e) => props.onJudge(e.target.value)}
                className="bg-transparent border rounded px-2 py-0.5 outline-none font-medium text-[12px] cursor-pointer"
                style={{ borderColor: "var(--border)", color: "var(--fg)" }}
              >
                {selectedConnectors.map((c) => (
                  <option
                    key={c.id}
                    value={c.id}
                    style={{ background: "var(--surface)", color: "var(--fg)" }}
                  >
                    {c.displayName}
                  </option>
                ))}
              </select>
            </div>
          )}
          {mode === "discussion" && (
            <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
              <span style={{ color: "var(--fg-muted)" }}>
                Tours auto : <strong className="mono text-[13px]">{maxRounds}</strong>
              </span>
              <input
                type="range"
                min={1}
                max={10}
                value={maxRounds}
                onChange={(e) => props.onMaxRounds(Number(e.target.value))}
                disabled={busy}
                className="flex-1 h-1 rounded-lg cursor-pointer accent-[var(--primary)]"
                style={{ accentColor: "var(--primary)" }}
              />
            </div>
          )}
        </div>
      )}

      {/* Main text inputs */}
      <div className="max-w-3xl mx-auto w-full">
        <div
          className="composer-shell rounded-2xl border overflow-hidden transition-all duration-150"
          style={{ background: "var(--surface)", borderColor: "var(--border-strong)" }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            placeholder="Écris au conseil… (Tapez / pour les commandes, @ pour mentionner)"
            className="w-full bg-transparent resize-none outline-none text-[15px] leading-[1.55] px-4 pt-3.5 pb-2 max-h-[200px]"
            style={{ color: "var(--fg)" }}
          />

          <div className="flex items-center justify-between px-2 pb-2 pt-1 gap-2 border-t border-transparent">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] px-2" style={{ color: "var(--fg-subtle)" }}>
                {selected.length} participant(s) · mode <span style={{ color: "var(--fg-muted)" }}>{mode}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {mode === "discussion" && busy && (
                <button
                  onClick={props.onStop}
                  className="h-8 px-3.5 text-[12px] font-semibold rounded-full text-white bg-[var(--danger)] hover:opacity-90 transition-opacity"
                  style={{ background: "var(--danger)" }}
                >
                  Stop
                </button>
              )}
              <button
                disabled={busy || !text.trim() || (selected.length === 0 && !text.trim().startsWith("/"))}
                onClick={send}
                className="send-btn h-9 w-9 grid place-items-center rounded-full ring-primary transition-all duration-150"
                style={{
                  background: text.trim() ? "var(--primary)" : "var(--surface-3)",
                  color: text.trim() ? "var(--primary-fg)" : "var(--fg-subtle)",
                }}
                aria-label="Envoyer"
              >
                {busy ? (
                  <span className="text-xs">…</span>
                ) : (
                  <svg className="w-4 h-4 arrow" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="hidden md:flex items-center justify-between mt-2 px-1 text-[11px]" style={{ color: "var(--fg-subtle)" }}>
          <span className="mono flex items-center gap-1.5 select-none">
            budget jour{" "}
            <span style={{ color: "var(--fg-muted)" }}>
              ${dailyCost.toFixed(3)} / ${dailyBudget.toFixed(2)}
            </span>
            {onSetBudget && (
              <button
                onClick={onSetBudget}
                className="hover:text-[var(--primary)] transition-colors cursor-pointer text-[10px]"
                title="Modifier la limite de budget"
              >
                ⚙️
              </button>
            )}
          </span>
          <span>
            <kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>↵</kbd> envoyer ·{" "}
            <kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>⇧↵</kbd> nouvelle ligne
          </span>
        </div>
      </div>
    </div>
  );
}
