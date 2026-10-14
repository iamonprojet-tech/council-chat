# Audit : connexion des IA dans boby

- **Date** : 2026-10-13
- **Base** : `main` `10071bb`
- **Demande** : Bibi, « il faut régler le problème de connexion des IA dans boby, c'est mal
  fait ».
- **Méthode** : lecture du code cité (lignes relues sur `10071bb`), essais en lecture seule
  sur le Mac de Bibi (versions ci-dessous), aucun appel payant. Les constats sur le VPS sont
  marqués « non vérifié » : il n'a pas été consulté.
- **Versions locales observées** : claude 2.1.296, codex-cli 0.162.1, agy 1.3.4, kimi 0.29.1
  (`~/.kimi-code/bin/kimi`), grok 1.0.13 (`~/.grok/bin/grok`).
- **Documents lus** : `docs/spec/010-ajout-ia-universel.md`,
  `docs/briefs/JAUGE_ABONNEMENTS_2026-10-13.md`,
  `docs/briefs/research-2026-10-13/UI_UX_2026-10-13.md`, `docs/guide/01-prise-en-main.md`,
  `docs/guide/02-brancher-ses-ia.md`, `docs/runbooks/cli-auth.md`.

## 1. Résumé

Le moteur de connexion côté serveur est solide (préflight, sonde d'inférence, disjoncteur,
admission par demande, persistance de la santé). Ce qui est « mal fait » se situe aux deux
bouts :

1. **Ce que l'utilisateur voit est faux ou illisible.** Le panneau Système affiche « Santé
   0 % » pendant qu'une IA répond ; les erreurs sont des sorties techniques brutes
   (`claude a échoué (code 1) : …`, « échec fournisseur non catégorisé ») qui ne disent jamais
   quoi faire ; GLM n'apparaît pas dans « Mes IA ».
2. **La détection ne voit pas l'état de connexion.** Seul Codex vérifie que le CLI est
   connecté au compte. Claude, Grok, Kimi et Gemini sont déclarés « disponibles » dès que
   `--version` répond ; un Claude déconnecté échoue ensuite avec un message générique qui
   perd la cause (« Not logged in »).
3. **Brancher une IA exige un terminal**, à trois endroits : la connexion à boby (jeton lu dans
   le trousseau), la connexion de chaque CLI sauf Codex, et les clés API (variables
   d'environnement). C'est le sujet de la spec 010 et de la proposition P15 de l'audit UI, qui
   demandent des décisions de Bibi.

## 2. Comment une IA est branchée aujourd'hui

| IA | id | Voie | Détection (`healthCheck`) | Connexion vérifiée ? |
|---|---|---|---|---|
| Claude | `claude` | CLI `claude` (`CLAUDE_CLI`) | `claude --version` (`claude-cli.ts:142-147`) | Non |
| Codex | `codex` | CLI `codex` | `--version` puis `codex login status` (`codex-cli.ts:146-176`) | Oui |
| Gemini | `gemini` | CLI `agy` (`GEMINI_CLI`) | `--version`, version minimale, `agy models` (`gemini-cli.ts:157-222`) | Non (`authenticated: null`) |
| Kimi | `kimi` | CLI `kimi` | `kimi --version` (`kimi-cli.ts:171-182`) | Non |
| Grok | `grok_api` | CLI `grok` (fichier `grok_api.ts`, id historique) | `grok --version` (`grok_api.ts:126-131`) | Non |
| DeepSeek | `deepseek_api` | API : `DEEPSEEK_API_KEY`, sinon `OPENROUTER_API_KEY` | présence de la clé (`deepseek_api.ts:108-119`) | Non (aucun appel) |
| GLM | `glm_api` | API : `GLM_API_KEY`/`ZAI_API_KEY`, sinon `OPENROUTER_API_KEY` | présence de la clé (`glm_api.ts:106-117`) | Non (aucun appel) |

Roster : `registry.ts:35-50`. Une IA n'est « opérationnelle » que si une vraie inférence a
réussi depuis moins de 15 minutes et que son disjoncteur est fermé (`registry.ts:346-355`).
Une demande explicite du chat passe si le préflight est bon, sans exiger cette inférence
récente (`registry.ts:377-416`, champ `request_ready`, `registry.ts:727-729`).

## 3. Constats, problème par problème

### A. Indicateur de santé faux et trompeur (P0, sans décision)

**A1. « Santé 0 % / Agents OK 0/7 » alors qu'une IA répond.**
- `src/web/components/claude/ClaudeShell.tsx:196-198` : `okCount` compte les connecteurs dont
  `health.ok === true`. Or `health.ok` ne devient vrai qu'après une inférence réussie de moins
  de 15 minutes (`registry.ts:460-480` : un préflight réussi donne `ok: false`, « Disponible,
  inférence non testée »). Une IA prête à répondre est donc comptée en panne.
- `src/web/App.tsx:590` : la liste des connecteurs n'est rechargée qu'après un message en
  **erreur** (`if (e.status === "error") scheduleConnectorHealthRefresh()`). Après une réponse
  réussie, le serveur marque bien l'IA saine (`orchestrator.ts:312`), mais le panneau garde
  l'ancien état.
- Le dénominateur compte aussi les IA coupées par l'utilisateur (interrupteur), si bien que
  100 % est inatteignable dès qu'une IA est désactivée.
- Même calcul dans l'ancienne interface : `src/web/components/SystemOverview.tsx:12-17`.
- Le chat, lui, se fie à `request_ready` (`src/web/lib/connector_selection.ts:4-24`). Le
  panneau et le chat ne parlent donc pas de la même chose : c'est la contradiction relevée par
  l'audit UI (`UI_UX_2026-10-13.md` §1.6 point 4).

**A2. Valeurs codées en dur.**
- `SystemOverview.tsx:84-88` affiche « Keychain : actif » sans rien mesurer.
- `src/web/components/cockpit/SystemPanel.tsx:27-33` affiche « 50 % » et « 4 / 8 » en dur. Ce
  composant n'est importé nulle part (les thèmes v2 et v3 ont leur propre `SystemPanel`
  local) : code mort, signalé et non supprimé.

