# Jauge abonnements et crédits IA pour boby

Date : 2026-10-13. Machine : Mac de Bibi. Versions testées : claude 2.1.296, codex-cli 0.153.4, gemini 0.45.0, agy 1.3.3, kimi 0.29.1, grok 1.0.13.

Question : comment boby, qui lance les CLI officiels sous le compte de l'utilisateur, peut lire en temps réel le pourcentage de quota consommé (fenêtre 5 h, hebdomadaire), la date de réinitialisation et le solde des crédits API.

Légende statut :
- **Vérifié local** : observé sur ce Mac par un essai en lecture seule (aucune clé ni identifiant recopié ici).
- **Vérifié doc** : écrit dans la documentation officielle consultée le 2026-10-13.
- **Interne** : trouvé dans le binaire ou le code du CLI, non documenté, susceptible de changer sans préavis.
- **Non vérifié** : source secondaire ou déduction.

Coût des essais : un seul appel modèle (Claude Haiku, abonnement) ; tout le reste à zéro jeton.

## 1. Tableau de synthèse

| Fournisseur / mode | Source de la donnée | Temps réel ? | Précision | Preuve | Statut |
|---|---|---|---|---|---|
| **Claude Code, abonnement Pro/Max** (A) | `claude -p "/usage" --output-format json` : commande locale, champ `result` en texte (session 5 h %, semaine tous modèles %, semaine par modèle %, dates de reset) | Oui, à la demande (lecture serveur à chaque appel) | % entier, reset à la minute, fuseau local. Texte à parser | Essai : `total_cost_usd: 0`, `duration_api_ms: 0`, 357 ms, `local_command: "usage"`. Sortie : « Current session: 20% used · resets Oct 13 at 6:20pm », « Current week (all models): 59% », « Current week (Fable): 100% ». Doc SDK : « When you send a command such as `/context` or `/usage` as a prompt, its output arrives as an SDKAssistantMessage » | Vérifié local + doc |
| Claude Code, abonnement (B) | Événement `rate_limit_event` dans `--output-format stream-json` émis à chaque tour | Oui, poussé à chaque réponse modèle | `utilization` 0 à 1 par fenêtre, `resetsAt` epoch s | Essai : `{"status":"allowed","rateLimitType":"five_hour","unifiedWindows":{"five_hour":{"utilization":0.2,"resetsAt":1791908400},"seven_day":{"utilization":0.59,"resetsAt":1792260000}},"overageStatus":"rejected","overageDisabledReason":"out_of_credits"}`. Cohérent avec /usage (20 %, 59 %, 18 h 20, 17 oct. 20 h). Type `SDKRateLimitEvent` documenté (status, resetsAt, utilization) ; `unifiedWindows` et `overage*` absents de la doc | Vérifié local ; structure partiellement interne |
| Claude Code, abonnement (C) | JSON stdin du script `statusLine` : `rate_limits.five_hour.used_percentage`, `.resets_at`, `rate_limits.seven_day.*` | Oui, après chaque réponse (debounce 300 ms) ou `refreshInterval` | % 0 à 100, epoch s | Doc statusline : champs listés ; « appears only for claude.ai Pro and Max subscribers [...] and only after the first API response in the session ». Ne s'exécute que dans le TUI interactif | Vérifié doc |
| Claude Code, abonnement (D) | Endpoint `api/oauth/usage` et en-têtes `anthropic-ratelimit-unified-5h-utilization`, `-7d-utilization`, `-reset`, `-overage-*` | Oui | Exact | Chaînes présentes dans le binaire 2.1.296. **Non utilisé** : exigerait de lire le jeton OAuth ou d'intercepter le trafic | Interne, à proscrire |
| Claude, crédits « usage credits » de l'abonnement | `/usage-credits` ouvre claude.ai/settings/usage ; `/usage` affiche une ligne usage-credits quand activé | Non (navigateur) / oui via /usage | Solde visible sur claude.ai uniquement | Doc costs.md | Vérifié doc |
| **API Anthropic (clé)** | En-têtes `anthropic-ratelimit-requests/tokens/input-tokens/output-tokens-limit/-remaining/-reset` | Oui, par réponse | Débit par minute, **pas un solde** | Doc rate-limits | Vérifié doc |
| API Anthropic, coût | Admin API `GET /v1/organizations/usage_report/messages`, `GET /v1/organizations/cost_report` | Quasi (≈ 5 min de retard, polling 1/min max) | Coût en USD par jour | Doc usage-cost-api : clé admin `sk-ant-admin01-...` ; « The Admin API is unavailable for individual accounts » | Vérifié doc |
| API Anthropic, solde prépayé | Aucun endpoint public trouvé | Non | Console seulement | Absence dans la doc rate-limits et usage-cost-api ; plafond mensuel de tier documenté | Vérifié doc (absence) |
| **Codex, connexion ChatGPT** (A) | `codex app-server` (JSON-RPC stdio) : `account/rateLimits/read` + notification `account/rateLimits/updated` | Oui : lecture à la demande + push | `usedPercent`, `windowDurationMins`, `resetsAt` epoch s, `credits.balance`, `planType`, compteur de resets gratuits | Essai sans jeton : `primary {usedPercent:1, windowDurationMins:10080, resetsAt:1792498671}`, `secondary: null`, `credits {hasCredits:true, balance:"56252.77..."}`, `planType:"pro"`, `rateLimitResetCredits.availableCount:3`. Doc app-server : méthode « fetch ChatGPT rate limits » | Vérifié local + doc |
| Codex, connexion ChatGPT (B) | Fichiers `~/.codex/sessions/AAAA/MM/JJ/rollout-*.jsonl`, événements `token_count` avec `rate_limits` | Oui pendant une session active (écrit à chaque tour) | Même structure (snake_case) | Essai : `"rate_limits":{"primary":{"used_percent":32.0,"window_minutes":10080,"resets_at":...},"credits":{"balance":"62397.92..."},"plan_type":"pro"}` | Vérifié local, format interne |
| Codex, `codex exec --json` | Événements `thread.*`, `turn.*`, `item.*`, `usage` en jetons | Non pour le quota | Jetons seulement | Doc non-interactive mode : aucun champ `rate_limits` | Vérifié doc |
| **API OpenAI (clé)** | En-têtes `x-ratelimit-limit/remaining/reset-requests/-tokens` ; Admin `GET /v1/organization/costs`, `/v1/organization/usage/*` | En-têtes oui ; coûts en différé (buckets jour) | Débit par minute ; coût en USD | Clé admin requise (sources secondaires, doc officielle renvoie 403 au fetch). Aucun endpoint de solde prépayé public | Non vérifié (doc inaccessible) |
| **Gemini CLI, connexion Google** | `/stats model` (TUI) ; en interne `retrieveUserQuota` du serveur Code Assist : `buckets[].modelId`, `remainingFraction`, `remainingAmount`, `resetTime` | Oui dans le TUI | Fraction restante par modèle, reset | Doc geminicli.com quotas : « check your current token usage and applicable limits using the `/stats model` command » ; 1 000 req/jour (Code Assist individuel), 1 500 (AI Pro), 2 000 (AI Ultra). Code : `refreshUserQuota()` dans le bundle 0.45.0. Auth locale = `oauth-personal` | Doc + interne ; mode headless non vérifié |
| API Gemini (clé AI Studio) | Aucun endpoint de solde trouvé ; facturation Google Cloud | Non | Console | Recherche sans résultat officiel | Non vérifié |
| **Kimi Code (abonnement)** | TUI `/usage` ; en interne `GET https://api.kimi.com/coding/v1/usages` (Bearer) : `usage` (hebdo), `limits[]` avec `window.duration` + `timeUnit` (ex. 5 h), `resetTime`, `boosterWallet` (solde, plafond mensuel) | Oui | used/limit entiers, reset, solde en centimes | Code du binaire 0.29.1 (`fetchManagedUsage`, `parseManagedUsagePayload`). Doc membership : quota hebdo + fenêtre glissante 5 h, partagé entre appareils et clés API Kimi Code. `/usage` en ACP = jetons de session seulement | Interne ; non testé en direct |
| **API Moonshot (clé)** | `GET https://api.moonshot.ai/v1/users/me/balance` → `available_balance`, `voucher_balance`, `cash_balance` | Oui | Solde exact | Doc platform.kimi.ai/docs/api/balance, clé API standard | Vérifié doc |
| **Grok Build (SuperGrok)** | TUI `/usage` (alias `/cost`, `/usage manage`) ; en interne `billing/usage` (champs `creditUsagePercent`, `billingPeriodEnd`, `prepaidBalance`, `onDemandUsed`, `limitWeekly`) | Oui dans le TUI | Inconnue | Doc locale `~/.grok/docs/user-guide/04-slash-commands.md` ; chaînes du binaire 1.0.13. Headless : `usage` en jetons et `total_cost_usd`, pas de quota | Doc locale + interne |
| **API xAI (clé)** | Management API `GET /v1/billing/teams/{team_id}/prepaid/balance` (`total.val`) ; pas d'en-têtes de débit documentés (429 seulement) | Oui | Solde prépayé exact | Doc docs.x.ai management-api/billing ; clé de management distincte (selon résultats de recherche) | Vérifié doc (partiel) |
| **OpenRouter** | `GET https://openrouter.ai/api/v1/key` avec clé normale : `limit`, `limit_remaining`, `limit_reset`, `usage`, `usage_daily/weekly/monthly`, `free_model_daily_requests` ; `GET /api/v1/credits` (`total_credits`, `total_usage`) avec clé de management | Oui | Crédits exacts | Doc openrouter.ai limits + get-credits (« Only management keys can perform this operation ») ; `X-RateLimit-*` seulement sur les 429 | Vérifié doc |

