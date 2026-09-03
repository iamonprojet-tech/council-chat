import type React from "react";
import { useState } from "react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { api } from "../../lib/api.ts";
import { CheckCircle, AlertTriangle, Play, RefreshCw } from "lucide-react";
import { AILogo } from "../../components/AILogo.tsx";
import { errorMessage } from "../../lib/api_error.ts";

interface Props {
  connectors: ConnectorInfo[];
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => Promise<ConnectorInfo[]>;
}

// Fournisseur (provider) par connecteur — métadonnée stable, non mesurée.
// Coût, latence et version de modèle ne sont PAS affichés : aucune source réelle
// n'est branchée côté props (ConnectorInfo n'expose ni tarif ni latence ni model),
// on ne montre donc pas de valeur fabriquée/périmée.
const PROVIDER: Record<string, string> = {
  claude: "Anthropic",
  codex: "OpenAI",
  gemini: "Google",
  kimi: "Moonshot AI",
  deepseek_api: "DeepSeek",
  grok_api: "xAI",
  minimax: "MiniMax",
  mistral_api: "Mistral AI",
  qwen_api: "Alibaba Cloud",
  llama_api: "Meta",
  "boby-local": "Local (vLLM)",
};

export function Council(props: Props): React.ReactElement {
  const [testingAll, setTestingAll] = useState(false);
  const [testSummary, setTestSummary] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [individualResults, setIndividualResults] = useState<Record<string, ConnectorInfo>>({});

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
        `${healthy} opérationnel(s) · ${failed} en échec · ${untested} non testé(s)`,
      );
    } catch (err) {
      setTestSummary(`Test impossible : ${errorMessage(err)}`);
    } finally {
      setTestingAll(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">
            Membres du Conseil ({members.length} IA)
          </h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Configurez et testez en temps réel l'ensemble du pool de modèles disponibles.
          </p>
        </div>
        <button
          onClick={handleTestAll}
          disabled={testingAll}
          className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--fg)] transition lift"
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
      {testSummary && <div className="note" role="status" aria-live="polite">Résultat du test : {testSummary}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {members.map((c) => {
          const displayed = individualResults[c.id] ?? c;
          const provider = PROVIDER[c.id] ?? "Inconnu";
          const isHealthy = displayed.health?.ok ?? false;
          const statusText = displayed.health ? displayed.health.detail : "Non testé";
          const isFixed = ["claude", "codex", "gemini"].includes(c.id);
          const available = displayed.health?.available === true;
          const authenticated = displayed.health?.authenticated;
          const inferenceTested = displayed.health?.inference_tested === true;
          const failed = displayed.health?.failed === true;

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
                    onClick={() => props.onKill(c.id, c.enabled)}
                    className={`switch ${c.enabled ? "switch--on" : ""}`}
                    title={c.enabled ? "Désactiver ce membre" : "Activer ce membre"}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5 mt-3 pt-1 text-[11px]">
                {displayed.health ? (
                  isHealthy ? (
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  )
                ) : (
                  <div className="w-2.5 h-2.5 rounded-full bg-neutral-600 shrink-0" />
                )}
                <span
                  className={`truncate ${
                    displayed.health
                      ? isHealthy
                        ? "text-emerald-500 font-medium"
                        : "text-rose-500 font-medium"
                      : "text-[var(--fg-muted)]"
                  }`}
                  title={statusText}
                >
                  {statusText}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2 text-[10px]" aria-label={`États de santé ${c.displayName}`}>
                <span data-health-state="available" className={available ? "text-emerald-500" : "text-[var(--fg-muted)]"}>
                  {available ? "disponible" : "indisponible"}
                </span>
                <span data-health-state="authenticated" className={authenticated === true ? "text-emerald-500" : authenticated === false ? "text-rose-500" : "text-[var(--fg-muted)]"}>
                  {authenticated === true ? "authentifié" : authenticated === false ? "authentification échouée" : "authentification non vérifiée"}
                </span>
                <span data-health-state="inference_tested" className={inferenceTested ? "text-emerald-500" : "text-[var(--fg-muted)]"}>
                  {inferenceTested ? "inference_tested" : "inférence non testée"}
                </span>
                {failed && <span data-health-state="failed" className="text-rose-500">failed</span>}
              </div>
              <button
                type="button"
                className="btn btn--sm mt-3 inline-flex items-center gap-1.5"
                disabled={testing === c.id}
                onClick={() => {
                  setTesting(c.id);
                  setTestSummary(null);
                  void api.connectorHealth(c.id).then((result) => {
                    setIndividualResults((current) => ({ ...current, [c.id]: result }));
                    setTestSummary(`${c.displayName} : ${result.health?.detail ?? "résultat reçu"}`);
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
