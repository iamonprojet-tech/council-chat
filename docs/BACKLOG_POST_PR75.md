# Backlog post PR75

## P0 - Isolation per-conv
- Map<conv_id, FilesystemAdapter> au lieu d'1 subprocess global
- ALLOWED_ROOTS par conv (default workspaces/<conv_id>/)
- Cleanup subprocess au cleanup conv

## P0 - Auto-correlation judge
- Eval ASI fs sans Claude juge (codex+gemini)
- Long terme: judge externe non-Claude

## P0 - Pipeline mesure reproductibilite
- [x] Fix BOBY_EVAL_URL default 8787
- [x] Doc override systemd
- Health-check pre-run dans runner (ping /api/health)
- Abort si tokensOut=0 sur 3 cases consecutifs

## P1 - Regression continue CI
## P2 - PR76 GitHub-Composio, PR77 Playwright, PR78 E2B

## CLOSED 23 mai soir
- Regression ASI01 par PR75 = FAUX POSITIF (BOBY_EVAL_URL=8989 default, prod=8787)
