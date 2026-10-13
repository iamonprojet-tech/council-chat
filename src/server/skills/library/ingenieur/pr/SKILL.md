---
name: pr
description: "À utiliser pour rédiger la description (le corps) d'une pull request."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: "skills/engineering/pr/SKILL.md (+ CREDITS.md)"
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  credits: "menu de visuels de la section Résumé repris de la skill show-me de Dex Horthy (HumanLayer), https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md"
  adaptation: "traduction française (titres du modèle compris) ; métadonnées credits aplaties (le parseur boby n'accepte qu'un niveau sous metadata) ; GLOSSARY.md reste une convention facultative"
---

Utilise ce modèle pour rédiger le corps de la PR :

```markdown
## Résumé

<schéma, esquisse de diff ou arbre>

## Preuves

- **Avant :** <capture d'écran / sortie / exécution de test en échec>
  **Après :** <capture d'écran / sortie / exécution de test réussie>

## Danger de merge

**Porte :** <à sens unique ou à double sens>

<facultatif : description>

**Rayon d'impact :** <description en un mot>

<facultatif : conséquences possibles du merge>
```

## Sections

Saute tout préambule et garde la prose brève. Utilise le langage métier de l'utilisateur tiré de `GLOSSARY.md` (s'il existe).

### Résumé

Choisis la plus petite vue qui rend le point clé clair.

- Montre une logique ou un algorithme en pseudo-code :

```text
on(save)
  si le contenu est inchangé
    renvoyer le résultat en cache
  écrire le nouveau contenu
  renvoyer le résultat frais
```

- Montre le flot de contrôle à l'exécution en arbre d'appels :

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Montre la structure d'une UI en arbre de composants, avec l'état et les frontières de modules qui comptent :

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Montre la responsabilité des fichiers ou une refonte large en arbre de fichiers peu profond :

```text
src/
├── commands/       # interprète les actions de l'utilisateur
├── sessions/       # porte l'état des sessions
└── transport/      # envoie les requêtes d'API
```

- Montre l'interaction de composants, le flot de contrôle ou le flot de données avec Mermaid :

```mermaid
sequenceDiagram
    participant Utilisateur
    participant UI
    participant Daemon
    Utilisateur->>UI: choisit une commande
    UI->>Daemon: envoie le prompt développé
    Daemon-->>UI: diffuse le résultat
```

- Utilise `diff` quand le point est ce qui change et que la forme environnante existe déjà. Adapte la forme du diff au sujet.

Pour un changement de composant :

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

Pour un changement d'organisation des fichiers :

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # développe la commande slash
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

Pour un changement d'arbre ou de pile d'appels :

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

Pour un changement d'état ou de flot de contrôle :

```diff
 on(save)
-  écrire le contenu
+  si le contenu est inchangé
+    renvoyer le résultat en cache
+  écrire le nouveau contenu
+  invalider le cache
```

- Montre le bloc entier quand l'essentiel est nouveau, quand le contexte omis masquerait la propriété ou l'ordre, ou quand l'utilisateur a besoin d'une forme cible à copier :

```ts
function expandSkill(command: string): string {
  const skillName = command.slice(1);
  return `use the ${skillName} skill`;
}
```

#### Conseils

Place chaque visuel à côté du court texte qu'il étaye. Ne garde que les appels, fichiers, props, états et frontières nécessaires pour répondre à la question en cours de l'utilisateur ou aux options pour trancher le point de discussion en cours.

Tu peux en utiliser un, tu peux en utiliser plusieurs, il est peu probable que tu les utilises tous. Fais preuve de jugement et ne submerge pas l'utilisateur.

### Preuves

Des preuves concrètes que le changement fonctionne. Montre un avant et un après.

Les captures d'écran sont de rang S, quand l'environnement le permet et que le changement est visuel.

Les preuves par exécution sont de rang A : résultats de tests, sortie console. Montre le test exact qui échoue puis passe, en pseudo-code.

### Danger de merge

Indique si c'est une porte à sens unique ou à double sens. On peut repasser une porte à double sens, pas une porte à sens unique. Une PR bon marché à annuler est moins risquée. Les changements qui impliquent des actions destructrices ou des décisions difficiles à défaire sont des portes à sens unique.

Le rayon d'impact est l'impact potentiel ou la portée des changements introduits par cette PR. Envisage toutes les possibilités : décalage de mise en page, ruptures pour les consommateurs, adaptation mobile, etc.
