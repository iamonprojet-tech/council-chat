# Note CGU fournisseurs : utiliser ses propres IA dans boby

**v2 du 14 octobre 2026.** Remplace le brouillon v2 du 13 octobre 2026 (dit « v1 » ci-dessous), conservé dans l'historique git.
Statut : note de travail interne ; décisions de Bibi du 14 octobre 2026 consignées en fin de note. Décision d'origine : réponse 5 de Bibi (« il va falloir se pencher sur ça »). Référence : `docs/PLAN_ATTAQUE_BOBY_2026-2027.md`, §13 questions 5 et 11.

**Cette note n'est pas un avis juridique.** Elle compile des conditions contractuelles publiques, telles qu'affichées les 13 et 14 octobre 2026, pour préparer les questions à poser aux fournisseurs et au juriste. Les citations sont courtes et reproduites dans la langue de la page servie. Tout ce qui n'a pas été lu sur une page officielle est marqué « non vérifié ».

Base de la v2 : relecture complète des CGU faite dans la nuit du 13 au 14 octobre 2026, en trois analyses (Anthropic et OpenAI ; Google et xAI ; Moonshot, DeepSeek, Zhipu, OpenRouter et Mistral). Méthode commune : pages officielles téléchargées en entier ou lues dans un navigateur quand la récupération automatique était refusée (openai.com, help.openai.com, x.ai/legal), aucune source secondaire pour les conclusions. Les copies datées des pages (HTML, texte, empreintes SHA-256) sont conservées hors dépôt, dans le dossier de travail de Bibi (`boby-wip-plan-v3-20261013/cgu-2026-10-13/sources/`) : ce sont des textes de tiers protégés, ils ne sont pas versionnés ici. Pages openai.com, help.openai.com, Google et xAI : pas de copie locale (lecture seule).

## 0. Schéma étudié

boby est un logiciel installé chez le client, vendu par un éditeur français, sous licence propriétaire. Il lance sur la machine du client, sous le compte du client, les CLI officiels des fournisseurs (`claude`, `codex`, `agy`, `grok`, `kimi`, `vibe`) pour du chat, des débats entre IA et des tâches automatiques, y compris la nuit sans humain ; il peut aussi appeler les API avec des clés fournies par le client. boby n'embarque aucune clé, aucun compte ni aucune session de l'éditeur.

Constat technique (origin/main du 14 octobre 2026) : boby lance `claude --print` (`src/server/jobs/agent-builder.ts`), `codex exec` (`src/server/connectors/codex-cli.ts`, `src/server/executor.ts`) et `codex app-server --stdio` pour la connexion ChatGPT par code d'appareil (`src/server/connectors/codex_account_rpc.ts` ligne 22, `src/server/connectors/codex_connection.ts` ligne 138 : méthode `account/login/start`, type `chatgptDeviceCode`).

Trois modes sont distingués partout : **abonnement interactif** (le client pilote, un humain est devant l'écran), **abonnement automatique** (tâches planifiées, nuit, sans humain), **clé API** du client.

Deux précisions (audit Codex) :
- Un humain qui clique sur « lancer » ne rend pas interactif un traitement qui ne l'est pas. Chaque parcours de boby se qualifie par son fonctionnement réel : session conversationnelle, commande ponctuelle non interactive, chaîne autonome, planification, parallélisme.
- « Clé API » n'est pas synonyme d'« offre API générale ». Une clé Kimi Code, une clé GLM Coding Plan ou une clé Vibe liée à un forfait consomment un abonnement et restent soumises à ses règles. Ce qui compte : l'offre contractuelle, le point d'accès appelé et le quota consommé.

## 1. Résumé exécutif

1. Clé API du client : autorisée sous conditions chez tous les fournisseurs étudiés ; c'est la seule voie sûre pour les automatisations.
2. OpenAI, point critique : la connexion Codex par app-server qu'utilise boby est déclarée « never been permitted for commercial or hosted services » ; à retirer de toute version vendue (recommandation non appliquée pour l'instant : décision de Bibi du 14 octobre 2026, exception b).
3. OpenAI : hors « Sign in with ChatGPT » (accès sur sélection, condition « No charge »), aucun texte n'autorise un produit payant à piloter le plan ChatGPT du client ; automatique sur abonnement : interdit via app-server, ambigu défavorable via `codex exec`.
4. Anthropic : abonnement interactif autorisé sous conditions (binaire intact, flux Anthropic, aucun jeton détenu) ; automatique ambigu ; nouvelle AUP le 12 novembre 2026 contre les services qui « route requests through consumer subscriptions ».
5. Anthropic EEE : la clause « Non-commercial use only » des Consumer Terms est désormais prouvée par copie datée ; Pro/Max à réserver aux usages personnels.
6. Google : abonnement interdit (la FAQ Antigravity vise exactement le cas de boby) ; clé Gemini API seulement, pour des clients professionnels, palier payant en EEE.
7. xAI : interactif ambigu avec éléments favorables (ACP, OpenCode), confirmation écrite à obtenir avant toute offre de production ; automatique ambigu (AUP, Grok Build en bêta).
8. Moonshot : abonnement Kimi Code interdit en automatique, ambigu en interactif ; Zhipu : forfait de code interdit si boby appelle lui-même son point d'accès.
9. DeepSeek et bigmodel.cn stockent les données en Chine ; OpenRouter : ne jamais activer la journalisation à licence étendue (6.2) ; Mistral : clé API réservée aux professionnels, Vibe gelé (clause 2.2(i)).
10. Anthropic, OpenAI, Google, xAI, Kimi Platform et Z.ai restreignent l'entraînement de modèles sur leurs sorties (portée variable, exceptions OpenAI) : impact direct sur School et la petite IA ; questions écrites aux fournisseurs (§6), Anthropic avant le 12 novembre 2026.

## 2. Tableau des verdicts

Légende : AUTORISÉ SOUS CONDITIONS = texte qui autorise, conditions écrites ; AMBIGU = ni autorisé ni interdit par un texte clair ; INTERDIT = interdiction écrite (ou déduction forte, signalée) ; SANS OBJET = pas d'abonnement utilisable par un CLI.

