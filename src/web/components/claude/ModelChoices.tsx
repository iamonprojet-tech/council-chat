// Choix du modèle exact des IA qui répondront (parmi ceux que le serveur propose vraiment).
// Mode Simple : le modèle recommandé ; mode Expert (ou panneau avancé) : toute la liste.
import type { ReactElement } from "react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { useModelStore } from "../../store/modelStore.ts";

export function ModelChoices({ connectors, selected, full }: { connectors: ConnectorInfo[]; selected: string[]; full?: boolean }): ReactElement | null {
  const { models, setModel, expert } = useModelStore();
  const rows = connectors.filter((c) => selected.includes(c.id) && c.models && c.models.options.length > 1);
  if (rows.length === 0) return null;
  const all = full === true || expert;
  return (
    <div className="v2-models" role="group" aria-label="Modèle de chaque IA">
      <p className="v2-adv__label">Modèle de chaque IA <span className="v2-muted">★ recommandé</span></p>
      {rows.map((c) => {
        const m = c.models!;
        const current = models[c.id] && m.options.some((o) => o.id === models[c.id]) ? models[c.id] : m.default;
        const options = all ? m.options : m.options.filter((o) => o.id === m.recommended || o.id === current);
        return (
          <label key={c.id} className="v2-models__row">
            <span className="v2-models__name">{c.displayName}</span>
            <select
              aria-label={`Modèle de ${c.displayName}`}
              value={current}
              disabled={options.length < 2}
              onChange={(e) => setModel(c.id, e.target.value === m.default ? null : e.target.value)}
            >
              {options.map((o) => <option key={o.id} value={o.id}>{o.label}{o.id === m.recommended ? " ★" : ""}</option>)}
            </select>
          </label>
        );
      })}
    </div>
  );
}
