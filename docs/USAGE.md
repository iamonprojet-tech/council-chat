# Mode d'emploi

## Lancer

```bash
npm run dev          # puis ouvrir http://localhost:5173
```

Depuis un téléphone : active `COUNCIL_HOST=0.0.0.0`, relance boby, puis copie
le lien dans **Paramètres → Accès mobile**. Voir [`MOBILE.md`](MOBILE.md).

## L'interface

- **Barre du haut** : sélecteur de mode (Direct / Groupe / Débat), état de
  connexion, boutons « Work order » et « Paramètres ».
- **Fil central** : tous les messages, dans l'ordre chronologique.
- **Composer** (bas) : les pastilles de participants (`@Tous` + chaque IA), le
  champ de saisie, le bouton Envoyer.
- **Paramètres** (panneau droit) : santé des connecteurs, **kill switch**,
  allowlist des dossiers de l'executor.
- **Work order** (panneau droit) : génération, validation, exécution.

## Les modes (3 de conversation + 1 d'exécution)

### A. Direct
Choisis une ou plusieurs IA (ou `@Tous`), écris, envoie. Chaque IA répond
indépendamment ; les réponses arrivent dans le fil unique.

### B. Groupe
Comme Direct, mais les IA répondent **l'une après l'autre** : chacune voit les
réponses déjà données dans le tour. Utile pour un effet « table ronde ».

### C. Débat
Trois rounds automatiques :
1. **Round 1** — chaque IA répond seule.
2. **Round 2** — chaque IA voit les réponses du round 1 et les critique.
3. **Round 3** — le **juge** (sélectionnable dans le composer) produit la synthèse.

### D. Work order → exécution
Le conseil transforme sa conclusion en **ordre de travail JSON**, validé à la
main, puis délégué à Claude Code ou Codex.

---

## Exemple complet : débat → exécution

Objectif : faire ajouter une fonction au projet `examples/test-project`.

### 1. Autoriser le dossier cible
Panneau **Paramètres → Executor — dossiers autorisés**, ajouter :
```
/Users/sami/council-chat/examples/test-project
```
L'executor refuse tout dossier hors de cette allowlist.

### 2. Débattre
Mode **Débat**, sélectionner 2–3 participants (ex. `@Claude`, `@Codex`,
`@Ollama`), choisir un **juge**, puis envoyer :

> « Le projet `examples/test-project` doit recevoir une fonction `slugify(texte)`
> qui transforme un texte en slug url-safe. Débattez de la meilleure
> implémentation, des cas limites et des critères de test. »

Le conseil produit rounds 1, 2 et la synthèse du juge.

### 3. Générer le work order
Panneau **Work order** :
- *Dossier projet cible* : `/Users/sami/council-chat/examples/test-project`
- *Exécutant* : `Claude Code` (ou `Codex`)
- **Générer le work order** → un JSON structuré apparaît (statut `draft`).

### 4. Valider
Relire le JSON. **Approuver** (ou Rejeter). Rien ne s'exécute sans cette étape.

### 5. Exécuter
Une fois approuvé : **Send to Claude Code** ou **Send to Codex**.
Les logs d'exécution s'affichent en direct dans le panneau, avec le statut
(`queued` → `running` → `done`/`error`).

### 6. Vérification croisée (automatique)
Dès la fin de l'exécution, **l'agent opposé** relit le résultat : si Claude Code
a exécuté, c'est **Codex** qui vérifie — et inversement. Il relit les fichiers
réels du projet en lecture seule et poste dans le fil un verdict **PASS / FAIL**,
critère d'acceptation par critère d'acceptation.

En cas de **FAIL**, tu vois exactement ce qui manque. Pour itérer, génère un
**nouveau work order** : un WO approuvé est consommé en one-shot (audit Codex
v0.2.0) — pas de relance possible sur le même. Itération rapide = re-discuter
avec les IA, regénérer, re-approuver.

Désactivable dans **Paramètres → Vérification croisée**.

---

## Le work order

Format complet : [`work_order.schema.json`](work_order.schema.json). Champs clés :

| Champ | Rôle |
|---|---|
| `goal` | objectif global |
| `tasks` | liste des tâches |
| `constraints` | contraintes à respecter |
| `files_to_create` / `files_to_modify` | fichiers attendus |
| `acceptance_criteria` | critères de réussite vérifiables |
| `risk_level` | `low` / `medium` / `high` |
| `requires_human_approval` | toujours `true` |

## Bonnes pratiques

- En débat, 2 à 4 participants : au-delà, les tours s'allongent.
- Couper via le **kill switch** tout connecteur lent ou non configuré.
- Garder l'allowlist de l'executor minimale — uniquement les projets concernés.
- Les CLI agentiques (Codex, Kimi) peuvent être plus lents que les modèles de
  chat purs : c'est normal.
