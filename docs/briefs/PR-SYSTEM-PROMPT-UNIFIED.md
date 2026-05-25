PR-SYSTEM-PROMPT-UNIFIED — Injection préambule boby dans system prompt des 11 IAs council

CONTEXTE
- Repo main @ v0.85.0
- Distinction critique: IAs codeuses (tmux) lisent filesystem, IAs council (UI) reçoivent system prompt SEULEMENT
- BOBY_AGENT_CONTEXT.md (racine repo) = master prompt court (~500 tokens) à injecter dans toute IA council
- Branche: feat/pr-system-prompt-unified (from main @ v0.85.0)

OBJECTIF
Que TOUTES les 11 IAs du council (Claude/Codex/Gemini/Kimi/DeepSeek/Grok/Mistral/Qwen/Llama/GLM/boby-local) reçoivent automatiquement le préambule boby + règles + 4 principes Karpathy + pattern AutoResearch dans leur system prompt à chaque appel.

PHASES

1. CHARGEMENT DU PRÉAMBULE
- src/server/prompts/boby_context.ts : fonction loadBobyContext() qui lit BOBY_AGENT_CONTEXT.md au démarrage et cache en mémoire (re-load via signal SIGHUP ou endpoint /api/admin/reload-context)
- Fallback hardcodé si fichier absent

2. INJECTION DANS ORCHESTRATOR
- src/server/orchestrator.ts : prepend loadBobyContext() résultat au début du system prompt généré, AVANT les chunks RAG memory_v2
- Ordre final system prompt: [BOBY_CONTEXT] + [RAG_CHUNKS] + [MODE_SPECIFIC] + [USER_VARS]
- Token budget: BOBY_CONTEXT ~500 tokens, RAG_CHUNKS ~15000 max, total ~16K reste

3. APPLICATION CROSS-CONNECTORS
- Vérifier que TOUS les 11 connectors (claude-cli, codex-cli, gemini-cli, kimi-cli, deepseek_api, grok_api, mistral_api, qwen_api, llama_api, glm_api, boby-local, ollama, perplexity-chat) utilisent bien le system prompt construit par orchestrator
- Pas de connector qui fait son propre system prompt en bypassant orchestrator

4. TEST E2E
- Pour chaque IA du council, envoyer un prompt test "qui es-tu et quelles sont les 4 règles Karpathy?"
- L'IA doit citer correctement le préambule (Bibi, council, 4 principes)
- Si une IA ne sait pas répondre → diagnostic orchestrator (system prompt mal injecté)

5. TOGGLE SETTINGS UI
- Settings: "Injection préambule boby auto" (default ON, persistant)
- Settings: "Verbosity du préambule" (compact 200 tokens / standard 500 / extended 1500 avec exemples)

6. DOC + TAG v0.85.1
- docs/architecture/SYSTEM_PROMPT_FLOW.md (diagramme)
- Commit + tag v0.85.1

DECISION RULE merge+tag v0.85.1:
- Les 11 IAs du council citent le préambule sur prompt test
- Token cost incremental ≤500 tokens/appel (mesuré)
- tsc strict + smoke pass
- cost ≤ $3 (tests live)

GARDE-FOUS: pas modif safety/*. Backward compat: si BOBY_AGENT_CONTEXT.md absent, fallback hardcoded.