| Fournisseur | Abonnement, usage interactif | Abonnement, tâches automatiques | Clé API du client |
|---|---|---|---|
| **Anthropic** (Claude Code ; Pro, Max, Team, Enterprise) | **AUTORISÉ SOUS CONDITIONS** : binaire non modifié, connexion par le flux Anthropic, aucune collecte de jeton, éditeur ayant accepté les Commercial Terms, usage « ordinary, individual ». EEE : Pro/Max « Non-commercial use only », voie à réserver à Team/Enterprise (ou API) pour un professionnel. Tension avec la note Agent SDK (`claude -p`) à faire trancher. | **AMBIGU** : `claude -p` et `setup-token` documentés pour l'abonné lui-même, mais rien pour un produit tiers vendu ; AUP du 12 nov. 2026. boby ne détient jamais de jeton `setup-token`. Prudence : clé API. | **AUTORISÉ SOUS CONDITIONS** : Commercial Terms acceptées par le client, usage facturé au titulaire, pas de revente ni d'intermédiation, information des utilisateurs (D.3), Usage Policy. |
| **OpenAI** (Codex ; plans ChatGPT) | **INTERDIT** via `codex app-server` (cas actuel de boby). **AMBIGU, défavorable** via TUI ou `codex exec` lancés par boby. Via SIWC : sous conditions après admission, condition « No charge » difficilement compatible avec un logiciel payant. | **INTERDIT** via l'app-server (texte explicite). Via `codex exec` : **AMBIGU, défavorable** : la doc recommande la clé API pour l'automatisation, et ne tolère le compte Codex que pour l'utilisateur lui-même sur une infrastructure privée de confiance (« Use this guide only if you specifically need to run the workflow as your Codex account ») ; rien pour un logiciel tiers vendu. Seul cadre écrit pour un tiers : SIWC, consentement exprès. | **AUTORISÉ SOUS CONDITIONS** : Services Agreement accepté par le client, clé non partagée ni transférée, pas de contournement des limites, Usage Policies. |
| **Google** (Antigravity `agy`, Gemini CLI `gemini`) | **INTERDIT** : « Wrapping agy inside third-party coding agents or applications [...] is not supported under consumer plans » ; Gemini CLI n'accepte plus le compte Google depuis le 18 juin 2026. | **INTERDIT** : mêmes textes ; headless réservé au « direct scripting and CI workflows ». | **AUTORISÉ SOUS CONDITIONS** : 18 ans, « professional or business purposes, not for consumer use », palier payant en EEE, pas de contournement des confirmations humaines, restrictions Grounding. Via `agy` avec clé AI Studio : AMBIGU. Client Gemini Enterprise ou Workspace : AMBIGU (conditions Google Cloud non lues). |
| **xAI** (Grok Build `grok`) | **AMBIGU, éléments favorables** (l'analyse concluait AUTORISÉ SOUS CONDITIONS ; requalifié après audit Codex) : documentation ACP « in other apps », abonnement admis dans OpenCode ; mais rien ne vise un produit propriétaire vendu et la clause bêta « not for production use » vaut aussi pour l'interactif. Conditions minimales : binaire officiel, connexion par le client, aucun partage. Confirmation écrite avant offre de production. | **AMBIGU** : headless présenté pour « scripts, automations », mais AUP « unauthorized automated or non-human means » et bêta « not for production use ». | **AUTORISÉ SOUS CONDITIONS** : Enterprise Terms, client professionnel majeur, données personnelles par API ZDR seulement, pas d'entraînement sur les sorties. |
| **Moonshot** (Kimi Code `kimi`) | **AMBIGU, défavorable** : « interactive use only », périmètre programmation, revente « as a service » interdite, services commerciaux renvoyés vers Kimi Platform. | **INTERDIT** : « Don't use Kimi Code for non-interactive automation ». | **AUTORISÉ SOUS CONDITIONS** (Kimi Platform, pas la clé Kimi Code) : entraînement sur les contenus sauf accord écrit, serveurs à Singapour. |
| **DeepSeek** | **SANS OBJET** (pas d'abonnement pour CLI ; le chat interdit les robots) | **SANS OBJET** | **AUTORISÉ SOUS CONDITIONS** : données en Chine, droit chinois, mention IA obligatoire, clause marques stricte ; réserve 8.1 « The Output of our Services shall not form the basis for further actions or omissions » à faire qualifier pour les actions d'agent. |
| **Zhipu, Z.ai** (international) | **AMBIGU, risque élevé** : quota réservé aux « officially supported tools », boby absent de la liste. **INTERDIT** si boby appelle lui-même le point d'accès du Coding Plan, ou pour une organisation sur formule individuelle. | **AMBIGU** : seul l'usage automatisé « on behalf of others » est visé. | **AUTORISÉ SOUS CONDITIONS** : pas d'entraînement sur l'API sauf accord, traitement à Singapour. |
| **Zhipu, bigmodel.cn** (Chine) | **AMBIGU**, risque plus élevé que Z.ai | **AMBIGU tendant vers INTERDIT** (« 批量调用 » listé sans réserve) | **AUTORISÉ SOUS CONDITIONS**, déconseillé pour des clients européens (stockage en Chine, vérification d'identité, droit chinois). |
| **OpenRouter** | **SANS OBJET** (crédits prépayés) | **SANS OBJET** | **AUTORISÉ SOUS CONDITIONS** : OAuth PKCE prévu pour les applications locales ; ne jamais activer la journalisation à licence étendue (6.2) ; « Model Terms » de chaque modèle ; restrictions de données sensibles du DPA. |
| **Mistral** (Vibe `vibe`) | **AMBIGU, restriction expresse à résoudre** (l'analyse disait « plutôt favorable » ; requalifié après audit Codex) : Vibe publié au registre ACP, mais la clause 2.2(i) « integrate or combine Vibe » n'est pas levée par écrit, et le registre ACP prouve une intégration technique, pas une autorisation commerciale. | **AMBIGU** : la documentation renvoie l'automatisation vers une clé API. | **AUTORISÉ SOUS CONDITIONS** : API « limited to business customers » ; conservation 30 jours sans zéro rétention (exceptions Agents API, Fine-Tuning API, modèles Labs/Preview). |
| Groq (non relu en v2) | sans objet | sans objet | v1 : intégration prévue (Services Agreement du 22 juin 2026), « Authorized Account Users », pas de revente. |
| Modèle local du client (Ollama, vLLM) | sans objet | sans objet | Pas de CGU de service tiers si le client héberge ; licences des moteurs et des poids non examinées. |

## 3. Détail par fournisseur

Toutes les pages ci-dessous ont été consultées le 13 ou le 14 octobre 2026. « Sans date » : la page n'affiche aucune date.

### 3.1 Anthropic

Sources : Claude Code, Legal and compliance (https://code.claude.com/docs/en/legal-and-compliance, sans date) ; Consumer Terms, variante EEE et Suisse servie à une connexion française (https://www.anthropic.com/legal/consumer-terms, « Effective October 8, 2025 », copie datée `consumer-terms.html`, SHA-256 `eebdae76c2f2114a25cfcdf2b2371c5aac7503aff673b0f2b8b1fc9c2c55882b`) ; Commercial Terms (https://www.anthropic.com/legal/commercial-terms, « Effective June 17, 2025 ») ; Usage Policy en vigueur (https://www.anthropic.com/legal/archive/22742366-2ef0-4c7a-a833-6523f10d3944, « Effective September 15, 2025 ») ; Usage Policy future (https://www.anthropic.com/legal/aup, « Effective November 12, 2026 ») ; Authentication (https://code.claude.com/docs/en/authentication) ; Agent SDK overview (https://code.claude.com/docs/en/agent-sdk/overview) ; Run Claude Code programmatically (https://code.claude.com/docs/en/headless) ; support 15036540 « Use the Claude Agent SDK with your Claude plan » (mises à jour du 15 juin et du 7 octobre 2026) ; support 11145838 « Use Claude Code with your Pro or Max plan » ; support 17154008 « Monthly API credits for Max and Team plans ».

Ce qui autorise :
- « preinstalling or running Claude Code in your products or services [...] requires agreeing to our Commercial Terms of Service and complying with the conditions below ».
- « Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential ».
- « Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription ».
- Support, 7 octobre 2026 : « You can still use the Claude Agent SDK, `claude -p`, and third-party apps with your subscription limits ».

Ce qui limite :
- « Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials » (suite : « on behalf of their users »).
- « developers may not collect, store, or intermediate Claude.ai credentials or session tokens » ; « sign-in to a Claude account must complete through Anthropic's own flow » ; « The Claude Code binary must not be modified » ; les clients « may not remove, disable, or restrict any authentication method built into it » (boby peut ne pas proposer un parcours dans sa propre interface, mais ne doit pas désactiver ni restreindre les méthodes natives du binaire).
- « Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf ».
- « Advertised usage limits for Pro and Max plans assume ordinary, individual usage of Claude Code and the Agent SDK ».
- Agent SDK overview : « Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK ». Page headless : « This page covers using the Agent SDK via the CLI (`claude -p`) ». boby utilise `claude --print`.
- Consumer Terms EEE : « You are a consumer if you are acting wholly or mainly outside your trade, business, craft or profession in using our Services » ; section 11, « Non-commercial use only. You agree that you will not use our Services for any commercial or business purposes ». Clause placée dans la section sur la responsabilité : portée à faire qualifier par le juriste.
- Consumer Terms : pas d'accès « through automated or non-human means, whether through a bot, script, or otherwise », sauf « via an Anthropic API Key or where we otherwise explicitly permit it ». Permission explicite pour l'abonné lui-même : `claude setup-token`, jeton d'un an « For CI pipelines, scripts, or other environments where interactive browser login isn't available », qui « authenticates with your Claude subscription ».
- AUP du 12 novembre 2026 : interdiction de « Resell, proxy, or otherwise provide access to Claude through unauthorized means, including services that route requests through consumer subscriptions ».

Clé API : Commercial Terms A.1 « Anthropic gives Customer permission to use the Services, including to power products and services Customer makes available to its own customers and end users » ; Legal and compliance : usage « billed to the key owner [...] and is not resold or intermediated » ; D.3 : informer que « factual assertions in Outputs should not be relied upon » ; D.4 : pas de revente « except as expressly approved by Anthropic ». Nouveau levier : les plans Max et Team incluent des crédits API mensuels (100 $ Max 5x, 200 $ Max 20x, 20 $ ou 100 $ par siège Team, plafond 500 $) couvrant l'API et l'Agent SDK, pas « Interactive Claude Code in the terminal, IDE, desktop, or web ».

Autres obligations : divulgation IA pour les agents face au public (AUP en vigueur : « must disclose to users that they are interacting with AI rather than a human ») ; usages à haut risque : « a qualified professional in that field must review the content or decision prior to dissemination or finalization » ; marques : « You can accurately say, in plain text, that your product has Claude Code preinstalled or that it runs Claude Code ». Entraînement : Consumer Terms « develop or train any artificial intelligence or machine learning algorithms or models » ; Commercial Terms D.4 « to train competing AI models » ; AUP : distillation « without prior authorization from Anthropic ».

Programme partenaire : aucun programme public ; canal « contact sales » ; l'exception « Unless previously approved » de la note Agent SDK est l'accord à demander.

### 3.2 OpenAI

Sources : Conditions d'utilisation pour l'Europe (https://openai.com/policies/eu-terms-of-use/, « Updated: 16 janvier 2026 ») ; Services Agreement (https://openai.com/policies/services-agreement/, « Updated: December 1, 2025 », « Effective: January 1, 2026 ») ; Usage Policies (https://openai.com/policies/usage-policies/, « Effective: October 29, 2025 ») ; Service Terms, section 15 (https://openai.com/policies/service-terms/, « Updated: September 29, 2026 ») ; Sign in with ChatGPT Terms (https://openai.com/policies/sign-in-with-chatgpt-terms/, « September 29, 2026 ») ; help 20001542 « Using your ChatGPT plan in other apps and sites » (« il y a 6 jours » au 13 oct.) ; help 11369540 « Using Codex with your ChatGPT plan » (« hier » au 13 oct.) ; docs Codex : https://learn.chatgpt.com/docs/auth, /docs/auth/ci-cd-auth, /docs/non-interactive-mode, /docs/app-server (sans date) ; docs SIWC : https://developers.openai.com/siwc/quickstart, /siwc/token-sharing-open-source, /siwc/token-sharing-open-source/codex-app-server, /siwc/request-client-id (sans date).

Point critique (app-server) : « App-server authentication has never been permitted for commercial or hosted services. We launched Sign in with ChatGPT to support these use cases » (docs Codex app-server, section Auth endpoints). La continuité n'est admise que pour « a local or open-source application using Codex app-server authentication », avec migration recommandée vers SIWC ; boby est local mais propriétaire et payant. C'est exactement le montage de `codex_account_rpc.ts` et `codex_connection.ts`.

Le reste de l'abonnement :
- « Codex is included across ChatGPT plans, including Free and Go » ; usage hors clients OpenAI documenté pour l'utilisateur lui-même : « For other IDEs, you can also run the Codex CLI in the IDE's terminal ».
- Automatisation : « Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs » ; « The right way to authenticate automation is with an API key ». Phrase suivante : « Use this guide only if you specifically need to run the workflow as your Codex account » ; le guide CI/CD documente ensuite l'authentification ChatGPT sur une infrastructure privée de confiance, avec conservation et renouvellement contrôlés de `auth.json`. L'automatisation sur compte Codex est donc documentée pour l'utilisateur lui-même ; son application à un logiciel tiers propriétaire vendu n'est pas écrite (AMBIGU, défavorable).
- CGU EEE : interdiction d'« Extraire automatiquement ou par programme des données ou des Données de sortie ».
- SIWC : « Sign in with ChatGPT is currently available to selected commercial partners through a limited trial » ; « If you're interested in offering it in a paid or remotely hosted app, complete the interest form ». SIWC Terms : « No charge. Users must be able to use their ChatGPT plan through SIWC without paying you or upgrading to a paid version of your application » ; alors que l'aide 20001542 indique « The app may charge separately for its subscription, infrastructure, services, or premium features ». Arrière-plan : « Obtain express consent before background use ». Jetons : stockage « local and under the user's control, not in a remote or managed environment » ; interdits : « Do not ask users for their ChatGPT passwords or session cookies », « Pooling, transferring, reselling, gifting, or sharing ChatGPT plan usage or Authentication Tokens ».
- `~/.codex/auth.json` : « Treat ~/.codex/auth.json like a password: it contains access tokens ».

Clé API : Services Agreement 2.2, droit « to integrate the Services into Customer Applications and to make Customer Applications available to End Users » ; 3.1 pas de partage d'identifiants entre utilisateurs, pas de revente d'accès ; 3.3(g) pas d'achat, vente ou transfert de clés ; 3.3(h)(i) pas de contournement des limites. Codex avec clé : « Codex uses standard API pricing instead of included ChatGPT plan credits » ; variable `CODEX_API_KEY` pour `codex exec`. SIWC Terms : « These restrictions do not affect separately authorized API use ».

Autres interdits : modèles concurrents (CGU EEE « Utiliser les Données de sortie pour développer des modèles qui concurrencent OpenAI » ; Services Agreement 3.3(e), « except for a Permitted Exception » : la définition couvre certains modèles internes de classement, catégorisation ou organisation non distribués à des tiers, et la personnalisation de modèles via les services OpenAI ; relu par Codex, sans copie locale) ; présentation humaine d'une sortie ; « automation of high-stakes decisions in sensitive areas without human review ».

Éligibilité SIWC : l'aide cite « Go, Plus, and Pro », les docs développeur « ChatGPT Plus and Pro users » (écart non résolu).

### 3.3 Google

Sources : Antigravity Additional Terms (https://antigravity.google/terms, sans date) ; FAQ (https://antigravity.google/docs/faq/, sans date) ; Plans (https://antigravity.google/docs/plans/) ; CLI install et headless (https://antigravity.google/docs/cli/install/, /docs/cli/headless/) ; Enterprise (https://antigravity.google/docs/enterprise/) ; Gemini CLI ToS (https://geminicli.com/docs/resources/tos-privacy, « Last updated: Apr 10, 2026 ») ; Gemini CLI auth (https://geminicli.com/docs/get-started/authentication, « Last updated: Sep 18, 2026 ») ; avis Gemini Code Assist individuals (https://developers.google.com/gemini-code-assist/resources/privacy-notice-gemini-code-assist-individuals, « Last updated 2026-10-09 UTC ») ; Google ToS (https://policies.google.com/terms, « Effective July 30, 2026 ») ; Gemini API Additional Terms (https://ai.google.dev/gemini-api/terms, « Effective March 23, 2026 ») ; Google APIs ToS (https://developers.google.com/terms, « Last modified: November 9, 2021 ») ; Prohibited Use Policy (https://policies.google.com/terms/generative-ai/use-policy, « Last Modified: December 17, 2024 ») ; Google One Additional Terms (https://one.google.com/terms-of-service, « Last Modified: October 1, 2026 »).

Abonnement : FAQ « Wrapping agy inside third-party coding agents or applications, or automating account rotation, is not supported under consumer plans » ; « Antigravity CLI headless mode ( agy -p ) is intended for direct scripting and CI workflows » ; « To use a third-party coding agent with Gemini, we recommend using a Gemini Enterprise or Google AI Studio API key ». Terms, item 6 : « Using third party software, tools, or services to access the Service (e.g. using OpenClaw with Antigravity OAuth) is a breach of this Agreement » ; « Such actions may be grounds for suspension or termination of your Antigravity and/or Gemini CLI accounts ». Gemini CLI : « you can no longer use the Login with Google option to access the IDE extensions or Gemini CLI » (avis du 9 oct. 2026 ; la page d'authentification du 18 sept. recommande encore « Sign in with Google », incohérence documentaire). Google ToS : interdiction de « providing services that encourage others to violate these terms » (exposition directe de l'éditeur).

Clé API : « You must be 18 years of age or older to use the APIs » ; application non « directed towards or [...] likely to be accessed by individuals under the age of 18 » ; « for professional or business purposes, not for consumer use » ; « You may use only Paid Services when making API Clients available to users in the European Economic Area, Switzerland, or the United Kingdom » ; « You will not automatically bypass any requests for human confirmation » ; Grounding : pas de « cache, frame, syndicate, resell » des résultats ancrés. Via `gemini` avec `GEMINI_API_KEY` : « Your use of Gemini CLI is governed by the Gemini API Terms of Service ». Via `agy` avec clé : documenté (« Run Antigravity CLI with your own Gemini API key instead of a signed-in Google account »), mais l'exception du préambule ne vise que la « Gemini Enterprise API Key » : AMBIGU.

Entraînement, à distinguer par produit (audit Codex) : Antigravity et produits grand public incorporent les Google ToS, qui interdisent « using AI-generated content from our services to develop machine learning models or related AI technology » ; Gemini API (AI Studio) relève des Google APIs Terms et de ses conditions additionnelles, qui visent les modèles concurrents : « You may not use the Services to develop models that compete with the Services ». L'application de l'interdiction générale des Google ToS aux sorties de Gemini API n'est pas démontrée. Google Cloud (Vertex) : non lu.

### 3.4 xAI

Entité : marque « SpaceXSI », entité « SpaceXAI LLC » (Nevada), abonnements groupés vendus par « X Subscription Corp ». Sources (lues dans le navigateur pour x.ai/legal) : Terms of Service consumer (https://x.ai/legal/terms-of-service, « Last Updated: October 12, 2026 ») ; X-Subscription Consumer Terms (https://x.ai/legal/x-subscription-terms-of-service, « Last Updated: October 12, 2026 ») ; Bundled Subscription Terms (https://x.ai/legal/bundled-subscription-terms, « Last Updated: October 7, 2026 ») ; Acceptable Use Policy (https://x.ai/legal/acceptable-use-policy, « Effective: August 14, 2026 ») ; Enterprise Terms (https://x.ai/legal/terms-of-service-enterprise, « Last Updated: August 14, 2026 ») ; docs Grok Build (https://docs.x.ai/build/overview ; /build/cli/headless-scripting ; /build/cli/reference « Last updated: July 21, 2026 » ; /build/enterprise) ; annonces https://x.ai/news/grok-build-cli (« May 25, 2026 ») et https://x.ai/news/grok-opencode (« May 21, 2026 »).

Pour : « Use it via an interactive TUI, headlessly in scripts or bots, or through the Agent Client Protocol (ACP) in other apps » ; « Grok Build also provides full ACP support to build your own bots and agent orchestration apps » ; « Use your SuperGrok or X Premium subscription inside OpenCode » ; les CGU prévoient que le service peut « be integrated with, or allow access to third-party software ».

Contre : AUP, interdiction de « Accessing the Services through unauthorized automated or non-human means, whether through a bot, script, or otherwise » et de « Providing services that encourage others to violate these Terms » ; Bundled Subscription Terms « You may not allow others to use your account to access any Paid Service » ; X-Subscription Terms, interdiction de « rent, lease, lend, or sell the Service » ; Grok Build lancé « in early beta », or les CGU disent des fonctions bêta « intended for evaluation purposes and not for production use » ; cette réserve vaut pour tout usage, interactif compris (statut au 13 octobre non vérifié). Les éléments favorables (ACP, OpenCode) ne visent pas un orchestrateur propriétaire vendu.

Clé API : Enterprise Terms, « for enterprise (business) users [...] who are at least 18 years old » ; intégration « (each, a “Bundled Service”) » ; données personnelles seulement « through SpaceXSI’s ZDR-Enabled API » ; santé : BAA et ZDR. La doc Enterprise recommande la clé pour « Scripts, CI/CD, headless automation ».

Entraînement : AUP, interdiction de « distilling model data or Outputs » ; Enterprise : interdiction de « use any Output to train any foundation models, large language models, or other artificial intelligence systems except as may be expressly permitted in an Order Form ».

### 3.5 Moonshot (Kimi)

Sources : Kimi Code Community Guidelines (https://www.kimi.com/en/help/kimi-code/community-guidelines, sans date) ; membership guide, benefits, third-party agents (https://www.kimi.com/en/help/kimi-code/…, sans date) ; référence `kimi` (https://moonshotai.github.io/kimi-code/en/reference/kimi-command.html) ; Kimi OpenPlatform Terms (https://platform.kimi.ai/docs/agreement/modeluse, « Last Updated: July 30th, 2026 ») et Privacy (« Last Update : April 30, 2025 ») ; conditions grand public kimi.ai (NOVASCENT, Singapour, « Effective Date: August 13, 2026 ») et kimi.com (Beijing Moonshot, « Effective Date: August 31, 2026 »).

Abonnement : « Kimi Code subscriptions are for interactive use only » ; « Don't use Kimi Code for non-interactive automation » (« scripted batch execution or data annotation pipelines ») ; « Kimi Code membership benefits are designed specifically for programming scenarios » ; « Don't resell Kimi Code's capabilities as a service » ; « For enterprise integrations, commercial services, or other platform-related inquiries, visit the Kimi Platform ». Toléré : « Using Kimi Code to support your own work is completely fine ». kimi.ai 2(c) : pas de « automated workflows » sauf autorisation écrite ; kimi.com 4.6(e) : pas de « scheduled tasks ». Identité : « Tampering with the client identifier (User-Agent) is considered a violation ». Ancien kimi-cli archivé (« Kimi CLI is no longer maintained and will stop working ») ; successeur Kimi Code CLI (MIT).

Clé Platform (une clé Kimi Code n'en est pas une) : licence pour « integrate the Services into your own applications, products, or Services » ; « Unless otherwise expressly agreed in writing, Customer Content may be used » pour l'entraînement ; interdiction d'usage « For developing, serving, or creating applications, products, Services, or models that have potential competitive possibilities with the Services without authorization » ; DPA, représentant UE et mécanisme de transfert : non identifiés dans les sources consultées ; « secure servers located in Singapore » ; droit de Singapour, SIAC.

### 3.6 DeepSeek

Sources : Open Platform Terms (https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html, « Effective date: April 29, 2026 ») ; Terms of Use (« Last Update: March 27, 2026 ») ; Privacy Policy (« Last Update: Feb 10, 2026 »). Citations de la v1 confirmées mot pour mot et copies conservées.

Clé API : 1.1 « You can integrate the capabilities of the DeepSeek models into various downstream systems, applications, or functionalities » ; 2.2 « do not expose it in browser or other client-side code » ; 8.1 « You shall clearly disclose to your end users that the Output content is generated by AI » ; même article : « The Output of our Services shall not form the basis for further actions or omissions » (à rapprocher de l'autorisation d'intégration 1.1 ; n'emporte pas seule une interdiction générale, mais la clé API ne règle pas la question des actions d'agent : exécution de commandes, modification de fichiers) ; 5.2 pas d'usage de « "DeepSeek," etc., in any way » sans permission ; 7.1(b) responsabilité solidaire pour les manquements des utilisateurs finaux ; modifications effectives « seven (7) days after release » ; 4.2(3) sorties utilisables pour entraîner d'autres modèles. Données : « we directly collect, process and store your Personal Data in People's Republic of China » ; aucun mécanisme de transfert nommé ; représentant RGPD : Prighter ; usage API pour l'entraînement non précisé. Droit chinois, tribunal de Hangzhou.

### 3.7 Zhipu (GLM)

Sources : Z.ai Terms of Use (https://docs.z.ai/legal-agreement/terms-of-use, « Last Update: April 14, 2026 ») ; Privacy et DPA (https://docs.z.ai/legal-agreement/privacy-policy, « Last Update: September 29, 2025 ») ; Coding Plan subscription terms (https://docs.z.ai/legal-agreement/subscription-terms) et pages devpack (https://docs.z.ai/devpack/usage-policy, /devpack/faq, sans date) ; bigmodel.cn 用户协议 (https://docs.bigmodel.cn/cn/terms/user-agreement, « 2026 年 9 月 4 日 »), 隐私政策 (https://docs.bigmodel.cn/cn/terms/privacy-policy, « 2025 年 5 月 20 日 »), 订阅协议 (https://docs.bigmodel.cn/cn/terms/subscription-agreement, « 2026 年 7 月 6 日 ») ; textes bigmodel.cn non reconfirmés par l'audit Codex.

Entraînement sur les sorties (Z.ai, API 1.e.xii) : « Except for authorized integration with your specific business scenarios, any use of the Z.ai's models, prompts, or model-generated content for the development, training, labeling, fine-tuning, optimization, iteration, or similar activities related to external models is strictly prohibited », plus l'interdiction de modèles concurrents. Distinct de l'engagement de Z.ai à ne pas entraîner ses propres modèles sur les contenus API.

Coding Plan : « the usage quota under GLM Coding Plan is only used within officially supported tools » ; exclusion de « directly invoking model APIs from your own applications, bots, websites, SaaS products or other systems, unless you have entered into a separate written agreement » ; « licensed only to the individual natural person associated with such account » ; comportements visés : « account sharing, bulk or automated usage on behalf of others, resale of access ». bigmodel.cn : « 账号共享、批量调用、代为提供服务、代买、转售访问权限 », pénalité de revente « 违规转售期间累计消耗金额的5倍 ». Clé API Z.ai : droit « to integrate the Services into your applications » ; « we will not use your User Content for developing or improving Services unless you explicitly agree » ; « generally processed in Singapore ». bigmodel.cn : stockage en Chine, vérification d'identité pour les clés, droit chinois. Marques V.2 en tension avec l'obligation de divulgation API 1.d.

### 3.8 OpenRouter

Sources : Terms (https://openrouter.ai/terms, « Last Updated: August 31, 2026 ») ; Privacy (« Last Updated: August 31, 2026 ») ; DPA (« Last Updated: August 26, 2026 ») ; docs OAuth PKCE, BYOK, attribution, journalisation, ZDR, routage UE (sans date).

5.1 : usage prévu pour « your customers (to the extent you incorporate the Service into your own products and services) » ; « You are solely responsible for reviewing the Model Terms applicable to each Model » ; 7 : pas de « reselling API access to Models » ; 4.4 « Credits are non-transferable ». OAuth PKCE : « Localhost callbacks are supported on any port. This is useful for CLI tools and local-first apps ». Données : « Any prompt retention on OpenRouter is always opt-in ». Trois mécanismes distincts (audit Codex) : (a) 6.2 « Opt-In License for Prompt and Chat Logging », licence perpétuelle dont le droit de « license or sell your User Content in anonymized form » : à ne jamais activer ; (b) 6.3, stockage lié au traitement ou à certaines fonctions, durées décrites par fonction ; (c) même sans option, 6.5 licence « perpetual, irrevocable » sur les entrées anonymisées pour les statistiques. Le DPA restreint en outre l'envoi de données sensibles sauf accord applicable ; les fournisseurs routés ont leurs propres règles (ZDR à exiger effectivement si promis). Attribution : sans `HTTP-Referer`, « no app page will be created » ; avec, l'absence de l'en-tête `X-OpenRouter-App-Visibility` crée une application publique ; `hidden` ne vaut que pour « a brand-new app » (une application existante, y compris créée par une autorisation OAuth antérieure, garde sa visibilité). Routage UE réservé aux plans Business et Enterprise.

### 3.9 Mistral

Sources : Commercial Terms (https://legal.mistral.ai/terms/commercial-terms-of-service, « Effective: September 25, 2026 ») ; EU consumers terms (« Effective: October 8, 2026 ») ; Usage Policy (« Effective: June 11, 2026 ») ; Additional Terms (« Effective: September 25, 2026 ») ; DPA (« Effective: July 27, 2026 ») ; Privacy (« Effective: September 3, 2026 ») ; docs Vibe et dépôt mistralai/mistral-vibe (Apache-2.0).

« Vibe » désigne désormais tout le produit : « Vibe is Mistral's unified agent for productivity and coding tasks, built for professional use » ; « Mistral plans are global: the same plan applies across Vibe, Studio, and API usage ». 2.2(i) : interdiction de « integrate or combine Vibe with your own products you offer to third-parties », sauf « prior written authorization or except as provided under these Terms ». Docs : « Vibe implements the Agent Client Protocol (ACP) and is published in the ACP registry » ; page « API keys and profiles » (copie du 14 oct.) : la connexion navigateur est active par défaut, et la page de clé API « remains useful for non-Mistral providers, automation, troubleshooting ». Selon l'audit Codex, le parcours ACP officiel demande une clé API et une même clé Vibe peut fonctionner en gratuit, avec un forfait ou à l'usage (non reconfirmé sur copie locale). API et Studio « limited to business customers » (conditions consommateurs EEE). Conservation API « for thirty (30) rolling days to monitor abuse (unless zero data retention is activated) », sauf Agents API (« until you terminate your account ») et Fine-Tuning API. Entraînement, Commercial Terms 4.2 et 4.3 : exceptions dont les produits « set to opt-in by default » non désactivés et les modèles « Labs or Preview », pour lesquels les préférences de refus, ZDR comprise, ne s'appliquent pas. 3.3 : « Customer may not use image Outputs to develop or train any image generation product that competes with a Mistral AI Product ». Télémétrie du CLI active par défaut (`enable_telemetry = false` pour la couper). Droit français, tribunaux de Paris.

## 4. Ce qui a changé depuis la v1

Gravité : Critique, Haute, Moyenne, Faible, Aucune (confirmation).

| # | Point | v1 | v2 | Gravité |
|---|---|---|---|---|
| E7 | Codex app-server dans boby | Voie « app-server avec jeton OAuth » réservée à SIWC ; Codex CLI piloté par boby : GRIS | « App-server authentication has never been permitted for commercial or hosted services » ; boby lance `codex app-server --stdio` et y démarre `account/login/start` en `chatgptDeviceCode` (`codex_account_rpc.ts`, `codex_connection.ts`). Statut : INTERDIT pour cette partie, à retirer avant commercialisation. | **Critique** |
| E1 | Variante EEE des Consumer Terms Anthropic | « Non-commercial use only » lue sans copie ; risque conditionnel à la preuve | Variante EEE servie le 13 oct. 2026, « Effective October 8, 2025 », clause en section 11, copie datée. Preuve acquise pour un client en France ; portée à qualifier par le juriste. | Moyenne |
| E2 | Note Agent SDK | Non citée | Pas de « claude.ai login or rate limits » offerts par des tiers sauf approbation ; `claude -p` est l'Agent SDK ; boby utilise `claude --print`. Tension avec Legal and compliance. | Haute |
| E3 | Support Anthropic sur les apps tierces | Non cité | 15 juin et 7 oct. 2026 : `claude -p` et « third-party apps » consomment les limites de l'abonnement (signal favorable). | Moyenne |
| E4 | Crédits API mensuels Max et Team | Non cités | 100 à 500 $ par mois couvrant l'API et l'Agent SDK : la règle « automatisations sur clé API » coûte moins aux clients Max et Team. | Moyenne |
| E5 | `claude setup-token`, `CLAUDE_CODE_OAUTH_TOKEN` | Règle générale « jamais de jeton OAuth hors du binaire » | Jeton d'un an documenté pour l'abonné ; boby ne peut ni le demander ni le stocker. Règle explicite dans l'installateur. | Moyenne |
| E6 | Exception « explicitly permit » des Consumer Terms | Citée sans lien avec les docs | Les docs donnent cette permission à l'abonné lui-même ; le doute porte sur le pilotage par un produit tiers vendu. | Faible |
| E8 | SIWC Terms du 29 sept. 2026 | Non citées | « No charge » (bloquant probable), consentement exprès avant arrière-plan, jetons locaux, interdits de mise en commun. | Haute |
| E9 | Service Terms OpenAI | Non citées | « Updated: September 29, 2026 », section 15 renvoyant aux SIWC Terms. | Faible |
| E10 | Docs Codex sur l'automatisation | Non citées | « The right way to authenticate automation is with an API key ». | Moyenne |
| E11 | OpenAI, abonnement automatique | Implicite | INTERDIT via app-server (explicite) ; via `codex exec`, AMBIGU défavorable (l'analyse disait INTERDIT par déduction ; nuancé après audit Codex : le guide CI/CD tolère le compte Codex pour l'utilisateur lui-même sur infrastructure de confiance). | Moyenne |
| E12 | Dates des pages Anthropic et OpenAI | Dates v1 | Identiques au 13 oct. 2026. | Aucune |
| E13 | Éligibilité SIWC | Écart « Go, Plus, or Pro » / « Plus and Pro » | Toujours présent. | Aucune |
| E14 | Conditions Claude Code, Commercial Terms, interdits OpenAI | Cités | Textes identiques. | Aucune |
| G1 | Preuve de l'interdit Google | Terms item 6 | FAQ Antigravity : « Wrapping agy inside third-party coding agents or applications [...] is not supported under consumer plans » (citation principale). | Moyenne |
| G2 | Clé API dans Antigravity | « Bring-your-own-key [...] not supported » : option indisponible | Inexact : `agy` accepte `GEMINI_API_KEY` ; le BYOK refusé vise les limites additionnelles d'un plan. `agy` avec clé AI Studio : AMBIGU. | Moyenne |
| G3 | Gemini API « not for consumer use » | Phrase tronquée | La voie API Gemini ne couvre pas un particulier en usage personnel : offre réservée aux professionnels. | Haute |
| G4 | Google, entraînement sur les sorties | Clause « compete » seulement | Google ToS : pas de contenu généré pour « develop machine learning models ». Impact School. | Haute |
| G5 | xAI, AUP | Non lue | Lue : accès automatisé « unauthorized », bots, revente, distillation. Automatique sur abonnement : de « OUI? » à AMBIGU. | Haute |
| G6 | xAI, nouveaux abonnements | Absents | X-Subscription Terms (12 oct. 2026) et Bundled Subscription Terms (7 oct. 2026). | Moyenne |
| G7 | xAI, statut bêta | Simple fait | « not for production use » : risque pour une promesse commerciale. | Moyenne |
| G8 | xAI, verdict global | « OUI? » sans distinguer les modes | Interactif AUTORISÉ SOUS CONDITIONS ; automatique AMBIGU. | Moyenne |
| G9 | xAI, argument ACP | ACP « in other apps » | Ajout : « agent orchestration apps ». | Faible |
| G10 | Gemini CLI, documentation | Login with Google arrêté | Incohérence : la page d'authentification recommande encore « Sign in with Google ». | Faible |
| K1 | Kimi, abonnement | « OUI* limité à la programmation » | Interactif AMBIGU ; automatique INTERDIT (Community Guidelines). | Haute |
| K2 | Kimi, revente | Non traitée | « Don't resell Kimi Code's capabilities as a service ». | Haute |
| K3 | Kimi, contrat grand public | kimi.com seul | Deux versions : kimi.com (Pékin, Chine) et kimi.ai (Singapour, entraînement par défaut). | Moyenne |
| K4 | Kimi Platform, données | Non traitées | Entraînement sauf accord écrit ; Singapour ; DPA et représentant UE non identifiés dans les sources consultées. | Moyenne |
| K5 | Kimi, CLI | « Kimi CLI » | kimi-cli archivé ; successeur Kimi Code CLI (MIT). | Moyenne |
| K6 | DeepSeek, citations | À reconfirmer, sans copie | Confirmées mot pour mot, copies conservées. | Faible |
| K7 | DeepSeek, données | Non traitées | Stockage en Chine, entraînement (refus documenté pour le chat seulement), représentant Prighter. | Haute |
| K8 | DeepSeek, marques et responsabilité | Non traitées | 5.2 nom « DeepSeek » sans permission interdit ; 7.1(b) responsabilité solidaire ; modifications en 7 jours. | Moyenne |
| K9 | Zhipu (GLM) | Absent | Coding Plan : outils listés, personne physique, pas de SaaS ; API sous conditions ; Z.ai préférable à bigmodel.cn. | Haute |
| K10 | OpenRouter | « OUI » ; BYOK et attribution non lus | OAuth PKCE ; application publique par défaut ; licences 6.2 et 6.5 ; routage UE payant ; DPA publié. | Moyenne |
| K11 | Mistral, abonnement | « NON (interdit) sans autorisation écrite » | AMBIGU, restriction expresse à résoudre : Vibe au registre ACP, clause visant le titulaire qui offre un produit à des tiers ; « Vibe » désigne tout le produit. En pratique, même conclusion que la v1 : pas de Vibe sans autorisation écrite. | Moyenne |
| K12 | Mistral, données | Opt-in par défaut seulement | 30 jours de conservation API sans ZDR ; entraînement par défaut côté consommateurs ; télémétrie CLI par défaut. | Moyenne |
| K13 | Mistral, Additional Terms | Non lues | Lues : rien de propre au CLI. | Faible |

## 5. Conséquences produit proposées (à valider par Bibi)

**Statut au 14 octobre 2026 : validées par Bibi, sauf C1, la restriction interactive de C4 (et de C2 pour Claude et Codex) et C9, qu'il tranche autrement. Voir « Décisions de Bibi du 14 octobre 2026 » en fin de note.**

Formulations corrigées après l'audit Codex quand ses remarques étaient fondées (voir « Audit Codex » et « Décisions pour Bibi »). Plusieurs de ces règles sont des choix de prudence de boby, plus stricts que les textes : elles sont signalées comme telles et ne doivent pas être présentées aux clients comme des interdictions des fournisseurs.

- **C1. Codex app-server.** Désactiver dans toute version vendue le parcours actuel de connexion ChatGPT par app-server (`codex_account_rpc.ts`, `codex_connection.ts`). Le rétablir seulement par une intégration nouvelle, expressément autorisée (admission à « Sign in with ChatGPT » et respect des SIWC Terms) : l'admission ne rend pas conforme l'ancien parcours. Pour Codex en attendant : clé API du client ; le lancement de `codex` connecté par le client lui-même reste AMBIGU et n'est pas promis.
- **C2. Automatisations.** Règle par défaut (choix de prudence) : routines, veille, tâches de nuit et fan-out multi-agents uniquement par une **offre API générale** ou un modèle local. Une clé Kimi Code, GLM Coding Plan ou Vibe liée à un forfait n'en est pas une. Exception possible seulement fournisseur par fournisseur, sur la base d'un texte ou d'une réponse écrite du fournisseur couvrant l'offre, le point d'accès et le quota ; jamais sur simple confirmation du client. Signaler aux clients Max et Team leurs crédits API mensuels.
- **C3. Jetons d'abonnement.** boby ne lit, ne copie, ne stocke ni ne transmet aucun secret d'abonnement : ni `claude setup-token`, ni `CLAUDE_CODE_OAUTH_TOKEN`, ni le contenu de `~/.codex/auth.json`, ni jeton Kimi, Grok ou autre ; chaque CLI gère ses propres identifiants dans le flux du fournisseur. La lecture de métadonnées sans contenu reste admise (cas de `codex_auth_epoch.ts`, qui ne fait qu'un `stat`). Si boby est admis un jour à SIWC, les jetons SIWC seront traités comme le prévoient les SIWC Terms (stockage local, sous le contrôle de l'utilisateur).
- **C4. Anthropic.** Abonnement Claude en interactif seulement (choix de prudence pour l'automatique), binaire intact, méthodes d'authentification natives non désactivées ; sur Pro/Max, l'installateur qualifie l'usage et n'offre pas cette voie pour un usage professionnel déclaré en EEE (Team, Enterprise ou clé API). Questions écrites envoyées avant le 12 novembre 2026.
- **C5. Gemini.** Clé Gemini API seulement, réservée aux clients professionnels, projet avec facturation en EEE, public majeur, aucune validation automatique des confirmations humaines ; aucune connexion de compte Google, aucun lancement de `agy` sur abonnement. Clients Gemini Enterprise ou Workspace : non tranché (conditions Google Cloud non lues).
- **C6. xAI.** Abonnement Grok : parcours à qualifier avant commercialisation ; pas dans la version vendue tant que xAI n'a pas confirmé par écrit l'usage par un produit tiers et le statut bêta. Automatique et version vendue : clé API (Enterprise Terms, données personnelles par API ZDR seulement).
- **C7. Kimi.** Abonnement Kimi Code interdit en automatique (texte explicite) ; intégration interactive dans la version vendue conditionnée à une réponse écrite de Moonshot ; Kimi Code CLI, jamais kimi-cli ; User-Agent jamais modifié ; clé Kimi Platform pour les autres usages.
- **C8. GLM.** Point d'accès du Coding Plan interdit si boby l'appelle lui-même (texte explicite) ; orchestration d'un outil listé configuré sur le Coding Plan : AMBIGU, non proposée tant que Zhipu n'a pas répondu ; clé API Z.ai pour le reste.
- **C9. DeepSeek et GLM Chine (bigmodel.cn).** Données traitées hors UE : fournisseurs désactivés par défaut pour les clients européens. Activation seulement après avertissement explicite (lieu de stockage, droit applicable, entraînement), et limitée aux catégories de données dont les garanties sont établies ; données personnelles, sensibles ou confidentielles bloquées tant que le juriste n'a pas validé le transfert. Même analyse de transfert pour Kimi Platform et Z.ai (Singapour) : hors Chine ne veut pas dire dans l'UE.
- **C10. OpenRouter.** Ne jamais activer la journalisation à licence étendue (6.2) ; stockage privé désactivé par défaut (choix boby) ; ZDR appliquée effectivement si elle est annoncée ; connexion par OAuth PKCE ; si boby envoie `HTTP-Referer`, envoyer `X-OpenRouter-App-Visibility: hidden` dès la création et vérifier la visibilité effective ; restrictions de données sensibles du DPA et conditions des fournisseurs routés respectées.
- **C11. Mistral.** Clé API (AI Studio) pour les professionnels ; Vibe non lancé sans autorisation écrite au titre de 2.2(i) ; si Vibe est lancé un jour, télémétrie coupée ; ne pas utiliser les modèles Labs/Preview pour des données de client (entraînement non désactivable).
- **C12. Entraînement.** Règle par défaut (choix de prudence, plus large que certains textes) : aucune sortie de Claude, GPT, Gemini, Grok, Kimi Platform ou GLM (Z.ai) ne sert à entraîner, affiner, annoter ou récompenser un modèle (School, Caméléon, LoRA, SimPO, GRPO, petite IA), sauf autorisation écrite ou exception validée par le juriste. Exceptions à instruire : OpenAI « Permitted Exception » (classificateurs internes non distribués) ; Gemini API, dont la clause vise les modèles concurrents ; Mistral, dont la restriction écrite porte sur les sorties image ; DeepSeek autorise la distillation (4.2(3)). Une « évaluation » qui alimente ensuite l'optimisation d'un modèle compte comme entraînement.

## 6. Questions écrites à envoyer aux fournisseurs

Toute démarche externe est préparée par Claude Code et envoyée par Bibi ou après sa validation. Formulations reprises des analyses ; celles rédigées en français dans les analyses sont traduites fidèlement.

**Anthropic** (canal : https://www.anthropic.com/contact-sales ; **avant le 12 novembre 2026**, entrée en vigueur de la nouvelle AUP)
1. « Our locally installed, paid desktop application launches the unmodified `claude` binary (interactive and `claude -p`) on the end user's own machine; the end user signs in through `/login` with their own Pro/Max/Team/Enterprise account and we never see their credentials. Does this fall under "end user signing in to the unmodified Claude Code binary", or does it require prior approval under the Agent SDK note? »
2. « Can such an application schedule unattended `claude -p` runs (nightly tasks, multi-agent debates) on the end user's Pro/Max subscription, or must these runs use an API key? Is this "ordinary, individual usage"? »
3. « Is a local launcher of the unmodified binary a service that "route[s] requests through consumer subscriptions" under the Usage Policy effective November 12, 2026? »
4. « Is creating a Console account in the publisher's company name sufficient acceptance of the Commercial Terms for "running Claude Code in your products", or is a signed agreement required? »
5. « Which terms govern professional use of Claude Code with a Pro or Max plan by an EEA resident, given the "Non-commercial use only" clause in section 11 of the EEA Consumer Terms? » *(ajoutée après audit Codex)*

**OpenAI** (canal : formulaire https://openai.com/form/sign-in-with-chatgpt-interest/)
1. « Our paid, locally installed desktop app spawns the official Codex CLI (`codex exec` and the interactive TUI) on the user's own machine, signed in with the user's own ChatGPT plan through Codex's own login. Is this permitted outside Sign in with ChatGPT, given that app-server authentication "has never been permitted for commercial or hosted services"? »
2. « Can a paid desktop application qualify for ChatGPT plan usage through SIWC if plan usage itself is not behind a paywall but the application is sold? How does "No charge" reconcile with the help article stating the app "may charge separately for its subscription"? »
3. « Under SIWC, does one-time express consent at setup cover recurring nightly tasks, or is consent needed per task? »
4. « Which plans are eligible for SIWC plan usage: "Go, Plus, and Pro" (help article) or "ChatGPT Plus and Pro users" (developer docs)? »
5. « Please answer question 1 separately for (a) the interactive Codex TUI, (b) `codex exec`, and (c) the app-server ChatGPT sign-in. Your CI/CD guide documents running a workflow "as your Codex account" on trusted private infrastructure: does that cover a third-party commercial application acting for the user on the user's own machine? » *(ajoutée après audit Codex)*
6. « Which agreement governs an admitted commercial SIWC partner? » *(ajoutée après audit Codex)*

**xAI** (canal : support@x.ai ou l'équipe commerciale Enterprise)
1. « May a proprietary application sold by a software publisher and installed on the customer's machine launch the official `grok` binary (headless, or ACP through `grok agent stdio`) with that customer's personal subscription session (SuperGrok, X Premium Plus or The X Subscription), signed in through `grok login` or `grok login --device-auth`? »
2. « Is the same setup permitted for scheduled tasks run with no human present (overnight), or does the Acceptable Use Policy ("unauthorized automated or non-human means") exclude it on a consumer subscription? »
3. « Is Grok Build still in beta within the meaning of the Terms ("not for production use") as of October 13, 2026? »
4. « Is interactive use (the customer drives each session in the application, `grok` unmodified, signed in by the customer) permitted for such a sold application? For unattended use, which automated uses do you consider "authorized"? » *(ajoutée après audit Codex)*

**Moonshot** (canal : non identifié, non vérifié)
1. « Which agreement governs a European Kimi Code subscriber: the Beijing Moonshot terms served on kimi.com (PRC law) or the NOVASCENT terms served on kimi.ai (Singapore)? »
2. « Does a commercial application installed on the customer's machine, which launches your unmodified `kimi` binary under the customer's own Kimi Code subscription for interactive sessions triggered by that customer, fall under personal interactive use or under "reselling Kimi Code's capabilities as a service"? Does the answer change outside programming (general chat, debates between AIs)? »
3. « Is `kimi -p` triggered manually by a human inside such an application tolerated, as opposed to "scripted batch execution"? »
4. « On Kimi Platform, how can we obtain a written exclusion of Customer Content from training? Is there a data processing agreement, an EU representative and standard contractual clauses? »
5. « Is a single `kimi -p` call triggered by a human, which ends after one request, permitted under your terms, as opposed to a step inside an autonomous loop? » *(ajoutée après audit Codex)*

**Zhipu (Z.ai)** (canal : non identifié, non vérifié)
1. « Does a tool you support (Claude Code, OpenCode, Codex), launched unmodified by a commercial application installed on the subscriber's machine and used for the subscriber's own sessions, remain usage "within officially supported tools", or does it fall under the "other systems" that require a separate written agreement? »
2. « Are scheduled tasks run without a human present, performed by the subscriber for their own account, permitted? »
3. « Is a Coding Plan subscriber an "individual user" (training, perpetual licence) or an "API Services" customer (no training)? »
4. « How does the no-storage commitment of the data processing agreement (section 4.b) reconcile with the caching mentioned in the FAQ? Is there an EU representative and standard contractual clauses? »
5. « May a third-party application name "Z.ai" or "GLM" in its list of compatible providers, given section V.2 and the disclosure obligation of API section 1.d? »
6. « Which processing rules (training, retention, licence) apply to the Coding Plan, its endpoint and its keys? » *(ajoutée après audit Codex)*

**Mistral** (canal : non identifié, non vérifié)
1. « May an application sold by a publisher and installed on the customer's machine launch `vibe` or `vibe-acp`, unmodified, connected to the customer's plan or API key, for chat and for scheduled tasks without a human present, without this being an integration under section 2.2(i)? If not, what written authorization is required? »
2. « Now that "Vibe" designates your whole product, what is the scope of section 2.2(i)? »
3. « Which products are "set to opt-in by default" for training? »
4. « Which exception in section 2.2(i) ("except as provided under these Terms") could cover this setup? Can a Vibe key linked to a plan be used for unattended tasks? » *(ajoutée après audit Codex)*

**DeepSeek** (canal : non identifié, non vérifié)
1. « Are inputs and outputs sent through the API used for training? Does the opt-out apply to the API, and how is it activated? »
2. « Does a key entered by its holder on their own machine and read only by a local process fall under "client-side code" in section 2.2? »
3. « For data sent through the API, is DeepSeek a processor or a controller? Is there a data processing agreement and standard contractual clauses for transfers from the EU to China? »
4. « May a third-party application name "DeepSeek" in plain text in its list of compatible providers despite section 5.2? »
5. « For question 2: the key is stored protected on the holder's machine, never embedded in distributed code and never exposed to a browser. » *(ajoutée après audit Codex)*
6. « Section 8.1 states that "The Output of our Services shall not form the basis for further actions or omissions." Does this prevent an agent application from executing commands or editing files based on Outputs, including after human review? » *(ajoutée après audit Codex)*

**OpenRouter** (canal : non identifié, non vérifié)
1. « Does a local application sold by a publisher, which obtains the user's key through OAuth PKCE, billed to the user's account, and uses it including for scheduled tasks without a human present, comply with sections 5 and 7? Must the publisher enter into its own agreement with OpenRouter? »
2. « Which storage settings apply when prompt logging is never enabled, which data categories may not be sent under the DPA, and which terms bind the publisher itself? » *(ajoutée après audit Codex)*

**Google** (canal : https://discuss.ai.google.dev/c/antigravity/64 ou contact commercial Gemini Enterprise ; non prioritaire pour l'abonnement, interdit par écrit, mais utile pour la clé API et l'entraînement, après audit Codex)
1. « May a commercial application installed on the customer's machine launch `agy` (official, unmodified binary) authenticated with the customer's AI Studio Gemini API key, without an account session? Does item 6 of the Antigravity Additional Terms apply in that case? »
2. « For a customer under Gemini Enterprise or Workspace, do the Google Cloud terms allow third-party software to launch `agy` in headless mode, including for scheduled tasks without a human present? »
3. « Does the restriction in the Google Terms of Service on "using AI-generated content from our services to develop machine learning models" apply to Gemini API outputs, or only the Gemini API clause on models "that compete with the Services"? » *(ajoutée après audit Codex)*

## 7. Questions pour le juriste

1. Anthropic EEE : « Non-commercial use only » est-elle une restriction d'usage opposable à un indépendant, ou une simple exclusion de responsabilité ? La voie Pro/Max peut-elle être proposée à un client professionnel en France ?
2. OpenAI : l'interdiction des CGU consommateur d'« Extraire automatiquement ou par programme [...] des Données de sortie » vise-t-elle l'usage officiel de `codex exec --json` par l'utilisateur via un outil tiers ?
3. Google : un éditeur qui vend une fonction de connexion d'abonnement interdite par les CGU de Google engage-t-il sa responsabilité envers Google (incitation à la violation) ou envers son client (défaut de conformité, suspension du compte) ? Même question pour l'AUP xAI (« Providing services that encourage others to violate these Terms »).
4. Google et xAI : les clauses « not for consumer use » (Gemini API) et « enterprise (business) users » (xAI) imposent-elles de réserver ces voies API aux professionnels ?
5. xAI : un professionnel qui utilise son abonnement grand public Grok dans boby reste-t-il sous les CGU grand public ou doit-il passer aux Enterprise Terms ? Le droit irlandais prévu pour le consommateur européen change-t-il l'analyse ?
6. Moonshot : contrat applicable à un abonné européen (Pékin ou Singapour) et admissibilité d'un usage hors programmation.
7. DeepSeek : la clause marques 5.2 empêche-t-elle de citer le nom en texte brut ? Mesures prises depuis 2025 par des autorités européennes de protection des données à l'encontre de DeepSeek (non lues).
8. Données personnelles : transferts vers la Chine (DeepSeek, bigmodel.cn, Kimi kimi.com) et Singapour (Kimi Platform, Z.ai) ; rôles RGPD par traitement ; absence de DPA et de représentant UE chez certains fournisseurs ; information due sur l'entraînement par défaut.
9. Entraînement (School, petite IA) : matrice par fournisseur, offre et finalité, distinguant évaluation seule, sélection de modèles, génération d'exemples, annotations, signaux de récompense et modification des poids ; portée de la « Permitted Exception » OpenAI, de la clause Gemini API « compete », des clauses Z.ai 1.e.xii et Kimi Platform, de la restriction image de Mistral. Une évaluation qui alimente ensuite l'optimisation d'un modèle n'est pas « sans entraînement ».
10. Hiérarchie des textes (ajoutée après audit Codex) : pour chaque parcours, quel texte prévaut entre conditions générales, conditions de service, documentation technique, articles d'aide et accord partenaire ? Plusieurs verdicts reposent sur de la documentation (Antigravity FAQ, guides Codex, Kimi Community Guidelines).
11. Qualification séparée de l'éditeur, du client titulaire, de ses salariés et des destinataires des résultats, parcours par parcours (ajoutée après audit Codex).
12. DeepSeek 8.1 (« shall not form the basis for further actions or omissions ») face aux actions d'agent ; restrictions de données sensibles du DPA OpenRouter (ajoutée après audit Codex).
13. Questions maintenues de la v1 : qualification de boby (« resell », « intermediate », « proxy », « Bundled Service », « Customer Application », « API Client ») ; CGV professionnels et consommateurs (répercussion des clauses, garanties légales de conformité et de mise à jour des contenus numériques) ; AI Act article 50 ; droit applicable et for (Texas, Californie, Chine, Singapour, Irlande, Nevada) ; usages à haut risque ; responsabilité des actions autonomes et indemnisations.

## 8. Règles de la v1 maintenues

Inchangées sur le fond et à reprendre dans la spec 010 et l'installateur : matrice des rôles (éditeur, client titulaire, utilisateurs autorisés, destinataires des sorties) ; case de confirmation de propriété du compte ; binaires officiels non modifiés, provenance vérifiée, version et empreinte journalisées ; aucun contournement (User-Agent, multi-comptes, rotation, `ask_human.auto_resume` OFF) ; clés API dans le trousseau, liées à leur endpoint, jamais exposées à l'interface web ; copie versionnée des conditions acceptées et horodatage ; usages à haut risque (désactivation, revue qualifiée ou contrat complémentaire) ; budgets et arrêts d'exécution ; journal de conformité local sans secret ; textes d'écran (connexion CLI, connexion clé API, bandeau marques, mention IA). Le bandeau marques doit remplacer « Kimi CLI » par « Kimi Code CLI » et retirer « Codex CLI » si C1 et l'abandon de la voie abonnement Codex sont validés.

## 9. Points non vérifiés

- Anthropic : variante non EEE des Consumer Terms ; Trademark Guidelines ; Software Directory Policy.
- OpenAI : Terms of Use hors EEE ; Brand guidelines ; contenu du formulaire SIWC ; licence du devkit SIWC.
- Google : Google Cloud Terms, conditions Gemini Enterprise et Vertex AI.
- xAI : X Subscription Grok Addendum et Cursor Addendum ; Data Processing Addendum ; Brand Guidelines ; statut bêta de Grok Build au 13 octobre.
- Moonshot : politique de confidentialité kimi.com (date non relevée).
- DeepSeek : documentation API (intégrations d'agents, cache) lue en résumé seulement.
- Mistral : conditions grand public « reste du monde » ; produits « opt-in by default ».
- Groq : non relu en v2 ; restrictions haut risque et santé non lues.
- Canaux de contact Moonshot, Zhipu, Mistral, DeepSeek, OpenRouter.
- Licences des poids de modèles pour la voie locale.
- Non reconfirmé par l'audit Codex (citations historiques, présentes dans les copies du 14 oct. sauf mention) : textes bigmodel.cn ; citation OpenRouter sur les callbacks localhost ; phrase Mistral « Mistral plans are global » ; définition de la « Permitted Exception » OpenAI (relue en ligne par Codex, sans copie locale) ; parcours ACP Mistral par clé API (affirmé par Codex, sans copie locale).

## Audit Codex

Auditeur : Codex (codex-cli 0.162.1, `codex exec --sandbox read-only`), 14 octobre 2026. Sortie complète hors dépôt : `boby-wip-plan-v3-20261013/questions/codex-note-cgu-v2.txt`. Verdict global : **MODIFY**. 18 findings (1 P1, 16 P2, 1 P3). Codex a relu en ligne la plupart des sources Anthropic, OpenAI, xAI, Z.ai, OpenRouter, Mistral, DeepSeek et une partie des sources Google et Kimi ; il n'a pas pu relire les textes bigmodel.cn. Il confirme par lecture statique le constat technique (`codex_account_rpc.ts:22`, `codex_connection.ts:138`, `agent-builder.ts:164`), la clause EEE « Non-commercial use only », la phrase app-server, l'interdiction Antigravity et l'interdiction d'automatisation Kimi Code.

Chaque finding a été vérifié contre les copies locales du 14 octobre avant application.

| # | Prio. | Finding | Vérification | Suite |
|---|---|---|---|---|
| 1 | P1 | Restriction Z.ai sur l'entraînement à partir des sorties omise (API 1.e.xii) | Confirmé (copie Z.ai Terms of Use) | Appliqué : §3.7, C12, §7.9 |
| 2 | P2 | « Automatique interdit hors SIWC » contredit par le guide CI/CD (« Use this guide only if you specifically need to run the workflow as your Codex account ») | Confirmé (phrase déjà relevée par l'analyse) | Appliqué : `codex exec` automatique requalifié AMBIGU défavorable ; app-server reste INTERDIT (§1, §2, §3.2, E11) |
| 3 | P2 | Interdiction d'entraînement OpenAI sur-généralisée (« Permitted Exception ») | Accepté sur relecture en ligne de Codex (pas de copie locale) | Appliqué : §3.2, C12 (règle maintenue comme choix de prudence) |
| 4 | P2 | Interdiction générale des Google ToS appliquée à Gemini API sans preuve d'incorporation | Fondé (les Gemini API Terms renvoient aux Google APIs Terms) | Appliqué : §3.3, C12, question Google 3 |
| 5 | P2 | C1 doit viser le parcours de connexion actuel, l'admission SIWC ne valide pas l'ancien parcours | Fondé | Appliqué : C1, C3 |
| 6 | P2 | « Clé API » et « abonnement » ne sont pas exclusifs (clés Kimi Code, Coding Plan, Vibe) | Confirmé (Kimi membership guide, docs Vibe) | Appliqué : §0, C2 |
| 7 | P2 | Condition Anthropic « may not remove, disable, or restrict any authentication method » omise ; interdiction de lire les dossiers trop large (`codex_auth_epoch.ts` ne lit que des métadonnées) | Confirmé (`codex_auth_epoch.ts:28`, `statSync`) | Appliqué : §3.1, C3, C4 |
| 8 | P2 | xAI interactif trop favorable ; la clause bêta vaut aussi pour l'interactif | Fondé | Appliqué : AMBIGU avec éléments favorables (§1, §2, §3.4, C6) |
| 9 | P2 | Présence humaine et usage interactif confondus | Fondé | Appliqué : §0, C7, C8, question Moonshot 5 |
| 10 | P2 | Citation OpenRouter sur la visibilité tronquée (`HTTP-Referer`, « brand-new app ») | Confirmé (copie App Attribution) | Appliqué : §3.8, C10 |
| 11 | P2 | Mécanismes de conservation OpenRouter amalgamés (6.2, 6.3, 6.5, DPA) | Confirmé (copie Terms) | Appliqué : §3.8, C10 |
| 12 | P2 | Réserve DeepSeek 8.1 sur les actions omise | Confirmé (copie Open Platform Terms) | Appliqué : §2, §3.6, questions DeepSeek 6, §7.12 |
| 13 | P2 | Un avertissement ne suffit pas pour activer DeepSeek et bigmodel.cn ; « ni DPA ni représentant UE » trop affirmatif | Fondé | Appliqué : C9, §3.5, K4 |
| 14 | P2 | Mistral « plutôt favorable » trop optimiste : l'ACP ne lève pas 2.2(i) | Fondé | Appliqué : AMBIGU, restriction expresse à résoudre (§1, §2, K11) |
| 15 | P2 | Conservation et entraînement Mistral incomplets (Agents API, Fine-Tuning, Labs/Preview, 3.3 image) | Confirmé (copies Privacy et Commercial Terms) | Appliqué : §2, §3.9, C11, C12 |
| 16 | P2 | Questions aux fournisseurs : prémisses et périmètre à préciser | Fondé en partie | Appliqué par ajout de questions marquées « ajoutée après audit Codex » ; formulations d'origine conservées mot pour mot, comme demandé |
| 17 | P2 | Trois arbitrages manquent pour le juriste (hiérarchie des textes, qualification des acteurs, matrice School) | Fondé | Appliqué : §7.9 à §7.12 |
| 18 | P3 | Traçabilité : empreinte tronquée, URL bigmodel.cn absentes, citation Mistral sur l'automatisation modifiée | Confirmé (la copie Vibe du 14 oct. ne contient pas la phrase citée par l'analyse) | Appliqué : empreinte complète, URL bigmodel.cn, citation Mistral remplacée par le texte de la copie, liste « non reconfirmé » au §9 |

Écartés : aucun. Nuance : pour le finding 3, Claude maintient en C12 une règle par défaut plus large que le texte OpenAI, présentée comme choix de prudence et non comme interdiction contractuelle.

## Décisions pour Bibi

« Avis Codex » : verdict OUI / NON / AUTRE rendu par Codex sur la formulation initiale de la conséquence. « Recommandation Claude » : position après audit, sur la formulation corrigée du §5.

| # | Conséquence | Recommandation Claude | Avis Codex |
|---|---|---|---|
| C1 | Retirer la connexion Codex par app-server de toute version vendue tant que boby n'est pas admis à SIWC | **OUI**, reformulée : désactiver le parcours actuel ; le rétablir seulement par une intégration SIWC nouvelle et conforme | **AUTRE** : désactiver le parcours actuel jusqu'à une intégration expressément autorisée, sans assimiler admission SIWC et validation de l'ancien parcours |
| C2 | Automatisations uniquement par clé API ou modèle local | **OUI**, précisée : offre API générale (pas clé Kimi Code, Coding Plan ou Vibe liée à un forfait) ; exceptions seulement sur texte ou réponse écrite du fournisseur | **AUTRE** : politique par défaut, exceptions documentées par fournisseur, contrat, point d'accès et quota, jamais par simple confirmation du client |
| C3 | boby ne détient jamais de jeton d'abonnement | **OUI**, précisée : aucun secret lu, copié ou transmis ; métadonnées admises ; jetons SIWC futurs selon les SIWC Terms | **AUTRE** : interdire la collecte de secrets hors parcours autorisé, distinguer secrets et configuration, laisser le CLI gérer ses identifiants |
| C4 | Anthropic : interactif seulement, pas de Pro/Max pour un usage professionnel en EEE, questions avant le 12 nov. 2026 | **OUI** | **OUI** (sous réserve de ne pas désactiver les méthodes natives du binaire) |
| C5 | Gemini par clé API pour clients professionnels seulement | **OUI** | **OUI** |
| C6 | xAI : abonnement Grok en interactif, automatique par clé API | **OUI**, durcie : abonnement Grok hors version vendue jusqu'à confirmation écrite de xAI (usage tiers et statut bêta) | **AUTRE** : parcours à qualifier avant commercialisation, puis API sous ses conditions de données |
| C7 | Kimi : abonnement interdit en automatique | **OUI** ; interactif dans la version vendue conditionné à Moonshot | **AUTRE** : interdiction d'automatisation conservée, intégration interactive vendue conditionnée à Moonshot, Kimi Platform pour le reste |
| C8 | GLM : forfait de code interdit si boby l'appelle | **OUI** ; orchestration d'un outil listé non proposée avant réponse de Zhipu | **AUTRE** : appel direct interdit, orchestration d'un outil listé maintenue AMBIGUË |
| C9 | DeepSeek et GLM Chine désactivés par défaut pour clients européens, avec avertissement | **OUI**, renforcée : activation limitée aux données dont les garanties sont établies ; même analyse pour Singapour | **AUTRE** : désactivation par défaut, puis seulement les catégories de données dont les conditions sont établies |
| C10 | OpenRouter : pas de journalisation, en-têtes d'application, OAuth PKCE | **OUI**, précisée : interdire la licence 6.2, stockage privé désactivé, ZDR effective, visibilité vérifiée, données sensibles | **AUTRE** : interdire la licence étendue, distinguer le stockage privé, appliquer ZDR, vérifier la visibilité et les données sensibles |
| C11 | Mistral : clé API pour professionnels | **OUI** | **OUI** |
| C12 | Aucune réponse de Claude, GPT, Gemini, Grok pour entraîner un modèle | **OUI** comme règle par défaut de prudence, étendue à Kimi Platform et Z.ai, exceptions instruites par le juriste | **AUTRE** : matrice fournisseur, offre, finalité (exceptions OpenAI, portée Gemini API, restrictions GLM, Kimi, Mistral, permission DeepSeek) |

Convergence : Claude et Codex s'accordent sur le fond des douze conséquences ; les « AUTRE » de Codex portent sur la formulation et ont été intégrés au §5. Seules divergences restantes : C6 (Claude retire Grok sur abonnement de la version vendue jusqu'à réponse écrite, Codex demande une qualification préalable, donc même effet pratique) et C12 (Claude garde une interdiction par défaut plus large que les textes, Codex préfère une matrice ; les deux convergent sur le passage par le juriste).

## Décisions de Bibi du 14 octobre 2026

Bibi a lu la note et le tableau ci-dessus. **Il dit oui aux douze conséquences dans leur formulation corrigée du §5, sauf trois points qu'il tranche autrement.** Ces trois écarts sont des décisions de Bibi, prises en connaissance des risques documentés dans cette note ; ils ne changent rien aux textes des fournisseurs ni aux questions du §6, qui restent à envoyer.

| # | Décision de Bibi | Ce qui s'applique |
|---|---|---|
| C1 | **Non appliquée pour l'instant** (exception b) | La connexion Codex par app-server reste disponible, y compris dans la version vendue, avec les parades de l'exception b ; réexamen dès la réponse d'OpenAI |
| C2 | **OUI**, sauf pour l'abonnement Claude et l'abonnement Codex, couverts par l'exception b | Règle par défaut maintenue pour tous les autres abonnements et forfaits (Grok, Kimi Code, GLM Coding Plan, Vibe lié à un forfait) ; l'abonnement Claude et l'abonnement Codex ne sont pas restreints au mode interactif en attendant les réponses des fournisseurs |
| C3 | **OUI** | Aucun secret d'abonnement lu, copié, stocké ni transmis par boby ; c'est la parade principale de l'exception b |
| C4 | **OUI**, sauf la restriction « abonnement Claude en interactif seulement » (exception b) | Binaire intact, méthodes d'authentification natives non désactivées, qualification Pro/Max en EEE à l'installation, questions écrites envoyées avant le 12 novembre 2026 |
| C5 | **OUI** | Gemini par clé API seulement, clients professionnels |
| C6 | **OUI** | Abonnement Grok hors version vendue jusqu'à confirmation écrite de xAI ; clé API sinon |
| C7 | **OUI** | Kimi Code jamais en automatique ; interactif vendu conditionné à Moonshot ; Kimi Code CLI, jamais kimi-cli |
| C8 | **OUI** | Point d'accès du Coding Plan jamais appelé par boby ; clé API Z.ai pour le reste |
| C9 | **Remplacée** (exception a) | Voir ci-dessous : activables pour tous, avertissement à l'activation |
| C10 | **OUI** | OpenRouter tel que décrit au §5 |
| C11 | **OUI** | Mistral par clé API pour les professionnels, Vibe non lancé |
| C12 | **OUI** | Aucune sortie de ces fournisseurs pour entraîner un modèle, exceptions validées par le juriste |

**Exception a : IA chinoises (DeepSeek, GLM).** DeepSeek et GLM (y compris bigmodel.cn) restent **activables pour tous les clients, européens compris** ; ils ne sont **pas désactivés par défaut**. À la place, au moment où le client active l'un d'eux, boby affiche un **avertissement clair**, que le client doit accepter pour continuer : les données envoyées sont traitées et stockées en Chine, et soumises au droit chinois (DeepSeek : « we directly collect, process and store your Personal Data in People's Republic of China », droit chinois, tribunal de Hangzhou ; bigmodel.cn : stockage en Chine, droit chinois). L'acceptation est journalisée (date, fournisseur, texte affiché). Le même avertissement, adapté, vaut pour Kimi Platform et Z.ai (Singapour : hors Chine ne veut pas dire dans l'UE). Risque assumé par Bibi : l'audit Codex (finding 13) jugeait qu'un avertissement ne suffit pas pour des données personnelles, sensibles ou confidentielles ; la question du transfert reste posée au juriste (§7) et aux fournisseurs (§6, DeepSeek 3, Zhipu 4).

**Exception b : les deux modes de connexion, abonnement et clé API, sont gardés, y compris dans la version vendue.** C1 et la restriction « abonnement Claude en interactif seulement » (C4, C2 pour Claude et Codex) **ne sont pas appliquées maintenant**. Bibi prend cette décision en connaissance du risque documenté :
- OpenAI : « App-server authentication has never been permitted for commercial or hosted services » (docs Codex app-server, §3.2) ;
- Anthropic : nouvelle politique d'usage applicable au 12 novembre 2026, qui vise les services qui « route requests through consumer subscriptions » (§3.1), et application possible « sans préavis ».

Parades retenues :
1. **Le client se connecte lui-même**, dans le flux officiel du fournisseur (`/login` de Claude Code, code d'appareil de Codex, etc.), avec son propre compte ; un compte par client, jamais de mutualisation.
2. **boby ne lit, ne copie, ne stocke ni ne transmet jamais un secret d'abonnement** (C3) ; seules des métadonnées sans contenu sont admises.
3. **Questions écrites envoyées aux fournisseurs** (§6), Anthropic avant le 12 novembre 2026, OpenAI par le formulaire SIWC.
4. **Réexamen dès leurs réponses** : une réponse défavorable entraîne le retrait du mode concerné dans la version vendue, avec bascule du client vers sa clé API.

**Exception c : un « abonnement boby » incluant des crédits IA est à étudier.** Bibi dit oui à l'étude d'une offre où boby paie les API auprès des fournisseurs et refacture au client un abonnement qui inclut des crédits IA. C'est une étude, pas une décision de lancement : elle porte sur les conditions de revente ou d'intégration de chaque fournisseur (Anthropic : portée de « Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf » pour une offre API intégrée, à qualifier avec les Commercial Terms ; OpenAI Services Agreement 2.2 et 3.1 ; xAI, Google, Mistral, DeepSeek, Z.ai à relire sous cet angle), la marge (plan, §7, principe « boby ne revend jamais d'inférence » à réexaminer), les plafonds de dépense par client et la facturation. Question ajoutée pour le juriste et à chaque fournisseur concerné au moment de l'étude.

**Exigence produit associée (Bibi, 14 octobre 2026).** Connecter une IA, par abonnement ou par clé API, doit prendre **moins de 2 minutes** ; une fois connectée, **elle reste connectée** ; **aucun test n'est obligatoire** pour l'activer ; en cas de problème, la petite IA locale (spec 020) assiste l'utilisateur. Reprise dans `docs/spec/010-ajout-ia-universel.md`.