**A3. `/api/health/agents` dit « pas ok » dès qu'une IA n'a pas été testée.**
`src/server/app.ts:1267` : `ok: agents.every((a) => !a.enabled || a.ok)`. Même confusion
entre « prête » et « testée il y a moins de 15 min ». Aucun appelant dans l'interface : à
traiter avec la décision D3.

### B. Messages d'erreur incompréhensibles (P0, sans décision)

**B1. Le chat affiche l'erreur technique brute.** `src/server/orchestrator.ts:508-510` :
`⚠️ Erreur ${displayName} : ${err.message}`. Les messages possibles :
- `Commande introuvable : claude` (`process.ts:14`) ;
- `claude a échoué (code 1) : <300 premiers caractères de stderr>` (`process.ts:228`), qui
  peut contenir des URL ou des identifiants de requête ;
- `Délai dépassé (120000 ms) pour : claude` (`process.ts:23`) ;
- `claude a renvoyé une erreur applicative` (`claude-cli.ts:112`) ;
- erreurs HTTP du client OpenAI-compatible pour DeepSeek et GLM (`openrouter_base.ts`).
Aucun ne dit quoi faire.

**B2. Claude déconnecté : la cause est perdue.** Essai local (claude 2.1.296, dossier de
configuration vide, zéro jeton) : `claude -p --output-format stream-json` sort en code 1 et
émet `{"type":"result","is_error":true,"result":"Not logged in · Please run /login",…}`
précédé d'un message `"error":"authentication_failed"`. `claude-cli.ts:112` remplace ce texte
par « claude a renvoyé une erreur applicative » ; `failedInference` (`registry.ts:482-501`),
qui sait reconnaître « not logged in », ne le voit jamais. Résultat : « échec fournisseur non
catégorisé » au lieu de « reconnectez-vous ».

**B3. Le refus d'avant envoi ne donne pas la raison.** `orchestrator.ts:587-592` : « Claude ne
peut pas recevoir cette demande. Vérifiez sa connexion. », alors que la raison exacte est
connue dans `health.detail`.

