import type React from "react";
import { useState } from "react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { Cpu, CheckCircle, AlertTriangle, Play, RefreshCw } from "lucide-react";

interface Props {
  connectors: ConnectorInfo[];
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => void;
}

interface ConnectorMetadata {
  provider: string;
  version: string;
  cost: string;
  latency: string;
}

const METADATA: Record<string, ConnectorMetadata> = {
  claude: {
    provider: "Anthropic",
    version: "Claude 3.5 Sonnet",
    cost: "$3.00 / $15.00",
    latency: "~1.5s",
  },
  codex: {
    provider: "OpenAI",
    version: "GPT-4o",
    cost: "$2.50 / $10.00",
    latency: "~2.0s",
  },
  gemini: {
    provider: "Google",
    version: "Gemini 1.5 Pro",
    cost: "$1.25 / $5.00",
    latency: "~1.8s",
  },
  kimi: {
    provider: "Moonshot AI",
    version: "Moonshot-v1",
    cost: "$15.00 / $15.00",
    latency: "~3.0s",
  },
  deepseek_api: {
    provider: "DeepSeek (OpenRouter)",
    version: "DeepSeek-V4 Flash",
    cost: "$0.10 / $0.20",
    latency: "~2.5s",
  },
  grok_api: {
    provider: "xAI (OpenRouter)",
    version: "Grok 4.3",
    cost: "$1.25 / $2.50",
    latency: "~1.6s",
  },
  mistral_api: {
    provider: "Mistral AI (OpenRouter)",
    version: "Medium 3.1",
    cost: "$0.40 / $2.00",
    latency: "~1.2s",
  },
  qwen_api: {
    provider: "Alibaba (OpenRouter)",
    version: "Qwen 3.5 Plus 04-20",
    cost: "$0.30 / $1.80",
    latency: "~1.5s",
  },
  llama_api: {
    provider: "Meta (OpenRouter)",
    version: "Llama 4 Maverick",
    cost: "$0.15 / $0.60",
    latency: "~0.9s",
  },
  glm_api: {
    provider: "Zhipu AI (OpenRouter)",
    version: "GLM-5.1",
    cost: "$0.98 / $3.08",
    latency: "~1.4s",
  },
  "boby-local": {
    provider: "Local (vLLM)",
    version: "Qwen3.6-27B+LoRA",
    cost: "Gratuit (Local)",
    latency: "~0.5s",
  },
};

export function Council(props: Props): React.ReactElement {
  const [testingAll, setTestingAll] = useState(false);

  const handleTestAll = async () => {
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
          <h2 className="text-xl font-semibold tracking-tight text-[var(--fg)]">Membres du Conseil (11 IAs)</h2>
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {props.connectors
          .filter((c) => METADATA[c.id] !== undefined)
          .map((c) => {
          const meta = METADATA[c.id] || {
            provider: "Inconnu",
            version: "N/A",
            cost: "N/A",
            latency: "N/A",
          };
          const isHealthy = c.health?.ok ?? false;
          const statusText = c.health ? c.health.detail : "Non testé";
          const isFixed = ["claude", "codex", "gemini"].includes(c.id);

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
                    <div
                      className={`p-2 rounded-lg ${
                        c.enabled ? "bg-primary/10 text-primary" : "bg-neutral-800 text-neutral-400"
                      }`}
                    >
                      <Cpu className="w-4 h-4" />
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
                        {meta.provider} · {meta.version}
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => props.onKill(c.id, c.enabled)}
                    className={`switch ${c.enabled ? "switch--on" : ""}`}
                    title={c.enabled ? "Désactiver ce membre" : "Activer ce membre"}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] py-1 border-y border-[var(--border)] style-muted">
                  <div>
                    <span className="text-[var(--fg-muted)]">Coût (In/Out) :</span>
                    <p className="font-medium text-[var(--fg)] mt-0.5">{meta.cost}</p>
                  </div>
                  <div>
                    <span className="text-[var(--fg-muted)]">Latence moy. :</span>
                    <p className="font-medium text-[var(--fg)] mt-0.5">{meta.latency}</p>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 mt-3 pt-1 text-[11px]">
                {c.health ? (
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
                    c.health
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
            </div>
          );
        })}
      </div>
    </div>
  );
}
