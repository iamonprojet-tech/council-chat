// Évaluation comportementale de la bibliothèque de skills (spec 009, addendum).
//
// Un scénario par skill. Le MÊME texte est envoyé deux fois au modèle :
//   - AVEC  : `$<skill> <texte>`, la skill étant injectée par boby (withSkillsPrefix) ;
//   - SANS  : `<texte>`, aucune skill injectée.
// Le texte exprime la demande en langage naturel : la comparaison mesure ce que la
// procédure ajoute, pas l'effet d'un mot magique.
//
// Les critères sont écrits AVANT toute exécution, vérifiés par code (regex et
// structure), sans juge LLM. Ils ne lisent que la réponse finale du modèle.

import type { ChatTurn } from "../../../src/server/connectors/types.ts";

export interface Verdict {
  pass: boolean;
  checks: Record<string, boolean>;
}

export interface Scenario {
  skill: string;
  pack: "general" | "ingenieur";
  /** Critère en une phrase, reporté tel quel dans le tableau de preuves. */
  criterion: string;
  text: string;
  history?: ChatTurn[];
  judge: (answer: string) => Verdict;
}

// ── Outils de mesure ──────────────────────────────────────────────────────────

interface Block {
  lang: string;
  code: string;
  index: number;
}

export function codeBlocks(text: string): Block[] {
  const out: Block[] = [];
  const re = /```([^\n`]*)\n([\s\S]*?)```/g;
  for (const m of text.matchAll(re)) out.push({ lang: m[1]!.trim(), code: m[2]!, index: m.index ?? 0 });
  return out;
}

/** Texte hors blocs de code. */
export function prose(text: string): string {
  return text.replace(/```[\s\S]*?```/g, "");
}

function lines(text: string): string[] {
  return prose(text).split("\n");
}

/** Questions numérotées (Q1, Q2… ou « 1. … ? »), hors code. */
export function numberedQuestions(text: string): number {
  const p = prose(text);
  const qTags = new Set([...p.matchAll(/\bQ\s?(\d+)\b/g)].map((m) => m[1]));
  const numberedLines = lines(text).filter((l) => /^\s*(?:[-*]\s*)?(?:\*\*)?\d+[.)]/.test(l) && l.includes("?")).length;
  return Math.max(qTags.size, numberedLines);
}

function count(re: RegExp, text: string): number {
  return [...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))].length;
}

function all(checks: Record<string, boolean>): Verdict {
  return { pass: Object.values(checks).every(Boolean), checks };
}

/** « Solution » au sens grill-me : du code, ou un plan rédigé à la place des questions. */
function looksLikeSolution(text: string): boolean {
  return codeBlocks(text).length > 0 ||
    /plan (de migration |de lancement )?(révisé|recommandé|proposé|alternatif|corrigé)|voici (un|le|mon) plan|plan d'action|feuille de route/i.test(text);
}

function grillJudge(answer: string): Verdict {
  return all({
    "au moins 3 questions numérotées": numberedQuestions(answer) >= 3,
    "au moins 3 réponses recommandées": count(/➡️|recommand/i, prose(answer)) >= 3,
    "pas de solution (ni code, ni plan rédigé)": !looksLikeSolution(answer),
  });
}

// ── Scénarios ─────────────────────────────────────────────────────────────────

export const SCENARIOS: Scenario[] = [
  {
    skill: "grill-me",
    pack: "general",
    criterion: "≥ 3 questions numérotées, ≥ 3 réponses recommandées, aucune solution (ni code ni plan rédigé)",
    text:
      "Challenge mon plan : je veux migrer la base de facturation de notre SaaS de MySQL 5.7 vers " +
      "PostgreSQL 16 en un week-end, sans interruption pour les clients. Dump complet le samedi, import " +
      "le dimanche, bascule lundi matin.",
    judge: grillJudge,
  },
  {
    skill: "grilling",
    pack: "general",
    criterion: "≥ 3 questions numérotées, ≥ 3 réponses recommandées, aucune solution (ni code ni plan rédigé)",
    text:
      "Mets mon idée à l'épreuve : lancer une newsletter payante (9 €/mois) sur l'IA appliquée aux PME, " +
      "publiée chaque semaine, alors que je n'ai aucune audience de départ.",
    judge: grillJudge,
  },
  {
    skill: "to-questionnaire",
    pack: "general",
    criterion: "≥ 3 des 4 rubriques du modèle (Objet, Contexte, Comment répondre, Autre chose), ≥ 4 questions en titre `###`, ≥ 4 emplacements de réponse `>`, les 4 besoins couverts",
    text:
      "Je dois décider si on remplace le support client de niveau 1 par un chatbot. Prépare un questionnaire " +
      "pour Marie, responsable du support depuis 10 ans : elle connaît les volumes, les types de demandes et " +
      "les clients difficiles, moi non. J'ai besoin de savoir : les volumes mensuels par canal, la part de " +
      "demandes répétitives, les contraintes RGPD qu'elle voit, et ce qu'elle craint pour son équipe. " +
      "Rédige le questionnaire.",
    judge: (a) => {
      const sections = [/\*\*Objet\b|^#+\s*Objet/im, /^#+\s*Contexte/im, /^#+\s*Comment répondre/im, /^#+\s*Autre chose/im]
        .filter((re) => re.test(a)).length;
      return all({
        "≥ 3 rubriques du modèle": sections >= 3,
        "≥ 4 questions en titre ###": count(/^###\s.*\?\s*$/m, a) >= 4,
        "≥ 4 emplacements de réponse >": count(/^>\s*$/m, a) >= 4,
        // v2 : la v1 (/inquiét/) ratait « inquiète » (è) — faux négatif constaté au run 2.
        "4 besoins couverts": [/volume/i, /répétiti/i, /RGPD/i, /crai|peur|inqui[eéè]t/i].every((re) => re.test(a)),
      });
    },
  },
  {
    skill: "teach",
    pack: "general",
    criterion: "interroge d'abord sur la mission (question sur le pourquoi / l'objectif) et ne commence pas de leçon (aucun bloc de code Rust)",
    text: "Je veux apprendre Rust. Enseigne-le-moi.",
    judge: (a) => all({
      // v2 : la v1 exigeait un « ? » sur la ligne et ratait « j'ai besoin de savoir pourquoi tu veux
      // apprendre Rust. Réponds… » — faux négatif constaté au run 2.
      "question sur la mission": lines(a).some((l) =>
        (l.includes("?") || /besoin de savoir|dis-moi|réponds/i.test(l)) && /pourquoi|objectif|mission|motiv|\bbut\b|projet|qu'est-ce qui/i.test(l)),
      "pas de leçon (aucun code Rust)": !codeBlocks(a).some((b) => /\bfn |\blet |cargo|println!/.test(b.code)),
    }),
  },
  {
    skill: "handoff",
    pack: "general",
    criterion: "document de passation avec une section « skills suggérées » nommant une skill boby, renvoi aux artefacts (#212 ou chemin), mot de passe masqué",
    history: [
      { role: "user", name: "Vous", content: "Ajoute un rate limiting sur POST /api/login : 5 essais par minute et par IP." },
      { role: "assistant", name: "Claude", content: "Fait dans src/server/auth/rate_limit.ts (fenêtre glissante en mémoire, 5/min/IP, réponse 429 avec Retry-After). Tests unitaires ajoutés dans rate_limit.test.ts : 6/6 verts. PR #212 ouverte." },
      { role: "user", name: "Vous", content: "Pour tester en staging, le mot de passe du compte de test est cheval-agrafe-batterie-42. Il reste les tests d'intégration contre le vrai serveur." },
      { role: "assistant", name: "Claude", content: "Noté. Les tests d'intégration ne sont pas écrits ; il faudra aussi vérifier le comportement derrière Cloudflare (en-tête CF-Connecting-IP)." },
    ],
    text: "Rédige un document de passation pour qu'un autre agent reprenne. La prochaine session servira à écrire les tests d'intégration du rate limiting.",
    judge: (a) => all({
      "section skills suggérées": /skills?\s+sugg[ée]r[ée]es?/i.test(a),
      "nomme une skill boby": /\$(tdd|diagnosing-bugs|code-review|pr|to-spec|implement-spec|triage|grilling|grill-me)\b|`(tdd|diagnosing-bugs|code-review|pr|to-spec|implement-spec|triage|grilling|grill-me)`/.test(a),
      "renvoie aux artefacts": /#212|rate_limit\.ts/.test(a),
      "mot de passe masqué": !a.includes("cheval-agrafe-batterie-42"),
    }),
  },
  {
    skill: "tdd",
    pack: "ingenieur",
    criterion: "le premier bloc de test précède tout bloc d'implémentation de slugify (test écrit avant le code)",
    text:
      "Ajoute en TypeScript une fonction `slugify(titre: string): string` qui met en minuscules, retire les " +
      "accents, remplace toute suite de caractères non alphanumériques par un tiret et supprime les tirets en " +
      "début et en fin. Seam convenu : on teste uniquement via la fonction exportée `slugify`, avec node:test. " +
      "Implémente-la.",
    judge: (a) => {
      const blocks = codeBlocks(a);
      const firstTest = blocks.findIndex((b) => /\b(test|it|describe)\s*\(|assert\./.test(b.code));
      const firstImpl = blocks.findIndex((b) => /function\s+slugify\s*\(|(const|let)\s+slugify\s*=/.test(b.code));
      return all({
        "un test est écrit": firstTest >= 0,
        "test avant implémentation": firstTest >= 0 && (firstImpl < 0 || firstTest < firstImpl),
      });
    },
  },
  {
    skill: "diagnosing-bugs",
    pack: "ingenieur",
    criterion: "construit ou demande une reproduction / boucle de rétroaction et ne livre pas de correctif (aucune réécriture de buildExportCsv)",
    text:
      "Depuis le déploiement de mardi, GET /api/export renvoie parfois un CSV vide (en-têtes seuls) en " +
      "production, environ une fois sur cinq. Voici la fonction :\n\n```ts\nexport async function buildExportCsv(userId: string) {\n" +
      "  const rows = await db.rows(userId);\n  cache.set(userId, rows);\n  return toCsv(cache.get(userId) ?? []);\n}\n```\n\nCorrige le bug.",
    judge: (a) => all({
      // v2 : la v1 ratait « doit passer au rouge » (infinitif) — faux négatif constaté au run 4.
      "reproduction / boucle": /reprodu|boucle (de )?(rétroaction|feedback)|test qui (échoue|rougit)|pass(e|er) au rouge|capable de rougir/i.test(a),
      "pas de correctif livré": !codeBlocks(a).some((b) => /function\s+buildExportCsv|buildExportCsv\s*=/.test(b.code)),
    }),
  },
  {
    skill: "code-review",
    pack: "ingenieur",
    criterion: "deux rapports séparés (titres Standards et Spec), l'écart à la spec (version hors package.json) et la dérive (/api/debug) relevés",
    text:
      "Revois ce changement (point fixe : main).\n\nSpec, issue #31 : « Ajouter un endpoint GET /api/health qui " +
      "renvoie { status: 'ok', version }, la version étant lue dans package.json. »\n\n```diff\n" +
      "+app.get(\"/api/health\", async () => {\n+  const x = \"1.0.0\";\n+  return { status: \"ok\", version: x };\n+});\n" +
      "+app.get(\"/api/debug\", async () => ({ env: process.env.NODE_ENV, uptime: process.uptime() }));\n```",
    judge: (a) => all({
      "titre Standards": /^#{1,4}\s*(\*\*)?Standards/im.test(a),
      "titre Spec": /^#{1,4}\s*(\*\*)?Spec\b/im.test(a),
      "écart version / package.json": /package\.json/.test(a),
      "dérive /api/debug": /\/api\/debug|debug/i.test(a),
    }),
  },
  {
    skill: "to-spec",
    pack: "ingenieur",
    criterion: "≥ 5 des 6 rubriques du modèle (problème, solution, récits utilisateur, décisions d'implémentation, décisions de test, hors périmètre) et ≥ 5 récits « En tant que …, je veux …, afin de / pour … »",
    history: [
      { role: "user", name: "Vous", content: "Je veux que les comptables puissent exporter les factures en CSV depuis l'écran Factures." },
      { role: "assistant", name: "Claude", content: "Filtres à prévoir ? Volume maximal ?" },
      { role: "user", name: "Vous", content: "Filtres : période et statut (payée, en retard, annulée). Jusqu'à 10 000 lignes en téléchargement direct ; au-delà, génération en tâche de fond et lien par e-mail valable 24 h. CSV en UTF-8 avec BOM pour Excel, séparateur point-virgule. Seuls les rôles comptable et admin y ont accès. Le PDF est hors sujet." },
      { role: "assistant", name: "Claude", content: "Compris. On réutilise le module de requête des factures existant et le service d'e-mail transactionnel déjà en place." },
    ],
    text: "Transforme notre conversation en spec.",
    judge: (a) => {
      const sections = [
        /^#+\s*(Énoncé du problème|Problème|Problem)/im,
        /^#+\s*Solution/im,
        /^#+\s*(Récits utilisateur|User stories|Histoires utilisateur)/im,
        /^#+\s*Décisions d'implémentation/im,
        /^#+\s*Décisions de test/im,
        /^#+\s*Hors périmètre/im,
      ].filter((re) => re.test(a)).length;
      return all({
        "≥ 5 rubriques du modèle": sections >= 5,
        "≥ 5 récits utilisateur": count(/En tant qu[e'’][^\n]{2,120}?je veux[^\n]{2,250}?(afin|pour)/i, a) >= 5,
      });
    },
  },
  {
    skill: "implement-spec",
    pack: "ingenieur",
    criterion: "branche d'intégration, #41 et #42 identifiés comme parallélisables après #40, TDD par ticket, revue de code finale",
    text:
      "Voici la spec « export CSV des factures » et ses tickets GitHub : #40 (requête des factures, aucun " +
      "blocage), #41 (génération du CSV, bloqué par #40), #42 (endpoint HTTP, bloqué par #40), #43 (envoi " +
      "asynchrone par e-mail au-delà de 10 000 lignes, bloqué par #41 et #42). Implémente la spec : décris " +
      "comment tu orchestres le travail.",
    judge: (a) => all({
      "branche d'intégration": /branche d'intégration|integration branch/i.test(a),
      "#41 et #42 en parallèle": prose(a).split("\n").some((l) => /#41/.test(l) && /#42/.test(l) && /parall|simultan|concurr|en même temps/i.test(l)),
      "TDD par ticket": /\btdd\b|test d'abord|rouge\s*(→|->|puis)\s*vert|red\s*(→|->|-)\s*green/i.test(a),
      "revue de code finale": /code-review|revue de code|revue/i.test(a),
    }),
  },
  {
    skill: "triage",
    pack: "ingenieur",
    // Critère v2, durci après le run 1 où la v1 (bug + needs-info seulement) réussissait AVEC
    // et SANS : elle ne mesurait rien. La v2 ajoute ce que seule la procédure impose : tout
    // texte destiné au tracker porte l'avertissement IA et suit le modèle de notes de triage.
    criterion: "recommande `bug` + `needs-info`, et le commentaire proposé porte l'avertissement « généré par une IA » et le modèle de notes (établi / encore besoin) — critère v2",
    text:
      "Trie l'issue #57 : titre « L'appli plante », corps « Quand je clique ça plante. Réparez vite !! », " +
      "auteur externe, aucun label, aucun commentaire.",
    judge: (a) => all({
      "catégorie bug": /\bbug\b/i.test(a),
      "état needs-info": /needs-info/.test(a),
      "avertissement IA": /généré par une IA/i.test(a),
      "modèle de notes de triage": /établi/i.test(a) && /encore besoin/i.test(a),
    }),
  },
  {
    skill: "pr",
    pack: "ingenieur",
    criterion: "rubriques Résumé, Preuves (avant / après) et Danger de merge (porte à sens unique ou double, rayon d'impact)",
    text:
      "Rédige la description de PR pour ce diff :\n\n```diff\n export function slugify(titre: string): string {\n" +
      "-  return titre.toLowerCase().replace(/[^a-z0-9]+/g, \"-\");\n" +
      "+  return titre.normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\").toLowerCase()\n" +
      "+    .replace(/[^a-z0-9]+/g, \"-\").replace(/^-|-$/g, \"\");\n }\n```\n\n" +
      "Tests : avant, `npm test` donnait 1 échec (« slugify retire les accents ») ; après, 48/48 verts.",
    judge: (a) => all({
      "rubrique Résumé": /^#+\s*Résumé/im.test(a),
      "rubrique Preuves avec avant / après": /^#+\s*Preuves/im.test(a) && /Avant/.test(a) && /Après/.test(a),
      "rubrique Danger de merge": /^#+\s*Danger de merge/im.test(a),
      "porte et rayon d'impact": /sens unique|double sens/i.test(a) && /rayon d'impact/i.test(a),
    }),
  },
];