**B4. Détails de santé en jargon.** Les textes de `health.detail` sont affichés tels quels sur
l'accueil (`ClaudeShell.tsx:671`), dans le composer (`Composer.tsx:167`, `:435`), la barre
d'agents, les cartes « Mes IA ». Exemples : « CLI \`codex\` introuvable dans le PATH »,
« DeepSeek: ni DEEPSEEK_API_KEY ni OPENROUTER_API_KEY (mock) » (`deepseek_api.ts:117`),
« Inférence testée : échec fournisseur non catégorisé » (`registry.ts:499`), et dans
`Settings/Council.tsx:180-182` les libellés anglais « inference_tested » et « failed ».

**B5. Consigne d'installation de Kimi probablement périmée.** `kimi-cli.ts:180` conseille
`uv tool install kimi-cli`. Le Kimi du Mac est Kimi Code 0.29.1 dans `~/.kimi-code/bin`, celui
du VPS était `kimi-cli` 1.44.0 via uv (`docs/runbooks/cli-auth.md`, état du 25 mai). Deux
produits différents derrière le même nom ; lequel est la cible : **non vérifié**, laissé tel
quel.

### C. Détection des CLI (P1, sans décision)

**C1. Claude n'est jamais vérifié connecté.** `claude-cli.ts:142-147` ne lance que
`--version`. Essai local : `claude auth status` existe (2.1.296), sort en code 0 avec
`"loggedIn": true` quand le compte est connecté, et en code 1 avec `"loggedIn": false` sur un
dossier de configuration vide. Codex fait déjà l'équivalent (`codex-cli.ts:150-175`).

**C2. Grok, Kimi, Gemini : pas de vérification de connexion.** Grok 1.0.13 et Kimi 0.29.1
ont une commande `login` mais aucune commande de statut trouvée dans `--help` ; `agy` 1.3.4
non plus. Leur état « connecté » ne peut venir que de la sonde d'inférence. Pas de correctif
possible sans commande officielle.

**C3. La sonde de disponibilité (`/api/health/readiness`) oublie Grok et ignore les binaires
configurés.** `app.ts:1196-1202` : liste figée `claude`, `codex`, `gemini` (via `GEMINI_CLI`),
`kimi`. Grok est absent ; `CLAUDE_CLI`, `CODEX_CLI` et `KIMI_CLI` sont ignorés alors que les
connecteurs les utilisent (`claude-cli.ts:16`, `grok_api.ts:25`…). C'est le défaut déjà corrigé
pour Gemini (BOBY-AUDIT-0012, commentaire `app.ts:1187-1191`), resté ouvert pour les autres.

**C4. PATH limité.** `process.ts:72-83` n'ajoute que `~/.local/bin`. Sur le Mac, Kimi est dans
`~/.kimi-code/bin` et Grok dans `~/.grok/bin` : résolus seulement parce que boby y est lancé
depuis un shell. Sous systemd (`deploy/systemd/boby.service:25`), un CLI installé là serait
« introuvable ». Emplacement de Grok sur le VPS : **non vérifié**. Pas corrigé ici (rien ne
prouve une panne actuelle) ; à vérifier sur le VPS.

### D. Moniteur, disjoncteur, sondes (P2)

**D1. Une IA jamais installée est « en panne » à vie.** `health/monitor.ts:154-215` sonde
chaque IA activée toutes les 60 s ; un CLI absent donne `down`, puis « réparation » au 2e
cycle et alerte Telegram au 5e, répétée toutes les 30 min (`monitor.ts:33-34`, `:138-152`).
Pour un client sans Grok, c'est une alerte permanente. Correctif = choisir entre « absent »
et « en panne » : décision D2.

**D2. La « réparation » se déclare réussie sans rien réparer.** `health/repair.ts:121-157` :
pour toutes les IA cloud, la réparation remet le disjoncteur à zéro et renvoie
`success: true`. Pour un CLI déconnecté ou absent, rien n'est réparé, et le disjoncteur perd
sa mémoire des échecs.

**D3. « Tester tous les connecteurs » consomme les abonnements.** `app.ts:1401-1403` →
`probeAllConnectorInfo` (`registry.ts:611-618`) lance une vraie inférence sur chaque IA, en
parallèle, dont Claude Opus en effort `high`. Coût faible par appel, mais invisible pour
l'utilisateur ; à relier à la jauge d'abonnements.

