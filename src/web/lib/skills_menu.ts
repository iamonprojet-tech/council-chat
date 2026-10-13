// Spec 009 — Menu `$` du composer : détection, filtrage, insertion. Logique pure,
// testée hors DOM (Composer.tsx ne fait que brancher).

export interface SkillMenuSkill {
  name: string;
  description: string;
  status: string;
  user_invocable: boolean;
}

/**
 * Terme de recherche si le curseur suit un `$` de début de mot (`$`, `$dep`),
 * sinon null. `prix$` ou `a$b` n'ouvrent rien : même frontière que le serveur.
 */
export function detectSkillMenu(textBeforeCursor: string): string | null {
  const m = /(?:^|\s)\$([a-z0-9-]*)$/i.exec(textBeforeCursor);
  return m ? m[1]!.toLowerCase() : null;
}

/** Skills proposées : `active` ou `stale` ET invocables, triées par nom. */
export function eligibleSkills<T extends SkillMenuSkill>(skills: readonly T[]): T[] {
  return skills
    .filter((s) => (s.status === "active" || s.status === "stale") && s.user_invocable)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function filterSkillSuggestions<T extends SkillMenuSkill>(skills: readonly T[], search: string): T[] {
  const q = search.toLowerCase();
  return skills.filter((s) => s.name.startsWith(q));
}

/** Remplace le `$terme` en cours de saisie par `$nom ` et renvoie le nouveau texte. */
export function insertSkillToken(text: string, cursor: number, name: string): { text: string; cursor: number } {
  const before = text.slice(0, cursor);
  const after = text.slice(cursor);
  const start = before.lastIndexOf("$");
  const head = start >= 0 ? before.slice(0, start) : before;
  const token = `$${name} `;
  return { text: `${head}${token}${after}`, cursor: head.length + token.length };
}
