# Brief — Rendre boby surpuissant (roadmap stratégique)

> 2026-05-29 (Claude Opus 4.8), après la session frontier P0→P2 + UX + autonomie.
> Thèse : boby a tous les organes d'un agent frontier. Le gap n'est pas la
> breadth — c'est que les capacités les plus fortes sont **construites mais pas
> activées / fiabilisées / connectées**. Surpuissant = profondeur sur 4 leviers
> composables. Chaque levier garde les gates safety (Bibi autorisateur).

## Levier 1 — RENDRE L'AGENT RÉEL (boucle agentique P1.x → ON) ★ plus haut levier
boby est aujourd'hui un *conseil qui parle* ; la boucle (PR #86, gated OFF) le
rend *un agent qui FAIT*. Pour la fiabiliser + l'allumer :
- **Schémas d'args réels par outil** : remplacer le `{args:object}` générique par
  un JSON Schema par tool (registry) → function-calling fiable (le modèle remplit
  les bons champs au lieu de deviner).
- **Reprise de boucle après approbation** : `needs_confirm` → approve → la boucle
  CONTINUE (aujourd'hui elle s'arrête en pause). C'est ce qui manque pour les
  workflows write multi-étapes autonomes.
- **Persistance des runs** (transcript en DB) + **trace live dans le cockpit**.
- Vérifier le slug driver live (`BOBY_AGENTIC_DRIVER_MODEL`), puis flip
  `agentic.loop.enabled=ON`.
→ « envoie X / déploie Y / lis Z / corrige ce bug » = exécution autonome
observable, plus un bandeau JSON.

## Levier 2 — LE COUNCIL EN ESSAIM PARALLÈLE (le multiplicateur)
Aujourd'hui les 10 IA débattent en rounds (séquentiel). Surpuissant = un
**planificateur décompose** un objectif → **N agents tournent chacun une
sous-boucle agentique EN PARALLÈLE** → un **synthétiseur fusionne** (le consensus
Star Chamber P2 sert de juge). L'infra est là : council + boucle + consensus +
parallélisme du DAG executor (vagues topologiques). C'est la pièce qui transforme
« 10 IA qui causent » en « 10 IA qui bossent ».

## Levier 3 — MÉMOIRE QUI APPREND (le composé, P3)
La mémoire V2 = RAG statique sur code/docs. Surpuissant = mémoire qui **apprend
des tâches** : après chaque run agentique, extraire les leçons (ce qui a
marché/échoué, préférences Bibi, patterns) → mémoire sémantique → réinjectée au
prochain run. + **compaction de la fenêtre contexte** (bug overflow latent noté
au P3) + retrieval hybride embeddings (sqlite-vec/RRF). → boby s'améliore à chaque
tâche au lieu de repartir de zéro.

## Levier 4 — BOBY AMÉLIORE BOBY (l'ambitieux — ferme la boucle d'autonomie)
L'autonomie détecte déjà des problèmes (scanners health/logs/prs). Fermer la
boucle : détecte → **diagnostique (boucle agentique)** → **propose un fix CODE
(PR)** → Bibi approuve → merge (CI verte requise). Les pièces existent : autonomie
+ boucle + gh tools + sandbox E2B + filet CI (P0). boby qui maintient/étend son
propre code sous supervision = le plus « surpuissant ».

## Transverse — VITESSE & FIABILITÉ (demande d'origine Bibi)
- **Routing par modèle/tâche** : modèle rapide pour le trivial, fort pour le dur
  (le routing intention P2 est le début).
- **Prompt caching partout** (déjà Claude/Anthropic via OpenRouter), **parallel
  tool calls** dans la boucle, streaming.
- **Eval harness (PR71) câblé comme gate runtime** : un plan/une réponse passe
  l'éval avant d'agir → anti-hallucination à la couche action.
- **Cost/tokens tracking** (P2.x : étendre billing.AgentName aux 10 IA + plomber
  l'usage OpenRouter dans ReplyChunk).

## Ordre recommandé
1. **Levier 1** (fiabiliser + allumer la boucle) — le saut capability.
2. **Levier 2** (essaim parallèle) — le multiplicateur.
3. **Levier 3** (mémoire apprenante) + **Levier 4** (auto-amélioration) — le
   composé qui rend boby imbattable dans le temps.

Discipline : **profondeur avant breadth**. Allumer/fiabiliser/connecter l'existant
> ajouter des features. Chaque levier sous gate d'approbation Bibi.
