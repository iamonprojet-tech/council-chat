# Runbook — Auth CLI agents (claude / codex / gemini / kimi)

## Contexte

Les 4 CLIs (claude, codex, gemini, kimi) sont utilisés par les connecteurs
boby (`claude-cli.ts`, `codex.ts`, `gemini-cli.ts`, `kimi-cli.ts`) en mode
non-interactif. Le service systemd `boby.service` les exécute sous l'user
`ubuntu` avec :

```
Environment=PATH=/home/ubuntu/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
```

`process.ts:safeEnv()` ajoute `~/.local/bin` au PATH au runtime, donc
les CLIs installés via `uv tool install`, `npm i -g`, ou `pip install --user`
sont résolvables.

## État actuel (2026-05-25)

| CLI    | Binaire systemd-visible       | Version    | Auth path                              |
|--------|-------------------------------|------------|----------------------------------------|
| claude | /usr/bin/claude (symlink npm) | 2.1.148    | ~/.claude/.credentials.json            |
| codex  | /usr/bin/codex (symlink npm)  | 0.133.0    | ~/.codex/                              |
| gemini | /usr/bin/gemini (symlink npm) | 0.42.0     | ~/.gemini/                             |
| kimi   | ~/.local/bin/kimi (uv tool)   | 1.44.0     | ~/.kimi/credentials/                   |

Toutes les paths d'auth sont dans `ReadWritePaths` du service systemd.

## Procédure re-login (auth expirée)

**NE PAS tenter automatiquement par un agent.** Chaque CLI a un flow OAuth
ou device-code interactif qui doit être lancé par Bibi dans un terminal.

### claude

```bash
# Session interactive utilisateur ubuntu
claude
# Dans la TUI : /login
# Suit le flow OAuth Anthropic, ouvre URL dans navigateur
```

Le fichier `.credentials.json` est régénéré.

### codex

```bash
codex login
# Flow OAuth OpenAI, browser
```

### gemini

```bash
gemini
# /login → Google OAuth
```

### kimi

```bash
kimi
# /login → Moonshot device-code
```

## Diagnostic santé CLI

```bash
# Test que le binaire répond
for cli in claude codex gemini kimi; do
  echo "=== $cli ==="
  timeout 8 $cli --version 2>&1
done

# Test via endpoint boby (nécessite auth session boby)
curl -X POST http://localhost:8787/api/connectors/claude/health \
     -b "hermes_session=<sid>"
```

## En cas de panne CLI dans connecteur

1. Logs boby : `journalctl -u boby -n 100 | grep -i '<cli-id>'`
2. Vérifier auth fichier présent (cf table ci-dessus)
3. Tester binaire manuel : `sudo -u ubuntu -i timeout 8 <cli> --version`
4. Si auth invalide : runbook ci-dessus
5. Si binaire absent ou cassé : `npm i -g <pkg>` ou `uv tool install <pkg>`

## Notes

- `BOBY_AGENT=claude` dans `boby.service` n'a aucun effet sur le PATH ou
  l'auth — c'est juste pour identifier l'agent runner par défaut.
- Les CLIs n'ont PAS besoin de Doppler — leur auth est dans `~/.<cli>/`.
- `ProtectHome=read-only` autorise quand même la **lecture** des
  auth files, ce qui suffit pour usage non-interactif.
