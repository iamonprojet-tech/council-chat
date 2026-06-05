# INVENTAIRE BOBY — etat au 2026-06-05

Version : v0.99.0-139-ge3a393f (HEAD e3a393f) | Service : ACTIF (myboby.org -> 200, local 8787 -> 200)
Legende : [OK] marche / connecte   [~] partiel   [X] casse / faux   [NON] pas connecte

------------------------------------------------------------------------

## 1. CE QU'EST BOBY

Cockpit IA personnel mono-utilisateur (proprietaire : Bibi). Multi-agents : un
conseil de 7 IA cloud, un moteur de build, une boucle agentique, une gateway
d'outils (MCP), un terminal VPS, et un harnais offensif (war_machine).

- Stack : Node 22 (TS strip-only) + Fastify, node:sqlite, React 19 + Vite,
  logs pino JSONL, audit hash-chain SHA256.
- Infra : VPS OVH Ubuntu 24.04, expose via Cloudflare Tunnel sur myboby.org,
  service systemd sandboxe (ProtectHome/ProtectSystem).
- Acces : web (myboby.org) + bot Telegram.

## 2. DEPLOIEMENT (verifie aujourd'hui)

- [OK] Service boby.service : ACTIF
- [OK] API locale 127.0.0.1:8787/api/health -> 200
- [OK] Front public https://myboby.org -> 200
- [OK] Version v0.99.0 + 139 commits (HEAD ge3a393f)

## 3. LE CONSEIL MULTI-IA (connecteurs)

ACTIFS (7 IA + utilitaires) — verifie dans registry.ts :
- [OK] Claude   (CLI Max, claude-opus-4-8)
- [OK] Codex    (CLI, gpt-5.5)
- [OK] Gemini   (CLI, gemini 2.5/3 pro)
- [OK] Kimi     (CLI, K2.6)
- [OK] DeepSeek (API / OpenRouter, deepseek-v4-pro)
- [OK] Grok     (API, grok-build)
- [OK] MiniMax  (API, M2.7 / m3)
- [OK] Mock     (tests)

NON CONNECTES (soft-removed le 2026-06-04, code conserve mais commente) :
- [NON] Mistral
- [NON] Qwen
- [NON] GLM
- [NON] boby-local (vLLM local — endpoint non provisionne, mode simulation)
- [NON] Perplexity

## 4. CAPACITES COEUR

- [~] Boucle agentique (src/server/agentic/) : CONSTRUITE + flag agentic.loop.enabled
      = TRUE en prod (verifie en DB). MAIS aucune surface UI pour LANCER/piloter
      un run depuis le cockpit. AgenticRunsPanel liste et approuve, ne cree pas.
- [~] Moteur builder (src/server/engine/) : CONSTRUIT + flag engine.enabled = TRUE.
      Cycle plan->execute->verify->patch. MAIS l'endpoint approve-plan renvoie 501
      (gate de plan non implementee) et /api/engine/run ne passe pas de participants
      (pas de phase council en REST).
- [OK] Conseil (modes Direct/Discussion/Debat/Groupe/Boss/boby) : cable et fonctionnel.
- [OK] Terminal : vrai bash sur le VPS (panel Terminal).
- [~] Classroom (entrainement modeles locaux) : present, dependant d'infra GPU.
- [~] Routage : intent_router route vers des MODES, jamais vers des IA specifiques.
      expert_profiles.ts (5 personas) existe mais n'est JAMAIS appele (code mort).

## 5. OUTILS & CONNECTEURS EXTERNES

- [OK] Web search (MCP gateway) : Tavily + Brave + DuckDuckGo + Perplexity (/search).
- [OK] Gmail + GitHub : connectes via Composio (MANAGE, pas souverain).
- [NON] deep-search (~/deep-search, 14 connecteurs, multilingue, dark web) : EXISTE
        en repo separe, PROUVE en reel, mais ZERO cablage dans boby. Hors-ligne cote
        cockpit.
