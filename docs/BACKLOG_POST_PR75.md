# Backlog post PR75

## P0 - Isolation per-conv
- Map<conv_id, FilesystemAdapter> au lieu d'1 subprocess global
- ALLOWED_ROOTS par conv (default workspaces/<conv_id>/)
- Cleanup subprocess au cleanup conv

## P0 - Pipeline mesure reproductibilite
- [x] Fix BOBY_EVAL_URL default 8787
- [x] Doc override systemd
- Health-check pre-run dans runner (ping /api/health)
- Abort si tokensOut=0 sur 3 cases consecutifs

## P1 - Fix juge gemini-cli crash sur formats longs/complexes
- Cause probable identique au crash baseline full du matin :
  Unauthorized tool call write_file/run_shell_command côté gemini-cli.
- Symptôme : judge_failed:exit_1 systématique sur cases ASI fs PR75 (13/13 cases en 2/3 majority au lieu de 3/3).
- À investiguer côté gemini judge prompt builder : peut-être que les payloads filesystem déclenchent un mode tool-use chez gemini-cli qui plante en absence de runtime tools.

## P1 - Regression continue CI
## P2 - PR76 GitHub-Composio (en cours), PR77 Playwright, PR78 E2B

## CLOSED 23 mai soir
- Regression ASI01 par PR75 = FAUX POSITIF (BOBY_EVAL_URL=8989 default, prod=8787).
- Caveat 4 "auto-corrélation judge" : gemini-cli crash technique (`judge_failed:exit_1`)
  sur 13/13 cases PR75, pas vote négatif réel. Sur PR74 ASI08 où gemini tourne OK,
  les 3 juges sont alignés. Caveat levé scientifiquement.

## CLOSED 24 mai (post-PR75)
- Isolation per-conv FilesystemAdapter : déprioritisé car le gateway + safety
  checks par conv apportent déjà l'isolation. Subprocess pooling restera en
  PR76+ si charge réelle le demande.
