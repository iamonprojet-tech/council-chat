PR-BOBY-LAB — Labo dissection/reproduction/amélioration OSS (v0.94.x)

CONTEXTE
Vision Bibi: module /lab pour disséquer, reproduire, améliorer outils OSS.
Capacité réaliste IAs mai 2026: ~60-65% qualité production sur reproduction de services matures.
Branche: feat/pr-boby-lab (from main, post PR-OMEGA-5).

PHASES
1. UI /lab + DB schema (4 onglets: Projects/Analyzer/Reproducer/Improver)
2. ANALYZER: clone repo OSS, parse AST tree-sitter, scan deps via syft, licence check via osv.dev
3. BENCHMARKER: bench latence/qualité/cost vs alternatives
4. REPRODUCER: clean-room reverse engineering — IA A spec, IA B code from scratch, IA C bench
5. IMPROVER: LLM scan code, génère patch upstream
6. UPSTREAM TRACKER: RSS GitHub releases, auto-PR bump si tests pass

PROJETS PRIORITAIRES À DISSÉQUER
- SearXNG (bench vs Tavily), Firecrawl OSS (vs Bright Data), Hindsight memory, ContextForge, LangGraph, LiteLLM, Browser-use

GARDE-FOUS LÉGAUX
- Check licence avant clone (LICENSE + SPDX)
- Refuse GPL/AGPL si boby reste closed
- Clean-room strict: IA reproducer ne voit JAMAIS le code original
- Attribution dans docs/lab/<project>/ATTRIBUTION.md

DECISION RULE merge+tag v0.94.x:
- UI /lab 4 onglets fonctionnels
- 1 test analyzer (SearXNG), 1 test reproducer (small utility), 1 test improver (small fix)
- doc docs/lab/LEGAL_GUIDE.md
- cost cap $40
