# 010 : Ajouter une IA en un geste (fournisseurs universels)

- **Statut** : draft v2 (spec seule, code à venir après revue) ; audit Codex du 13 octobre 2026
  appliqué (section « Audit du 13 octobre 2026 ») ; décisions de Bibi du 14 octobre 2026
  appliquées (section « Décisions de Bibi du 14 octobre 2026 », qui prime sur le corps en cas
  d'écart)
- **Auteur** : mandat Bibi (décisions 9, 14 et 20 du 13 octobre 2026, plan v3 §13)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : la définition initiale de la spec 010 « voies d'auth et bascule sûre »
  (`docs/PLAN_ATTAQUE_BOBY_2026-2027.md:106`). Les trois voies (CLI sur abonnement, API/BYOK,
  modèle local) restent couvertes ici par les types de fournisseurs ; la bascule gouvernée aux
  checkpoints sort du périmètre et fera l'objet d'une spec ultérieure (numéro à attribuer).
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §1 (Hermes Agent v0.13.0, commit
  `dd0923b`, lecture source locale `~/.hermes/hermes-agent`) et §4 (Hermes : pas de plafond $
  dur) ; doc publique Hermes « AI Providers »
  (https://hermes-agent.nousresearch.com/docs/integrations/providers, consultée le 13 octobre
  2026) ; décisions Bibi 9 (« parcours à toutes les IA comme Hermes le propose »), 14 (« chaque
  client choisit son IA ; le Qwen local de mon côté n'est plus dispo ») et 20 (« faciliter
  l'ajout d'IA comme Hermes, il faut que tout soit simple »).

---

## Goal

Un client de boby, quel que soit son métier, ajoute n'importe quelle IA (API compatible OpenAI,
API Anthropic, API Google, modèle Ollama ou vLLM joignable par le serveur boby) depuis un seul
écran du cockpit : un préréglage qui remplit nom, type et URL, une clé jamais réaffichée, un
modèle choisi dans la liste rapportée par le fournisseur, puis « Activer », **en moins de
2 minutes et sans test obligatoire** (décision de Bibi du 14 octobre 2026) ; dès l'activation,
cette IA siège au council, répond dans le chat et pilote les runs agentiques, avec
son propre tarif et son propre budget quotidien, sous les mêmes garde-fous partout : clé
chiffrée au repos, sortie réseau contrôlée, budget réservé avant chaque appel. Une fois
connectée, elle **reste connectée** jusqu'à ce que le client la modifie, la coupe ou la
supprime. Les deux modes de connexion sont gardés, y compris dans la version vendue :
**clé API** (cette spec) et **abonnement** (CLI officiels connectés par le client lui-même ;
connexion depuis l'interface dans la spec séparée décidée en D5).

## Non-goals

- Pas d'OAuth ni de connexion par code temporaire **dans cette spec** (la connexion des
  abonnements depuis l'interface fait l'objet d'une spec séparée, décision D5 du 14 octobre
  2026 ; le mode abonnement reste proposé, décision CGU b du même jour) : la connexion Codex
  (`connectors/codex_connection_routes.ts`) et les CLI `claude`, `codex`, `gemini` (`agy`),
  `kimi`, `grok` restent tels quels et ne sont pas stockés dans la table ; aucun jeton
  d'abonnement n'est lu, copié ni relayé (règle provisoire de la décision 5 : chaque client
  authentifie ses propres CLI et ses propres clés, boby ne mutualise rien).
- Pas de fine-tuning, pas d'embeddings, pas de vision ni d'images : texte et appels d'outils.
- Pas de marketplace de fournisseurs ni de catalogue en ligne (models.dev chez Hermes,
  `agent/models_dev.py:1-37`) : les préréglages sont une liste statique de l'écran (nom, type,
  URL, lien vers la page de clé) ; rien n'est téléchargé au démarrage.
- Pas d'import automatique de configurations tierces (`~/.hermes/config.yaml`,
  `librechat.yaml`, variables `*_API_KEY` déjà présentes sur le serveur) : une IA s'ajoute par
  l'écran ou par les routes documentées ici.
- Pas de pool de clés ni de rotation (Hermes `agent/credential_pool.py`) : une clé par
  fournisseur ; pas de `key_cmd` (commande shell qui fabrique un jeton), pas d'en-têtes ni de
  corps libres (`extra_headers`, `extra_body`), pas de `ssl_verify:false`, pas de query string
  dans l'URL d'un fournisseur.
- Pas de bascule d'un fournisseur à un autre en cours de run : un run garde son moteur ; la
  reprise d'un run dont le fournisseur a changé est refusée comme aujourd'hui
  (`agentic/driver.ts:110-122`).
- Pas de transport Responses API ni Bedrock (Hermes `codex_responses`, `bedrock_converse`,
  `hermes_cli/runtime_provider.py:167`) : trois types v1.
- Pas de modification des connecteurs API hérités (`deepseek_api`, `glm_api`), du cerveau
  routeur (`council/brain_router.ts:263`, driver CLI), du `/council` Telegram
  (`telegram/council.ts:27`, `CouncilAgent = "claude" | "codex"`) ni des routines
  (`routines/scheduler.ts:33-48`, agents CLI) : ces surfaces accueilleront les fournisseurs dans
  une spec ultérieure.
- Pas de modification de `keychain.ts` ni de `mcp/gateway/credentials.ts` : les CLI, le gateway
  MCP et leurs secrets restent sur leurs coffres actuels ; les fournisseurs ont le leur.
- Pas de garantie sur la facture du fournisseur : les plafonds de boby portent sur ses
  réservations et ses estimations ; la seule limite garantie sur la facture est celle que le
  client règle chez le fournisseur, ce que l'écran dit en toutes lettres.
- Pas de multi-utilisateur : une table par instance, pas de colonne propriétaire (multi-sièges
  = spec 014).
- Pas de refonte du compteur de coût web (`src/web/lib/pricing.ts:17-38`) : il lit le tarif du
  fournisseur quand le serveur le fournit, rien de plus.

## Constraints

- **Sécurité** : `src/server/safety/` intouchable. La clé API d'un fournisseur est chiffrée
  (AES-256-GCM) dans le **coffre fournisseur** (`providers/vault.ts`, table `provider_secrets`),
  dont la racine de confiance est un fichier séparé, hors base et hors sauvegardes de données ;
  elle est déchiffrée au moment de chaque tentative d'appel et jamais retenue au-delà. Les
  backends existants ne sont **pas** présentés comme satisfaisant cette garantie : `keychain.ts`
  passe la valeur dans `argv` de `/usr/bin/security` sous macOS (`:93-99`, limite documentée
  `:7-10`) et l'écrit en clair dans `secrets.json` 0600 sous Linux (`:69-78`, `:102-104`) ;
  `credentials.ts` exige `BOBY_GATEWAY_KEY` en production (`:38-46`) et garde sa clé maître en
  base hors production (`:48-70`). La clé n'apparaît jamais dans la table `providers`, une
  réponse HTTP, un événement WS, un audit, un log, un message d'erreur, une URL ni une identité
  de driver : ces sorties sont des **projections autorisées** (liste blanche de champs), jamais
  des objets ou des erreurs relayés ; `redactText` et `redactDeep` restent un filet, pas la
  garantie (`redact.ts:19-84` reconnaît des motifs à préfixe ; `:156-168` ne masque pas selon le
  nom du champ, donc pas une clé sans préfixe connu). Tout ce qu'un fournisseur renvoie (liste
  de modèles, deltas, raisonnement, appels d'outils, erreurs) est UNTRUSTED (AGENTS.md §1) :
  bornes en octets pendant la lecture, garde anti-réémission de la clé exacte, rendu texte,
  jamais interprété.
- **Gouvernance** : gate `providers.custom.enabled` défaut **OFF** : routes fournisseurs en 403,
  aucune ligne enregistrée au démarrage, écran réduit à un bandeau d'activation (le réglage
  reste accessible, authentifié et audité). **Verrou de complétude** : `READY_TYPES`, constante
  du code vide au départ, liste les types dont les fondations et la tranche complète sont
  livrées ; tant qu'elle est vide, l'activation de la gate est refusée (409 « fonction en cours
  de livraison ») et un préréglage dont le type n'y figure pas n'est pas proposé. Un fournisseur
  est **activable** dès que le préflight sans réseau de sa `config_version` est vert (clé
  présente et déchiffrable, URL conforme à la matrice d'egress, budget admissible) ; aucun test
  d'inférence n'est exigé de l'utilisateur (décision de Bibi du 14 octobre 2026). Il ne devient
  moteur agentique que si la sonde d'outils aller-retour a réussi ; cette sonde est lancée par
  boby lui-même quand le client choisit l'IA comme moteur, sans étape à sa charge. **Admission commune** à chaque
  tentative, à chaque chunk et avant chaque exécution d'un outil proposé par le fournisseur
  (gate, verrou, ligne active non supprimée, `config_version`, kill switch, coffre, egress,
  budget). Tous les réglages sont audités (`settings.providers`, `settings.agentic_driver`).
- **Egress** : tout appel fournisseur (listing, chat, outils, sondes, chaque retry) passe par un
  **transport contrôlé** (`providers/transport.ts`) sous un **contexte d'egress serveur**
  obligatoire : profil lu dans les réglages du serveur, jamais dans la requête ; destination
  classée sur l'adresse résolue selon la **matrice normative** (section « Egress : matrice
  normative ») ; résolution DNS validée puis épinglée sur la connexion effective ; redirections
  refusées ; vérification TLS du nom d'hôte conservée. Tant que la spec 016 n'a pas raccordé ses
  politiques, seul le profil « non défini » est actif : Local, Résidence UE et Souverain sont
  affichés indisponibles. L'écran affiche l'hôte de destination et ce qui y part : le message,
  l'historique de la conversation, les préfixes injectés (skills, mémoires V1 et V2, contexte
  boby : `orchestrator.ts:184-201`) et, en run, les résultats d'outils.
- **Budget** : chaque fournisseur porte un tarif $/Mtok entrée et sortie (saisi, sinon rapporté
  par l'endpoint et validé, sinon estimatif au tarif le plus élevé de la table interne), un
  plafond de sortie par appel et un budget quotidien optionnel. Avant **chaque tentative**
  d'appel, un coût majoré (entrée estimée + plafond de sortie, au tarif retenu) est **réservé
  atomiquement** contre le plafond global, le plafond du fournisseur et, en run, le reste du cap
  du run ; il est réconcilié après la réponse. Ce sont des bornes sur les estimations de boby,
  pas sur la facture du fournisseur. `BOBY_DAILY_BUDGET_USD=0` et
  `agentic.cost.max_usd_per_run=0` désactivent toujours leur plafond (`budget.ts:129-133`,
  `cost.ts:91-99`) : l'écran le signale.
- **Chirurgie** : un dossier `src/server/providers/` (store, configuration, politique d'URL et
  contexte d'egress, coffre, transport, garde de sortie, admission, point d'appel commun,
  connecteur, listing, qualification, routes, bootstrap), `billing/rates.ts` et
  `billing/reservations.ts`, deux nouveaux clients HTTP `connectors/anthropic_messages.ts` et
  `connectors/google_generative.ts`, puis des ancrages minimaux : registre dynamique, un variant
  d'identité de driver, un tarif explicite dans `agentic/cost.ts`, un écran. Les CLI existants
  ne bougent pas.
- **Données** : tables `providers`, `provider_secrets` et `budget_reservations`
  (`CREATE TABLE IF NOT EXISTS`, patron `db.ts:696-706`) ; suppression douce des fournisseurs
  (`deleted_at`) parce que `messages.author_id` et `daily_agent_calls.agent` référencent l'id ;
  le chiffré de la clé, lui, est supprimé pour de bon. Aucune colonne ajoutée aux tables
  existantes : `daily_agent_calls.agent` est déjà un TEXT libre (`db.ts:437-445`).
- **Plateforme / tests** : Node 22, `node:sqlite`, aucune dépendance npm. Tests `node --test` à
  côté des modules ; faux fournisseurs `node:http` sur `127.0.0.1:0` (patron
  `mcp/external/client.test.ts:13-34`) ; résolveur DNS et transport **injectés** dans les tests
  de politique (aucune résolution réelle) ; suites fournisseur exécutées sous une **barrière
  d'egress** (`scripts/test-egress-barrier.mjs` chargé par `--import`) qui refuse toute
  connexion et toute résolution hors loopback, prouvée par un test négatif (le lanceur actuel
  n'isole que l'environnement : `scripts/test-all.mjs:273-310`) ; `BOBY_KEYCHAIN_FILE`
  obligatoire sous `NODE_ENV=test` (`keychain.ts:30-32`) et racine de coffre de test sous le
  dossier de la campagne ; `src/server/providers` ajouté aux dossiers en série
  (`scripts/test-all.mjs:40-56`, base partagée par dossier) ; parcours UI complet couvert par un
  test e2e (harness `tests/e2e/harness.mjs`). Diff couvert ≥ 80 %.
- **Simplicité (décision 20)** : un écran ; trois champs visibles (préréglage, clé, modèle) ;
  deux boutons (« Continuer », « Activer ») ; « Tester » reste disponible mais facultatif ; nom et URL pré-remplis par le
  préréglage, tarif, budget et plafond de sortie repliés dans « Avancé ». Tout ce qui exige un
  terminal, un YAML ou une variable d'environnement est un échec de cette spec, y compris la
  racine du coffre (créée par boby) et l'activation de la fonction (bandeau dans l'écran).

