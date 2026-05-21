import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import "highlight.js/styles/github-dark.css";
import type { Message } from "../lib/types.ts";
import { AILogo } from "./AILogo.tsx";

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
        <code
          className={`hljs ${lang ? `language-${lang}` : ""}`}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      </pre>
    </div>
  );
}

// Trust configuration
const defaultTrusts: Record<string, { val: number; label: string; desc: string }> = {
  claude: { val: 95, label: "Fiabilité : 95%", desc: "Expert Principal — Idéal pour l'architecture et les modifications complexes." },
  codex: { val: 88, label: "Fiabilité : 88%", desc: "Expert Revue — Fort pour la détection de failles de sécurité et la validation SQL." },
  gemini: { val: 82, label: "Fiabilité : 82%", desc: "Contrôle Qualité — Spécialiste de la recherche de bugs et de scénarios critiques." },
  kimi: { val: 78, label: "Fiabilité : 78%", desc: "Faisabilité — Garant de la cohérence globale et de l'expérience utilisateur." },
  ollama: { val: 62, label: "Fiabilité : 62%", desc: "Execution locale — Limité aux tâches simples et sans données sensibles." },
};

function getTrustColor(val: number): string {
  if (val >= 90) return "linear-gradient(90deg, #10b981, #34d399)";
  if (val >= 80) return "linear-gradient(90deg, #3b82f6, #60a5fa)";
  if (val >= 70) return "linear-gradient(90deg, #f59e0b, #fbbf24)";
  return "linear-gradient(90deg, #ef4444, #f87171)";
}

interface DevilObjection {
  severity: "BLOCK" | "WARN" | "INFO";
  summary: string;
  detail: string;
}

function getDevilObjections(content: string): DevilObjection[] {
  const c = content.toLowerCase();
  if (c.includes("git") || c.includes("branch") || c.includes("sandbox") || c.includes("wo") || c.includes("work order") || c.includes("exécuteur") || c.includes("executor")) {
    return [
      {
        severity: "BLOCK",
        summary: "Risque de conflit git en Sandbox",
        detail: "Si le workspace contient des fichiers modifiés non-commités, le checkout de la branche sandbox va échouer ou écraser le travail en cours."
      },
      {
        severity: "WARN",
        summary: "Sanitisation des variables d'environnement",
        detail: "Le script sandbox exécute des commandes CLI sans masquer de façon robuste les clés d'API locales injectées via .env."
      },
      {
        severity: "INFO",
        summary: "Scope de modification trop large",
        detail: "Plus de 10 fichiers cibles détectés dans l'intention de modification. Un découpage en sous-tâches est fortement recommandé."
      }
    ];
  }
  
  if (c.includes("contexte") || c.includes("path") || c.includes("chemin") || c.includes("allowedroots") || c.includes("dossier")) {
    return [
      {
        severity: "BLOCK",
        summary: "Normalisation de chemin sensible",
        detail: "L'autorisation d'un chemin relatif peut permettre de bypasser la restriction d'accès hors du workspace avec des liens symboliques."
      },
      {
        severity: "WARN",
        summary: "Auto-vérification gourmande en jetons",
        detail: "Activer autoVerify sur de grands répertoires va scanner récursivement tous les fichiers à chaque modification."
      },
      {
        severity: "INFO",
        summary: "Sécurisation de la clé SSH / Keychain",
        detail: "La clé privée ssh détectée dans le répertoire parent n'est pas exclue de la recherche sémantique s'il n'y a pas de fichier .gitignore."
      }
    ];
  }

  return [
    {
      severity: "BLOCK",
      summary: "Timeout orchestrateur insuffisant",
      detail: "Réduire le timeout global risque de faire crash les connexions vers les modèles lents (Perplexity/Kimi) lors de pics de latence."
    },
    {
      severity: "WARN",
      summary: "Expiration de session cookie",
      detail: "Si le cookie de session HttpOnly expire pendant un stream WebSocket prolongé, l'affichage console va geler silencieusement."
    },
    {
      severity: "INFO",
      summary: "Rétention des logs sandbox",
      detail: "Des variables d'environnement ou secrets temporaires du workspace peuvent fuiter si les regex de redaction manquent de flexibilité."
    }
  ];
}


