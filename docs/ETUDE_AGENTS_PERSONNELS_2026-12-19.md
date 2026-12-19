# Étude — reproduire un système d'agents personnels « type Powlisher »

Date : 19 décembre 2026. Nature : étude documentaire et inventaire en lecture seule.
Aucun appel passé, aucun compte créé, aucune dépense, aucun code modifié.
Fiches détaillées, résultats négatifs et contradictions : `ETUDE_AGENTS_PERSONNELS_2026-12-19_ANNEXE.md`.

## 1. Synthèse

1. **La cible n'est que partiellement vérifiable.** Des posts publics de Powlisher parlent bien d'une « assistante IA orchestrée par Emilien » qui gère visa, immigration, QR code et trajet, et d'un Emilien hébergé sur un VPS PrivateAlps à Zurich. Aucun post indexé n'a été retrouvé sur l'appel à un hôtel, ArriveCan, FaceTime Audio, les OTP iMessage, ni sur Tailscale, Coolify, Codex ou Grok : cette partie reste la description de Bibi, non recoupée.
2. **Orchestrateur permanent, mémoire, délégation, plusieurs IA, pilotage iPhone, réseau privé : sur étagère.** Hermes Agent, OpenClaw, NanoClaw ou Claude Code avec Channels le font. Une grande part est déjà installée sur le MacBook Pro (Hermes) et codée dans boby.
3. **L'appel téléphonique réel par un agent existe et est documenté** (API d'appel sortant chez Vapi, Retell, ElevenLabs, Bland, Telnyx ; produits grand public Grok Bot et Gemini). Ordre de grandeur : 0,10 à 0,20 $ par minute tout compris.
4. **Mais il n'est pas clé en main depuis la France.** Les produits grand public sont limités aux États-Unis. Pour appeler en Europe il faut assembler une plateforme vocale et un numéro, avec dossier d'identité. Aucune preuve indépendante d'une négociation réussie avec un hôtel n'a été trouvée.
5. **L'agent de code ne parle jamais lui-même.** Il rédige une consigne, un moteur vocal distinct tient la conversation, puis l'agent relit la transcription.
6. **Formulaires : facile tant qu'il n'y a ni CAPTCHA, ni double authentification, ni passeport, ni paiement.** Sinon tous les outils rendent la main à un humain. United interdit par contrat les agents sur son site ; ArriveCAN est facultatif et ne dispense pas de la borne à l'aéroport ; TravelDoc n'est pas un formulaire.
7. **Computer use sur Mac : réel mais lent et à surveiller.** Presque tout ce que la cible ferait par clics a une voie scriptée plus fiable (base Messages pour les OTP, serveur MCP pour Xcode).
8. **Le vrai verrou est la sécurité, pas l'assemblage.** Un agent qui cumule SSH, trousseau, OTP et navigation web réunit les conditions d'une exfiltration par injection de prompt. Anthropic, OpenClaw et Hermes recommandent l'inverse de cette configuration.
9. **« Jarvis à plusieurs IA » : fait en texte, pas à la voix.** Aucun produit ne laisse choisir entre plusieurs IA de fournisseurs différents par mot d'activation.

## 2. Méthode et niveaux de preuve

Dix agents de recherche (neuf sur le web, un sur ce dépôt), 620 appels d'outils ; puis cinq vérificateurs chargés de réfuter 55 affirmations clés ; puis un inventaire en lecture seule du MacBook Pro.

Résultat de la contre-vérification : 35 affirmations confirmées, 14 corrigées en partie, 6 non revérifiables faute de budget de recherche, aucune réfutée. Les corrections sont intégrées dans ce document ; le détail est en annexe, section K.

| Code | Sens |
|---|---|
| **P** | Source primaire lue directement : README, LICENSE, CHANGELOG sur GitHub brut ; registres npm et PyPI ; documentation API d'Anthropic ; ou sortie de commande sur le Mac. |
| **E** | Page officielle de l'éditeur ou de l'autorité, vue seulement par l'extrait du moteur de recherche. |
| **T** | Source tierce : presse, blog, comparateur, souvent intéressé. |
| **?** | Sources contradictoires. |
| **∅** | Cherché, non trouvé. |

Limites à garder en tête :

- Le réseau de la session bloquait la plupart des sites d'éditeurs. Les prix et les textes réglementaires viennent donc d'extraits de recherche (E), pas de pages ouvertes.
- Le budget de recherche web était partagé entre agents et s'est épuisé en cours de route : certaines questions n'ont pas pu être creusées (voir l'annexe, rubriques « non trouvé »).
- Rien n'a été testé de bout en bout. « Existe » veut dire « documenté », pas « marche chez nous ».
- La partie juridique rapporte ce que disent les sources. Ce n'est pas un avis juridique.

## 3. Ce qui est vérifié du système cible

| Élément de la description | Constat | Preuve |
|---|---|---|
| Assistante IA « orchestrée par Emilien » : visa, immigration, QR code, météo, trajet jusqu'à l'hôtel | Post X retrouvé (voyage à Shanghai) | E |
| Emilien « sur son VPS @privatealps à Zurich » ; trois Mac mini comme labo ; agents multi-modèles | Rapporté par le résumé de posts X, sur deux passes ; texte exact non lu | E |
| Appel autonome à un hôtel (early check-in, parking, bagages) | Aucun post retrouvé | ∅ |
| ArriveCan, TravelDoc, cartes d'arrivée, check-in | Aucun post retrouvé | ∅ |
| FaceTime Audio, OTP iMessage, trousseau, SSH vers les Mac | Aucun post retrouvé | ∅ |
| Tailscale, Coolify, Mac dédié avec compte Apple séparé, environ 150 € par mois | Décrit dans l'article X de Mehdi Amrani du 13 décembre 2026 (« Comment confier sa vie à l'IA »), pas dans un post de Powlisher ; retrouvé par une passe sur deux | E |
| Claude Code, Codex, Grok Bots, Computer Use dans sa pile | Aucun post retrouvé | ∅ |
| « Grok Bots » | Produit réel (Grok Bot, lancé par xAI avec Cursor), qui téléphone ; voir 4.1. Le lien avec Powlisher n'est qu'un rapprochement de nom | T |

