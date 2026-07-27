const MAX_PARTICIPANTS_PER_TURN = 16;

/**
 * Normalise la liste reçue du client avant toute résolution de connecteur.
 * La déduplication évite de facturer/appeler plusieurs fois le même modèle,
 * et la borne empêche un payload authentifié anormal de créer un fan-out
 * non maîtrisé.
 */
export function normalizeParticipantIds(
  ids: readonly unknown[],
  max = MAX_PARTICIPANTS_PER_TURN,
): string[] {
  const limit = Number.isSafeInteger(max) && max > 0
    ? Math.min(max, MAX_PARTICIPANTS_PER_TURN)
    : MAX_PARTICIPANTS_PER_TURN;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}
