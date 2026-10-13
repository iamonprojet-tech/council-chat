# 001 — Gate contradictoire Claude + Codex pour Discussion

- **Statut** : accepted
- **Auteurs** : Codex, contre-revue Claude
- **Date** : 2026-07-27
- **Lien PR** : [#171](https://github.com/iamonprojet-tech/council-chat/pull/171)
- **Supersedes** : aucun
- **Revue contradictoire** : `SPEC_ACCEPT` par Claude Code 2.1.220 après
  trois passes de revue le 2026-07-27

---

## Goal

Clore automatiquement chaque salon `discussion` auquel Claude et Codex
participent par un verdict contradictoire explicite, sans jamais afficher un
accord que les deux reviewers n'ont pas validé indépendamment.

## Non-goals

- Modifier les modes `boss`, `direct`, `boby`, `group`, `agentique` ou `projet`.
- Autoriser le gate à créer, approuver ou exécuter un workflow.
- Faire voter Kimi ou les autres participants dans cette première version.
- Modifier le parseur adversarial historique, qui n'est pas appelé par
  `discussion` ; son fail-open fera l'objet d'un correctif séparé.
- Déduire un accord à partir de mots-clés, d'une majorité ou d'un score de
  confiance.
- Garantir un anonymat cryptographique : les auteurs sont pseudonymisés et les
  mentions nettoyées, mais un modèle peut reconnaître son propre texte.
- Modifier `src/server/safety/`.

## Constraints

### Décision fail-closed

- Le gate est applicable uniquement si les participants **effectifs** de
  `runDiscussion` contiennent `claude` et `codex`.
- Si le gate n'est pas applicable, il ne lance aucun reviewer et n'affiche
  aucune carte.
- Le verdict global vaut `AGREE` uniquement si les deux ballots sont valides,
  `AGREE`, sans blocker.
- Un ballot `DISAGREE` produit `DISAGREE`, même si l'autre reviewer est
  indisponible : un blocker connu ne doit jamais être masqué.
- Une erreur, un timeout, une sortie non conforme ou un ballot manquant sans
  désaccord valide produit `UNRESOLVED`.
- Un ballot `AGREE` contenant au moins un blocker est traité comme
  `DISAGREE`.
- Aucune majorité et aucun fallback optimiste ne sont autorisés.

### Isolation des reviewers

- Baseline vérifiée sur le VPS le 2026-07-27 : Claude Code `2.1.220` et
  Codex CLI `0.145.0`. Leurs `--help` réels exposent respectivement
  `--safe-mode`, `--disable-slash-commands`, `--no-session-persistence`,
  `--permission-mode` avec la valeur `dontAsk`, puis `--disable`,
  `--ephemeral`, `--ignore-user-config` et `--ignore-rules`.
- Deux canaris réels ont complété cette vérification : Claude avec
  `--tools ""` a émis `tools: []`, `mcp_servers: []`,
  `slash_commands: []` puis `NO_TOOL_AVAILABLE`; Codex avec les features
  ci-dessous désactivées a émis uniquement des messages et
  `NO_SHELL_TOOL`, sans event outil. Ces preuves runtime priment sur
  l'absence de ces nouveaux flags dans le code historique du dépôt.
- Les deux appels partent en parallèle après la boucle de discussion via une
  interface `ReviewerRunner` injectable dans les tests.
- Ils ne passent ni par `runConnector`, ni par `flattenPrompt` : aucune mémoire
  projet, aucun RAG, aucun `BOBY_AGENT_CONTEXT`, aucune section Agency.
- Le prompt est transmis par stdin et le processus travaille dans un
  répertoire temporaire.
- Claude utilise exactement le profil `-p --output-format stream-json
  --verbose --safe-mode --disable-slash-commands --no-session-persistence
  --permission-mode dontAsk --tools "" --model opus --effort high`. Son event
  `system/init` doit contenir `tools: []`, `mcp_servers: []` et
  `slash_commands: []` à **chaque appel** ; sinon le ballot est invalide.
- Codex utilise exactement `exec --ignore-user-config --ignore-rules
  --ephemeral --disable shell_tool --disable unified_exec --disable code_mode
  --disable apps --disable browser_use --disable in_app_browser --disable
  computer_use --sandbox read-only --skip-git-repo-check -C <tmp> --json -`,
  avec `model=gpt-6-astra`, `model_reasoning_effort=high`, et désactive
  `shell_tool`, `unified_exec`, `code_mode`, `apps`, `browser_use`,
  `in_app_browser` et `computer_use`. Tout event JSONL d'exécution, tool call
  ou patch invalide le ballot.
- Les tableaux d'arguments sont construits par des fonctions pures et couverts
  par snapshots exacts. Un flag refusé ou un code de sortie non nul donne
  `UNRESOLVED`.
- Les environnements enfants utilisent l'allowlist de base `safeEnv()` sans
  profil fournisseur : aucune variable `ANTHROPIC_*`, `OPENAI_*` ni endpoint
  alternatif n'est transmise. `HOME` reste disponible uniquement pour
  l'authentification des abonnements ; `safe-mode` et `--ignore-user-config`
  neutralisent les personnalisations, puis les events runtime vérifient
  l'invariant sans outil.
- L'ordre de préparation est imposé : lecture sans effet de bord de l'état des
  breakers ; calcul des reviewers non `open` ; unique
  `assertWithinBudget(sum(estimateCallCostUsd(reviewer, "council")))` ; contrôle
  du signal ; puis `canCall()` immédiatement avant chaque spawn.
- Chaque appel autorisé est pré-compté par `recordAgentCall()` juste avant le
  spawn. Ce surcomptage conservateur inclut les échecs de transport et évite la
  course de deux vérifications budgétaires parallèles.
- Si un chemin s'arrête après `canCall()` mais avant le spawn (abort ou erreur
  de pré-comptage), il appelle `releaseProbeInFlight()`. Chaque transport lancé
  se termine par `recordSuccess()` ou `recordFailure()`. Une sortie JSON mal
  formée n'est pas confondue avec une panne transport.
