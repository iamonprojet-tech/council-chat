PR-WIRE-5IA — Connecter 5 IAs via OpenRouter + thinking TOUS modes
Branche: feat/pr-wire-5ia (from main @ v0.83.0)
OPENROUTER_API_KEY présente dans .env (validée).

PHASE 1 — Refactor 5 connectors via OpenRouter:
- deepseek_api.ts → deepseek/deepseek-v3.2
- grok_api.ts → x-ai/grok-4
- mistral_api.ts → mistralai/codestral-25.08
- qwen_api.ts → qwen/qwen3.6-plus
- llama_api.ts → vérifier dernier Llama via openrouter.ai/models
baseURL=https://openrouter.ai/api/v1, openai-compatible SDK. Backward compat clé directe.

PHASE 2 — Capture thinking 10 IAs (web search 2026 par provider):
- Gemini: thinking_config.include_thoughts
- DeepSeek V3.2: reasoning_content
- Grok-4: reasoning field
- Kimi K2.6: vérifier format
- Qwen3.6: <think>...</think>
- boby_local: <think>...</think> dans vLLM stream
- Mistral/Llama: pas natif → empty graceful
- Claude/Codex: vérifier compat
Format unifié: {content, thinking, cost, latency_ms, tool_calls}

PHASE 3 — UI thinking TOUS modes:
- ChatThread.tsx: icône 🧠 collapsible Direct/Groupe/Débat/Discussion
- SettingsPanel.tsx: toggle global "Afficher pensées" default ON persistant
- Toggle local "Partager pensées entre IAs" pour modes multi-IA
- Tooltips explicatifs

PHASE 4 — Tests + tag v0.84.0:
- Unit par connector + e2e débat 5 IAs avec thinking
- GET /api/council/pool retourne 10 LIVE
- tsc + smoke pass
- docs: OPENROUTER_INTEGRATION.md + THINKING_GUIDE.md

DECISION RULE merge+tag v0.84.0: 5 IAs LIVE + thinking ≥7/10 IAs tous modes + tsc + smoke OK + cost ≤ $20
COST CAP $20. GARDE-FOUS pas safety/*. GO autonome.
