import { useEffect, useRef } from "react";

export interface ActivityEvent {
  id: string;
  ts: number;
  kind: "msg" | "turn" | "error" | "system" | "wo";
  actor?: string;
  text: string;
}

interface Props {
  events: ActivityEvent[];
  maxVisible?: number;
}

const KIND_ICON: Record<ActivityEvent["kind"], string> = {
  msg: "✉",
  turn: "↻",
  error: "⚠",
  system: "◇",
  wo: "📋",
};

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function ActivityFeed({
  events,
  maxVisible = 50,
}: Props): React.ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [events.length]);

  const visible = events.slice(-maxVisible);

  return (
    <div className="cc-card cc-card--activity">
      <div className="cc-card__header">
        <span className="cc-card__title">Activity Feed</span>
        <span className="cc-card__count">{events.length}</span>
      </div>
      <div className="cc-activity__list" ref={scrollRef}>
        {visible.length === 0 ? (
          <div className="cc-activity__empty">
            Aucune activité — démarre une conversation
          </div>
        ) : (
          visible.map((ev) => (
            <div
              key={ev.id}
              className={`cc-activity__item cc-activity__item--${ev.kind}`}
            >
              <span className="cc-activity__time">{formatTime(ev.ts)}</span>
              <span className="cc-activity__icon">{KIND_ICON[ev.kind]}</span>
              {ev.actor && (
                <span className="cc-activity__actor">{ev.actor}</span>
              )}
              <span className="cc-activity__text">{ev.text}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
