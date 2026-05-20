import { useEffect, useRef } from "react";
import type { Message } from "../lib/types.ts";

const ROUND_LABELS: Record<number, string> = {
  1: "Round 1 — réponses indépendantes",
  2: "Round 2 — critiques croisées",
  3: "Round 3 — synthèse du juge",
};

function MessageBubble({ m }: { m: Message }): React.ReactElement {
  if (m.role === "system") {
    return (
      <div className="msg msg--system">
        <div className="msg__bubble">{m.content}</div>
      </div>
    );
  }
  const kind = m.role === "user" ? "user" : m.role === "judge" ? "judge" : "ai";
  const initials = m.role === "user" ? "Moi" : m.author_name.slice(0, 2);
  const passed = m.meta && (m.meta as { passed?: boolean }).passed === true;
  return (
    <div
      className={`msg msg--${kind} ${passed ? "msg--passed" : ""}`}
      data-author={m.author_id}
    >
      <div className="msg__avatar">{initials}</div>
      <div className="msg__bubble">
        {m.role !== "user" && (
          <div className="msg__head">
            <span className="msg__author">{m.author_name}</span>
            <span className={`msg__badge ${m.tier === 0 ? "msg__badge--mock" : ""}`}>
              {m.tier === 0 ? "mock" : "CLI"}
            </span>
          </div>
        )}
        <div className={`msg__body ${m.status === "error" ? "msg__body--err" : ""}`}>
          {m.content}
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
          <b>🚀 Hermès</b>
          <br />
          Choisis tes participants et un mode, puis lance la discussion.
          <br />
          <span style={{ fontSize: 11.5, opacity: 0.6 }}>
            (mode <b>Discussion</b> = les IA se répondent entre elles)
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
            <MessageBubble m={m} />
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}
