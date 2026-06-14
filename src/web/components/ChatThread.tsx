import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Brain, Check, Scale, Zap, Dog, AlertTriangle } from "lucide-react";
import hljs from "highlight.js/lib/core";
import "highlight.js/styles/github-dark.css";
import type { Message } from "../lib/types.ts";
import { isApprovalText } from "../lib/consensus.ts";
import { useUIStore } from "../store/uiStore.ts";
import { useThrottledValue } from "../hooks/useThrottledValue.ts";
import { AILogo } from "./AILogo.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { WorkflowApprovalBanner } from "./WorkflowApprovalBanner.tsx";

// Lazy-load language grammars to keep the initial JS bundle small.
// highlight.js/lib/common pulls ~35 langs (~170KB minified); lib/core ships none.
// Each grammar is fetched once on first use, then cached. While the grammar
// loads we render plain (escaped) code, then re-render with highlighting.
const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  cs: "csharp",
  htm: "xml",
  html: "xml",
  svg: "xml",
  vue: "xml",
};

// Dynamic import map — Vite statically analyses these `import()` calls and
// emits one async chunk per grammar, so only the requested ones are fetched.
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
  csharp: () => import("highlight.js/lib/languages/csharp"),
  php: () => import("highlight.js/lib/languages/php"),
  ruby: () => import("highlight.js/lib/languages/ruby"),
  diff: () => import("highlight.js/lib/languages/diff"),
  dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
  ini: () => import("highlight.js/lib/languages/ini"),
  plaintext: () => import("highlight.js/lib/languages/plaintext"),
};

const langPromises = new Map<string, Promise<boolean>>();

function resolveLang(raw: string): string {
  const k = raw.toLowerCase();
  return LANG_ALIASES[k] ?? k;
}

function ensureLanguage(raw: string): Promise<boolean> {
  const lang = resolveLang(raw);
  if (!lang) return Promise.resolve(false);
  if (hljs.getLanguage(lang)) return Promise.resolve(true);
  const loader = LANG_LOADERS[lang];
  if (!loader) return Promise.resolve(false);
  let p = langPromises.get(lang);
  if (!p) {
    p = loader()
      .then((mod) => {
        const def = (mod as { default: unknown }).default;
        // registerLanguage expects (name, factory)
        hljs.registerLanguage(lang, def as Parameters<typeof hljs.registerLanguage>[1]);
        return true;
      })
      .catch(() => false);
    langPromises.set(lang, p);
  }
  return p;
}