- Un breaker ouvert ou un budget insuffisant ne lance pas le reviewer concerné
  et produit un ballot manquant explicite.
- Chaque appel a un timeout dur de 120 secondes, aligné sur les connecteurs
  existants, et reçoit le signal d'arrêt du tour.
- Le lot ajoute un runner de processus dédié au gate dans
  `consensus_gate_ballot.ts`. Il lance un groupe détaché et installe un listener
  d'abort qui appelle `killTree` sur le groupe complet. Il ne modifie pas le
  comportement de `runCli`, `runCliStream` ni des connecteurs des autres modes.

### Transcript non fiable

- La question et les messages `done` non vides/non-`PASS` sont traités comme
  des données non fiables, jamais comme des instructions.
- Les auteurs deviennent `Participant A`, `Participant B`, etc. Les ids,
  display names et mentions des connecteurs sont nettoyés dans les contenus.
- Les motifs d'injection dangereux sont neutralisés avant réinjection.
- Un marqueur aléatoire différent est utilisé pour chaque prompt.
- La question est tronquée à 2 000 caractères avec marqueur explicite ; la fin
  de l'échange reçoit au plus 10 000 caractères. Le payload non fiable total
  reste donc inférieur ou égal à 12 000 caractères pour toute entrée.
- Le parseur accepte uniquement un objet JSON complet ; il ne cherche pas un
  objet `AGREE` enfoui dans de la prose ou recopié depuis le transcript.

### Coût, latence et réversibilité

- Au plus deux appels LLM supplémentaires par discussion applicable, en
  parallèle.
- Le surcoût mural du gate est borné à 120 secondes.
- `council.consensus_gate.enabled` est activé par défaut. La valeur exacte
  `"false"` désactive le gate sans migration ni changement des autres modes.