Conséquence : la façon dont l'agent de Powlisher passe ses appels (opérateur cloud, Grok Bot, FaceTime) n'est établie par aucune source trouvée. L'étude porte donc sur ce qui permet d'obtenir ces capacités, pas sur la copie d'un montage connu.

## 4. Les briques, par catégorie

### 4.1 Appels téléphoniques réels

**Constat central (P).** Dans tous les outils capables d'appeler un tiers, l'agent de code fournit une consigne, déclenche l'appel et lit le compte rendu. C'est un moteur vocal temps réel distinct qui parle. Le skill téléphonie de Hermes l'écrit : son propre STT/TTS n'est pas « a full duplex phone conversation engine ».

#### Produits grand public qui appellent à votre place

| Produit | Ce qu'il fait | Prix | Limite principale | Preuve |
|---|---|---|---|---|
| [Grok Bot](https://x.ai) (xAI, lancé avec Cursor) | Agent permanent sur ordinateur cloud, en bêta depuis le 11 août 2026. Appels sortants en service depuis début novembre 2026 : accord demandé avant l'appel, transcription en direct. Appel depuis son propre numéro annoncé le 4 décembre 2026 | Abonnement Grok ou Cursor payant (grilles contradictoires) | Appels réservés aux abonnés américains éligibles, vers des numéros américains. Aucune annonce officielle pour l'Europe | T |
| Gemini, « Call for me » / Tasks (Google) | Appelle un commerce via la pile Duplex ; se présente comme IA | Gratuit ou abonnement selon la source | Commerces américains seulement | T |
| [CallForMe](https://callforme.tel/), PlaceCall, DialMCP, ClawCall | Service branché en MCP : l'agent transmet une consigne, le service appelle et renvoie résultat et transcription | 0,10 $ par résultat (PlaceCall) à 1 $ par appel puis 0,40 $/min (CallForMe) | États-Unis, parfois Canada ; aucun ne couvre la France | P (PlaceCall), E |

Sur l'Europe, la seule mention trouvée (« sur la feuille de route ») vient d'une réponse du compte @grok sur X, c'est-à-dire du chatbot lui-même : ce n'est pas une documentation de xAI.

Témoignages vus par leur titre dans les résultats de recherche (E, non relus) : deux utilisateurs disent que leur Grok Bot a appelé un hôtel pour une arrivée anticipée ; un développeur dit avoir construit un assistant qui a appelé un hôtel à Barcelone à sa place. Aucun ne montre le résultat obtenu.

Incident à connaître (E, T ; non retrouvé par la seconde passe, qui a relevé un incident voisin : appels à des restaurants sans permission) : fin octobre 2026 au Japon, l'agent Pickle a appelé un hôtel sans confirmation de l'utilisateur et ne s'est pas présenté comme IA au second appel. Son PDG s'est excusé et a rendu obligatoires la confirmation avant appel et l'annonce « je suis une IA ».

#### Plateformes vocales gérées (appel sortant par API)

| Outil | Ce qu'il fait réellement | Prix | Ouvert | Limites connues | Preuve |
|---|---|---|---|---|---|
| [Vapi](https://vapi.ai) | Orchestration : relie STT, LLM et TTS tiers à un appel ; serveur MCP officiel avec `create_call` | 0,05 $/min de plateforme ; modèles et téléphonie en plus ; total rapporté 0,08 à 0,40 $/min | Non | Ne fournit pas de numéro sortant ; pannes 2026 (environ 19 500 appels échoués le 25 février) | P (MCP), E (prix) |
| [Retell AI](https://www.retellai.com) | Agent vocal à l'usage ; appel sortant par API ; touche DTMF pour les menus vocaux ; serveur MCP | À partir de 0,07 $/min ; exemples de l'éditeur entre 0,105 et 0,134 $/min tout compris | Non | Détection de répondeur limitée aux 3 premières minutes ; pannes rapportées ; silences et attente facturés | E |
| [ElevenLabs Agents](https://elevenlabs.io/agents) | Agent vocal sur les voix ElevenLabs ; sortant par numéro Twilio ou trunk SIP ; DTMF ; détection de répondeur | 0,08 $/min hors LLM ; l'opérateur facture à part | Non | Incidents téléphonie en 2026 ; LLM non inclus | E |
| [Bland AI](https://www.bland.ai) | Appels sortants en volume ; mode menu vocal ; serveur MCP hébergé | 0,14 $/min sans abonnement, ou 0,12 $/min + 299 $/mois | Non | Prix lus sur des blogs ; latence annoncée contestée | E (API), T (prix) |
| [Telnyx AI Assistants](https://telnyx.com) | Opérateur et agent vocal chez le même fournisseur | Environ 0,06 $/min selon des tiers | Non | Numéro français : pièce d'identité locale | E, T |
| [OpenAI, appels SIP](https://developers.openai.com/api/docs/guides/voice-sip) | Modèle voix-à-voix raccordé à votre trunk SIP ; sortant ouvert en novembre 2026 | 0,05 $/min d'audio actif, opérateur en plus | Non | Brique basse : ni numéro, ni agent, ni reprise sur échec | E |
| [Twilio ConversationRelay](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay) | Twilio gère l'appel et la voix, vous apportez le LLM | 0,07 $/min + voix | Non | Tout l'agent est à écrire | E |

À écarter pour un particulier : Synthflow (contrat annuel entreprise, E), Ultravox (racheté par Inworld le 1er octobre 2026, T).

Le français : aucun banc d'essai indépendant sur des appels téléphoniques en français n'a été trouvé (∅). Les comparatifs francophones placent les voix ElevenLabs devant les voix par défaut de Vapi et Retell (T).

#### Opérateurs (le transport)

| Opérateur | Prix relevés | Preuve |
|---|---|---|
| [Twilio](https://www.twilio.com/en-us/voice/pricing/fr) | États-Unis 0,014 $/min (recoupé indirectement). France : fixe 0,0187 $/min ; mobile 0,0404 $/min si le numéro appelant est d'origine EEE, 0,1603 $/min sinon. Numéro français environ 1,35 $/mois | E |
| [Telnyx](https://telnyx.com/pricing/voice-api) | Environ 0,007 $/min vers les États-Unis ; France non trouvé | E |
| Plivo, SignalWire, Vonage | Tarifs américains de 0,008 à 0,014 $/min ; France contradictoire ou non trouvée | E, T, ? |

Numéro français : dossier obligatoire. Chez Twilio, pièce d'identité et justificatif d'adresse en France pour un particulier ; les numéros mobiles français y sont interdits aux appels automatisés (E). Un compte d'essai Twilio n'appelle que des numéros vérifiés (E), ce qui suffit pour un premier test vers son propre téléphone.

#### Ponts entre un agent et le téléphone

| Outil | Appelle un tiers ? | Détail | Licence | Preuve |
|---|---|---|---|---|
| [Skill `telephony` de Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/skills/optional/productivity/productivity-telephony) | Oui | Achète un numéro Twilio, SMS, appel à sens unique ; délègue la conversation à Bland ou Vapi ; règle du skill : toujours confirmer avant d'appeler | MIT | P |
| [OpenClaw voice-call](https://docs.openclaw.ai/plugins/voice-call) | Oui | `initiate_call` avec numéro et mode conversation guidé par un brief ; Twilio, Telnyx ou Plivo | MIT (dépôt) | P |
| [AgentLine](https://agentline.cloud/) | Oui | 14 outils MCP dont `make_outbound_call` ; chaîne STT, LLM, TTS intégrée | MIT | P |
| Serveurs MCP de Vapi, Retell, Bland, ElevenLabs, Telnyx | Oui | Déclenchent l'appel d'un agent configuré sur la plateforme | Propriétaire | P (Vapi), E |
| [Serveur MCP Twilio](https://github.com/twilio-labs/mcp) | Déclenche seulement | Expose l'API REST ; aucun moteur de conversation ; dernière version juillet 2025 | MIT | P |
| CallMe, agentring, agent-hotline, agent-phone-call | Non | Appellent seulement le propriétaire de l'agent | MIT / Apache-2.0 | P |

Défauts documentés du plugin OpenClaw (tickets GitHub, E) : 2 à 3 secondes de latence au premier tour, audio haché, message d'accueil coupé, raccrochages.

#### Frameworks open source (si l'on veut héberger l'agent vocal)

| Outil | Ce qu'il fait | Licence, version | Limites | Preuve |
|---|---|---|---|---|
| [LiveKit Agents](https://github.com/livekit/agents) + LiveKit SIP | Agent participant d'une salle WebRTC ; exemple officiel d'appel sortant avec détection de répondeur | Apache-2.0 ; 1.9.6 du 18/12/2026 | Service SIP à héberger (Redis, IP publique, ports UDP) ; opérateur tiers obligatoire | P |
| [Pipecat](https://github.com/pipecat-ai/pipecat) | Pipeline STT, LLM, TTS ; exemples téléphonie ; navigateur de menus vocaux | BSD-2 ; 1.19.0 du 18/12/2026 | Serveur public à écrire ; avis de sécurité PYSEC-2026-2878 | P |
| [Dograh](https://github.com/dograh-hq/dograh) | Plateforme complète (interface, SDK d'appel sortant, MCP) sur un fork de Pipecat | BSD-2 ; 1.55.0 | Télémétrie activée, tunnel public et inscription ouverts par défaut | P |
| [Bolna](https://github.com/bolna-ai/bolna), [Fonoster](https://github.com/fonoster/fonoster) | Orchestration vocale ; téléphonie programmable | MIT | Bolna cherche des mainteneurs ; Fonoster en refonte déclarée | P |
| jambonz, TEN Framework, AVR | Téléphonie programmable ; framework Agora ; pont Asterisk | Ouverture partielle | Licence commerciale (jambonz), clauses restrictives (TEN), cœur fermé (AVR) | P, E |
| Vocode | Bibliothèque d'appels vocaux | MIT | Abandonné : dernière version stable le 17/06/2024 | P |

Aucun de ces outils ne donne accès au réseau téléphonique : il faut toujours un opérateur et un numéro (P). Faire tourner les modèles de parole soi-même demande un GPU de 16 à 24 Go, soit 500 à 800 $ par mois en location continue (P pour la mémoire, T pour le prix) : hors de proportion pour quelques appels par semaine.

Seule mesure externe trouvée (prépublication arXiv 2611.19118, 77 appels simulés de négociation en espagnol ; chiffres relus dans la source de l'article, P) : 2,6 à 3,1 secondes d'attente médiane avant la réponse utile et environ 13 % d'erreurs sur les montants dictés pour des pipelines Pipecat et LiveKit ; avec les réglages par défaut, l'agent se coupe à presque chaque « ok » et a parfois pris un acquiescement pour un accord. Le modèle voix-à-voix testé fait mieux sur les montants (environ 3 % d'erreurs) pour une latence voisine.

#### Appeler par le Mac (FaceTime, ligne de l'iPhone)

| Projet | Ce qu'il fait | État | Preuve |
|---|---|---|---|
| [callbot](https://github.com/sivelswhy/callbot) | Appels par la ligne cellulaire de l'iPhone (Continuité), BlackHole comme micro de FaceTime, modèles locaux | Bêta ; affirmations des auteurs seulement | P (README) |
| [facetime-bridge](https://github.com/kingbootoshi/facetime-bridge) et dérivés | Pilotent FaceTime Audio par l'Accessibilité ; conversation propriétaire vers agent | Un seul appelant autorisé ; l'appel à un tiers est hors du cadre documenté | P (README) |
| [ai-caller](https://github.com/lzsnolimit/ai-caller), agent-bluetooth | Le Mac ou une clé Bluetooth se fait passer pour un kit mains libres | Expérimental ; l'IA ne sait pas raccrocher seule | P (README) |

Ce chemin dépend de l'interface privée de FaceTime, qu'Apple peut changer, et d'un pilote audio virtuel (P). Aucun enregistrement, aucune vidéo, aucun témoignage indépendant d'une vraie conversation avec un tiers n'a été trouvé (∅).

### 4.2 Cadre légal (rapporté, non tranché)

| Sujet | Ce que disent les sources | Preuve |
|---|---|---|
| France, numéro affiché | Les numéros ordinaires en 01-05, 06-07 et 09 ne peuvent pas servir à un système automatisé d'appels ; des tranches dédiées existent. Une restriction sur la présentation d'un mobile depuis un accès fixe à Internet n'a été relevée que par une passe | E (fiche Arcep) |
| France, notion d'automate | Ne sont pas « automatisés » les appels émis un par un, sans parallélisation, sur commande explicite d'un humain pour chaque appel. Rien ne dit comment classer un agent qui décide seul d'appeler | E, ? |
| France, numéro français depuis l'étranger | Depuis le 1er janvier 2026, un numéro mobile français non authentifié est masqué sur un appel venant de l'étranger. La coupure d'un appel présentant un fixe non authentifié est cohérente avec la règle générale, sans avoir été lue textuellement | E |
| France, enregistrement | Article 226-1 du Code pénal pour un particulier ; obligation d'information CNIL pour un organisme. Cas d'un agent personnel via une plateforme tierce : non traité | E, ∅ |
| Union européenne | L'article 50(1) de l'AI Act (informer qu'on parle à une IA) s'applique depuis le 2 août 2026 ; le Digital Omnibus (règlement 2026/1744) ne l'a pas reporté. L'obligation pèse sur le fournisseur du système ; le cas du particulier qui assemble son agent n'est pas traité | E, ? |
| États-Unis | La FCC classe les voix IA comme voix « artificielles » (décision 24-17, février 2024) ; ce n'est pas une interdiction. Une ligne fixe d'entreprise n'est pas dans les catégories protégées ; un numéro cellulaire l'est | E, T |
| Canada | L'application des règles du CRTC à un agent vocal IA fait l'objet d'une consultation ouverte en juin 2026, sans décision trouvée | E |
| Plateformes | ElevenLabs exige l'annonce « vous parlez à une IA » ; Retell là où la loi l'exige ; OpenAI impose d'indiquer qu'une voix est générée | E (une passe) |
| United Airlines | Depuis le 11 novembre 2026, aucun « Automated Agent » sur le site ou l'application sans autorisation écrite préalable, hors indexation par les moteurs de recherche. Le contrat de transport range l'usage d'agents IA pour émettre, modifier ou gérer un billet parmi les pratiques interdites | E, T |
| ArriveCAN | Facultatif depuis le 1er octobre 2022. La Déclaration faite à l'avance, optionnelle, ne dispense pas du passage à la borne ou à la porte électronique à l'aéroport | E |
| TravelDoc | Logiciel de vérification documentaire vendu aux compagnies (ICTS Europe Systems), pas un formulaire officiel | E (une passe) |

Aucun cas de sanction d'un particulier pour un appel passé par son agent n'a été trouvé (∅).

### 4.3 Computer use et automatisation du Mac

| Outil | Ce qu'il fait réellement | Prix | Ouvert | Limites | Preuve |
|---|---|---|---|---|---|
| [Computer use, API Anthropic](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) | Le modèle renvoie des actions ; votre programme les exécute et renvoie des captures. Version `computer_toolset_20260801`, hors bêta | Tokens du modèle ; environ 4 500 tokens de surcoût par requête, 1 000 à 1 800 par capture | Non | Exécuteur macOS à écrire ; lent ; la doc demande VM dédiée, pas d'identifiants, confirmation humaine | P |
| [Claude Desktop / Cowork](https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork) | Pilote les applications du Mac ; mode arrière-plan depuis septembre 2026 | Inclus dans les abonnements | Non | Mac éveillé, application ouverte, pas de bac à sable | E, T |
| [Claude Code, computer use](https://code.claude.com/docs/en/computer-use) | Serveur MCP intégré sur Mac | Inclus | Non | macOS seulement ; session interactive ; navigateurs en lecture seule, terminaux en clic seul | E |
| [Codex, application de bureau](https://openai.com/index/codex-for-almost-everything/) | Pilote le Mac en arrière-plan ; option « Locked use » à activer pour agir Mac verrouillé | Inclus dans ChatGPT payant | Non | Ne pilote ni les terminaux ni les invites d'administrateur ; disponibilité en Europe contradictoire selon les sources | E, T, ? |
| [Cua Driver](https://github.com/trycua/cua), [Peekaboo](https://github.com/openclaw/Peekaboo), [macos-automator-mcp](https://github.com/steipete/macos-automator-mcp), [Microsoft HCU](https://microsoft.github.io/Hybrid-Computer-Use/) | Pilotes et serveurs MCP pour capture, Accessibilité, AppleScript | Gratuit | Oui (MIT pour l'essentiel) | Permissions Accessibilité et Enregistrement d'écran à donner dans une session graphique | P |

Cas précis de la cible :

- **OTP iMessage ou SMS.** Pas besoin de computer use : la CLI [imsg](https://github.com/steipete/imsg) et le plugin iMessage officiel de Claude Code lisent la base `~/Library/Messages/chat.db` (P). Il faut l'Accès complet au disque, qui ouvre tout le disque au processus. Aucun des deux ne documente le cas OTP : c'est une déduction.
- **Trousseau.** La commande `security` marche en local et échoue souvent en SSH faute de session graphique (E, forums Apple).
- **Xcode.** [MobileBuildMCP](https://github.com/getsentry/XcodeBuildMCP), ex-XcodeBuildMCP, donne build, test et débogage sans clics (P) ; Xcode 26.3 intègre des agents (E).
- **FaceTime.** Lancer un appel par script est possible ; faire converser un agent dedans relève des projets expérimentaux du 4.1.
- **Mac sans surveillance.** Les permissions macOS ne se donnent pas en SSH ; la connexion automatique est incompatible avec FileVault (T).

Fiabilité : tests publiés au printemps 2026, environ une tâche multi-étapes sur deux réussie proprement (T). Les scores OSWorld se contredisent d'un classement à l'autre (?).

### 4.4 Navigateur et formulaires

| Outil | Ce qu'il fait réellement | Prix | Ouvert | Limites | Preuve |
|---|---|---|---|---|---|
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) et Playwright CLI | Navigateur piloté par arbre d'accessibilité ; profil persistant ou Chrome déjà connecté ; envoi de fichiers | Gratuit | Apache-2.0 | « Not a security boundary » ; pas de résolution de CAPTCHA | P |
| [browser-use](https://github.com/browser-use/browser-use) | Agent navigateur Python ; cloud avec résolution de CAPTCHA | Bibliothèque gratuite ; cloud 0,06 $/h de navigateur | MIT (bibliothèque) | Secrets lisibles par le code du modèle ; API instable | P, E |
| [Stagehand](https://github.com/browserbase/stagehand) + Browserbase | Primitives act, observe, extract ; navigateur cloud | Gratuit ; Browserbase dès 20 $/mois | MIT (Stagehand) | CAPTCHA et identité vérifiée sur offres payantes | P, E |
| [Skyvern](https://github.com/Skyvern-AI/skyvern) | Formulaires par LLM et vision ; 2FA par TOTP, e-mail, SMS | Cloud dès 29 $/mois ; 0,03 $ par action | AGPL-3.0 | Anti-bot et CAPTCHA seulement dans le cloud | P, E |
| [Claude in Chrome](https://claude.com/resources/articles/claude-in-chrome-generally-available) | Agit dans le Chrome connecté de l'utilisateur | Abonnements payants | Non | S'arrête sur CAPTCHA ; saisie de pièce d'identité et de carte bloquée selon des guides tiers | E, T, ? |
| [Amazon Nova Act](https://aws.amazon.com/nova/act/) | Flux `act()` mêlés à du code | 4,75 $ par heure d'agent | SDK Apache-2.0 | CAPTCHA : prise de main humaine | P, E |
| [checkin-pilot](https://github.com/JskifterJ/checkin-pilot), airplane-checkin-skill | Enregistrement de vol par agent (Claude Code ; Hermes) | Gratuit | MIT | v0.1 ; rendent la main sur CAPTCHA, 2FA, passeport, paiement ; une seule compagnie vérifiée pour le skill Hermes | P |

Ce qui bloque, preuves à l'appui : les CAPTCHA (les outils sans résolveur rendent la main, P) ; les passkeys (geste physique requis, T) ; le paiement (Anthropic demande une confirmation humaine, P) ; les démarches uniquement mobiles (les agents de navigateur n'y accèdent pas, P). ChatGPT agent et le navigateur Atlas ont été retirés à l'été 2026 au profit de ChatGPT Work (T).

### 4.5 Orchestrateur permanent et mémoire

| Outil | Ce qu'il fait réellement | Prix | Ouvert | Limites | Preuve |
|---|---|---|---|---|---|
| [Hermes Agent](https://hermes-agent.nousresearch.com/) | Passerelle de messagerie, planificateur cron, sous-agents, mémoire, six backends de terminal dont SSH | Gratuit + inférence | MIT | Le modèle n'est pas une frontière de sécurité ; backend local par défaut | P |
| [OpenClaw](https://openclaw.ai) | Passerelle vers une vingtaine de messageries, planificateur, mémoire en fichiers, plugin d'appels, nœuds Mac | Gratuit + inférence | MIT | Outils sur l'hôte par défaut ; incidents 2026 (faille d'exécution à distance, extensions malveillantes, instances exposées) | P, T |
| [Claude Code](https://code.claude.com/docs/en/overview) avec Channels | Session pilotée par Telegram, Discord ou iMessage ; Remote Control ; tâches planifiées | Abonnement ou API | Non | Channels en aperçu ; Remote Control et planification coupés si une clé API est définie ; session à maintenir ouverte | P |
| [NanoClaw](https://nanoclaw.dev) | Un conteneur par agent ; passerelle d'identifiants | Gratuit + inférence | MIT | Aucune revue indépendante | P |
| [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) | Orchestrateur hébergé chez Anthropic, sessions longues, planification | Tokens + 0,08 $ par heure de session active | Non | Bêta ; un niveau de délégation ; ni téléphonie ni Mac | P |
| Mémoire : Mem0, Graphiti, Letta, MemMachine | Extraction et recherche de souvenirs | Gratuit en auto-hébergement | Apache-2.0 | Performances auto-déclarées ; un service de plus à opérer | P |

Prix API Anthropic lus le 19 décembre 2026 (P), par million de tokens en entrée / sortie : Opus 5.5 4 $ / 20 $ ; Sonnet 5.5 2 $ / 10 $ ; Haiku 5.5 0,10 $ / 0,50 $ jusqu'à 100 000 tokens de prompt, 0,50 $ / 2,50 $ au-delà.

Risque de dépendance (T) : les règles d'Anthropic sur l'usage d'un abonnement par un agent automatisé ou un outil tiers ont changé plusieurs fois en 2026. Aucune mesure du coût réel d'un orchestrateur personnel permanent n'a été trouvée (∅).

### 4.6 Plusieurs IA et interface « Jarvis »

| Sujet | Constat | Preuve |
|---|---|---|
| Appeler Codex depuis Claude Code | Plugin officiel [codex-plugin-cc](https://github.com/openai/codex-plugin-cc), Apache-2.0 | P |
| Demander l'avis d'autres modèles | [PAL MCP](https://github.com/BeehiveInnovations/pal-mcp-server) (outil de consensus), passerelles OpenRouter et LiteLLM | P, T |
| llm-council de Karpathy | Prototype non maintenu, sans licence | P |
| Mélanger des modèles est-il meilleur ? | Pas automatiquement : Self-MoA rapporte qu'agréger plusieurs sorties du meilleur modèle bat le mélange. Étude Google/MIT : gain sur tâches parallélisables, perte sur tâches séquentielles. Anthropic : environ 15 fois plus de tokens qu'un chat | P, T |
| LiteLLM | Compromission de sa chaîne de publication en mars 2026 (versions 1.82.7 et 1.82.8) ; une seconde en octobre, rapportée par une seule passe | P, T |
| Voix avec Claude | Aucune API voix chez Anthropic : il faut une chaîne reconnaissance, Claude, synthèse | P |
| Choisir son IA à la voix | Seul mécanisme vérifié : Home Assistant, deux mots d'activation par satellite reliés à deux assistants | P |
| Produit « plusieurs IA au mot d'activation » | Non trouvé | ∅ |
| Mot « Hey Jarvis » | Modèle fourni par openWakeWord, anglais seulement, licence non commerciale | P |

### 4.7 Infrastructure et sécurité

| Brique | Constat | Preuve |
|---|---|---|
| [PrivateAlps](https://privatealps.net/en) | VPS ordinaire au positionnement « offshore » ; à partir de 12,90 € par mois, prix incohérents selon les pages ; promesses de confidentialité non auditées | E, T, ? |
| Hetzner, OVH | Environ 4,5 à 6,5 € par mois pour 2 vCPU et 4 Go ; deux hausses Hetzner en 2026 | T |
| [Tailscale](https://tailscale.com/pricing) | Offre personnelle gratuite ; 8 $ par utilisateur et par mois ensuite. Client ouvert, serveur de contrôle fermé | P (licence), E (prix) |
| [Coolify](https://coolify.io) | PaaS auto-hébergé, Apache-2.0. Plusieurs failles critiques en 2026 ; un jeton d'écriture équivaut à root sur les serveurs gérés | P, T |
| Pilotage iPhone | Remote Control de Claude Code, bot Telegram, ou terminal Blink avec mosh et tmux | P |
| Mac hôte permanent | Session graphique nécessaire ; connexion automatique contre FileVault | T |

Sécurité, le point dur :

- **Les trois conditions de l'exfiltration.** Accès à des données privées, exposition à du contenu non fiable, canal de sortie : un agent avec trousseau, OTP et navigateur les réunit (T, Simon Willison).
- **Les éditeurs le disent eux-mêmes.** Anthropic : VM dédiée, pas d'identifiants, confirmation humaine (P). OpenClaw : supposer que l'injection de prompt peut manipuler l'agent ; utilisateur macOS et identifiant Apple dédiés (P). Hermes : la seule frontière est le système d'exploitation (P).
- **Le bac à sable de Claude Code ne couvre que l'outil Bash** (P).
- **Incidents réels.** Extensions malveillantes sur la place de marché d'OpenClaw, visant clés API et identifiants SSH ; instances exposées par dizaines de milliers (T, chiffres divergents).

## 5. Évaluation

**Facile aujourd'hui**

- Orchestrateur permanent piloté par Telegram, avec tâches planifiées et mémoire sur fichiers.
- Plusieurs IA disponibles et délégation entre elles.
- Réseau privé entre VPS, Mac et iPhone.
- Formulaires simples sans connexion ; build et test Xcode ; lecture de messages.

**Faisable, avec assemblage et démarches**

- Un appel sortant en français vers un commerce : plateforme vocale, numéro avec dossier d'identité, consigne, accord avant appel, annonce IA, relecture de la transcription.
- Formulaires avec connexion : profil de navigateur dédié sur le Mac, humain pour CAPTCHA, code et paiement.
- Computer use supervisé sur un Mac éveillé.

**Difficile ou non prouvé**

- Une négociation téléphonique fiable (latence, erreurs sur les montants, coupures).
- Le canal FaceTime Audio ou ligne iPhone vers un tiers.
- Le Mac entièrement sans surveillance (permissions, trousseau en SSH, FileVault).
- L'enregistrement de vol avec données de passeport, et les compagnies qui l'interdisent.
- La sûreté d'un agent qui détient identifiants et OTP tout en lisant le web.
- La proactivité sans supervision : l'incident Pickle montre le mode d'échec.

**Combinaison réaliste sans tout réinventer** : oui pour l'essentiel, sauf la téléphonie hors États-Unis, qui demande un assemblage, et la sécurité, qui demande de renoncer à une partie de l'autonomie annoncée.

## 6. Architecture minimale (briques, sans code)

1. **Cerveau.** Un orchestrateur avec passerelle de messagerie, planificateur et mémoire : Hermes Agent (déjà en service sur le Mac) ou boby. Hébergé sur une machine allumée en permanence.
2. **Plusieurs IA.** Un modèle principal, des replis d'autres fournisseurs, un avis croisé réservé aux décisions qui le justifient.
3. **Téléphone.** Une plateforme vocale gérée sans abonnement obligatoire, un numéro importé d'un opérateur, et le déclenchement par un skill ou un serveur MCP. Trois garde-fous non négociables : accord humain avant chaque appel, annonce « je suis une IA », transcription relue.
4. **Formulaires.** Playwright sur le Mac avec un profil dédié ; l'humain reprend la main sur CAPTCHA, code, passeport et paiement.
5. **Mac.** Voies scriptées d'abord (base Messages, MCP Xcode, AppleScript) ; computer use en dernier recours et sous surveillance.
6. **Réseau.** Tailscale entre VPS, Mac et iPhone ; aucun panneau exposé à Internet.
7. **Secrets.** Un coffre dédié à l'agent, jamais le trousseau personnel ; un compte Apple et un utilisateur macOS dédiés si l'agent lit les messages.
8. **Pilotage.** Telegram ou Remote Control depuis l'iPhone, avec validation des actions à effet de bord.

## 7. État des lieux

### MacBook Pro (relevé le 19 décembre 2026, lecture seule)

Machine : MacBook Pro M5 Pro, 18 cœurs, 64 Go, macOS 27.3.

| Brique | Constat |
|---|---|
| Orchestrateur | Hermes Agent 1.0.7 (1.0.5 au premier relevé) : passerelle active, Telegram connecté, quatre profils, deux tâches planifiées, fichiers de mémoire |
| Plusieurs IA | Hermes sur Claude Opus 5.5, replis GPT-6.2 et Grok 4.7, mélange de modèles activé. En ligne de commande : Claude Code 2.1.353, Codex, Grok 1.0.13, cursor-agent, Kimi 1.44.0, Antigravity 1.6.1 |
| Compétences Hermes installées | iMessage, computer use macOS, Notes, Rappels ; délégation vers Claude Code, Codex, Grok, OpenCode ; débat multi-IA |
| Téléphonie | Compétence `telephony` de Hermes installée le 19 décembre au soir ; aucun fournisseur configuré. Outil local d'appel en français (`telephonie-fr/scripts/appel_fr.py` : langue, annonce IA, mode essai) vérifié en mode essai seulement ; Hermes le liste comme compétence locale `telephonie-fr`. Application Grok Bot 1.3.0 présente (identifiant `com.anysphere.sand`, cohérent avec le lancement commun xAI et Cursor). Aucune bibliothèque vocale ou téléphonique locale. Aucun pilote audio virtuel de type BlackHole |
| Timon | Timon 0.1.17, orchestrateur d'agents (moteur AGPL-3.0, kit de plugins MIT). Agent principal Oslo sur Claude ; spécialistes Codex, Gemini et, depuis le 19 décembre au soir, Grok, tous en lecture seule. Moteurs Hermes et Kimi détectés sans agent. Objectifs renseignés, deux règles globales (accord avant toute action à effet de bord ; annonce IA au téléphone). Mode serveur sans écran et dictée vocale locale documentés, non activés |
| Computer use | Service Codex Computer Use en cours d'exécution ; KimiCU ; Claude de bureau avec pont Chrome actif |
| Navigateur | Navigateur activé dans Hermes ; Chromium de Playwright présent |
| Réseau | Tailscale actif ; iPhone sur le réseau. Le VPS de boby est hors ligne sur Tailscale depuis 31 jours |
| Pont SSH | La connexion à distance du Mac n'écoute pas. Backend de terminal de Hermes : local |
| Xcode | Absent (outils en ligne de commande seulement) |
| Divers | `tmux` absent ; la commande `tailscale` du PATH plante, le binaire de l'application fonctionne ; démon Docker arrêté ; mode vocal de Hermes sur « off » ; deux versions de Codex installées, la plus ancienne en tête ; Gemini CLI 0.45.0, alors que Gemini CLI est réservé aux licences d'entreprise depuis juin 2026 |
| Sécurité | Un service de démonstration est publié sur Internet par Tailscale Funnel ; Codex en `danger-full-access` ; l'agent BIBI de Munder Difflin en `bypassPermissions` ; FileVault désactivé |

Non lu, par refus de la machine : `~/.ssh` (hôtes et clés) et `~/.claude.json` (connecteurs de Claude Code).

### boby (lecture du dépôt, HEAD a9d8c1e)

| Brique de la cible | État dans le code |
|---|---|
| Orchestrateur permanent, routines, daemon d'autonomie | Présent ; `routines.enabled` et `autonomy.daemon.enabled` fermés par défaut ; scanners orientés exploitation technique |
| Mémoire | Présent (V1 par projet, V2 par recherche plein texte) ; pas de recherche vectorielle |
| Délégation | Présent, centré sur le code, les sites et les documents |
| Plusieurs IA | Présent : Claude, Codex, Gemini, Kimi, OpenCode, DeepSeek, Grok, GLM ; débat, consensus, tour anonymisé |
| Appels téléphoniques | Absent |
| Formulaires web | Partiel : navigateur bridé, qui refuse mot de passe, OTP, carte, et n'a pas de session connectée |
| Pont SSH vers un Mac | Absent |
| Computer use macOS | Absent |
| Pilotage iPhone | Présent : Telegram, Web Push, PWA |
| Interface vocale | Partiel : dictée seulement |
| Validation humaine | Présent : confirmations signées, file « À valider », kill-switch ; plusieurs portes fermées par défaut |

Point d'extension existant : boby accepte des serveurs MCP distants ajoutés par l'utilisateur, et tout outil MCP externe passe par une confirmation humaine. C'est la voie naturelle pour brancher un fournisseur de téléphonie. La compatibilité d'un fournisseur donné n'a pas été vérifiée.

Signalé, non modifié : la carte ElevenLabs du catalogue n'a pas d'adaptateur ; le CDC compte 14 cartes sans adaptateur là où le code en montre 17 ; le CDC parle de niveaux L0 à L3 là où `policy/types.ts` définit L0 à L4.

## 8. Prochaine expérience décisive

- **Objectif exact.** Depuis l'iPhone, demander à l'agent d'appeler un commerce en français, valider l'appel, et recevoir un compte rendu exact.
- **Premier nœud non résolu.** La qualité d'un appel en français de bout en bout. Tout le reste est de l'assemblage.
- **Test de falsification le moins coûteux.** Un compte d'essai chez un opérateur, qui n'appelle que des numéros vérifiés, et un agent vocal sur une plateforme à l'usage. Trois appels vers son propre téléphone, en jouant l'hôtel : arrivée anticipée, parking, bagages.
- **Critères.** L'agent se présente comme IA ; aucune erreur sur une heure ou un prix ; pas de coupure sur un simple « d'accord » ; compte rendu fidèle à l'enregistrement.
- **Règle de décision.** Deux scénarios ratés sur trois : abandonner l'appel autonome et garder l'agent pour préparer l'appel que Bibi passe lui-même. Trois réussis : passer au numéro avec dossier d'identité et à un vrai commerce.

Cette expérience crée des comptes et peut coûter quelques euros : elle demande l'accord de Bibi.