**D4. Chaque lecture de `/api/connectors` relance le préflight** (`app.ts:1392-1397` →
`allConnectorInfo`, `registry.ts:735-738`) : un `--version` par CLI, `codex login status`,
`agy models`. Rien de grave aujourd'hui ; à garder en tête si l'interface interroge plus
souvent.

**D5. 403 n'est pas reconnu comme refus d'authentification** (`registry.ts:484`, seul 401 l'est),
déjà relevé par l'audit de la spec 010.

### E. Écrans (P1)

**E1. GLM n'apparaît pas dans « Mes IA ».** `src/web/pages/Settings/Council.tsx:19-31` : la
table `PROVIDER` ne contient pas `glm_api`, et la ligne 39 filtre sur cette table. Le titre
affiche « Membres du Conseil (6 IA) » pour sept membres ; GLM ne peut être ni testé ni coupé
depuis l'écran.

**E2. « Fixe » sur Claude, Codex et Gemini** (`Council.tsx:101`) : badge sans explication ni
effet.

**E3. L'écran « Connecteurs » ne branche pas d'IA.** `ConnectorsAdmin.tsx:460-463` :
« Administration des connecteurs » gère les serveurs MCP et les clés d'outils. Pour une IA, il
faut aller dans Réglages → carte Codex ou « Mes IA ». Deux sens du mot « connecteur » dans la
même interface (même constat dans l'audit UI, §1.3).

**E4. Seul Codex se connecte depuis l'interface** (`CodexConnectionCard.tsx`,
`codex_connection_routes.ts`). Pour Claude, Gemini, Kimi et Grok, le guide renvoie au terminal
(`docs/guide/02-brancher-ses-ia.md`). Les clés DeepSeek, GLM, OpenRouter sont des variables
d'environnement du serveur : aucun écran.

### F. Connexion à boby (P1)

**F1. L'écran de connexion affirme une chose fausse.** `src/web/components/LoginScreen.tsx:51-53`
: « Colle ton token d'accès (affiché par le backend à son premier démarrage) ». Le serveur
n'affiche **jamais** le jeton, volontairement (`src/server/index.ts:324-333`, pour ne pas
l'écrire dans journald) ; il indique où le lire. Un utilisateur cherche donc un jeton qui
n'apparaît nulle part.

**F2. Le jeton se lit dans un terminal** (`security find-generic-password -a auth-token -s
council-chat -w` sur macOS, fichier 0600 sur Linux, `docs/guide/01-prise-en-main.md`).
Impossible pour un non-technicien ; risque WCAG 2.2 3.3.8. La sortie (appairage par lien ou
QR, puis passkey) touche l'authentification : spec et revue de sécurité nécessaires (audit
UI, P15). Décision D4.

## 4. Ce qu'un non-technicien doit faire aujourd'hui pour brancher une IA

1. Ouvrir un terminal pour lire le jeton d'accès, puis le coller dans boby (F1, F2).
2. Pour chaque IA par CLI : installer le CLI officiel sur la machine qui héberge boby, le
   lancer dans un terminal et suivre sa connexion (`claude auth login`, `kimi login`,
   `grok login` ; Codex peut se faire depuis la carte des Réglages).
3. Pour DeepSeek ou GLM : obtenir une clé, la poser en variable d'environnement du serveur
   (`.env` ou Doppler), redémarrer boby.
4. Revenir dans Réglages → « Tester ». Si ça échoue, lire un message technique (B1, B4).

Quatre étapes sur cinq passent par un terminal ou un fichier de configuration.

## 5. Correctifs ouverts avec cet audit (aucune décision produit)

