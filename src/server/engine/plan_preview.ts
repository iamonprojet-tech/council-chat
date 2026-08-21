const PLAN_MARKER = "📋 **Plan**";
const WAIT_MARKER = "⏸️";

/** Extrait le plan consolidé du message Moteur, sans le bruit de progression. */
export function extractEnginePlanPreview(content: string): string | null {
  const start = content.indexOf(PLAN_MARKER);
  if (start < 0) return null;
  const afterMarker = content.slice(start + PLAN_MARKER.length).replace(/^\s*:\s*/, "").trim();
  const wait = afterMarker.indexOf(WAIT_MARKER);
  const plan = (wait >= 0 ? afterMarker.slice(0, wait) : afterMarker).trim();
  return plan.length > 0 ? plan.slice(0, 20_000) : null;
}
