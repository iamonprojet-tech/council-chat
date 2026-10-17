import type { Message } from "../lib/types.ts";
import { formatEstimatedUsd } from "../lib/pricing.ts";

export function ReplyProvenance({ message }: { message: Message }): React.ReactElement {
  const raw = message.meta?.provenance;
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const model = (v: unknown): string => typeof v === "string" && v.length > 0 && v.length <= 200 ? v : "inconnu";
  const cost = (v: unknown): string => typeof v === "number" && Number.isFinite(v) && v >= 0 ? formatEstimatedUsd(v) : "inconnu";
  const usage = p.usage && typeof p.usage === "object" ? p.usage as Record<string, unknown> : {};
  const tokens = (v: unknown): string => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : "inconnu";
  return <details className="reply-provenance">
    <summary>Modèle et coût de cette réponse</summary>
    <p>Choisi : {model(p.chosenModel)} · Envoyé : {model(p.sentModel)} · Retourné : {model(p.returnedModel)}</p>
    <p>Source : {model(p.source)} · Jetons d’entrée : {tokens(usage.input_tokens)} · Sortie : {tokens(usage.output_tokens)}</p>
    <p>Coût facturé mesuré : {cost(p.measuredCostUsd)} · Estimation du logiciel fournisseur : {cost(p.providerEstimatedUsd)} (ne vaut pas facture).</p>
  </details>;
}
