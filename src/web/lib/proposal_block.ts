// Le bloc ```workflow qu'une IA écrit pour proposer une action est du code destiné à boby.
// La discussion ne le montre pas : la demande d'accord l'affiche en clair. Affichage seulement,
// le texte enregistré reste intact (c'est lui que le serveur lit et dont il prend l'empreinte).

const EXPLICIT = /```(?:workflow|json\s+workflow)\s*\n[\s\S]*?\n```/gi;
/** Même règle que le serveur (workflows/proposal.ts) : le DERNIER bloc workflow ou json est la proposition. */
const ANY = /```(?:workflow|json(?:\s+workflow)?)\s*\n[\s\S]*?\n```/gi;
/** Bloc encore en cours d'écriture, pendant que la réponse arrive. */
const UNFINISHED = /```(?:workflow|json\s+workflow)\s*\n[\s\S]*$/i;

/** `proposed` : le serveur a tiré une demande d'accord de ce message. */
export function hideProposalBlock(content: string, proposed: boolean): string {
  let out = content;
  if (proposed) {
    const last = [...content.matchAll(ANY)].at(-1);
    if (last?.index !== undefined) out = content.slice(0, last.index) + content.slice(last.index + last[0].length);
  }
  return out.replace(EXPLICIT, "").replace(UNFINISHED, "").trimEnd();
}

/** Proposition écartée par le serveur (`meta.workflow_skipped`) : dite en clair, puisque le bloc est masqué. */
export function skippedProposalNote(skipped: unknown): string | null {
  if (skipped === "twin") return "Même action que celle déjà proposée dans ce tour : une seule demande d'accord.";
  if (skipped === "invalid") return "Cette IA a proposé une action que boby ne peut pas lancer (outil inconnu ou indisponible).";
  return null;
}
