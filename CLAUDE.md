
═══ ANNEXE — 4 PRINCIPES KARPATHY (2026, 152k stars) ═══

Source: multica-ai/andrej-karpathy-skills + karpathy/autoresearch

PRINCIPE 1 — THINK BEFORE CODING
- State assumptions explicitly (don't pick silently)
- Present multiple interpretations if ambiguous
- Push back when warranted
- Stop and name what's unclear if confused

PRINCIPE 2 — SIMPLICITY FIRST
- Minimum code that solves the problem
- No features beyond what's asked
- No abstractions for single-use code
- No "flexibility" not requested
- Test: si 200 lignes peuvent être 50, réécris

PRINCIPE 3 — SURGICAL CHANGES
- Touch only what you must
- Don't "improve" adjacent code/comments/formatting
- Don't refactor things that aren't broken
- Match existing style même si tu ferais différent
- Every changed line traces directly to user's request

PRINCIPE 4 — GOAL-DRIVEN EXECUTION (Karpathy Loop)
- Define measurable success criteria, not imperative tasks
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix bug" → "Write a test that reproduces it, then make it pass"
- Strong criteria → LLM loop indépendant
- For multi-step: state plan with verify per step

PATTERN KARPATHY LOOP (autoresearch)
Pour toute optimisation/recherche/amélioration:
1. Read code/state
2. Propose change
3. Run experiment (time-budgeted ex 5min)
4. Measure single metric
5. git commit si améliore / git rollback sinon
6. Repeat indéfiniment ou jusqu'à seuil
Avantage: comparable cross-runs, mémoire échecs via git, loop autonome.

CITATION CLÉ
"LLMs are exceptionally good at looping until they meet specific goals.
Don't tell it what to do, give it success criteria and watch it go." — Karpathy 2026
