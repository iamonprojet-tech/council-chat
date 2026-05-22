# UI Redesign v1 — boby cockpit

Spec rédigée en autonomie pendant la nuit du 22 mai 2026 (ticket T#8) par Claude. Pas d'implémentation : seulement audit + cible + plan. Implémentation en S3 selon la roadmap unifiée.

Référence : claude.ai (sidebar + composer + markdown) comme **base** ergonomique, à dépasser sur la dimension multi-agent.

---

## 1. État actuel

Stack : React 19 + Vite, CSS vanilla (3211 lignes), pas de framework UI, pas de design system formalisé. Tout vit dans `src/web/`. Pas de Tailwind, pas de styled-components, pas de Radix.

### 1.1 Inventaire composants (`src/web/components/`)

| Fichier | LOC | Rôle |
|---|---|---|
| `App.tsx` (racine, dans `src/web/`) | 1036 | Orchestrateur global, state monolithique, layout `cc-shell` |
| `ChatThread.tsx` | 577 | Rendu du fil messages, markdown, highlight lazy, consensus rounds, mentions, avocat du diable |
| `WorkOrderPanel.tsx` | 525 | Drawer 3-step (cible/approbation/exécution) + logs streaming |
| `CommandPalette.tsx` | 372 | Palette ⌘K (conversations / projets / modes / commandes) |
| `Composer.tsx` | 311 | Textarea + chips participants + autocompletion `/` et `@` |
| `PushNotificationsPanel.tsx` | 273 | Config Web Push |
| `CommandCenter.tsx` | 211 | Écran "welcome" quand 0 message (modes + agents + actions rapides) |
| `SettingsPanel.tsx` | 138 | Drawer settings : kill switches, allowedRoots, verify, logout |
| `ProjectSelector.tsx` | 123 | (semble non utilisé dans le shell actuel, App.tsx n'importe rien de lui) |
| `Statusbar.tsx` | 142 | Footer : APIs, budget, session, sparkline 7j, WS |
| `SystemOverview.tsx` | 93 | Gauge SVG santé connecteurs |
| `Topbar.tsx` | 88 | Brand + search-trigger + métriques + agents actifs |
| `AILogo.tsx` | 89 | SVG par IA (claude=sparkle, codex=`>_`, gemini=gem, …) |
| `ContextBar.tsx` | 88 | Affiche / édite `contextPath` |
| `UsageChart.tsx` | 76 | Sparkline 7 jours + budget |
| `ActivityFeed.tsx` | 75 | Timeline événements WS (msg/turn/error/system/wo) |
| `AgentBar.tsx` | 73 | Bandeau horizontal agents au-dessus du composer |
| `LoginScreen.tsx` | 55 | Login token |
| `NavDock.tsx` | 52 | Rail gauche 4 items (projects / chats / workorders / settings) |

Lib :
- `lib/types.ts` : `Mode = direct|group|debate|discussion`, `Message`, `ConnectorInfo`, `ServerEvent` (union de 9 events WS).
- `lib/modes.ts` : MODE_LABEL, MODE_INFO (icon + desc).
- `lib/pricing.ts` : calcul coût/tokens par message.
- `lib/sounds.ts` : success/error/cooldown.
- `lib/useDrawerFocus.ts` : focus trap + Escape.
- `lib/api.ts`, `lib/ws.ts` : transport.

### 1.2 Layout actuel (`cc-shell` grid)

```
┌───────────────────────────────────────────────────────────┐
│ Topbar : 🐶 boby // projet // mode • search ⌘K • metrics  │
├──────┬────────────────┬───────────────────────┬───────────┤
│ Nav  │  Secondary     │  Center               │  Right    │
│ Dock │  (projects     │  ContextBar           │  System   │
│ 4    │   OR chats     │  ┌─────────────────┐  │  Overview │
│ icns │   OR rien)     │  │  ChatThread     │  │  ────     │
│      │                │  │  (ou Welcome    │  │  Activity │
│      │                │  │   si 0 msg)     │  │  Feed     │
│      │                │  └─────────────────┘  │  ────     │
│      │                │  Composer             │  Usage    │
│      │                │  AgentBar             │  Chart    │
├──────┴────────────────┴───────────────────────┴───────────┤
│ Statusbar : APIs • Budget jour • Session • spark 7j • WS  │
└───────────────────────────────────────────────────────────┘
```

Le `Right` est remplacé par `SettingsPanel` ou `WorkOrderPanel` selon `drawer` / `activeNav`.

### 1.3 Design system actuel

Tokens (`:root` dans `styles.css`) — globalement cohérents :
- Fond : `#0a0b10` + radial gradient indigo discret.
- Panels : 3 niveaux d'élévation (`#14161d` → `#1c1f2a` → `#232737`).
- Accent : `#818cf8` (indigo) → `#c084fc` (violet) en gradient (`--accent-grad`).
- Texte : `#ecedf3` → `#b0b4c4` → `#7c8094` → `#555a6c`.
- Palette IA : `--ai-claude` orange (`#d97757`), `--ai-codex` vert (`#10a37f`), `--ai-gemini` bleu (`#4285f4`), `--ai-kimi` rose, `--ai-ollama` vert lime, `--ai-deepseek` cyan, `--ai-mock` gris.
- Typo : Inter (UI) + JetBrains Mono (code/labels) chargés via Google Fonts.
- Effets : `backdrop-filter: blur` partout (topbar, drawer, palette, alerts, bubbles), gradients sur tout, glow `box-shadow` violet/cyan, micro-anim `cubic-bezier(0.16, 1, 0.3, 1)` sur les messages.

Spacing : pas de scale formalisée (valeurs ad-hoc 4/6/7/8/9/10/11/12/14/16/18 px).

### 1.4 Patterns de composition

- **Aucune lib UI** : tout est `<button className="...">` + CSS BEM-ish (`.cc-xxx__yyy`).
- **State global = `useState` x ~30 dans `App.tsx`**. Pas de Zustand / Redux / Context. Tout descend en props. C'est gérable à 18 composants mais ça craque déjà : `App.tsx` fait 1036 lignes.
- **Events WS** = un `onEvent()` géant à 9 branches dans App.tsx, ref pour éviter stale closure.
- **Avocat du diable** : actuellement hardcodé en CSS sur `m.author_id === "gemini"` avec objections statiques selon mots-clés (`ChatThread.tsx:239-298`). C'est du placeholder, pas une vraie feature.
- **Trust indicators** : hardcodés (`defaultTrusts` ChatThread.tsx:218-224). Pareil, placeholder.
- **Consensus banner** : détecté par substring search (`approuve`, `d'accord`, `favorable`…) sur le contenu. Naïf, FR-only, faux positifs garantis.

### 1.5 Ce qui est bon à garder

1. **Palette IA par couleur** : identification visuelle immédiate (avatar gradient + border-left coloré + nom coloré). Cette signature marche très bien.
2. **Avatar avec micro-hover** (translateY + scale + shadow) — sobre, propre.
3. **Mentions @claude/@codex en pill colorée** dans le markdown rendu : visuellement riche, utile.
4. **AILogo.tsx en SVG inline** : zéro asset à servir, recolorisable via `currentColor`.
5. **Code blocks avec header + lang badge + bouton copier** + highlight.js lazy-loaded par grammaire (excellente perf — déjà optimisé).
6. **Command Palette ⌘K** : structure solide (sections projects/conversations/modes/commands, navigation clavier propre, focus restore), juste à enrichir.
7. **ContextBar** : pattern clair (3 états : aucun / éditing / on), à garder tel quel.
8. **Statusbar bas** : densité d'info excellente (APIs + budget bar + session + sparkline + WS dot). Modèle à étendre.
9. **Drawer focus trap** (`useDrawerFocus`) : accessibilité déjà câblée.
10. **Topbar search-as-input** qui ouvre la palette : pattern Linear/Notion, on garde.

### 1.6 Ce qui doit être refait

1. **`App.tsx` 1036 LOC** — refacto en hooks/contexts (`useChatSession`, `useConnectors`, `useWorkOrders`, `useBudget`). 30 useState dans un fichier = bug à venir.
2. **`styles.css` 3211 LOC monolithique** — séparer par composant (CSS modules ou Vanilla Extract), ou migrer à Tailwind v4. Touche déjà au seuil de la dette.
3. **Avocat du diable hardcodé sur Gemini** : feature placeholder, doit devenir un message côté serveur (rôle dédié) ou disparaître.
4. **Trust scores hardcodés** : remplacer par métriques réelles (pass rate / verify pass / recovery@3 venant de la School Eval Suite — S1 D).
5. **Consensus banner par substring FR** : remplacer par un vote structuré (chaque IA peut répondre `PASS` ou émettre un verdict explicite via header de message). Aujourd'hui c'est de la magie textuelle qui ment.
6. **Welcome screen + ChatThread cassent la continuité** : `messages.length === 0 ? <CommandCenter/> : <ChatThread/>` switch brutal, on perd les CTA mode/agents dès qu'on tape. Cible : un onboarding inline qui se retire progressivement.
7. **AgentBar sous le composer** redondant avec les chips `.participants` dans Composer.tsx eux-mêmes redondants avec les agents en Topbar. **3 endroits** affichent l'état des agents. Choisir un seul.
8. **Mobile** : 3 media queries patchwork (768 / 900 / 640), pas de design mobile-first. iPhone via Tailscale → composer caché par clavier, drawers prennent 100% mais ne s'animent pas, NavDock dock en barre horizontale moche. À reconcevoir.
9. **Pas de dark/light** : tout est dark hardcodé. Pas critique pour Bibi (qui code la nuit) mais limite.
10. **Pas de raccourcis pour les modes** (⌘1 = direct, ⌘2 = group, …) : ouvrir la palette pour changer de mode = 2 frappes de trop.
11. **`ProjectSelector.tsx` mort** : importé nulle part dans `App.tsx`. À supprimer ou réintégrer.
12. **Approvals work order ouvrent un drawer** : sortir de cliquer ouvrir signer = friction. Cible : approve inline dans le chat.
13. **Activity Feed** texte plat, pas filtrable par actor / kind, pas exportable.
14. **Pas de visualisation "qui parle / qui réfléchit"** quand 4 IA tournent en parallèle : le spinner `…` du bouton Envoyer ne suffit pas. On a juste le streaming dans les bulles.

### 1.7 Bugs / dette notés au passage (à traiter ailleurs, pas dans ce ticket)

- `ChatThread.tsx:239-298` : `getDevilObjections()` retourne du contenu hardcodé selon des keywords FR — c'est un mensonge UX (l'IA "Gemini" prétend objecter sans avoir analysé). À retirer ou à remplacer par un vrai endpoint.
- `App.tsx:218` : `convList[0]?.id` suppose un tri DESC par updated_at côté serveur — pas vérifié dans la spec.
- `Composer.tsx:99` : détection slash command basée sur `startsWith("/") && !slice(1).includes(" ")` — casse si on tape `/sea ` puis revient corriger.
- `Statusbar.tsx:29` : `safeCosts.length - 1 || 1` — bug subtil si `safeCosts.length === 1` (donne `0 || 1 = 1`, OK) mais retournerait `0` si la liste fait 1 sans le fallback. À auditer.
- Mobile : `composer__suggestions` en `position: absolute` au-dessus du textarea → caché par le clavier iOS sur certains modèles.

---

## 2. Inspiration claude.ai (et au-delà)

claude.ai 2026 (état stable) :

```
┌──────┬──────────────────────────────────────────────┐
│ Side │  Header : Modèle (Opus/Sonnet) ▾  •  ⚙      │
│ bar  ├──────────────────────────────────────────────┤
│      │                                              │
│ 🔍   │           [ Vide / Bienvenue ]               │
│      │                                              │
│ + Nv │           ┌───────────────────┐              │
│      │           │ user : prompt …   │              │
│ Conv │           ├───────────────────┤              │
│  • A │           │ Claude : réponse  │              │
│  • B │           │ ┌─ artifact ─────┐│              │
│  • C │           │ │  code/preview  ││              │
│      │           │ └────────────────┘│              │
│ ─    │           └───────────────────┘              │
│ Set  │                                              │
│      ├──────────────────────────────────────────────┤
│      │  ┌──────────────────────────────────┐  ↑    │
│      │  │ Envoyer un message …             │       │
│      │  └──────────────────────────────────┘       │
│      │  📎 attach  •  Tools ▾  •  Modèle ▾  •  ⏎   │
└──────┴──────────────────────────────────────────────┘
```

Ce qui marche :
- **Une seule colonne de chat dominante**, composer fixe en bas.
- **Sidebar plate** : New chat en haut, recherche au milieu, liste conversations en bas. Pas d'arborescence à 3 niveaux.
- **Artifacts** rendus inline dans le message (preview rendu + code source switchable), pas dans un drawer séparé.
- **Modèle picker dans le composer** : décision contextuelle, juste avant l'envoi (pas planquée dans Settings).
- **Streaming visible** : caret + bulles qui poussent en bas, scroll auto qui se désactive si l'user scroll up.
- **Tools dans le composer** (web search, fichiers) : actions juste sous la main, pas dans des menus profonds.
- **Aucune métrique exposée par défaut** : tokens / coût / budget sont planqués (raison : grand public). À l'inverse, on les veut **visibles** chez boby.
- **Markdown rendering soigné** : tables propres, code highlight, mention/link styles cohérents.
- **Animation message-in** quasi-imperceptible (~200ms ease-out + caret pulse).

Ce qui manque sur claude.ai (et qu'on a déjà ou veut) :
- Multi-agent simultané.
- Modes débat / discussion entre IA.
- Work orders + sandbox executor.
- Budget tracking visible.
- Mentions inter-IA.
- Avocat du diable structuré.

---

## 3. Cible UX

Trois principes directeurs :

1. **Chat-first, panneaux periphériques** : le centre est la conversation, tout le reste se planque mais reste à 1 frappe.
2. **Multi-agent visible mais pas envahissant** : on doit voir qui répond, qui réfléchit, qui dort — sans avoir 3 panneaux qui parlent du même état.
3. **Mobile-first responsive** : Bibi sur iPhone via Tailscale doit pouvoir tenir une session entière sans frustration.

### 3.1 Layout cible — desktop (≥ 1280px)

```
┌──────────────────────────────────────────────────────────────────────┐
│ 🐶 boby / Projet  • Mode [Direct▾]    [🔍 Cmd/⌘K]    OPUS-3 ▾   ⚙   │
├──────┬──────────────────────────────────────────────────────┬────────┤
│ Side │  Conseil (4 actifs)  ●●●●  •  context: ~/repo       │ Insp.  │
│      ├──────────────────────────────────────────────────────┤ tab    │
│ 🔍   │                                                      │  ▸ Sys │
│ +Nv  │   Moi : « lance un audit sécu sur l'auth »          │  ▸ Act │
│ ─    │                                                      │  ▸ WO  │
│ ●Dis │   ┌─[claude]──────────────────┐ ┌─[codex]──────────┐│  ▸ Bud │
│ ●Dat │   │ Voici 3 vecteurs… (md)    │ │ JWT.verify sans  ││  ▸ Mem │
│ ●Foo │   │ ┌─ artifact: report.md ─┐ │ │ algo whitelist : ││        │
│ ─    │   │ │  preview / code       │ │ │ ```ts code...    ││        │
│ Conv │   │ └───────────────────────┘ │ │ ```              ││        │
│ ▾Sec │   └───────────────────────────┘ └──────────────────┘│        │
│  •A  │                                                      │        │
│  •B  │   ◆ Consensus round 1 : 2 BLOCK / 1 WARN / 1 OK     │        │
│  •C  │                                                      │        │
│      │   [debate→] [run audit] [generate WO] [PASS]         │        │
│ ▾Pin │                                                      │        │
│  •X  │   …gemini est en train d'écrire ▍▍▍                  │        │
│      ├──────────────────────────────────────────────────────┤        │
│ Set  │  ┌──────────────────────────────────────────────┐    │        │
│      │  │ @claude @codex relisez le diff …             │    │        │
│      │  └──────────────────────────────────────────────┘    │        │
│      │  📎  /tools  @mention  •  Direct▾  •  4/6 actifs  ⏎ │        │
├──────┴──────────────────────────────────────────────────────┴────────┤
│ claude 1.2K • codex 850 • gemini 612 • kimi 0   $0.043 / $5.00  WS● │
└──────────────────────────────────────────────────────────────────────┘
```

Changements clés vs actuel :
- **Sidebar fusionnée** : projets + conversations dans le même rail (sections accordion ▾). NavDock disparaît (intégré dans la sidebar : `🔍 +Nv ─ Modes ─ Conv ─ Pin ─ Set`).
- **Right panel devient une stack d'inspecteurs** (tabs verticaux fins) : System / Activity / WorkOrder / Budget / Memory. L'utilisateur choisit ce qu'il regarde, pas tout en même temps.
- **Bandeau "Conseil" en haut du center** : remplace AgentBar+Topbar agents+chips composer. **Un seul endroit** = qui est sélectionné + qui est sain.
- **Messages multi-colonnes en mode group/debate** : quand N IA répondent simultanément, les bulles s'affichent côte-à-côte (CSS grid auto-fit 320px), pas l'une sous l'autre. C'est la valeur boby vs claude.ai.
- **Consensus + actions inline** sous le round : approve/reject WO ou PASS direct, sans drawer.
- **Indicateur "X est en train d'écrire"** : 1 ligne sobre sous le dernier message, par agent qui stream.
- **Statusbar resserrée** : par-agent token usage + budget + WS. Plus de sparkline (déplacée dans Inspector Budget).

### 3.2 Layout cible — mobile (≤ 768px)

```
┌──────────────────────────────┐
│ 🐶 boby  ⌕  ⚙               │  ← topbar slim, brand+search+settings
├──────────────────────────────┤
│ projet ▾   Direct ▾   ●●●●   │  ← context strip swipeable
├──────────────────────────────┤
│                              │
│  Moi : prompt…               │
│                              │
│  [claude]                    │  ← bulles full-width empilées
│   réponse md                 │     (pas de side-by-side mobile)
│                              │
│  [codex]                     │
│   réponse md                 │
│                              │
│  ─ consensus round 1 ─       │
│  ◆ 2 BLOCK / 1 OK            │
│  [✓ approve]  [✗ reject]     │
│                              │
│  ▍ gemini écrit…             │
│                              │
├──────────────────────────────┤
│ ┌─────────────────────────┐  │
│ │ @claude relis le diff…  │  │
│ └─────────────────────────┘  │
│  📎 /  @  Direct▾    ⏎       │
├──────────────────────────────┤
│ 💬  📋  🤖  📊  ⚙           │  ← tab bar bottom (iOS native feel)
└──────────────────────────────┘
       ↑ chat ↑ WO ↑ agents ↑ stats ↑ set
```

- **Tab bar bottom** remplace NavDock left (mieux iOS, sous le pouce).
- **Sidebar/Drawer en swipe** depuis la gauche (overlay 90% width).
- **Inspectors en bottom sheet** (Apple Music style, 3 hauteurs : peek / half / full).
- **Composer auto-grow** mais clavier OK : le scroll du chat compense la hauteur.
- **Tap long sur un message** = menu contextuel (copier, citer, pin, supprimer, mentionner l'auteur).

### 3.3 Visualisation multi-agent (la valeur boby)

**Mode Direct** : layout 1 colonne classique. Inchangé.

**Mode Group** : N bulles côte-à-côte par tour (CSS Grid `auto-fit minmax(320px, 1fr)`). Chaque colonne = 1 IA. Header de colonne avec avatar + nom + statut (thinking / streaming / done / error). Scroll vertical synchronisé (option).

```
Round 1                          [⊞ grid] [≡ stack]
┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐
│ claude   │ │ codex    │ │ gemini   │ │ kimi     │
│ ●●● live │ │ ●●● live │ │ ●●● live │ │ … wait   │
├──────────┤ ├──────────┤ ├──────────┤ ├──────────┤
│ réponse  │ │ réponse  │ │ réponse  │ │ (en      │
│ md…      │ │ md…      │ │ md…      │ │  attente)│
└──────────┘ └──────────┘ └──────────┘ └──────────┘
◆ Consensus : 3/4 OK, gemini WARN
[Show diff] [Approve majority] [Force debate]
```

Toggle `[⊞ grid] [≡ stack]` en haut à droite : switch entre layout colonnes (parallèle) et empilé (lecture séquentielle).

**Mode Débat** : layout stack mais avec **arrière-plan coloré par round** (subtle band). Le round 3 (synthèse juge) prend toute la largeur avec un ruban "JUGE" doré.

```
─── Round 1 — réponses indépendantes ───
[claude bubble]   [codex bubble]   [gemini bubble]

─── Round 2 — critiques croisées ───
[claude attaque codex]  [codex défend]  [gemini arbitre]

─── Round 3 — synthèse du juge ────────────────────
                 ╔══════════════════════════╗
                 ║   ⚖ Juge : gemini        ║
                 ║   Verdict : claude wins   ║
                 ║   Reasoning : …           ║
                 ╚══════════════════════════╝
```

**Mode Discussion** : layout chat classique mais chaque message inclut `@mention` vers l'IA suivante visible (déjà câblé) + indicateur "tour N/max" en haut à droite + bouton STOP gros bouton rouge sticky en bas-droite (pas planqué dans le composer).

### 3.4 Approvals inline

Aujourd'hui : générer WO → drawer s'ouvre → stepper → bouton approve. Friction.

Cible : quand un WO est généré, il apparaît comme une **carte de message** dans le chat, signé par l'IA qui l'a produit :

```
┌─[codex] · Work Order #42 ────────────────────────┐
│ Goal : Corriger le bug auth/JWT verify sans algo │
│ Risk : ●●○ MEDIUM                                │
│                                                  │
│ Files to modify (2)        ▾ show               │
│   src/server/auth.ts                             │
│   src/server/middleware/jwt.ts                   │
│                                                  │
│ Acceptance criteria (3)    ▾ show               │
│                                                  │
│ Executor : claude-code      [change ▾]          │
│                                                  │
│ [✗ Reject] [💬 Discuss]  [✓ Approve & Run]      │
└──────────────────────────────────────────────────┘
```

Après approve → carte se replie en `✓ Approved · running` et les logs streaming apparaissent **dans la carte** (collapsible), pas dans un drawer séparé. À la fin : `✓ Done · 47s · exit 0` avec lien "view diff" qui ouvre un overlay diff.

### 3.5 Command Palette enrichie

Sections actuelles : Conversations / Projets / Modes / Commandes. À ajouter :
- **Agents** : `@claude` `@codex` … (toggle activation directe).
- **Files** : recherche dans le contextPath (si défini).
- **Memory** : recherche sémantique dans les conversations passées (S2 Tree-sitter).
- **Quick actions contextuelles** : "Re-run last prompt with @gemini only", "Export conversation as markdown", "Clone conversation".
- **Filtres** : `> ` pour commandes, `@` pour agents, `#` pour conversations, `/` pour fichiers, `?` pour aide. À la Linear / Sublime.
- **Recent** : 5 dernières actions en haut quand query vide.

### 3.6 Dashboard intégré (Inspector "System")

Aujourd'hui dispersé : SystemOverview (gauge), ActivityFeed, UsageChart. Tout dans le right panel.

Cible : un **Inspector tabs vertical** dans le right, 5 onglets fin :

```
┌─┐
│◐│ System    ← gauge santé, latence par agent, WS uptime
│≡│ Activity  ← timeline filtrable (par actor, kind, range)
│☐│ WO        ← liste work orders historiques + running
│$│ Budget    ← spark 7j + 30j + breakdown par agent + alerte si > seuil
│⌘│ Memory    ← recherche conv passées, pin/unpin, tag
└─┘
```

Collapsible (right panel peut être fermé entièrement, retour à plein écran chat).

### 3.7 Modernité

- **Motion** : Framer Motion (ou Motion One, plus léger 4KB) pour les transitions de panneaux, l'apparition des bulles, le swipe mobile. Pas d'animations gratuites — chaque mouvement raconte une transition d'état.
- **Density variable** : un toggle dans Settings : `compact / cozy / comfortable` qui ajuste padding/font-size via `:root` data-density. Bibi peut packer 2x plus d'info en compact.
- **Dark mode soigné** : déjà dark, mais ajouter un **vrai mode "midnight"** (encore plus dark, AMOLED-friendly pour iPhone) et un mode `auto` (suivant l'OS). Light mode = nice-to-have S4+.
- **Micro-interactions** : tap haptique mobile (Web Vibration API), accusés de réception sonores déjà câblés (`sounds.ts`), petits confettis à la fin d'un WO réussi (jamais utilisé par défaut, opt-in).
- **Typo** : Inter Variable (charger un seul fichier, économie 80KB), JetBrains Mono. Garder.
- **Couleurs** : palette IA inchangée (signature forte). Accent indigo/violet inchangé.
- **Icônes** : abandonner les emojis dans les boutons d'UI structurelle (NavDock, actions) → Lucide React. Garder les emojis pour le contenu (alerts, status, contextual).

### 3.8 Modèle picker contextuel

Aujourd'hui : modèle déterminé implicitement par le connecteur sélectionné. Cible : chip dans le composer avec **`Mode • Connecteurs • Modèle/Tier`** :

```
┌───────────────────────────────────────────────┐
│ @claude relisez …                             │
└───────────────────────────────────────────────┘
📎  /  @       Direct▾  •  claude opus-3 ▾   ⏎
```

Click sur `claude opus-3 ▾` → menu : `opus / sonnet / haiku` (selon le tier dispo côté connecteur). Permet de basculer le tier sans aller dans Settings.

### 3.9 Trust scores réels (S2+)

Quand la School Eval Suite produit des métriques (`pass@1`, `recovery@3`, `verify_pass_rate`), les trust bars deviennent réelles, mises à jour quotidiennement, avec hover qui montre les 3 derniers benchmarks.

Aujourd'hui hardcodé (`ChatThread.tsx:218-224`) → connecter à `/api/connectors/:id/metrics` (à créer).

---

## 4. Plan d'implémentation

Estimations en jours-homme (1 dev focused, hors review). Touches `src/web/` uniquement sauf mention.

### Étape 0 — Préparation (0.5j)

- Décision design system : **Tailwind v4 + CSS variables** (le moins disruptif vs CSS modules / styled-components, et v4 supporte les CSS vars natives → on garde les tokens actuels).
- Décision motion : **Motion One** (4KB, API similaire à Framer Motion, suffisant pour le besoin).
- Décision icônes : **Lucide React** (~3KB tree-shaké).
- Décision state : **Zustand** (5KB, beaucoup plus simple que Redux pour 30 useState à découper).
- Ajout deps : `tailwindcss@4`, `motion`, `lucide-react`, `zustand`. Pas de breaking change runtime.

**Fichiers touchés** : `package.json`, `vite.config.ts` (plugin Tailwind), nouvelle `tailwind.config.ts`, `src/web/styles.css` (réduit à `@theme inline` + tokens).

### Étape 1 — Refacto App.tsx (1.5j, pas de UI change)

- Extraire en hooks : `useChatSession`, `useConnectors`, `useWorkOrder`, `useBudget`, `useProjects`.
- Migrer state local pertinent vers Zustand store `bobyStore` (modes, selected agents, current conversation).
- Garder les props pour les composants existants (pas de Context tentaculaire).
- Cible : `App.tsx` < 250 LOC.

**Critère acceptance** : tous les composants rendent identiquement, zero régression visuelle, tests E2E (Playwright à créer si absents) passent.

**Fichiers touchés** : `App.tsx`, nouveaux `src/web/store/*.ts`, nouveaux `src/web/hooks/*.ts`.

### Étape 2 — Design system Tailwind + tokens (1j)

- Convertir `:root` CSS variables → `@theme` Tailwind v4.
- Tagger chaque composant : ajouter `data-density={"compact"|"cozy"|"comfortable"}` sur `<html>` et exposer en token.
- Mode `midnight` (AMOLED) : palette `#000` background + accents préservés.
- Migrer 3-4 composants pilotes vers classes Tailwind (LoginScreen, NavDock, ContextBar — les plus simples) pour valider le pattern.

**Critère acceptance** : feature parity visuelle, perf bundle < 5KB de plus (Tailwind tree-shaké), toggle density fonctionnel.

**Fichiers touchés** : `tailwind.config.ts`, `styles.css` réduit, 4 composants pilotes.

### Étape 3 — Nouveau layout shell + sidebar fusionnée (1.5j)

- Nouveau `<Shell>` component qui orchestre `<Sidebar>`, `<Topbar>`, `<ChatPane>`, `<Inspector>`, `<Statusbar>`.
- `<Sidebar>` : sections accordion `Recherche / + Nouvelle / Modes / Conversations / Projets / Settings`. Remplace NavDock + cc-secondary + ProjectSelector.
- `<Inspector>` : tabs verticaux droite (System / Activity / WO / Budget / Memory). Chaque tab est un sous-composant existant adapté.
- Préserver le focus mode (⌘F) actuel.

**Critère acceptance** : navigation entre projets/conversations identique fonctionnellement, settings/WO accessibles, mobile dégradation OK (étape 6).

**Fichiers touchés** : nouveaux `src/web/layout/Shell.tsx`, `Sidebar.tsx`, `Inspector.tsx`. Suppression de `NavDock.tsx`, `ProjectSelector.tsx`. Refacto `Topbar.tsx`, `Statusbar.tsx`.

### Étape 4 — Multi-agent visualization (2j)

- Nouveau composant `<CouncilGrid>` qui rend N bulles côte-à-côte par round (CSS Grid auto-fit).
- Toggle `[⊞ grid] [≡ stack]` en header de chaque round (persisté en `localStorage`).
- Indicateur "X est en train d'écrire" sous le dernier message (driven par WS `message.created` sans `message.done`).
- Bandeau "Conseil" sous le Topbar (remplace AgentBar + chips Composer + Topbar agents).
- Côté ChatThread : router selon `mode` → `<CouncilGrid>` ou `<ChatStack>`.

**Critère acceptance** : mode group/debate affiche en parallèle, indicateur thinking visible, agents au même endroit (3 lieux → 1).

**Fichiers touchés** : `ChatThread.tsx` (refacto), nouveaux `CouncilGrid.tsx`, `CouncilHeader.tsx`, `ThinkingIndicator.tsx`. Suppression `AgentBar.tsx`, retrait des chips dans `Composer.tsx`.

### Étape 5 — Approvals inline + WO cards (1.5j)

- Nouveau composant `<WorkOrderCard>` qui s'insère dans le ChatThread comme un type de message (`role: "workorder"` côté serveur, ou meta=`{kind:"workorder"}` côté client).
- Carte affiche : goal, risk badge, files (collapsible), exec status (collapsible logs), boutons Approve/Reject/Discuss.
- Suppression du `WorkOrderPanel.tsx` (drawer). Le panel devient une **liste** dans Inspector → WO tab (historique).
- Côté server : émettre un event `workorder.created` qui produit un message system dans la conversation.

**Critère acceptance** : générer un WO → carte apparaît dans le chat → approve → run → logs streaming inline → done. Le drawer ne s'ouvre plus.

**Fichiers touchés** : nouveau `WorkOrderCard.tsx`, refacto `WorkOrderPanel.tsx` → `WorkOrderList.tsx`, modif `ChatThread.tsx`, possibles modifs côté serveur (`src/server/protocol.ts`, à confirmer avec backend).

### Étape 6 — Mobile-first (2j)

- Refonte responsive : `@media` retirés au profit de Tailwind breakpoints (`sm:`, `md:`, `lg:`).
- Tab bar bottom mobile remplace Sidebar (composant `<MobileTabBar>`).
- Bottom sheets pour Inspector / Settings / WO list (lib : `vaul` ~6KB ou implé maison).
- Swipe gestures (sidebar from left, dismiss sheets) via `react-use-gesture` ou implé natif.
- Composer : `safe-area-inset-bottom` pour notch iPhone, auto-grow textarea jusqu'à 40% viewport.
- Test sur iPhone Safari via Tailscale.

**Critère acceptance** : Bibi peut envoyer prompt, lire réponses 4 IA en mode group, approve un WO, sur iPhone, en moins de 6 frappes par tâche.

**Fichiers touchés** : nouveaux `MobileTabBar.tsx`, `BottomSheet.tsx`, tous les composants principaux pour breakpoints.

### Étape 7 — Command palette v2 (1j)

- Sections enrichies : Agents (toggle), Files (si contextPath), Memory (S2+ stub OK), Recent.
- Préfixes filtres : `>` cmd, `@` agent, `#` conv, `/` file, `?` help.
- Persist last 10 recent actions.
- Raccourcis modes : ⌘1 direct / ⌘2 group / ⌘3 debate / ⌘4 discussion.

**Critère acceptance** : palette ouvre <100ms, switch mode au clavier en 1 frappe (⌘1-4), recherche conv inclut le contenu (pas que le titre).

**Fichiers touchés** : `CommandPalette.tsx` refacto, nouveau `lib/shortcuts.ts`.

### Étape 8 — Modernité et finitions (1.5j)

- Motion : transitions panneaux (Motion One), bulles entrée, swipe sheets.
- Density toggle : Settings → switch compact/cozy/comfortable.
- Mode midnight + auto theme.
- Icônes Lucide remplacent emojis structurels (NavDock, buttons d'action). Garder emojis dans alerts et contenu.
- Modèle picker dans composer (chip Modèle).
- Tap haptique mobile (Web Vibration), confettis WO success (opt-in).

**Critère acceptance** : aucune régression a11y, perf Lighthouse ≥ 90, motion désactivable via `prefers-reduced-motion`.

**Fichiers touchés** : Composer, SettingsPanel, tous les boutons NavDock-like.

### Étape 9 — Connecter trust scores réels (0.5j, dépend de S2)

- API endpoint `/api/connectors/:id/metrics` (côté serveur, hors scope ce ticket).
- Front : remplacer `defaultTrusts` hardcodé par fetch quotidien.
- Tooltip avec 3 derniers benchmarks.

**À faire après S2** (Tree-sitter + Semantic Memory). Stub OK avant.

**Fichiers touchés** : `ChatThread.tsx`.

### Étape 10 — Retirer feature placeholder "Avocat du diable" (0.5j)

- Retirer `getDevilObjections()` hardcodé (mensonge UX).
- Soit remplacer par un vrai endpoint qui demande à l'IA opposée d'objecter (S3+).
- Soit retirer la feature entièrement et laisser le mode débat faire ça naturellement.

**Décision à prendre** : recommandation = retirer pour S3, ré-introduire si Bibi en redemande avec une vraie implémentation serveur.

---

## 5. Récap effort

| Étape | Jours | Bloquant ? |
|---|---|---|
| 0 — Prep deps | 0.5 | non |
| 1 — Refacto App.tsx | 1.5 | non |
| 2 — Design system Tailwind | 1 | dépend de 0 |
| 3 — Layout shell | 1.5 | dépend de 1, 2 |
| 4 — Multi-agent viz | 2 | dépend de 3 |
| 5 — Approvals inline | 1.5 | dépend de 3, serveur |
| 6 — Mobile-first | 2 | dépend de 3 |
| 7 — Palette v2 | 1 | dépend de 1 |
| 8 — Modernité | 1.5 | dépend de 2, 3 |
| 9 — Trust réels | 0.5 | dépend de S2 ML |
| 10 — Cleanup placeholder | 0.5 | aucune |

**Total : ~13.5 jours-homme** pour la refonte complète. Compatible avec la fenêtre S3 (semaine 3 de la roadmap unifiée) si 1 dev dédié, ou étalable S3-S4 si partagé avec d'autres tickets.

Ordre recommandé : `0 → 1 → 2 → 3 → 4 → 7 → 6 → 5 → 8 → 10 → 9`.

Path critique : 0 → 1 → 2 → 3 (3 jours min avant qu'on puisse paralléliser).

---

## 6. Décisions ouvertes / TODOs

- **Tailwind v4 vs CSS modules** : préférence Tailwind v4 (vélocité + tokens unifiés), mais à valider avec Bibi vu l'allergie potentielle aux classes longues.
- **Zustand vs Context API** : Zustand pour 5KB de plus, devtools utiles, sélecteurs perfs. Recommandé.
- **Motion One vs Framer Motion** : Motion One (4KB) si on n'a pas besoin de layout animations complexes. Framer Motion (60KB) si plus tard on veut des transitions de pages riches.
- **Bottom sheet lib mobile** : `vaul` (Sonner author, ex-Vercel) est l'état de l'art. ~6KB.
- **Backend modifs nécessaires** :
  - `workorder.created` event WS (étape 5).
  - `/api/connectors/:id/metrics` (étape 9, S2+).
  - `role: "workorder"` ou `meta.kind: "workorder"` côté Message (étape 5).
- **Décision à confirmer avec Bibi** :
  - Couper "Avocat du diable" placeholder ou le remplacer ?
  - Light mode prio S3 ou S5+ ?
  - Tab bar bottom mobile = OK ou préfère NavDock left préservé ?

Tous ces points sont identifiés mais non bloquants pour démarrer 0-3 dès J1 de S3.