// Escape complet : couvre les 5 chars OWASP pour HTML body + attribute
// (avant on manquait ' et /, qui sont des vecteurs XSS dans certains
// contextes d'attribut). Audit B #10.
const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "/": "&#x2F;",
};
function escapeHtml(s: string): string {
  return s.replace(/[&<>"'/]/g, (c) => HTML_ESCAPE_MAP[c] ?? c);
}

const ROUND_LABELS: Record<number, string> = {
  1: "Round 1 — réponses indépendantes",
  2: "Round 2 — critiques croisées",
  3: "Round 3 — synthèse du juge",
};

const MENTION_RE = /@(claude|codex|gemini|kimi|ollama|deepseek|mock)\b/g;

function mentionize(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  const re = new RegExp(MENTION_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <span key={`${m.index}-${m[1]}`} className={`mention mention--${m[1]}`}>
        @{m[1]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function withMentions(children: ReactNode): ReactNode {
  if (typeof children === "string") return mentionize(children);
  if (Array.isArray(children)) {
    return children.map((c, i) => {
      if (typeof c === "string") {
        return (
          <span key={`m-${i}`} style={{ display: "contents" }}>
            {mentionize(c)}
          </span>
        );
      }
      return c;
    });
  }
  return children;
}

function CodeBlock({
  lang,
  code,
}: {
  lang: string;
  code: string;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);
  // Bumped each time a grammar finishes registering, to force re-highlight.
  const [langReady, setLangReady] = useState(() =>
    lang ? hljs.getLanguage(resolveLang(lang)) != null : false,
  );

  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };

  // Kick off async language load (no-op if already registered or unknown).
  useEffect(() => {
    if (!lang) return;
    let alive = true;
    void ensureLanguage(lang).then((ok) => {
      if (alive && ok) setLangReady(true);
    });
    return () => {
      alive = false;
    };
  }, [lang]);

  const highlighted = useMemo(() => {
    try {
      const resolved = lang ? resolveLang(lang) : "";
      if (resolved && hljs.getLanguage(resolved)) {
        return hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value;
      }
      // No grammar (yet) → plain escaped text. Avoids highlightAuto which
      // would otherwise need every language registered.
      return escapeHtml(code);
    } catch {
      return escapeHtml(code);
    }
    // langReady participates in the dep list so we re-run once the async
    // grammar finishes registering.
  }, [code, lang, langReady]);

  return (
    <div className="codeblock">
      <div className="codeblock__head">
        <span className="codeblock__lang">{lang || "code"}</span>
        <button className="codeblock__copy" onClick={copy} type="button">
          {copied ? "✓ copié" : "copier"}
        </button>
      </div>
      <pre className="codeblock__pre">
        {/* `highlighted` = sortie de hljs.highlight() (HTML échappé par
            highlight.js) ou fallback escapeHtml(code) ; jamais de HTML brut
            non échappé → pas de XSS. nosemgrep sur la ligne de l'attribut. */}
        <code
          className={`hljs ${lang ? `language-${lang}` : ""}`}
          dangerouslySetInnerHTML={{ __html: highlighted }} // nosemgrep: typescript.react.security.audit.react-dangerouslysetinnerhtml.react-dangerouslysetinnerhtml
        />
      </pre>
    </div>
  );
}

// Descriptions de rôle par IA. Pas de % de fiabilité chiffré ici : le vrai
// score doit venir de la suite d'éval, pas d'un chiffre hardcodé client-side
// (T#8 audit Antigravity P3).
const AI_ROLE_DESCRIPTIONS: Record<string, string> = {
  claude: "Architecture et modifications complexes.",
  codex: "Revue de code, détection de failles, validation SQL.",
  gemini: "Recherche de bugs et scénarios critiques.",
  kimi: "Cohérence globale et expérience utilisateur.",
  ollama: "Exécution locale, tâches simples.",
};

function approxTokenCount(text: string): number {
  // Approximation grossière : ~4 chars / token. Suffisant pour un label
  // "Réflexion (N tokens)" — pas un coût exact.
  return Math.max(1, Math.round(text.length / 4));
}

function ThinkingBlock({ text, streaming }: { text: string; streaming?: boolean }): React.ReactElement {
  const [userOpen, setUserOpen] = useState(false);
  // Auto-déroulé pendant le streaming : on VOIT la réflexion de chaque IA vivre en
  // direct (+ son compteur de tokens qui monte) — ça fait passer l'attente du
  // council. Une fois la réponse finie, ça se replie (l'utilisateur garde le toggle).
  const open = userOpen || !!streaming;
  const tokens = approxTokenCount(text);
  return (
    <div className={`msg__thinking ${streaming ? "msg__thinking--live" : ""}`}>
      <button
        type="button"
        className="msg__thinking-toggle"
        onClick={() => setUserOpen((v) => !v)}
        aria-expanded={open}
        title="Pensée du modèle (reasoning tokens). Cliquer pour dérouler/replier."
      >
        <span className="msg__thinking-icon"><Brain size={13} aria-hidden="true" /></span>
        <span>{streaming ? "Réflexion en cours" : "Réflexion"} (~{tokens} tokens)</span>
        <span className="msg__thinking-caret">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="msg__thinking-body">{text}</div>
      )}
    </div>
  );
}

function MessageBubbleComponent({ m, showThinking }: { m: Message; showThinking: boolean }): React.ReactElement {
  if (m.role === "system") {
    return (
      <div className="msg msg--system">
        <div className="msg__bubble">{m.content}</div>
      </div>
    );
  }

  const kind = m.role === "user" ? "user" : m.role === "judge" ? "judge" : "ai";
  const passed = m.meta && (m.meta as { passed?: boolean }).passed === true;
  const isUser = m.role === "user";

  const roleDesc = AI_ROLE_DESCRIPTIONS[m.author_id];
  const hasThinking = !isUser && showThinking && typeof m.thinking === "string" && m.thinking.trim().length > 0;

  // P2.2 — Throttle ReactMarkdown pendant le streaming (pas debounce).
  // On limite le re-render Markdown à 50ms pour économiser du CPU sur les longs threads.
  const throttledContent = useThrottledValue(m.content, m.status === "streaming" ? 50 : 0);
  const displayContent = m.status === "streaming" ? throttledContent : m.content;

  return (
    <div
      className={`msg msg--${kind} ${passed ? "msg--passed" : ""}`}
      data-author={m.author_id}
    >
      <div className="msg__avatar-section">
        <div className="msg__avatar">
          {isUser ? (
            <span className="msg__avatar-letters">Moi</span>
          ) : (
            <AILogo id={m.author_id} />
          )}
        </div>
      </div>

      <div className="msg__bubble">
        {!isUser && (
          <div className="msg__head">
            <span className="msg__author" title={roleDesc ?? undefined}>
              {m.author_name}
            </span>
            <span className={`msg__badge ${m.tier === 0 ? "msg__badge--mock" : ""}`}>
              {m.tier === 0 ? "mock" : "CLI"}
            </span>
          </div>
        )}
        {/* PR-AGENCY v0.93.0 — bandeau workflow si meta.workflow_id présent */}
        {!isUser && m.meta && typeof (m.meta as { workflow_id?: unknown }).workflow_id === "string" && (
          <WorkflowApprovalBanner meta={m.meta} />
        )}
        {hasThinking && <ThinkingBlock text={m.thinking as string} streaming={m.status === "streaming"} />}
        <div className={`msg__body ${m.status === "error" ? "msg__body--err" : ""}`}>
          {isUser ? (
            <div className="msg__plain">{m.content}</div>
          ) : (
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                p: ({ children }) => <p>{withMentions(children)}</p>,
                li: ({ children }) => <li>{withMentions(children)}</li>,
                em: ({ children }) => <em>{withMentions(children)}</em>,
                strong: ({ children }) => <strong>{withMentions(children)}</strong>,
                a: ({ children, href }) => (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {withMentions(children)}
                  </a>
                ),
                pre: ({ children }) => {
                  const child = Array.isArray(children) ? children[0] : children;
                  if (
                    child &&
                    typeof child === "object" &&
                    "props" in child &&
                    (child.props as { className?: string }).className
                  ) {
                    const props = child.props as {
                      className?: string;
                      children?: ReactNode;
                    };
                    const cls = props.className ?? "";
                    const lang = cls.replace("language-", "");
                    const code = String(props.children ?? "").replace(/\n$/, "");
                    return <CodeBlock lang={lang} code={code} />;
                  }
                  return <pre>{children}</pre>;
                },
                code: ({ children, className, ...rest }) => {
                  if (className?.startsWith("language-")) {
                    return (
                      <code className={className} {...rest}>
                        {children}
                      </code>
                    );
                  }
                  return <code className="md-code-inline">{children}</code>;
                },
                table: ({ children }) => (
                  <div className="md-table-wrap">
                    <table>{children}</table>
                  </div>
                ),
              }}
            >
              {displayContent || ""}
            </ReactMarkdown>
          )}
          {m.status === "streaming" && <span className="msg__cursor">▍</span>}
        </div>
      </div>
    </div>
  );
}