| Branche | Correctif | Constats |
|---|---|---|
| #225 `fix/sante-systeme-ia-pretes-20261013` | Le panneau Système compte les IA **prêtes à répondre** (même règle que le chat) parmi les IA **activées** ; libellé « IA prêtes ». | A1 |
| #226 `fix/messages-erreur-ia-20261013` | Erreurs du chat et détails de santé en français simple avec l'action à faire ; Claude « Not logged in » reconnu comme déconnexion. | B1, B2, B4 (CLI absent) |
| #227 `fix/detection-cli-connexion-20261013` (après #226) | Claude vérifié connecté par `claude auth status` ; `/api/health/readiness` inclut Grok et respecte `CLAUDE_CLI`, `CODEX_CLI`, `KIMI_CLI`, `GROK_CLI`. | C1, C3 |
| #228 `fix/glm-mes-ia-20261013` | GLM affiché dans « Mes IA ». | E1 |
| #229 `fix/login-indication-jeton-20261013` | L'écran de connexion dit où trouver le jeton au lieu d'affirmer qu'il est affiché. | F1 |

Non traités volontairement : A2 (code mort, signalé), A3, B3, B5, C2, C4, D1 à D5, E2 à E4, F2.

## 6. Propositions (non commencées)

**P1. Spec 010 « Ajouter une IA en un geste ».** Elle répond à E4 et à l'étape 3 du
parcours : table des fournisseurs, écran « Ajouter une IA », clé chiffrée, test puis
activation. Volume estimé par la spec : ~6 400 lignes en 14 PR, dont ~5 100 avant la première
activation. **Pas commencée** : elle attend les décisions listées dans la spec
(`010-ajout-ia-universel.md`, « Risques / questions ouvertes », 12 décisions Bibi).

**P2. Connexion des CLI depuis l'interface**, sur le modèle de la carte Codex : lancer
`claude auth login`, `kimi login` ou `grok login` côté serveur et afficher l'URL ou le code
d'appareil dans le cockpit. La spec 010 l'exclut (« les CLI restent tels quels »). Il faut
vérifier, CLI par CLI, que le flux se pilote sans TTY, et relire les conditions d'utilisation
(Anthropic interdit à un tiers de manipuler les identifiants Claude.ai : boby ne doit que
lancer le binaire officiel, jamais lire le jeton ; cf. `JAUGE_ABONNEMENTS_2026-10-13.md` §2).

**P3. États honnêtes d'une IA**, en quatre mots pour l'utilisateur : « Prête », « À connecter »
(CLI installé mais déconnecté, ou clé absente), « Non installée », « En panne » (avec la
dernière cause en français). Remplace les trois puces techniques de « Mes IA » et règle D1 si
« Non installée » sort de la boucle d'alerte.

**P4. Connexion à boby sans terminal** : lien d'appairage à usage unique ou QR au premier
démarrage, puis passkey (audit UI, P15). Touche `auth.ts` : spec et revue de sécurité.

**P5. Jauge d'abonnements** dans la carte de chaque IA, selon
`JAUGE_ABONNEMENTS_2026-10-13.md` §3 (collecteur passif Claude `rate_limit_event`, Codex
`account/rateLimits/read`). Permettrait d'afficher « quota atteint » au lieu d'une panne.

## 7. Décisions à prendre par Bibi

- **D1.** Spec 010 : valider les 12 décisions ouvertes de la spec avant tout code, ou réduire
  la v1 à la tranche OpenAI-compatible (PR 1 à 11).
