import type React from "react";
import { useState } from "react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { CheckCircle, AlertTriangle, Play, RefreshCw } from "lucide-react";
import { AILogo } from "../../components/AILogo.tsx";

interface Props {
  connectors: ConnectorInfo[];
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => void;
}

const PROVIDER: Record<string, string> = {
  claude: "Anthropic · abonnement Claude",
  codex: "OpenAI · abonnement ChatGPT",
  gemini: "Google · OAuth Antigravity",
  kimi: "Moonshot · OAuth Kimi Code",
  "boby-local": "Local · vLLM",
  ollama: "Local · Ollama",
};

const CORE_IDS = new Set(["claude", "codex", "gemini", "kimi"]);

export function Council(props: Props): React.ReactElement {
  const [testingAll, setTestingAll] = useState(false);
  const members = props.connectors.filter((connector) => !connector.hideFromCouncil);

  const handleTestAll = async (): Promise<void> => {
    setTestingAll(true);
    try {
      await props.onRefresh();
    } finally {
      setTestingAll(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">
            IA du workspace ({members.length})
          </h2>
          <p className="text-sm text-[var(--fg-muted)]">
            CLI d'abonnement et modèles locaux uniquement. Aucun fallback API payant.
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
          Vérifier les connexions
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {members.map((connector) => {
          const provider = PROVIDER[connector.id] ?? connector.kind;
          const healthy = connector.health?.ok ?? false;
          const statusText = connector.health?.detail ?? "Non testé";
          const core = CORE_IDS.has(connector.id);

          return (
            <div
              key={connector.id}
              className={`p-4 rounded-xl border bg-[var(--bg-card)] transition duration-200 hover:shadow-md flex flex-col justify-between ${connector.enabled ? "opacity-100" : "opacity-60"}`}
              style={{ borderColor: connector.enabled ? "var(--border)" : "var(--border-muted)" }}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    <div
                      data-author={connector.id}
                      className={`bcl-agent-ic ${connector.enabled ? "" : "opacity-50"}`}
                    >
                      <AILogo id={connector.id} size={16} />
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-[var(--fg)] flex items-center gap-1.5">
                        {connector.displayName}
                        {core && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-500 font-medium">
                            Principal
                          </span>
                        )}
                      </h3>
                      <p className="text-[11px] text-[var(--fg-muted)] font-medium">
                        {provider}
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => props.onKill(connector.id, connector.enabled)}
                    className={`switch ${connector.enabled ? "switch--on" : ""}`}
                    title={connector.enabled ? "Désactiver cette IA" : "Activer cette IA"}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5 mt-3 pt-1 text-[11px]">
                {connector.health ? (
                  healthy ? (
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  )
                ) : (
                  <div className="w-2.5 h-2.5 rounded-full bg-neutral-600 shrink-0" />
                )}
                <span
                  className={`truncate ${connector.health ? healthy ? "text-emerald-500 font-medium" : "text-rose-500 font-medium" : "text-[var(--fg-muted)]"}`}
                  title={statusText}
                >
                  {statusText}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
