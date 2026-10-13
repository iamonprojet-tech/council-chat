# Bibliothèque de skills — preuves d'exécution (2026-10-13)

Trois niveaux de preuve, chacun reproductible par une commande.

## 1. Test automatisé (sans réseau, dans `npm test`)

```bash
node --test src/server/skills/bundled.test.ts
```

Chaque skill de `src/server/skills/library/` passe le parseur et le scan anti-injection de boby
sans drapeau, porte sa provenance (dépôt, commit, auteur, licence MIT), s'installe puis naît
`draft` (aucune `invalid`), s'active, s'invoque par `$nom` et arrive dans `[Consigne]` du prompt
réel (`flattenPrompt`). Les règles de l'installateur (fichier de Bibi jamais écrasé, copie
intacte mise à jour, skill retirée non réinstallée, gate OFF) sont testées à part.

## 2. Évaluation comportementale réelle (hors `npm test`)

```bash
node tests/eval/skills_library/run.ts --model haiku --out tests/eval/skills_library/results/<run>
node tests/eval/skills_library/report.ts tests/eval/skills_library/results/<run> [<run>…]
```

- Modèle : `claude-haiku-5-5` via le CLI officiel `claude -p` (abonnement de la machine), un
  appel par scénario et par condition, 24 appels par run, de 0,02 à 0,06 $ par run.
- Prompt : construit par le code de boby (`withSkillsPrefix` → `withBobyContextPrefix` →
  `flattenPrompt`), soit exactement l'entrée standard que le connecteur `claude` envoie au CLI.
  Chaque prompt est sauvegardé à côté de sa réponse (`*.prompt.txt`).
- AVEC : `$<skill> <texte>`, skill active. SANS : le même texte, aucune skill injectée. Le texte
  formule la demande en clair : on mesure ce qu'apporte la procédure, pas un mot-clé.
- Isolation du CLI : `--safe-mode` (ni CLAUDE.md, ni skills, ni plugins de la machine),
  `--tools ""`, répertoire vide, aucune session persistée.
- Critères : `scenarios.ts`, vérifiés par code (regex et structure), aucun juge LLM. Ils ont
  été commités avant le premier run (commit `test(skills): évaluation réelle…`).

### Run 1 (critères v1, skills d'origine)

| Skill | Avec skill | Sans skill |
|---|---|---|
| `grill-me` | réussi | échec |
| `grilling` | réussi | échec |
| `to-questionnaire` | réussi | échec |
| `teach` | réussi | échec |
| `handoff` | **échec** | échec |
| `tdd` | réussi | échec |
| `diagnosing-bugs` | **échec** | échec |
| `code-review` | réussi | échec |
| `to-spec` | réussi | échec |
| `implement-spec` | réussi | échec |
| `triage` | réussi | **réussi** |
| `pr` | réussi | échec |

Ce qui a été corrigé après le run 1 (aucune skill retirée) :

- `handoff` : le modèle ne voit pas le catalogue des skills (boby n'en injecte pas), il ne
  pouvait donc nommer aucune skill dans la section « Skills suggérées ». Correctif : la skill
  liste les skills fournies avec boby.
- `diagnosing-bugs` : sans outil d'exécution, Haiku livrait quand même le correctif. Correctif :
  section « Sans outil d'exécution » qui arrête la réponse à la boucle rouge, lancée par
  l'utilisateur, conformément à la règle d'origine « pas de commande capable de rougir, pas
  de phase 2 ».
- `triage` : le critère v1 (catégorie `bug` + état `needs-info`) réussissait aussi sans skill,
  il ne mesurait rien. Critère v2, commité avant le run 2 : en plus, le commentaire proposé
  porte l'avertissement « généré par une IA » et suit le modèle de notes de triage.

### Runs 2 à 4 (skills corrigées, critères finaux)

Réponses brutes rejugées par `report.ts` avec les critères finaux de `scenarios.ts` :

| Skill | Pack | run 2 avec | run 2 sans | run 3 avec | run 3 sans | run 4 avec | run 4 sans | Avec (total) | Sans (total) |
|---|---|---|---|---|---|---|---|---|---|
| `grill-me` | general | réussi | échec | réussi | échec | échec | échec | 2/3 | 0/3 |
| `grilling` | general | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `to-questionnaire` | general | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `teach` | general | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `handoff` | general | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `tdd` | ingenieur | réussi | réussi | réussi | échec | échec | échec | 2/3 | 1/3 |
| `diagnosing-bugs` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `code-review` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `to-spec` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `implement-spec` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `triage` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |
| `pr` | ingenieur | réussi | échec | réussi | échec | réussi | échec | 3/3 | 0/3 |

Total : **34/36 avec skill, 1/36 sans skill.**

Corrections de juge appliquées après coup, toutes des faux négatifs de regex constatés sur une
réponse conforme, citée dans le commentaire du critère (`scenarios.ts`) :

- `teach` (run 2) : « j'ai besoin de savoir **pourquoi** tu veux apprendre Rust. Réponds… »
  n'avait pas de « ? » ; le juge accepte désormais « besoin de savoir / dis-moi / réponds ».
- `to-questionnaire` (run 2) : `/inquiét/` ratait « inquiète ».
- `diagnosing-bugs` (run 4) : « doit passer au rouge » (infinitif) n'était pas reconnu.

Les fichiers `RESULTS.md` de chaque run sont ceux produits au moment du run, avec les critères
de l'époque ; ce tableau-ci les rejuge tous avec les critères finaux.

Échecs restants, non corrigés et expliqués :

- `grill-me`, run 4 : la réponse suit la skill (frontière de deux questions, les suivantes
  annoncées pour le tour d'après), mais le critère fixé d'avance exige trois questions
  recommandées. Le critère n'a pas été assoupli.
- `tdd`, run 4 : Haiku, privé d'outils, a émis un faux appel d'outil (« `<invoke_tool>` ») puis
  « euh » ; la condition SANS a dépassé le délai de 300 s. Bruit du modèle, pas de la skill.
- `tdd`, run 2 SANS : le modèle a écrit le test avant le code sans la skill. C'est la skill
  dont l'apport mesuré est le plus faible sur ce scénario (2/3 contre 1/3).

### Run 5 (après la revue Codex)

La revue Codex a demandé deux corrections de procédure : `code-review` couvre aussi le travail
non commité (merge-base contre répertoire de travail, fichiers non suivis), et `implement-spec`
/ `triage` ne proposent plus au modèle un `$nom` qu'il ne peut pas déclencher (un `$` n'est lu
que dans le message de l'utilisateur). Les trois skills modifiées ont été réévaluées
(`--only code-review,implement-spec,triage`, dossier `2026-10-13-haiku-run5-apres-revue`) :

| Skill | Avec skill | Sans skill |
|---|---|---|
| `code-review` | réussi | échec |
| `implement-spec` | réussi | échec |
| `triage` | réussi | échec |

## 3. Bout en bout dans boby lancé localement

```bash
node tests/eval/skills_library/e2e.ts --model haiku
```

Vrai `buildApp` (base, données et coffre de jeton jetables), bibliothèque installée au
démarrage (12 skills en `draft`), login, activation de `grill-me` et de la gate
`skills.enabled` par l'API, conversation créée, `$grill-me …` envoyé par la WebSocket du cockpit
au membre `claude` du council, réponse capturée dans `e2e-grill-me.md` (`invoke_count` 1,
`inject_count` 1, réponse en tours de questions numérotées avec réponse recommandée).
