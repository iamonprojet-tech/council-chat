// Projets laissés par les essais et les audits : cachés par défaut, jamais supprimés.
// Mêmes motifs que scripts/ranger-restes-de-tests.mjs.
const SURS = String.raw`^test-memory|^inject-proj|^Eval run|à la racine|VERIF_LIVE|_E2E|DEMO\.md|^PR\d+[ -]|^PostMerge|smoke|^FooDup$|^AUDIT-[0-9a-f-]{36}$|^Qualification production |\(self-audit\)$|^Engine — (Test de bout en bout|MISSION PROJET DE TEST)`;

/** Accueil : seulement ce qui est sûrement un reste d'essai (un projet réalisé par le moteur reste visible). */
export const isTestProjectName = (name: string | null | undefined): boolean => new RegExp(SURS, "i").test(name ?? "");

/** Travaux › Projets (avec bouton « Afficher les tests ») : tout projet créé par le moteur est classé « test ». */
export const isTestOrEngineProjectName = (name: string | null | undefined): boolean => new RegExp(`${SURS}|^Engine —`, "i").test(name ?? "");
