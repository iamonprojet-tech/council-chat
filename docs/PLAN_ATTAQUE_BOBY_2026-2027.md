# Plan d'attaque boby — 2026-2027 (v2, post-audit croisé)

> Architecte en chef : Claude. Date : 13 octobre 2026, v2 (05:30). Cap posé par Bibi (04:15, `docs/CDC_BOBY.md` l. 5445) : boby sera commercialisé. v1 auditée par **Codex** (GPT-6 Astra, reasoning high) et **agy** (Gemini 3.8 Flash) ; **Kimi indisponible** (non authentifié). Sources externes `[Marché]` / `[Juridique]` = briefs du workflow (non versionnés) ; `[vérifié 13-oct]` = recoupé par Claude sur le web pour cette v2 ; sources internes citées par fichier. « incertain » marque ce qui n'est pas recoupé.

**Ce qui change en v2 (10 points).**
1. **Échelle de sortie à trois niveaux** GO-perso → GO-pilote → GO-autonome, liée aux items P0/P1/P2 de l'audit. Aucune facturation avant GO-pilote + 30 jours d'exploitation pilote sans incident P1 ; la promesse « la nuit » n'est vendue qu'à GO-autonome (Codex P1-1, agy P1-4).
2. **Promesse de souveraineté réécrite.** Trois profils d'exécution (spec 016) : Local sans sortie / Résidence UE / Souverain. « Sans donnée hors d'Europe » est réservé au profil Souverain, bloqué techniquement et testé (Codex P1-2, agy P1-3).
3. **Règle CGU par voie d'auth** : abonnement = sessions assistées par l'utilisateur qui s'est authentifié lui-même ; non assisté (Routines, nuit) = API/BYOK ou modèle local ; un abonnement par siège, jamais de mutualisation (Codex P1-3, agy P1-2) `[vérifié 13-oct]`.
4. **ICP recentré** sur les profils techniques (fondateurs dev, agences, intégrateurs, DSI de PME) ; les non-devs sont servis via intégrateurs (installation facturée) ; application packagée en T2-T3, pas en S9-12 (agy P1-1).
5. **Produit initial réduit au Parcours Gouverné Minimal (PGM)** à deux fournisseurs (Claude Code + Codex CLI) + Qwen local optionnel ; la « largeur de flotte » n'est plus une métrique de pilotage (Codex sugg. 2).
6. **Council : évaluation préenregistrée**, résultat publié même nul ou négatif ; plus d'objectif « +15 pts » (Codex P2-2, agy P2-4).
7. **Bascule sûre** (checkpoints, idempotence, arrêt contrôlé = résultat correct), **budgets à dépassement borné**, **approbation liée à l'effet**, **audit intention/autorisation/tentative/effet** (Codex P1-4, P1-6, sugg. 7).
8. **Protections ≠ fonctionnalités** : les gates OFF ne concernent que les features ; l'enforcement OS/microVM/egress n'est jamais OFF (Codex P1-5, agy sugg. 2).
9. **Économie unitaire et hypothèse commerciale falsifiable** ; prix = hypothèses à tester, pas de grille publique avant 3 lettres d'intention (Codex P2-4, P2-8, sugg. 1, 8 ; agy P1-5).
10. **Métriques de valeur** : tâches acceptées, effets non autorisés, interventions humaines, coût total par résultat accepté (Codex P2-3).

---

## 0. Décision de cap et définition de « le plus puissant du monde »

**Cap (3 phrases).** boby n'essaie pas d'être un meilleur IDE (Cursor, Devin Desktop), un meilleur modèle (Claude/Codex/Gemini) ni un meilleur cloud (Replit, Lovable) : il devient **le control plane gouverné, neutre et local-first qui fait travailler plusieurs IA ensemble sous garde-fous imposés hors du contrôle de l'agent**, packagé d'abord pour les fondateurs techniques et les intégrateurs francophones, puis pour les PME qu'ils équipent. La catégorie visée n'est pas la génération de code : c'est **la gouvernance multi-fournisseurs exécutable** (budgets réservés, approbations liées à un effet précis, audit à chaîne de hachage, isolation d'exécution), un créneau que les acteurs observés n'occupent qu'en partie (§1, grille vérifiée). On gagne en étant le seul à cumuler quatre cases **et à en apporter la preuve par version** : multi-fournisseurs réel, gouvernance imposée, profils de résidence des données documentés, vente à prix PME via prescripteurs.

**« Le plus puissant du monde » = ce qu'on mesure (sinon c'est du slogan).** La v1 mesurait des moyens (nombre de fournisseurs, nombre de contrôles). La v2 mesure des **résultats**, conformément à Codex P2-3 :

1. **Tâches utiles acceptées** : nombre de tâches terminées et acceptées par l'humain, par semaine et par pilote, avec le **coût total par résultat accepté** (€ d'inférence + minutes humaines d'approbation/correction). C'est la définition calculable du « rapport capacité/garde-fou ».
2. **Effets non autorisés** : nombre d'effets externes (écriture hors worktree, commande, paiement, publication, envoi) survenus sans approbation valide. Cible : **0**, vérifié par l'audit intention/autorisation/tentative/effet.
3. **Gain mesuré de la revue croisée** : évaluation préenregistrée (spec 012) comparant modèle seul, auto-relecture, seconde tentative, revue croisée dans les deux sens, à budget comparable, sur des tâches tenues à l'écart du développement. Référence externe : arXiv 2607.21656 `[vérifié 13-oct]` (22 juillet 2026, 116 tâches « lcb » dures/moyennes, relecteur sans exécution de tests) : Claude relisant Codex **71,6 % → 89,7 %** (p_BH = 0,001), Codex relisant Claude **91,4 % → 82,8 %** (p_BH = 0,046), auto-relecture Codex 84,5 %, auto-relecture Claude inchangée — https://arxiv.org/abs/2607.21656. Leçon : la revue croisée **peut dégrader** ; la direction utile se mesure, elle ne se décrète pas. « lcb » = LiveCodeBench : **incertain** (abréviation non développée dans le résumé).
4. **Résidence des données prouvée** : part des runs exécutés dans le profil déclaré sans violation d'egress (profil Local / Résidence UE / Souverain), journalisée.
5. **Time-to-trust** : installation → premier run gouverné audité. Cible : **< 30 min pour un profil technique** ; **< 2 h pour un non-dev accompagné par un intégrateur**. (La cible v1 « < 30 min pour un non-dev » est retirée : agy P1-1.)
6. **Reprise après incident** : temps de restauration prouvé par une autre personne que Bibi (restore drill), et taux de runs repris depuis un checkpoint sans effet dupliqué.

« Puissant » n'est donc pas « autonome sans limite » : c'est **le plus de résultats acceptés par euro et par heure humaine, à zéro effet non autorisé**. Le marché paie ce contrôle (§1) — mais il paie aussi la valeur : Gartner (juin 2025) prévoit que plus de 40 % des projets agentiques seront annulés d'ici fin 2027 pour « coûts croissants, valeur métier floue **ou** contrôle des risques insuffisant » `[vérifié 13-oct]` — https://www.silicon.eu/gartner-over-40-percent-of-agentic-ai-projects-will-be-discontinued-by-the-end-of-2027-18197.html. La gouvernance est l'argument de boby ; le ROI par tâche acceptée reste à démontrer (Codex P2-4).

---

## 1. Thèse et positionnement

**Le trou de marché (reformulé sans absolus).** Au 13 octobre 2026, parmi les acteurs observés (§3), aucun ne documente publiquement les quatre propriétés à la fois ; c'est une **hypothèse de positionnement**, pas une preuve de catégorie ni de préférence d'achat (Codex P2-1). Elle sera retestée chaque mois par la Routine de veille (grille §3, chaque case datée et sourcée).