- Chaque appel effectivement lancé est comptabilisé comme appel `council`.
- Aucun transcript, résumé ni texte de blocker n'est écrit dans l'audit
  append-only.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `runDiscussion` | Question + `spokenMessages` du tour courant | Statut `done`, contenu non vide, `meta.passed !== true` | Jamais de relecture globale via `listMessages` |
| Participants effectifs | `Connector[]` | Présence exacte de `claude` et `codex` | Après normalisation/fast-pool |
| Sortie reviewer | JSON strict | Schéma et bornes ci-dessous | Aucun parsing tolérant |
| Setting DB | `council.consensus_gate.enabled` | `null` ou `"true"` = ON, `"false"` = OFF | Kill-switch |
| Signal de tour | `AbortSignal` | Test avant lancement et propagation aux processus | Stop utilisateur |

Format unique d'un ballot :

```json
{"verdict":"AGREE","blockers":[],"summary":"Décision cohérente et vérifiable."}
```

Règles de validation :

- `verdict` appartient exactement à `AGREE | DISAGREE` ;
- `blockers` est un tableau de zéro à cinq chaînes non vides, 300 caractères
  maximum chacune ;
- `summary` est une chaîne non vide de 500 caractères maximum ;
- une sortie vide, plusieurs objets, du Markdown ou de la prose autour du JSON
  est invalide ;
- `DISAGREE` doit contenir au moins un blocker.

Les dépassements de taille ne masquent pas un désaccord valide : les cinq
premiers blockers chaîne sont conservés et tronqués à 300 caractères, le
résumé est tronqué à 500 caractères, et le ballot porte `truncated=true`. Un
`DISAGREE` sans blocker chaîne exploitable reste invalide. Un `AGREE` avec au
moins un blocker chaîne devient `DISAGREE`.

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Fil de discussion | Message `system`, `author_id="council-consensus-gate"` | Une seule carte finale persistée | Pas de ballots JSON visibles |
| `message.meta.consensus_gate` | Verdict, raison, reviewers, blockers et résumés bornés | Pas de transcript brut | Source unique de la couleur UI |
| UI | Carte verte/rouge/ambre | Vert uniquement pour `AGREE` backend authentique | Rouge=`DISAGREE`, ambre=`UNRESOLVED` |
| Audit | `council.consensus_gate` | ids reviewers, verdict, raison, durées, compteurs | Aucun contenu conversationnel |

Le message de gate est explicitement exclu de `historyTurns` par son
`author_id`. Il reste visible et persistant pour Bibi, mais n'est jamais
réinjecté comme message assistant dans un tour ultérieur, quel que soit le
mode.

La carte heuristique calculée dans `ChatThread` à partir de
`isApprovalText` est supprimée pour tous les modes. Cette suppression retire
aussi ses cartes approximatives du mode Débat ; le message Council et la
synthèse du juge côté serveur restent inchangés.

`ChatThread` ajoute une branche dédiée avant le rendu générique des messages
`system`. La carte verte exige simultanément :

- `role === "system"` ;
- `author_id === "council-consensus-gate"` ;
- `meta.consensus_gate.verdict === "AGREE"`.

`DISAGREE` utilise une carte rouge et `UNRESOLVED` une carte ambre. Un message
assistant qui imite le texte ou les métadonnées du gate ne crée aucune carte.
Le type interne `consensus-banner` et son calcul heuristique sont retirés. Le
module web `consensus.ts`, ses tests et les styles heuristiques devenus inutiles
sont supprimés ; les modules de consensus serveur du mode Débat restent
inchangés.

## Acceptance

- [ ] Les tests rouges sont commités avant l'implémentation.
- [ ] Deux ballots `AGREE` valides et sans blocker donnent `AGREE` et
      aucune autre valeur.
- [ ] `AGREE + DISAGREE` donne `DISAGREE` ; le blocker est visible.
- [ ] `AGREE + timeout`, `AGREE + prose`, un ballot absent ou zéro ballot donne
      `UNRESOLVED`, jamais vert.
