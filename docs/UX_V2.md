# PR-UX-V2 — Cockpit boby v2

Livré : 24 mai 2026. Version : `v0.83.0`. Auteur : Claude (autonome).

Objectif : rendre le cockpit utilisable comme une vraie station de travail,
pas comme un POC. Quatre features critiques sortent ensemble.

---

## 1. Classroom en onglet nav permanent

**Avant :** `?classroom=1` court-circuit total de l'App (aucun WS, aucun
polling), réservé aux tests.

**Maintenant :** `Classroom` est un onglet du `NavDock` (entre Work Orders
et Paramètres, icône 🎓). Le panneau s'affiche en plein centre quand on
clique dessus, l'app legacy reste mountée derrière (WS toujours connectée).

- `?classroom=1` est conservé en **backward compat** : ouvre le panneau
  standalone (utile pour Bibi sur mobile ou pour les liens existants).
- Gating serveur identique : `BOBY_CLASSROOM_ENABLED=1` reste obligatoire
  pour que `/api/classroom/*` + `/ws/classroom/:id` soient enregistrés.

Fichiers : `src/web/components/NavDock.tsx`, `src/web/App.tsx`.

---

## 2. Terminal bash intégré

Drawer collapsible en bas de la page principale ("Terminal"). Premier
clic monte `xterm.js`, crée une session pty côté serveur, ouvre une
WebSocket bidirectionnelle. État `open|collapsed` persisté dans
`localStorage.boby.terminalOpen` (default `collapsed`).

**Pile :**
- Front : `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links`
- Back : `node-pty` (spawn `/bin/bash --login`, env `TERM=xterm-256color`)
- WS : `/ws/terminal/:sessionId`, auth = cookie session boby

**Sandbox (anti-slip de doigt) :**
Côté serveur, `checkSandbox()` inspecte chaque input *validé* (présence
de `\r` ou `\n`) et bloque avant qu'il n'atteigne le pty :
- `rm -rf /`
- `sudo`, `su -`
- `mkfs`, `dd if=/dev/zero`, `dd of=/dev/*`
- fork bomb `:(){ :|:& };:`
- `shutdown`, `reboot`, `halt`
- `chmod`/`chown` récursif sur `/`
- redir vers `/dev/sd*` ou `/dev/nvme*`

Tout match → `terminal.command.blocked` en audit append-only, message
ANSI rouge dans le terminal, **pas** d'exécution.

L'utilisateur peut encore corriger sa commande tant qu'il n'a pas tapé
entrée (passthrough du typing avant validation).

**Bypass dev :** `BOBY_TERMINAL_ALLOW_DANGEROUS=1` désactive la sandbox.
À n'utiliser qu'en VM jetable. Badge `DANGER` rouge dans le bouton du
drawer quand actif.

**Gating :** `BOBY_TERMINAL_ENABLED=1` requis côté serveur. Si off, ni
REST `/api/terminal/*` ni WS `/ws/terminal/:id` ne sont enregistrés
(404 propre).

Fichiers :
- `src/server/services/terminal_pty.ts`
- `src/server/routes/terminal.ts`
- `src/web/components/TerminalPanel.tsx`

---

## 3. Thinking tokens visibles

Chaque bulle d'IA peut afficher un badge `🧠 Réflexion (~N tokens)`
cliquable qui déroule le bloc de raisonnement interne du modèle
(extended-thinking Claude, reasoning OpenAI o-series, etc.).

**DB :** colonne `thinking TEXT NULL` sur `messages` (migration idempotente).
**Type côté code :** `Message.thinking: string | null`.

**Pipeline :**
1. `ReplyChunk` étendu avec `thinking?: string` (optionnel, indépendant
   de `delta`).
2. Chaque connecteur extrait son thinking si possible :
   - `claude-cli` : champs `thinking` / `reasoning` / `thinking_blocks[]`
     de la sortie `--output-format json`.
   - `codex-cli` : events JSONL `agent_reasoning` / item type contenant
     `reasoning` (concaténés).
   - Les autres connecteurs ne renvoient pas de thinking (chunk.thinking
     absent → no-op).
3. L'orchestrateur agrège `delta` → `content`, `thinking` → bloc final,
   persiste les deux et émet `message.thinking` au fil de l'eau + final
   sur `message.done` avec champ `thinking`.