- (a) **Multi-fournisseurs réel** (CLI sur abonnements + BYOK + modèles locaux) : Munder Difflin (12 CLI, BYOK, modèles locaux — https://github.com/HarnessMD/munder-difflin `[vérifié 13-oct]`), Paperclip, Devin Desktop (ACP : Codex CLI, Claude Agent, OpenCode, Junie, Gemini CLI — https://docs.devin.ai/desktop/acp `[vérifié 13-oct]`) et Warp Oz le font ; les géants sont mono-fournisseurs ou biaisés (Cursor : acquisition par SpaceX annoncée le 16 juin 2026, 60 Md$ en actions, xAI fusionnée dans SpaceX en février — https://www.techzine.eu/news/devops/142197/spacex-acquires-cursor-for-60-billion/ `[vérifié 13-oct]` ; clôture : **incertain**, une source dit 15 août, d'autres « T3 2026 sous réserve d'approbation »).
- (b) **Gouvernance exécutable** (approbations distantes, budgets avec pause, audit, isolation) : vendue aux grands comptes (OpenHands Enterprise — https://www.openhands.dev/blog/openhands-enterprise-agent-control-plane, **incertain** non recoupé ici ; Microsoft Agent 365 à 15 $/utilisateur/mois ou E7 à 99 $/u/mois, sources secondaires — https://www.beri.net/article/microsoft-agent-365-pricing-15-vs-99 `[vérifié 13-oct]`) ou en open source sans packaging PME (Paperclip : budgets société/agent/projet, alertes, pause auto, approbations, journal d'activité — https://github.com/paperclipai/paperclip `[vérifié 13-oct]`, **101 k étoiles**, licence MIT ; caractère append-only du journal **incertain**).
- (c) **Résidence des données documentée / option souveraine** : non proposée par les offres cloud US ; les harnais locaux open source ne la formalisent pas en profils d'exécution testés.
- (d) **Vente aux TPE-PME francophones via prescripteurs** : Replit et Lovable visent les PME sans gouvernance ; France Num 2026 (28 sept. 2026, > 9 000 entreprises) : 40 % des TPE-PME utilisent l'IA (53 % des PME), **19 % paient** (32 % des PME), **11 % automatisent** (+6 pts) — https://www.entreprises.gouv.fr/espace-presse/barometre-france-num-2026-quatre-tpe-pme-sur-dix-utilisent-desormais-lintelligence `[vérifié 13-oct]`. Adoption et paiement d'outils IA ne prouvent pas la volonté de payer leur **gouvernance** : c'est l'hypothèse à falsifier (§7).

**Hypothèse commerciale falsifiable (Codex sugg. 1).** « Un fondateur technique ou une agence francophone qui paie déjà au moins deux abonnements IA (ex. Claude Max + ChatGPT Pro) et fait tourner des agents sur son code paiera **39 €/mois** pour que boby exécute ses tâches récurrentes de revue, maintenance et intégration **sous budget réservé, approbation d'effets précis et journal consultable**, le décideur étant le fondateur lui-même. » Test : 15 entretiens (S3-S8), 10 design partners en pilote supervisé (S8-S12), **3 lettres d'intention payantes au prix proposé avant S13**. Budget de campagne : ≤ 40 h Bibi + 0 € média. Si < 5 partners à S10 ou < 3 LOI à S13 : modifier l'ICP ou le prix avant tout développement de packaging supplémentaire.

**Phrase de vente (réécrite).** « boby fait travailler vos IA ensemble sous garde-fous que l'agent ne peut pas contourner — budget réservé, approbation sur votre téléphone, journal vérifiable — et vous dit exactement où vont vos données. » La variante « sans envoyer vos données hors d'Europe » n'est utilisée **que** pour le profil Souverain (§8, §10).

**Pour qui.** Cœur de cible des 100 premiers : fondateurs techniques, développeurs solo, agences et intégrateurs, DSI de PME (profils capables d'installer des CLI). Secondaire : TPE-PME non techniques **via** ces intégrateurs. Prescripteurs : intégrateurs, cabinets de conseil IA, experts-comptables (pour l'export d'audit), écosystème France Num / Bpifrance.

**Contre qui.** Pas contre les modèles ni les IDE (on s'y intègre). Contre Munder Difflin et Paperclip sur le terrain du **pipeline de code gouverné + revue contradictoire mesurée + preuves par version + offre francophone** ; contre la gouvernance enterprise (OpenHands, Factory, Agent 365) sur le prix et le local-first.

---

## 2. Pourquoi boby peut gagner (acquis réels, et ce qui manque)

**Acquis vérifiés dans le dépôt (13 oct., `origin/main` 4143495).** Ce sont des **capacités présentes**, pas des barrières prouvées (Codex P2-9) ; leur valeur défensive se mesurera à la rétention des pilotes.

- **Council contradictoire instrumentable** : `src/server/council/` — 18 modules hors tests (`consensus_gate.ts`, `adversarial.ts`, `confidence_voting.ts`, `debate_consensus.ts`, `discussion_consensus_gate.ts`, `fast_pool.ts`, `stance.ts`…). Aucun des concurrents observés ne documente de revue contradictoire mesurée ; c'est le différenciateur **à prouver** par la spec 012.
- **Multi-frontier par CLI officiels** : `src/server/connectors/` (claude-cli, codex-cli, gemini-cli, kimi-cli, deepseek_api, grok_api, glm_api, minimax_api, mistral_api, ollama, openrouter_base, perplexity). Binaire non modifié, pas de scraping — la seule voie que la page légale d'Anthropic autorise pour un abonnement (§8).
- **Gouvernance exécutable** : cap $/run + kill-switch (`src/server/agentic/cost.ts`), budget quotidien (`src/server/billing/budget.ts`), **réservation du budget avant le council** (PR #192, `docs/CDC_BOBY.md`), approbations Telegram (`src/server/telegram/approvals.ts`), confirmations HMAC (`src/server/mcp/gateway/human_confirm.ts`), worktrees (`src/server/jobs/worktree.ts`), pipeline à états (`src/server/jobs/state-machine.ts`).
- **Audit à chaîne HMAC ancrée** : HMAC-SHA256 + sous-clé HKDF, ancrage R2 Bucket Lock live depuis le 7 juin (AGENTS.md §0 ; `src/server/audit_worm_anchor.ts`, `audit_worm_r2.ts`, `audit_worm_wire.ts`). Formulation exacte (Codex P1-7) : **altération détectable sous hypothèses** (clé protégée, ancre externe vérifiée) ; ne prouve ni la véracité ni l'exhaustivité des événements. Readback et contrôle du Lock sont encore à faire (audit P1-7).
- **Veille REA** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` (Cursor, Antigravity désossés ; Munder, Hermes, LibreChat lus en source).
- **Qwen3.8-27B local** : endpoint RTX PRO 6000 Blackwell ; coût unitaire **à mesurer** (mémoire `qwen38-bancs-publics` : ~700 t/s réel → ~0,83 $/M ; `RESULTATS.md` : 6,92 $/M — l'écart vient du taux d'utilisation, Codex P2-7).
- **Surfaces d'approbation mobiles neutres** : Web Push VAPID + Telegram (`src/server/push/`, specs 002/003).

**Ce qui manque (honnête).**

1. **Voies d'auth + profils d'exécution + bascule sûre** (specs 010, 016) : aujourd'hui chaque connecteur est spécifique ; pas de bascule gouvernée CLI-abo → API/BYOK → local, pas de profil de résidence imposé. **C'est la survie** (§12).
2. **Budgets par agent/projet à dépassement borné + approbation liée à l'effet + export d'audit** (spec 011) : la réservation existe par run ; il manque la concurrence multi-agents, le coût inconnu, la réconciliation tardive.
3. **Council asymétrique mesuré** (spec 012) : le council ne journalise pas les paires ni le gain ; un vote symétrique peut dégrader (arXiv 2607.21656).
4. **Isolation forte** : worktree ≠ isolation de processus/réseau/secrets (Codex P1-5) ; les « cages » et l'intégration E2B existent mais « chaîne/egress incomplets » (audit §3). Il faut une frontière microVM/egress imposée (spec 015).
5. **Interface ACP + matrice de capacités** (spec 013) : N adaptateurs fragiles ; ACP n'apporte ni budgets ni approbations (§4).
6. **Packaging** (spec 014) : pas d'installateur, pas de multi-sièges, pas de rapport mensuel.
7. **Sécurité vendable** : audit du 10 juillet = **NO-GO** (`docs/audit/BOBY_AUDIT_COMPLET_2026-07-10.md`) ; « UI personnelle, supervision humaine : tolérable après P0 infra » ; « agent autonome sur dépôt de confiance : suspendre » ; « continuité après perte VPS : non démontrée ».
8. **Modèle de menace, dossier de release, modèle de données/responsabilités** (specs 015, 011 ; §8).

---

## 3. Carte concurrentielle (grille vérifiée, cases datées)

| Acteur | Force (source) | Faiblesse | Ce que boby fait mieux | Statut |
|---|---|---|---|---|
| **Munder Difflin** (MIT, Electron) | 12 CLI (Claude Code, Codex, Grok, Kimi, Gemini CLI, Qwen, OpenCode, Crush, pi.dev, Copilot CLI, Cursor), BYOK, worktrees par agent, file d'approbations (dépense/périmètre/destructif), budgets par agent, circuit breaker ; 8,7 k étoiles ; Pro 150 $/an — https://github.com/HarnessMD/munder-difflin | `autoMode` = `--permission-mode bypassPermissions` (brief interne l. 88) ; pas de revue contradictoire ; pas d'ancrage externe de l'audit (**incertain**) ; positionnement « bureau parodique » orienté devs individuels (hypothèse : peu adapté PME, non testé) | Revue croisée mesurée, chaîne HMAC ancrée, profils de résidence, offre FR via intégrateurs | `[vérifié 13-oct]` |
| **Paperclip** (MIT, Paperclip Labs) | Budgets société/agent/projet, alertes, pause auto, approbations, journal d'activité ; **101 k étoiles** — https://github.com/paperclipai/paperclip | Métaphore « entreprise d'agents », pas de pipeline de code/worktrees (**incertain**), pas de revue contradictoire, pas d'offre FR/PME | Pipeline de code réel, council, profils UE, packaging prescripteurs | `[vérifié 13-oct]` |
| **Cursor** (acquisition SpaceX annoncée 16 juin 2026) | Boucle éditeur↔agents, gouvernance Enterprise (https://cursor.com/pricing) | Propriétaire, cloud ; biais xAI ; « tier d'entrée Grok-only » **incertain** | Neutralité, local-first, prix | partiel |
| **Devin Desktop** (Cognition) | Héberge Codex CLI, Claude Agent, OpenCode, Junie, Gemini CLI via ACP ; registre d'agents approuvés par l'admin — https://docs.devin.ai/desktop/acp | « All agent operations are delegated to the agent » : pas d'approbations ni budgets ACP ; facturation directe fournisseur ; cloud-first ; « burn≈ARR » **incertain** | Budgets multi-agents, approbations mobiles, audit, profils UE | `[vérifié 13-oct]` |
| **Claude Code** | Profondeur agentique : 33 événements de hooks, `PreToolUse` bloquant, `--settings` JSON — https://code.claude.com/docs/en/hooks | Mono-fournisseur ; CGU appliquées « sans préavis » (§8) ; Teams/Channels/Routines **incertain** | Multi-fournisseurs, gouvernance hors Enterprise | `[vérifié 13-oct]` |
| **Codex CLI** | Hooks officiels (`PreToolUse` deny, `Stop`, `SessionStart`…, `hooks.json` ou `[hooks]` dans `config.toml`) — https://learn.chatgpt.com/docs/hooks ; « Sign in with ChatGPT » plan usage, 16 partenaires (29 sept. 2026) — https://thenewstack.io/sign-in-with-chatgpt/ | Doc officielle : hooks = « guardrail, not a complete enforcement boundary » ; partenariat sur acceptation | Enforcement OS/microVM, neutralité | `[vérifié 13-oct]` |
| **OpenHands Enterprise** | Control plane budgets+audit+politiques on-prem — https://www.openhands.dev/blog/openhands-enterprise-agent-control-plane | Enterprise, prix opaque, pas d'approbation mobile, pas PME | Prix PME, council, approbations neutres | **incertain** |
| **Warp Oz / Factories** | Control plane multi-harnais — https://www.warp.dev/pricing | Cloud, gouvernance = SSO/analytics | Local-first, budgets réels | **incertain** |
| **GitHub Agent HQ / Agent 365** | Gouvernance où vivent code+identité ; Agent 365 15 $/u, E7 99 $/u (1er mai 2026) — https://www.trustedtechteam.com/blogs/microsoft-365/how-much-is-microsoft-365-e7-pricing-2026 | Cloud, plateforme décide des agents admis, prix grands comptes | Neutralité, local, prix | partiel |
| **Replit / Lovable** | Non-devs, PME ; Replit ~525 M$ annualisés (avr. 2026, estimation Sacra) — https://sacra.com/research/replit | Marge brute 2025 estimée entre **36 % et −14 %** (Sacra) ; zéro gouvernance | Gouvernance + BYO (pas d'inférence revendue) | `[vérifié 13-oct]` (estimations) |

**Protocole comparatif** (Codex P2-1) : chaque case porte une source et une date ; la Routine de veille (spec 002 + REA) recalcule la grille mensuellement ; une case non recoupée depuis 90 jours repasse « incertain ». Une préférence d'achat ne se déduit pas de la grille : elle se mesure aux entretiens et aux LOI (§7).

---

## 4. Produit cible à 12 mois

**Principe directeur v2 : le Parcours Gouverné Minimal (PGM)** (Codex sugg. 2). Tout ce qui suit sert une seule chaîne complète avant toute extension : **demande bornée → préparation (plan) → exécution isolée (microVM + worktree, profil déclaré) → contrôle indépendant (revue croisée) → approbation d'un effet précis (PR, commande, envoi) → preuve consultable (audit) → reprise après incident (checkpoint)**. Fournisseurs du PGM : Claude Code + Codex CLI, Qwen local optionnel. Marketplace, 8 fournisseurs, dictée avancée, offre régulée : reportés derrière la validation du PGM.

**Deux familles de gates (Codex P1-5).** *Gates de fonctionnalité* (`routines.enabled`, `cli_hooks.enabled`, `skills.enabled`…) : OFF par défaut, règle `docs/ROADMAP_FEATURES_2026-10.md`. *Enforcement de sécurité* (isolation microVM/UID, politique d'egress, réservation de budget, confirmation fail-closed, profil d'exécution) : **jamais désactivable par une gate**, imposé hors du processus de l'agent. `cli_hooks.enforce` est renommé `cli_hooks.soft_deny` pour ne pas laisser croire à une barrière.

**A. Flotte gouvernée (le cœur).**
- **Spec 010 — voies d'auth et bascule sûre** (à écrire). Chaque agent a trois voies : CLI officiel sur abonnement (sessions assistées uniquement), API/BYOK (patron passerelle OpenAI-compatible, natif sur `src/server/connectors/openrouter_base.ts` ; LiteLLM, 100+ fournisseurs, clés virtuelles, suivi des dépenses — https://github.com/BerriAI/litellm — évalué en T2 comme backend optionnel, pas en chemin critique), modèle local (Qwen pod / Ollama). **Bascule gouvernée** : ne quitte jamais le profil approuvé ; se fait uniquement à un **checkpoint** ; tout effet externe porte une **clé d'idempotence** et passe par réconciliation (intention → autorisation → tentative → effet observé) avant reprise ; **l'arrêt contrôlé est un résultat correct** (Codex P1-4). Base : `connectors/registry.ts`, `agentic/driver.ts`, `jobs/state-machine.ts`.
- **Spec 016 — profils d'exécution** (à écrire, Codex sugg. 3). Trois profils, chacun définissant destinations réseau autorisées (allowlist egress imposée), données et secrets accessibles, notifications, journaux, sauvegardes, voies de repli : **Local** (aucune sortie réseau hors fournisseur choisi, pas de notification externe), **Résidence UE** (VPS OVH, R2 juridiction `eu`, GPU en région UE, notifications Web Push chiffrées RFC 8291, Telegram optionnel signalé « hors profil »), **Souverain** (hébergeur qualifié SecNumCloud, modèles locaux uniquement, aucun composant sous juridiction US, pas de Telegram). Détail §8/§10.
- **Spec 012 — council asymétrique préenregistré** (à écrire). Paires de revue configurables (défaut initial : Claude relit Codex, d'après arXiv 2607.21656), **council seulement aux étapes gated** (plan, diff sensible) et non à chaque pas (agy P2-2 ; `fast_pool.ts` pour le reste), gain et surcoût (tokens, latence) journalisés par paire et type de tâche. Protocole préenregistré (Codex sugg. 6) : tâches tenues à l'écart du développement (code **et** tâches boby réalistes : scripts d'intégration, traitements documentaires, migrations — agy P2-4), versions figées, répétitions, évaluateur indépendant (tests exécutés), comparaison à budget comparable de : modèle seul / auto-relecture / seconde tentative / revue croisée A→B / B→A. Publication du résultat **quel qu'il soit**.
- **Spec 013 — client ACP + matrice de capacités** (à écrire). ACP : registre publié le 9 mars 2026, `session/resume` stabilisé le 22 avril, rapports d'usage avec coût cumulé optionnel le 5 juin, Elicitation le 22 juillet ; **ni permissions ni budgets dans le protocole** — https://agentclientprotocol.com/updates `[vérifié 13-oct]` ; registre initial : Claude Code, Codex CLI, Copilot CLI, OpenCode, Gemini CLI — https://zed.dev/blog/acp-registry. Donc : **matrice de capacités par agent et version** (interception d'outils, coût, reprise, sandbox) ; **refus d'exécution** si une capacité de sécurité indispensable manque (Codex P2-6). Un protocole commun réduit les adaptateurs sans supprimer leur maintenance.

**B. Autonomie 24/7 gouvernée** (vendue seulement à GO-autonome).
- **Routines** (spec 002, mergée #187) : cron Europe/Paris, gate OFF. En profil commercial : voie non assistée = API/BYOK ou local (§8).
- **Garde-fou gradué** (spec 007, #193) : `healthy→steering→constrained→stopped`. Reclassé **soft guard** : complète, ne remplace pas l'enforcement.
- **Pont hooks CLI→cockpit** (spec 008, #193) : **interfaces officiellement documentées** côté Claude Code (33 événements, `PreToolUse` bloquant par exit 2 ou `permissionDecision: deny`, hooks dans les fichiers settings et `--settings` JSON — https://code.claude.com/docs/en/hooks) et côté Codex (`PreToolUse`/`PostToolUse`/`Stop`/`SessionStart`/`UserPromptSubmit`/`PermissionRequest`/`Interrupt`…, `hooks.json` ou `[hooks]` dans `config.toml`, activé par défaut — https://learn.chatgpt.com/docs/hooks) `[vérifié 13-oct]` ; agy P2-3 réfuté sur « non documentées », retenu sur la fragilité : **épinglage de version des CLI + tests de contrat à chaque mise à jour** ; usage = télémétrie exacte (jauge de contexte, `session_id`) et refus **souple** ; la doc Codex le dit elle-même : « Treat tool hooks as a useful guardrail, not a complete enforcement boundary » ; les outils hébergés (WebSearch) échappent au hook.
- **Questions à l'humain** (spec 006, #191) : réponse remplit le brouillon (décision Bibi attendue).

**C. Intelligence qui compose.**
- **Spec 011 — budgets, approbations liées, export d'audit** (à écrire). Budgets par agent/projet avec **réservation avant appel**, prise en compte de la **concurrence** (réservations cumulées), **coût inconnu** (estimation tokens × grille, facteur de sécurité), **dépassement maximal borné** (appels en vol ≤ N × coût max par appel, documenté), comportement d'arrêt (fin de l'étape courante vs arrêt dur), réconciliation de facturation tardive ; voie abonnement comptée en **quota** (tokens) et non en $ (Codex P1-6). **Approbation = objet lié** à une action précise, ses arguments résolus (chemins, commandes, montants, cibles), une expiration et des conditions de validité ; **audit = journal distinct** intention / autorisation / tentative / effet observé, avec numéros de séquence et battements pour détecter les événements manquants (Codex sugg. 7). Export lisible (CSV/PDF « qui/quoi/combien/approuvé par qui ») + mapping vers les conventions OpenTelemetry GenAI **épinglées** (statut « Development », dépôt dédié `semantic-conventions-genai` depuis juin 2026 — https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained `[vérifié 13-oct]` ; agy sugg. 4 adoptée en complément, pas en remplacement). L'export **aide le client à documenter** ses usages ; ce n'est pas une attestation de conformité (§8).
- **Skills `SKILL.md`** (spec 009), **dictée** (004), **fork** (005) : confort, hors chemin critique du PGM.

**D. Auto-évolution bornée.** Routine de veille REA hebdo + évals golden (`evals/`, `src/server/eval/`) comme juge d'activation. Pas d'auto-merge, pas de self-edit de `src/server/safety/` (ASI01, AGENTS.md §2/§5) ; **protection étendue** aux configurations, politiques, workflows CI et chaîne de release (Codex sugg. 4).

**E. Packaging** (spec 014, à écrire). Pour l'ICP technique : image Docker + script d'installation + onboarding guidé (< 30 min), multi-sièges (un abonnement par siège), rapport mensuel. Application packagée (Tauri/Electron, runtime hermétique) : décision T2, livraison T3 (agy sugg. 1).

**Spec 015 — durcissement vendable** (à écrire, dérivée de l'audit) : modèle de menace centré sur les pouvoirs réels (agent manipulé, dépôt hostile, MCP malveillant, connecteur compromis, clé volée, approbation rejouée, administrateur compromis), isolation **microVM** pour toute exécution de code tiers, dossier de release par artefact (§9).

**Ordre des specs** : 015 (sécurité) → 010 + 016 (survie) → 011 (parité gouvernance) → 012 (différenciateur) → 014 (packaging) → 013 (élargissement).

---

## 5. Plan 90 jours (semaines) puis trimestres

**Règles du cycle** (AGENTS.md §1, §3) : spec-first ; une branche datée par feature ; PR indépendante ; revue croisée Codex ; couverture du diff ≥ 80 % ; `npm run check` + build + tests verts ; merge Bibi. **Règle de capacité v2** (Codex P2-5, agy P2-1) : **au plus deux chantiers techniques en parallèle** + une piste commerciale (entretiens) ; **une revue hebdomadaire groupée des décisions ROUGE** (≤ 3 par semaine) ; les délais ci-dessous sont des **hypothèses**, la vérité est dans les jalons prouvés.

**Échelle de sortie (nomenclature unique, Codex P2-11).** Items audit : P0.1-P0.7 (0-24 h : révoquer `NOPASSWD`, NNP, UID dédié ; désactiver auto-bootstrap jusqu'au remplacement de `npx -y` ; désactiver le fallback hôte ; fermer permissions DB/audit/logs ; retirer l'endpoint modèle HTTP public ; séparer checkout et build ; **gel des déploiements autonomes**), P1.1-P1.7 (2-7 j : SSRF + confirmations fail-closed ; sessions hachées/WS ; audits npm/Trivy bloquants ; tests isolés + diff coverage réel ; backup chiffré + restore drill ; tunnel GPU ; WORM readback/Lock), P2.1-P2.6 (2-6 sem. : infra versionnée ; OTel/SLO/alertes ; enveloppes crypto ; E2E ; extraction des monolithes ; SBOM/provenance) — `docs/audit/BOBY_AUDIT_COMPLET_2026-07-10.md` §10.
- **GO-perso** = P0.1-P0.7 prouvés après redémarrage → usage personnel supervisé (déjà « tolérable après P0 infra » selon l'audit).
- **GO-pilote** (nouveau seuil, Codex P1-1) = GO-perso + P1.1-P1.7 + isolation microVM du code tiers (C2bis) + modèle de menace + dossier de release v1 + **restrictions d'usage écrites** (dépôts de confiance seulement, MCP non fiables interdits, aucun run non assisté hors profil approuvé) → pilotes supervisés **gratuits**.
- **Facturation** = GO-pilote + **30 jours** d'exploitation pilote sans incident P1.
- **GO-autonome** = les 9 critères de l'audit §11 + P2.1-P2.6 → service « la nuit » sur dépôts de confiance.

### S1-S2 — P0 : NO-GO → GO-perso (chantiers C1, C2, C4 partiel). ROUGE infra VPS.
- Gel de toute feature commerciale. UID dédié sans shell/Docker/sudo, `NoNewPrivileges`, fin de `npx -y` runtime (artefact exact isolé), fin du fallback hôte, permissions 0600/0700 + révocation des sessions, endpoint modèle HTTP public retiré, build hors du checkout servi (`deploy/deploy-vps.sh`, runbook).
- **Jalon** : P0.1-P0.7 prouvés `after restart` (sorties réelles dans le CDC). Qui : Claude (impl), Codex (audit croisé), Bibi (validation ROUGE).

### S2-S5 — Survie : P1 audit + specs 010/016
- P1.1-P1.7 en deux PR par semaine maximum (SSRF, sessions, gates CI honnêtes, tests réels, backup+restore drill, tunnel GPU, WORM readback).
- Rédaction specs 010 (voies + bascule sûre) et 016 (profils), revue Codex, merge Bibi ; implémentation 010 : trois voies + checkpoints + idempotence + journal CGU par voie.
- Piste commerciale : 15 entretiens (S3-S8), script d'entretien par Gemini, conduite par Bibi.
- Démarches : candidature programme OpenAI « ChatGPT plan usage » et registre ACP — **démarches, pas autorisations** (Codex P1-3).
- **Jalon** : 3 voies opérationnelles ; test « quota épuisé à mi-run → bascule à un checkpoint dans le même profil, 0 effet dupliqué, ou arrêt propre journalisé » vert. Qui : Claude, Gemini (tests connecteurs), Bibi (comptes).

### S4-S6 — Vague 1/2 en code, reclassée
- Spec 006 code (après décision Bibi) ; 007 et 008 en **soft guard + télémétrie** ; 009 skills. Une PR chacune, revue Codex.
- **Jalon** : specs 002-009 présentes et testées (« code présent » ≠ « contrôle efficace », Codex sugg. 5 : chaque PR dit lequel des deux elle prouve).

### S5-S8 — Parité gouvernance + isolation : spec 011 + spec 015 (C2bis, C11)
- Budgets réservés multi-agents à dépassement borné, approbation liée à l'effet, audit intention/autorisation/tentative/effet, export CSV/PDF + mapping OTel GenAI épinglé.
- Isolation microVM pour l'exécution de code tiers (Firecracker via E2B self-host ou microVM sur Hetzner, cf. §9) ; modèle de menace ; dossier de release v1.
- **Jalon GO-pilote (cible S8)** : P1 fermés + microVM + dossier de release ; un prescripteur lit l'export sans explication. Qui : Claude, Codex (revue sécu), Bibi (test prescripteur, ROUGE infra).

### S7-S10 — Différenciateur : spec 012 (évaluation préenregistrée)
- Protocole publié avant le run ; jeu de tâches tenu à l'écart ; exécution ; publication du résultat (positif, nul ou négatif) et du surcoût.
- **Jalon** : rapport reproductible publié (sur go Bibi). Qui : Claude (impl), Gemini (harnais), Codex (contre-mesure).

### S8-S12 — Pilotes supervisés + spec 014 (packaging technique)
- 10 design partners (profil technique) installés en < 30 min via image Docker + script ; onboarding guidé ; multi-sièges (un abonnement par siège) ; rapport mensuel.
- **Jalon** : 10 pilotes actifs, 0 effet non autorisé, coût par résultat accepté mesuré.

### S9-S12 — Licence et droits
- Inventaire des droits (contributions, code généré par IA, dépendances), choix d'architecture de licence, rédaction CGV/CLUF par l'avocat ; retrait de « non commercial » (`package.json` l. 5, `README.md` l. 6) **après** l'inventaire (Codex P2-10).

### S11-S13 — Décision commerciale
- 3 LOI payantes au prix proposé ; **kill-criteria** : < 5 partners à S10 ou < 3 LOI à S13 → modifier ICP/prix ; > 1 incident P1 en pilote → stop facturation.
- Spec 013 (ACP, un agent, matrice de capacités) **si** capacité disponible, sinon T2.
- **Jalon 90 j** : GO-pilote prouvé, 10 pilotes, 3 LOI, hypothèse de prix validée ou corrigée, dossier de release v1, 0 effet non autorisé. **Pas de client facturé avant GO-pilote + 30 j** (au plus tôt S12-S14).

### Trimestres 2 à 4 (hypothèses, revues à chaque fin de trimestre)
- **T2** : P2.1-P2.6 → **GO-autonome** (critères §11 de l'audit) ; premiers clients payants (Pro, puis Teams) ; suppléant humain avec accès de secours et restore drill réussi (Codex sugg. 9) ; spec 013 ACP ; décision app packagée ; 10-25 payants.
- **T3** : intégrations GitHub PR/webhooks (approbation par revue de PR pour les effets de code, agy sugg. 5 partielle) ; Routines déclenchées par API ; benchmark v2 ; pilote **Souverain** avec hébergeur SecNumCloud ; app packagée ; 50 payants.
- **T4** : programme prescripteurs (intégrateurs, experts-comptables) ; évaluation ISO 42001 pour l'éditeur (système de management, distinct de l'AI Act) ; offre Souveraine clé en main ; 100 payants. Les échéances AI Act (2 déc. 2027 / 2 août 2028) ne sont **pas** sur le chemin critique (Codex P1-8).

---

## 6. Groupe de travail IA

**Rôles.**
- **Bibi** — intention, arbitrages ORANGE/ROUGE, merge, validation finale. Seul décisionnaire (CLAUDE.md §1, non négociable). **Mode v2** : revue hebdomadaire groupée des ROUGE (≤ 3/semaine), VERT autonome, pas de décision à chaud (agy P2-5).
- **Suppléant humain** (à nommer d'ici T2) — accès de secours, procédure d'incident, restauration prouvée sans Bibi (Codex sugg. 9).
- **Claude Code (Opus 5)** — architecte : specs 010-016, implémentation, revue des PR Codex (sens asymétrique favorable mesuré par la spec 012, pas présumé).
- **Codex CLI (GPT-6 Astra, high)** — reviewer contradictoire obligatoire sur code sensible (auth, crypto, safety, SQL, parsing externe, subprocess ; AGENTS.md §3) ; audit sécu ; **auditeur du plan** (§14).
- **Gemini CLI / agy** — veille REA, harnais d'évaluation, docs, scripts d'entretien ; **auditeur du plan** (§14).
- **Kimi** — exécution mécanique bas coût ; **indisponible** tant que `kimi login` n'est pas fait (§14).
- **Qwen local (pod on-demand)** — étapes bas risque **si** le coût par résultat accepté mesuré le justifie (Codex P2-7) ; relance sous validation Bibi.

**Rituels.** Quotidien : commits + push = canal principal (AGENTS.md §11) ; append `docs/CDC_BOBY.md` par session. Hebdo : revue croisée de release (`./scripts/cross-review.sh --base <SHA40>`, 0 CRITICAL/HIGH) ; KPIs §11 ; revue groupée Bibi ; Routine de veille.

**Règles.** Spec-first ; preuves (sorties réelles, jamais prétendues ; « code présent » / « test exécuté » / « contrôle efficace » / « service exploitable » distingués) ; pas de squash sur les syncs de lignée (leçon PR #192, 55 commits de prod préservés) ; sortie LLM/MCP = UNTRUSTED ; aucun port public ; pas de build dans le checkout servi ; aucune signature IA sur les commits (AGENTS.md §4).

**Ce que Bibi décide et quand.** ROUGE (secrets, infra VPS, RunPod, merge, publication, licence, prix, dépenses, Commercial Terms) : validation avant action, format escalade. ORANGE (code connectors/core, CI, dépendances) : PR préparée, merge sur go.

---

## 7. Commercialisation

**Offre (open-core) — hypothèses de travail, aucun prix public avant 3 LOI.**

| Édition | Cible | Contenu | Prix (hypothèse) |
|---|---|---|---|
| **Free (open-core)** | Devs, fondateurs techniques | **Socle de sécurité complet** (isolation, budgets réservés à dépassement borné, confirmations fail-closed, audit local à chaîne HMAC, profils d'exécution), council de base, worktrees | 0 € |
| **Pro** | Fondateur solo technique | Approbations mobiles neutres, routines (à GO-autonome), council asymétrique instrumenté, ancrage externe managé, 1 siège, **support communautaire uniquement** | **39 €/mois** |
| **Teams** | Agences, PME techniques | Multi-sièges (un abonnement IA par siège), export d'audit, rapport mensuel, politiques centralisées, SSO léger | **29 €/siège/mois, minimum 3 sièges** (remplace 129 €/≤ 10 sièges : 12,90 €/siège ne couvrait pas le support — Codex P2-8, agy P1-5) |
| **Installation / accompagnement** | Non-devs via intégrateur | Installation, profil d'exécution, formation | **490-1 490 € forfait** (facturé par boby ou l'intégrateur) |
| **Souveraineté** | PME régulée | Hébergeur SecNumCloud, modèles locaux, support | sur devis, T3 |

**Frontière open-core** (Codex P2-9) : tout ce qui **protège** est dans Free ; le payant vend la **collaboration, la preuve exportable, le confort et le support**. §0 et §7 sont désormais cohérents.

**Principe de marge** : boby ne revend jamais d'inférence (marge brute Replit 2025 estimée entre 36 % et −14 % selon Sacra, remontée à 23 % en juillet 2025 ; refonte tarifaire février 2026 — https://sacra.com/research/replit ; https://techcrunch.com/2025/10/02/after-nine-years-of-grinding-replit-finally-found-its-market-can-it-keep-it `[vérifié 13-oct]`). Repères concurrents : Munder Pro 150 $/an `[vérifié]`, Agent 365 15 $/u `[vérifié, secondaire]`, Conductor 50 $/mois (**incertain**), Cline Teams 20 $/u (**incertain**), Warp Business 50 $/u (**incertain**).

**Économie unitaire (Codex sugg. 8, à remplir avec les pilotes).** Par offre : revenu encaissé, heures d'onboarding et de support, infra, maintenance des connecteurs (chaque mise à jour CLI = tests de contrat), acquisition, juridique, assurance RC pro (**incertain**, devis à demander) ; marge contributive cible ≥ 70 % à l'échelle. Règle : Pro sans support humain inclus ; support payant séparé. Coût complet de l'entreprise (y compris abonnements IA de Bibi) dans le tableau de trésorerie (§10).

**Licence** (Codex P2-10, agy sugg. 6). Deux architectures soumises à l'avocat : (A) **cœur Apache-2.0 + modules commerciaux sous licence propriétaire** (open-core standard, recommandé pour la simplicité) ; (B) cœur permissif + modules en BSL 1.1 (source-available, conversion à N ans). Préalable commun : **inventaire des droits** (contributions, statut du code généré par IA, licences des dépendances, assets) ; le retrait de « non commercial » (`package.json`, `README.md`) attend l'inventaire. Marque : « boby » à vérifier (INPI/EUIPO) ; « runs Claude Code » autorisé en texte simple, jamais dans le nom/logo (page légale Anthropic).

**Cible des 100 premiers.** Fondateurs techniques, agences, intégrateurs, DSI de PME francophones déjà abonnés IA. Canaux : démonstration publique de l'évaluation préenregistrée, communautés dev FR, intégrateurs, écosystème France Num/Bpifrance, experts-comptables pour l'export d'audit.

**Calendrier** : S3-S8 entretiens ; S8-S12 pilotes gratuits ; S11-S13 LOI ; T2 premiers payants (après GO-pilote + 30 j) ; T3 Souverain + app packagée ; T4 prescripteurs.

**Métriques GTM** : entretiens, pilotes actifs, LOI, conversion pilote→payant, coût par résultat accepté chez les pilotes, rétention mensuelle, coût d'acquisition par prescripteur, **kill-criteria** (§5).

---

## 8. Juridique et conformité

**BYO-abonnements : permis par Anthropic sous conditions strictes, appliqué sans préavis** `[vérifié 13-oct]` — https://code.claude.com/docs/en/legal-and-compliance.
- Texte : « preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our Commercial Terms of Service » ; « The Claude Code binary must not be modified » ; « Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own … Claude subscription plan credentials » ; « Advertised usage limits for Pro and Max plans assume ordinary, individual usage » ; « developers may not collect, store, or intermediate Claude.ai credentials or session tokens » ; « Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code » ; « Anthropic reserves the right to take measures to enforce these restrictions and may do so **without prior notice** ». (La v1 disait « Anthropic a promis un préavis » : **faux**, corrigé.)
- **Règles produit qui en découlent** (Codex P1-3, agy P1-2) : (1) l'éditeur accepte les Commercial Terms (point avocat) ; (2) un abonnement **par siège**, chaque utilisateur s'authentifie lui-même dans le binaire non modifié ; boby ne voit, ne stocke, ne relaie aucun jeton ; (3) la voie abonnement sert les **sessions assistées** par cet utilisateur ; les exécutions **non assistées** (Routines, nuit, multi-sièges) passent par clé API/BYOK (« customers provision and manage their own API keys … billed to the key owner ») ou modèle local ; (4) journal CGU par voie, qualification **par fournisseur, offre et mode de déploiement** avant d'intégrer une voie à une offre vendue ; (5) la bascule (spec 010) est la parade à une restriction unilatérale. Saga 2026 (ban 20 fév. → blocage 4 avr. → crédit Agent SDK 15 juin → annulation 16 juin : https://alternativeto.net/news/2026/2/anthropic-officially-bans-using-subscription-authentication-for-third-party-claude-use ; https://venturebeat.com/technology/anthropic-reinstates-openclaw-and-third-party-agent-usage-on-claude-subscriptions-with-a-catch) : la page légale lue le 13 oct. est l'état de référence.
- **OpenAI** : « Sign in with ChatGPT » étendu à l'usage du plan Plus/Pro dans 16 outils partenaires (29 sept. 2026, sources secondaires — https://thenewstack.io/sign-in-with-chatgpt/ ; https://explainx.ai/blog/openai-sign-in-with-chatgpt-devday-2026). Boby n'est pas partenaire : **candidature ≠ autorisation** ; d'ici là, Codex en voie abonnement = session assistée par l'utilisateur dans Codex CLI (CGU OpenAI pour l'orchestration tierce : **incertain**), non assisté = clé API.

**Modèle de données et responsabilités (Codex P1-9, nouveau).** Pour chaque profil (spec 016) : qui accède aux prompts, secrets, journaux, exports, données de support (par défaut : le client seul ; l'éditeur n'a aucun accès aux instances Pro/Teams auto-hébergées ; l'offre Souveraine définit un accès support consenti et journalisé) ; durées de conservation (journaux d'exécution N jours configurables, audit local tant que le client le veut) ; **RGPD vs chaîne d'audit** : la chaîne et l'ancrage externe ne portent que des **empreintes et métadonnées minimales**, les contenus restent effaçables (règle de conception à confirmer dans `audit_worm_anchor.ts`, spec 015) ; pseudonymisation des identifiants dans les exports ; logger sans PII en INFO (AGENTS.md §1), `src/server/redact.ts`, backups chiffrés avant sortie d'hôte (HIGH-09). « Le client valide » n'exonère pas l'éditeur : l'approbation doit **montrer l'effet résolu** (chemins, commandes, montants, destinataires) et expirer (spec 011) ; registre des traitements et DPA pour Teams/Souverain.

**Résidence et souveraineté (Codex P1-2, agy P1-3)** `[vérifié 13-oct]`. R2 avec juridiction `eu` **garantit le stockage dans l'UE** mais « Logpush to R2 doesn't respect jurisdictions », et Cloudflare reste une société US (Cloud Act) — https://developers.cloudflare.com/r2/reference/data-location/. RunPod a des régions UE (EU-RO-1, EU-CZ-1, EU-FR-1, EU-NL-1, EU-SE-1, EUR-IS-2 — https://www.runpod.io/blog/runpod-global-networking-expansion) mais est US ; disponibilité de la RTX PRO 6000 en région UE : **incertain**. Seul référentiel d'immunité : **SecNumCloud 3.2** (ANSSI, 2022) ; OVHcloud Bare Metal Pod qualifié le 31 mars 2025 — https://www.generation-nt.com/actualites/ovhcloud-secnumcloud-cybersecurite-baremetalpod-cloud-2056818 ; statut Scaleway et offres GPU qualifiées : **incertain** (https://www.lemondeinformatique.fr/actualites/lire-secnumcloud-une-protection-pas-si-hermetique-au-droit-extraterritorial-98965.html). Donc : « Résidence UE » ≠ « Souverain » ; la promesse « sans donnée hors d'Europe » n'est faite **que** pour le profil Souverain (hébergeur SecNumCloud, modèles locaux, pas de Cloudflare/RunPod/Telegram, notifications auto-hébergées), bloqué par allowlist d'egress et testé.

**AI Act (UE)** `[vérifié 13-oct]`. L'Omnibus numérique IA est adopté : Parlement 16 juin 2026 (423/57/174), Conseil 29 juin, **règlement (UE) 2026/1744 publié au JO le 24 juillet 2026, en vigueur le 27 juillet** ; haut risque autonome au **2 décembre 2027**, intégré aux produits au **2 août 2028**, watermarking art. 50(2) au **2 décembre 2026** — https://www.iubenda.com/en/blog/ai-omnibus-parliament-adoption-june-2026 ; https://www.ds.dk/en/news/2026/digital-omnibus-for-ai-approved. L'« incertain » de la v1 est levé. **Qualification par rôle** (Codex P1-8) : boby est un outil de déploiement et d'orchestration ; il n'est pas en soi un système haut risque ; les obligations dépendent des usages du client (art. 4 littératie, art. 26 déployeurs si haut risque, art. 50 transparence quand l'IA interagit avec des personnes ou génère du contenu). L'export d'audit **aide à documenter** ces usages ; il n'atteste rien. ISO 42001 = certification du système de management de l'éditeur (T4), distincte.

**CGV / CLUF.** CGV SaaS FR (Pro/Teams), CLUF (Souverain) : responsabilité limitée sur les actions des agents **assortie** des garde-fous techniques décrits (approbation montrant l'effet, budgets bornés), propriété du code produit au client, pas de garantie sur les sorties LLM (UNTRUSTED), restrictions d'usage (dépôts de confiance, pas de MCP non fiables) tant que GO-autonome n'est pas atteint.

**Points avocat.** (1) Commercial Terms Anthropic et formulation BYO par fournisseur/offre/mode ; (2) responsabilité éditeur malgré garde-fous ; (3) architecture de licence et inventaire des droits ; (4) qualification AI Act par usage ; (5) DPA, registre, sous-traitance ; (6) marque « boby ».

---

## 9. Sécurité et confiance — chantiers ordonnés (NO-GO → GO-perso → GO-pilote → GO-autonome)

Dérivés de l'audit (`docs/audit/BOBY_AUDIT_COMPLET_2026-07-10.md`). Chaque chantier livre une **preuve liée à une version** (dossier de release, Codex sugg. 5) et distingue « code présent / test exécuté / contrôle efficace / service exploitable ».

| # | Chantier | Items audit | Preuve | Niveau |
|---|---|---|---|---|
| C1 | Casser la chaîne RCE→root : UID dédié sans sudo/Docker, `NoNewPrivileges` effectif | P0.1 | `sudo -n -l` vide, process sous UID dédié après restart | GO-perso |
| C2 | Fin de l'exécution dynamique : plus de `npx -y` runtime, artefact exact isolé | P0.2 | aucun téléchargement runtime, FS enfant minimal RO, egress refusé | GO-perso |
| C3 | Fallback hôte supprimé, permissions 0600/0700, sessions révoquées, endpoint HTTP public retiré | P0.3-P0.5 | tests d'acceptation + `ls -l data/` | GO-perso |
| C4 | Releases immuables : build hors checkout, promotion/rollback atomiques | P0.6 | déploiement `src→dist` tracé (`deploy/deploy-vps.sh`) | GO-perso |
| C5 | Sessions : SID haché au repos, UMask 0077 (formulation : « protège le stockage, pas la mémoire du processus ») | P1.2 | lookup haché testé | GO-pilote |
| C6 | SSRF fail-closed : HTTPS, redirects revalidés, IP résolue épinglée, egress proxy | P1.1 | tests adversariaux rebinding/redirect | GO-pilote |
| C7 | Confirmations externes par défaut, politique locale versionnée ; un `readOnlyHint` distant ne désarme rien | P1.1 | test de désarmement refusé | GO-pilote |
| C8 | Gates CI honnêtes : `npm audit`/Trivy bloquants, SARIF | P1.3 | CI rouge sur CVE injectée | GO-pilote |
| C9 | Backup chiffré + restore drill sur environnement jetable, **par une seconde personne** en T2 | P1.5 | drill réussi + âge des sauvegardes | GO-pilote |
| C10 | Chaîne d'audit : refus d'ancrer une chaîne invalide, readback R2, contrôle Lock, détection d'événements manquants (séquences, battements) | P1.7 | chaîne corrompue → ancrage bloqué + alerte | GO-pilote |
| **C2bis** | **Isolation microVM** de toute exécution de code tiers (Firecracker : E2B self-host sur bare metal pour GPU, ou microVM Hetzner déjà maîtrisée pour School ; gVisor en repli — https://modal.com/resources/best-microvm-sandboxes-ai-code-execution ; https://noqta.tn/en/blog/ai-agent-sandbox-secure-code-execution-2026) ; egress allowlist imposé par profil | nouveau (agy sugg. 2, Codex P1-5) | évasion worktree → aucun accès hôte/réseau/secret ; tests de contournement | GO-pilote |
| **C11** | **Modèle de menace** (agent manipulé, dépôt hostile, MCP malveillant, connecteur compromis, clé volée, approbation rejouée, admin compromis) + protection des configs/politiques/workflows/release ; **dossier de release** par artefact | nouveau (Codex sugg. 4, 5) | document versionné + une tentative de contournement par scénario | GO-pilote |
| C12 | Couverture et tests réels : diff coverage ≥ 80 % réel, E2E login/chat/mission/approval | P1.4, P2.4 | LCOV + gate bloquant | GO-pilote / GO-autonome |
| C13 | OTel/SLO/alertes, enveloppes crypto complètes, SBOM/provenance, infra versionnée | P2.1-P2.3, P2.6 | alertes testées, attestation de build | GO-autonome |

Référence externe du risque : OpenClaw, février 2026 — 40 214 instances exposées selon SecurityScorecard (42 900 selon d'autres comptages), 63 % vulnérables, 12 812 exploitables en RCE, CVE-2026-25253, cause racine : écoute sur `0.0.0.0` par défaut — https://infosecurity-magazine.com/news/researchers-40000-exposed-openclaw/ `[vérifié 13-oct]`. boby : aucun port public, loopback + tunnel, allowlist expéditeurs.

---

## 10. Infrastructure et coûts

**Socle par profil (spec 016).**
- **Local** : Mac/poste du client, aucune sortie hors fournisseur choisi.
- **Résidence UE** : VPS OVH Ubuntu 24.04 (12 vCPU, 48 GB) prod + **VPS staging séparé** (C4), loopback, UFW deny, Cloudflare Tunnel `myboby.org` (AGENTS.md §0) ; R2 juridiction `eu` pour l'ancrage ; microVM Hetzner (UE) pour l'exécution isolée ; GPU en région UE (RunPod EU-*, ou Leafcloud NL / vshosting CZ pour la RTX PRO 6000 — https://leaf.cloud/blog/rtx6000-release, **incertain** sur la qualification) ; Tailscale admin. **Exposition au droit US déclarée** (Cloudflare, RunPod).
- **Souverain** (T3) : hébergeur SecNumCloud (OVHcloud Bare Metal Pod qualifié ; GPU qualifié **incertain**), modèles locaux uniquement, notifications auto-hébergées, pas de Cloudflare/RunPod/Telegram.
- **RunPod on-demand** : Qwen3.8-27B (RTX PRO 6000 Blackwell). **Pas de relance sans validation Bibi** ; région UE.

**Budget mensuel infra (pré-revenu, inchangé).** VPS prod + staging ~50-90 € ; Cloudflare ~10-20 € ; microVM Hetzner ~15-30 € ; RunPod burst ~30-80 € ; domaine ~10 €. **Cible ≤ 300 €/mois.**

**Coût complet (Codex P2-8, nouveau)** : abonnements IA du groupe de travail (Claude Max, ChatGPT Pro, Gemini, Kimi — montants réels dans le tableau de trésorerie Bibi), juridique (avocat : licence, CGV, DPA — devis), assurance RC pro (devis), outillage, temps fondateur. Le plafond infra borne l'infra, pas la rentabilité.

**Coût Qwen (Codex P2-7)** : 700 t/s soutenus = 2,52 M tokens/h ; 0,83 $/M suppose ~2,09 $/h **et** une utilisation soutenue ; le pod on-demand facturé à l'heure avec démarrage et inactivité donne un coût réel supérieur (RESULTATS.md : 6,92 $/M). Métrique retenue : **coût par résultat accepté** (Qwen vs API), mesuré sur 4 semaines avant toute cible de délégation.

---

## 11. KPIs hebdomadaires et seuils à 90 jours

1. **Niveau GO atteint** (preuves liées à une version) : GO-perso S2 ; GO-pilote S8 ; GO-autonome T2.
2. **Effets non autorisés** en pilote : 0 ; **incidents P1** : 0 sur 30 jours glissants.
3. **Tâches utiles acceptées** / semaine / pilote et **coût total par résultat accepté** (€ + minutes humaines) : mesuré dès S8, tendance baissière.
4. **Bascule sûre** : test de reprise (quota épuisé → checkpoint → même profil, 0 effet dupliqué, ou arrêt propre) vert à chaque release.
5. **Budget** : dépassement maximal observé ≤ borne documentée ; 0 appel hors réservation.
6. **Council** : évaluation préenregistrée exécutée et publiée (S10), résultat quel qu'il soit, surcoût tokens/latence rapporté.
7. **PR gouvernées** : ≥ 1 PR/sem, spec-first, revue Codex, diff coverage ≥ 80 %, 0 CRITICAL/HIGH ; seuil 90 j : specs 002-012, 014-016 présentes, 013 si capacité.
8. **Traction** : 15 entretiens (S8), 10 pilotes actifs (S12), 3 LOI payantes (S13) ; kill-criteria §5.
9. **Time-to-trust** : < 30 min profil technique ; < 2 h non-dev avec intégrateur.
10. **Coûts** : infra ≤ 300 €/mois ; coût Qwen par résultat accepté mesuré ; délégation Qwen conditionnelle.
11. **Continuité** : restore drill réussi (S8), puis par le suppléant humain (T2).

---

## 12. Risques et parades

- **CGU des labs** (le plus grave) : application « sans préavis » possible (page légale Anthropic). *Parade* : règle « abonnement = assisté, non assisté = API/local », un abonnement par siège, zéro jeton stocké, bascule gouvernée (spec 010), candidatures OpenAI/ACP, Commercial Terms signées.
- **Promesse de souveraineté intenable** : *Parade* : profils d'exécution (spec 016), promesse réservée au profil Souverain, exposition US déclarée ailleurs.
- **Vendre avant d'être sûr** : *Parade* : échelle GO-perso/GO-pilote/GO-autonome, pas de facturation avant GO-pilote + 30 j, restrictions d'usage écrites, microVM.
- **Bascule qui duplique un effet** : *Parade* : checkpoints, idempotence, réconciliation, arrêt contrôlé.
- **Budget dépassé** : *Parade* : réservation, concurrence, dépassement borné documenté.
- **Dispersion** (School, Les Messagers, boby) : *Parade* : PGM, deux chantiers max, cap §0, School hors périmètre.
- **Solo / bus factor** : *Parade* : suppléant humain T2, restore drill par un tiers, accès de secours, procédure d'incident, export client, arrêt propre ; les IA documentées ne remplacent pas une personne autorisée (Codex sugg. 9).
- **Absence de revenu** (Vibe Kanban fermée, Gas Town abandonné, Omnara/HumanLayer pivotés — `[Marché]`, **incertain**) : *Parade* : hypothèse falsifiable, LOI avant prix public, kill-criteria, coûts bornés.
- **Commoditisation** : les features UI/worktrees/budgets sont déjà chez Munder et Paperclip (101 k étoiles) ; *Parade* : ne pas investir là ; preuves (évaluation, dossier de release), profils, prescripteurs ; la défendabilité se mesurera à la rétention, pas au nombre de modules.
- **Fragilité des intégrations CLI** : *Parade* : épinglage de version, tests de contrat à chaque mise à jour, matrice de capacités, refus d'exécution si capacité manquante.
- **Marché survendu** (Gartner > 40 % annulés : coûts, valeur floue, risques) : *Parade* : vendre le contrôle **et** prouver le ROI par tâche acceptée ; ne pas neutraliser le contre-exemple.
- **Sécurité** : *Parade* : §9 avant tout pilote ; aucun port public ; sandbox par défaut ; approbations montrant l'effet résolu.

---

## 13. Décisions attendues de Bibi (questions fermées)

1. Geler toute feature commerciale en S1-S2 pour fermer P0.1-P0.7 (GO-perso) d'abord — valider / refuser ?
2. Adopter l'échelle GO-perso / GO-pilote / GO-autonome : aucune facturation avant GO-pilote + 30 jours sans incident P1 ; promesse « la nuit » vendue seulement à GO-autonome — valider / refuser ?
3. ICP des 100 premiers = profils techniques (fondateurs dev, agences, intégrateurs, DSI PME) ; non-devs via intégrateurs ; app packagée en T2-T3 — valider / refuser ?
4. Profils d'exécution Local / Résidence UE / Souverain (spec 016) ; « sans donnée hors d'Europe » réservé au profil Souverain ; phrase de vente réécrite — valider / refuser ?
5. Règle CGU : voie abonnement = sessions assistées par l'utilisateur authentifié lui-même ; non assisté = API/BYOK ou local ; un abonnement par siège ; signature des Commercial Terms Anthropic par l'éditeur — valider / refuser ?
6. Reporter le retrait de « non commercial » (`package.json`, `README.md`) après l'inventaire des droits (S9-12) — valider / refuser ?
7. Architecture de licence : (A) cœur Apache-2.0 + modules commerciaux propriétaires (recommandé) ou (B) cœur permissif + modules BSL 1.1 — choisir A / B / refuser les deux ?
8. Grille de prix = hypothèses : Free (socle de sécurité complet) / Pro 39 €/mois sans support humain / Teams 29 €/siège/mois min 3 / installation 490-1 490 € / Souverain sur devis ; aucun prix public avant 3 LOI — valider / refuser ?
9. Réduire le produit initial au Parcours Gouverné Minimal à deux fournisseurs (Claude Code + Codex CLI, Qwen optionnel) — valider / refuser ?
10. Spec 006 : la réponse humaine remplit le brouillon (pas de relance automatique) — valider / refuser ?
11. Autoriser les démarches de candidature au programme OpenAI « ChatGPT plan usage » et au registre ACP (démarches, sans présumer de l'acceptation) — valider / refuser ?
12. Publier l'évaluation préenregistrée du council, résultat positif, nul ou négatif — valider / refuser ?
13. Isolation microVM (Firecracker via E2B self-host ou microVM Hetzner) comme chantier GO-pilote, budget ~15-30 €/mois — valider / refuser ?
14. Qwen local : délégation conditionnelle à la mesure du coût par résultat accepté (4 semaines) ; relance du pod on-demand en région UE sous validation — valider / refuser ?
15. Plafonner l'infra produit à 300 €/mois et tenir un tableau de coût complet incluant abonnements IA, juridique, assurance — valider / refuser ?
16. Nom commercial « boby » conservé, sous réserve de vérification INPI/EUIPO — valider / refuser ?
17. Offre Souveraine : préparation en T3 avec hébergeur SecNumCloud (pas en T1) — valider / refuser ?
18. Nommer un suppléant humain (accès de secours, restore drill, procédure d'incident) d'ici T2 — valider / refuser ?
19. Mode de décision : revue hebdomadaire groupée des ROUGE (≤ 3/semaine), VERT autonome — valider / refuser ?
20. Exécuter `kimi login` pour réintégrer Kimi au groupe de travail et relancer son audit du plan — valider / refuser ?

---

## 14. Journal d'audit croisé

### 14.1 Codex (`codex exec`, GPT-6 Astra, reasoning high, sandbox read-only, 169 s, 37 903 tokens) — disponible

**Verdict** : MODIFY — « rejeter en l'état le calendrier de commercialisation et les promesses de souveraineté, de sécurité et de supériorité ; poursuivre vers un pilote étroit avec conditions de passage explicites ». Audit fondé sur le texte seul (fichiers et liens non vérifiés). **Reçu : 9 P1, 11 P2, 9 suggestions.**

**P1 — traitement**

| # | Finding | Décision | Ce qui a changé |
|---|---|---|---|
| P1-1 | Vente à 90 j vs « GO perso » vs « §9 avant toute vente » : contradiction | **Adopté** | Échelle GO-perso/GO-pilote/GO-autonome ; facturation après GO-pilote + 30 j ; « la nuit » à GO-autonome ; restrictions d'usage écrites (§5, §9, §13-2) |
| P1-2 | « Sans donnée hors d'Europe » non établie (CLI, Telegram, push, Cloudflare, RunPod) | **Adopté, étayé** | Vérifié R2 `eu` (stockage garanti, Logpush hors juridiction), RunPod US ; spec 016 profils ; promesse réservée au Souverain (§1, §4, §8, §10) |
| P1-3 | BYO-abonnement déclaré, pas démontré ; 16 partenaires OpenAI ≠ éligibilité | **Adopté avec réfutation partielle** | Page légale Anthropic lue : l'utilisateur final signant lui-même dans le binaire non modifié **est** explicitement permis (texte cité §8) ; mais « sans préavis », limites « usage individuel ordinaire », Commercial Terms requises → règle assisté/non assisté, un abonnement par siège, qualification par fournisseur/offre/mode ; OpenAI reste « incertain » |
| P1-4 | « Quota épuisé → voie suivante sans échec » = mauvais critère ; effets dupliqués | **Adopté** | Spec 010 : checkpoints, idempotence, réconciliation, bascule dans le profil approuvé, arrêt contrôlé = résultat correct ; KPI 4 réécrit |
| P1-5 | Worktree ≠ isolation ; hooks ≠ interdiction ; gates OFF ambiguës | **Adopté** | Deux familles de gates ; enforcement jamais OFF ; `cli_hooks.enforce` → `soft_deny` ; C2bis microVM ; la doc Codex confirme (« guardrail, not a complete enforcement boundary ») |
| P1-6 | Garantie budgétaire non spécifiée (concurrence, facturation tardive, en vol, abonnement) | **Adopté** | Spec 011 : réservation, concurrence, coût inconnu, dépassement maximal borné, arrêt, quota pour l'abonnement ; promesse « bornée », pas « jamais dépassé » |
| P1-7 | Propriétés de sécurité surévaluées (WORM, « sessions non volables ») | **Adopté** | Formulations précises (§2, §9 C5/C10) ; modèle de menace ; détection d'événements manquants ; tests de compromission |
| P1-8 | Conformité comme argument sans correspondance ; dates incertaines en chemin critique | **Adopté, dates confirmées** | Omnibus vérifié (règlement 2026/1744, JO 24 juil. 2026) ; qualification par rôle ; export = aide à documenter, pas attestation ; ISO 42001 distinct ; échéances hors chemin critique (§5, §8) |
| P1-9 | Pas de stratégie données/responsabilité (accès, rétention, RGPD vs WORM) | **Adopté** | Nouveau bloc « Modèle de données et responsabilités » (§8) ; approbation montrant l'effet résolu ; empreintes seules ancrées |

**P2 — traitement**

| # | Finding | Décision | Ce qui a changé |
|---|---|---|---|
| P2-1 | Thèse concurrentielle absolue, non démontrée | **Adopté** | Absolus retirés ; grille datée/sourcée avec statut vérifié/incertain ; protocole de revalidation mensuel ; Paperclip 101 k étoiles et Munder 8,7 k intégrés (§1, §3) |
| P2-2 | +15 pts érigé en loi et en critère | **Adopté** | Spec 012 préenregistrée ; paires configurables ; publication du résultat quel qu'il soit ; dégradation Codex→Claude (−8,6 pts) citée |
| P2-3 | Métriques = moyens, pas valeur | **Adopté** | §0 réécrit : tâches acceptées, effets non autorisés, interventions, coût par résultat, reprise ; « largeur de flotte » retirée |
| P2-4 | Demande solvable hypothétique ; Gartner neutralisé | **Adopté** | Hypothèse falsifiable (§1), kill-criteria, ICP segmenté ; Gartner cité avec ses trois causes |
| P2-5 | Planning sans capacité ni chemin critique | **Adopté** | Deux chantiers max, revue hebdo groupée, délais = hypothèses, jalons = preuves ; vente décalée (§5) |
| P2-6 | ACP/hooks présentés comme uniformes | **Adopté** | Matrice de capacités par agent/version, refus si capacité manquante ; ACP vérifié : ni budgets ni permissions (§4) |
| P2-7 | Coût Qwen non reproductible | **Adopté** | Calcul explicité, délégation conditionnelle au coût par résultat accepté (§10, KPI 10) |
| P2-8 | Modèle économique borne l'infra, pas la rentabilité | **Adopté** | Économie unitaire, Teams par siège, Pro sans support, installation facturée, coût complet (§7, §10) |
| P2-9 | Moats non prouvés ; open-core contradictoire | **Adopté** | « Acquis » au lieu de « moats » ; socle de sécurité en Free ; payant = collaboration/preuve/support (§2, §7) |
| P2-10 | Relicence = changement d'étiquette | **Adopté** | Inventaire des droits préalable ; deux architectures soumises à l'avocat ; retrait « non commercial » reporté (§7, §13-6/7) |
| P2-11 | Critères incohérents (6/6 vs 7 ; specs 014/015 omises ; kill-criteria absents) | **Adopté** | Nomenclature P0.x/P1.x/P2.x ↔ C1-C13 ↔ GO ; KPI 7 inclut 014-016 ; kill-criteria définis (§5, §11) |

**Suggestions** : 1 (hypothèse falsifiable) adoptée §1 ; 2 (PGM) adoptée §4 ; 3 (profils) adoptée spec 016 ; 4 (modèle de menace) adoptée C11 ; 5 (dossier de release, distinction présent/testé/efficace/exploitable) adoptée §5, §9 ; 6 (évaluation préenregistrée) adoptée spec 012 ; 7 (approbation ≠ audit) adoptée spec 011 ; 8 (économie unitaire) adoptée §7 ; 9 (reprise opérationnelle, suppléant) adoptée §6, §12, §13-18.

**Écarté** : rien d'écarté en substance. Une seule réfutation partielle (P1-3) : le droit de l'utilisateur final à utiliser son abonnement dans le binaire non modifié hébergé par une plateforme est **écrit** sur la page légale Anthropic ; la réserve de Codex est conservée pour l'usage non assisté, multi-sièges et pour OpenAI.

### 14.2 agy (`agy -p`, gemini-3.8-flash-high, 24,7 s, in 28 471 / out 6 712 / think 5 225) — disponible

**Verdict** : MODIFY. **Reçu : 5 P1, 6 P2, 6 suggestions.**

**P1 — traitement**

| # | Finding | Décision | Ce qui a changé |
|---|---|---|---|
| P1-1 | ICP non-dev incompatible avec CLI/sockets/serveur ; « < 30 min non-dev » faux | **Adopté** | ICP recentré profils techniques ; non-devs via intégrateurs ; time-to-trust redéfini ; app packagée T2-T3 (§0, §1, §4-E, §7) |
| P1-2 | Mutualiser des abonnements individuels pour Teams = rupture CGU | **Adopté** | Un abonnement par siège, auth par l'utilisateur lui-même, non assisté en API/local — conforme au texte Anthropic vérifié (§8) |
| P1-3 | « Souveraineté UE » trompeuse (Cloudflare, RunPod US, API US) | **Adopté, nuancé** | Vérifié : R2 `eu` = résidence, pas immunité ; RunPod a des régions UE mais reste US ; SecNumCloud 3.2 = référentiel ; profils (§8, §10). Nuance écartée : « Qwen = hyperscaler US » est faux, Qwen tourne sur l'infra choisie ; c'est l'hébergeur qui compte |
| P1-4 | Commercialiser une base NO-GO (accès distants, nuit) engage la responsabilité | **Adopté** | Échelle GO, pas de pilote avant GO-pilote, pas de « nuit » avant GO-autonome, restrictions d'usage, microVM (§5, §9) |
| P1-5 | 39-129 € intenables face au support d'installation on-prem | **Adopté** | Pro sans support humain, Teams par siège, installation facturée, économie unitaire (§7) |

**P2 — traitement**

| # | Finding | Décision | Ce qui a changé |
|---|---|---|---|
| P2-1 | 90 jours irréalistes (6 specs, 7 vulnérabilités, ACP, 3 payants) | **Adopté** | Payants repoussés à T2 ; 013 conditionnel ; deux chantiers max ; délais = hypothèses (§5) |
| P2-2 | Council ×3-5 tokens, latence, blocages stochastiques | **Adopté** | Council seulement aux étapes gated, `fast_pool` ailleurs, surcoût mesuré et publié (spec 012) |
| P2-3 | Hooks CLI = interfaces internes non documentées, fragiles | **Réfuté sur le fond, retenu sur la fragilité** | Hooks Claude Code (33 événements, `--settings`) et Codex (`hooks.json`/`config.toml`) sont **officiellement documentés** (URL §4-B) ; épinglage + tests de contrat + matrice de capacités ajoutés |
| P2-4 | LiveCodeBench hors-sol pour les PME | **Adopté** | Jeu d'évaluation étendu aux tâches boby réalistes (scripts d'intégration, documents, migrations) (spec 012) |
| P2-5 | Bibi = SPOF décisionnel paralysant | **Partiellement adopté** | Revue hebdo groupée, VERT autonome, suppléant humain ; **écarté** : retirer à Bibi la décision finale (règle de gouvernance non négociable, CLAUDE.md §1) |
| P2-6 | « Non commercial » vs BSL = flou IP | **Adopté** | Piste licence S9-12 avec inventaire ; cohérence des mentions à la décision (§7) |

**Suggestions** : 1 (recentrer ICP technique ou app hermétique) adoptée en deux temps ; 2 (microVM Firecracker/gVisor au lieu de UID/NNP seuls) adoptée comme C2bis — **mais** UID/NNP conservés en P0 (24 h, immédiat) ; 3 (passerelle LiteLLM à la place des CLI) **partiellement écartée** : la passerelle sert la voie API/BYOK (patron natif, LiteLLM évalué T2), **pas** la voie abonnement, que seul le binaire officiel non modifié rend licite ; 4 (OTel GenAI) adoptée en mapping épinglé, pas en remplacement (statut « Development » vérifié) ; 5 (remplacer Telegram par webhooks Git/CI) **partiellement écartée** : approbation par PR ajoutée en T3 pour les effets de code ; les approbations mobiles neutres restent pour les effets non-code et les prescripteurs non-GitHub ; 6 (Apache-2.0 + modules fermés) adoptée comme option A recommandée, BSL conservé en option B pour l'avocat.

### 14.3 Kimi (`kimi -p`, v0.29.1) — indisponible

**Verdict** : INDISPONIBLE. Outil installé mais **non authentifié** : moteur v1 « auth.login_required », moteur v2 (`KIMI_CODE_EXPERIMENTAL_FLAG=1`) « The provided authorization grant is invalid ». Le flag `--print` n'existe pas (mode non interactif = `-p`). Aucun verdict rendu, aucune critique inventée. **Action Bibi** (décision 20) : `kimi login` (device-code), puis relance du script préparé dans le scratchpad (`audit-kimi/run_kimi.py`, agent sans outils, prompt et plan intégral déjà assemblés, timeout 590 s). Le plan v2 lui sera soumis à ce moment-là, ainsi qu'à Codex pour une seconde passe.

### 14.4 Vérifications propres de l'architecte (v2) et corrections de la v1

- **Corrigé** : « Anthropic a promis un préavis » → la page légale dit « may do so without prior notice ».
- **Corrigé** : AI Act « incertain » → règlement (UE) 2026/1744 publié au JO le 24 juillet 2026.
- **Corrigé** : carte concurrentielle — Paperclip 101 k étoiles (MIT, Paperclip Labs), Munder 8,7 k ; « append-only » de Paperclip et « pas d'audit immuable » de Munder passent en « incertain » ; `autoMode=bypassPermissions` sourcé au brief interne (l. 88).
- **Confirmé** : arXiv 2607.21656 (116 tâches, deux sens mesurés, dégradation Codex→Claude), hooks Claude Code et Codex documentés, ACP (registre 9 mars 2026, pas de budgets/permissions), Devin ACP (délégation totale à l'agent), Cursor/SpaceX (annonce 16 juin 2026, clôture incertaine), Agent 365 15 $/u et E7 99 $/u (secondaire), Replit (estimations Sacra), OpenClaw (40 214-42 900 instances), France Num 2026 (28 sept., > 9 000 entreprises), R2 juridiction `eu`, SecNumCloud 3.2/OVHcloud, régions RunPod UE, OTel GenAI « Development », LiteLLM (100+ fournisseurs, clés virtuelles).
- **Non vérifié, laissé « incertain »** : OpenHands Enterprise, Warp, Conductor, Cline, GitHub Agent HQ, « tier Grok-only » Cursor, Claude Code Teams/Channels/Routines, Vibe Kanban/Gas Town/Omnara/HumanLayer, Scaleway SecNumCloud, GPU SecNumCloud, RTX PRO 6000 chez RunPod UE, CGU OpenAI pour l'orchestration tierce de Codex CLI, « lcb » = LiveCodeBench.
- **Interne vérifié** (worktree `~/council-chat-intel`, `origin/main` 4143495) : 18 modules council hors tests ; connecteurs, specs 001-009, audit, WORM (`audit_worm_anchor/r2/wire.ts`), `cost.ts`, `budget.ts`, `approvals.ts`, `human_confirm.ts`, `worktree.ts`, `state-machine.ts`, `council_review.ts`, `push/`, `redact.ts`, `safety/`, `eval/`, `evals/`, `deploy-vps.sh`, `cross-review.sh` présents ; `package.json` l. 5 et `README.md` l. 6 portent encore « non commercial » ; AGENTS.md §0 (R2 Bucket Lock live 7 juin), §2/§5 (ASI01), §4 (aucune signature IA) ; audit §10 : P0 = 7 items (6 + gel), P1 = 7, P2 = 6, §11 = 9 critères.
