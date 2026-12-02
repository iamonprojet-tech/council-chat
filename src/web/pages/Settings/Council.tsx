import type React from "react";
import { useRef, useState } from "react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { CheckCircle, AlertTriangle, Play, RefreshCw } from "lucide-react";
import { AILogo } from "../../components/AILogo.tsx";
import { errorMessage } from "../../lib/api_error.ts";
import { CONNECTOR_PROVIDER } from "../../lib/connector_providers.ts";
import { connectorStatus } from "../../lib/connector_status.ts";
import { AddAiDialog } from "../../components/AddAiDialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { useUIStore } from "../../store/uiStore.ts";

const modelLabelOf = (options: { id: string; label: string }[], id: string): string => options.find((o) => o.id === id)?.label ?? id;

interface Props {
  connectors: ConnectorInfo[];
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => Promise<ConnectorInfo[]>;
  onTestOne: (id: string) => Promise<ConnectorInfo>;
}

// Coût, latence et version de modèle ne sont PAS affichés : aucune source réelle
// n'est branchée côté props (ConnectorInfo n'expose ni tarif ni latence ni model),
// on ne montre donc pas de valeur fabriquée/périmée.
const PROVIDER = CONNECTOR_PROVIDER;

export function Council(props: Props): React.ReactElement {
  // Un interrupteur change une fois à la fois ; un clic reçu pendant ce temps est rejoué ensuite. Avant, deux clics
  // rapides envoyaient deux fois « désactiver » et l'IA restait éteinte.
  const [switching, setSwitching] = useState<ReadonlySet<string>>(new Set());
  const again = useRef(new Set<string>());
  const run = (id: string, enabled: boolean): void => {
    setSwitching((s) => new Set(s).add(id));
    void Promise.resolve(props.onKill(id, enabled)).catch(() => undefined).finally(() => {
      if (again.current.delete(id)) { run(id, !enabled); return; }
      setSwitching((s) => { const n = new Set(s); n.delete(id); return n; });
    });
  };
  const flip = (id: string, enabled: boolean): void => {
    if (!switching.has(id)) { run(id, enabled); return; }
    // Second clic pendant le premier : on l'annule s'il y en a un troisième, sinon on le rejoue.
    if (!again.current.delete(id)) again.current.add(id);
  };
  const [testingAll, setTestingAll] = useState(false);
  const [testSummary, setTestSummary] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const addAiOpen = useUIStore((s) => s.addAiOpen);
  const setAddAiOpen = useUIStore((s) => s.setAddAiOpen);

  // Connecteurs réellement rendus (filtrés sur les providers connus).
  const members = props.connectors.filter((c) => PROVIDER[c.id] !== undefined);

  const handleTestAll = async () => {
    setTestingAll(true);
    setTestSummary(null);
    try {
      const tested = await props.onRefresh();
      const healthy = tested.filter((c) => {
        if (!c.enabled || !c.health) return false;
        return c.health.ok;
      }).length;
      const failed = tested.filter((c) => {
        if (!c.enabled || !c.health) return false;
        return c.health.failed === true;
      }).length;
      const untested = tested.filter((c) => {
        if (!c.enabled || !c.health) return false;
        return c.health.inference_tested !== true && c.health.failed !== true;
      }).length;
      setTestSummary(
        `${healthy} ${healthy > 1 ? "répondent" : "répond"} · ${failed} ne ${failed > 1 ? "répondent" : "répond"} pas · ${untested} pas encore vérifiée${untested > 1 ? "s" : ""}`,
      );
    } catch (err) {
      setTestSummary(`Test impossible : ${errorMessage(err)}`);
    } finally {
      setTestingAll(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Colonne étroite : les boutons passent sous le titre au lieu de l'écraser. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">
            Membres du Conseil ({members.length} IA)
          </h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Configurez et testez en temps réel l'ensemble du pool de modèles disponibles.
          </p>
        </div>
        <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" onClick={() => setAddAiOpen(true)}>Ajouter une IA</Button>
        <button
          onClick={handleTestAll}
          disabled={testingAll}
          className="flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 text-xs font-medium rounded-md border bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--fg)] transition lift"
          style={{ borderColor: "var(--border)" }}
        >
          {testingAll ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}
          Tester tous les connecteurs
        </button>
        </div>
      </div>
      <AddAiDialog open={addAiOpen} onOpenChange={setAddAiOpen} connectors={props.connectors} onTestOne={props.onTestOne} onOpenCodex={() => {
        const card = document.getElementById("codex-connection");
        card?.focus(); card?.scrollIntoView({ block: "start" });
      }} />
      {testSummary && <div className="note" role="status" aria-live="polite">Résultat du test : {testSummary}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {members.map((c) => {
          const displayed = c;
          const provider = PROVIDER[c.id] ?? "Inconnu";
          const status = connectorStatus(displayed);
          const isFixed = ["claude", "codex", "gemini"].includes(c.id);
          const modelName = c.models ? modelLabelOf(c.models.options, c.models.default) : null;

          return (
            <div
              key={c.id}
              className={`p-4 rounded-xl border bg-[var(--bg-card)] transition duration-200 hover:shadow-md flex flex-col justify-between ${
                c.enabled ? "opacity-100" : "opacity-60"
              }`}
              style={{ borderColor: c.enabled ? "var(--border)" : "var(--border-muted)" }}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    {/* B7 : avatar agent UNIFIÉ avec le chat (même AILogo, même
                        couleur par agent via .bcl-agent-ic[data-author] dans claude.css). */}
                    <div
                      data-author={c.id}
                      className={`bcl-agent-ic ${c.enabled ? "" : "opacity-50"}`}
                    >
                      <AILogo id={c.id} size={16} />
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-[var(--fg)] flex items-center gap-1.5">
                        {c.displayName}
                        {isFixed && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-500 font-medium">
                            Fixe
                          </span>
                        )}
                      </h3>
                      <p className="text-[11px] text-[var(--fg-muted)] font-medium">
                        {provider}
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => flip(c.id, c.enabled)}
                    aria-busy={switching.has(c.id)}
                    className={`switch ${c.enabled ? "switch--on" : ""}`}
                    role="switch"
                    aria-checked={c.enabled}
                    aria-label={`${c.displayName} : ${c.enabled ? "activée" : "désactivée"}`}
                    title={c.enabled ? "Désactiver ce membre" : "Activer ce membre"}
                  />
                </div>
              </div>

              <div className="mt-3 pt-1 text-[12px]" data-status={status.tone}>
                <div className="flex items-center gap-1.5">
                  {status.tone === "ok" ? (
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : status.tone === "bad" ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  ) : (
                    <div className="w-2.5 h-2.5 rounded-full bg-neutral-500 shrink-0" />
                  )}
                  <span className={`font-medium ${status.tone === "ok" ? "text-emerald-500" : status.tone === "bad" ? "text-rose-500" : "text-[var(--fg-muted)]"}`}>
                    {status.label}
                  </span>
                </div>
                {status.hint && <p className="mt-1 text-[11px] text-[var(--fg-muted)]">{status.hint}</p>}
                {modelName && <p className="mt-1 text-[11px] text-[var(--fg-muted)]">Modèle par défaut : {modelName}</p>}
              </div>
              <button
                type="button"
                className="btn btn--sm mt-3 inline-flex items-center gap-1.5"
                disabled={testing === c.id}
                aria-label={`Tester ${c.displayName}`}
                onClick={() => {
                  setTesting(c.id);
                  setTestSummary(null);
                  void props.onTestOne(c.id).then((result) => {
                    const r = connectorStatus(result);
                    setTestSummary(`${c.displayName} : ${r.label}${r.hint ? ` — ${r.hint}` : ""}`);
                  }).catch((error: unknown) => setTestSummary(`Test de ${c.displayName} impossible : ${errorMessage(error)}`)).finally(() => setTesting(null));
                }}
              >
                {testing === c.id ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {testing === c.id ? "Test en cours…" : "Tester"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
