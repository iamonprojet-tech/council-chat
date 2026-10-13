// Spec 021 — section « Fonctions » des Réglages : allume ou éteint les fonctions
// de boby qui n'étaient pilotables qu'en base ou par API. Les réglages avancés
// passent par une confirmation (exigée aussi par le serveur).

import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { errorMessage } from "../lib/api_error.ts";
import {
  confirmTitle,
  dependencyNote,
  groupFeatures,
  needsConfirmation,
  replaceFeature,
  restartNote,
  type FeatureState,
} from "../lib/feature_settings.ts";
import { AppDialog } from "./AppDialog.tsx";

interface Pending {
  feature: FeatureState;
  next: boolean;
}

export function FeatureSettings(): React.ReactElement {
  const [features, setFeatures] = useState<FeatureState[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.features.list()
      .then((r) => { if (r.ok) setFeatures(r.features); else setError(r.error); })
      .catch((err) => setError(errorMessage(err)));
  }, []);

  async function apply(feature: FeatureState, next: boolean, confirm: boolean): Promise<void> {
    setBusy(true);
    try {
      const r = await api.features.set(feature.key, next, confirm);
      if (!r.ok) { setError(r.error); return; }
      setError(null);
      setFeatures((current) => (current ? replaceFeature(current, r.feature) : current));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  function toggle(feature: FeatureState): void {
    const next = !feature.enabled;
    if (needsConfirmation(feature)) setPending({ feature, next });
    else void apply(feature, next, false);
  }

  function row(feature: FeatureState, all: FeatureState[]): React.ReactElement {
    const notes = [dependencyNote(feature, all), restartNote(feature)].filter((n): n is string => n !== null);
    return (
      <div className="connector-row" key={feature.key}>
        <div className="connector-row__main">
          <div className="connector-row__name">
            {feature.label}
            {feature.group === "avance" && <span className="msg__badge" style={{ marginLeft: 6 }}>avancé</span>}
          </div>
          <div className="connector-row__detail">{feature.description}</div>
          {notes.map((note) => (
            <div key={note} className="connector-row__detail" style={{ color: "var(--amber)" }}>{note}</div>
          ))}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={feature.enabled}
          aria-label={feature.label}
          className={`switch ${feature.enabled ? "switch--on" : ""}`}
          disabled={busy}
          onClick={() => toggle(feature)}
        />
      </div>
    );
  }

  const groups = features ? groupFeatures(features) : null;
  return (
    <div className="feature-settings">
      <div className="note">
        Allume ici les fonctions de boby qui sont éteintes par défaut. Chaque changement est
        enregistré dans le journal d'audit.
      </div>
      {error && <div className="wf-banner__err" role="alert">{error}</div>}
      {groups && features && (
        <>
          <div className="section-title">Essentiel</div>
          {groups.essentiel.map((f) => row(f, features))}
          <div className="section-title">Avancé</div>
          <div className="note">
            Ces fonctions donnent plus d'autonomie aux IA ou changent leur comportement en
            profondeur : une confirmation est demandée à chaque changement.
          </div>
          {groups.avance.map((f) => row(f, features))}
        </>
      )}
      <AppDialog
        open={pending !== null}
        title={pending ? confirmTitle(pending.feature, pending.next) : ""}
        description={pending?.feature.description}
        confirmLabel={pending?.next ? "Allumer" : "Éteindre"}
        danger={pending?.next === true}
        busy={busy}
        onConfirm={() => { if (pending) void apply(pending.feature, pending.next, true); }}
        onCancel={() => setPending(null)}
      >
        {pending?.feature.restart_required && <p>Prend effet au prochain redémarrage de boby.</p>}
      </AppDialog>
    </div>
  );
}
