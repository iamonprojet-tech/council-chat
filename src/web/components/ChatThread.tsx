import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "../lib/api.ts";
import type { Attachment } from "../lib/types.ts";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import type { Message } from "../lib/types.ts";
import { AILogo } from "./AILogo.tsx";

// Langages enregistrés une seule fois au chargement du module (≈ 14
// langues courantes, ~50 kB bundle). Le reste est ignoré et tombera en
// texte brut. Le rendu est paresseux : highlight() ne tourne que sur les
// blocs `````lang` rencontrés.
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("go", go);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("sh", shell);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("tsx", typescript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);

const ROUND_LABELS: Record<number, string> = {
  1: "Round 1 — réponses indépendantes",
  2: "Round 2 — critiques croisées",
  3: "Round 3 — synthèse du juge",
};

// Mentions reconnues : on les peint en pill colorée.
// La liste DOIT rester alignée avec celle injectée dans le system prompt
// de l'orchestrateur (src/server/orchestrator.ts) pour éviter qu'une IA
// invente une mention rendue silencieusement comme texte brut.
const MENTION_RE = /@(claude|codex|gemini|kimi|ollama|deepseek|mock)\b/g;

function mentionize(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  // Nouvelle regex à chaque appel pour reset lastIndex.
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

// Applique mentionize sur les nœuds texte enfants d'un élément markdown,
// en laissant les autres nœuds (gras, italique, liens…) intacts.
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

// Code block avec en-tête (langue + bouton copier) + coloration syntaxique.
function CodeBlock({
  lang,
  code,
}: {
  lang: string;
  code: string;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };

  // Coloration syntaxique : highlight.js retourne un HTML déjà escapé
  // (les `<`, `>`, `&` du code sont remplacés). Donc safe pour
  // dangerouslySetInnerHTML — la lib est dédiée à ça. Si la langue n'est
  // pas reconnue, on retombe sur du texte brut.
  const highlighted = useMemo(() => {
    if (!lang || !hljs.getLanguage(lang)) return null;
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  }, [code, lang]);

  return (
    <div className="codeblock">
      <div className="codeblock__head">
        <span className="codeblock__lang">{lang || "code"}</span>
        <button className="codeblock__copy" onClick={copy} type="button">
          {copied ? "✓ copié" : "copier"}
        </button>
      </div>
      <pre className="codeblock__pre">
        {highlighted ? (
          <code
            className={`hljs language-${lang}`}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        ) : (
          <code>{code}</code>
        )}
      </pre>
    </div>
  );
}

function bytesFmt(n: number): string {
  if (n < 1024) return n + " o";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " Ko";
  return (n / (1024 * 1024)).toFixed(1) + " Mo";
}

function AttachmentsRow({ items }: { items: Attachment[] }): React.ReactElement {
  return (
    <div className="msg__atts">
      {items.map((a) => {
        if (a.kind === "image") {
          return (
            <a
              key={a.id}
              className="msg-att msg-att--image"
              href={api.attachmentUrl(a.id, true)}
              target="_blank"
              rel="noopener noreferrer"
              title={a.filename}
            >
              <img src={api.attachmentUrl(a.id, true)} alt={a.filename} />
            </a>
          );
        }
        return (
          <a
            key={a.id}
            className={`msg-att msg-att--${a.kind}`}
            href={api.attachmentUrl(a.id, false)}
            download={a.filename}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="msg-att__icon">{a.kind === "pdf" ? "📄" : "📝"}</span>
            <div className="msg-att__meta">
              <div className="msg-att__name">{a.filename}</div>
              <div className="msg-att__sub">
                {bytesFmt(a.size_bytes)}
                {a.text_excerpt ? " · texte extrait" : ""}
              </div>
            </div>
          </a>
        );
      })}
    </div>
  );
}

function MessageBubble({
  m,
  attachments,
}: {
  m: Message;
  attachments?: Attachment[];
}): React.ReactElement {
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
  return (
    <div
      className={`msg msg--${kind} ${passed ? "msg--passed" : ""}`}
      data-author={m.author_id}
    >
      <div className="msg__avatar">
        {isUser ? (
          <span className="msg__avatar-letters">Moi</span>
        ) : (
          <AILogo id={m.author_id} />
        )}
      </div>
      <div className="msg__bubble">
        {!isUser && (
          <div className="msg__head">
            <span className="msg__author">{m.author_name}</span>
            <span className={`msg__badge ${m.tier === 0 ? "msg__badge--mock" : ""}`}>
              {m.tier === 0 ? "mock" : "CLI"}
            </span>
          </div>
        )}
        <div className={`msg__body ${m.status === "error" ? "msg__body--err" : ""}`}>
          {isUser ? (
            // Message utilisateur : pas de markdown, juste pre-wrap.
            <div className="msg__plain">{m.content}</div>
          ) : (m.status === "pending" ||
              (m.status === "streaming" && m.content === "")) ? (
            <div className="skel" aria-label="L'IA réfléchit…">
              <div className="skel__line" style={{ width: "92%" }} />
              <div className="skel__line" style={{ width: "78%" }} />
              <div className="skel__line" style={{ width: "55%" }} />
            </div>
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
                  // ReactMarkdown emballe les blocs ```...``` dans <pre><code>.
                  const child = Array.isArray(children) ? children[0] : children;
                  // child : <code className="language-xxx">code\n</code>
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
                  // Code inline : laisse le rendu standard.
                  // Le bloc est intercepté plus haut dans `pre`.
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
        {attachments && attachments.length > 0 && (
          <AttachmentsRow items={attachments} />
        )}
      </div>
    </div>
  );
}

export function ChatThread({
  messages,
  attachments = [],
}: {
  messages: Message[];
  attachments?: Attachment[];
}): React.ReactElement {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // IMPORTANT — Rules of Hooks : tous les hooks DOIVENT être appelés
  // au top-level du composant, avant tout early return. Sinon React lance
  // l'erreur #310 « Rendered fewer/more hooks than expected » et l'arbre
  // crash en entier (écran noir). Donc useMemo ICI, pas après le if.
  const attsByMsg = useMemo(() => {
    const map = new Map<string, Attachment[]>();
    for (const a of attachments) {
      if (!a.message_id) continue;
      const arr = map.get(a.message_id) ?? [];
      arr.push(a);
      map.set(a.message_id, arr);
    }
    return map;
  }, [attachments]);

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

  let lastRound = 0;
  return (
    <div className="thread">
      {messages.map((m) => {
        const showSep = m.round > 0 && m.round !== lastRound;
        lastRound = m.round;
        return (
          <div key={m.id}>
            {showSep && (
              <div className="round-sep">{ROUND_LABELS[m.round] ?? `Round ${m.round}`}</div>
            )}
            <MessageBubble m={m} attachments={attsByMsg.get(m.id)} />
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}
