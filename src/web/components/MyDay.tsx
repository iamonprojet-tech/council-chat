// Spec 019 PR 3 — écran « Ma journée » : ce qui attend votre validation, les
// travaux des dernières 24 h, ceux à reprendre et le budget du jour, lisibles
// en une minute. Lecture seule : chaque élément ouvre l'écran qui le traite.
// Aucune notification, aucun rafraîchissement automatique.

import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "../lib/api.ts";
import {
  budgetLine, emptyMessage, formatAge, isOpenable, openTarget, statusLabel, targetLabel,
  type Day, type DayBlockId, type DayTarget,
} from "../lib/my_day.ts";
import { SkeletonList } from "./Skeleton.tsx";
import { useV3 } from "./claude/useV3.ts";

const BLOCKS: Array<{ id: DayBlockId; title: string }> = [
  { id: "to_validate", title: "À valider" },
  { id: "today", title: "Aujourd'hui" },
  { id: "todo", title: "À faire" },
];

/** `only` (interface v2, écran « À valider ») : un seul bloc, sans la ligne de budget. `inbox` : l'écran « À valider » existe (v2). */
export function MyDay({ onOpen, only, title = "Ma journée", inbox = false }: {
  onOpen: (target: DayTarget) => void;
  only?: DayBlockId;
  title?: string;
  inbox?: boolean;
}): React.ReactElement {
  const v3 = useV3();
  const [day, setDay] = useState<Day | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.day();
      if (r.ok) {
        setDay(r);
        setErr(null);
      } else setErr(r.error ?? "chargement échoué");
    } catch {
      setErr("serveur injoignable");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const now = day ? new Date(day.generated_at) : new Date();
  return (
    <div className="cc-panel myday" aria-label={title}>
      <div className="cc-panel__head myday__head">
        <h1 className="view-title">{title}</h1>
        <button type="button" className="ring-primary myday__refresh" onClick={() => void load()} aria-label="Rafraîchir" disabled={loading}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      {day && !only && <p className="myday__budget">{budgetLine(day.budget)}</p>}
      {err && (
        <div className="wf-banner__err" role="alert">
          Impossible de charger votre journée : {err}
        </div>
      )}
      {loading && !day ? <SkeletonList rows={3} /> : day && BLOCKS.filter((b) => !only || b.id === only).map((b) => {
        const block = day[b.id];
        const headId = `myday-${b.id}`;
        return (
          <section key={b.id} className="myday__block" aria-labelledby={headId}>
            <h2 id={headId} className={`myday__title${only ? " sr-only" : ""}`}>
              {b.title} <span className="myday__count">{block.total}</span>
            </h2>
            {block.items.length === 0 ? (
              <p className="myday__empty">{emptyMessage(b.id)}</p>
            ) : (
              <ul className="myday__list">
                {block.items.map((item) => {
                  const meta = `${statusLabel(item.status)} · ${formatAge(item.at, now)}`;
                  return (
                    <li key={item.id}>
                      {isOpenable(item.target, inbox) ? (
                        <button type="button" className="myday__item" onClick={() => onOpen(openTarget(item, v3))}
                          aria-label={`${item.title}, ${meta}. ${targetLabel(openTarget(item, v3))}`}>
                          <span className="myday__item-title">{item.title}</span>
                          <span className="myday__item-meta">{meta}</span>
                        </button>
                      ) : (
                        <div className="myday__item myday__item--static">
                          <span className="myday__item-title">{item.title}</span>
                          <span className="myday__item-meta">{meta} · {targetLabel(openTarget(item, v3))}</span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {block.total > block.items.length && (
              <p className="myday__more">{block.total - block.items.length} de plus, les plus anciens.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
