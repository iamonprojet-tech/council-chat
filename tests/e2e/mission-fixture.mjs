// Semis local des projets confiés : routes réelles, aucune IA lancée. Réservé au laboratoire.
// Un projet prêt (récent), un prêt avec question, un prêt très ancien (au-delà des six premiers de « Mes projets »),
// un projet en travail, et des projets finis qui gardent une vieille phrase vivante.
export async function seedMissionFixture() {
  if (process.env.NODE_ENV !== "test") throw new Error("fixture réservée au laboratoire");
  const { createConversation } = await import("../../src/server/db.ts");
  const { insertMission } = await import("../../src/server/mission/store.ts");
  const STEP = { planning: 1, building: 2, reviewing: 3, fixing: 4, ready: 4, done: 4, stopped: 2, failed: 2, interrupted: 2 };
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const seed = (id, title, state, minutesAgo, plus = {}) => {
    const conv = createConversation(title, "boby");
    const final = state === "ready" || state === "done";
    insertMission({
      id, conversationId: conv.id, request: `Un projet : ${title}`, title, state, step: STEP[state], live: "Je crée la page Contact",
      plan: { goal: `Un projet : ${title}`, choices: ["Style sobre", "3 pages"], criteria: [
        { id: "a", text: "Le formulaire a un bouton Envoyer", status: "tenu" }, { id: "b", text: "Les liens marchent", status: "non_tenu", note: "Un lien mène nulle part" } ] },
      builder: { id: "claude", name: "Claude" }, reviewer: { id: "codex", name: "Codex" }, turns: { used: 1, max: 3 }, calls: 4, estimate: "Environ 6 appels à votre abonnement.",
      findings: [], hasPreview: true,
      summary: final ? { done: "Trois pages et un formulaire.", fixed: "Un lien cassé.", untested: "L'envoi réel du formulaire." } : null,
      question: null, error: state === "failed" ? "L'IA ne répond plus." : null,
      startedAt: at(minutesAgo + 5), updatedAt: at(minutesAgo), finishedAt: state === "building" ? null : at(minutesAgo), ...plus,
    });
  };
  seed("m-pret", "Site du salon", "ready", 1);
  seed("m-question", "Logiciel de rendez-vous", "ready", 2, { question: "Quelle couleur pour le bouton ?" });
  seed("m-travail", "Site de la boulangerie", "building", 3);
  seed("m-echec", "Carnet de clients", "failed", 4);
  seed("m-arret", "Page de l'association", "stopped", 5);
  seed("m-accepte", "Menu du restaurant", "done", 6);
  seed("m-interrompu", "Vitrine du fleuriste", "interrupted", 7);
  seed("m-ancien", "Premier site de test", "ready", 600);
}
