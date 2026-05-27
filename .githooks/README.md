# .githooks/ — hooks git partagés

Activé par `core.hooksPath = .githooks` (configuré en local via Phase 10).

## Hooks fournis

- **prepare-commit-msg** : ajoute automatiquement le trailer `Co-authored-by`
  selon la variable d'env de session de l'agent (`CLAUDE_CODE_SESSION`,
  `CODEX_SESSION`, `GEMINI_SESSION`, `CURSOR_SESSION`, `GH_COPILOT_SESSION`).
- **pre-commit** : bridge vers le framework `pre-commit` (`pre-commit run --hook-stage pre-commit`).
- **commit-msg** : bridge vers `pre-commit` stage commit-msg.

## Pourquoi un bridge plutôt que `pre-commit install` direct ?

`pre-commit install` écrit dans `.git/hooks/`. Comme on a redirigé
`core.hooksPath = .githooks/`, ces hooks ne sont jamais exécutés. Le
bridge ici délègue à la commande `pre-commit` directement, ce qui rend
les hooks versionnés (cross-clone, cross-agent) sans dépendre d'un
`pre-commit install` par poste de travail.

## Tester un hook localement

```bash
# tester prepare-commit-msg sans commit :
echo "feat: test" > /tmp/m
CLAUDE_CODE_SESSION=1 ./.githooks/prepare-commit-msg /tmp/m
cat /tmp/m
```
