# Spec P2 — Revival des modules débat + routing par intention

> Statut : **v1 livré** — 2026-05-29 (Claude Opus 4.8). Roadmap frontier (CDC).
> `src/server/safety/` non touché.

## 1. Problème
`src/server/council/` contenait ~25 KB de modules de débat **morts** (chargés
seulement par `smoke.ts`, jamais câblés) : `consensus.ts` (Star Chamber),
`anonymous.ts` (Chatham House), `confidence_voting.ts`, `adversarial.ts`,
`expert_profiles.ts`. Et aucun routing par intention ni tracking de coût.

## 2. Livré v1 (additif, gated)
- **`council/stance.ts`** : extraction de stance lexicale (pour/contre/mitige/
  autre) — pont entre texte libre de débat et `CouncilOpinion` (verdict normalisé).
- **`council/debate_consensus.ts`** : messages débat → opinions → `classifyConsensus`
  (réveille `consensus.ts`) + `anonymizedRound` (réveille `anonymous.ts`).
- **`orchestrator.ts` mode `debate`** :
  - **Consensus Star Chamber** après round 1 → bulle "Council" (🟢/🟡/🔴) +
    injecté en tête du digest juge. Gated `council.consensus.enabled` **défaut ON**
    (purement additif).
  - **Chatham House** : round 2 voit les avis du round 1 ANONYMISÉS (anti-
    sycophance). Gated `council.chatham_house.enabled` **défaut OFF** (change le
    contexte vu par les IA ; coupe le partage de thinking quand ON).
- **`council/intent_router.ts` + `POST /api/council/route`** : suggère le mode
  (direct/debate/discussion/boss/group) — **advisory**, n'impose rien.

## 3. Tests
`stance` (6), `intent_router` (6), `debate_consensus` (opinions/consensus/anon),
route inject (400/200). Suite complète **23/23 dossiers**. tsc/semgrep/gitleaks 0.

## 4. Hors périmètre v1 (P2.x, dette explicite)
- **Tracking coût/tokens** : `billing/budget.ts` `AgentName` est limité à
  `claude|codex`. Couvrir les 10 IA = étendre le modèle billing + plomber
  l'`usage` OpenRouter dans `ReplyChunk` → chantier dédié, pas fait à chaud.
- `confidence_voting.ts` (besoin d'un score de confiance émis par l'IA) et
  `adversarial.ts` (round contradictoire dédié) : encore morts → P2.x.
- Câblage du routing intention dans l'auto-sélection de mode (pour l'instant
  advisory only).
