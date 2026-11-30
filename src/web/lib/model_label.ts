// Nom lisible d'un modèle à partir de son identifiant technique (« claude-opus-5-5 » → « Opus 5.5 »),
// pour l'en-tête d'une réponse. Aucune table : l'identifiant renvoyé par le fournisseur suffit.

const UPPER = new Set(["gpt", "glm"]);

export function modelLabel(id: unknown): string | null {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9.\-_]{1,60}$/i.test(id)) return null;
  const parts = id.replace(/^claude-/i, "").replace(/-\d{8}$/, "").split(/[-_]/).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    // « 5-5 » est un numéro de version : les chiffres seuls qui se suivent se joignent par un point.
    if (/^\d+$/.test(p) && out.length && /^\d+(\.\d+)*$/.test(out[out.length - 1])) out[out.length - 1] += `.${p}`;
    else out.push(UPPER.has(p.toLowerCase()) ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1));
  }
  return out.join(" ") || null;
}

/** Modèle d'une réponse : celui que le fournisseur dit avoir utilisé, sinon celui qu'on lui a envoyé. */
export function replyModel(meta: unknown): string | null {
  const p = (meta as { provenance?: { returnedModel?: unknown; sentModel?: unknown } } | null | undefined)?.provenance;
  return p && typeof p === "object" ? modelLabel(p.returnedModel) ?? modelLabel(p.sentModel) : null;
}