## Mécanisme

### Modèle de données

Table `providers` :

| Colonne | Type | Rôle |
|---|---|---|
| `id` | TEXT PK | `prov_` + 12 hex, jamais réutilisé ; sert d'`author_id` dans `messages`, de clé `killswitch:<id>`, de clé du breaker et de `daily_agent_calls.agent` |
| `name` | TEXT | nom affiché, 1 à 40 caractères, unique parmi les lignes non supprimées ; pré-rempli par le préréglage |
| `type` | TEXT | `openai_compatible` / `anthropic_api` / `google_api` |
| `base_url` | TEXT | URL de base canonique validée par la matrice (≤ 512 car., sans identifiants, sans query string, sans fragment) ; les routes sont construites par `providerRoute(base, chemin)`, jamais par concaténation brute (aujourd'hui `openrouter_base.ts:203`, `:423`) |
| `model` | TEXT | identifiant du modèle choisi (≤ 128 car., `[A-Za-z0-9._:/-]`) |
| `models_json` | TEXT | ids rapportés au dernier listing (≤ 500 ids de ≤ 128 car., passés par la garde anti-réémission), noms lisibles et fenêtres de contexte si rapportés, horodatage |
| `capabilities_json` | TEXT | `{ streaming, tools, reasoning }` : `streaming` et `reasoning` déclarés par le type, `tools` **observé** par la sonde d'outils aller-retour |
| `price_in_usd_per_mtok`, `price_out_usd_per_mtok` | REAL NULL | tarif retenu, nombres finis de 0 à 1000 ; NULL = inconnu |
| `price_source` | TEXT | `user` / `endpoint` / `preset_local` / `estimatif` |
| `max_output_tokens` | INTEGER | plafond de sortie demandé à chaque appel et base de la réservation : 8 192 au départ, 256 à 32 768, réglable dans « Avancé » |
| `daily_budget_usd` | REAL NULL | plafond quotidien propre ; NULL = aucun plafond propre (le global s'applique toujours s'il est actif) |
| `health_json` | TEXT NULL | dernier `HealthStatus` (`connectors/types.ts:58-83`), projeté, sans secret |
| `test_json` | TEXT NULL | dernière qualification `{ config_version, preflight_ok, inference_ok, tools_ok, category, tested_at }`, projetée, sans sortie brute |
| `enabled` | INTEGER | 0 à la création (brouillon) ; 1 seulement par `/enable` quand le préflight sans réseau de la `config_version` courante est vert (décision de Bibi du 14 octobre 2026 : `inference_ok` n'est plus exigé) ; reste à 1 tant que le client ne modifie, ne coupe ni ne supprime le fournisseur |
| `config_version` | INTEGER | incrémenté à chaque modification (URL, modèle, clé remplacée ou supprimée) ; entre dans l'empreinte de santé (`registry.ts:93-122`) : la limite assumée « clé rotée sous le même nom » est levée pour les fournisseurs |
| `idempotency_key` | TEXT UNIQUE | jeton tiré par l'écran à l'ouverture du dialogue ; un second `POST` avec le même jeton renvoie le même brouillon |
| `created_at`, `updated_at`, `deleted_at` | TEXT | ISO 8601 ; `deleted_at` = suppression douce |

Table `provider_secrets` : `provider_id` TEXT PK (référence `providers.id`), `ciphertext_b64`,
`iv_b64`, `auth_tag_b64`, `created_at`. AES-256-GCM, IV aléatoire de 12 octets, tag de
16 octets (mêmes primitives `node:crypto` que `credentials.ts:94-108`), clé maître = racine du
coffre (section « Sécurité des clés »). Aucune valeur dérivée de la clé (empreinte, préfixe,
longueur) n'est stockée, comme pour l'empreinte de configuration (`registry.ts:99-102`). Une
ligne présente = `has_key:true`.

Table `budget_reservations` : `id` TEXT PK, `day_key`, `provider_id`, `kind`, `run_key` NULL,
`reserved_usd`, `settled_usd` NULL, `state` (`open` / `settled` / `recovered`), `created_at`,
`settled_at`. La dépense du jour vue par un plafond = `SUM(daily_agent_calls.estimated_usd)` +
`SUM(reserved_usd)` des réservations `open`.

### Types de fournisseurs v1

| Type | Chat (council, chat) | Outils (runs agentiques) | Liste des modèles | Couvre |
|---|---|---|---|---|
| `openai_compatible` | `POST {base}/chat/completions` en SSE : logique de `streamOpenAICompatible` (`openrouter_base.ts:138-310`) conservée mais **paramétrée** : transport contrôlé injecté à la place de `fetch`, aucun en-tête `Authorization` sans clé (aujourd'hui `Bearer` toujours envoyé, `:161-165`), plafond de sortie, bornes d'octets ; `includeReasoning` seulement si l'hôte est OpenRouter (`:61-63`, `:195-201`) | `chatCompletionWithTools` (`:389-474`) paramétré de même + lecture de `usage` | `GET {base}/models` → `data[].id` (doc OpenAI, https://developers.openai.com/api/reference/resources/models/methods/list, consultée le 13 oct. 2026) | OpenAI, Mistral, DeepSeek, Kimi API, Groq, OpenRouter, Together, vLLM, Ollama (`http://localhost:11434/v1` = Ollama de la machine qui héberge boby, clé ignorée : https://docs.ollama.com/api/openai-compatibility, consulté le 13 oct. 2026), LM Studio |
| `anthropic_api` | `POST /v1/messages` avec `stream:true`, en-têtes `x-api-key` + `anthropic-version` ; nouveau `connectors/anthropic_messages.ts` sur le transport contrôlé | même client : `tools`, blocs `tool_use` / `tool_result` traduits depuis le format OpenAI du `ToolDriver` | `GET /v1/models` → `data[].id`, `display_name`, `max_input_tokens` (https://platform.claude.com/docs/en/api/models-list, consulté le 13 oct. 2026) | Anthropic en direct, clé API du client |
| `google_api` | `POST /v1beta/models/{model}:streamGenerateContent?alt=sse` ; nouveau `connectors/google_generative.ts` sur le transport contrôlé ; clé : en-tête `x-goog-api-key` s'il est vérifié en PR, sinon paramètre `key` ajouté par le transport au seul moment de l'envoi, jamais persisté, journalisé ni inclus dans une erreur | `functionDeclarations`, livré en dernier (PR 13b) ; tant qu'il n'est pas là : `tools:false` et refus explicite comme moteur | `GET /v1beta/models` → `models[].name`, `supportedGenerationMethods` (filtre `generateContent`), `inputTokenLimit` (https://ai.google.dev/api/models, consulté le 13 oct. 2026 : clé en paramètre `key` documentée ; en-tête `x-goog-api-key` non vérifié) | Gemini en direct |
| CLI existants | inchangés (`claude-cli.ts`, `codex-cli.ts`, `gemini-cli.ts`, `kimi-cli.ts`, `grok_api.ts`) | inchangés (`ClaudeCliToolDriver`) | sans objet | abonnements du client |

Préréglages de l'écran (statiques, modifiables) : OpenAI, Anthropic, Google, Mistral, DeepSeek,
Kimi, Groq, OpenRouter, Together, Ollama, vLLM, LM Studio, Autre (compatible OpenAI). Un
préréglage n'est proposé que si son type figure dans `READY_TYPES` ; il pré-remplit nom, type,
URL et un lien « Où trouver ma clé » (adresses vérifiées au moment de la PR de l'écran : aucune
n'est vérifiée dans cette session). Il ne fait que pré-remplir ; la compatibilité réelle d'un
fournisseur est **constatée par le test**, jamais présumée : seuls OpenAI, Anthropic, Google et
Ollama ont été vérifiés sur documentation le 13 octobre ; DeepSeek l'est par le code existant
(`deepseek_api.ts:23-24`, `api.deepseek.com/v1` via le client OpenAI-compatible) ; Mistral,
Kimi API, Groq, Together, vLLM, LM Studio : non vérifiés dans cette session.

**Préréglages locaux** : `localhost` désigne la machine qui héberge le serveur boby, pas
l'ordinateur du client. Les préréglages Ollama, vLLM et LM Studio s'intitulent donc « sur la
machine qui héberge boby (<nom d'hôte du serveur>) ». Le libellé « sur cet ordinateur » n'est
proposé que lorsque l'installation déclare navigateur et serveur sur la même machine
(installateur local, spec 014) ; un cockpit hébergé propose seulement la machine du serveur ou
une adresse du réseau local, si le réglage LAN est ON.

### Parcours « Ajouter une IA » : un écran

Réglages → « Mes IA » (page `Council.tsx`) → bouton « Ajouter une IA » → boîte de dialogue
(`AppDialog`, patron `ConnectorsAdmin.tsx:13`) :

0. **Gate OFF** : à la place du bouton, un bandeau « L'ajout d'IA est désactivé » avec
   « Activer » (`POST /api/settings/providers`, session authentifiée, audité) ; si
   `READY_TYPES` est vide, le bandeau indique « fonction en cours de livraison », sans bouton.
1. **Préréglage** (cartes avec logo ; « Autre (compatible OpenAI) » demande l'URL) et **Clé**
   (`<input type="password" autocomplete="off">`, absente pour un préréglage local), avec le
   lien « Où trouver ma clé ». Nom et URL sont pré-remplis et modifiables dans « Avancé », avec
   tarif, budget quotidien et plafond de sortie (unités affichées : $ par million de tokens,
   $ par jour, tokens).
2. Bouton **« Continuer »** : `POST /api/providers` avec `idempotency_key` crée le brouillon
   (`enabled=0`) et le chiffré de la clé dans **une seule transaction** SQLite ; la racine du
   coffre est lue avant : indisponible → 503 « coffre indisponible », rien n'est écrit. Un double
   clic ou une nouvelle tentative avec le même jeton renvoie le même brouillon. Puis
   `POST /api/providers/:id/models` interroge la liste ; son échec ne défait pas le brouillon. La
   réponse ne contient jamais la clé (`has_key:true`) ; le champ Clé est vidé côté client et
   affiche « clé enregistrée », avec « Remplacer » et « Supprimer ».
3. **Modèle** : liste triée et filtrable, avec le nom lisible quand le fournisseur le rapporte
   (`display_name` chez Anthropic, `displayName` chez Google) et la fenêtre de contexte si elle
   est présente ; sélection automatique s'il n'y a qu'un modèle (comportement Hermes, doc locale
   `website/docs/integrations/providers.md:549-608`) ; si la liste est indisponible (message
   « liste indisponible : <catégorie> »), saisie libre de l'identifiant, testable directement.
4. Bouton **« Activer »** : `POST /api/providers/:id/enable { enabled:true, config_version }`
   dès que le préflight sans réseau de cette version est vert (qualification, section
   suivante) ; aucun test d'inférence obligatoire. Un bouton **« Tester »** facultatif lance
   `POST /api/providers/:id/test`. Si le premier appel réel échoue, la carte affiche la cause
   en français et la petite IA locale (spec 020) propose son aide ; l'IA reste activée. Le résultat est rendu avec
   les quatre états déjà affichés par la carte (`available`, `authenticated`,
   `inference_tested`, `failed`, `Council.tsx:172-183`), le tarif retenu et sa source, l'hôte de
   destination et ce qui y part. L'IA apparaît aussitôt dans le sélecteur de participants du
   composer (`Composer.tsx:163-164`, `:427`), dans les cartes « Mes IA », comme juge possible
   (`judgeId`) et, si `tools_ok`, avec l'option « Utiliser pour les runs »
   (`POST /api/settings/agentic-driver`).

**Brouillons** : un brouillon abandonné (fermeture, délai, échec) reste dans « Mes IA » avec
« Reprendre » et « Supprimer » ; aucune purge silencieuse. Un brouillon n'est jamais routable :
absent du registre, du composer, des juges et des moteurs.

Erreurs, en français et sans sortie brute du fournisseur : 401 → « clé refusée »
(`failedInference`, `registry.ts:488-507`, catégorise déjà 401) ; 403 → « clé refusée ou droits
insuffisants » et 404 → « URL incomplète : il manque sans doute /v1 » (catégories ajoutées :
403 et 404 tombent aujourd'hui dans « échec fournisseur non catégorisé ») ; délai → « pas de
réponse en 45 s » ; URL refusée → motif de la matrice (« adresse interne refusée », « la clé ne
se colle pas dans l'URL ») ; coffre → « coffre indisponible » ; budget → « budget atteint
(global ou fournisseur) » ; bornes → « réponse trop volumineuse ». Modifier l'URL ou le modèle,
remplacer ou supprimer la clé repasse `enabled=0` jusqu'à la réactivation de la nouvelle
version (`config_version` + 1, préflight vert, sans test obligatoire) et annule les appels actifs.

### Qualification d'un brouillon : préflight, preuves, activation

La sonde actuelle refuse les connecteurs désactivés (`registry.ts:546`, `:606`) et ne voit que
les connecteurs enregistrés : un brouillon ne peut pas l'emprunter, et la rendre permissive
contournerait la désactivation. `providers/qualify.ts` construit donc une instance
`ProviderConnector` **non enregistrée**, utilisable par la seule qualification :

1. **Préflight sans réseau** : gate ON, type dans `READY_TYPES`, ligne non supprimée, clé
   présente si requise et déchiffrable, URL conforme à la matrice pour le profil actif.
2. **Preuve d'inférence** : sentinelle `BOBY_HEALTH_OK` (`registry.ts:54`, 45 s, réponse
   ≤ 512 caractères comme `:568-572`), via le point d'appel commun (admission et réservation).
3. **Preuve d'outils, aller-retour complet** : un outil factice `boby_probe({ nonce })`,
   `tool_choice:"required"` (valeur déjà prise en charge, `openrouter_base.ts:358`), 20 s :
   l'appel doit porter le nom attendu et des arguments JSON valides contenant le nonce envoyé ;
   boby renvoie un `tool_result` synthétique contenant un second nonce ; le modèle doit conclure
   en texte contenant ce second nonce, sans nouvel appel, en 20 s. `tools_ok` seulement si les
   trois étapes passent. Aucun outil proposé pendant la sonde n'est exécuté : la qualification
   n'appelle jamais le dispatch.
4. **Activation** :
   `UPDATE providers SET enabled=1 WHERE id=? AND deleted_at IS NULL AND config_version=?`
   conditionné au préflight vert de cette version (décision de Bibi du 14 octobre 2026 : plus
   de preuve d'inférence obligatoire ; les preuves 2 et 3 sont facultatives pour le chat et le
   council, la preuve 3 reste requise pour devenir moteur) ; un résultat obtenu alors que la version a changé
   en cours de sonde est écarté. Le connecteur est alors enregistré à chaud.

`healthCheck()` du connecteur enregistré reste **sans réseau** et ne dépend pas du dernier test
(préflight seul) : `GET /api/connectors` au chargement de l'app (`App.tsx:228`) ne déclenche
aucun appel modèle (contrat `cli-connection-center.md`, « aucune inférence sur GET ou au montage
UI »).

### Du fournisseur au participant, au juge et au moteur

- **Registre dynamique** : `registry.ts` garde `CONNECTORS` (`:35-50`) pour les connecteurs du
  code et ajoute `registerDynamicConnector(c)` / `unregisterDynamicConnector(id)` ; `byId`
  (`:52`) devient une recherche sur les deux ensembles, utilisée par `getConnector` (`:333`),
  `listConnectors` (`:336`), `getEnabledConnectors` (`:344`), `lirePersisté` (`:130-147`,
  `byId.has`), `loadPersistedInferenceHealth` (`:240-275`), `probeAllConnectorInfo` (`:617`) et
  `allConnectorInfo` (`:735`). `connectorConfigFingerprint(id)` (`:117-122`) renvoie pour un
  fournisseur `sha256(type, base_url, model, clé présente, config_version)` : rien de secret,
  et la rotation de clé invalide la preuve de santé. `isEnabled` (`:315-320`, aujourd'hui kill
  switch et tier seulement) exige en plus, pour un id fournisseur : gate ON, type dans
  `READY_TYPES`, ligne `enabled=1` non supprimée.
- **`ProviderConnector implements Connector`** (`connectors/types.ts:107-132`) : `tier 1`,
  `kind "http"`, `hideFromCouncil false` ; `sendMessage` → `toRoleMessages(req, { name, model })`
  (`prompt.ts:287`) ; `fetchReply` → client du type, via le point d'appel commun ;
  `healthCheck()` **sans réseau** (préflight : clé présente si requise, URL conforme, gate ON,
  non supprimé).
- **Admission commune et révocation** : `providers/admission.ts` expose
  `assertProviderAdmissible(id, config_version)` (gate, verrou, `enabled`, suppression,
  `config_version`, kill switch, coffre, contexte d'egress). Elle est appelée par le point
  d'appel commun avant **chaque tentative**, y compris chaque retry de `retryWithBackoff` ; par
  le contrôle par chunk déjà en place pour council et chat (`prepareConnectorRequest`,
  `registry.ts:383-422`, qui ne vérifie aujourd'hui que `isEnabled` et l'empreinte et qu'on
  étend au lieu de le recréer) ; par le driver avant chaque `complete` ; par la boucle avant
  d'exécuter un appel d'outil proposé par un fournisseur. Un registre des appels actifs par
  fournisseur (`AbortController`) est annulé à la désactivation, à la suppression, à toute
  modification, à la gate OFF et au kill switch : la requête en cours est interrompue et ses
  effets refusés (aucun chunk persisté après la révocation, aucun outil exécuté, run terminé
  « fournisseur désactivé »). Au redémarrage, `bootstrap.ts` ne réenregistre que les lignes
  admissibles.
- **Council et chat** : `resolveParticipants` (`orchestrator.ts:570-598`) résout par id ; un
  fournisseur activé est admis comme les autres (`prepareConnectorRequest`,
  `registry.ts:383-422`) ; le juge suit l'ordre existant, `input.judgeId` d'abord
  (`:1044-1061`) ; boss mode (`boss_mode.chef_id`) et fast pool inchangés. `ConnectorInfo`
  (`types.ts:135-149`) gagne `custom?: { provider_id, type, model, host }` et
  `price?: { in, out, source }` ; `Council.tsx:19-39` cesse de filtrer sur une table figée de
  fournisseurs et rend les cartes `custom` avec le logo par défaut (`AILogo.tsx:102`).
- **Runs agentiques** : `DriverIdentity` (`agentic/identity.ts:2-5`) gagne
  `{ version:1, provider:"custom", provider_id, model, endpoint }`, `endpoint` = `base_url`
  canonique ; `parseDriverIdentity` (`:7-21`) fait pour ce variant un contrôle de forme
  (`https:` ou `http:`, sans identifiants, query ni fragment) ; la classe de destination est
  revérifiée par l'admission à la reprise. `resolveDriver(opts)` (`driver.ts:88-95`)
  accepte `providerId` et construit `ProviderToolDriver` (`openai_compatible` via
  `chatCompletionWithTools` paramétré, `anthropic_api` via le client Anthropic, `google_api` en
  PR 13b), qui passe par le point d'appel commun ; `resolvePersistedDriver` (`:110-122`) ne
  reprend un run que si la ligne est admissible et porte le même `endpoint` et le même `model`
  (dérive = refus, comme aujourd'hui). Choix du moteur, par priorité : champ
  `driver_provider_id` de `POST /api/agentic/run` (`routes.ts:122`, `:140`) et de `runEngine`
  (`run_engine.ts:906`) ; puis réglage **nouveau** `agentic.driver.default` (`"cli"` ou un
  `provider_id`, écrit par `POST /api/settings/agentic-driver`) ; puis le comportement actuel,
  piloté par la variable `BOBY_AGENTIC_DRIVER` (`driver.ts:76-79`). Un fournisseur sans
  `tools_ok` est refusé en 409 avec le motif. Avant chaque `complete`, la réservation est aussi
  confrontée au reste du cap du run : si elle n'y tient pas, le run se termine `cost_exceeded`
  **avant** l'appel (aujourd'hui le dépassement est borné à un tour, `loop.ts:640-647` ; inchangé
  pour les drivers CLI). `driverIdentityLine` (`loop.ts:211-217`) reçoit le libellé
  « <nom> (<modèle>) ».
- **Coût réel quand il existe** : `ChatWithToolsResult` (`openrouter_base.ts:340-349`) gagne
  `usage?`, validé (entiers finis ≥ 0) ; `estimateCallCostUsd` (`agentic/cost.ts:67-87`) reçoit
  le **tarif explicite** du fournisseur (`rateFor(provider_id)`) au lieu de `priceForModel`, qui
  choisit par regex sur le nom du modèle (`:34-37`) ; coût imputé = maximum de l'usage déclaré
  valide et de l'estimation par caractères : un usage absent, invalide ou sous-déclaré ne fait
  jamais baisser l'imputation.

### Budgets par fournisseur : tarifs, réservations, point d'appel commun

- **Tarifs** (`billing/rates.ts`) : `rateFor(agentId)` → `{ inUsdPerMtok, outUsdPerMtok,
  source }`, dans cet ordre : saisie du client (`user`) ; tarif rapporté par l'endpoint
  (`endpoint`, retenu seulement s'il est fini, ≥ 0 et ≤ 1000 $/Mtok après conversion de l'unité
  documentée par la source) ; `preset_local` (0 $ pour un préréglage loopback, modifiable) ;
  `estimatif` = tarif le plus élevé de la table interne (15 $ / 75 $ par Mtok, `cost.ts:25`),
  affiché comme estimatif. Le repli actuel 5 $ / 15 $ (`cost.ts:32`) n'est pas un majorant de
  cette table et ne sert pas aux fournisseurs. `estimateKindCostUsd(agentId, kind)` = volume
  nominal par `CallKind` × tarif ; pour les quatre CLI (`claude`, `codex`, `gemini`, `kimi`), les
  constantes d'`ESTIMATES_USD` (`budget.ts:34-39`) restent les valeurs figées (zéro changement
  de comportement). `AgentName` (`budget.ts:26`) devient `string` avec `isBuiltinAgent()`.
- **Réservations** (`billing/reservations.ts`) : `reserve({ provider_id, kind, run_key?, usd })`
  dans une transaction `BEGIN IMMEDIATE`, sans `await` entre lecture et écriture : refus si la
  dépense du jour, réservations ouvertes comprises, plus `usd` dépasse le plafond global (s'il
  est actif), le plafond du fournisseur (s'il existe) ou le reste du cap du run ; sinon
  insertion `open`. `usd` = (entrée estimée à caractères / 4 × tarif d'entrée +
  `max_output_tokens` × tarif de sortie) / 10⁶. `settle(id, usd)` écrit la dépense réconciliée
  dans `daily_agent_calls` (`recordAgentCallCost(provider_id, kind, usd, false)`,
  `budget.ts:165-180`) et ferme la réservation dans la même transaction. Aujourd'hui le contrôle
  (`assertWithinBudget`, `budget.ts:131-138`) et l'écriture (`recordAgentCall`, `:144-157`) sont
  séparés par l'attente réseau : plusieurs appels simultanés peuvent être admis sur le même
  solde.
  - **Appel interrompu ou incertain** (abandon après envoi, erreur réseau après émission,
    délai) : réglé au montant réservé, sauf `usage` reçu.
  - **Crash** : au démarrage, les réservations `open` antérieures passent `recovered` au montant
    réservé (audit `budget.reservation_recovered`).
  - **Plafond global** : `getDailyCostUsd` (`budget.ts:88-93`) compte aussi les réservations
    ouvertes ; les CLI voient donc la dépense des fournisseurs en cours, mais leur chemin
    (contrôle puis enregistrement) n'est pas modifié (non-goal).
  - **Plafonds désactivés** : `BOBY_DAILY_BUDGET_USD=0` désactive le global comme aujourd'hui
    (`budget.ts:129-133`) ; un fournisseur payant (tarif > 0 ou estimatif) n'est activable que si
    au moins un plafond est actif, global ou propre (question à Bibi ci-dessous).
  - **Génération bornée** : chaque requête porte `max_output_tokens` dans le champ propre au
    type (noms exacts à vérifier sur la documentation de chaque fournisseur en PR : non vérifiés
    ici) ; un fournisseur qui l'ignore est coupé par les bornes d'octets et son dépassement est
    imputé.
- **Point d'appel commun** (`providers/call_gate.ts`) : admission et réservation **avant chaque
  tentative** (retry compris), appel par le transport contrôlé, garde de sortie, réconciliation.
  Toutes les surfaces y passent : council et chat (`runConnector`, `orchestrator.ts:180-230` :
  refus = bulle `error` « budget du fournisseur atteint », patron `council-runner.ts:290-310`) ;
  runs agentiques (`ProviderToolDriver`, avant `driver.complete`, `loop.ts:723`) ; sondes
  (« Tester », qualification, « Tester tous les connecteurs » `POST /api/connectors/test` et
  `POST /api/connectors/:id/health`, `app.ts:1398-1419`, qui passent par
  `probeConnectorInference`, `registry.ts:602-624`) ; listing (sans coût, mais admission et
  transport). Quand le driver est `custom`, la boucle impute sur `provider_id` au lieu
  d'`agentNameForModel(model)` (`loop.ts:751`). Les CLI ne gagnent aucune comptabilité nouvelle
  (non-goal). `/budget` Telegram (`telegram/handlers.ts:141`) affiche le nom du fournisseur, la
  dépense réconciliée et les réservations ouvertes.
- Le compteur web (`pricing.ts:17-38`) lit `price` et sa source dans `ConnectorInfo` quand ils
  sont présents et garde `AGENT_RATES` et `FALLBACK_RATE` pour les ids historiques.

### Santé, test et pannes

| Mécanisme | Réutilisé tel quel | Ajout v1 |
|---|---|---|
| Sonde d'inférence | `probeConnectorInference` sentinelle 45 s, TTL 15 min, persistance scellée par empreinte (`registry.ts:533-616`) | via le point d'appel commun (admission et réservation) ; brouillons par le chemin de qualification ; déclenchée par « Tester » et « Tester tous les connecteurs » ; jamais au chargement |
| Breaker | 3 échecs → ouvert 30 s, exponentiel ≤ 600 s, un seul probe en half-open (`health/circuit_breaker.ts:28-116`) ; état exposé par `GET /api/health/connectors` (`app.ts:1278-1313`) | aucun |
| Retry / backoff | `retryWithBackoff` 3 tentatives (5 en perf mode), 429 avec `Retry-After` ≤ 30 s, 401/403/404 fatals (`perf_mode.ts:112-152`, `openrouter_base.ts:212-244`) | même politique dans les clients Anthropic et Google ; **chaque tentative** repasse l'admission et réserve |
| Monitor | cycle sur `listConnectors()` activés, `connector_health_log`, `health.down` après N cycles, alerte Telegram (`health/monitor.ts:154-210`) | les fournisseurs entrent dans la boucle sans code (préflight sans réseau, aucune inférence) ; `repair.ts` : stratégie `none` (reset du breaker par le bouton « Réinitialiser », `app.ts:1317-1324`) |
| Affichage | carte « Mes IA » : quatre états, détail, « Tester » (`Council.tsx:149-199`) ; `isConnectorSelectable` (`connector_selection.ts:4-25`) | hôte de destination et données envoyées, tarif et source, dépense du jour, réservations ouvertes et plafond, dernier motif catégorisé (jamais la sortie brute) |
| Concurrence des sondes | `probeAllConnectorInfo` tout en parallèle (`registry.ts:617-623`) | au plus 4 sondes de fournisseurs à la fois (boucle sans dépendance) |
| Kill switch | `killswitch:<id>` (`registry.ts:280-285`), interrupteur de la carte, audit `connector.killswitch` (`app.ts:1421-1428`) | identique pour un fournisseur, et annulation des appels actifs ; `enabled=0` est l'état durable, le kill switch reste l'arrêt immédiat |

### Sécurité des clés et egress

1. **Coffre fournisseur** (`providers/vault.ts`) : chiffrement AES-256-GCM dans
   `provider_secrets` ; **racine de confiance séparée** : une clé maître de 32 octets dans un
   fichier `provider-vault.key` (0400, dossier 0700), placé hors de `BOBY_DATA_ROOT`, hors de la
   base et hors des sauvegardes de données, créé par boby à la première activation (ni terminal,
   ni variable d'environnement) ; jamais de repli en base ni en clair. Aucun sous-processus :
   rien ne passe par `argv`. Protection réelle, écrite telle quelle dans la doc : un vol de la
   base ou d'une sauvegarde ne livre pas les clés ; une compromission du serveur, si. Racine
   absente ou illisible → erreur neutre « coffre indisponible », appels fournisseurs refusés ;
   racine perdue → clés à ressaisir (message dans l'écran ; consigne de sauvegarde séparée de la
   racine dans l'installateur, spec 014). Variante non retenue en v1 : racine dans le Keychain
   macOS, seulement si une écriture sans secret dans `argv` est vérifiée (`security -i` sur
   stdin : **non vérifié**). Les backends actuels restent tels quels pour leurs usages et ne
   servent pas aux fournisseurs (`keychain.ts` : `argv` sous macOS, clair 0600 sous Linux ;
   `credentials.ts` : `BOBY_GATEWAY_KEY` obligatoire en production). Décision Bibi ci-dessous.
2. **Lecture et frontière de déchiffrement** : déchiffrement par le point d'appel commun, dans
   le processus serveur, au moment de chaque tentative ; jamais retenue au-delà de la requête,
   jamais passée à un sous-processus, à un CLI ni à l'exécution isolée des runs (microVM C2bis,
   plan v3 §9), jamais placée dans une URL persistée (Google : voir le type `google_api`). Les
   erreurs du coffre sont catégorisées (« coffre indisponible », « clé illisible ») sans message
   système brut. L'indicateur du plan « 0 clé hors du coffre local » (plan v3 §0 point 7, §11
   KPI 10) devient vérifiable par les tests canari (`vault.test.ts`, `routes_inject.test.ts`) :
   base, WAL, logs, audit, réponses et événements balayés.
3. **Projections autorisées** : toute sortie (réponses JSON, WS, `audit_events`, `audit.jsonl`,
   logs, `health_json`, `models_json`, `test_json`, identités de driver, messages d'erreur) est
   construite champ par champ depuis une liste blanche (`toProviderView`, `toAuditPayload`,
   `toLogFields`) ; jamais d'objet ligne, de requête, d'en-tête ni d'erreur relayés tels quels ;
   `redactDeep` (`redact.ts:156-168`) reste un filet. Les erreurs fournisseur sont catégorisées
   (401, 403, 404, délai, budget, bornes, coffre, autre) et ne portent ni le corps brut ni l'URL
   (aujourd'hui `openrouter_base.ts:248-250` et `:457-459` incluent `baseUrl` et 300 caractères
   du corps).
4. **Garde anti-réémission** (`providers/output_guard.ts`) : la valeur exacte de la clé, et sa
   forme encodée pour URL, est recherchée dans tout ce que renvoie le fournisseur avant
   persistance ou diffusion : deltas, raisonnement, noms et arguments d'appels d'outils, ids de
   modèles, champs d'erreur ; en flux, une fenêtre glissante de `longueur(clé) - 1` caractères
   détecte une clé répartie entre plusieurs chunks. Détection → masquage `[clé masquée]`, arrêt
   du flux, catégorie « fournisseur suspect », audit `providers.key_echo` sans la valeur.
5. **Client web** : la clé est nécessairement saisie dans le navigateur ; « jamais au client
   web » signifie qu'aucune réponse du serveur ne la renvoie. Champ `password` vidé après
   envoi ; « Remplacer » = `PUT /api/providers/:id/key` ; « Supprimer » =
   `DELETE /api/providers/:id/key` (chiffré supprimé, `enabled=0`, `config_version` + 1).
6. **Transport contrôlé** (`providers/transport.ts`) : `node:http` / `node:https` avec une
   fonction `lookup` qui résout, classe **toutes** les adresses selon la matrice (réponse mixte
   → refus) et ne remet au socket que l'adresse validée : la connexion effective utilise
   l'adresse contrôlée, ce qui ferme la fenêtre de rebinding que `ssrf_guard.ts:11-13` reconnaît
   ne pas couvrir. L'option `lookup` de `http.request` est respectée (essai local du 13 octobre
   2026 sous Node v26.3.0 : requête vers `provider.invalid` servie par un faux serveur
   127.0.0.1, en-tête `Host` d'origine conservé ; à revérifier sous Node 22 en PR). Vérification
   TLS sur le nom d'hôte d'origine (`servername`), jamais `rejectUnauthorized:false` ;
   redirections jamais suivies (3xx = erreur catégorisée) ; utilisé pour listing, chat, outils,
   sondes et chaque retry. Les appels actuels (`fetch` sans option `redirect`, donc redirections
   suivies, `openrouter_base.ts:216-221`, `:427-432`) ne sont pas réutilisés tels quels pour
   les fournisseurs.
7. **Entrées du fournisseur, bornes en octets pendant la lecture** (valeurs de départ, ajustées
   après mesure en PR) : ligne SSE ≤ 256 Kio (aujourd'hui le tampon de ligne grossit sans
   limite, `openrouter_base.ts:255-265`) ; texte visible cumulé ≤ 1 Mio ; raisonnement
   ≤ 256 Kio ; corps JSON non streamé ≤ 2 Mio, lu avant `JSON.parse` (aujourd'hui `res.json()`
   lit tout, `:462`) ; arguments d'un appel d'outil ≤ 64 Kio ; appels d'outils par réponse ≤ 16 ;
   corps d'erreur lu ≤ 4 Kio (aujourd'hui lu en entier puis tronqué, `:247`, `:456`) ; listing
   lu ≤ 4 Mio, 500 ids × 128 caractères retenus. Dépassement → abandon effectif du transport
   (`reader.cancel()` et abort), catégorie « réponse trop volumineuse ».
   `TOOL_RESULT_CHAR_CAP` (`loop.ts:189`, `:270`) borne les résultats d'outils réinjectés, pas
   les réponses du modèle.

### Egress : matrice normative

Une seule matrice, testée telle quelle ; aucune PR n'en choisit une autre. La classe se décide
sur l'adresse **résolue** (ou littérale), jamais sur le nom. `isBlockedIp`
(`ssrf_guard.ts:21-46`) est réutilisé pour reconnaître les plages, mais il range loopback, privé
et CGNAT dans un même « interne » : `url_policy.ts` les distingue, et ajoute multicast et
broadcast, qu'il ne couvre pas.

| Destination (adresse résolue) | `https:` | `http:` | Profil « non défini » (seul actif en v1) | Profil Souverain (fonction pure prête, actif avec 016) |
|---|---|---|---|---|
| Publique | oui | non | autorisée | refusée sauf hôte de l'allowlist du profil (vide tant que 016 n'est pas livrée) |
| Loopback `127.0.0.0/8`, `::1`, `localhost` (machine du serveur boby) | oui | oui | autorisée | autorisée |
| Privée `10/8`, `172.16/12`, `192.168/16`, ULA `fc00::/7` | si réglage LAN ON | si réglage LAN ON | refusée ; autorisée si `providers.lan_endpoints.enabled` | idem |
| CGNAT `100.64.0.0/10` (Tailscale) | si réglage LAN ON | si réglage LAN ON | comme privée | comme privée |
| Link-local `169.254.0.0/16` (IMDS), `fe80::/10`, `0.0.0.0/8`, `::`, multicast, broadcast | non | non | toujours refusée | toujours refusée |
| Réponse DNS mixte (au moins une adresse refusée) | non | non | refusée | refusée |

Toujours refusés aussi : identifiants, query string et fragment dans l'URL ; schéma autre que
`http:` / `https:`. Les profils Local et Résidence UE prendront la même forme (allowlist du
profil) quand 016 les livrera ; d'ici là ils sont indisponibles.

### Points d'ancrage (lignée `main` `1470d13`, 13 octobre 2026)

| Fichier | Point | Changement |
|---|---|---|
| `src/server/providers/store.ts` (nouveau) | tables `providers`, `provider_secrets`, `budget_reservations` | CRUD, idempotence, brouillons, suppression douce, `config_version`, vues projetées |
| `src/server/providers/config.ts` (nouveau) | gates | `providers.custom.enabled`, `providers.lan_endpoints.enabled`, `READY_TYPES` |
| `src/server/providers/url_policy.ts` (nouveau) | pure | `assertProviderUrlAllowed(url, { profile, lanEnabled, allowlist, resolve })` selon la matrice, résolveur injecté, `providerRoute(base, chemin)` ; réutilise `isBlockedIp` |
| `src/server/providers/egress.ts` (nouveau) | contexte | `egressContext()` lu dans les réglages du serveur ; profils 016 indisponibles |
| `src/server/providers/vault.ts` (nouveau) | coffre | AES-256-GCM, racine `provider-vault.key`, erreurs neutres |
| `src/server/providers/transport.ts` (nouveau) | HTTP | `lookup` validé et épinglé, sans redirection, TLS conservé, bornes d'octets, annulation |
| `src/server/providers/output_guard.ts` (nouveau) | sorties | anti-réémission, bornes de flux et d'outils |
| `src/server/providers/admission.ts` (nouveau) | admission | `assertProviderAdmissible`, registre des appels actifs |
| `src/server/providers/call_gate.ts` (nouveau) | point d'appel | admission, réservation, transport, garde, réconciliation |
| `src/server/providers/connector.ts` (nouveau) | `Connector` | `ProviderConnector` par type ; `healthCheck()` sans réseau |
| `src/server/providers/models_list.ts` (nouveau) | listing | `GET /models`, `GET /v1/models`, `GET /v1beta/models` ; bornes ; extraction de tarif si présent |
| `src/server/providers/qualify.ts` (nouveau) | qualification | brouillon non enregistré, preuves, activation liée à `config_version` |
| `src/server/providers/routes.ts` (nouveau) | HTTP | `GET /api/providers`, `POST /api/providers`, `PATCH /api/providers/:id`, `PUT` et `DELETE /api/providers/:id/key`, `POST /api/providers/:id/models`, `/test`, `/enable`, `DELETE /api/providers/:id`, `POST /api/settings/providers` (accessible gate OFF), `POST /api/settings/agentic-driver` ; enregistré à côté de `registerCodexConnectionRoutes` (`app.ts:1396`) |
| `src/server/providers/bootstrap.ts` (nouveau) | démarrage | enregistre les lignes admissibles si la gate est ON ; réservations orphelines → `recovered` ; bascule à chaud |
| `src/server/connectors/anthropic_messages.ts` (nouveau) | client | stream, outils, liste des modèles, sur le transport contrôlé |
| `src/server/connectors/google_generative.ts` (nouveau) | client | stream, liste des modèles ; outils en PR 13b |
| `src/server/billing/rates.ts` (nouveau) | tarifs | `rateFor` (`user` → `endpoint` → `preset_local` → `estimatif`), `estimateKindCostUsd`, table figée des quatre CLI |
| `src/server/billing/reservations.ts` (nouveau) | réservations | `reserve`, `settle`, reprise après crash |
| `connectors/registry.ts` 35-52, 117-122, 130-147, 240-275, 315-320, 333-351, 383-422, 602-624, 735 | registre | ensemble dynamique, empreinte fournisseur, `isEnabled` étendu, contrôle par chunk étendu, sondes des fournisseurs via le point d'appel commun, 4 sondes max |
| `connectors/types.ts` 135-149 | `ConnectorInfo` | `custom?`, `price?` |
| `connectors/openrouter_base.ts` 138-310, 340-349, 389-474 | clients OpenAI-compatibles | transport injectable, `Authorization` seulement avec clé, plafond de sortie, bornes, `usage?` ; chemins des connecteurs hérités inchangés quand aucun transport n'est injecté |
| `agentic/cost.ts` 67-87 | coût | tarif explicite, usage validé, plancher par caractères |
| `agentic/identity.ts` 2-21 ; `agentic/driver.ts` 76-122 | driver | variant `custom`, `providerId`, `ProviderToolDriver` via le point d'appel commun, réglage `agentic.driver.default` |
| `agentic/loop.ts` 211-217, 640-657, 723-751 | identité, coût, admission | libellé fournisseur, réservation contre le cap du run avant `complete`, admission avant dispatch, imputation sur `provider_id` |
| `agentic/routes.ts` 122, 140 ; `engine/run_engine.ts` 906 | choix du moteur | `driver_provider_id` validé (409 sans `tools_ok`) |
| `billing/budget.ts` 26-39, 88-93, 131-138, 165-180 | budget | `AgentName = string`, réservations ouvertes comptées, plafond par fournisseur, estimations via `rates.ts` |
| `orchestrator.ts` 180-230 | `runConnector` | fournisseurs via le point d'appel commun |
| `db.ts` après 706 | schéma | trois `CREATE TABLE IF NOT EXISTS` |
| `app.ts` 1388-1435, 2551 | connecteurs, settings | fournisseurs dans `GET /api/connectors` ; sondes historiques (`1398-1419`) via le point d'appel commun pour les fournisseurs ; `providersCustomEnabled`, `providersLanEndpointsEnabled`, `providersReadyTypes`, `agenticDriverDefault` dans `GET /api/settings` |
| `telegram/handlers.ts` 141 | `/budget` | nom du fournisseur, réservations ouvertes |
| `src/web/components/AddProviderDialog.tsx` (nouveau) ; `pages/Settings/Council.tsx` 19-39, 149-199 ; `lib/api.ts` 215-225 ; `lib/types.ts` 109-134 ; `lib/pricing.ts` 17-38 | cockpit | écran, bandeau gate OFF, « Avancé », cartes `custom`, moteur par défaut, routes, tarif serveur |
| `scripts/test-all.mjs` 40-56, 273-310 | tests | `src/server/providers` en série ; `--import` de la barrière d'egress pour les suites fournisseur |
| `scripts/test-egress-barrier.mjs` (nouveau) | tests | refus de toute connexion et de toute résolution hors loopback |
| `tests/e2e/providers_add.e2e.test.mjs` (nouveau) | e2e | parcours complet sans terminal (patrons `codex_connection.e2e.test.mjs`, `connector_request_admission.e2e.test.mjs`) |
| `docs/CONNECTORS.md` 37-69 | doc | section « Fournisseurs ajoutés par l'écran » ; `ollama.ts` signalé non enregistré dans `CONNECTORS` (code mort, laissé en place) |

### Sources observées (mécanismes cités, jamais copiés)

- **Hermes Agent** (MIT, v0.13.0, commit `dd0923b` du 12 mai 2026, source locale) :
  `hermes_cli/providers.py:1-18` (une seule source de vérité : catalogue models.dev + overlays +
  `providers:` de l'utilisateur), `:33-48` (overlay : `transport` openai_chat /
  anthropic_messages / codex_responses, `auth_type`, `base_url_env_var`) ;
  `hermes_cli/runtime_provider.py:62-64`, `:167`, `:198-228` (détection d'`api_mode` depuis
  l'URL, modes valides) ; `hermes_cli/config.py:3021-3028` (champs d'un fournisseur
  personnalisé : `name`, `base_url`, `api_key`, `api_mode`, `model`, `models`,
  `context_length`, `rate_limit_delay`, `key_env`) ; `hermes_cli/model_switch.py:1518-1535`
  (liste live `/models` quand une clé est disponible, opt-out `discover_models`) ;
  `hermes_cli/models.py:1300-1350` (tarifs lus dans `/v1/models`, cache par `base_url`),
  `:2159-2200` (Anthropic `GET /v1/models`, `x-api-key` + `anthropic-version`) ;
  `agent/usage_pricing.py:17-26` (`CostStatus` actual / estimated / included / unknown,
  `CostSource` provider_models_api / user_override / …) ; `agent/models_dev.py:1-37`
  (snapshot embarqué, cache disque, rafraîchissement réseau). Doc locale
  `website/docs/integrations/providers.md:549-608` (assistant « Custom endpoint », `/model
  custom` interroge `/models` et choisit seul s'il n'y a qu'un modèle), `:1123`, `:1154`
  (contexte détecté via `/models`, saisie vide = auto), `:1166-1188` (fournisseurs nommés,
  `key_env`, `api_mode`). Doc publique consultée le 13 octobre 2026 : l'assistant demande URL
  de base, clé, nom du modèle, mode d'API et fenêtre de contexte ; clés dans `~/.hermes/.env`
  via `key_env`, ou `api_key` en clair dans `config.yaml`, ou `key_cmd` ; `transport` remplace
  `api_mode` ; `discover_models` ; secrets attendus dans `.env`
  (https://hermes-agent.nousresearch.com/docs/user-guide/configuration, consultée le 13 oct. 2026).
- **Fournisseurs** (documentation officielle, consultée le 13 octobre 2026) : OpenAI
  `GET /v1/models` → `object:"list"`, `data[].id`, `owned_by`
  (https://developers.openai.com/api/reference/resources/models/methods/list) ; Anthropic
  `GET /v1/models` → `data[].id`, `display_name`, `max_input_tokens`, pagination `after_id`
  (https://platform.claude.com/docs/en/api/models-list) ; Google
  `GET https://generativelanguage.googleapis.com/v1beta/models?key=…` → `models[]`, `name`,
  `displayName`, `supportedGenerationMethods`, `inputTokenLimit`, `pageSize` ≤ 1000
  (https://ai.google.dev/api/models) ; Ollama : sous-ensemble OpenAI `/v1/chat/completions`,
  `/v1/models`, `/v1/embeddings` sur `http://localhost:11434/v1`, « The client requires an API
  key value, but Ollama ignores it » (https://docs.ollama.com/api/openai-compatibility) ;
  natif `POST /api/chat`, port 11434 (https://docs.ollama.com/api), `GET /api/tags` « List
  models that are available locally » (https://github.com/ollama/ollama/blob/main/docs/api.md).
  OpenRouter `GET https://openrouter.ai/api/v1/models` : réponse consultée le 13 octobre sans
  champ `pricing` sur les éléments (clés observées : `id`, `type`, `display_name`, `created_at`,
  `max_input_tokens`, `max_tokens`, `capabilities`) ; l'extraction `pricing.prompt` /
  `pricing.completion` décrite par le code Hermes est donc **optionnelle et non vérifiée** :
  boby la tente, tolère son absence, valide les valeurs et affiche la source réelle du tarif.
- **Node** : option `lookup` de `http.request` respectée, en-tête `Host` d'origine conservé
  (essai local du 13 octobre 2026, Node v26.3.0, faux serveur 127.0.0.1, script hors dépôt) ;
  comportement sous Node 22, cible du dépôt : non vérifié.
- **boby** : `docs/OPENROUTER_INTEGRATION.md:1-30` (une clé OpenRouter pour plusieurs
  connecteurs, routage clé directe → OpenRouter → mock) ; `docs/CONNECTORS.md:62-64` (« ajouter
  un fournisseur = un fichier + une ligne dans `registry.ts` » : exactement ce que cette spec
  remplace par un écran) ; connecteur `boby-local` (`connectors/boby-local.ts`,
  `mcp/gateway/adapters/boby_local.ts:1-10`, vLLM sur pod RunPod, `BOBY_LOCAL_VLLM_URL`) :
  retiré du roster (`registry.ts:24-29`) et sans pod (décision 14) ; un client qui veut un
  modèle local le déclare en `openai_compatible` vers son Ollama ou son vLLM, joignable par le
  serveur boby.
- **LibreChat** (MIT) : endpoints personnalisés déclarés dans `librechat.yaml` avec URL, clé
  par référence et liste de modèles récupérée : **non vérifié dans cette session**, cité pour
  mémoire uniquement.

### Écarts par rapport à Hermes et pourquoi

| # | Hermes | boby (spec 010) | Pourquoi |
|---|---|---|---|
| 1 | Fournisseurs dans `config.yaml`, clés dans `.env` ou `api_key` en clair, assistant en terminal | lignes SQLite + clé chiffrée dans le coffre fournisseur (racine dans un fichier séparé, hors base), un écran web | décision 4 : « tout le monde », donc ni terminal ni YAML ; jamais de clé en clair ni dans un fichier de configuration |
| 2 | un modèle actif à la fois (`/model custom:nom:modèle`) | N fournisseurs enregistrés simultanément, participants, juges et moteurs | boby est un council multi-IA, pas un agent mono-modèle |
| 3 | `api_mode` deviné depuis l'URL | type choisi par préréglage, URL pré-remplie ; la devinette depuis l'URL n'est qu'un indice non bloquant | le verdict du test et la politique d'egress doivent se rattacher à un type explicite |
| 4 | catalogue models.dev (snapshot + réseau) pour tarifs et métadonnées | tarif saisi, sinon rapporté par l'endpoint et validé, sinon estimatif au tarif le plus élevé de la table interne ; aucun catalogue en ligne | zéro dépendance réseau au démarrage, zéro dépendance npm, profil Souverain compatible |
| 5 | pools de clés et stratégies de rotation | une clé par fournisseur | parcimonie ; un pool se spécifiera quand un client en aura besoin |
| 6 | `key_cmd` (commande shell qui fabrique un jeton) | exclu | exécuter une commande issue d'une configuration est une surface ASI ; interdit chez boby |
| 7 | `discover_models` à chaque ouverture du sélecteur | listing à la demande (« Continuer », « Activer », « Tester »), mis en cache dans `models_json` | aucun appel réseau à l'affichage, respect du profil d'exécution |
| 8 | pas de plafond $ dur (budget en itérations, veille §4) | tarif par fournisseur, réservation avant chaque tentative contre budget quotidien par fournisseur, plafond global et cap $ par run, garde-fou 007 ; bornes sur les estimations de boby, pas sur la facture | gouvernance des dépenses = promesse produit, dite honnêtement |
| 9 | `extra_headers`, `extra_body`, `ssl_verify:false` | exclus en v1, comme les query strings | un en-tête libre ou une query peuvent porter un secret ; TLS non vérifié interdit |
| 10 | transports `codex_responses` et `bedrock_converse` | trois types v1 : OpenAI-compatible, Anthropic, Google | périmètre borné ; Codex passe par son CLI, inchangé |
| 11 | identité du fournisseur dérivée du catalogue | identité = nom choisi par le client + hôte de destination affiché | le client doit savoir où partent ses messages (spec 016) |

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| `POST /api/providers` | `{ idempotency_key, name, type, base_url, api_key?, model? }` | `idempotency_key` UUID ; `name` 1-40 car. unique ; `type` ∈ `READY_TYPES` ; `base_url` via `new URL()`, matrice, ni identifiants ni query ni fragment, ≤ 512 car. ; `api_key` 8-4096 car. imprimables, `trim` ; `model` ≤ 128 car. motif strict ; 400 sinon (rien n'est persisté), 403 gate OFF, 409 nom pris, 503 coffre indisponible ; même `idempotency_key` → 200 et même brouillon | brouillon et chiffré créés dans une transaction ; réponse sans clé |
| `PATCH /api/providers/:id` | `{ name?, base_url?, model?, price_in?, price_out?, daily_budget_usd?, max_output_tokens? }` | mêmes bornes ; prix nombres finis 0-1000 $/Mtok ; budget 0-1000 $/jour ; `max_output_tokens` 256-32 768 ; `base_url` ou `model` modifiés → `enabled=0`, `config_version` + 1, appels actifs annulés | audité `providers.updated` |
| `PUT /api/providers/:id/key`, `DELETE /api/providers/:id/key` | `{ api_key }` / sans corps | mêmes bornes que la création ; → `enabled=0`, `config_version` + 1, appels actifs annulés | audités `providers.key_set`, `providers.key_deleted` ; seule autre requête qui transporte la clé |
| `POST /api/providers/:id/models`, `/test`, `/enable`, `DELETE /api/providers/:id` | sans corps (`/enable` : `{ enabled: boolean, config_version }`) | 404 inconnu ou supprimé ; `/enable true` → 409 si le préflight vert ne porte pas la `config_version` courante | `/test` borné à 45 s (inférence) + 2 × 20 s (outils) |
| `POST /api/settings/providers` | `{ custom_enabled?, lan_endpoints_enabled? }` | session authentifiée (401 sans), accessible gate OFF ; booléens, 400 sinon ; `custom_enabled:true` → 409 tant que `READY_TYPES` est vide | audité `settings.providers` ; bascule à chaud ; OFF annule les appels actifs |
| `POST /api/settings/agentic-driver` | `{ default: "cli" \| provider_id }` | fournisseur actif avec `tools_ok` ; 409 sinon | audité `settings.agentic_driver` |
| `POST /api/agentic/run`, `runEngine` | `driver_provider_id?` | fournisseur admissible avec `tools_ok` ; 409 sinon | absent = réglage `agentic.driver.default`, puis comportement actuel |
| Réponses des fournisseurs | JSON de listing, SSE, erreurs | UNTRUSTED : bornes en octets pendant la lecture (section « Sécurité des clés », point 7), garde anti-réémission, jamais interprétées, jamais dans un prompt sauf l'id du modèle choisi | catégorisées, jamais relayées brutes |
| Coffre | `provider_secrets` + racine `provider-vault.key` | racine absente → « coffre indisponible », aucun appel ; ligne absente → `HealthStatus.ok:false` « clé absente », aucun appel | déchiffré à chaque tentative seulement |
| Settings `providers.*`, `agentic.driver.default` | `getSetting` | parse strict, défaut OFF / `"cli"` | relus à chaque requête |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Table `providers` | lignes décrites plus haut | aucune valeur de clé ; suppression douce ; vues projetées | `config_version` scelle la santé et la qualification |
| Coffre | `provider_secrets` (chiffré) ; racine `provider-vault.key` hors base | jamais de valeur en clair ; chiffré supprimé à « Supprimer la clé » ou `DELETE` | racine créée par boby, jamais en base |
| `budget_reservations` | réservations `open` / `settled` / `recovered` | réservation avant chaque tentative, réconciliation après, reprise au démarrage | comptées dans les plafonds |
| `GET /api/providers`, `GET /api/connectors`, `GET /api/council/pool` | vue fournisseur + `ConnectorInfo` avec `custom`, `price`, `has_key` | jamais la clé ; `request_ready` et `health` comme pour tout connecteur ; brouillons seulement dans `GET /api/providers` | le composer et les cartes s'alimentent sans code dédié |
| `GET /api/settings` | `providersCustomEnabled`, `providersLanEndpointsEnabled`, `providersReadyTypes`, `agenticDriverDefault` | | bandeau et options de l'écran |
| Audit | `providers.created`, `providers.updated`, `providers.key_set`, `providers.key_deleted`, `providers.key_echo`, `providers.tested`, `providers.enabled`, `providers.disabled`, `providers.deleted`, `settings.providers`, `settings.agentic_driver`, `budget.reservation_recovered` ; payload projeté `{ provider_id, type, host, model?, ok?, category? }` | hash-chain ; projection explicite, `redactDeep` en filet ; jamais d'URL complète | |
| `daily_agent_calls` | `agent = provider_id`, `kind` ∈ council / chat / agentic / sonde | écrit par `settle` (`recordAgentCallCost`, `budget.ts:165-180`) | `/budget` affiche le nom |
| `agentic_runs.driver_identity_json` | variant `custom`, `endpoint` canonique sans query | reprise refusée en cas de dérive ou de fournisseur non admissible | |
| `connector_health_log`, `GET /api/health/connectors`, `GET /api/health/agents` | lignes et états existants | aucune donnée nouvelle | |
| WS cockpit | `cooldown` existant (`protocol.ts:12-14`) | best-effort ; contenus passés par la garde anti-réémission | aucun nouvel événement |
| Logs | `log("provider", { provider_id, action, host, category })` | projection : ni clé, ni corps, ni URL, ni en-têtes | |

## Acceptance

- [ ] `providers/url_policy.test.ts` (résolveur injecté, aucune résolution réelle) : la matrice
      ligne par ligne : `https://api.mistral.ai/v1` accepté, `http://api.x.com` refusé ;
      `http://localhost:11434/v1`, `http://127.0.0.1:8000/v1`, `http://[::1]:8000/v1`
      acceptés ; `http://192.168.1.10:8000/v1` et `http://100.64.0.1:11434/v1` refusés par
      défaut, acceptés avec `lanEnabled` ; `169.254.169.254`, `0.0.0.0`, `[fe80::1]`,
      `224.0.0.1` toujours refusés ; nom public résolu vers une adresse interne → refus ;
      réponse mixte → refus ; identifiants, fragment ou query (`https://x/v1?key=sk-…`) → refus
      **avant toute persistance** (aucune ligne créée) ; `profile:"souverain"` avec allowlist
      vide refuse tout hôte public et accepte un hôte présent dans une allowlist injectée ;
      `providerRoute(base, "/chat/completions")` ne produit jamais de query.
- [ ] `providers/transport.test.ts` (faux serveurs loopback, résolveur injecté) : 302 vers
      `http://169.254.169.254/` → refus sans seconde requête ; résolution qui change entre
      contrôle et connexion → la connexion utilise l'adresse validée (le faux serveur
      « interne » ne reçoit rien) ; certificat présenté pour un autre nom → refus ; chaque retry
      repasse `lookup` et l'admission ; ligne SSE sans fin, corps de 50 Mio, erreur de 10 Mio →
      abandon effectif (le faux serveur observe la fermeture), catégorie « réponse trop
      volumineuse » ; plus de 16 appels d'outils ou arguments > 64 Kio → refus.
- [ ] `providers/vault.test.ts` : chiffré présent, valeur absente de `provider_secrets`, du
      fichier SQLite et du WAL (balayage des octets) et du fichier racine ; racine absente →
      « coffre indisponible » sans message système ; aucun sous-processus lancé (espion sur
      `child_process`) ; suppression → ligne absente ; racine régénérée → anciens chiffrés
      illisibles, catégorie « clé illisible ».
- [ ] `providers/output_guard.test.ts` (faux fournisseur hostile) : clé renvoyée dans un corps
      d'erreur, dans un id de modèle, dans un delta SSE entier puis répartie sur deux et trois
      chunks, dans le raisonnement et dans les arguments d'un appel d'outil → jamais persistée
      ni diffusée, flux arrêté, audit `providers.key_echo` sans la valeur.
- [ ] `providers/store.test.ts` : création `enabled=0` ; même `idempotency_key` deux fois en
      parallèle → une seule ligne ; coffre indisponible → aucune ligne ; échec du listing →
      brouillon conservé ; `PATCH` d'URL ou de modèle, `PUT` ou `DELETE` de clé → `enabled=0`
      et `config_version` + 1 ; suppression douce conserve la ligne et supprime le chiffré ; nom
      dupliqué refusé ; aucune valeur de clé dans `SELECT * FROM providers`.
- [ ] `providers/models_list.test.ts` (faux serveur `node:http`) : OpenAI-compatible
      (`data[].id`), Anthropic (`data[].id`, `display_name`), Google (`models[].name` filtré
      sur `generateContent`) ; 10 000 ids → tronqué à 500 ; id de 5 000 caractères → ignoré ;
      corps HTML → « liste indisponible » ; `pricing.prompt` présent et valide → tarif
      `endpoint`, absent, négatif ou non fini → `price_source` inchangé ; tarif saisi
      prioritaire.
- [ ] `providers/connector.test.ts` (faux serveur) : SSE `delta.content` → chunks ; 401 →
      `authenticated:false`, catégorie « clé refusée » ; 403 → « clé refusée ou droits
      insuffisants » ; 404 → message « il manque sans doute /v1 » ; délai → abandon et
      catégorie « délai » ; `healthCheck()` n'ouvre aucune connexion (compteur du faux serveur
      à 0) ; `Authorization: Bearer <clé>` envoyé pour `openai_compatible`, `x-api-key` +
      `anthropic-version` pour `anthropic_api`, aucun en-tête d'autorisation (pas même un
      `Bearer` vide) pour un fournisseur sans clé.
- [ ] `providers/qualify.test.ts` : un brouillon (`enabled=0`, non enregistré) est qualifiable
      mais jamais routable (absent de `listConnectors`, du composer, des juges et des moteurs) ;
      sentinelle → `inference_ok` ; aller-retour complet → `tools_ok` ; bon nom sans nonce,
      arguments invalides, absence de conclusion après le `tool_result` ou nouvel appel après
      lui → `tools_ok:false` sans échec du test ; 20 s dépassées → `tools_ok:false` ; aucun
      dispatch appelé (espion) ; modification pendant la sonde → résultat écarté et `/enable`
      → 409 ; listing indisponible + modèle saisi → test possible et activation possible ;
      activation sans aucun test d'inférence → 200 si le préflight est vert.
- [ ] `connectors/registry_dynamic.test.ts` : connecteur enregistré → visible dans
      `listConnectors`, `getEnabledConnectors`, `allConnectorInfo` ; désenregistré → absent et
      `prepareConnectorRequest` → `null` ; `isEnabled` faux pour un fournisseur `enabled=0`,
      supprimé, gate OFF ou type hors `READY_TYPES` ; santé persistée d'un id dynamique
      rechargée si l'empreinte est identique, ignorée après `config_version` + 1 ;
      `killswitch:<id>` respecté ; `health_contract.test.ts`, `request_admission.test.ts`,
      `inference_health_persistence.test.ts` inchangés et verts.
- [ ] `providers/admission.test.ts` : gate OFF, `enabled=0`, suppression, `PATCH` et kill switch
      pendant (a) une sonde, (b) un flux de chat, (c) un run → requête annulée, aucun chunk
      persisté après la révocation, aucun outil exécuté après elle (y compris un outil reçu
      dans la réponse en cours), run terminé « fournisseur désactivé » ; après redémarrage,
      seules les lignes admissibles sont réenregistrées et la reprise d'un run dont le
      fournisseur a changé est refusée.
- [ ] `providers/routes_inject.test.ts` (app montée) : gate OFF → 403 sur les routes
      fournisseurs ; `POST /api/settings/providers` accessible avec session, 401 sans, 409 tant
      que `READY_TYPES` est vide ; aucun enregistrement au boot ; gate ON à chaud → lignes
      admissibles enregistrées ; `POST` → 201 sans clé dans le corps, rejoué avec le même jeton
      → 200 et même id ; `/enable true` sans préflight vert de la version courante → 409 ; `PUT` et
      `DELETE` de clé ; `POST /api/settings/agentic-driver` sans `tools_ok` → 409 ; clé canari
      `boby-canary-…`, sans préfixe reconnu par `redact.ts`, absente de : réponses JSON,
      `audit_events.payload_json`, `audit.jsonl`, dossier de logs, `providers`, `settings`,
      `driver_identity_json`, événements WS capturés, y compris quand le faux fournisseur
      renvoie la clé (erreur, id de modèle, delta).
- [ ] `billing/rates.test.ts`, `billing/reservations.test.ts` et `budget.test.ts` :
      `estimateKindCostUsd("claude","council")` égale l'ancienne constante pour les quatre CLI
      et les quatre `CallKind` ; `rateFor(prov)` suit `user` → `endpoint` → `preset_local` →
      `estimatif` (15 $ / 75 $) ; tarif rapporté non fini, négatif ou > 1000 ignoré ; modèle au
      nom trompeur (`opus-mini` à 0,1 $ saisi) → tarif saisi, jamais la regex de
      `priceForModel` ; `usage` absent, `NaN`, négatif ou sous-déclaré → plancher par
      caractères ; budget nul ou épuisé → aucun appel sortant ; dix appels concurrents sur un
      solde qui n'en couvre que trois → trois admis ; retry → une réservation par tentative ;
      échec après émission ou abandon → réglé au montant réservé ; réservations `open` d'un
      processus précédent → `recovered` au démarrage ; `assertWithinBudget` des CLI voit les
      réservations ouvertes ; règle des plafonds désactivés appliquée selon la décision de
      Bibi.
- [ ] `orchestrator_provider_budget.test.ts` et `providers/call_gate_surfaces.test.ts` : chat,
      council, run, « Tester », qualification, `POST /api/connectors/test` et
      `POST /api/connectors/:id/health` passent tous par l'admission et la réservation
      (compteur du point d'appel commun) ; concurrence chat + run + sonde sur le même solde ;
      fournisseur à plafond atteint → bulle `error` « budget du fournisseur atteint », aucun
      appel sortant ; CLI du même tour non affectés et sans ligne `daily_agent_calls` nouvelle.
- [ ] `agentic/provider_driver.test.ts` (faux fournisseur et **vrai `ProviderToolDriver`**,
      patron `loop.test.ts`) : `driver_provider_id` sans `tools_ok` → 409 ; avec → run `done`
      après un aller-retour d'outil réel, `driver_identity_json.provider === "custom"`,
      `daily_agent_calls.agent === provider_id` ; outil inconnu ou bloqué ASI01 → refus par le
      dispatch réel ; outil soumis à approbation humaine → attente puis exécution par le
      dispatch réel après approbation ; `usage` → coût au tarif du fournisseur ; réservation
      qui dépasse le reste du cap du run → `cost_exceeded` avant l'appel ; reprise après
      `PATCH` du modèle → refusée ; `parseDriverIdentity` accepte `http://127.0.0.1:…`, refuse
      identifiants, query et fragment ; reprise d'un run dont l'endpoint `http:` résout vers une
      adresse publique → refusée par l'admission. `MockToolDriver` reste réservé aux tests de
      boucle existants.
- [ ] `connectors/anthropic_messages.test.ts` et `google_generative.test.ts` (faux serveurs) :
      stream → chunks ; traduction OpenAI → natif des outils et retour (`tool_use` /
      `tool_result`, `functionCall` / `functionResponse`) ; erreurs catégorisées ; transport
      contrôlé, bornes et garde anti-réémission actifs ; aucun secret dans les messages
      d'erreur ni dans une URL journalisée.
- [ ] `scripts/test-egress-barrier.test.mjs` : sous la barrière, un `fetch` et un
      `http.request` vers une IP publique littérale, et la résolution d'un nom public, sont
      interceptés (test négatif) ; les faux serveurs loopback restent joignables.
- [ ] Web (`src/web/lib/*.test.ts`) : préréglage → type, URL et lien de clé attendus ;
      préréglages filtrés par `READY_TYPES` ; libellé local « sur la machine qui héberge boby »
      sauf topologie locale déclarée ; validation du formulaire (query refusée, tarif et budget
      bornés) ; `isConnectorSelectable` vrai pour un fournisseur `request_ready` ; champ clé
      vidé après soumission (test du réducteur d'état).
- [ ] `tests/e2e/providers_add.e2e.test.mjs` (harness Playwright `tests/e2e/harness.mjs`, faux
      fournisseur loopback) : depuis l'état vide et sans terminal : bandeau, « Activer »,
      préréglage « Autre (compatible OpenAI) », clé, « Continuer », modèle, « Activer »,
      premier message reçu dans le chat, choix comme moteur, run terminé.
- [ ] **Test utilisateur** (validation hors `npm test`) : les pilotes non techniques du plan
      (≥ 3, plan v3 §5, jalon 90 j) ajoutent une IA depuis l'état vide jusqu'au premier message
      et au choix du moteur, sans aide extérieure ; cible : **moins de 2 minutes** pour connecter une IA (exigence de
      Bibi du 14 octobre 2026, remplace la cible de 5 minutes du plan v3 §5).
- [ ] `npm run check` et `npm run build` verts ; `gitleaks git --staged --no-banner --redact`
      propre ; couverture des lignes du diff ≥ 80 % (`npm run coverage:gate`) ; aucune
      connexion hors loopback pendant `npm test` (barrière active, test négatif vert) ; aucun
      nouvel échec par rapport à la base.
- [ ] `git diff --stat -- src/server/safety/` vide ; aucune dépendance ajoutée à
      `package.json` ; `keychain.ts` et `mcp/gateway/credentials.ts` inchangés.

## Découpage en PRs (≤ 400 lignes chacune, tests compris, dans l'ordre)

| # | Branche | Contenu | Dépend de | Taille estimée |
|---|---|---|---|---|
| 1 | `feat/providers-schema-20261013` | tables `providers`, `provider_secrets`, `budget_reservations` ; `store.ts` (idempotence, brouillons, vues projetées) ; `config.ts` (gates, `READY_TYPES` vide) ; tests | aucune | ~350 |
| 2 | `feat/providers-egress-policy-20261013` | `url_policy.ts` (matrice, résolveur injecté, refus des query), `egress.ts` ; barrière d'egress des tests et son test négatif | 1 | ~350 |
| 3 | `feat/providers-vault-20261013` | `vault.ts` (AES-256-GCM, racine séparée, erreurs neutres), tests | 1 | ~250 |
| 4 | `feat/providers-transport-20261013` | 4a `transport.ts` (`lookup` épinglé, sans redirection, TLS, bornes, annulation) ; 4b `output_guard.ts` (anti-réémission) | 2 | ~350 + ~300 |
| 5 | `feat/connectors-dynamic-registry-20261013` | registre dynamique, empreinte fournisseur, `isEnabled` étendu, `admission.ts` et registre des appels actifs, 4 sondes max, suites existantes vertes | 1 | ~350 |
| 6 | `feat/billing-reservations-20261013` | 6a `rates.ts`, `reservations.ts`, tarif explicite dans `cost.ts` ; 6b `call_gate.ts`, sondes historiques raccordées, `/budget` | 1, 5 | ~300 + ~350 |
| 7 | `feat/providers-openai-compatible-20261013` | 7a `ProviderConnector` `openai_compatible` sur transport et point d'appel commun, `models_list.ts` ; 7b `qualify.ts`, sonde d'outils aller-retour | 3, 4, 5, 6 | ~350 + ~350 |
| 8 | `feat/providers-routes-20261013` | 8a `routes.ts` (dont clé et moteur par défaut), audit projeté ; 8b `bootstrap.ts`, settings accessibles gate OFF, tests inject et canari hostile | 7 | ~350 + ~300 |
| 9 | `feat/web-add-provider-20261013` | 9a `AddProviderDialog.tsx`, bandeau, « Avancé », cartes `custom`, moteur par défaut, `api.ts`, `types.ts`, `pricing.ts`, tests `src/web/lib` ; 9b e2e du parcours complet | 8 | ~400 + ~150 |
| 10 | `feat/agentic-provider-driver-20261013` | 10a variant `custom`, `ProviderToolDriver` via le point d'appel commun, identité ; 10b admission avant dispatch, réservation contre le cap du run, `driver_provider_id` routes et engine, tests avec le vrai driver | 6, 7 | ~300 + ~300 |
| 11 | `chore/providers-unlock-openai-20261013` | `READY_TYPES = ["openai_compatible"]` : levée du verrou pour la seule tranche livrée (validation Bibi) | 1-10 | ~30 |
| 12 | `feat/providers-anthropic-20261013` | `connectors/anthropic_messages.ts` (stream, outils, liste), branches connecteur et driver, ajout à `READY_TYPES`, tests | 11 | ~400 |
| 13 | `feat/providers-google-20261013` | `connectors/google_generative.ts` (stream, liste), branche connecteur, ajout à `READY_TYPES` ; 13b outils (`functionDeclarations`) et branche driver | 11 | ~400 + ~300 |
| 14 | `docs/providers-20261013` | `docs/CONNECTORS.md`, runbook « Ajouter une IA » (limites du coffre, plafonds et facture), journal CDC | 1-13 | ~150 |

Règles : fondations avant toute activation : la gate ne peut être activée qu'après la levée du
verrou (PR 11), qui suit le coffre, le transport, l'admission et les réservations ; gates OFF à
chaque étape, donc chaque PR est déployable sans changement de comportement ; un préréglage
Anthropic ou Google n'apparaît qu'avec sa PR, et le moteur Google reste refusé jusqu'à 13b ;
revue Codex à chaque PR (coffre, transport, parsing d'entrée externe, routes, budget : cross-review
obligatoire, CLAUDE.md §8) ; au plus deux chantiers de code en parallèle (plan v3 §5) : les PR 2,
3 et 5 sont indépendantes après la PR 1. Les tailles sont recalculées sur code, tests et
raccordements : ~6 400 lignes au total, dont ~5 100 pour la tranche OpenAI-compatible
(PR 1 à 11), contre ~3 450 dans la première version de cette spec ; ce sont des estimations et
toute PR qui dépasse 400 lignes se coupe en a / b.

## Risques / questions ouvertes

- **Toutes les IA (décision 9) = surface combinatoire et fournisseurs hostiles** : formats SSE,
  champs de raisonnement et formats d'appels d'outils varient par fournisseur et par modèle ; un
  endpoint arbitraire peut renvoyer la clé reçue, un flux sans fin ou une redirection interne.
  *Parade* : un seul contrat (OpenAI-compatible) plus deux types natifs ; l'appel réel (ou le
  test facultatif) est la seule vérité ; les capacités sont observées, jamais déclarées ; transport contrôlé, bornes en
  octets, garde anti-réémission ; un fournisseur dont la sonde d'outils échoue reste utilisable
  en council et en chat, et refusé comme moteur avec le motif.
- **Tout le monde (décision 4) = erreurs de saisie** : clé collée dans le champ URL, préréglage
  mal choisi, URL sans `/v1`. *Parade* : préréglages avec lien « Où trouver ma clé », URL
  repliée dans « Avancé », query refusée avant toute persistance, messages d'erreur catégorisés
  en français, jamais de sortie brute (honnêteté de service déjà appliquée aux MCP), affichage
  permanent de l'hôte de destination.
- **Aucune IA éditeur par défaut (décision 14)** : à l'installation, le client n'a que ses CLI
  détectés et l'écran « Ajouter une IA ». *Parade* : état vide guidé (CLI détectés via
  `cliAvailable`, bouton « Ajouter une IA », préréglage Ollama de la machine qui héberge boby) ;
  le parcours d'installation complet relève de la spec 014.
- **« Local » ne veut pas dire « mon ordinateur »** : `localhost` désigne le serveur boby ; depuis
  un cockpit hébergé, il ne joint pas l'Ollama de l'ordinateur du client, et la première preuve
  du plan (« Ollama local ou OpenRouter », plan v3 §5 S3-S5) en dépend. *Parade* : libellé
  « sur la machine qui héberge boby (<nom d'hôte>) », « sur cet ordinateur » seulement quand
  l'installation déclare la même machine (spec 014), sinon adresse LAN derrière le réglage LAN.
- **Simplicité (décision 20) contre fondations de sécurité** : coffre, transport, réservations
  et qualification ajoutent des étapes. *Parade* : elles restent côté serveur ; l'écran garde
  trois champs et deux boutons, la racine du coffre est créée par boby, l'activation se fait
  dans l'écran ; e2e du parcours complet et test utilisateur (connexion < 2 min, exigence de Bibi du
  14 octobre 2026).
- **Souverain plus tôt (décision 17)** : la politique d'URL doit déjà savoir refuser tout hôte
  public. *Parade* : matrice et profil dans la fonction pure dès la PR 2, test « Souverain à
  allowlist vide refuse tout hôte public » dès maintenant ; la spec 016 n'aura qu'à fournir
  l'allowlist et activer le profil, aujourd'hui affiché indisponible.
- **Coffre** : la racine vit sur la même machine que la base ; elle protège du vol de la base et
  des sauvegardes, pas d'une compromission du serveur ; racine perdue = clés à ressaisir.
  *Parade* : limite écrite dans la doc et dans l'écran ; consigne de sauvegarde séparée de la
  racine dans l'installateur (spec 014) ; variante Keychain macOS seulement si l'écriture sans
  `argv` (`security -i`, **non vérifié**) est démontrée en PR.
- **Plafonds de boby ≠ facture du fournisseur** : un fournisseur peut facturer des tokens générés
  après une coupure, ou sous-déclarer `usage`. *Parade* : réservation majorée avant chaque
  tentative, génération bornée, imputation au plancher par caractères, appels incertains réglés
  au montant réservé ; l'écran invite à régler aussi une limite chez le fournisseur.
- **Tarif inconnu** : le repli estimatif au tarif le plus élevé de la table (15 $ / 75 $ par
  Mtok) bloque plus tôt un fournisseur bon marché. *Parade* : saisie dans « Avancé » ; `/budget`
  et la carte affichent la source ; le repli ne s'applique qu'aux fournisseurs sans tarif.
- **Liste de modèles hostile** (endpoint qui renvoie 10 000 ids, du HTML, des ids qui
  ressemblent à des instructions ou qui contiennent la clé) : lecture bornée, garde
  anti-réémission, rendu texte, aucun id dans un prompt sauf celui choisi par le client.
- **Données hors profil** : un fournisseur public reçoit message, historique, mémoires injectées
  et résultats d'outils ; et le contexte d'egress de cette spec ne couvre que les appels aux
  fournisseurs, pas les notifications push, la télémétrie ni le tunnel (Kimi, audit du plan v3,
  P1 sur la résidence). *Parade* : périmètre des données et hôte affichés ; profils Local,
  Résidence UE et Souverain indisponibles tant que 016 ne les a pas raccordés au contexte
  d'egress ; aucune promesse de résidence fondée sur 010 seule.
- **Refonte du registre** : `CONNECTORS` statique devient dynamique ; régression possible sur
  la persistance de santé et sur l'admission. *Parade* : PR 5 isolée, suites existantes
  rejouées, aucune nouvelle sémantique pour les connecteurs du code.
- **Volume de la v1** : ~6 400 lignes estimées en 14 PR (plus les a / b), dont ~5 100 avant la
  première activation possible ; Kimi (audit du plan v3, P2) juge déjà le séquencement solo vers
  GO-pilote S9 non crédible, et cette hausse va dans son sens. *Parade* : la tranche
  OpenAI-compatible (PR 1 à 11) porte seule la première preuve du plan ; Anthropic et Google
  suivent ; au plus deux chantiers en parallèle ; question à Bibi ci-dessous.
- **Windows** (plan v3 §4-E : « à instruire, non vérifié ») : les modes 0400 / 0700 de la racine
  du coffre n'y ont pas d'équivalent direct vérifié. *Parade* : serveur boby pris en charge sur
  macOS et Linux en v1 ; Windows instruit avec la spec 014 avant toute promesse.
- **Transport sous Node 22** : l'épinglage par `lookup` n'a été essayé que sous Node v26.3.0.
  *Parade* : premier test de la PR 4 sous Node 22 ; à défaut, résolution validée puis connexion
  à l'adresse littérale avec `servername` explicite, même test de rebinding.
- **Doublons** : « DeepSeek » existe à la fois comme connecteur hérité (`deepseek_api`, clé
  d'environnement) et comme fournisseur possible. *Parade* : la carte héritée affiche
  « configuré sur le serveur » ; migration des connecteurs hérités vers la table dans une PR
  ultérieure si Bibi valide.
- **Décision Bibi** : `providers.custom.enabled` OFF au déploiement sur la lignée actuelle, puis
  ON par défaut à partir de l'installateur grand public (spec 014), et jamais avant la levée du
  verrou (PR 11) ; valider / refuser.
- **Décision Bibi** : clés des fournisseurs dans le coffre chiffré à racine séparée décrit ici
  (recommandé), plutôt que dans le keychain OS actuel (`argv` sous macOS, clair 0600 sous
  Linux) ; valider / refuser.
- **Décision Bibi** : endpoints LAN privés (192.168.x, 10.x) et Tailscale (`100.64.0.0/10`)
  derrière un réglage OFF par défaut, HTTP en clair admis vers ces plages seulement quand ce
  réglage est ON ; valider / refuser.
- **Décision Bibi** : HTTP en clair autorisé vers le loopback (Ollama, vLLM, LM Studio sur la
  machine qui héberge boby) ; valider / refuser.
- **Décision Bibi** : activation d'un fournisseur payant (tarif > 0 ou estimatif) refusée tant
  qu'aucun plafond n'est actif (global `BOBY_DAILY_BUDGET_USD` > 0 ou plafond propre) ;
  valider / refuser.
- **Décision Bibi** : tarif inconnu imputé « estimatif » au tarif le plus élevé de la table
  interne (15 $ / 75 $ par Mtok) jusqu'à saisie par le client ; valider / refuser.
- **Décision Bibi** : le moteur agentique Gemini (`google_api` + outils) arrive en dernier
  (PR 13b), après council et chat ; valider / refuser.
- **Décision Bibi** : `/council` Telegram, routines et cerveau routeur restent sur les CLI en
  v1 ; valider / refuser.
- **Décision Bibi** : migrer `deepseek_api` et `glm_api` (clés d'environnement) vers des
  fournisseurs de la table dans une PR ultérieure ; valider / refuser.
- **Décision Bibi** : la fenêtre S3-S5 du plan ne porte que la tranche OpenAI-compatible
  (PR 1 à 11) ; Anthropic et Google arrivent ensuite ; valider / refuser.
- **Décision Bibi** : chaque préréglage porte le statut CGU prévu par le plan (§8 : autorisé /
  à instruire ; §11 KPI 10 : 100 % renseigné), un préréglage « à instruire » restant hors de
  toute offre vendue ; valider / refuser.

## Décisions de Bibi du 14 octobre 2026

Sources : `docs/briefs/AUDIT_CONNEXION_IA_2026-10-13.md` §8 (D1 à D7, formulation commune de
Claude et de Codex) et `docs/juridique/NOTE_CGU_FOURNISSEURS_2026-10-13.md`, « Décisions de
Bibi du 14 octobre 2026 ». Cette section prime sur le corps de la spec en cas d'écart ; les
passages concernés du corps ont été alignés.

**Exigence produit (Bibi).**
1. **Moins de 2 minutes** pour connecter une IA, par clé API comme par abonnement, depuis
   l'écran « Ajouter une IA » jusqu'à la première réponse. Remplace la cible de 5 minutes.
   Tout réglage qui rallonge le parcours (tarif, budget, plafond de sortie) est pré-rempli et
   replié dans « Avancé ».
2. **Une IA connectée reste connectée.** L'activation ne porte pas d'échéance ; un échec
   d'appel, un disjoncteur ouvert ou une sonde périmée ne désactivent jamais l'IA : la carte
   affiche la cause en français (« clé refusée », « quota atteint », « pas de réponse »), et
   `enabled` ne repasse à 0 que sur une action du client (modification de l'URL, du modèle ou
   de la clé, coupure, suppression) ou sur l'arrêt d'urgence (kill switch, halt). En mode
   abonnement, boby ne demande jamais de reconnexion tant que le CLI officiel ne signale pas
   lui-même une session expirée.
3. **Aucun test obligatoire.** L'activation dépend du seul préflight sans réseau (clé présente
   et déchiffrable, URL conforme à la matrice d'egress, budget) ; « Tester » reste disponible,
   facultatif. Les garde-fous (coffre, egress, admission, réservation de budget) ne sont pas
   des tests et restent obligatoires. La preuve d'outils, nécessaire pour piloter un run, est
   lancée par boby lui-même quand le client choisit l'IA comme moteur.
4. **Assistance par la petite IA locale** (spec 020) : en cas d'échec, elle explique la cause
   à partir du motif catégorisé (jamais la sortie brute) et guide la correction (où trouver la
   clé, URL incomplète, quota) ; elle ne lit ni la clé ni aucun secret d'abonnement.
5. **Deux modes gardés, y compris dans la version vendue** : clé API (cette spec) et
   abonnement (CLI officiels connectés par le client lui-même dans le flux du fournisseur ;
   connexion depuis l'interface dans la spec séparée D5). Risque documenté et parades : note
   CGU, exception b.

**Décisions D1 à D7 appliquées à cette spec.**
- **D1** : la v1 livre d'abord la tranche compatible OpenAI (PR 1 à 11) ; parmi les douze
  « Décision Bibi » de la section « Risques / questions ouvertes », celles qui touchent la
  sécurité et le budget de cette tranche (coffre à racine séparée, LAN et Tailscale, HTTP vers
  le loopback, plafond actif avant activation d'un fournisseur payant, tarif inconnu, gate et
  `READY_TYPES`, statut CGU des préréglages) sont tranchées **avant tout code** ; la
  documentation utilisateur est écrite avec la tranche, sans attendre la PR 14.
- **D3** : la santé affichée = IA prêtes à répondre selon l'admission réelle ; la dernière
  réponse réussie est conservée à part avec son horodatage ; contrat de `/api/health/agents`
  dans l'audit, §8.
- **D5** : la connexion des abonnements depuis l'interface sort du non-goal de cette spec vers
  une spec séparée (Codex en premier, fournisseur par fournisseur).
- **D6** : « Tester tous les connecteurs » devient « Vérifier les connexions », sans
  inférence ; « Tester les réponses » ne porte que sur les IA sélectionnées, après confirmation
  explicite de la consommation.
- **D2, D4, D7** : hors du périmètre de cette spec (moniteur, connexion à boby sans terminal,
  Kimi Code), suivis dans l'audit.

**IA chinoises** (exception a de la note CGU) : un préréglage DeepSeek ou GLM reste proposé à
tous les clients, européens compris ; son activation affiche un avertissement (données
traitées et stockées en Chine, droit chinois) que le client accepte, acceptation journalisée.

## Audit du 13 octobre 2026

- **Auditeurs et verdicts** : Codex (`codex-cli 0.153.4`, `gpt-6-astra`, effort medium, bac à
  sable en lecture seule, code `main` `1470d13`) : **MODIFY**, 10 P1 et 8 P2. Kimi (audit du
  plan v3, pas de cette spec, terminé le 13 octobre à 14 h 25) : **MODIFY** ; ses points qui
  touchent 010 sont intégrés (ci-dessous).
- **Vérification** : chaque finding a été confronté au document et au code cité, lignes relues ;
  les 18 sont fondés. Aucun ne conteste une décision de Bibi ; les risques que portent les
  décisions 4, 9, 14, 17 et 20 sont dans « Risques ».
- **Appliqués** :
  - P1 coffre : backends actuels déclarés non conformes ; coffre AES-256-GCM à racine séparée,
    sans sous-processus, livré avant les routes (PR 3).
  - P1 query string : refusée dans `base_url`, routes canoniques, rejet testé avant persistance.
  - P1 masquage : projections autorisées, erreurs catégorisées sans corps ni URL, garde
    anti-réémission y compris entre chunks.
  - P1 transport : `lookup` validé et épinglé, sans redirection, TLS conservé, pour toutes les
    requêtes et chaque retry.
  - P1 egress : contexte serveur obligatoire à chaque envoi, profils 016 indisponibles tant que
    non raccordés, périmètre des données affiché.
  - P1 budget : réservation atomique avant chaque tentative, réconciliation, appels incertains,
    reprise après crash ; plafond d'estimation distingué de la facture.
  - P1 surfaces : point d'appel commun pour chat, council, run, sondes, routes historiques et
    retries.
  - P1 tarif : tarif injecté, valeurs validées, saisie prioritaire, repli au tarif le plus élevé
    de la table, usage au plancher par caractères.
  - P1 révocation : admission commune à chaque tentative, chunk et outil ; annulation des appels
    actifs ; tests OFF, suppression et modification.
  - P1 bornes : limites en octets avant parsing (ligne SSE, flux, raisonnement, arguments,
    nombre d'appels d'outils, erreurs, listing).
  - P2 brouillons : qualification non routable ; préflight, preuves et activation liées à
    `config_version`.
  - P2 sonde d'outils : aller-retour complet avec nonce, aucun dispatch ; tests de run avec le
    vrai driver, refus et approbation humaine.
  - P2 contrat web : routes de clé, moteur par défaut, réglage accessible gate OFF, sens exact de
    « jamais au client web ».
  - P2 LAN : matrice normative unique ; Tailscale traité comme le LAN ; Souverain = allowlist,
    vide en v1.
  - P2 création : idempotence, transaction unique brouillon et chiffré, brouillons repris, test
    direct d'un modèle saisi.
  - P2 tests : résolveur injecté, barrière d'egress avec test négatif, e2e du parcours.
  - P2 découpage : fondations avant activation, verrou `READY_TYPES`, tranches par type, tailles
    recalculées.
  - P2 simplicité : deux boutons réels, « Avancé » replié, lien de clé, sélection lisible,
    libellé local honnête, test utilisateur.
- **Kimi, points intégrés** : coffre local non spécifié (P2) → frontière de déchiffrement et
  « 0 clé hors du coffre » rendu vérifiable ; résidence (P1) → le contexte d'egress de 010 ne
  couvre que les fournisseurs, aucune promesse de résidence fondée sur lui ; séquencement solo
  (P2) → risque « Volume de la v1 » et question sur la fenêtre S3-S5 ; Windows (P2) → risque.
  Hors périmètre de 010 : idempotence des effets externes (bascule sûre, spec ultérieure),
  multi-sièges et BYOK par siège (spec 014, déjà en non-goal).
- **Corrections relevées pendant la vérification** : 403 n'est pas catégorisé par
  `failedInference` (seul 401 l'est) ; `agentic.driver.default` est un réglage nouveau (le choix
  passe aujourd'hui par `BOBY_AGENTIC_DRIVER`) ; le client OpenAI-compatible envoie toujours
  `Bearer` ; la liste des dossiers en série est `scripts/test-all.mjs:40-56`.
- **Écartés** : aucun. Précision sur la révocation : council et chat ont déjà un contrôle par
  chunk (`registry.ts:383-422`), étendu ici plutôt que recréé.
