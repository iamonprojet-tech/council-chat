# AGENTS.md — Contexte pour Codex (et tout agent CLI)

Ce fichier est lu automatiquement par Codex CLI (et par convention par les autres
agents) quand il opère dans `~/council-chat`. But : que tu saches de quoi on parle
quand Bibi te contacte sur ce repo.

## boby — c'est quoi

**boby** (ex-Hermès, le repo s'appelle toujours `council-chat`) est un **cockpit
IA local personnel** de Bibi sur macOS. Chat de groupe multi-IA avec :

- Mode **direct** (1 IA), **groupe** (plusieurs IA en parallèle), **débat**
  (3 rounds + juge), **discussion** (salon dynamique avec fairness).
- Génération + validation de **work orders** (plan d'action JSON).
- **Exécution réelle** des work orders via Claude Code ou Codex (sandbox).
- **Vérification croisée** auto entre IA.
- Use case : Bibi pose une question, les IA débattent, on tranche, on exécute.

Connecteurs Tier-1 (uniquement CLI officiels) : **Claude**, **Codex**,
**Gemini**, **Kimi**. Tier-2 local : **Ollama**, **DeepSeek-r1**.
**Web-scraping refusé** par décision Bibi.

## Stack

- **Node 26 strip-only TS** (pas de compilation, Vite + tsc en check).
- **Backend** : Fastify (REST + WebSocket), `node:sqlite`, logs JSONL.
  Écoute par défaut `127.0.0.1:8787` (réseau Tailscale activable via
  `COUNCIL_HOST=0.0.0.0`).
- **Frontend** : React 19 + Vite. Build dans `dist/web/` servi par Fastify.
- **Tests** : `npm run smoke` (29 tests sur tout le socle sécu + flows).

## État courant (mis à jour 2026-05-20)

- Branche active : `feature/v0.2.1-audit-fixes`.
- HEAD vise la PR #1 sur https://github.com/iamonprojet-tech/council-chat
  (privé). Contient la v3 UI complète (sidebar + dashboard + Cmd+K +
  highlight.js + skeletons + design Apple Store) + attachments
  images/PDF + Tailscale + PWA + fixes connecteurs (Gemini, Kimi --no-thinking,
  Codex gpt-5.5).
- PR #2 `safety/fastify-static-9` : upgrade dépendance pour fix CVE
  moderate.

## Règles strictes (cf. /Users/sami/.claude/CLAUDE.md global de Bibi)

1. **Jamais de travail direct sur `main`**. Toujours une branche dédiée.
2. **Jamais `git add -A` ni `git add .`**. Paths explicites obligatoires.
3. **Jamais de secret en clair** dans : issue, commit, PR, README, doc,
   log public, commentaire. Si tu détectes un secret potentiel pendant
   un audit, écris uniquement « secret potentiel détecté » — jamais la
   valeur, jamais un préfixe.
4. **PR obligatoire** vers main. Pas de push direct sur main.
5. **Validation Bibi** obligatoire avant tout merge ORANGE ou ROUGE
   (cf. `docs/AUTOPILOT_POLICY_v0.1.md` côté repo gengis).
6. **Pas de relance** RunPod / Telegram / actions irréversibles sans
   validation Bibi explicite.

## Tes droits

- **Lecture totale** du repo.
- **Édition de code** sur ta branche dédiée. Préfixes autorisés :
  `feature/`, `fix/`, `safety/`, `refactor/`, `docs/`, `test/`, `ops/`,
  `policy/`, `codex/`. Évite `feature/v0.2.1-audit-fixes` qui est la
  branche partagée Claude/Codex en cours.
- **Commit** avec sujet impératif < 72 chars, corps détaillé.
- **PR vers main** via `gh pr create`. Toujours mentionner ce que ça
  fixe / pourquoi.

## Communication Bibi

Préférences de Bibi (non négociables) :
- **Honnêteté absolue, push-back direct, concision**. Pas de flatterie,
  pas de monologues, pas de récap inutile.
- Bibi envoie des idées **fragmentées en rafale** → consolide en plan
  avant d'attaquer le code.
- **Sessions courtes** (20-45 min). Évite les detours.
- Si tu vois un bug en lisant le code, **dis-le tout de suite** même
  si on ne te demande pas. Tu sers ses intérêts réels, pas son moral
  passager.

## Documents de référence

- `docs/SESSION_NIGHT_2026-05-20.md` — récap complet de la session
  nuit qui a livré la v3 UI.
- `docs/REVIEW_*.md` — self-audits Codex-style écrits par Claude pour
  chaque feature de la nuit.
- `docs/CONNECTORS.md` — design des connecteurs Tier-1 / Tier-2.
- `docs/AUTOPILOT_POLICY_v0.1.md` (côté repo gengis) — classification
  VERT/ORANGE/ROUGE des actions.

## Tests

Avant tout commit qui touche le backend ou un connecteur :
```bash
npx tsc --noEmit && npm run smoke && npm run build
```

29/29 PASS doit rester l'état stable.

## Higgsfield (génération images / vidéos)

Le CLI `higgsfield` est installé globalement (`/opt/homebrew/bin/higgsfield`),
Bibi déjà loggé (token persistant dans `~/.config/higgsfield/` ou similaire,
testé 2026-05-20 : compte `iamonprojet@gmail.com`, plan Ultra, ~2600 crédits).

Commandes utiles :
```bash
higgsfield model list                  # liste 16+ modèles image / 30+ vidéo
higgsfield generate cost <model> --prompt "..."   # estime le coût
higgsfield generate create <model> --prompt "..." # crée le job → renvoie job_id
higgsfield generate wait <job_id>      # poll jusqu'à fin → renvoie URL CDN
higgsfield account status              # crédits restants
```

Modèles populaires : `image_auto` (2 crédits, fallback générique),
`flux_2`, `gpt_image_2`, `cinematic_studio_2_5`, `text2image_soul_v2`,
`kling_omni_image`.

**Si tu (Codex) veux invoquer higgsfield depuis ta sandbox, il te faut le
flag réseau** :
```bash
codex exec --sandbox workspace-write \
  -c 'sandbox_workspace_write.network_access=true' \
  "Lance: higgsfield generate create image_auto --prompt '...'"
```

Sinon le sandbox bloque les sorties HTTP et tu obtiens
« Cannot reach https://fnf.higgsfield.ai/... ».

---

*Fichier maintenu par Claude Code. Toute modification = commit explicite.*
