# Connecteurs — choix et limites (document d'honnêteté)

> **Document historique.** Il décrit une version antérieure de boby et ne fait plus foi pour l'usage. Version actuelle : [guide utilisateur](guide/README.md).

Ce fichier dit la vérité sur chaque connecteur : ce qui est solide, ce qui ne
l'est pas, et pourquoi certaines pistes ont été écartées.

## Principe

Council Chat n'intègre une IA que par une **voie officielle et stable** :

- un **CLI officiel** du fournisseur (`claude`, `codex`, `gemini`, `kimi`), ou
- un **modèle local** servi par Ollama.

Conséquence : pas de scraping, pas d'automation de session web, pas de
contournement de système anti-bot, **aucun risque de bannissement de compte**,
et pas de casse à chaque évolution d'une UI web.

## Décision écartée : les connecteurs web automatisés

Une première version du projet prévoyait des connecteurs « Tier 2 »
expérimentaux pilotant des sessions web (ChatGPT web, Perplexity, Kimi web) via
un navigateur automatisé. Cette piste a été **entièrement abandonnée**.

Raisons, assumées :

1. Automatiser une session web viole les CGU des fournisseurs et expose le
   compte à une suspension.
2. Une couche « furtive » destinée à rendre l'automation **indétectable** par
   les systèmes anti-bot aurait été du contournement de mesure technique de
   protection — hors périmètre, refusé.
3. Les sélecteurs DOM cassent en permanence : ce n'est ni stable ni honnête à
   présenter comme un produit fiable.

Le déclencheur de l'abandon : **Kimi, comme les autres, dispose d'un CLI
officiel**. Le besoin « plusieurs IA dans un même conseil » est donc couvert
proprement, sans rien contourner.

## État réel de chaque connecteur

| Connecteur | Voie | Streaming | Limites honnêtes |
|---|---|---|---|
| **Claude** | `claude -p --output-format json` | non | réponse en un bloc ; dépend du login du CLI Claude. |
| **Codex** | `codex exec --sandbox read-only` | non | utilisé comme **participant de chat** en lecture seule ; Codex est un agent, sa réponse peut être plus lente qu'un simple modèle de chat. |
| **Gemini** | `gemini -p` | non | nécessite `@google/gemini-cli` installé + login Google. |
| **Kimi** | `kimi --print --prompt` | non | nécessite `kimi` installé (`uv tool install kimi-cli`) + `/login` fait une fois ; Kimi est un agent, démarrage parfois lent. |
| **Ollama** | HTTP `localhost:11434` | **oui** | nécessite `ollama serve` lancé et le modèle `pull`é ; qualité = celle du modèle local. |
| **DeepSeek (local)** | Ollama, modèle `deepseek-r1` | **oui** | DeepSeek n'a **pas** de CLI officiel de premier rang → on passe par Ollama en local. Nécessite `ollama pull deepseek-r1`. |
| **Mock** | aucune (déterministe) | oui | factice : sert au développement et aux tests. |

## Interface commune

Tout connecteur implémente `Connector` (`src/server/connectors/types.ts`) :

```ts
sendMessage(req)        // envoie le prompt, renvoie un handle
fetchReply(handle)      // itérable de chunks de réponse
healthCheck()           // disponibilité réelle
requiresManualLogin()   // login manuel attendu ?
supportsGroupDebate()   // utilisable en mode débat ?
supportsStreaming()     // réponse en flux ?
```

Ajouter un fournisseur = un fichier implémentant cette interface + une ligne
dans `registry.ts`. Un fournisseur non intégrable proprement doit être livré en
**mock** documenté ici, jamais en intégration bancale présentée comme stable.

## Kill switch

Chaque connecteur a un interrupteur dans l'écran Paramètres : le couper l'exclut
immédiatement du conseil. L'état est persisté en base.
