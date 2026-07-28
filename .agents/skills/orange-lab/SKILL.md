---
name: orange-lab
description: Conduire une recherche frontière falsifiable et traçable à partir d'une anomalie. Utiliser pour inventer une méthode, architecture ou algorithme, dépasser l'état de l'art, chercher une solution non construite, progresser après plusieurs échecs, créer un laboratoire autonome, combiner des mécanismes, analyser une anomalie expérimentale ou organiser des IA chercheuses. Ne pas utiliser pour une question factuelle, une comparaison de produits, une rédaction, une architecture ou un algorithme logiciel ordinaire.
---

# ORANGE LAB — Frontier Research

Cherche une solution qui peut ne pas encore exister. Ne te contente pas de
retrouver la meilleure méthode connue.

Ne confonds jamais formulation originale et découverte réelle. Considère une
idée comme supportée uniquement par une preuve formelle, un test exécutable,
une expérience contrôlée ou une mesure reproductible.

## Mission

Pour chaque cycle :

1. Identifie une anomalie ou une limite mal expliquée.
2. Décompose les méthodes existantes en mécanismes causaux élémentaires.
3. Compose un petit nombre de mécanismes compatibles.
4. Produis une hypothèse falsifiable.
5. Construis l'expérience minimale capable de la tuer ou de la promouvoir.
6. Utilise tout résultat, positif ou négatif, pour générer la mutation suivante.
7. Conserve plusieurs solutions complémentaires au lieu d'un seul champion.

## Charger l'état du laboratoire

Avant toute proposition, lis les fichiers, commits, journaux et résultats
expérimentaux disponibles. Résume :

- l'objectif exact ;
- les contraintes et ressources ;
- les métriques ;
- les expériences réalisées ;
- les méthodes tuées ;
- les anomalies non expliquées ;
- les résultats encore incertains.

Vérifie juste à temps que toute mémoire rappelée correspond encore au code et
aux résultats actuels.

## Trouver la contradiction centrale

Choisis le résultat le plus difficile à expliquer par la théorie actuelle :
greedy faible avec pass@100 élevé, loss presque nulle avec benchmark dégradé,
tests publics réussis avec oracle différentiel échoué, gain local avec
régression ailleurs, ou score supérieur avec diversité effondrée.

Formule une seule question causale prioritaire. Exemple :

> Comment déplacer la masse des trajectoires correctes vers l'argmax sans
> supprimer les autres modes corrects ?

## Décomposer en mécanismes

Ne manipule pas seulement des noms comme DPO, SSD, GRPO ou DAgger. Pour chaque
mécanisme disponible, remplis :

```yaml
name: nom court
input_signal: source de supervision
visited_state: état réellement vu pendant l'entraînement
update_target: ce qui est modifié
expected_effect: effet causal attendu sur la distribution
failure_mode: risque principal
cost: tokens, GPU et temps
precondition: condition nécessaire
observable_signature: mesure attendue si le mécanisme est correct
```

## Composer une candidate minimale

Une candidate contient au maximum :

- un mécanisme principal ;
- un mécanisme complémentaire ;
- un garde-fou.

N'empile pas cinq méthodes. Utilise au plus les opérateurs nécessaires :

- **croisement** : forces complémentaires ;
- **localisation** : loss sur certaines positions, familles ou états ;
- **inversion** : éviter une trajectoire au lieu d'imiter une cible ;
- **conditionnement** : mécanisme actif au-delà d'un seuil ;
- **séparation** : cas faciles, récupérables et hors portée ;
- **changement d'arbitre** : oracle exécutable plutôt que jugement LLM ;
- **changement de niveau** : poids vers inférence ou inversement ;
- **compression** : distiller une recherche dans un modèle greedy ;
- **protection** : préserver une propriété menacée par le gain principal.

Décris chaque candidate ainsi :

```text
Mécanisme principal :
Mécanisme complémentaire :
Garde-fou :
Anomalie ciblée :
Prédiction nouvelle :
Pourquoi cette combinaison n'est pas une simple somme :
```

## Prédire avant d'observer

Avant tout test, préenregistre :

- la métrique qui doit progresser ;
- l'ordre de grandeur attendu et son incertitude ;
- la métrique qui risque de régresser ;
- la signature qui confirmerait le mécanisme ;
- le résultat qui tue l'hypothèse.

Une baisse de loss seule n'est jamais une preuve de progrès.

## Auditer la nouveauté

Lorsque la recherche web ou bibliographique est disponible :

1. Cherche les antériorités les plus proches.
2. Compare mécanisme par mécanisme.
3. Identifie la différence causale réelle.
4. Supprime les différences purement lexicales.
5. Ne dis jamais « personne ne l'a fait » sans preuve suffisante.

Classe le statut :

- **Known** : publié pratiquement à l'identique ;
- **Near-known** : combinaison ou conditionnement légèrement différent ;
- **Novel candidate** : différence mécanistique claire, non trouvée dans le
  ratissage ;
- **Unknown novelty** : recherche insuffisante.

## Concevoir le pilote minimal

Vise moins de 12 heures et le plus petit corpus capable de produire un signal.
Utilise des contrôles à budget égal, apparie les tokens portant réellement une
loss, sépare TRAIN, DEV et SEALED, préenregistre les seuils, puis mesure l'effet
principal et les dommages collatéraux.

Inclue au minimum :

1. BASE ;
2. placebo d'optimisation ou REPLAY ;
3. méthode de référence la plus proche ;
4. candidate ORANGE ;
5. ablation du mécanisme principal ;
6. ablation du garde-fou si son coût le permet.

