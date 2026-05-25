# Runbook — Upgrade boby-local context window (4096 → 32768)

## Pourquoi

Le pod RunPod sert actuellement Qwen3.6-27B via vLLM avec `--max-model-len 4096`. Sur des conversations longues (debate mode, history riche, multi-tool), le prompt dépasse 4096 tokens et vLLM retourne `context length exceeded`. Workaround actuel côté boby : `boby_local.ts` cap `max_tokens` à 1024 par défaut (max 3500). C'est une mitigation, pas un fix.

Cible : `--max-model-len 32768` (Qwen3.6 supporte natif 262K, on borne à 32K pour rester confortable sur 96GB VRAM avec batch). Permet messages riches + thinking + tool call history sans tronquer.

## Procédure (à exécuter par Bibi — accès SSH pod RunPod requis)

### 1. Identifier le container vLLM actuel

```bash
ssh <user>@<pod-ip>            # IP/port RunPod actuel (rechecker au moment du run)
docker ps | grep vllm
# Note l'image utilisée + le nom du container (ex: vllm-boby)
docker inspect <container_id> --format '{{.Config.Cmd}}'
# Récupère la commande complète pour ne changer QUE --max-model-len
```

### 2. Stop + recréer le container avec --max-model-len 32768

Commande type (adapter aux flags actuels — NE PAS changer le reste) :

```bash
docker stop vllm-boby && docker rm vllm-boby

docker run -d \
  --name vllm-boby \
  --runtime nvidia \
  --gpus all \
  -p 8000:8000 \
  -v /workspace/models:/models \
  --shm-size=16g \
  vllm/vllm-openai:latest \
  --model /models/qwen3.6-27b \
  --served-model-name boby-code \
  --max-model-len 32768 \
  --gpu-memory-utilization 0.92 \
  --tensor-parallel-size 1 \
  --enable-prefix-caching \
  --dtype bfloat16
```

**Flags à conserver impérativement** (récupérer la valeur exacte de `docker inspect` étape 1) :
- `--model`, `--served-model-name`
- `--gpu-memory-utilization` (probablement 0.90 ou 0.92)
- `--tensor-parallel-size` (1 sur single-GPU 96GB)
- `--dtype` (bfloat16)
- `--enable-prefix-caching` si présent
- Tous les `-v` volumes
- `--shm-size`

**Seul flag à changer** : `--max-model-len 4096` → `--max-model-len 32768`.

### 3. Vérifier que vLLM répond

```bash
# Sur le pod
curl -sS http://localhost:8000/v1/models | jq '.data[0]'

# Depuis le VPS (via tunnel SSH boby-vllm-tunnel)
curl -sS http://localhost:8765/v1/models | jq '.data[0]'   # adapter port si différent
```

Réponse attendue : `"max_model_len": 32768` dans le metadata du modèle.

### 4. Côté boby (VPS) — restaurer max_tokens default plus généreux

Éditer `src/server/mcp/gateway/adapters/boby_local.ts:107` :

```ts
// Avant (workaround context 4096) :
max_tokens: Math.floor(asNumber(a.max_tokens, 1024, 1, 3500)),

// Après (context 32K disponible) :
max_tokens: Math.floor(asNumber(a.max_tokens, 4096, 1, 16000)),
```

Et probablement aussi `src/server/connectors/boby-local.ts` (vérifier le default côté connector standalone).

Restart boby :
```bash
sudo systemctl restart boby
```

### 5. Sanity check end-to-end

```bash
# Direct vLLM (depuis VPS)
curl -sS http://localhost:8765/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"boby-code","messages":[{"role":"user","content":"Réponds en 3 mots."}],"max_tokens":50}'

# Via boby council (UI ou API)
# Ouvre une conv avec boby-local seul, envoie un long message (~5000 tokens) → doit répondre sans erreur context.
```

## Garde-fous

- Si VRAM OOM après upgrade (32K × batch × KV cache > 96GB libre) : baisser `--gpu-memory-utilization` à 0.85 ou désactiver prefix-caching temporairement.
- Si le pod refuse de booter avec `--max-model-len 32768` : vérifier la doc vLLM pour la version installée — certaines versions clamp à `--max-num-seqs` plus bas. Solution : ajouter `--max-num-seqs 4` ou `--max-num-batched-tokens 32768`.
- Garder la version précédente du container (renommer plutôt que `docker rm` avant test) pour rollback rapide.

## Pourquoi ce n'est pas auto

L'agent boby (côté VPS) n'a pas d'accès SSH au pod RunPod. Bibi a les credentials.

## Quand exécuter

À programmer dès que possible — c'est le seul vrai bloqueur sur les conversations longues (debate 5-tour, history riche). Le workaround `max_tokens=1024` est suffisant pour les réponses courtes mais coupe les longues réponses techniques de Qwen3.6.