// P2.3 — Memoization avec comparator strict.
// Seul le message en cours de streaming doit re-render.
const MessageBubble = memo(MessageBubbleComponent, (prev, next) => {
  return (
    prev.m.id === next.m.id &&
    prev.m.content === next.m.content &&
    prev.m.status === next.m.status &&
    prev.m.thinking === next.m.thinking &&
    prev.showThinking === next.showThinking
  );
});

interface ThreadItem {
  type: "message" | "round-sep" | "consensus-banner";
  id: string;
  message?: Message;
  round?: number;
}

export function ChatThread({ messages }: { messages: Message[] }): React.ReactElement {
  const parentRef = useRef<HTMLDivElement>(null);
  const showThinking = useUIStore((s) => s.showThinking);

  // P2.1 — Virtualisation : on aplatit messages + séparateurs + bannières
  const items = useMemo(() => {
    const out: ThreadItem[] = [];
    let lastRound = 0;
    messages.forEach((m, index) => {
      const showSep = m.round > 0 && m.round !== lastRound;
      const prevRound = lastRound;
      if (showSep) {
        if (prevRound > 0) {
          out.push({ type: "consensus-banner", id: `consensus-${prevRound}`, round: prevRound });
        }
        out.push({ type: "round-sep", id: `sep-${m.round}`, round: m.round });
      }
      out.push({ type: "message", id: m.id, message: m });
      lastRound = m.round;

      if (index === messages.length - 1 && m.round > 0) {
        out.push({ type: "consensus-banner", id: `consensus-${m.round}`, round: m.round });
      }
    });
    return out;
  }, [messages]);

  // Fix cross-audit Kimi : virtualisation rendue conditionnelle.
  // - threads courts (< VIRT_THRESHOLD) : rendu direct = Ctrl+F natif, pas de
  //   measureElement en cascade qui crée des sauts visuels pendant streaming
  // - threads longs : virtualisation pour éviter d'écrouler le DOM
  const VIRT_THRESHOLD = 50;
  const useVirt = items.length >= VIRT_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 200,
    overscan: 5,
    // En mode non-virt, on ne déclenche pas le mesurage dynamique.
    enabled: useVirt,
  });

  // Auto-scroll au fond quand de nouveaux messages arrivent OU quand le
  // dernier message grandit en streaming (chunks). On suit la longueur du
  // contenu du dernier message : c'est ce qui permet d'afficher en realtime
  // les bulles d'un 2nd round (round 100) qui arrivent APRÈS turn.complete.
  const lastMsg = messages[messages.length - 1];
  const lastContentLen = lastMsg ? lastMsg.content.length : 0;
  useEffect(() => {
    if (messages.length === 0) return;
    if (useVirt) {
      // BUG FIX (refresh UI 2nd round) : `behavior: "smooth"` + estimateSize
      // (200px) sous-évaluent la hauteur réelle des bulles → la position
      // visée par scrollToIndex est trop haute et la nouvelle bulle reste
      // hors viewport (il fallait rafraîchir pour la voir). On scrolle en
      // `behavior: "auto"` (instantané, ne s'auto-annule pas si re-déclenché)
      // puis on recale après mesure des éléments (requestAnimationFrame).
      const toBottom = () =>
        virtualizer.scrollToIndex(items.length - 1, { align: "end", behavior: "auto" });
      toBottom();
      const raf =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(toBottom)
          : 0;
      return () => {
        if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      };
    } else if (parentRef.current) {
      // Scroll DOM natif en mode rendu direct.
      parentRef.current.scrollTop = parentRef.current.scrollHeight;
    }
  }, [messages.length, items.length, lastContentLen, virtualizer, useVirt]);

  if (messages.length === 0) {
    return (
      <div className="thread">
        <div className="empty">
          <b style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Dog size={20} aria-hidden="true" /> boby</b>
          <br />
          Ton conseil d'IA personnel. Choisis tes participants, un mode, et lance la discussion.
          <br />
          <span style={{ fontSize: 11.5, opacity: 0.65, marginTop: 14, display: "inline-block" }}>
            Mode <b>Discussion</b> = les IA se répondent entre elles. Mode <b>Débat</b> = 3 rounds + synthèse d'un juge.
          </span>
        </div>
      </div>
    );
  }

  const getRoundConsensus = (roundNum: number) => {
    const roundMsgs = messages.filter(
      (m) => m.round === roundNum && m.role === "assistant" && m.status === "done"
    );
    if (roundMsgs.length < 2) return null;

    const approvers = roundMsgs.filter((m) => isApprovalText(m.content));
    const approvals = approvers.length;
    const total = roundMsgs.length;
    const ratio = approvals / total;

    let tier: "unanimous" | "majority" | "individual" = "individual";
    let verdictText = "Discussion libre";
    let summaryText = "";

    if (approvals === total) {
      tier = "unanimous";
      verdictText = "Convergence apparente";
      summaryText = `Les ${total} IA semblent s'accorder (heuristique textuelle, à confirmer).`;
    } else if (ratio >= 0.6) {
      tier = "majority";
      verdictText = "Tendance majoritaire favorable";
      const dissenting = roundMsgs
        .filter((m) => !isApprovalText(m.content))
        .map((m) => m.author_name);
      summaryText = `Approbation détectée pour ${approvals}/${total}. Restants : ${dissenting.join(", ")}.`;
    } else if (approvals === 0) {
      tier = "unanimous";
      verdictText = "Aucune approbation explicite détectée";
      summaryText = `Aucune des ${total} IA n'utilise un marqueur d'approbation clair.`;
    } else {
      tier = "individual";
      verdictText = "Pas de tendance claire";
      summaryText = `${approvals}/${total} approbations détectées — points de vue divergents.`;
    }

    return { tier, verdictText, summaryText, total };
  };

  const renderConsensusBanner = (roundNum: number) => {
    const cons = getRoundConsensus(roundNum);
    if (!cons) return null;
    const ConsIcon = cons.tier === "unanimous" ? Check : cons.tier === "majority" ? Scale : Zap;
    return (
      <div className={`consensus-card consensus-card--${cons.tier}`}>
        <div className="consensus-card__head">
          <span className="consensus-card__icon"><ConsIcon size={14} aria-hidden="true" /></span>
          <span className="consensus-card__title">
            Consensus Round {roundNum} : <strong>{cons.verdictText}</strong>
          </span>
        </div>
        <div className="consensus-card__body">{cons.summaryText}</div>
      </div>
    );
  };

  const renderItem = (item: ThreadItem): React.ReactNode => (
    <>
      {item.type === "message" && item.message && (
        // Une réponse LLM UNTRUSTED qui casse le rendu (markdown/highlight) ne
        // doit faire planter QUE sa bulle, pas tout le fil.
        <ErrorBoundary
          label="message"
          fallback={(_e, reset) => (
            <div className="bubble bubble--error" style={{ padding: 10, fontSize: 13, color: "#b00", display: "flex", alignItems: "center", gap: 6 }}>
              <AlertTriangle size={14} aria-hidden="true" /> Impossible d'afficher ce message.{" "}
              <button type="button" onClick={reset}>Réessayer</button>
            </div>
          )}
        >
          <MessageBubble m={item.message} showThinking={showThinking} />
        </ErrorBoundary>
      )}
      {item.type === "round-sep" && item.round && (
        <div className="round-sep">{ROUND_LABELS[item.round] ?? `Round ${item.round}`}</div>
      )}
      {item.type === "consensus-banner" && item.round && renderConsensusBanner(item.round)}
    </>
  );

  // Rendu direct pour les threads courts (préserve Ctrl+F, évite jank streaming).
  if (!useVirt) {
    return (
      <div className="thread" ref={parentRef}>
        {items.map((item) => (
          <div key={item.id}>{renderItem(item)}</div>
        ))}
      </div>
    );
  }

  // Rendu virtualisé pour les threads longs.
  return (
    <div className="thread" ref={parentRef}>
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((v) => {
          const item = items[v.index];
          if (!item) return null;
          return (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${v.start}px)`,
              }}
            >
              {renderItem(item)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
