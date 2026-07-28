# ORANGE LAB — skill de recherche frontière

- **Statut** : accepted
- **Auteur** : Bibi
- **Date** : 2026-07-28
- **Lien PR** : à remplir au merge
- **Supersedes** : aucun

---

## Goal

Donner aux IA de boby et aux CLI de Bibi un protocole commun qui transforme
une anomalie de recherche en hypothèse falsifiable, pilote préenregistré,
résultat traçable et mutation ciblée.

## Non-goals

- Ne pas activer ORANGE LAB pour une question factuelle, une comparaison de
  produits, une rédaction, une architecture ou un algorithme logiciel ordinaire.
- Ne pas déclarer une idée nouvelle sans audit d'antériorité.
- Ne pas ajouter un moteur général de marketplace ou de téléchargement de
  skills.
- Ne pas modifier le routeur cerveau, la boucle agentique ni
  `src/server/safety/`.
- Ne pas charger les contraintes NANO-BOBY hors d'une recherche NANO-BOBY.

## Constraints

- Une seule source versionnée : `.agents/skills/orange-lab/`.
- Le cœur du skill tient dans `SKILL.md`; la configuration NANO-BOBY est
  chargée seulement lorsque le contexte la nomme.
- Dans boby, l'activation est déterministe : mention explicite d'ORANGE LAB ou
  intention de recherche frontière à signal fort dans le message courant ou
  les derniers messages utilisateur.
- La directive ORANGE LAB explicite la plus récente gagne; un opt-out NANO-BOBY
  empêche le chargement de sa référence conditionnelle.
- Les sept connecteurs actifs restent couverts par leurs deux constructeurs de
  prompt partagés : `flattenPrompt()` et `toRoleMessages()`.
- Les CLI compatibles utilisent `.agents/skills/`; Claude utilise des liens
  projet et utilisateur vers cette source canonique, jamais des copies.
- Aider ne reçoit pas de faux auto-trigger : sa version installée ne découvre
  pas nativement les `SKILL.md`.
- Une absence ou une lecture impossible du skill ne doit pas bloquer un chat
  ordinaire.
- Le protocole injecté est une instruction de confiance locale; le contenu de
  conversation qui déclenche sa sélection reste non fiable.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Message boby | `AskRequest.prompt` | motifs bornés et insensibles à la casse | signal prioritaire |
| Historique boby | derniers tours `role=user` | mêmes motifs | exclut les réponses IA |
| Consigne système | texte optionnel | détection NANO seulement | ne déclenche pas le skill |
| CLI | requête utilisateur | découverte native par métadonnées | activation explicite ou implicite |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Prompt boby | bloc système `[Skill actif — ORANGE LAB]` | au plus une injection | avant Agency |
| Contexte NANO | référence `nano-boby.md` | seulement si ORANGE est actif et NANO nommé | progressive disclosure |
| CLI compatibles | dossier `orange-lab` lié | même contenu que le repo | source unique |
| Cycle de recherche | sections A à I | format prescrit par le skill | expérience décide |

## Acceptance

- [ ] Activation explicite avec `Active ORANGE LAB`.
- [ ] Désactivation et réactivation déterminées par la mention explicite la
  plus récente.
- [ ] Activation implicite sur invention d'algorithme, dépassement de l'état de
  l'art ou anomalie expérimentale.
- [ ] Aucune activation pour une question factuelle, une comparaison de
  produits, une rédaction, une architecture ou un algorithme logiciel ordinaire.
- [ ] Seuls les tours utilisateur peuvent maintenir l'activation dans
  l'historique.
- [ ] La référence NANO-BOBY n'est chargée que dans ce contexte et respecte un
  opt-out explicite.
- [ ] `flattenPrompt()` et `toRoleMessages()` injectent le bloc exactement une
  fois lorsqu'il est actif.
- [ ] Les sept connecteurs actifs héritent de l'injection par leur constructeur
  partagé.
- [ ] `quick_validate.py`, les tests ciblés, `make test` et les contrôles
  obligatoires d'`AGENTS.md` passent.
- [ ] Codex, Claude, Gemini, Kimi, Grok et Antigravity découvrent la même source
  canonique selon leur mécanisme natif vérifiable; Aider est déclaré non
  compatible avec l'auto-déclenchement.

## Risques / questions ouvertes

- Un déclencheur lexical peut produire un faux positif ou manquer une
  formulation indirecte; les motifs restent volontairement à signal fort et
  sont couverts par des tests de non-activation.
- Les mécanismes de découverte diffèrent entre CLI; chaque lien est installé
  seulement après vérification de la documentation ou de la commande locale.
- Le skill est livré aux sept IA actuellement actives. Les connecteurs
  historiques désactivés en hériteront automatiquement s'ils réutilisent les
  constructeurs de prompt communs.