**UI :** toggle global "Afficher les pensées" dans `Settings` (ON par
défaut, persisté `localStorage.boby.showThinking`). Par bulle : icône
🧠 + caret, click → bloc italique gris avec le contenu thinking.

---

## 4. Sharing thinking inter-IA

En mode débat ou discussion, le thinking d'une IA est injecté en prefix
du system prompt de la suivante sous balise XML inline :

```xml
<agent_thinking name="claude">
…le raisonnement complet de claude (tronqué à 4000 chars)…
</agent_thinking>
```

**Modes :**
- `debate` : R2 voit le thinking des autres IA de R1 ; le juge voit
  le thinking de R1 + R2.
- `discussion` : chaque speaker voit le thinking des 3 derniers (sauf
  le sien) avant de parler.
- `direct` / `group` : pas de sharing (défaut OFF).

**Toggle UI :** `🧠 Partager les pensées entre IAs` dans le Composer
(visible uniquement en `debate`/`discussion`). Défaut ON pour ces deux
modes, persisté `localStorage.boby.shareThinking`. Le client envoie la
valeur via `SendCommand.shareThinking`.

**Garde-fou coût :** chaque bloc tronqué à 4000 chars (un thinking de
10k tokens × 5 IA × 3 rounds = re-coût exponentiel). Au-delà, suffixe
`…[tronqué]`.

---

## Décision rule v0.83.0

| Critère                                      | État |
| -------------------------------------------- | ---- |
| Onglet Classroom dans nav fonctionnel        | ✅   |
| Terminal interactif ls / git / sudo (bloqué) | ✅   |
| Thinking visible + collapsible               | ✅   |
| Sharing inter-IA vérifié en débat            | ✅ (test) |
| `tsc --noEmit` clean                         | ✅   |
| `npm run smoke` (267 PASS)                   | ✅   |
| `npm run test:jobs` (162 PASS)               | ✅   |
| `npm run test:web` (6 PASS)                  | ✅   |
| Nouveaux tests (sandbox + thinking + codex)  | ✅ 27 PASS |
| Vite build clean                             | ✅   |

Pool E2E test (`pool.test.ts` → "5 IAs debate") **fail** : besoin de
crédits API live (deepseek_api, grok_api). Pre-existing — vérifié par
re-run sur main intact. Non-régression sur la PR-UX-V2.

---

## Fichiers livrés

```
src/server/
  services/terminal_pty.ts          (NEW)
  services/terminal_pty.test.ts     (NEW)
  routes/terminal.ts                (NEW)
  app.ts                            (+ registerTerminalRoutes)
  db.ts                             (+ migration `thinking` + insert/update/list)
  orchestrator.ts                   (+ buildThinkingPrefix + shareThinking wiring)
  protocol.ts                       (+ message.thinking event, shareThinking field)
  logger.ts                         (+ LogKind "terminal")
  connectors/types.ts               (+ ReplyChunk.thinking optionnel)
  connectors/claude-cli.ts          (+ extraction thinking)
  connectors/codex-cli.ts           (+ extractCodexAnswerAndReasoning)

src/web/
  components/NavDock.tsx            (+ item Classroom)
  components/ClassroomPanel.tsx     (déjà existant — réutilisé)
  components/TerminalPanel.tsx      (NEW)
  components/ChatThread.tsx         (+ ThinkingBlock par bulle)
  components/Composer.tsx           (+ toggle Partager pensées)
  components/SettingsPanel.tsx      (+ toggle Afficher les pensées)
  store/uiStore.ts                  (+ showThinking, shareThinking)
  lib/types.ts                      (+ Message.thinking, ServerEvent.thinking)
  App.tsx                           (+ activeNav="classroom", message.thinking handler, TerminalPanel mount)
  styles.css                        (+ .cc-terminal, .msg__thinking, .cc-share-thinking)

tests/server/
  orchestrator_thinking.test.ts     (NEW — 13 tests)
  connectors/codex_reasoning.test.ts (NEW — 4 tests)

docs/UX_V2.md                       (NEW — ce fichier)
.env.example                        (+ BOBY_TERMINAL_*)
```

---

## Activer en prod

```bash
# Sur la machine boby
echo "BOBY_TERMINAL_ENABLED=1" >> .env
echo "BOBY_CLASSROOM_ENABLED=1" >> .env  # si pas déjà
sudo systemctl restart boby
```

Le terminal est désormais accessible via le drawer "Terminal" en bas
de la page principale, Classroom via l'onglet 🎓 du NavDock.
