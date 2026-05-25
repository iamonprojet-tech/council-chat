PR-NATIVE-SERVICES — Réduire dépendance services tiers (v0.95.x)

CONTEXTE
- 4 search providers déjà connectés (brave, duckduckgo, perplexity, tavily)
- TAVILY_API_KEY actif → cible réduction
- Branche: feat/pr-native-services (from main, post PR-BOBY-LAB)

PHASE 1 — ROUTING SEARCH (ROI rapide $$$)
DuckDuckGo (gratuit) → Brave (gratuit <2k/mois) → Perplexity (premium) → Tavily (fallback)
A/B logging qualité vs Tavily. Économie projetée: 70-80% des $ Tavily.

PHASE 2 — REMPLACEMENTS HAUTE-CONFIANCE (qualité ≥95%)
- Embeddings cloud → bge-large-en-v1.5 local
- STT cloud → whisper.cpp local
- TTS basique → Coqui XTTS-v2 local
- Vector DB → FAISS local (DÉJÀ fait PR-MEM-V2)

PHASE 3 — WRAP-NOT-REPLACE (mature, pas remplaçable)
Bright Data scraping, Veo 3/Sora vidéo, modèles LLM frontière closed.

DECISION RULE merge+tag v0.95.x:
- Phase 1 + A/B 100 queries (perte ≤10% vs Tavily seul)
- Phase 2 3+ services remplacés
- doc SERVICES_AUDIT.md avec économies mesurées
- cost cap $30
