import type { ReplyProvenance } from "./types.ts";

const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const amount = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** Champs autorisés du fournisseur ; aucun coût SDK ne devient une facture. */
export function claudeProvenance(value: unknown): Partial<ReplyProvenance> {
  const event = record(value);
  if (event.type === "assistant") {
    const model = record(event.message).model;
    return typeof model === "string" && /^[a-zA-Z0-9._:-]{1,200}$/.test(model)
      ? { returnedModel: model, source: "claude-cli" } : {};
  }
  if (event.type !== "result") return {};
  const usage: Record<string, number> = {};
  const raw = record(event.usage);
  for (const key of ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]) {
    const n = amount(raw[key]);
    if (n !== null && Number.isSafeInteger(n)) usage[key] = n;
  }
  // https://code.claude.com/docs/en/agent-sdk/cost-tracking : estimation locale du SDK.
  return { source: "claude-cli", usage: Object.keys(usage).length ? usage : null, providerEstimatedUsd: amount(event.total_cost_usd) };
}
