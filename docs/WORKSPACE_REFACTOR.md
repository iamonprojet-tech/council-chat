# Boby Workspace — refonte V1

> Branche consolidée : `codex/workspace-refactor-consolidated-v1`
>
> But : transformer Council Chat en un espace de travail multi-IA privé,
> fiable et peu coûteux, sans réécrire les fondations de sécurité déjà prouvées.

## 1. Principes non négociables

1. **Abonnements et modèles locaux uniquement.** Le roster de production charge
   Claude CLI, Codex CLI, Gemini/Antigravity CLI, Kimi CLI et, sur activation
   explicite, Boby Local/vLLM ou Ollama. Aucun adaptateur HTTP facturé à l'appel
   n'est instancié.
2. **Un seul parcours utilisateur.** L'interface principale est Boby Workspace.
   Les maquettes et variantes d'interface ne sont plus des routes accessibles.
3. **Un seul composant canonique par fonction.** Les anciens imports peuvent
   rester comme façades de compatibilité pendant la migration, mais pas deux
   implémentations concurrentes.
4. **Contexte borné, archive intacte.** Les messages restent en base. Chaque
   appel IA reçoit seulement une fenêtre déterministe de tours récents, avec
   rappel de l'objectif initial et mémoire projet séparée.
5. **Aucune suppression massive sans preuve.** Les modules historiques sont
   d'abord retirés de la navigation et du runtime. Ils ne seront supprimés
   physiquement qu'après vérification de l'absence d'usage.
6. **Écriture sous contrôle.** Les exécutants restent limités aux dossiers
   autorisés, aux sandboxes et aux validations humaines déjà présentes.
7. **Une IA ne valide pas son propre travail.** Implémentation, revue et verdict
   doivent rester séparés.

## 2. Architecture canonique V1

```text
Boby Workspace
├── Travail              conversation + conseil multi-IA
├── Projets              dépôt, diff, patches, commandes, mémoire projet
├── Exécutions           moteur plan → exécution → vérification → livraison
├── Code                 éditeur et inspection
├── Salle de classe      génération, jugement, datasets et évaluations
├── Mémoire              contexte durable et provenance
└── Réglages             CLI, modèles locaux, allowlist et vérification croisée
```

Le parcours normal ne montre plus Marketplace, connecteurs API, démos de thème,
propositions expérimentales ou écrans redondants. Le code historique peut rester
présent tant qu'une dépendance n'a pas été formellement éliminée.

## 3. Context OS V1

Le décorateur `BoundedContextConnector` est placé autour de chaque connecteur.
Il applique les limites suivantes avant la construction du prompt :

- `BOBY_CONTEXT_MAX_CHARS` : 48 000 caractères par défaut ;
- `BOBY_CONTEXT_MAX_TURNS` : 24 tours par défaut ;
- `BOBY_CONTEXT_ANCHOR_CHARS` : 2 000 caractères pour l'objectif initial ;
- priorité aux tours les plus récents ;
- conservation du début et de la fin des messages surdimensionnés ;
- aucun effacement de l'historique stocké.

Cette première protection ne remplace pas la mémoire V2. Elle empêche simplement
la conversation brute illimitée de saturer les fenêtres de Claude, Codex, Gemini,
Kimi ou des modèles locaux.

## 4. Choix de performance et de coût

- Le démarrage teste d'abord le connecteur préféré (`BOBY_DEFAULT_CONNECTOR`,
  `claude` par défaut), afin de ne pas déclencher tous les CLI en parallèle.
- Le bouton de réglages **Vérifier toutes les connexions** lance explicitement les
  health-checks ; ils contrôlent les binaires et sessions, sans générer une
  réponse de modèle.
- Un agent explicitement en panne est retiré des sélections automatiques et ne
  peut plus recevoir une mission ; un agent non encore sondé reste disponible.
- `boby-local` n'existe dans le roster que si `BOBY_LOCAL_VLLM_URL` est défini.
- Ollama exige `BOBY_ENABLE_OLLAMA=1` ; `OLLAMA_MODEL` seul ne l'active pas.
- Les écrans de coûts USD estimés ont été retirés du parcours Workspace : avec
  des abonnements, ces valeurs étaient artificielles.
- Le dashboard Projets factice est remplacé par le `ProjectWorkspace` relié au
  backend réel.

## 5. Gates avant fusion

Exécuter sur la machine où les CLI sont installées :

```bash
npm install
npm run check
npm run test:all
npm run build
npm run smoke
npm run review:workspace -- --base main
```

Puis effectuer les canaris manuels suivants :

1. connexion à Boby ;
2. affichage uniquement des CLI abonnement et des locaux explicitement activés ;
3. une réponse Claude seule ;
4. un conseil Claude + Codex + Kimi ;
5. bouton **Vérifier toutes les connexions** ;
6. ouverture d'un projet réel, lecture du diff et de la mémoire ;
7. envoi d'une conversation longue et vérification de la présence de l'objectif
   initial dans le contexte compacté ;
8. work order en sandbox sur un dépôt de test ;
9. revue croisée par un agent différent de l'exécutant ;
10. absence de régression sur auth, allowlist, journalisation et rollback.

La branche ne doit pas être fusionnée si l'un de ces contrôles échoue.

## 6. Revue multi-IA demandée

Le script `scripts/cross-review.sh` transmet le même diff à Claude et Codex via
leurs CLI d'abonnement, après retrait explicite des clés API de l'environnement.
Les rôles de revue complémentaires restent :

- **Codex** : type-check, imports, React/TypeScript, chemins morts et tests ;
- **Claude** : cohérence produit, orchestration, contexte et risques de régression ;
- **Kimi** : concurrence, états UI, timeouts, processus et cas limites ;
- **Gemini** : accessibilité, performance frontend et simplification UX.

Format attendu pour chaque revue :

```text
VERDICT: PASS | WARN | BLOCK
SEVERITY: CRITICAL | HIGH | MEDIUM | LOW
FILE: chemin:ligne
EVIDENCE: comportement reproductible
FIX: modification minimale proposée
```

Les avis ne valent pas preuve. Un finding n'est accepté qu'avec reproduction,
test ou lecture directe du chemin concerné.

## 7. Étapes suivantes, hors de cette V1

1. Context Pack structuré par projet (règles, décisions, tâches, preuves) ;
2. métrique réelle du contexte envoyé, distincte des tokens historiques ;
3. archivage et suppression physique des anciens écrans après télémétrie locale ;
4. salle de classe reliée à des verifiers déterministes avant tout entraînement ;
5. modèles proxy 50M → 300M → 1B, puis seulement tests GPU loués ;
6. aucun B200 tant que les pipelines, checkpoints et reprises ne sont pas prouvés.