function MessageBubble({ m }: { m: Message }): React.ReactElement {
  const [showObjections, setShowObjections] = useState(false);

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

  const trust = defaultTrusts[m.author_id] || { val: 70, label: "Fiabilité : 70%", desc: "Fiabilité standard." };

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
        
        {/* IA Trust Indicator Bar */}
        {!isUser && m.role !== "judge" && (
          <div className="msg__trust-wrapper" title={trust.desc}>
            <div className="msg__trust-bar">
              <div
                className="msg__trust-fill"
                style={{
                  width: `${trust.val}%`,
                  background: getTrustColor(trust.val),
                }}
              />
            </div>
            <span className="msg__trust-label">{trust.label}</span>
          </div>
        )}
      </div>

      <div className="msg__bubble">
        {!isUser && (
          <div className="msg__head">
            <span className="msg__author">{m.author_name}</span>
            <span className={`msg__badge ${m.tier === 0 ? "msg__badge--mock" : ""}`}>
              {m.tier === 0 ? "mock" : "CLI"}
            </span>
            
            {/* Devil's Advocate Objection Button & Popover */}
            {m.author_id === "gemini" && (
              <span className="devil-badge-container">
                <button
                  type="button"
                  className={`devil-badge-btn ${showObjections ? "devil-badge-btn--active" : ""}`}
                  onClick={() => setShowObjections(!showObjections)}
                >
                  😈 Avocat du Diable
                </button>
                
                {showObjections && (
                  <div className="devil-popover glass-panel">
                    <div className="devil-popover__title">Objections de l'Avocat du Diable</div>
                    
                    <div className="devil-popover__objections">
                      {getDevilObjections(m.content).map((obj, idx) => (
                        <div key={idx} className={`devil-popover__item devil-popover__item--${obj.severity.toLowerCase()}`}>
                          <div className="devil-popover__item-badge">{obj.severity}</div>
                          <div className="devil-popover__item-content">
                            <div className="devil-popover__item-summary">{obj.summary}</div>
                            <div className="devil-popover__item-detail">{obj.detail}</div>
                          </div>
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="devil-popover__close"
                      onClick={() => setShowObjections(false)}
                    >
                      Fermer ×
                    </button>
                  </div>
                )}
              </span>
            )}
          </div>
        )}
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
              }}
            >
              {m.content || ""}
            </ReactMarkdown>
          )}
          {m.status === "streaming" && <span className="msg__cursor">▍</span>}
        </div>
      </div>
    </div>
  );
}

export function ChatThread({ messages }: { messages: Message[] }): React.ReactElement {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  if (messages.length === 0) {
    return (
      <div className="thread">
        <div className="empty">
          <b>🐶 boby</b>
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

  // Calculate consensus for a given round
  const getRoundConsensus = (roundNum: number) => {
    const roundMsgs = messages.filter(
      (m) => m.round === roundNum && m.role === "assistant" && m.status === "done"
    );
    if (roundMsgs.length < 2) return null;

    const approvals = roundMsgs.filter(
      (m) =>
        m.content.toLowerCase().includes("approuve") ||
        m.content.toLowerCase().includes("d'accord") ||
        m.content.toLowerCase().includes("favorable") ||
        m.content.toLowerCase().includes("correct") ||
        m.content.toLowerCase().includes("valide")
    ).length;

    const total = roundMsgs.length;
    const ratio = approvals / total;

    let tier: "unanimous" | "majority" | "individual" = "individual";
    let verdictText = "Discussion libre";
    let summaryText = "";

    if (approvals === total) {
      tier = "unanimous";
      verdictText = "UNANIME (CONVERGENCE TOTALE)";
      summaryText = `Toutes les ${total} IA s'accordent sur la validité de la solution proposée.`;
    } else if (ratio >= 0.6) {
      tier = "majority";
      verdictText = "MAJORITAIRE (FAVORABLE)";
      const dissenting = roundMsgs
        .filter(
          (m) =>
            !m.content.toLowerCase().includes("approuve") &&
            !m.content.toLowerCase().includes("d'accord") &&
            !m.content.toLowerCase().includes("favorable") &&
            !m.content.toLowerCase().includes("correct") &&
            !m.content.toLowerCase().includes("valide")
        )
        .map((m) => m.author_name);
      summaryText = `Majorité favorable (${approvals}/${total}). Dissidents : ${dissenting.join(", ")}.`;
    } else if (approvals === 0) {
      tier = "unanimous";
      verdictText = "UNANIME (REJET / AMÉLIORATION REQUISE)";
      summaryText = `Toutes les ${total} IA rejettent le plan actuel ou demandent des clarifications.`;
    } else {
      tier = "individual";
      verdictText = "DISSENSUS (POINTS DE VUE DIVERGENTS)";
      summaryText = `Pas de consensus clair entre les membres du conseil. Les approches diffèrent.`;
    }

    return { tier, verdictText, summaryText, total };
  };

  const renderConsensusBanner = (roundNum: number) => {
    const cons = getRoundConsensus(roundNum);
    if (!cons) return null;

    const icon = cons.tier === "unanimous" ? "✓" : cons.tier === "majority" ? "⚖" : "⚡";
    
    return (
      <div className={`consensus-card consensus-card--${cons.tier}`}>
        <div className="consensus-card__head">
          <span className="consensus-card__icon">{icon}</span>
          <span className="consensus-card__title">
            Consensus Round {roundNum} : <strong>{cons.verdictText}</strong>
          </span>
        </div>
        <div className="consensus-card__body">{cons.summaryText}</div>
      </div>
    );
  };

  let lastRound = 0;
  return (
    <div className="thread">
      {messages.map((m, index) => {
        const showSep = m.round > 0 && m.round !== lastRound;
        const prevRound = lastRound;
        lastRound = m.round;
        
        return (
          <div key={m.id}>
            {showSep && (
              <>
                {/* Render the consensus card of the round that just ended */}
                {prevRound > 0 && renderConsensusBanner(prevRound)}
                <div className="round-sep">{ROUND_LABELS[m.round] ?? `Round ${m.round}`}</div>
              </>
            )}
            <MessageBubble m={m} />
            
            {/* If it's the last message and we are at the end, render consensus of this round if applicable */}
            {index === messages.length - 1 && m.round > 0 && renderConsensusBanner(m.round)}
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}
