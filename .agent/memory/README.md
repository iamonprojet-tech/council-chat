# .agent/memory/ — Memory COALA pour agents IA

Pattern de mémoire à 3 niveaux, inspiré du framework **COALA**
(Cognitive Architectures for Language Agents — Sumers et al., Princeton).

## Les 3 types

| Type           | Question                              | Versionné ? | Exemples                                              |
|----------------|---------------------------------------|-------------|--------------------------------------------------------|
| **procedural** | *Comment faire X ?*                   | OUI         | Procédures de release, checklist de PR, runbooks      |
| **semantic**   | *Quoi ? — Faits stables sur le projet*| OUI         | Architecture, conventions, contraintes business        |
| **episodic**   | *Qu'est-il arrivé pendant la session N ?* | NON (gitignored) | Logs de session, raisonnements intermédiaires, "scratchpad" |

## Règle d'or — Just-In-Time Verify

Avant d'agir sur une mémoire rappelée :

1. **Lire** la mémoire pertinente.
2. **Vérifier** dans le code actuel que ce qu'elle dit est encore vrai
   (`grep`, lecture de fichier, état git).
3. **Agir** seulement si verif OK. Sinon, mettre à jour la mémoire
   d'abord, puis agir.

Une mémoire qui mentionne une fonction `foo()` qui n'existe plus est un
faux ami. Vérifier l'existence est aussi rapide qu'agir sur l'illusion.

## Quand écrire

- **procedural** : quand une séquence d'actions s'avère utile pour > 1
  contexte (ex: "voici comment je release un tag boby"). À écrire seulement
  si non trivial (ne pas redoubler la doc Makefile).
- **semantic** : quand une décision structurante est prise (ex: "la
  marketplace de connecteurs utilise pattern api_key + adapter par
  service"). À synchroniser avec `docs/decisions/` (ADRs).
- **episodic** : libre format. Snapshots de session. Le contenu n'est PAS
  garanti correct dans le futur — c'est de l'historique brut.

## Structure de fichier (frontmatter conseillé)

```markdown
---
type: procedural | semantic | episodic
title: <titre court>
created: 2026-05-27
updated: 2026-05-27
verified: 2026-05-27   # date du dernier just-in-time verify
session: <session-id si pertinent>
related: [name-of-another-memory, ...]
---

<corps>
```

## Ne pas dupliquer

- Conventions de code → **AGENTS.md** (pas memory).
- Architecture produit & roadmap → **docs/CDC_BOBY.md** (pas memory).
- ADRs (décisions verrouillées) → **docs/decisions/** (pas memory).

Memory complète ces sources avec ce qui est **agent-spécifique** ou
**état transitoire** non utile en doc.