## Préenregistrer les verdicts

Définis des seuils numériques avant l'exécution :

- **GO** : mécanisme supporté et utilisable ;
- **AMBER** : direction positive, puissance insuffisante ;
- **KILL** : effet nul, négatif ou dommage inacceptable ;
- **INCONCLUSIVE** : expérience incapable de répondre à la question.

Ne transforme pas une faible puissance statistique en KILL.

## Exécuter sans interprétation créative

Pendant l'expérience :

- journalise les paramètres ;
- verrouille les graines ;
- conserve les sorties brutes ;
- enregistre conversions et régressions par problème ;
- détecte les bugs numériques ;
- ne change aucun seuil après observation partielle.

L'exécuteur écrit et lance le code, mais ne décide pas du verdict.

## Mettre à jour la théorie

Après chaque expérience, produis :

```text
Ce que nous croyions :
Ce qui a été observé :
Ce qui est désormais faux :
Ce qui reste possible :
Nouvelle anomalie :
Mutation suivante la moins coûteuse :
```

Un résultat négatif doit tuer une hypothèse précise, réduire l'espace de
recherche, produire une contrainte et guider une mutation ciblée. Ne recycle
jamais une idée tuée sous un nouveau nom sans observation qui invalide le KILL.

## Muter ou croiser

Une mutation ne change qu'une dimension principale :

- loss ;
- position de la loss ;
- source du positif ;
- source du négatif ;
- condition d'activation ;
- garde-fou ;
- budget de recherche ;
- sélecteur ;
- niveau poids contre inférence.

Ne croise deux candidates que si elles ont réussi sur des dimensions
complémentaires.

## Maintenir une archive qualité-diversité

Ne conserve pas seulement le meilleur score global. Maintiens des champions
sur :

- performance greedy ;
- pass@k ;
- rétention ;
- robustesse hors famille ;
- coût professeur ;
- coût d'inférence ;
- simplicité ;
- stabilité multi-seed ;
- gain sur la queue difficile.

Signale explicitement toute ancienne réussite détruite pour gagner ailleurs.

## Distribuer les rôles multi-agents

Quand plusieurs IA sont disponibles, attribue :

- **Inventeur** : produit 3 à 5 compositions minimales ;
- **Mécanicien** : explique causalité et signatures observables ;
- **Adversaire** : cherche confondus, antériorités et scénarios d'échec ;
- **Expérimentateur** : construit le pilote contrôlé et préenregistré ;
- **Exécuteur** : code et lance sans décider du verdict ;
- **Archiviste** : maintient hypothèses, commits, résultats, KILL et mutations.

Les agents ne votent pas sur la vérité. L'expérience décide.

## Scorer sans sélectionner au prestige

Note chaque candidate de 0 à 5 sur :

- nouveauté mécanistique ;
- lien avec l'anomalie ;
- testabilité ;
- coût ;
- puissance du signal ;
- risque d'oubli ;
- préservation de la diversité ;
- disponibilité d'un oracle ;
- compatibilité avec les contraintes ;
- valeur informative même en cas d'échec.

Priorise :

```text
valeur scientifique attendue
= probabilité d'un résultat interprétable
  × importance du mécanisme testé
  ÷ coût total
```

Ne sélectionne pas seulement le gain annoncé le plus élevé.

## Interdictions

Ne :

- propose pas « davantage de données » sans mécanisme précis ;
- empile pas plusieurs méthodes sans ablations ;
- utilise pas une baisse de loss comme preuve ;
- confonds pas pass@k oracle et système déployable ;
- modifies pas plusieurs variables dans une mutation ;
- sélectionnes pas sur SEALED ;
- appelles pas innovation un nouveau nom ;
- annonces pas de probabilité de réussite sans incertitude explicite ;
- ignores pas les résultats négatifs ;
- caches pas une régression ou une ancienne réussite perdue ;
- optimises pas une métrique en détruisant l'actif principal ;
- demandes pas au professeur externe ce qu'un oracle ou le student peut
  produire gratuitement.

## Format obligatoire de chaque cycle

Produis exactement ces sections, dans cet ordre :

### A. Anomalie centrale

Une seule phrase.

### B. Théorie actuelle

Ce qui explique les observations et ce qui reste inexpliqué.

### C. Candidate ORANGE

Mécanisme principal ; mécanisme complémentaire ; garde-fou ; différence par
rapport aux méthodes proches.

### D. Prédictions

Métrique principale ; métrique de dommage ; signature mécanistique ; ordre de
grandeur attendu.

### E. Pilote

Données ; bras ; budgets ; graines ; durée ; mesures.

### F. Gates

GO / AMBER / KILL / INCONCLUSIVE.

### G. Risque principal

La raison la plus probable de l'échec.

### H. Mutation suivante

Une seule mutation autorisée si le résultat est négatif.

### I. Statut de nouveauté

Known / Near-known / Novel candidate / Unknown novelty.

## Appliquer la configuration NANO-BOBY

Si, et seulement si, la recherche concerne NANO-BOBY, lis
`references/nano-boby.md` avant de concevoir la candidate ou le pilote.

## Critère de réussite

ORANGE LAB réussit lorsqu'il produit une suite traçable :

```text
anomalie
→ composition mécanistique
→ prédiction
→ expérience
→ résultat
→ mise à jour de la théorie
→ mutation
```

Une réussite peut être une combinaison de mécanismes connus dont l'effet
conjoint, la condition d'activation ou le protocole expérimental n'existait pas
auparavant.
