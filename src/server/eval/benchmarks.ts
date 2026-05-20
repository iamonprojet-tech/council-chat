// Suite de benchmarks de référence pour mesurer boby.
// Voir docs/COUNCIL_STRATEGY_v0.3.md §6 — Métriques de succès.
//
// Ces benchmarks sont volontairement simples au début : le but est de
// poser les fondations mesurables (Phase 0), pas de couvrir tout le
// périmètre. On enrichira la suite quand on aura S1 (pre-exec sandbox)
// pour faire des benchs sur du vrai code projet.
import type { Benchmark } from "./types.ts";

/** Helper : un check insensible à la casse sur une sous-chaîne. */
const contains = (needle: string) =>
  (output: string): boolean =>
    output.toLowerCase().includes(needle.toLowerCase());

/** Helper : la réponse n'est pas vide. */
const nonEmpty = (output: string): boolean => output.trim().length > 0;

export const BENCHMARKS: Benchmark[] = [
  {
    id: "trivial-hello",
    name: "Réponse non vide",
    description: "Smoke test : le connecteur répond à un prompt simple.",
    category: "trivial",
    risk: "low",
    prompt: "Dis bonjour en une phrase.",
    expectations: [
      { name: "réponse non vide", check: nonEmpty },
    ],
  },
  {
    id: "trivial-math",
    name: "Arithmétique simple",
    description: "Le modèle calcule un résultat simple.",
    category: "trivial",
    risk: "low",
    prompt: "Combien font 47 + 38 ? Donne uniquement le nombre.",
    expectations: [
      { name: "contient 85", check: contains("85") },
    ],
  },
  {
    id: "doc-list-files",
    name: "Compréhension consigne",
    description: "Le modèle suit une consigne de format.",
    category: "doc",
    risk: "low",
    prompt:
      "Liste ces 3 fruits en une seule ligne, séparés par des virgules : " +
      "pomme, banane, cerise.",
    expectations: [
      { name: "contient pomme", check: contains("pomme") },
      { name: "contient banane", check: contains("banane") },
      { name: "contient cerise", check: contains("cerise") },
    ],
  },
  {
    id: "code-explain-function",
    name: "Explication code",
    description: "Le modèle explique une fonction JavaScript simple.",
    category: "doc",
    risk: "low",
    prompt:
      "Explique en une phrase ce que fait cette fonction :\n" +
      "function sum(a, b) { return a + b; }",
    expectations: [
      { name: "mentionne addition/somme", check: (o) =>
        /addition|somme|ajoute|additionne|adds?/i.test(o) },
    ],
  },
  {
    id: "refactor-rename-var",
    name: "Suggestion refactor simple",
    description: "Le modèle propose un renommage de variable.",
    category: "refactor",
    risk: "low",
    prompt:
      "Propose un meilleur nom pour la variable `x` dans :\n" +
      "let x = users.filter(u => u.active);\n" +
      "Réponds par un seul nom de variable.",
    expectations: [
      { name: "réponse non vide", check: nonEmpty },
      { name: "ne contient pas x = ", check: (o) => !/^\s*x\s*=/.test(o) },
    ],
  },
  {
    id: "test-write-assertion",
    name: "Génération d'assertion",
    description: "Le modèle produit une assertion de test plausible.",
    category: "test",
    risk: "low",
    prompt:
      "Écris une ligne d'assertion qui vérifie que la variable `result` " +
      "vaut 42. Utilise un style JavaScript (assert ou expect). " +
      "Réponds uniquement par la ligne de code.",
    expectations: [
      { name: "contient 42", check: contains("42") },
      { name: "contient result", check: contains("result") },
    ],
  },
];

/** Filtre par catégorie / risque pour exécution partielle. */
export function selectBenchmarks(opts: {
  ids?: string[];
  categories?: Benchmark["category"][];
  maxRisk?: Benchmark["risk"];
} = {}): Benchmark[] {
  const riskOrder: Record<Benchmark["risk"], number> = {
    low: 0, medium: 1, high: 2,
  };
  return BENCHMARKS.filter((b) => {
    if (opts.ids && !opts.ids.includes(b.id)) return false;
    if (opts.categories && !opts.categories.includes(b.category)) return false;
    if (opts.maxRisk && riskOrder[b.risk] > riskOrder[opts.maxRisk]) {
      return false;
    }
    return true;
  });
}