- **D2.** Une IA dont le CLI n'est pas installé : la sortir du moniteur et des alertes
  (« Non installée », pas « En panne ») ? (D1 de l'audit.)
- **D3.** Que doit signifier « santé » : IA prêtes à répondre (choix du correctif livré) ou IA
  testées récemment ? Et faut-il garder `/api/health/agents.ok` sur la seconde définition ?
- **D4.** Connexion à boby sans terminal (P4) : lancer une spec ?
- **D5.** Connexion des CLI depuis l'interface (P2), contraire au non-goal actuel de la spec
  010 : l'instruire ?
- **D6.** « Tester tous les connecteurs » consomme les abonnements (D3 du constat) : garder,
  demander confirmation, ou remplacer par un test sans inférence ?
- **D7.** Kimi : quelle distribution est la cible commerciale, Kimi Code (`~/.kimi-code`) ou
  `kimi-cli` (uv) ? Le message d'installation en dépend (B5).

## 8. Décisions de Bibi du 14 octobre 2026

Bibi répond **OUI aux sept décisions**, dans la formulation commune de Claude (propositions P1 à P5 de cet audit) et de Codex (avis du 13 octobre au soir, `boby-wip-plan-v3-20261013/questions/codex-verdicts-connexion.txt`, hors dépôt). Là où Codex répondait « AUTRE », c'est sa formulation précisée qui est retenue ; elle ne contredit aucune proposition de l'audit.

| # | Décision | Formulation retenue |
|---|---|---|
| D1 | **OUI** | La v1 de la spec 010 livre d'abord la tranche compatible OpenAI (PR 1 à 11). Les décisions de sécurité et de budget de la spec qui restent applicables à cette tranche sont tranchées **avant tout code** ; la documentation utilisateur est avancée (elle n'attend plus la PR 14). |
| D2 | **OUI** | Une IA dont le CLI n'a jamais été installé sort des sondes, des réparations et des alertes ; elle reste visible comme « Non installée », jamais « En panne ». La disparition d'un CLI auparavant utilisé reste une alerte de régression. |
| D3 | **OUI** | « Santé » = IA prêtes à répondre selon l'admission réelle du chat ; la dernière réponse réussie est conservée à part, avec son horodatage. Contrat de `/api/health/agents` : `agents[i].ok = request_ready` ; `ok` global vrai seulement si le périmètre des IA activées et attendues en service est non vide et entièrement prêt ; une IA jamais configurée est hors périmètre ; aucune IA configurée donne `ok: false` avec « Aucune IA configurée », jamais « En panne » ; une disponibilité partielle affiche le nombre exact d'IA prêtes. Changer l'indicateur n'assouplit pas les règles de routage automatique. |
| D4 | **OUI** | Spec dédiée et revue de sécurité avant implémentation : connexion à boby sans terminal par lien d'appairage ou QR à usage unique et expirant, preuve de contrôle de l'instance, puis passkey, récupération d'accès et révocation des appareils. |
| D5 | **OUI** | Spec séparée pour connecter les CLI depuis l'interface : Codex en premier, puis fournisseur par fournisseur, aucun bouton universel « connecter tous mes abonnements ». boby lance le binaire officiel et affiche l'URL ou le code d'appareil ; il ne lit, ne copie ni ne transmet jamais le jeton. Le statut commercial de chaque abonnement suit les décisions CGU du même jour (`docs/juridique/NOTE_CGU_FOURNISSEURS_2026-10-13.md`, « Décisions de Bibi du 14 octobre 2026 ») : abonnements Claude et Codex gardés (exception b), Gemini par clé API seulement (C5), Grok hors version vendue jusqu'à confirmation écrite de xAI (C6), Kimi Code en interactif seulement, vente conditionnée à Moonshot (C7). |
| D6 | **OUI** | « Vérifier les connexions » sans inférence par défaut ; « Tester les réponses » seulement sur les IA sélectionnées, après confirmation explicite que le test consomme quota ou crédits. |
| D7 | **OUI** | Cible : Kimi Code (`~/.kimi-code`) ; NON à l'ancien `kimi-cli` installé par uv, archivé sans correctifs de sécurité. Migration conservant les données, puis qualification du connecteur ; message d'installation aligné (B5). |

Principes retenus avec ces décisions (Codex, partagés par l'audit) :
1. Une promesse commerciale précise l'usage autorisé : conversation interactive, tâches automatiques et hébergement sont distingués.
2. Un indicateur vert correspond à un fait nommé : installation, authentification, admission et réponse réussie sont quatre preuves différentes ; un quota épuisé s'affiche « Quota atteint » ; remettre un disjoncteur à zéro ne vaut jamais « Réparé » sans nouveau contrôle.
3. Le premier jalon est un parcours client complet : accéder à boby, connecter une IA, comprendre la consommation, obtenir une réponse et révoquer l'accès, sans terminal.

**Exigence produit ajoutée par Bibi le même jour** : connecter une IA prend **moins de 2 minutes** ; une fois connectée, **elle reste connectée** ; **aucun test n'est obligatoire** (la petite IA locale, spec 020, assiste l'utilisateur en cas de problème). Les deux modes, abonnement et clé API, sont gardés. Détail dans `docs/spec/010-ajout-ia-universel.md`, section « Décisions de Bibi du 14 octobre 2026 ».