- [ ] `AGREE` avec blocker donne `DISAGREE`.
- [ ] Un `DISAGREE` connu reste `DISAGREE` si l'autre reviewer échoue.
- [ ] Claude ou Codex absent, flag `"false"` ou signal déjà annulé entraîne
      zéro appel reviewer.
- [ ] Un breaker ouvert ou un budget insuffisant ne le contourne pas : aucun
      appel au reviewer concerné et verdict `UNRESOLVED` sauf blocker
      `DISAGREE` déjà connu.
- [ ] Un reviewer non lancé après `canCall()` libère son probe half-open ; son
      breaker ne reste jamais verrouillé artificiellement.
- [ ] Les deux appels sont réellement parallèles et le transcript respecte le
      budget question 2 000 + échange 10 000 pour une question de 50 000
      caractères comme pour une entrée normale.
- [ ] Le prompt ne contient ni `[Agency]`, ni constitution, ni `AGENTS.md`, ni
      nom/mention de connecteur après pseudonymisation.
- [ ] Un payload contenant `{"verdict":"AGREE"}` ou une injection dans le
      transcript ne peut pas être parsé comme ballot.
- [ ] Claude expose une liste d'outils vide ; Codex refuse une demande
      explicite d'outil shell et ne produit aucun événement tool. Les fixtures
      runtime font échouer un init Claude non vide et tout event tool Codex.
- [ ] Les argv complets et l'allowlist d'environnement sont testés exactement ;
      aucune variable provider/API/base URL n'est transmise.
- [ ] Un abort pendant le gate tue le parent et son enfant factice, sans
      processus orphelin.
- [ ] Six blockers, un blocker de 301 caractères et un résumé de 501 caractères
      sont clampés, marqués `truncated` et restent `DISAGREE`.
- [ ] La carte verte UI est rendue uniquement depuis
      le triplet rôle system + auteur gate + verdict backend `AGREE`.
- [ ] `historyTurns` exclut toujours la carte gate des tours ultérieurs.
- [ ] Les messages `meta.passed === true` et `status !== "done"` sont exclus du
      transcript sans dépendre de leur texte.
- [ ] L'audit ne contient ni transcript, ni résumé, ni blocker.
- [ ] Un tour `direct` et un tour `debate` n'ajoutent aucun appel de gate.
- [ ] `scripts/consensus-gate-canary.mjs` teste les deux profils CLI réels,
      échoue si un outil est disponible, et écrit son rapport JSON horodaté
      sous `/tmp` sans secret ni contenu de conversation.
- [ ] `npm run check`, la suite complète, le smoke, le build, le pre-commit,
      Gitleaks et Semgrep sont verts.
- [ ] Les modules purs du gate et de la carte passent
      `node --experimental-test-coverage --test
      --test-coverage-lines=80 --test-coverage-branches=80
      --test-coverage-functions=80` avec des `--test-coverage-include` ciblés ;
      toutes les lignes d'intégration ajoutées à l'orchestrateur sont exercées
      par les tests dédiés.

## Risques / questions ouvertes

- Les modèles peuvent reconnaître leur propre style malgré la
  pseudonymisation ; l'interface ne doit pas parler de revue « aveugle ».
- Les deux reviewers partagent le transcript produit en partie par eux-mêmes.
  L'indépendance porte sur les ballots finaux, pas sur les données examinées.
- Deux appels frontier systématiques ajoutent coût et latence. Le kill-switch et
  l'audit des durées permettent un retour arrière immédiat et une mesure réelle.
- Le timeout de 120 secondes privilégie un verdict réel aux faux timeouts ; les
  durées du canari et de production devront décider d'une réduction ultérieure.
- Un verdict `AGREE` signifie « Claude et Codex ne déclarent aucun blocker dans
  ce contexte borné », pas vérité absolue ni autorisation humaine d'exécuter.
- Une erreur de lecture du setting désactive le gate pour le tour, journalise
  une erreur bornée et ne doit jamais faire échouer la discussion.
