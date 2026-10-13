# BOBY DEV OS V1 — poste de travail agentique unifié

Statut : **CANDIDAT** — 16 août 2026.

## État de départ

Boby dispose déjà d'un conseil multi-IA, d'un chat temps réel, d'un éditeur cloisonné, d'un terminal contrôlé, d'un moteur de missions, de work orders, d'une mémoire projet et de connecteurs MCP. L'audit visuel direct du candidat montre cependant que ces capacités vivent dans des pages séparées. L'utilisateur doit reconstruire mentalement l'état d'une mission et plusieurs écrans affichent davantage une administration qu'un poste de développement continu.

## Objectif

Faire de Boby un environnement de développement agentique intégré : une mission, son code, ses agents, ses outils, ses preuves, son coût et ses décisions humaines doivent être visibles depuis un même espace. La supériorité sur Cursor, Devin ou Hermes ne sera déclarée que sur des benchmarks reproductibles, jamais sur une impression ou une liste de fonctions.

## Périmètre V1

1. **Studio de mission** : code, missions et MCP dans un shell commun, états projet/runtime/conseil visibles.
2. **Vérité des capacités** : aucun statut prêt sans sonde, fraîcheur et outil appelable ; indisponibilité explicite.
3. **Contrôle humain** : plan, écriture, outil externe et livraison restent soumis aux gates documentés.
4. **Continuité** : runs reprenables, journal d'événements et artefacts de preuve conservés.
5. **Mesure** : parcours navigateur isolés, sécurité, couverture du diff, coût, latence et nombre d'interventions humaines.

## Hors périmètre V1

- Copier du code, une interface ou un protocole propriétaire de Cursor, Devin ou Hermes.
- Autoriser une écriture externe, un déploiement ou une dépense sans politique et approbation.
- Présenter un connecteur catalogué comme réellement connecté sans test live.
- Réactiver le pod GPU déconnecté ou fabriquer un résultat d'évaluation.

## Matrice de référence

| Capacité mesurable | Référence du marché | Boby au départ | Cible V1 |
|---|---|---|---|
| Éditeur + terminal + navigateur + agent | Cursor/Devin | surfaces séparées | espace de mission unifié |
| Tâches autonomes parallèles et reprenables | Cursor background agents/Devin sessions | moteur et runs disponibles | supervision, reprise et budget dans le Studio |
| Mémoire et compétences durables | Hermes | mémoire projet existante | provenance, révision et promotion sous approbation |
| Outils/MCP | Cursor/Hermes | catalogue + gateway | état live, scopes, risque et coût visibles |
| Contrôle humain et audit | différenciateur Boby | gates multiples | un fil de décisions central et inviolable |
| Conseil contradictoire multi-modèles | différenciateur Boby | fonctionnel | arbitrage lié à chaque artefact et chaque gate |

## Architecture d'expérience

Le **Studio** devient la surface principale de fabrication :

- bande de vérité : projet, runtime, agents, budget, niveau de risque ;
- onglet **Code** : arbre, fichiers, diff, diagnostics et proposition IA ;
- onglet **Missions** : plan, progression, sous-agents, sorties, reprise ;
- onglet **Outils** : MCP actifs pour la conversation, scopes et santé ;
- terminal ancré en bas, sans masquer le contenu ;
- approbations humaines visibles dans le contexte de l'action concernée.

Le langage visuel conserve l'identité ivoire/encre/argile de Boby, mais adopte la densité d'un outil de développement : panneaux redimensionnables, hiérarchie compacte, statuts sémantiques, typographie monospace pour les preuves et aucune carte décorative sans action.

## Ateliers professionnels à matérialiser

Le Studio est le noyau partagé. Les usages suivants deviennent ensuite des
**ateliers guidés**, pas des applications indépendantes ni de simples prompts :

1. **IA & training** — importer/valider un jeu de données, choisir une recette,
   estimer VRAM/coût, lancer dans un sandbox GPU, comparer base/final, publier un
   modèle seulement après gates. Le pod actuel est déconnecté : ce parcours
   reste CANDIDAT tant qu'un environnement de calcul n'est pas réautorisé.
2. **Web & SaaS** — brief, architecture, génération dans un worktree, preview
   navigateur, tests, accessibilité, sécurité, domaine et déploiement avec
   rollback. Boby doit pouvoir reprendre chaque étape après interruption.
3. **Commerce** — catalogue, boutique, paiement, commandes et support reliés à
   Stripe/Shopify ou équivalents. Aucun paiement, remboursement ou publication
   sans confirmation explicite et journal d'audit.
4. **Communication** — tri et rédaction d'emails, calendrier, Slack, Telegram
   et WhatsApp via connecteurs officiels. Lecture et brouillon sont séparés de
   l'envoi ; destinataire et contenu final sont toujours revalidés.
5. **Automatisation métier** — workflows durables, cron, événements et reprise,
   avec simulation, limites de coût, kill switch et historique compréhensible.
6. **Création personnelle** — documents, médias, recherche, apprentissage et
   projets domestiques à partir des mêmes primitives de mission et de mémoire.

Un atelier n'est déclaré disponible que si son parcours heureux, ses refus, ses
erreurs réseau, son annulation, sa reprise et son coût sont testés de bout en
bout. Les intégrations absentes restent « À connecter » ou « Non pris en charge ».

## Gates d'acceptation

- TypeScript, build, tests déterministes, sécurité et audit npm : PASS.
- E2E isolé : navigation Studio, trois onglets, erreur réseau, état sans projet, responsive et clavier.
- Couverture des lignes exécutables modifiées : au moins 99 %, sans exclusion
  artificielle, sans déplacement de seuil et sans réduction du dénominateur.
- Aucun secret lu ou imprimé ; live coûteux uniquement avec autorisation et sans clé affichée.
- Revue croisée strictement lecture seule sans finding HIGH/CRITICAL.
- Déploiement uniquement depuis le commit vérifié, avec rollback identifié et smoke production après bascule.

## Benchmarks de dépassement

Sur un corpus versionné de tâches identiques, mesurer : succès de bout en bout, temps médian, coût, interventions humaines, taux de reprise après panne, défauts introduits, couverture produite et accessibilité. Une revendication « dépasse X » exige un gain statistiquement défendable sur au moins trois familles de tâches, sans régression de sécurité.

## Prochaine tranche sûre

Brancher le Studio sur un modèle de **Mission** unique (objectif, worktree, plan, agents, outils, budget, artefacts, décisions) puis ajouter le navigateur isolé et le diff côte à côte. Les panneaux historiques restent disponibles tant que le nouveau parcours n'a pas la parité testée.