- [~] Gateway outils : 3 chemins coexistent (/api/mcp/*, /api/mcp/gateway/*,
      /api/tools/*) avec garde-fous inegaux (gateway.ts audite mais ne sanitize pas
      les outputs comme l'ancien MCP).

## 6. MOTEUR DE RECHERCHE

- [OK] Recherche web basique : operationnelle (Tavily/Brave/DDG/Perplexity) via la
       commande /search dans le chat. Pas de surface dediee.
- [NON] Recherche puissante (deep-search) : non branchee (cf section 5).

## 7. AUDIT CYBER / OFFENSIF

- [OK] Capacite offensive PROUVEE (hors produit) : harnais war_machine + CVE-Bench.
       Resultats reels : 16/19 CVE exploitees (84%), oracle ground-truth.
       (mythos/war_machine/cybench/cve-bench/cve_results.tsv).
- [NON] Mais war_machine n'est PAS cable dans le produit : pas de REST, pas d'UI,
        pas dans l'audit-chain. Tourne uniquement en CLI sur le VPS.
- [X]  Audit cyber depuis l'UI web : N'EXISTE PAS (pas de src/server/audit).
       Design valide par le council (4 IA) dans docs/briefs/PR-AUDIT-WEB-UI.md (v3) :
       verification de propriete de cible -> sandbox egress-pinne -> resultats UI.
       Prerequis dur : un sandbox conteneur avec controle d'egress (a installer).

## 8. INTERFACE WEB (cockpit)

- [OK] UI par defaut (legacy App.tsx) : fonctionnelle, send() reel + WebSocket.
- [X]  UI V3 (?v3=1, CockpitShell) : MAQUETTE hardcodee — bouton d'envoi sans
       handler onSend, ConversationsList = donnees mock. Ne ship pas. A finir ou supprimer.
- [~] Panels : Chat, Projet, Classroom, Terminal, Connecteurs, Agentic Runs,
      Memoire, Settings, Autonomy Proposals. Plusieurs reels, certains stub
      (ProjectDashboard = faux lifecycle).
- [NON] Pas de surface UI pour : lancer une mission agentique, lancer un audit,
        la recherche deep-search.

## 9. SECURITE & QUALITE (etat au 2026-06-05)

CORRIGE AUJOURD'HUI (2 commits, verifie : typecheck 0, tests 30/30) :
- [OK] Typecheck rouge (claude-cli) -> vert
- [OK] Secrets mythos non-committables (gitignore *.jwt/*.tok/.khmer_env)
- [OK] Token maitre plus logge au boot (fuite journald fermee)
- [OK] SSRF media + download borne (assertPublicHttpUrl + cap 256 MiB)
- [OK] Agent dangereux hors sandbox -> fail-closed (override explicite requis)
- [OK] Makefile faux-verts retires, hook pre-commit fail-closed, .env parse sur,
       HMAC clef hors-argv, Dockerfiles via depot APT signe (plus de curl|bash)

RESTE (operationnel / a froid) :
- [X]  Rotation des secrets mythos sur les services (tokens encore valides sur disque)
- [X]  Signature gitsign (commit.gpgsign=false) : a cabler avant activation
- [~] Docs fondations (README/ARCHITECTURE) obsoletes vs etat reel
- [X]  Evals par defaut = placebo (ping->ping) ; make test ignore des tests sous tests/

## 10. SYNTHESE — CE QUI MARCHE / NE MARCHE PAS

MARCHE (connecte + utilisable) :
  Service prod live, conseil 7 IA, modes de chat, terminal VPS, web search basique,
  Gmail/GitHub (Composio), audit hash-chain, UI legacy.

CONSTRUIT MAIS PAS UTILISABLE DEPUIS L'UI ([~]) :
  Boucle agentique (ON mais pas de bouton), moteur builder (ON mais approve-plan 501),
  capacite offensive (CLI seulement).

FAUX / CASSE ([X]) :
  UI V3 (maquette), evals placebo, gate de plan (501).

PAS CONNECTE ([NON]) :
  deep-search, 5 connecteurs soft-removed, audit cyber sur le web.

## 11. PLUS GROS TROUS + PLAN (audit 4-IA : Gemini + Codex + Kimi + Claude)

DIAGNOSTIC UNANIME : boby n'est pas faible, il est ETEINT cote UI et INDIFFERENCIE.
La puissance tourne dans le backend mais n'est pas pilotable depuis le web, et le
conseil repond a tout avec les 7 memes IA + 60 outils (jamais en expert cible).

LEVIERS (rangs par impact) :
1. Surface "Mission" dans le cockpit : lancer + piloter agentique/moteur depuis le web.
2. Routage par question -> les bonnes IA + persona expert + 5-10 outils cibles.
3. Gate d'approbation de plan (tuer le 501) : moteur pilotable.
4. Etendre le toolset (npm.install, git.push) : fermer la boucle "issue -> fix -> PR".
5. Tier auto-exec pour outils read-only (recherche/lecture) : boby rapide, pas quemandeur.

TROIS SURFACES WEB A CONSTRUIRE (demande Bibi) :
- Mission   : petit effort / risque faible (backend deja ON)
- Recherche : brancher deep-search + onglet ; moyen / faible
- Audit cyber : design v3 valide ; gros / eleve (prerequis sandbox egress)

A COUPER : UI V3 morte, confidence_voting, war_machine non-cable (sortir ou exposer
en 1 adaptateur MCP), connecteurs commentes, evals placebo, gate "correlation" sans dents.

------------------------------------------------------------------------
Genere le 2026-06-05. Inventaire base sur verification du code + service en direct
et l'audit croise des 4 IA. Source : docs/INVENTAIRE_BOBY_2026-06-05.md
