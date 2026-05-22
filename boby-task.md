# Boby Task 4e580bbb

## Intent reçu

```json
{
  "chat_id": 860684596,
  "intent": "Fais un fichier test",
  "source": "telegram"
}
```

## TODO

S1 utilise un agent stub. Pour activer un vrai agent (claude/codex/agy),
configure `agentBuilder` dans `src/server/index.ts` après merge de la
sandbox S2 (`feat/s1-docker-sandbox`). Sans sandbox, on ne lance pas
de claude --dangerously-skip-permissions sur un prompt Telegram
(arbitrary code execution sur le VPS).