## 2. Conditions d'utilisation (signalement de doutes, pas d'avis juridique)

- **Anthropic** (code.claude.com/docs/en/legal-and-compliance, lu le 2026-10-13). Le texte interdit aux développeurs tiers de « collect, store, or intermediate Claude.ai credentials or session tokens » et de router des requêtes via les identifiants Free/Pro/Max. Il précise aussi que cela n'empêche pas « an end user from signing in to the unmodified Claude Code binary with their own Claude subscription ». Lecture prudente : lancer le binaire officiel non modifié et lire ce qu'il publie (`/usage`, `rate_limit_event`, statusLine) reste dans le cadre prévu ; appeler `api/oauth/usage` avec le jeton extrait du trousseau ou proxifier le trafic tomberait sous l'interdiction. Doute à signaler : la page exige les Commercial Terms pour « preinstalling or running Claude Code in your products » ; boby commercialisé entre probablement dans ce cas, à faire valider. Mention aussi : limites Pro/Max « assume ordinary, individual usage ».
- **OpenAI Codex** : l'app-server est présenté comme « the interface Codex uses to power rich clients » et à utiliser « when you want a deep integration inside your own product », mais il est « experimental and aren't supported for production workloads » ; pour un usage entreprise, OpenAI demande d'être contacté. Lecture des fichiers `~/.codex/sessions` : données locales de l'utilisateur, format non garanti. Doute : stabilité de l'API plutôt qu'interdiction.
- **Google Gemini CLI** : `retrieveUserQuota` est une méthode `v1internal` privée. L'appeler hors du CLI avec ses jetons OAuth n'est pas documenté comme autorisé ; doute fort, ne pas le faire. Passer par le CLI lui-même.
- **Kimi Code** : endpoint `/coding/v1/usages` non documenté publiquement. L'appeler avec le jeton OAuth du CLI : doute. Avec une clé API Kimi Code créée par l'utilisateur (le message d'erreur 401 du CLI parle de « API key ») : plausible, non vérifié.
- **xAI Grok** : endpoint interne `billing/usage` non documenté ; même doute. Management API officielle pour l'API.
- **OpenRouter, Moonshot API, Anthropic Admin API, xAI Management API** : endpoints officiels documentés, usage par logiciel tiers avec la clé de l'utilisateur sans ambiguïté apparente.

## 3. Recommandation d'architecture pour la jauge de boby

Principe : **boby ne touche jamais aux jetons OAuth des CLI**. Il lit uniquement ce que les binaires officiels publient (sorties, événements, fichiers locaux), et utilise des clés API fournies explicitement par l'utilisateur pour les soldes API.

1. **Collecteur passif (zéro coût, temps réel)** : chaque adaptateur de CLI existant de boby parse déjà la sortie JSON ; ajouter l'extraction des événements quota.
   - Claude : `rate_limit_event` dans `stream-json` (lire `unifiedWindows.five_hour/seven_day.utilization` et `resetsAt`, repli sur `utilization`/`resetsAt`/`rateLimitType` documentés ; `overageStatus` pour l'état des crédits).
   - Codex : si boby pilote via `codex app-server`, s'abonner à `account/rateLimits/updated` ; si boby lance `codex exec --json`, surveiller en lecture seule le `rollout-*.jsonl` de la session (dernier `token_count.rate_limits`).
2. **Sondeur actif à faible fréquence (zéro jeton)** :
   - Claude : `claude -p "/usage" --output-format json` toutes les 10 à 15 min et à l'ouverture du panneau ; parser `result` avec des regex tolérantes (« Current session: N% used · resets ... », « Current week (...) »). L'endpoint d'usage est limité en débit (doc : `/usage` affiche « Showing last-known usage » en cas de 429) : backoff et cache.
   - Codex : `account/rateLimits/read` sur un `codex app-server` résident (une seule instance, `initialize` puis requête). Donne aussi `credits.balance` et `planType`.
   - Gemini, Kimi, Grok : pas de sortie machine du quota hors TUI. Phase 1 : afficher « inconnu » + dernière erreur 429/quota observée et son reset (parser les messages d'erreur des CLI). Phase 2 à étudier : piloter le CLI en mode ACP/TUI et capturer `/stats model`, `/usage` (non vérifié en headless).
3. **Soldes API (clés fournies par l'utilisateur)** : OpenRouter `GET /api/v1/key` (clé normale) toutes les 5 min ; Moonshot `GET /v1/users/me/balance` ; xAI Management API si l'utilisateur fournit une clé de management ; Anthropic et OpenAI : pas de solde public, afficher le coût cumulé via Admin API si clé admin fournie (Anthropic : comptes organisation uniquement), sinon le coût estimé local (`total_cost_usd`). En-têtes `anthropic-ratelimit-*` et `x-ratelimit-*` : jauge de débit par minute, pas de solde.
4. **Modèle de données unique** : `{fournisseur, mode (abonnement|api), fenêtre (5h|7j|jour|mois|solde), pourcentage_utilisé, reset_epoch, solde, devise, source (event|poll|fichier|api), horodatage, confiance (doc|interne)}`. Afficher l'âge de la donnée et la source ; griser au-delà de 15 min ; recalculer localement le passage du reset (comme Claude Code qui retire une fenêtre après `resets_at`).
5. **Robustesse** : tous les champs optionnels (`secondary: null` observé chez Codex Pro, fenêtre 5 h absente ce jour-là ; `rate_limits` absent avant la première réponse chez Claude) ; tests de non-régression sur des captures JSON figées, car `unifiedWindows`, les rollouts Codex et le texte `/usage` ne sont pas des contrats stables.
6. **Avant commercialisation** : faire valider le point Commercial Terms Anthropic et le statut « expérimental » de l'app-server Codex.

## 4. Sources consultées le 2026-10-13

- https://code.claude.com/docs/en/statusline (champs `rate_limits`, déclencheurs, debounce)
- https://code.claude.com/docs/en/agent-sdk/typescript (`SDKRateLimitEvent`, `/usage` en prompt)
- https://code.claude.com/docs/en/costs (`/usage`, usage credits, last-known usage)
- https://code.claude.com/docs/en/legal-and-compliance (OAuth, produits tiers)
- https://platform.claude.com/docs/en/api/rate-limits (en-têtes, plafonds de tier)
- https://platform.claude.com/docs/en/manage-claude/usage-cost-api (Admin API)
- https://learn.chatgpt.com/docs/app-server (account/rateLimits/read, statut expérimental)
- https://learn.chatgpt.com/docs/non-interactive-mode (événements `codex exec --json`)
- https://geminicli.com/docs/resources/quota-and-pricing/ (`/stats model`, quotas)
- https://www.kimi.com/code/docs/en/kimi-code/membership (hebdo + 5 h)
- https://platform.kimi.ai/docs/api/balance (solde Moonshot)
- https://docs.x.ai/docs/management-api/billing et https://docs.x.ai/developers/rate-limits
- https://openrouter.ai/docs/api/reference/limits et https://openrouter.ai/docs/api/api-reference/credits/get-credits
- Sources secondaires (OpenAI Admin API, absence d'endpoint de solde) : community.openai.com, sumologic.com, logicmonitor.com
- Essais locaux : `claude -p "/usage"`, un appel `claude -p` stream-json (Haiku), `codex app-server` + `account/rateLimits/read`, lecture d'un rollout Codex, inspection des binaires/bundles claude, codex, gemini, kimi, grok et de la doc locale grok.
