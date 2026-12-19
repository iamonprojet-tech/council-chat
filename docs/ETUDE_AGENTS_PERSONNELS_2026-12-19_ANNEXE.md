# Annexe — fiches détaillées de l'étude du 19 décembre 2026

Annexe de `ETUDE_AGENTS_PERSONNELS_2026-12-19.md`. Contenu produit par dix agents de recherche, restitué tel quel : fiches par outil, constats, recherches sans résultat et contradictions entre sources. Statuts des constats : **prouvé** = source primaire ou officielle ; **rapporté** = éditeur ou source tierce ; **incertain** = sources contradictoires. Les pages d'éditeurs n'ont en général été vues que par l'extrait du moteur de recherche : le type de chaque source est indiqué. Rien n'a été testé.


## A. Plateformes vocales gérées


### Vapi

Lien : <https://vapi.ai>

**Ce qu'il fait réellement.** Couche d'orchestration hébergée : elle relie un STT, un LLM et un TTS de fournisseurs tiers (au choix, ou avec vos propres clés) à un appel téléphonique. Appel sortant par API (create call) ou via le serveur MCP officiel, dont l'outil create_call lance un appel immédiat ou planifié. Vapi ne fournit pas de numéro sortant : ses numéros gratuits sont à indicatif US et entrants uniquement ; il faut importer un numéro Twilio, Telnyx, Vonage/DIDWW ou un trunk SIP (provider byo-sip-trunk). Détection de répondeur configurable (fournisseurs Off/Vapi/Google/OpenAI/Twilio, désactivée par défaut), envoi de DTMF natif, keypadInputPlan pour recevoir des touches. Webhooks/transcriptions : non vérifié dans cette session.

**Prix.** Tarif plateforme officiel : 0,05 $/min d'hébergement Vapi, prépayé sans engagement ; plan Core 29 $/mois (10 appels simultanés, 4 en gratuit) ; ligne de concurrence supplémentaire 10 $/ligne/mois. STT, LLM et TTS facturés en plus au prix fournisseur. Coût total rapporté par des blogs tiers : 0,08-0,13 $/min avec les fournisseurs par défaut (estimateur Vapi cité par un blog) jusqu'à 0,15-0,40 $/min selon LLM et voix. Calcul indicatif pour un appel vers la France : ajouter la téléphonie Twilio, 0,0187 $/min vers un fixe et 0,0404 $/min vers un mobile avec un numéro appelant EEE (0,1603 $/min vers mobile Orange avec un appelant hors EEE).

**Open source.** Non (plateforme propriétaire). Le serveur MCP est publié sur GitHub/npm, sans licence indiquée dans le README ni dans le registre npm.

**Limites connues.**

- Le prix affiché (0,05 $/min) ne couvre que l'orchestration ; un blog tiers indique que ce frais porte sur toute la durée de l'appel, silences compris.
- Pas de numéro sortant fourni : numéros gratuits US et entrants seulement (doc officielle).
- Incidents 2026 documentés sur la page de statut : environ 19 527 appels échoués le 25 février (canal Daily), panne plateforme US le 21 mai (4 h 07 selon le RCA de Vapi), échec des appels SIP sortants le 2 octobre (environ 21 min selon un agrégateur).
- Fil du forum de support : appels sortants qui se connectent sans que l'agent parle.
- Support du français : dépend des fournisseurs STT/TTS choisis ; non confirmé par une doc Vapi dans cette session.

**Preuves d'usage.** Le volume d'appels touchés par l'incident du 25 février 2026 (environ 19 527, chiffre du rapport d'incident de Vapi) atteste d'un trafic de production. Paquet npm @vapi-ai/mcp-server 0.5.1 publié le 2026-12-15 (maintenance active).

**Sources.**

- <https://vapi.ai/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://docs.vapi.ai/free-telephony> — doc officielle (via extrait de recherche)
- <https://docs.vapi.ai/calls/troubleshoot-call-connection-errors> — doc officielle (via extrait de recherche)
- <https://docs.vapi.ai/calls/voicemail-detection> — doc officielle (via extrait de recherche)
- <https://vapi.ai/blog/vapi-now-supports-sending-native-dtmf> — blog de l'éditeur (via extrait de recherche)
- <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> — README GitHub lu directement
- <https://registry.npmjs.org/@vapi-ai/mcp-server> — registre npm lu directement
- <https://status.vapi.ai/incidents/2026-03/2026-05> — page de statut officielle (via extrait de recherche)
- <https://bestbots.com/vapi-pricing> — blog tiers


### Retell AI

Lien : <https://www.retellai.com>

**Ce qu'il fait réellement.** Plateforme hébergée d'agents vocaux avec facturation à l'usage. Appel sortant par l'API create-phone-call (v2) avec from_number (numéro Retell ou importé) et to_number en E.164. Téléphonie propre possible : import de numéro d'un opérateur/trunk SIP, endpoint register-phone-call, en-têtes SIP personnalisés. Outil Press Digit pour naviguer dans les serveurs vocaux en sortant (délai de détection de pause réglable 0-5000 ms, 1000 ms par défaut). Détection répondeur/SVI au niveau agent. Appel d'outils MCP pendant l'appel (nœud MCP). Serveur MCP officiel pour piloter le compte depuis Claude Code, Codex ou Cursor.

**Prix.** Selon les pages de l'éditeur (datées octobre-novembre 2026) : paiement à l'usage à partir de 0,07 $/min, sans frais de plateforme ni minimum ; infrastructure vocale 0,055 $/min ; voix plateforme 0,015 $/min (ElevenLabs 0,040-0,10 $/min selon des blogs) ; LLM de moins d'un cent à 0,32 $/min selon le modèle ; téléphonie 0,015 $/min sur un numéro Retell US, 0 $ côté Retell si vous apportez votre opérateur SIP ; numéro 2 $/mois ; 20 appels simultanés inclus, 8 $/mois par appel simultané en plus ; 10 $ de crédits offerts. Exemple chiffré par l'éditeur : un appel GPT 5.1 revient à 0,125 $/min tout compris. Fourchette tierce : 0,07-0,31 $/min.

**Open source.** Non (plateforme propriétaire). SDK retell-sdk sous licence Apache-2.0.

**Limites connues.**

- Détection de répondeur limitée aux 3 premières minutes de l'appel, fenêtre non configurable (doc officielle).
- Incidents 2026 rapportés par des agrégateurs : panne speech-to-speech du 24 octobre (15 h 05), perturbation des appels le 16 novembre, pertes de paquets vers des serveurs majoritairement européens les 4-5 décembre, environ 10 % d'appels sans audio les 16-17 septembre.
- Un blog concurrent compte plus de 31 pannes en 11-12 mois (chiffre partisan, non recoupé).
- Fil du forum communautaire : panne de production avec solde remis à zéro et absence de réponse du support.
- Français : la liste officielle des langues n'a pas pu être lue ; des blogs classent la voix intégrée de Retell en dessous d'ElevenLabs en français.
- Le tarif téléphonie cité (0,015 $/min) vaut pour un numéro US ; disponibilité de numéros français chez Retell non trouvée.

**Preuves d'usage.** SDK retell-sdk 6.2.30 publié le 2026-12-18 sur npm et PyPI (rythme de publication soutenu). Historique d'incidents suivi par plusieurs agrégateurs, ce qui implique un trafic réel. Pas d'étude de cas indépendante lue dans cette session.

**Sources.**

- <https://docs.retellai.com/api-references/create-phone-call> — référence API officielle (via extrait de recherche)
- <https://docs.retellai.com/build/single-multi-prompt/press-digit> — doc officielle (via extrait de recherche)
- <https://docs.retellai.com/build/handle-voicemail> — doc officielle (via extrait de recherche)
- <https://docs.retellai.com/get-started/mcp-server> — doc officielle (via extrait de recherche)
- <https://docs.retellai.com/build/single-multi-prompt/mcp> — doc officielle (via extrait de recherche)
- <https://www.retellai.com/learn/how-usage-based-pricing-works-for-ai-voice-agent-platforms> — pages de l'éditeur (via extrait de recherche)
- <https://pypi.org/pypi/retell-sdk/json> — registre PyPI lu directement
- <https://pingoru.io/providers/retell-ai/outage-history> — agrégateur de statut tiers


### Bland AI

Lien : <https://www.bland.ai>

**Ce qu'il fait réellement.** Plateforme hébergée orientée appels sortants en volume, facturée à la minute connectée. API Send Call (POST /v1/calls) avec paramètres dédiés : voicemail_action (hangup, leave_message, leave_message_and_sms, ignore) et ivr_mode (booléen à activer quand le numéro appelé répond par un menu vocal ; il neutralise la gestion de répondeur). Téléphonie propre : trunks SIP, portage de numéros, ou connexion de son compte Twilio par API. Serveur MCP hébergé avec un outil par page de la référence API (dont send_call).

**Prix.** Selon des blogs tiers concordants (page tarifaire officielle non lue) : plan Start 0,14 $/min connectée sans abonnement ; plan Build 0,12 $/min plus 299 $/mois (50 appels simultanés, 2 000 appels/jour) ; Enterprise sur devis. Ces plans auraient remplacé l'ancien tarif unique de 0,09 $/min en décembre 2025. Transferts facturés à part (environ 0,05 $/min sur Start). Téléphonie généralement facturée séparément.

**Open source.** Non (plateforme propriétaire).

**Limites connues.**

- Un blog tiers rapporte 0,015 $ par tentative d'appel sortant, décroché ou non ; non vérifié sur la page officielle, attribution exacte non établie.
- Latence : Bland annonce moins de 400 ms (docs) et moins de 200 ms (site) ; des tests cités par des revues donnent environ 800 ms, voire 700-1 500 ms, mais plusieurs de ces revues viennent de concurrents.
- Français : Bland annonce plus de 40 langues ; aucune source lue ne confirme la qualité ni les voix en français.
- Existence du plan Scale (0,11 $/min + 499 $/mois) contestée entre sources.
- Aucune preuve indépendante de production lue dans cette session.

**Preuves d'usage.** Non établi dans cette session : seules des revues tierces (souvent de concurrents) et la documentation de l'éditeur ont été trouvées.

**Sources.**

- <https://docs.bland.ai/api-v1/post/calls> — référence API officielle (via extrait de recherche)
- <https://docs.bland.ai/platform/agent-call-recipes> — doc officielle (via extrait de recherche)
- <https://docs.bland.ai/integrations/mcp/overview> — doc officielle (via extrait de recherche)
- <https://www.lindy.ai/blog/bland-ai-pricing> — blog tiers
- <https://www.retellai.com/blog/bland-ai-reviews> — blog d'un concurrent


### ElevenLabs Agents (ElevenAgents, ex Conversational AI)

Lien : <https://elevenlabs.io/agents>

**Ce qu'il fait réellement.** Plateforme hébergée d'agents vocaux adossée aux voix ElevenLabs, avec LLM au choix. Appels sortants via un numéro Twilio connecté ou un trunk SIP (signalisation TCP 5060 ou TLS 5061, audio G.711/G.722, authentification Digest recommandée). Outils système : détection de répondeur (l'agent reconnaît l'annonce, joue un message configuré et raccroche) et play keypad touch tone (envoi de 0-9, *, #, pauses w/W ; fonctionne en Twilio et en SIP ; option DTMF hors bande RFC 4733 pour le SIP). Depuis le 7 septembre 2026 : option twilio_machine_detection sur les appels sortants et événement webhook answering_machine_detection. Appels par lot. Serveur MCP hébergé officiel.

**Prix.** Page tarifaire officielle : 0,08 $/min d'appel au-delà du quota du plan ; 0,16 $/min pour les appels en dépassement de la limite de concurrence ; LLM facturé séparément selon le modèle (déduit des crédits) ; pas de frais de téléphonie ElevenLabs, l'opérateur connecté (Twilio ou trunk SIP) facture directement. Plans de 0 à 990 $/mois selon des blogs. Calcul indicatif vers la France : 0,08 $ + LLM (non chiffré dans les sources) + Twilio 0,0187 $/min (fixe) ou 0,0404 $/min (mobile, appelant EEE).

**Open source.** Non (plateforme propriétaire). SDK Python sous licence MIT ; le dépôt du serveur MCP local est déclaré obsolète et non maintenu.

**Limites connues.**

- Le LLM n'est pas inclus dans les 0,08 $/min (page tarifaire officielle).
- Incidents 2026 sur la page de statut : 29 septembre (latence, échecs de conversations Agents), 8 octobre (échecs d'appels Agents en SIP), 18-19 novembre (appels téléphoniques entrants Twilio/SIP en échec ; le sortant restait opérationnel).
- Le verdict de détection répondeur Twilio sert au reporting et ne pilote pas la conversation (blog de l'éditeur).
- Deux extraits de la page tarifaire divergent sur les frais par message texte et sur le mode de facturation (minutes ou crédits partagés).
- Facturation des silences : non trouvée.

**Preuves d'usage.** Incidents de téléphonie détaillés sur status.elevenlabs.io (trafic réel Twilio/SIP). SDK elevenlabs 2.85.0 publié le 2026-12-17. Observation de session : le connecteur ElevenLabs disponible dans cet environnement liste des outils nommés agents_outbound_call, agents_submit_batch_call, agents_update_voicemail_detection_tool et agents_update_keypad_tone_tool (non appelés).

**Sources.**

- <https://elevenlabs.io/pricing/agents> — page tarifaire officielle (via extrait de recherche)
- <https://elevenlabs.io/docs/eleven-agents/phone-numbers/sip-trunking> — doc officielle (via extrait de recherche)
- <https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/play-keypad-touch-tone> — doc officielle (via extrait de recherche)
- <https://elevenlabs.io/docs/changelog/2026/9/7> — changelog officiel (via extrait de recherche)
- <https://raw.githubusercontent.com/elevenlabs/elevenlabs-mcp/main/README.md> — README GitHub lu directement
- <https://status.elevenlabs.io/incidents/01M7QMQH05JXV3SKSM1H6PJZD2> — page de statut officielle (via extrait de recherche)
- <https://pypi.org/pypi/elevenlabs/json> — registre PyPI lu directement


### Synthflow

Lien : <https://synthflow.ai>

**Ce qu'il fait réellement.** Plateforme no-code d'agents vocaux, désormais vendue comme produit entreprise : contrat annuel dimensionné sur le volume d'appels, la concurrence, l'architecture téléphonique et les intégrations. Capacités d'appel sortant, DTMF, répondeur et MCP : non vérifiées dans cette session.

**Prix.** Page tarifaire officielle : pas de plan gratuit, pas d'essai en libre-service, pas de prix public à la minute ; usage LLM inclus dans l'accord annuel. Des tiers situent l'entrée à environ 30 000 $/an. D'anciens chiffres (0,08-0,09 $/min à l'usage) circulent encore, y compris sur une page plus ancienne de Synthflow.

**Open source.** Non.

**Limites connues.**

- Inadapté à un particulier : accès uniquement par contrat annuel entreprise (page tarifaire officielle).
- Chiffres à la minute des blogs probablement périmés.
- Numéros français et trunk SIP propre : aucune source trouvée.

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://synthflow.ai/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://pxlpeak.com/blog/ai-tools/synthflow-pricing-guide> — blog tiers
- <https://www.11x.ai/guides/synthflow-pricing> — blog tiers


### OpenAI Live API (gpt-live) et Realtime API (gpt-realtime) en SIP

Lien : <https://developers.openai.com/api/docs/guides/voice-sip>

**Ce qu'il fait réellement.** Brique bas niveau, pas une plateforme d'agents : modèle voix-à-voix raccordé directement à votre trunk SIP. Entrant : le trunk pointe vers sip:$PROJECT_ID@sip.api.openai.com;transport=tls, un webhook reçoit l'appel et votre serveur l'accepte. Sortant : disponible pour toutes les organisations via la Live API (POST /v1/live/sessions avec transport de type sip), et non via l'endpoint d'appel de la Realtime API ; destination en E.164 uniquement, trunk en TLS avec SRTP ; limites de 3 minutes de sonnerie et 2 heures de communication. Pas de numéro fourni, pas de gestion de campagne ; détection de répondeur et envoi de DTMF non trouvés dans les extraits.

**Prix.** Page tarifaire officielle : gpt-live (1, 1.1, 1.2) à 0,05 $/min d'audio actif et 0,02 $/min en veille, durée non arrondie à la minute, usage du modèle d'arrière-plan et des outils facturé en plus. gpt-realtime-2.1 : 32 $ / 64 $ par million de jetons audio en entrée / sortie (0,40 $ en entrée cachée) ; gpt-realtime-2.1 mini : 10 $ / 20 $. Estimations tierces : 0,05-0,15 $/min pour gpt-realtime-2.1, 0,02-0,05 $/min pour le mini. Opérateur SIP facturé à part.

**Open source.** Non.

**Limites connues.**

- Le sortant SIP ne date que de novembre 2026 (changelog officiel).
- La doc déconseille les nouvelles tentatives automatiques après un timeout ambigu : risque de passer deux appels.
- Fils du forum développeurs : fiabilité du SIP jugée insuffisante, délai de 3 à 5 s (parfois 7 s) entre INVITE et webhook, appels entrants échouant avant le webhook (témoignages, non officiels).
- Vous devez fournir trunk, numéro, logique d'agent, journalisation.
- Incohérence de nommage du modèle entre pages (gpt-live-1, 1.1, 1.2).

**Preuves d'usage.** Non établi dans cette session au-delà de la documentation ; les fils du forum montrent des intégrations SIP réelles avec Twilio Elastic SIP Trunking.

**Sources.**

- <https://developers.openai.com/api/docs/guides/voice-sip> — doc officielle (via extrait de recherche)
- <https://developers.openai.com/api/docs/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://developers.openai.com/api/docs/models/gpt-realtime-2.1> — page modèle officielle (via extrait de recherche)
- <https://developers.openai.com/api/docs/changelog> — changelog officiel (via extrait de recherche)
- <https://cryptobriefing.com/gpt-live-outbound-telephony-api-general-availability/> — article de presse tiers
- <https://community.openai.com/t/consistently-3-5s-sometimes-7s-invite-realtime-call-incoming-delay-on-sip-realtime-accept-is-1s-any-guidance/1366874> — forum développeurs


### Gemini Live API (Google)

Lien : <https://ai.google.dev/gemini-api/docs/multimodal-live>

**Ce qu'il fait réellement.** API voix-à-voix temps réel par WebSocket. Google la présente pour les agents vocaux de production et la téléphonie ; l'API brute accepte l'audio 8 kHz et les connexions côté serveur conviennent aux passerelles téléphoniques. Aucun endpoint SIP natif n'a été trouvé dans la doc Google : un pont est nécessaire (Twilio Media Streams, ou un framework partenaire comme LiveKit ou Pipecat). Pas de numéro, pas d'API d'appel sortant, pas de détection de répondeur ni de DTMF au niveau de l'API (rien trouvé).

**Prix.** Blog Google : Gemini 3.8 Live à 0,005 $/min en entrée audio et 0,018 $/min en sortie audio. Page tarifaire : un modèle Gemini Live facturé au jeton, un modèle Gemini Live Duplex 1 à 0,09 $/min de session audio, et l'ancien 2.5 Flash Native Audio à 3 $ / 12 $ par million de jetons audio en entrée / sortie. Facturation cumulative : à chaque tour, tous les jetons présents dans la fenêtre de contexte sont refacturés (forum Google) ; cache implicite seulement. Téléphonie à ajouter (pont Twilio Media Streams environ 0,0044 $/min selon un tiers, plus les minutes d'appel).

**Open source.** Non.

**Limites connues.**

- La doc officielle avertit que la Live API est optimisée pour l'anglais et que les performances dans les autres langues peuvent varier.
- Pas de SIP natif trouvé : la partie téléphonie est à construire ou à déléguer à un framework.
- Refacturation du contexte à chaque tour : le coût par minute augmente avec la longueur de l'appel.
- Noms de modèles et prix incohérents d'une page à l'autre (2.5 Flash Native Audio, 3.8 Live, Live Duplex 1).

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://ai.google.dev/gemini-api/docs/multimodal-live> — doc officielle (via extrait de recherche)
- <https://blog.google/innovation-and-ai/technology/developers-tools/build-real-time-voice-applications-gemini-audio/> — blog officiel (via extrait de recherche)
- <https://ai.google.dev/gemini-api/docs/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://www.evalgent.com/blog/openai-realtime-gemini-live-phone-calls> — blog tiers
- <https://discuss.ai.google.dev/t/live-api-pricing-audio-tokens-second-silent-audio/92653> — forum développeurs Google


### Deepgram Voice Agent API

Lien : <https://deepgram.com/product/voice-agents>

**Ce qu'il fait réellement.** Un seul WebSocket qui regroupe STT, LLM (géré par Deepgram ou le vôtre : OpenAI, Anthropic, etc.), TTS, détection de fin de tour, interruptions et appel de fonctions (événements FunctionCallRequest). Pas de téléphonie intégrée : la doc montre un pont avec Twilio (<Connect><Stream>) et un guide pour agent téléphonique sortant via votre propre compte opérateur. Pas de numéro, pas de serveur MCP d'appel trouvé.

**Prix.** Page tarifaire officielle, par minute de connexion WebSocket : Standard 0,075 $/min (0,068 $ en Growth) ; avec votre TTS 0,056 $ ; avec votre LLM 0,065 $ ; avec votre LLM et votre TTS 0,050 $ ; Advanced 0,163 $/min. Growth exige au moins 4 000 $/an prépayés (source tierce). Téléphonie Twilio en sus.

**Open source.** Non.

**Limites connues.**

- Facturation au temps de connexion : un appel ouvert et silencieux coûte autant qu'un appel actif (source tierce).
- L'exemple Twilio de la doc est en anglais uniquement (flux-general-en) ; aucun exemple français trouvé, bien que le français figure dans les langues annoncées pour le STT, Flux et Aura-2.
- Détection de répondeur et DTMF : à gérer côté opérateur, rien trouvé côté Deepgram.
- Chiffres de langues contradictoires entre pages marketing.

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://deepgram.com/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://developers.deepgram.com/docs/outbound-telephony-agent> — doc officielle (via extrait de recherche)
- <https://developers.deepgram.com/docs/twilio-and-deepgram-voice-agent> — doc officielle (via extrait de recherche)
- <https://developers.deepgram.com/docs/voice-agent-architecture> — doc officielle (via extrait de recherche)


### Ultravox (racheté par Inworld)

Lien : <https://www.ultravox.ai>

**Ce qu'il fait réellement.** Plateforme hébergée d'agents vocaux autour d'un modèle qui comprend directement la parole (sans étape ASR séparée). Appel sortant par les endpoints Create Call / Create Agent Call avec un médium sip et un bloc outgoing (Ultravox envoie lui-même l'INVITE vers votre trunk), ou via les intégrations Twilio, Telnyx, Plivo, Exotel. Planificateur d'appels sortants. Outils intégrés playDtmfSounds (0-9, *, #, A-D) et leaveVoicemail ; guide dédié aux parcours SVI. Détection automatique de répondeur non confirmée.

**Prix.** Sources tierces concordantes (page officielle non lue) : 0,05 $/min, modèle inclus, 30 premières minutes gratuites, facturation par paliers de 6 secondes ; SIP environ 0,005 $/min ; plafond de 5 appels simultanés en paiement à l'usage ; plan Pro à 100 $/mois ; le planificateur d'appels sortants exigerait le plan Pro. Aucun numéro vendu : opérateur en sus.

**Open source.** Partiel : le modèle Ultravox a des poids publiés sur Hugging Face (dépôt fixie-ai/ultravox, licence non indiquée dans le README) ; la plateforme hébergée est propriétaire.

**Limites connues.**

- Rachat par Inworld annoncé le 1er octobre 2026, conditions non divulguées : risque de continuité (les voix intégrées migrent vers le TTS d'Inworld).
- Le modèle ouvert prend de l'audio et émet du texte en flux, pas de l'audio (README) ; la dernière version citée y est la 0.7 de décembre 2025.
- Détection automatique de répondeur non trouvée ; seul l'outil leaveVoicemail est documenté.
- Langues supportées et français : non confirmés.
- Paquet PyPI ultravox-client figé en 0.1.0 depuis le 2025-12-10.

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://docs.ultravox.ai/telephony/sip> — doc officielle (via extrait de recherche)
- <https://docs.ultravox.ai/tools/built-in-tools> — doc officielle (via extrait de recherche)
- <https://docs.ultravox.ai/telephony/outbound-call-scheduler> — doc officielle (via extrait de recherche)
- <https://raw.githubusercontent.com/fixie-ai/ultravox/main/README.md> — README GitHub lu directement
- <https://finance.yahoo.com/technology/ai/articles/ai-research-lab-inworld-acquires-211500825.html> — communiqué de presse relayé
- <https://cozzo.io/guides/ultravox-pricing> — blog tiers


### Telnyx AI Assistants

Lien : <https://telnyx.com>

**Ce qu'il fait réellement.** Opérateur télécom qui propose aussi l'agent vocal : numéros, réseau et moteur vocal chez le même fournisseur. Appel sortant d'un assistant via l'endpoint /v2/texml/ai_calls/, avec paramètres de détection de répondeur si l'assistant est configuré pour (actions : raccrocher, laisser un message puis raccrocher, improviser). Outil intégré Send DTMF pour interagir avec les SVI. Serveur MCP hébergé (https://api.telnyx.com/v2/mcp) ; l'ancien serveur local, déclaré obsolète, exposait appels sortants, DTMF, synthèse vocale, assistants et achat de numéros.

**Prix.** Sources tierces (page officielle non lue) : moteur vocal 0,05 $/min incluant orchestration, STT, TTS, outils et base de connaissances ; LLM environ 0,006 $/min sur les GPU Telnyx ; téléphonie et location de numéro en plus ; estimation Telnyx d'environ 0,056-0,06 $/min pour un agent de production ; arrondi à la minute entière par appel selon une source. Tarif sortant US contradictoire selon les sources (0,002 à 0,007 $/min). Tarif vers la France non trouvé.

**Open source.** Non (plateforme propriétaire). Dépôt du serveur MCP local public mais obsolète.

**Limites connues.**

- Numéros français : pièce d'identité locale (particulier) ou extrait d'immatriculation (entreprise) ; une page Telnyx indique que l'utilisateur final doit être physiquement présent en France lors de l'achat ; sources Telnyx en désaccord sur le justificatif d'adresse.
- Français de l'assistant : aucune confirmation trouvée.
- Certaines pages de doc retournées datent d'un à deux ans.
- Arrondi à la minute entière rapporté par un tiers (non vérifié).

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant> — doc officielle (via extrait de recherche)
- <https://telnyx.com/release-notes/ai-assistant-call-handling-controls> — notes de version officielles (via extrait de recherche)
- <https://developers.telnyx.com/docs/development/agent-skills> — doc officielle (via extrait de recherche)
- <https://raw.githubusercontent.com/team-telnyx/telnyx-mcp-server/main/README.md> — README GitHub lu directement
- <https://support.telnyx.com/en/articles/1311445-france-did-requirements> — centre d'aide officiel (via extrait de recherche)
- <https://superdupr.com/blog/telnyx-pricing> — blog tiers


### Twilio ConversationRelay

Lien : <https://www.twilio.com/docs/voice/twiml/connect/conversationrelay>

**Ce qu'il fait réellement.** Brique TwiML : Twilio gère l'appel, la transcription et la synthèse vocale, et échange du texte avec votre serveur par WebSocket ; vous apportez le LLM et la logique. L'appel sortant se fait par l'API Voice classique de Twilio. Attribut language pour STT et TTS (défaut en-US), changement de langue en cours d'appel ; réception de touches (dtmfDetection) et envoi (message sendDigits : 0-9, w, #, *). Twilio fournit les numéros, y compris français sous conditions réglementaires.

**Prix.** Page tarifaire Twilio : à partir de 0,07 $/min, voix facturée séparément. Appels vers la France (page officielle) : 0,0187 $/min vers un fixe, 0,0404 $/min vers un mobile depuis un appelant EEE, 0,1603 $/min vers un mobile Orange depuis un appelant hors EEE. Calcul indicatif : environ 0,09 à 0,11 $/min avant LLM avec un appelant EEE. Numéro français environ 1,35 $/mois selon un tiers.

**Open source.** Non. Le serveur MCP de Twilio (dépôt twilio-labs/mcp) est publié sous licence ISC selon le README, MIT selon npm.

**Limites connues.**

- Un guide tiers note qu'on ne sait pas si STT et TTS sont inclus dans les 0,07 $/min.
- Détection de répondeur dans ConversationRelay : non trouvée (elle existe comme option d'appel sortant Twilio, d'après le changelog ElevenLabs).
- Vous écrivez et hébergez tout l'agent.
- Numéros français : adresse française requise pour un numéro local ; appels automatisés et trafic sortant à sens unique interdits sur les numéros mobiles français (lignes directrices Twilio).
- Serveur MCP Twilio Alpha : dernière publication npm le 2025-07-07.

**Preuves d'usage.** Non établi dans cette session pour ConversationRelay. Twilio sert d'opérateur sous-jacent dans les docs de Vapi, Retell, ElevenLabs, Bland, Ultravox et Deepgram.

**Sources.**

- <https://www.twilio.com/en-us/products/conversational-ai/pricing> — page tarifaire officielle (via extrait de recherche)
- <https://www.twilio.com/docs/voice/twiml/connect/conversationrelay> — doc officielle (via extrait de recherche)
- <https://www.twilio.com/en-us/voice/pricing/fr> — page tarifaire officielle (via extrait de recherche)
- <https://www.twilio.com/en-us/guidelines/fr/voice> — lignes directrices officielles (via extrait de recherche)
- <https://raw.githubusercontent.com/twilio-labs/mcp/main/README.md> — README GitHub lu directement
- <https://registry.npmjs.org/@twilio-alpha/mcp> — registre npm lu directement


### xAI Grok Voice Agent API

Lien : <https://x.ai/api/voice>

**Ce qu'il fait réellement.** API voix-à-voix de xAI avec appel de fonctions en cours de conversation et outil web_search intégré. Téléphonie : la doc SIP décrit le routage entrant (numéro Direct SIP d'origine byo_trunk, webhook, URI sip.voice.x.ai), le transfert et le raccrochage. L'appel sortant initié par l'agent n'est pas documenté dans les extraits obtenus. Pertinent ici car la stack cible mentionne des bots Grok.

**Prix.** Page xAI : 0,08 $/min en voix-à-voix ; téléphonie 0,01 $/min sur un numéro fourni par xAI ; 0,004 $ par message texte facturable (source tierce). Tarif de lancement 0,05 $/min, relevé à 0,08 $ (date divergente selon les sources).

**Open source.** Non.

**Limites connues.**

- Appel sortant non documenté dans les sources trouvées.
- Provisionnement de numéros xAI par API non supporté (doc).
- Documentation éclatée entre docs.x.ai et docs.grok.com avec deux noms de produit.
- Langues : seul chiffre trouvé, 25+ langues, sans liste ; français non confirmé.

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://x.ai/api/voice> — page produit officielle (via extrait de recherche)
- <https://docs.x.ai/developers/model-capabilities/audio/voice-agent/sip> — doc officielle (via extrait de recherche)
- <https://x.ai/news/grok-voice-agent-builder> — annonce officielle (via extrait de recherche)
- <https://dev.to/techaiwire/xai-grok-voice-30-ships-at-008-a-minute-1p9l> — article tiers


### Cartesia Line (agents gérés)

Lien : <https://www.cartesia.ai>

**Ce qu'il fait réellement.** Offre d'agents vocaux gérés de l'éditeur de TTS Cartesia, avec numéro fourni en option. Seules des sources tierces de tarification ont été trouvées ; API d'appel sortant, DTMF, répondeur, français et MCP non vérifiés dans cette session.

**Prix.** Sources tierces contradictoires : 0,06 $/min d'agent, ou 0,03 $/min depuis novembre 2026 ; numéro Cartesia 0,014 $/min de téléphonie ; LLM facturé séparément ; plans Free, Pro 5 $, Startup 49 $, Scale 299 $/mois.

**Open source.** Non vérifié dans cette session.

**Limites connues.**

- Aucune source officielle lue.
- Tarif de base contradictoire (0,03 ou 0,06 $/min).
- Capacités téléphoniques non vérifiées.

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://www.developersdigest.tech/voice-agents/cartesia-agents> — site tiers
- <https://www.cekura.ai/blogs/cartesia-pricing> — blog tiers


### Constats

- **prouvé** — L'appel sortant programmatique est une fonction documentée, pas expérimentale : Vapi, Retell, Bland, ElevenLabs Agents, Telnyx AI Assistants et Ultravox ont chacun une API ou un endpoint d'appel sortant dans leur documentation officielle ; OpenAI l'a ouvert à toutes les organisations en novembre 2026 via la Live API. <https://docs.retellai.com/api-references/create-phone-call> <https://docs.bland.ai/api-v1/post/calls> <https://elevenlabs.io/docs/eleven-agents/phone-numbers/sip-trunking> <https://developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant> <https://docs.ultravox.ai/telephony/sip> <https://developers.openai.com/api/docs/guides/voice-sip> <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md>
- **prouvé** — Le déclenchement d'un appel depuis un agent de type Claude Code est couvert par des serveurs MCP officiels : Vapi (lu directement : create_call, immédiat ou planifié, hébergé sur mcp.vapi.ai/mcp), Retell (mcp.retellai.com, commande Claude Code documentée), Bland (api.bland.ai/v1/mcp, send_call), ElevenLabs (serveur hébergé OAuth ; dépôt local obsolète) et Telnyx (hébergé ; dépôt local obsolète). C'est la brique d'intégration la plus directe entre un orchestrateur et un agent téléphonique. <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> <https://docs.retellai.com/get-started/mcp-server> <https://docs.bland.ai/integrations/mcp/overview> <https://raw.githubusercontent.com/elevenlabs/elevenlabs-mcp/main/README.md> <https://raw.githubusercontent.com/team-telnyx/telnyx-mcp-server/main/README.md>
- **prouvé** — Le prix affiché n'est jamais le coût réel. Composantes officielles : Vapi 0,05 $/min d'orchestration seule ; Retell 0,055 $/min d'infrastructure plus voix, LLM et téléphonie (exemple éditeur à 0,125 $/min tout compris) ; ElevenLabs 0,08 $/min hors LLM et hors opérateur ; Deepgram 0,075 $/min hors téléphonie ; Twilio ConversationRelay 0,07 $/min hors voix et hors LLM ; OpenAI gpt-live 0,05 $/min hors modèle d'arrière-plan, outils et opérateur. <https://vapi.ai/pricing> <https://www.retellai.com/learn/how-usage-based-pricing-works-for-ai-voice-agent-platforms> <https://elevenlabs.io/pricing/agents> <https://deepgram.com/pricing> <https://www.twilio.com/en-us/products/conversational-ai/pricing> <https://developers.openai.com/api/docs/pricing>
- **rapporté** — Ordre de grandeur du coût total selon des sources tierces : environ 0,08 à 0,20 $/min pour une configuration médiane, jusqu'à 0,30-0,40 $/min avec LLM et voix haut de gamme. Calcul indicatif : un appel de 10 minutes à un hôtel coûterait de l'ordre de 1 à 2 $, hors frais fixes (numéro environ 1 à 2 $/mois). Le coût à la minute n'est donc pas l'obstacle pour un usage personnel ; les abonnements le sont (Bland Build 299 $/mois, Synthflow sur contrat annuel). <https://bestbots.com/vapi-pricing> <https://pxlpeak.com/blog/ai-tools/vapi-pricing-breakdown> <https://www.getmacha.com/blog/retell-ai-pricing-explained> <https://www.lindy.ai/blog/bland-ai-pricing> <https://synthflow.ai/pricing>
- **prouvé** — Coût caché propre aux appels vers la France : le tarif Twilio vers un mobile français dépend de l'origine du numéro appelant, 0,0404 $/min depuis un appelant EEE contre 0,1603 $/min (mobile Orange) depuis un appelant hors EEE ; vers un fixe, 0,0187 $/min. Appeler la France avec un numéro US multiplie donc le coût téléphonie vers les mobiles par environ quatre. <https://www.twilio.com/en-us/voice/pricing/fr> <https://help.twilio.com/articles/223183188-Origin-Based-Pricing-for-European-destinations>
- **prouvé** — La navigation dans les serveurs vocaux par DTMF est documentée chez Retell (Press Digit), ElevenLabs (play keypad touch tone, option hors bande RFC 4733), Bland (ivr_mode), Telnyx (Send DTMF), Ultravox (playDtmfSounds), Twilio ConversationRelay (sendDigits) et Vapi (DTMF natif, selon son blog). Aucune mesure indépendante du taux de réussite sur de vrais SVI n'a été trouvée. <https://docs.retellai.com/build/single-multi-prompt/press-digit> <https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/play-keypad-touch-tone> <https://docs.bland.ai/platform/agent-call-recipes> <https://docs.ultravox.ai/tools/built-in-tools> <https://www.twilio.com/docs/voice/conversationrelay/websocket-messages> <https://vapi.ai/blog/vapi-now-supports-sending-native-dtmf>
- **prouvé** — La détection de répondeur est documentée chez Vapi (désactivée par défaut, plusieurs fournisseurs), Retell (3 premières minutes seulement), ElevenLabs (outil système plus détection Twilio depuis septembre 2026), Bland (voicemail_action) et Telnyx. Chez Ultravox, seul un outil leaveVoicemail est documenté. Les taux de précision avancés (95-98 % chez Retell) sont des chiffres marketing. <https://docs.vapi.ai/calls/voicemail-detection> <https://docs.retellai.com/build/handle-voicemail> <https://elevenlabs.io/docs/changelog/2026/9/7> <https://docs.bland.ai/api-v1/post/calls> <https://telnyx.com/release-notes/ai-assistant-call-handling-controls>
- **rapporté** — Qualité en français : aucun banc d'essai indépendant et méthodique sur des appels téléphoniques en français n'a été trouvé. Les comparatifs francophones (blogs) convergent pour placer les voix ElevenLabs au-dessus des voix par défaut de Vapi et Retell, mais leurs chiffres de latence se contredisent. Google avertit dans sa doc que la Live API est optimisée pour l'anglais. <https://www.automatisation-intelligence-artificielle.fr/comparatif-agents-vocaux-ia/> <https://agentiavocal.ca/blog/comparatif-elevenlabs-vapi-retell-agent-vocal-ia-2026> <https://www.ikki.io/blog/elevenlabs-vs-vapi-vs-retell-2026> <https://ai.google.dev/gemini-api/docs/multimodal-live>
- **prouvé** — Numéros français : Vapi ne fournit que des numéros gratuits US entrants, il faut importer un numéro. Twilio exige une adresse française valide pour un numéro local et interdit les appels automatisés sur les numéros mobiles français ; Telnyx demande une pièce d'identité locale ou une immatriculation d'entreprise. L'obtention d'un numéro français est donc une démarche administrative, pas un simple achat en ligne. <https://docs.vapi.ai/free-telephony> <https://www.twilio.com/en-us/guidelines/fr/voice> <https://www.twilio.com/en-us/guidelines/fr/regulatory> <https://support.telnyx.com/en/articles/1311445-france-did-requirements>
- **incertain** — Cadre ARCEP : les systèmes automatisés d'appels ne peuvent pas afficher de numéro mobile ni la plupart des numéros géographiques ou polyvalents ; seules des tranches de numéros polyvalents vérifiés le permettent (01 62, 01 63, 02 70, 09 48, 09 49 selon les documents Arcep retournés). Les appels passés un par un, sans parallélisation, sur commande explicite d'un humain pour chaque appel ne sont pas considérés comme automatisés. Deux lectures possibles pour un agent personnel : (a) l'appel unique demandé explicitement par son propriétaire relève de l'exception ; (b) un agent qui décide seul et proactivement d'appeler relève du régime automatisé. Les sources lues ne tranchent pas le cas d'un agent IA ; à faire valider par l'opérateur. <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html> <https://www.arcep.fr/la-regulation/grands-dossiers-thematiques-transverses/la-numerotation.html> <https://www.praiz.io/fr/blog/power-dialer-modes-d-appel-et-numeros-imposes-par-l-arcep> <https://www.talkr.ai/> (chemin omis : pris à tort pour une clé par le détecteur de secrets)
- **prouvé** — Fiabilité : les trois plateformes gérées les plus citées ont connu plusieurs incidents d'appels en 2026. Vapi : environ 19 527 appels échoués le 25 février, panne d'environ 4 h le 21 mai. ElevenLabs : incidents Agents ou téléphonie les 29 septembre, 8 octobre et 18-19 novembre. Retell : panne speech-to-speech de 15 h le 24 octobre selon un agrégateur. Un appel ponctuel peut donc échouer ; un mécanisme de nouvelle tentative ou de repli est à prévoir. <https://status.vapi.ai/incidents/2026-03/2026-05> <https://status.vapi.ai/incident/833083> <https://status.elevenlabs.io/incidents/01M7QMQH05JXV3SKSM1H6PJZD2> <https://status.elevenlabs.io/incidents/01M4E1HC38AYN544QVC704X0FS> <https://pingoru.io/providers/retell-ai/outage-history>
- **prouvé** — L'apport de son propre trunk SIP est documenté chez Vapi (byo-sip-trunk), Retell (import de numéro, téléphonie custom), ElevenLabs, Bland, Ultravox et OpenAI. Chez Retell et ElevenLabs il supprime le frais de téléphonie de la plateforme ; l'opérateur facture alors directement. <https://docs.vapi.ai/calls/troubleshoot-call-connection-errors> <https://docs.retellai.com/api-references/create-phone-call> <https://elevenlabs.io/docs/eleven-agents/phone-numbers/sip-trunking> <https://docs.ultravox.ai/telephony/sip> <https://developers.openai.com/api/docs/guides/voice-sip>
- **rapporté** — Les briques basses (OpenAI Live/Realtime, Gemini Live, Deepgram Voice Agent, Twilio ConversationRelay) ne sont pas des plateformes clés en main : elles ne fournissent ni numéro, ni gestion de répondeur intégrée documentée, ni serveur MCP d'appel ; Gemini Live n'a pas d'endpoint SIP trouvé dans la doc Google. Les utiliser revient à développer et héberger soi-même l'agent téléphonique. <https://developers.openai.com/api/docs/guides/voice-sip> <https://www.evalgent.com/blog/openai-realtime-gemini-live-phone-calls> <https://developers.deepgram.com/docs/twilio-and-deepgram-voice-agent> <https://www.twilio.com/docs/voice/twiml/connect/conversationrelay>
- **incertain** — Les latences annoncées sont des chiffres d'éditeurs ou de blogs, non mesurés indépendamment et contradictoires : 500 à 1 000 ms pour Vapi, Retell et ElevenLabs selon les blogs ; Bland annonce moins de 200 ou 400 ms quand des revues citent 700 à 1 500 ms ; un témoignage rapporte 3 à 5 s de délai d'établissement en SIP chez OpenAI. <https://www.ikki.io/blog/elevenlabs-vs-vapi-vs-retell-2026> <https://www.retellai.com/blog/bland-ai-reviews> <https://community.openai.com/t/consistently-3-5s-sometimes-7s-invite-realtime-call-incoming-delay-on-sip-realtime-accept-is-1s-any-guidance/1366874>
- **prouvé** — Synthflow n'est plus accessible en libre-service (contrat annuel entreprise, pas de prix public à la minute) et Ultravox a été racheté par Inworld le 1er octobre 2026 : deux acteurs à écarter ou à surveiller pour un projet personnel durable. <https://synthflow.ai/pricing> <https://www.ultravox.ai/> <https://finance.yahoo.com/technology/ai/articles/ai-research-lab-inworld-acquires-211500825.html>
- **rapporté** — Combinaison minimale plausible pour la partie téléphonie d'un agent personnel, déduite des docs mais non testée de bout en bout dans cette session : une plateforme gérée sans abonnement obligatoire (Retell à l'usage, Vapi prépayé, ElevenLabs Agents, ou Bland Start), un numéro importé de Twilio ou Telnyx (idéalement EEE pour appeler la France), et le serveur MCP officiel de la plateforme branché sur l'orchestrateur pour lancer l'appel et relire le résultat. <https://docs.retellai.com/get-started/mcp-server> <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> <https://docs.bland.ai/integrations/mcp/overview> <https://elevenlabs.io/pricing/agents> <https://www.twilio.com/en-us/voice/pricing/fr>

### Cherché, non trouvé

- Banc d'essai indépendant et méthodique de la qualité des appels en français (compréhension, accents, naturel) entre ces plateformes.
- Liste officielle des langues confirmant le français pour Retell, Bland, Telnyx AI Assistants, Ultravox et xAI (pages de langues non accessibles ou non retournées).
- Preuve indépendante d'un agent personnel négociant réellement avec un hôtel ou un commerce via l'une de ces plateformes (seuls des billets marketing d'éditeurs existent dans les résultats).
- Taux de réussite mesuré de la navigation DTMF dans de vrais serveurs vocaux, et précision mesurée indépendamment de la détection de répondeur.
- Détection de répondeur propre à Twilio ConversationRelay.
- Envoi de DTMF, détection de répondeur et appel d'outils spécifiquement documentés pour les appels SIP d'OpenAI ; existence d'un surcoût SIP chez OpenAI.
- Endpoint SIP natif dans la documentation Gemini Live de Google.
- Appel sortant initié par l'agent dans la documentation de l'API vocale de xAI.
- Détection automatique de répondeur chez Ultravox.
- Prix public à la minute, numéros français et trunk SIP propre chez Synthflow.
- Disponibilité et prix de numéros français vendus directement par Retell, Bland ou ElevenLabs.
- Tarif officiel mensuel d'un numéro français chez Twilio et tarif Telnyx des appels vers la France.
- Règle de facturation des silences chez ElevenLabs Agents.
- Page tarifaire officielle de Bland, d'Ultravox, de Telnyx AI Assistants et de Cartesia (seules des sources tierces ont été obtenues).
- Documentation des webhooks et de la transcription pour Vapi, Bland, Ultravox et Deepgram (non recherchée en détail, non confirmée).
- Confirmation par une source primaire de l'obligation de signaler qu'un appel est passé par une IA à partir du 2 août 2026 (citée par un seul blog).
- Offre téléphonie de Hume EVI (recherche sans résultat exploitable).

### Contradictions entre sources

- Vapi, coût total par minute : 0,08-0,13 $ avec les fournisseurs par défaut (bestbots.com, citant l'estimateur Vapi) contre 0,15-0,31 $ (aibizhub.io), 0,15-0,40 $ (pxlpeak.com) et 0,22-0,34 $ (aitoolpick.org). L'écart tient surtout au choix du LLM et de la voix.
- Vapi, add-on HIPAA : 2 000 $/mois sur la page tarifaire officielle contre 'pas de frais supplémentaire' dans une réponse du forum de support (date incertaine).
- Vapi, panne du 21 mai 2026 : environ 4 h 07 selon le RCA de Vapi contre environ 2,2 h selon l'agrégateur isdown.app.
- Vapi, DTMF : une réponse de forum de 2024 dit que les assistants ne peuvent pas capter les touches ; le blog et la doc plus récents décrivent un DTMF natif et un keypadInputPlan.
- Bland, plan Scale (0,11 $/min + 499 $/mois) : listé par certains blogs, déclaré absent de la page tarifaire par d'autres.
- Bland, latence : moins de 200 ms (site) et moins de 400 ms (docs) selon l'éditeur contre environ 800 ms, voire 700-1 500 ms, selon des revues dont plusieurs viennent de concurrents.
- Bland, support multilingue : 'plus de 40 langues' selon sa doc contre 'pas de support multilingue intégré' selon une revue tierce.
- ElevenLabs, frais par message texte : 0,003 $ dans un extrait de la page tarifaire, 0,010 $ dans un autre ; les extraits divergent aussi sur une facturation en minutes d'appel ou en crédits partagés.
- ElevenLabs, téléphonie : 'facturée au coût' selon une source contre 'aucun frais ElevenLabs, l'opérateur facture directement' selon une autre.
- Deepgram, tarif avec TTS apporté : 0,056 $/min dans le tableau de la page tarifaire contre 0,065 $/min dans un bloc de données de la page produit ; palier Growth à 0,040 $ ou 0,041 $ selon la page.
- Synthflow : la page officielle dit contrat annuel sans prix public ; une page Synthflow plus ancienne affiche 0,08 $/min ; des blogs décrivent encore un mode à l'usage à environ 0,09 $/min.
- Cartesia Line : 0,06 $/min selon plusieurs pages contre 0,03 $/min depuis novembre 2026 selon d'autres.
- Ultravox, date du rachat par Inworld : 1er octobre 2026 (communiqué) contre 30 septembre 2026 (un média).
- Gemini Live, coût audio : 0,005 + 0,018 $/min (blog Google) contre 'environ 0,023 $/min' pour l'ensemble selon un tiers, et un modèle Live Duplex 1 à 0,09 $/min sur la page tarifaire ; noms de modèles incohérents entre pages.
- xAI, hausse de 0,05 à 0,08 $/min : datée du 5 août 2026 (Voice 2.0) par une source, associée à Voice 2.0 et 3.0 sans date par une autre ; identifiant du modèle courant divergent.
- OpenAI, nom du modèle : gpt-live-1, gpt-live-1.1 et gpt-live-1.2 apparaissent selon les pages.
- Twilio MCP : le README dit qu'il expose toute l'API publique de Twilio ; un site tiers affirme qu'il est en lecture seule et ne cherche que dans la doc ; statut 'alpha' contre 'bêta publique depuis le 7 mai 2026' ; licence ISC (README) contre MIT (npm).
- Telnyx, numéros français : la page de support et le dépôt de connaissance Telnyx divergent sur l'exigence d'un justificatif d'adresse.
- Telnyx, tarif sortant US : 0,005 $ (Elastic SIP), 0,002 $ (Voice API) ou 0,007 $/min selon les sources.
- Latence en français de Vapi, Retell et ElevenLabs : fourchettes différentes selon chaque blog (par exemple Retell 600-900 ms contre 'moins de 500 ms' ailleurs), sans méthodologie publiée.
- Tranches de numéros autorisées aux systèmes automatisés en France : douze préfixes cités par un blog (dont 03 77, 04 24, 05 68) contre cinq tranches (01 62, 01 63, 02 70, 09 48, 09 49) dans l'extrait des documents Arcep.

## B. Frameworks vocaux open source et modèles de parole


### LiveKit Agents + LiveKit SIP

Lien : <https://github.com/livekit/agents>

**Ce qu'il fait réellement.** Framework Python (et JS) qui fait tourner l'agent comme participant d'une 'room' WebRTC LiveKit ; il orchestre STT/LLM/TTS ou un modèle speech-to-speech, avec détection de fin de tour par modèle transformer et support MCP. La téléphonie passe par un service séparé (livekit/sip, en Go) qui fait le pont entre un trunk SIP et la room. Appel sortant : on crée un trunk sortant chez un opérateur SIP tiers, puis on appelle l'API CreateSIPParticipant avec le numéro. La doc fournit une détection de répondeur (AMD, classification par LLM), un outil DTMF pour naviguer dans un serveur vocal, et un exemple officiel 'outbound-caller-python' (appel sortant, détection de messagerie, transfert vers un humain). Dernière version : livekit-agents 1.9.6 du 2026-12-18 (240 versions depuis 2023-11) ; @livekit/agents 1.12.1 du 2026-12-14.

**Prix.** Logiciel gratuit (auto-hébergé). Prix plateforme si on prend LiveKit Cloud : SIP cité à 0,015 $/min (revue tierce, novembre 2026). Coût réel en auto-hébergement = trunk SIP tiers (ordre de grandeur rapporté : 0,005 à 0,013 $/min en sortant vers les USA, numéro environ 1 $/mois ; tarif France non trouvé) + STT/LLM/TTS en API ou GPU + un serveur avec IP publique.

**Open source.** Oui, Apache-2.0 vérifiée dans les fichiers LICENSE de livekit/agents, livekit/sip et livekit/livekit.

**Limites connues.**

- Aucun accès au réseau téléphonique inclus : la doc indique qu'un appel sortant exige un opérateur SIP tiers, et que les 'LiveKit Phone Numbers' ne gèrent pas l'appel sortant (rapporté via résumé de recherche de la doc).
- Auto-hébergement du service SIP : Redis obligatoire, IP publique, ports UDP 10000-20000 et 5060, conteneur en réseau 'host' (README livekit/sip).
- Fonctions réservées à LiveKit Cloud selon des sources tierces et la communauté : Agent Builder, Inference, numéros de téléphone, 'adaptive interruptions', Agent Insights ; le cas de la réduction de bruit en auto-hébergé est contradictoire entre sources.
- Mesure externe (arXiv 2611.19118, négociation téléphonique en espagnol, 77 appels simulés sans réseau téléphonique) : latence médiane 3 090 ms jusqu'à la réponse utile, 12,61 % d'erreurs sur les montants dictés, et avec les réglages par défaut l'agent s'arrête à presque chaque 'ok' de l'interlocuteur.
- Incident publié sur status.livekit.io : un changement de code écrasait le ringing_timeout des appels CreateSIPParticipant synchrones (concerne LiveKit Cloud ; résolution non vérifiée).
- Reste à construire pour appeler un hôtel : numéro + trunk sortant, déploiement livekit-server + livekit-sip, le prompt et les outils de l'agent (objectif, restitution du résultat à l'orchestrateur), le déclenchement de l'appel par l'orchestrateur, l'annonce 'je suis une IA', transcription/enregistrement, reprises en cas d'échec.

**Preuves d'usage.** Projet très actif (6 versions entre le 10 et le 18 décembre 2026). La page d'accueil de LiveKit affirme que le mode vocal avancé de ChatGPT tourne sur LiveKit Cloud : c'est une affirmation de l'éditeur, elle concerne le cloud et non l'auto-hébergement, et n'est pas confirmée par OpenAI dans les résultats. Aucune étude de cas indépendante d'un déploiement auto-hébergé trouvée.

**Sources.**

- <https://raw.githubusercontent.com/livekit/agents/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/livekit/sip/main/LICENSE.txt> — Fichier LICENSE (lu dans cette session)
- <https://pypi.org/pypi/livekit-agents/json> — PyPI JSON
- <https://raw.githubusercontent.com/livekit/sip/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/livekit-examples/outbound-caller-python/main/README.md> — README (lu dans cette session)
- <https://docs.livekit.io/telephony/agents-integration/> — Doc officielle
- <https://docs.livekit.io/telephony/features/answering-machine-detection/> — Doc officielle
- <https://status.livekit.io/incidents/sw2wknw0453q> — Page de statut de l'éditeur
- <https://www.voiceagentreviews.com/reviews/livekit-review> — Revue tierce
- <https://arxiv.org/abs/2611.19118> — Prépublication arXiv (Fr8Tech AI Lab)


### Pipecat

Lien : <https://github.com/pipecat-ai/pipecat>

**Ce qu'il fait réellement.** Framework Python de pipelines temps réel (STT -> LLM -> TTS, ou speech-to-speech), maintenu par Daily. Deux voies vers le téléphone : (1) WebSocket avec les flux média d'un CPaaS (sérialiseurs Twilio, Telnyx, Plivo, Exotel, Vonage, Genesys) ; (2) Daily PSTN/SIP en dial-in et dial-out. Le README liste des exemples d'agent téléphonique entrant et sortant et un 'IVRNavigator' qui compose un numéro puis traverse un menu vocal en DTMF et en parole jusqu'à joindre une personne. Intégrations locales listées dans le README : Whisper, Kokoro, Piper, XTTS, Ollama, Silero VAD, NVIDIA. Dernière version : pipecat-ai 1.19.0 du 2026-12-18 (122 versions depuis 2024-05).

**Prix.** Logiciel gratuit. Coût réel : CPaaS ou Daily pour la téléphonie (Daily PSTN dial-in/dial-out cité à 0,018 $/min par un blog tiers) + STT/LLM/TTS en API ou GPU. Pipecat Cloud (hébergement géré par Daily) est un produit payant distinct.

**Open source.** Oui, BSD-2-Clause vérifiée dans le fichier LICENSE (copyright Daily 2024-2026).

**Limites connues.**

- La voie WebSocket n'offre pas les fonctions avancées de centre d'appels comme le transfert (doc Pipecat, rapporté) ; il faut la voie SIP/PSTN pour cela.
- Dial-out Daily vers un numéro en '+' soumis à une approbation du domaine Daily (doc, rapporté).
- Avis de sécurité PYSEC-2026-2878 : risque si le point /ws téléphonie du 'development runner' est exposé publiquement avec des identifiants Twilio/Telnyx/Plivo configurés (rapporté).
- Mesure externe (arXiv 2611.19118) : latence médiane 2 616 ms jusqu'à la réponse utile, 13,01 % d'erreurs sur les montants dictés, la latence auto-déclarée sous-estime d'environ 9 % l'attente réelle, un appel d'outil ajoute 0,9 à 1,1 s, et avec les réglages par défaut l'agent s'interrompt à presque chaque acquiescement, ce qui a produit dans quelques appels un accord que l'interlocuteur n'avait pas donné.
- Reste à construire pour appeler un hôtel : compte CPaaS + numéro, un petit serveur web public qui déclenche l'appel et reçoit le WebSocket média, le prompt et les outils, la détection de répondeur, l'annonce IA, la restitution du résultat à l'orchestrateur.

**Preuves d'usage.** Projet très actif (version toutes les deux semaines environ fin 2026). AWS publie un guide de déploiement de Pipecat sur Bedrock AgentCore Runtime ; Dograh est construit sur un fork de Pipecat (vérifié dans .gitmodules). Aucune liste de clients nommés ni étude de cas trouvée.

**Sources.**

- <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://pypi.org/pypi/pipecat-ai/json> — PyPI JSON
- <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/README.md> — README (lu dans cette session)
- <https://docs.pipecat.ai/pipecat/telephony/overview> — Doc officielle
- <https://docs.pipecat.ai/pipecat/telephony/daily-pstn> — Doc officielle
- <https://osv.dev/vulnerability/PYSEC-2026-2878> — Base de vulnérabilités OSV
- <https://arxiv.org/abs/2611.19118> — Prépublication arXiv
- <https://aws.amazon.com/blogs/machine-learning/deploy-voice-agents-with-pipecat-and-amazon-bedrock-agentcore-runtime-part-1/> — Blog éditeur (AWS)
- <https://www.dograh.com/hub/blogs/pipecat-cloud-pricing> — Blog d'un concurrent


### Bolna (dépôt open source)

Lien : <https://github.com/bolna-ai/bolna>

**Ce qu'il fait réellement.** Bibliothèque Python d'orchestration ASR + LLM + TTS sur WebSocket, où l'agent est décrit en JSON. Le dépôt ouvert ne contient que l'orchestration : les API hébergées et l'interface no-code sont indiquées 'currently closed source' dans le README. Téléphonie par flux WebSocket bidirectionnel avec Twilio ou Plivo ; pour lancer un appel, le README demande de faire tourner un serveur dédié (exemple twilio_api_server.py dans local_setup/). LLM via LiteLLM ou vLLM, donc un LLM local est possible. Dernière version : bolna 0.11.110 du 2026-12-19 (444 versions, dont 5 le même jour).

**Prix.** Dépôt gratuit. Coût réel : Twilio ou Plivo + API STT/TTS (Deepgram, ElevenLabs, etc.) + LLM. La plateforme hébergée Bolna est payante (tarif non recherché).

**Open source.** Oui pour l'orchestration : texte MIT vérifié dans LICENSE (copyright 2023 Bolna). Plateforme hébergée et interface : fermées.

**Limites connues.**

- Le README affiche 'We are actively looking for maintainers' alors que le paquet reçoit plusieurs versions par jour : le code sert surtout la plateforme hébergée.
- Dans le README, seuls Twilio et Plivo sont donnés comme opérateurs pris en charge (Exotel et Vonage 'coming soon') ; tout autre opérateur demande d'écrire ses propres handlers d'entrée/sortie.
- Le setup local de téléphonie est annoncé comme devant 'être déplacé dans un autre dépôt'.
- Produit orienté Inde (Plivo pour les appels en Inde, Twilio hors Inde selon la doc).
- Reste à construire : le serveur d'appel, l'exposition publique du WebSocket, tout l'outillage de suivi (transcription, résultat), la détection de répondeur.

**Preuves d'usage.** Société financée : levée d'amorçage de 6,3 M$ menée par General Catalyst (TechCrunch, 2026-01-20). Un article repris par Bolna parle de plus de 200 000 appels par jour et de plus de 1 000 entreprises : ces chiffres concernent la plateforme hébergée, pas un auto-hébergement du dépôt.

**Sources.**

- <https://raw.githubusercontent.com/bolna-ai/bolna/master/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://pypi.org/pypi/bolna/json> — PyPI JSON
- <https://raw.githubusercontent.com/bolna-ai/bolna/master/README.md> — README (lu dans cette session)
- <https://www.bolna.ai/docs/supported-telephony-providers> — Doc officielle (plateforme hébergée)
- <https://techcrunch.com/2026/01/20/bolna-nabs-6-3-million-from-general-catalyst-for-its-india-focused-voice-orchestration-platform/> — Presse


### Vocode (vocode-core)

Lien : <https://github.com/vocodedev/vocode-core>

**Ce qu'il fait réellement.** Bibliothèque Python pour conversations vocales en streaming avec un LLM, avec un serveur de téléphonie auto-hébergé pour appels entrants et sortants et des intégrations dont Whisper.cpp et Coqui. Elle fonctionne encore en l'état mais n'est plus mise à jour.

**Prix.** Gratuit. Coût réel : opérateur téléphonique + API STT/TTS/LLM. Le service hébergé semble arrêté (vocode.dev redirigerait vers GitHub, rapporté).

**Open source.** Oui, MIT vérifiée dans LICENSE (copyright 2023 Ajay Raj).

**Limites connues.**

- Abandonné de fait : dernière version stable 0.1.113 du 2024-06-17, dernière pré-version 0.1.114a2 du 2024-08-07, rien depuis plus de deux ans.
- Le README dit 'We're actively looking for community maintainers' ; Snyk classe le paquet 'Inactive' et le dernier commit daterait du 2024-11-15 (rapporté).
- Intégrations figées sur les API de 2024 : à ne pas choisir pour un nouveau projet.

**Preuves d'usage.** Aucune preuve d'usage actuel trouvée. Signaux d'abandon concordants (PyPI vérifié, Snyk et blogs rapportés).

**Sources.**

- <https://pypi.org/pypi/vocode/json> — PyPI JSON
- <https://raw.githubusercontent.com/vocodedev/vocode-core/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/vocodedev/vocode-core/main/README.md> — README (lu dans cette session)
- <https://snyk.io/advisor/python/vocode> — Outil d'analyse de paquets


### TEN Framework (Agora)

Lien : <https://github.com/TEN-framework/ten-framework>

**Ce qu'il fait réellement.** Framework d'agents conversationnels multimodaux temps réel à base d'extensions, soutenu par Agora, avec un VAD et un détecteur de tour propres. Pour le téléphone, le dépôt contient un exemple 'voice-assistant-sip-twilio' : appels entrants et sortants via Twilio, avec une API REST pour lancer, suivre et arrêter un appel sortant ; l'exemple exige une URL publique (webhooks et WebSocket audio) et des clés Deepgram, OpenAI et ElevenLabs. Dernière version rapportée : 0.11.77 du 2026-11-24 (sites tiers, non vérifiée sur une source primaire).

**Prix.** Gratuit sous conditions de licence. Coût réel de l'exemple téléphonie : Twilio + Deepgram + OpenAI + ElevenLabs.

**Open source.** Partiellement : 'Apache 2.0 avec conditions additionnelles' (vérifié dans LICENSE, copyright 2025 Agora). Interdictions : héberger le framework sur des appareils d'utilisateurs finaux (dont mobiles) et le déployer d'une façon qui concurrence les offres d'Agora. Seul le dossier packages/ est en Apache 2.0 simple. Ce n'est pas une licence open source standard.

**Limites connues.**

- Licence restrictive à faire relire avant tout usage au-delà d'une application personnelle.
- Selon un blog concurrent (Dograh), le transport temps réel repose sur le réseau Agora avec un App ID Agora (non vérifié sur source primaire).
- L'exemple téléphonie dépend entièrement de Twilio et de trois API payantes.
- Reste à construire : comme les autres, plus l'apprentissage d'un modèle d'extensions spécifique.

**Preuves d'usage.** Aucune preuve d'usage en production téléphonique trouvée. Projet maintenu (ten-vad 1.0.6.10 publié le 2026-11-27 sur PyPI).

**Sources.**

- <https://raw.githubusercontent.com/TEN-framework/ten-framework/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/TEN-framework/ten-framework/main/ai_agents/agents/examples/voice-assistant-sip-twilio/README.md> — README (lu dans cette session)
- <https://agentdevhub.com/resources/ten-framework> — Annuaire tiers
- <https://pypi.org/pypi/ten-vad/json> — PyPI JSON


### Dograh

Lien : <https://github.com/dograh-hq/dograh>

**Ce qu'il fait réellement.** Plateforme complète auto-hébergeable par Docker Compose, positionnée comme alternative à Vapi et Retell : constructeur visuel de workflows d'appel, tests audio et texte dans le navigateur, serveur MCP pour piloter la plateforme depuis Claude Code ou Codex, SDK Python et Node pour créer des agents et lancer des appels sortants. Elle s'appuie sur un fork de Pipecat (sous-module git vérifié). Intégrations téléphonie annoncées : Twilio, Vonage, Telnyx, Plivo, Vobiz, Cloudonix, Asterisk ARI. Dernière version : 1.55.0 du 2026-12-15 (CHANGELOG).

**Prix.** Auto-hébergement gratuit ; Dograh Cloud cité à 0,01 $/min plus les fournisseurs de modèles (source tierce). Coût réel : opérateur + modèles. Par défaut la plateforme utilise des clés auto-générées et la pile LLM/TTS/STT de Dograh, avec un solde de crédits (le CHANGELOG mentionne l'affichage du solde du compte Dograh en auto-hébergé).

**Open source.** Oui pour l'édition communautaire : BSD-2-Clause vérifiée (copyright 2025 Zansat Technologies Private Limited). Il existe un sous-module privé 'ee' (dograh-ee) et une offre Enterprise sous licence.

**Limites connues.**

- Télémétrie activée par défaut (ENABLE_TELEMETRY vaut true dans docker-compose.yaml), désactivable.
- Le démarrage rapide ouvre un tunnel public trycloudflare.com vers l'API et laisse l'inscription ouverte : à fermer avant tout usage réel (README).
- Par défaut les modèles sont ceux de Dograh, donc pas 100 % local sans reconfiguration avec ses propres clés.
- Projet jeune : copyright 2025, premier SDK publié en avril 2026 ; beaucoup de contenu web à son sujet vient de son propre blog.
- Reste à construire : moins que pour un framework nu (interface, SDK d'appel sortant et intégrations sont fournis), mais il faut toujours un opérateur, ses clés, le scénario d'appel et le lien avec l'orchestrateur.

**Preuves d'usage.** Badges Product Hunt dans le README ; aucun client nommé ni étude de cas indépendante trouvés. Développement actif (version 1.55.0 le 2026-12-15).

**Sources.**

- <https://raw.githubusercontent.com/dograh-hq/dograh/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/dograh-hq/dograh/main/.gitmodules> — Fichier du dépôt (lu dans cette session)
- <https://raw.githubusercontent.com/dograh-hq/dograh/main/CHANGELOG.md> — CHANGELOG (lu dans cette session)
- <https://raw.githubusercontent.com/dograh-hq/dograh/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/dograh-hq/dograh/main/docker-compose.yaml> — Fichier du dépôt (lu dans cette session)
- <https://pypi.org/pypi/dograh-sdk/json> — PyPI JSON


### jambonz

Lien : <https://jambonz.org>

**Ce qu'il fait réellement.** Plateforme de téléphonie programmable (CPaaS auto-hébergeable), pas un framework d'agent : elle se place entre le réseau téléphonique (SIP) et votre application, qui répond par des 'verbes' JSON via webhook ou WebSocket. API REST pour lancer des appels sortants, choix libre des fournisseurs STT/TTS/LLM. Le serveur de fonctionnalités nécessite un serveur SIP drachtio, FreeSWITCH et MySQL (rapporté). Versions lues : jambonz-feature-server 0.9.15 (package.json, date non vérifiée) ; @jambonz/sdk 0.13.1 du 2026-11-30.

**Prix.** Page de prix officielle (rapportée) : auto-hébergé à 7 $ par session ou forfait de 2 000 $ pour sessions illimitées ; clé d'essai d'un mois limitée à 10 sessions, hors production ; cloud facturé par session simultanée (8 $ à 5 $). Pas de facturation à la minute. S'y ajoutent le trunk SIP et les fournisseurs STT/TTS/LLM.

**Open source.** Code sur GitHub sous MIT (vérifié pour jambonz-feature-server, copyright 2018-2024 FirstFive8). Mais une licence commerciale a été introduite le 2026-01-20 et la doc d'auto-hébergement indique qu'une clé de licence liée au nom de domaine est requise ; l'éditeur dit que la version open source continue de recevoir correctifs et sécurité, les nouveautés arrivant d'abord dans la version commerciale (rapporté).

**Limites connues.**

- Statut de licence ambigu pour un auto-hébergement gratuit en 2026 : à clarifier avant de s'engager (voir conflits).
- Infrastructure lourde pour un usage personnel (SIP, FreeSWITCH, base de données).
- Ne fournit ni la logique d'agent ni les modèles ; la fonction Krisp demande une licence séparée (RNNoise est l'alternative libre).
- Reste à construire : toute la couche agent, ou la brancher sur un autre framework.

**Preuves d'usage.** Positionné pour les fournisseurs d'IA conversationnelle et les campagnes d'appels sortants ; aucune référence client vérifiée dans cette session. SDK npm actif (50 versions depuis février 2026).

**Sources.**

- <https://raw.githubusercontent.com/jambonz/jambonz-feature-server/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/jambonz/jambonz-feature-server/main/package.json> — Fichier du dépôt (lu dans cette session)
- <https://registry.npmjs.org/@jambonz%2Fsdk> — Registre npm
- <https://jambonz.org/pricing> — Page de prix officielle
- <https://jambonz.org/blog/why-were-introducing-a-commercial-license> — Blog officiel
- <https://docs.jambonz.org/self-hosting/overview/licensing> — Doc officielle


### Fonoster

Lien : <https://github.com/fonoster/fonoster>

**Ce qu'il fait réellement.** Plateforme open source de téléphonie programmable ('alternative à Twilio') recentrée sur les agents vocaux. Deux modes : 'Autopilot', où l'agent est un fichier YAML (STT, voix, LLM, prompt, outils, base de connaissances, transferts), et 'Voice Applications', où votre code reçoit une session WebSocket par appel (say, gather, playDtmf, transfer, audio brut). Le SDK permet de lancer un appel (calls.createCall). Utilisable en cloud ou sur ses propres serveurs via Docker. Dernière version : 0.71.0 du 2026-12-19 (npm, 351 versions depuis 2021).

**Prix.** Cœur gratuit en auto-hébergement ; Fonoster Cloud existe (tarif non recherché). Coût réel : trunk SIP + fournisseurs STT/TTS/LLM (l'exemple du README utilise Deepgram et OpenAI).

**Open source.** Oui, MIT vérifiée (copyright 2026 Fonoster Inc).

**Limites connues.**

- Avertissement en tête du README : 'Major upgrades underway', ruptures de compatibilité et instabilité attendues, contributions suspendues.
- Écosystème plus petit que LiveKit ou Pipecat (commentaire tiers).
- Les modèles de l'exemple sont des API tierces ; aucun mode entièrement local documenté dans le README.
- Reste à construire : trunk et numéro, scénario d'appel, détection de répondeur (non vue dans le README), lien avec l'orchestrateur.

**Preuves d'usage.** Projet ancien (paquets npm depuis 2021) et très actif en décembre 2026, mais en pleine refonte déclarée. Aucun client nommé trouvé.

**Sources.**

- <https://raw.githubusercontent.com/fonoster/fonoster/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/fonoster/fonoster/main/README.md> — README (lu dans cette session)
- <https://registry.npmjs.org/@fonoster%2Fsdk> — Registre npm


### AVR (Agent Voice Response) sur Asterisk

Lien : <https://www.agentvoiceresponse.com/>

**Ce qu'il fait réellement.** Ensemble de conteneurs Docker qui branche un PBX Asterisk (protocole AudioSocket, natif depuis Asterisk 18) sur des services ASR, LLM et TTS interchangeables, appelés par URL HTTP en streaming. 'avr-core' reçoit le flux audio d'Asterisk et enchaîne transcription, LLM et synthèse ; des variantes speech-to-speech existent (OpenAI Realtime, Ultravox) ainsi qu'un exemple avec l'ASR libre Vosk. Une interface web (avr-app) et un Asterisk préconfiguré sont fournis. La téléphonie passe par votre Asterisk et son trunk SIP.

**Prix.** Gratuit ('free for personal and commercial use' selon le site). Coût réel : trunk SIP sur Asterisk + fournisseurs ASR/LLM/TTS.

**Open source.** Partiellement : avr-infra et avr-app sont sous MIT (vérifié pour avr-infra), mais le composant central avr-core est distribué comme image Docker et son code source est indiqué propriétaire par le wiki du projet (rapporté). Le dépôt avr-core n'a pas été trouvé sur GitHub brut dans cette session.

**Limites connues.**

- Le cœur n'est pas auditable ni modifiable : dépendance à une image Docker fermée.
- Images déclarées pour linux/x86_64.
- Aucune documentation officielle d'appel sortant trouvée ; le mécanisme sous-jacent serait un 'originate' Asterisk à écrire soi-même.
- Demande de savoir administrer Asterisk (dialplan, PJSIP, trunk).

**Preuves d'usage.** Aucune preuve de production trouvée. Version et date de l'image avr-core non vérifiées. Un projet voisin, AVA (AI Voice Agent for Asterisk, MIT selon la recherche), documente des campagnes sortantes avec ARI originate et détection de répondeur : non vérifié sur source primaire.

**Sources.**

- <https://raw.githubusercontent.com/agentvoiceresponse/avr-infra/main/LICENSE.md> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/agentvoiceresponse/avr-infra/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/agentvoiceresponse/avr-infra/main/docker-compose-openai.yml> — Fichier du dépôt (lu dans cette session)
- <https://wiki.agentvoiceresponse.com/> — Wiki officiel
- <https://github.com/hkjarral/AVA-AI-Voice-Agent-for-Asterisk/blob/main/docs/Configuration-Reference.md> — Doc d'un projet tiers


### Kyutai : Unmute, Kyutai STT/TTS, Moshi, Pocket TTS

Lien : <https://github.com/kyutai-labs/unmute>

**Ce qu'il fait réellement.** Unmute enveloppe n'importe quel LLM texte avec le STT et le TTS de Kyutai pour une conversation vocale à faible latence, via un client navigateur en WebSocket ; son API est partiellement compatible avec l'API Realtime d'OpenAI. Kyutai STT : modèle 'stt-1b-en_fr' anglais et français, 0,5 s de délai, avec VAD sémantique ; un GPU L40S sert 64 connexions simultanées. Moshi : modèle speech-to-speech full-duplex (latence pratique d'environ 200 ms sur GPU L4). Pocket TTS : synthèse sur CPU (100 M de paramètres, environ 200 ms avant le premier son, clonage de voix, français pris en charge). Aucun de ces projets ne fournit de connexion téléphonique : il faut les brancher dans LiveKit ou Pipecat, ou écrire le pont soi-même. Versions : moshi 0.2.13 (2026-02-12), pocket-tts 4.0.1 (2026-10-21).

**Prix.** Gratuit. Coût réel = matériel : Unmute exige un GPU CUDA d'au moins 16 Go de VRAM (LLM 6,1 Go + STT 2,5 Go + TTS 5,3 Go) ; Moshi en PyTorch demande 24 Go. Location GPU rapportée chez RunPod (relevé du 2026-12-18) : L4 0,69 $/h (environ 504 $/mois en continu), RTX 4090 0,89 $/h (environ 650 $), L40S 1,09 $/h (environ 796 $). Pocket TTS tourne sur 2 cœurs CPU.

**Open source.** Oui : Unmute sous MIT (vérifié) ; code Moshi et STT/TTS sous MIT (Python) et Apache (Rust) ; poids des modèles sous CC-BY 4.0 (README).

**Limites connues.**

- Unmute : x86_64 uniquement, Linux ou WSL, pas de Mac ; latence TTS d'environ 750 ms sur un seul L40S contre 450 ms avec plusieurs GPU (README).
- Aucune intégration téléphonie officielle trouvée, ni plugin Kyutai dédié pour LiveKit ou Pipecat.
- Moshi : pas de quantification en PyTorch, donc GPU de 24 Go ; langues prises en charge non vérifiées dans cette session.
- Un GPU allumé en continu coûte plusieurs centaines de dollars par mois, hors de proportion pour quelques appels par semaine.

**Preuves d'usage.** Kyutai fait tourner le site de démonstration unmute.sh avec ces composants (serveur Rust, Docker Swarm, LLM GPT OSS 120B via OpenRouter, d'après le README). Aucune preuve d'usage en téléphonie trouvée.

**Sources.**

- <https://raw.githubusercontent.com/kyutai-labs/unmute/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/kyutai-labs/unmute/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/kyutai-labs/delayed-streams-modeling/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/kyutai-labs/moshi/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/kyutai-labs/pocket-tts/main/README.md> — README (lu dans cette session)
- <https://pypi.org/pypi/moshi/json> — PyPI JSON
- <https://pypi.org/pypi/pocket-tts/json> — PyPI JSON
- <https://hackceleration.com/labs/runpod-pricing> — Site tiers de suivi de prix


### faster-whisper

Lien : <https://github.com/SYSTRAN/faster-whisper>

**Ce qu'il fait réellement.** Réimplémentation de Whisper sur CTranslate2, annoncée jusqu'à 4 fois plus rapide que openai/whisper à précision égale, avec quantification 8 bits sur CPU et GPU. C'est un moteur de transcription par segments, pas un STT en flux natif : pour du temps réel, le README renvoie à des projets tiers (WhisperLive, whisper_streaming). Dernière version : 1.2.1 du 2025-10-31.

**Prix.** Gratuit. Tourne sur CPU (petits modèles) ou GPU NVIDIA ; les bancs du README sont faits sur une RTX 3070 Ti 8 Go.

**Open source.** Oui, MIT vérifiée (copyright 2023 SYSTRAN).

**Limites connues.**

- Pas de streaming natif : un guide tiers note que Whisper large-v3 est précis mais ne diffuse pas en flux, ce qui ajoute de la latence dans un appel.
- Aucune version depuis plus de 13 mois (2025-10-31) : stable mais peu actif.
- L'audio téléphonique à bande étroite n'est pas traité spécifiquement dans le README.

**Preuves d'usage.** Très utilisé comme moteur par d'autres projets cités dans son README. Paquets temps réel dérivés actifs : whisperlivekit 0.2.28 (2026-11-22), RealtimeSTT 1.2.0 (2026-11-11).

**Sources.**

- <https://raw.githubusercontent.com/SYSTRAN/faster-whisper/master/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://pypi.org/pypi/faster-whisper/json> — PyPI JSON
- <https://raw.githubusercontent.com/SYSTRAN/faster-whisper/master/README.md> — README (lu dans cette session)
- <https://www.assemblyai.com/blog/top-open-source-stt-options-for-voice-applications> — Blog d'un éditeur STT


### Kokoro-82M

Lien : <https://github.com/hexgrad/kokoro>

**Ce qu'il fait réellement.** Petit modèle de synthèse vocale (82 millions de paramètres) à poids ouverts, sortie audio à 24 kHz, utilisable sur CPU ; il figure parmi les services TTS intégrés de Pipecat. Dernière version du paquet officiel : kokoro 0.9.4 du 2025-04-05 ; le portage kokoro-onnx est à 0.6.1 (2026-08-19).

**Prix.** Gratuit. Vitesse sur CPU variable selon les bancs tiers : facteur temps réel de 0,47 à 0,67 dans deux bancs, mais 0,91 à 0,93 (à peine plus rapide que la parole) sur un serveur sans GPU dans un troisième.

**Open source.** Oui, Apache-2.0 pour le code (vérifié) et pour les poids (README).

**Limites connues.**

- Français faible : une seule voix française, moins de 11 heures de données d'entraînement, note B- dans la liste officielle des voix (rapporté).
- Aucune version du paquet officiel depuis 20 mois (2025-04-05).
- Pas de clonage de voix mentionné dans le README.

**Preuves d'usage.** Largement cité dans les comparatifs 2026 comme le meilleur petit modèle sous licence permissive ; pas de preuve de production téléphonique trouvée.

**Sources.**

- <https://raw.githubusercontent.com/hexgrad/kokoro/main/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/hexgrad/kokoro/main/README.md> — README (lu dans cette session)
- <https://pypi.org/pypi/kokoro/json> — PyPI JSON
- <https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md> — Fiche officielle du modèle
- <https://dev.to/obole/kokoro-82m-computed-slower-than-it-spoke-piper-tts-was-87-to-93-times-faster-3lgh> — Billet de développeur


### Autres briques ouvertes repérées (Silero VAD, Smart Turn, Piper, Chatterbox, NeMo/Parakeet)

Lien : <https://github.com/pipecat-ai/smart-turn>

**Ce qu'il fait réellement.** Composants complémentaires. Silero VAD : détection d'activité vocale, moins d'1 ms par tranche sur un cœur CPU, version 6.3 (2026-11-23). Smart Turn v3 (Pipecat/Daily) : modèle de détection de fin de tour d'environ 8 M de paramètres, 23 langues dont le français, tourne sur CPU. Piper : TTS léger sur CPU, piper-tts 1.9.2 (2026-12-15). Chatterbox (Resemble AI) : TTS avec clonage de voix, dernier paquet 0.1.7 (2026-03-26). NVIDIA NeMo (modèles Parakeet) : nemo-toolkit actif (version du 2026-12-17).

**Prix.** Gratuits. Silero VAD, Smart Turn et Piper tournent sur CPU ; Parakeet et Chatterbox visent le GPU.

**Open source.** Silero VAD : MIT (vérifié). Smart Turn : BSD-2-Clause (vérifié). Piper : GPL-3.0-or-later (métadonnée PyPI), licence copyleft à prendre en compte. Chatterbox : MIT selon son README. NeMo : licence non vérifiée dans cette session.

**Limites connues.**

- Chatterbox : le README annonce qu'à partir d'août 2026 le projet est une 'recherche retirée', non maintenue, laissée en archive sans support ni mises à jour.
- Piper est sous GPL-3.0-or-later, plus contraignante que MIT ou Apache.
- Ce sont des briques : aucune ne gère un appel à elle seule.

**Preuves d'usage.** Silero VAD et Smart Turn sont intégrés dans Pipecat (README Pipecat) ; pas de preuve de production téléphonique vérifiée.

**Sources.**

- <https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md> — README (lu dans cette session)
- <https://raw.githubusercontent.com/snakers4/silero-vad/master/LICENSE> — Fichier LICENSE (lu dans cette session)
- <https://raw.githubusercontent.com/resemble-ai/chatterbox/master/README.md> — README (lu dans cette session)
- <https://pypi.org/pypi/piper-tts/json> — PyPI JSON
- <https://pypi.org/pypi/silero-vad/json> — PyPI JSON


### Constats

- **prouvé** — Deux frameworks sont à la fois sous licence permissive et très activement maintenus : LiveKit Agents (Apache-2.0, version 1.9.6 du 2026-12-18) et Pipecat (BSD-2-Clause, version 1.19.0 du 2026-12-18). Ce sont les deux bases réalistes pour un agent téléphonique auto-hébergé. <https://pypi.org/pypi/livekit-agents/json> <https://pypi.org/pypi/pipecat-ai/json> <https://raw.githubusercontent.com/livekit/agents/main/LICENSE> <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/LICENSE>
- **prouvé** — Vocode est abandonné de fait : dernière version stable le 2024-06-17, dernière pré-version le 2024-08-07, et le README cherche des mainteneurs. <https://pypi.org/pypi/vocode/json> <https://raw.githubusercontent.com/vocodedev/vocode-core/main/README.md>
- **prouvé** — Aucun de ces outils ne donne accès au réseau téléphonique : il faut toujours un opérateur tiers (trunk SIP ou CPaaS comme Twilio, Telnyx, Plivo, Daily) et un numéro. 'Auto-hébergé' ne veut donc jamais dire 'sans fournisseur externe' pour un vrai appel. <https://raw.githubusercontent.com/livekit/sip/main/README.md> <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/README.md> <https://raw.githubusercontent.com/bolna-ai/bolna/master/README.md> <https://raw.githubusercontent.com/TEN-framework/ten-framework/main/ai_agents/agents/examples/voice-assistant-sip-twilio/README.md>
- **prouvé** — Des exemples officiels d'appel sortant existent déjà : LiveKit (outbound-caller-python avec détection de messagerie et transfert, plus AMD et DTMF dans la doc) et Pipecat (exemples téléphonie et IVRNavigator pour traverser un serveur vocal). L'appel sortant lui-même n'est pas à inventer. <https://raw.githubusercontent.com/livekit-examples/outbound-caller-python/main/README.md> <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/README.md> <https://docs.livekit.io/telephony/features/answering-machine-detection/>
- **rapporté** — Trois projets présentés comme 'open source' ne le sont que partiellement : TEN Framework (Apache 2.0 avec clauses interdisant l'hébergement sur appareils d'utilisateurs finaux et la concurrence avec Agora), AVR (cœur avr-core distribué en image Docker, code indiqué propriétaire) et jambonz (code MIT mais licence commerciale et clé de licence pour l'auto-hébergement depuis janvier 2026). <https://raw.githubusercontent.com/TEN-framework/ten-framework/main/LICENSE> <https://wiki.agentvoiceresponse.com/> <https://jambonz.org/blog/why-were-introducing-a-commercial-license> <https://docs.jambonz.org/self-hosting/overview/licensing>
- **prouvé** — Dograh est la plateforme 'clé en main' la plus complète du lot (interface, SDK d'appel sortant, MCP), bâtie sur un fork de Pipecat sous BSD-2-Clause ; mais elle active la télémétrie par défaut, ouvre un tunnel public et l'inscription au démarrage rapide, utilise par défaut les modèles et crédits de Dograh, et contient un sous-module Enterprise privé. <https://raw.githubusercontent.com/dograh-hq/dograh/main/.gitmodules> <https://raw.githubusercontent.com/dograh-hq/dograh/main/README.md> <https://raw.githubusercontent.com/dograh-hq/dograh/main/docker-compose.yaml> <https://raw.githubusercontent.com/dograh-hq/dograh/main/CHANGELOG.md>
- **rapporté** — La seule mesure externe trouvée sur un scénario de négociation par téléphone (arXiv 2611.19118, 77 appels simulés par système, en espagnol) montre des limites nettes : 2,4 à 3,1 s d'attente médiane avant la réponse utile, 12,6 à 13 % d'erreurs sur les montants dictés pour les pipelines Pipecat et LiveKit (contre 2,86 % pour le modèle vocal d'OpenAI testé), et avec les réglages par défaut des coupures à presque chaque acquiescement, parfois interprété à tort comme un accord. Réserves : test sans réseau téléphonique, un seul locuteur enregistré, auteur industriel, chiffres lus via résumé de recherche. <https://arxiv.org/abs/2611.19118>
- **rapporté** — Faire tourner toute la pile en local avec des modèles ouverts exige un GPU : au moins 16 Go de VRAM pour Unmute, 24 Go pour Moshi en PyTorch. Un GPU loué en continu coûte environ 500 à 800 $ par mois (L4 à L40S chez RunPod, relevé du 2026-12-18). <https://raw.githubusercontent.com/kyutai-labs/unmute/main/README.md> <https://raw.githubusercontent.com/kyutai-labs/moshi/main/README.md> <https://hackceleration.com/labs/runpod-pricing>
- **rapporté** — Pour un usage personnel (quelques appels par semaine), l'auto-hébergement des modèles n'est pas rentable : les estimations rapportées situent le seuil de rentabilité d'un GPU dédié vers 6 750 à 10 000 minutes d'appel par mois, et un déploiement tiers chiffre la pile STT + LLM + TTS à environ 0,029 $/min. Le schéma économique raisonnable est donc : orchestration open source auto-hébergée, modèles en API. Les fourchettes de coût par minute publiées se contredisent (0,01-0,04 $ contre 0,07-0,15 $). <https://meetrix.io/blogs/ai-phone-agent-cost/> <https://www.layer3labs.io/guides/self-hosted-voice-agent-stack> <https://cerebrium.ai/resources/voice-ai-agent-cost-per-minute> <https://beeznez.com/self-hosted-ai-voice-agent-cost/>
- **prouvé** — Pour le français, les briques ouvertes vérifiées sont : Kyutai STT 'stt-1b-en_fr' (anglais + français), Pocket TTS (français, CPU, clonage de voix) et Smart Turn v3 (23 langues dont le français). Kokoro n'a qu'une voix française notée B-. <https://raw.githubusercontent.com/kyutai-labs/delayed-streams-modeling/main/README.md> <https://raw.githubusercontent.com/kyutai-labs/pocket-tts/main/README.md> <https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md> <https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md>
- **prouvé** — Plusieurs modèles ouverts souvent recommandés stagnent ou sont retirés : faster-whisper sans version depuis le 2025-10-31, paquet kokoro sans version depuis le 2025-04-05, et Chatterbox déclaré 'retired research, no longer maintained' depuis août 2026 dans son propre README. <https://pypi.org/pypi/faster-whisper/json> <https://pypi.org/pypi/kokoro/json> <https://raw.githubusercontent.com/resemble-ai/chatterbox/master/README.md>
- **prouvé** — Ce qui reste à construire soi-même pour 'appeler un hôtel', quel que soit le framework : contrat opérateur et numéro, exposition réseau (IP publique et ports SIP, ou URL publique pour les WebSockets), prompt d'objectif et outils de l'agent, déclenchement de l'appel par l'orchestrateur et retour d'un résultat structuré, gestion des répondeurs et serveurs vocaux, transcription, reprises sur échec. Aucun des projets étudiés ne fournit le lien avec un orchestrateur de type Claude Code ; Dograh est le seul à exposer un serveur MCP. <https://raw.githubusercontent.com/livekit/sip/main/README.md> <https://raw.githubusercontent.com/bolna-ai/bolna/master/README.md> <https://raw.githubusercontent.com/dograh-hq/dograh/main/README.md>
- **rapporté** — Obligation légale à intégrer dans le script d'appel : selon plusieurs articles juridiques français, l'article 50 du règlement européen sur l'IA s'applique depuis le 2026-08-02 et impose d'informer la personne qu'elle parle à une IA au plus tard lors de la première interaction. Sources secondaires, texte officiel non lu. <https://www.journaldunet.com/intelligence-artificielle/1553327-ai-act-a-compter-du-2-aout-2026-le-droit-de-savoir-qui-ou-quoi-a-produit-l-information/> <https://silexo.fr/article/226/article-50-de-lia-act-obligations-de-transparence-mode-demploi>
- **rapporté** — Bolna : les chiffres d'usage (plus de 200 000 appels par jour, plus de 1 000 entreprises) et la levée de 6,3 M$ concernent la plateforme hébergée fermée ; le dépôt ouvert ne contient que l'orchestration et se déclare en recherche de mainteneurs. <https://techcrunch.com/2026/01/20/bolna-nabs-6-3-million-from-general-catalyst-for-its-india-focused-voice-orchestration-platform/> <https://www.bolna.ai/newsroom/entrackr-voice-ai-startup-bolna-raises-63-mn-in-seed-round-led-by-general-catalyst> <https://raw.githubusercontent.com/bolna-ai/bolna/master/README.md>
- **rapporté** — Risques de sécurité propres à l'auto-hébergement relevés : avis PYSEC-2026-2878 sur l'exposition publique du point /ws téléphonie du runner de développement Pipecat, et démarrage rapide de Dograh avec tunnel public et inscription ouverte. <https://osv.dev/vulnerability/PYSEC-2026-2878> <https://raw.githubusercontent.com/dograh-hq/dograh/main/README.md>
- **prouvé** — Limite de méthode : seuls les fichiers GitHub bruts (LICENSE, README, fichiers de version), PyPI et npm ont été lus directement. Les docs des éditeurs, pages de prix, arXiv et blogs n'ont été vus qu'à travers des résumés de recherche. Aucun appel réel n'a été passé ni aucun outil installé : tout est preuve documentaire.

### Cherché, non trouvé

- Aucune preuve indépendante d'un agent open source auto-hébergé ayant réussi une vraie négociation téléphonique avec un hôtel (early check-in, parking, bagages) sur le réseau téléphonique réel.
- Aucun client nommé ni étude de cas de production pour Pipecat, Dograh, TEN Framework, Fonoster, AVR ou jambonz auto-hébergé.
- Aucune confirmation par OpenAI de l'affirmation de LiveKit sur le mode vocal de ChatGPT ; aucune critique indépendante détaillée de la charge d'exploitation de LiveKit auto-hébergé.
- Aucune intégration téléphonie officielle pour Kyutai Unmute ou Moshi, ni plugin Kyutai dédié pour LiveKit ou Pipecat.
- Aucune documentation officielle AVR sur l'appel sortant ; version et date de l'image avr-core non vérifiées ; dépôt source avr-core introuvable.
- Version et date de TEN Framework sur une source primaire (absent de PyPI et npm, releases GitHub inaccessibles) ; dates de version de jambonz-feature-server.
- Tarifs de terminaison vers la France chez Twilio ou Telnyx ; règles ARCEP sur la présentation et l'authentification du numéro pour des appels sortants via un trunk étranger.
- Page de prix officielle de Daily (PSTN), de Deepgram et de Cartesia : seuls des chiffres repris par des blogs tiers ont été vus.
- État de maintenance de Kokoro en 2026 au-delà des dates PyPI ; langues prises en charge par Moshi.
- Détection de répondeur dans Fonoster, Bolna et AVR (non vue dans leurs README).
- Texte officiel du règlement IA (article 50) et lignes directrices de la Commission : non lus, seulement des commentaires.

### Contradictions entre sources

- jambonz : le dépôt GitHub est sous MIT (LICENSE vérifié) et l'éditeur dit que la version open source continue, mais la doc d'auto-hébergement indique qu'une clé de licence payante liée au domaine est requise. Il n'est pas établi si un auto-hébergement gratuit à partir du code MIT reste pleinement fonctionnel fin 2026.
- jambonz, prix : la page officielle indique 7 $ par session ; des sites tiers écrivent 7 $ par mois ; d'autres le listent comme gratuit (ils visent probablement la licence du code).
- Bolna, opérateurs : le README du dépôt ne liste que Twilio et Plivo (Exotel et Vonage 'coming soon') ; la doc de la plateforme liste Plivo, Telnyx, Twilio, Exotel, Vobiz, Vonage et tout opérateur SIP. La doc décrit vraisemblablement la plateforme hébergée, pas le dépôt.
- LiveKit, réduction de bruit en auto-hébergé : la doc parle d'annulation côté client WebRTC et d'ai-coustics avec sa propre clé ; une réponse de la communauté dit que la réduction de bruit est réservée au cloud ; un autre message dit que les plugins ne sont pas verrouillés mais que l'authentification passe par LiveKit Cloud par défaut.
- Coût par minute d'une pile auto-hébergée : 0,01 à 0,04 $ selon certaines sources, 0,07 à 0,15 $ selon d'autres (hypothèses différentes sur les modèles et le taux d'utilisation du GPU).
- TEN Framework, dernière version : 0.11.77 (2026-11-24) selon deux sites, 0.11.75 selon un troisième, 0.11.66 (mai 2026) selon un quatrième.
- Vocode, dernière version : 17 juin 2024 selon certains, 7 août 2024 selon d'autres. PyPI tranche : 0.1.113 stable le 2024-06-17, 0.1.114a2 en pré-version le 2024-08-07.
- Pipecat, version : un blog donne v1.13.0 du 2026-10-19 comme dernière version ; PyPI montre 1.19.0 du 2026-12-18 (le blog est périmé).
- Kokoro sur CPU : facteur temps réel de 0,47 à 0,67 dans deux bancs, 0,91 à 0,93 dans un troisième ; nombre de langues 9 ou 10 selon les sources.
- Chatterbox : le haut du README annonce l'arrêt du projet et dit que Resemble AI ne vend plus de synthèse vocale, alors que plus bas le même README renvoie encore vers un service TTS payant de Resemble.
- Prix RunPod du GPU L4 : 0,49 $ ou 0,59 $/h dans d'anciens relevés, 0,69 $/h dans le relevé du 2026-12-18.
- Twilio Elastic SIP Trunking sortant USA : 0,010 $/min selon certaines sources, 0,013 $/min selon d'autres.

## C. Opérateurs et ponts entre un agent et le téléphone


### Twilio (Programmable Voice, Elastic SIP Trunking, ConversationRelay / Media Streams)

Lien : <https://www.twilio.com/en-us/voice/pricing/fr>

**Ce qu'il fait réellement.** Operateur programmable : loue des numeros, emet/recoit des appels RTC par API REST + webhooks, expose l'audio en flux (Media Streams) ou via un relais STT/TTS (ConversationRelay), et vend du trunk SIP. Ne fournit pas l'agent conversationnel lui-meme : il faut brancher un moteur vocal. Sert de couche transport a la plupart des outils de cette categorie (CallMe, OpenClaw voice-call, Hermes telephony, agent-hotline, ElevenLabs).

**Prix.** Sortant USA/Canada : 0,0140 USD/min (fichier tarifaire Twilio). France (page Twilio FR) : numero local 1,35 USD/mois, entrant 0,0100 USD/min ; sortant vers fixe francais 0,0187 USD/min ; vers mobile francais 0,1603 USD/min, mais 0,0404 USD/min si l'appel part d'une origine EEE (tarification selon l'identifiant d'appelant). Trunk SIP France : origination locale 0,0060 USD/min, terminaison a partir de 0,0147 USD/min, mobile 0,1563 USD/min (page indiquee a jour aout 2026). ConversationRelay : a partir de 0,07 USD/min en plus de la voix (page Twilio). Media Streams : 0,0044 USD/min (sources tierces uniquement). Cout total reel = transport + STT + LLM + TTS.

**Open source.** Non (service proprietaire). Le serveur MCP @twilio-alpha/mcp est sous licence MIT.

**Limites connues.**

- Compte d'essai : appels sortants uniquement vers des numeros verifies, quota voix de 75 minutes (docs Twilio, via recherche).
- Numero francais : dossier reglementaire obligatoire. Particulier : piece d'identite + adresse en France avec justificatif (facture, avis d'imposition, quittance, titre de propriete) ; entreprise : Kbis ou SIREN/SIRET. Boites postales et adresses virtuelles refusees.
- Conditions Twilio France : les numeros mobiles francais sont reserves aux communications interpersonnelles ; appels automatises et trafic sortant unidirectionnel interdits dessus. Numeros verts non disponibles aux particuliers.
- Appeler un mobile francais avec un identifiant d'appelant hors EEE coute environ 4 fois plus cher (0,1603 contre 0,0404 USD/min).
- Un numero neuf n'a pas d'historique et peut etre etiquete spam ; l'attestation STIR/SHAKEN n'empeche pas l'etiquetage (blogs d'editeurs, non verifie sur source primaire).

**Preuves d'usage.** Operateur utilise comme transport par les outils examines dans cette session (README de CallMe, OpenClaw voice-call, Hermes telephony, agent-hotline). Aucune etude de cas independante recherchee.

**Sources.**

- <https://www.twilio.com/en-us/voice/pricing/fr> — page tarifaire officielle (lue via moteur de recherche)
- <https://www.twilio.com/content/dam/twilio-com/pricing-data/en/csv/PMded94a0dae30eaaec0f115f22859bd38_OutboundVoicePricing.csv> — fichier tarifaire officiel (extrait via recherche)
- <https://help.twilio.com/articles/223183188-Origin-Based-Pricing-for-European-destinations> — centre d'aide officiel
- <https://www.twilio.com/en-us/sip-trunking/pricing/fr> — page tarifaire officielle
- <https://www.twilio.com/en-us/guidelines/fr/regulatory> — documentation reglementaire officielle
- <https://www.twilio.com/en-us/legal/service-country-specific-terms/france-phone-numbers> — conditions contractuelles officielles
- <https://www.twilio.com/en-us/products/conversational-ai/pricing> — page tarifaire officielle
- <https://www.twilio.com/docs/usage/trials> — documentation officielle


### Telnyx (Voice API / Call Control, trunk SIP, serveur MCP)

Lien : <https://telnyx.com/pricing/voice-api>

**Ce qu'il fait réellement.** Operateur programmable equivalent a Twilio : numeros, appels sortants/entrants par API (Call Control v2), trunk SIP. Publie un serveur MCP local dont les outils de controle d'appel incluent 'Make outbound phone calls' ; son connecteur heberge 'AI Connector' est en lecture seule et ne peut pas appeler.

**Prix.** Voice API : 0,002 USD/min de frais de plateforme + trunk SIP sortant a partir de 0,005 USD/min, soit environ 0,007 USD/min vers les USA ; numero local US 1,00 USD/mois. Tarifs France et Canada : non trouves dans cette session.

**Open source.** Non (service). Paquet npm @telnyx/mcp sous MIT (v0.1.0, publie le 2026-04-02, une seule version).

**Limites connues.**

- Numero francais : adresse en France + justificatif de moins de 3 mois ; particulier : piece d'identite ou passeport ; entreprise : certificat d'immatriculation ; l'utilisateur final doit etre physiquement present en France (page d'exigences Telnyx, via recherche).
- Tarifs par pays absents des pages renvoyees par la recherche : a lire sur la grille 'rates by country'.
- Le serveur MCP ne fait que declencher l'appel ; il ne tient pas la conversation.

**Preuves d'usage.** Recommande par le README de CallMe ('~$0.007/min' contre '~$0.014/min' pour Twilio) et utilise par agent-hotline (cyberhunter73) et OpenClaw voice-call.

**Sources.**

- <https://telnyx.com/pricing/voice-api> — page tarifaire officielle (via recherche)
- <https://telnyx.com/pricing/elastic-sip> — page tarifaire officielle
- <https://support.telnyx.com/en/articles/1311445-france-did-requirements> — support officiel
- <https://developers.telnyx.com/docs/development/mcp/local-mcp> — documentation officielle (via recherche)
- <https://registry.npmjs.org/@telnyx/mcp> — registre npm (interroge directement)


### Plivo (Voice API, Zentrunk SIP)

Lien : <https://www.plivo.com/voice/pricing/fr/>

**Ce qu'il fait réellement.** Operateur programmable : appels par API vocale et trunk SIP (Zentrunk). L'un des trois fournisseurs pris en charge par le plugin voice-call d'OpenClaw et par AgentLine.

**Prix.** USA : sortant local 0,0115 USD/min, entrant 0,0055 USD/min, numero local 0,50 USD/mois (comparatifs tiers). Zentrunk : a partir de 0,0046 USD/min sortant US. France (page voix Plivo) : fixe 0,0530 USD/min, mobile 0,3030 USD/min, 0,0195 USD/min depuis une origine EEE ; la page trunk SIP France donne d'autres chiffres (local des 0,0160, mobile des 0,0391 USD/min). Canada : non trouve.

**Open source.** Non

**Limites connues.**

- Les deux pages Plivo sur la France se contredisent (tarifs et prise en charge de l'entrant).
- Pieces exigees pour un numero francais : non trouvees.

**Sources.**

- <https://www.plivo.com/voice/pricing/fr/> — page tarifaire officielle (via recherche)
- <https://www.plivo.com/sip-trunking/pricing/fr/> — page tarifaire officielle (via recherche)
- <https://www.cekura.ai/blogs/twilio-alternatives> — comparatif tiers


### Vonage (Voice API)

Lien : <https://www.vonage.com/communications-apis/voice/pricing/>

**Ce qu'il fait réellement.** Operateur programmable (API voix). Aucun des outils 'telephone pour agent' examines ici ne le cite comme fournisseur.

**Prix.** USA : chiffres contradictoires selon les sources : sortant des 0,00849 USD/min (lecture tierce d'octobre 2026), environ 0,0139 USD/min (autres comparatifs), 0,01446 USD/min vers les USA depuis une origine internationale (page Vonage). France et Canada : non trouves (tarifs par pays via l'API Pricing ou l'export CSV du tableau de bord).

**Open source.** Non

**Limites connues.**

- Tarifs France non obtenus ; page tarifaire jugee illisible par certaines sources tierces.
- Exigences pour numeros francais : non recherchees avec succes.

**Sources.**

- <https://www.vonage.com/communications-apis/voice/pricing/> — page tarifaire officielle (via recherche)
- <https://developer.vonage.com/en/api/pricing> — documentation officielle
- <https://superdupr.com/blog/twilio-alternatives> — comparatif tiers


### SignalWire (voix, SIP, AI Agent Runtime)

Lien : <https://signalwire.com/pricing>

**Ce qu'il fait réellement.** Operateur programmable avec API compatible Twilio et un runtime d'agent vocal facture a la minute. Fournisseur par defaut d'AgentLine.

**Prix.** USA : sortant 0,0080 USD/min, entrant 0,0066 USD/min ; appels SIP 0,003 USD/min (source tierce). AI Agent Runtime : 0,16 USD/min incluant STT, LLM et TTS, transport facture a part. France et Canada : non trouves (pages limitees aux numeros US).

**Open source.** Non (service)

**Limites connues.**

- Tarifs hors USA non publies sur les pages renvoyees par la recherche.
- Exigences pour numeros francais : non trouvees.

**Sources.**

- <https://signalwire.com/pricing> — page tarifaire officielle (via recherche)
- <https://signalwire.com/c/voice-ai-pricing> — page editeur


### OpenClaw voice-call (@openclaw/voice-call)

Lien : <https://docs.openclaw.ai/plugins/voice-call>

**Ce qu'il fait réellement.** Plugin officiel d'OpenClaw qui passe des appels RTC via Twilio (Programmable Voice + Media Streams), Telnyx (Call Control v2) ou Plivo. Peut appeler un TIERS : l'action initiate_call prend un numero 'to' et un mode ('notify' ou 'conversation') ; en mode conversation une voix temps reel tient l'echange, guidee par un 'brief' par appel (tache, contexte, approbations ; valeur par defaut 'no spending or commitments beyond the task') et pilotable en cours d'appel (steer_call). Les rappels d'un numero appele sont acceptes pendant 60 minutes et prennent un message pour le proprietaire.

**Prix.** Plugin gratuit. Couts reels = operateur (voir Twilio/Telnyx/Plivo) + fournisseur de voix temps reel/STT/TTS choisi (non chiffre dans le README).

**Open source.** Code publie dans le depot openclaw/openclaw ; licence non verifiee dans cette session (le champ licence du registre npm est vide).

**Limites connues.**

- Exige une URL de webhook publique (options publicUrl, tunnel ou tailscale).
- Le README ne decrit aucune liste blanche pour les appels sortants (seul l'entrant a 'inboundPolicy: allowlist').
- Tickets GitHub : latence de premiere reponse d'environ 3 s car la synthese vocale est produite entierement avant envoi (#42159) ; 2 a 3 s de latence en plus au premier tour (#85847) ; audio hache par derive du cadenceur, environ 9,5 % (#119070) ; message d'accueil coupe et raccrochage 5 s apres chaque reponse (#158262) ; delais de transcription temps reel OpenAI sur flux Twilio (#75197). Statut actuel de ces tickets non verifie.
- Detection de messagerie vocale uniquement pour Twilio et desactivee par defaut.
- Apres redemarrage de la passerelle, un compte rendu en attente est marque en echec et non renvoye.

**Preuves d'usage.** Developpement tres actif (238 versions npm, publication le jour meme) et nombreux tickets d'utilisateurs decrivant des appels Twilio reels. Aucun retour d'experience trouve sur un appel a un hotel ou un restaurant.

**Sources.**

- <https://raw.githubusercontent.com/openclaw/openclaw/main/extensions/voice-call/README.md> — README officiel (lu directement)
- <https://registry.npmjs.org/@openclaw/voice-call> — registre npm (interroge directement)
- <https://docs.openclaw.ai/plugins/voice-call> — documentation officielle (via recherche)
- <https://github.com/openclaw/openclaw/issues/42159> — ticket GitHub (via recherche)
- <https://github.com/openclaw/openclaw/issues/119070> — ticket GitHub (via recherche)


### AgentLine (agentline.cloud, depot AgentLineHQ/AgentLine)

Lien : <https://agentline.cloud/>

**Ce qu'il fait réellement.** API telephonique pour agents, en version hebergee ou auto-hebergee : numero, appels sortants et entrants RTC, SMS, DTMF/SVI, transcriptions, via REST ou MCP (14 outils dont make_outbound_call, push_call_context, get_call_transcript, hangup_call). Peut appeler un TIERS et tenir la conversation : chaine integree 'Deepgram STT -> semantic turn-taking -> OpenAI-compatible LLM -> Cartesia TTS'. Un mode relais optionnel pousse chaque tour de parole vers un agent local par WebSocket. Transport : SignalWire par defaut, Twilio, Plivo ou Telnyx.

**Prix.** Heberge : 20 USD/mois (1 numero US ou Canada, 110 minutes, 400 SMS) ; minute supplementaire 0,12 USD ; numero supplementaire 3 USD/mois ; numero UK 5 USD par 30 jours ; essai 7 jours avec 10 minutes. Auto-heberge : logiciel gratuit, on paie operateur, STT, TTS et LLM.

**Open source.** Oui, licence MIT ('Copyright (c) 2026 AgentLine').

**Limites connues.**

- Numeros limites aux USA, Canada et Royaume-Uni ; aucune information trouvee sur des appels sortants vers la France ni sur leurs tarifs.
- Le README ne decrit ni garde-fous ni gestion du consentement.
- Auto-hebergement : Python 3.12+, PostgreSQL, Redis, Docker et cles de plusieurs fournisseurs.
- Pas de numero de version ni d'etiquette de stabilite dans le README ; presque toutes les informations viennent de l'editeur ; aucune revue independante trouvee.

**Preuves d'usage.** Aucune preuve independante trouvee. Publication 'Show HN' datant d'environ six mois.

**Sources.**

- <https://raw.githubusercontent.com/AgentLineHQ/AgentLine/main/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/AgentLineHQ/AgentLine/main/LICENSE> — fichier LICENSE (lu directement)
- <https://agentline.cloud/pricing> — page tarifaire editeur (via recherche)
- <https://docs.agentline.cloud/introduction> — documentation editeur (via recherche)


### Hermes Agent : skill officiel 'telephony' et plugins communautaires (hermes-phone, hermes-phone-agent)

Lien : <https://hermes-agent.nousresearch.com/docs/user-guide/skills/optional/productivity/productivity-telephony>

**Ce qu'il fait réellement.** Skill optionnel de Hermes Agent : achete et suit un numero Twilio, envoie des SMS/MMS, passe un appel Twilio direct a sens unique (TwiML Say ou MP3, touches DTMF), et delegue les appels conversationnels a Bland.ai ou Vapi avec une consigne de tache. Peut donc joindre un TIERS (exemples du skill : rendez-vous chez le dentiste, reservation d'un diner), mais c'est Bland ou Vapi qui tient la conversation : le skill precise que le STT/TTS de Hermes n'est pas 'a full duplex phone conversation engine'. Le plugin communautaire hermes-phone relie Twilio a OpenAI Realtime, avec approbation humaine et liste blanche de numeros.

**Prix.** Skill gratuit ; aucun prix dans le document. hermes-phone annonce environ 0,014 USD/min (Twilio US sortant) + 0,15 USD/min suppose pour l'audio OpenAI Realtime.

**Open source.** Oui (dans le depot NousResearch/hermes-agent) ; licence non verifiee dans cette session.

**Limites connues.**

- Pas de reponse aux appels entrants en temps reel.
- SMS entrants par interrogation periodique, pas par webhook : 'it is not instant push delivery'.
- Comptes d'essai Twilio et regles regionales limitent les destinataires.
- Certains services refusent les numeros VoIP pour la double authentification.
- Necessite un compte Bland ou Vapi pour toute conversation reelle.

**Preuves d'usage.** Aucun retour d'experience trouve sur un appel reel a un commerce.

**Sources.**

- <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/optional-skills/productivity/telephony/SKILL.md> — fichier SKILL.md officiel (lu directement)
- <https://hermesagent.com/marketplace/hermes-phone> — fiche de place de marche (via recherche)
- <https://github.com/kfairley9999/hermes-phone-agent> — depot GitHub (via recherche)


### Serveur MCP Vapi

Lien : <https://docs.vapi.ai/sdk/mcp-server>

**Ce qu'il fait réellement.** Serveur MCP heberge (https://mcp.vapi.ai/mcp) qui permet a Claude Code de creer des assistants vocaux, des numeros et de lancer un appel sortant avec create_call ('Start an outbound call immediately or on a schedule'). Peut appeler un TIERS : la conversation est tenue par l'assistant Vapi, pas par Claude Code, qui ne fait que configurer, declencher puis lire le resultat.

**Prix.** Environ 0,05 USD/min de plateforme, plus ligne telephonique, modele et voix (sources tierces, novembre 2026). Aucun prix sur la page MCP de Vapi.

**Open source.** Client MCP publie sur npm (@vapi-ai/mcp-server 0.5.1, 2026-12-15) ; licence non indiquee ; plateforme proprietaire.

**Limites connues.**

- create_phone_number ne fournit qu'un numero US gere par Vapi.
- Le README ne decrit aucune restriction ni verification sur les numeros appeles.
- Prix a la minute non confirme sur une page Vapi dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> — README officiel (lu directement)
- <https://docs.vapi.ai/sdk/mcp-server> — documentation officielle (via recherche)
- <https://registry.npmjs.org/@vapi-ai/mcp-server> — registre npm (interroge directement)
- <https://dev.to/voygr/placecall-vs-bland-vapi-and-retell-outbound-calls-to-businesses-priced-per-result-5fd3> — article d'un concurrent


### Serveur MCP ElevenLabs (outil d'appel sortant)

Lien : <https://github.com/elevenlabs/elevenlabs-mcp>

**Ce qu'il fait réellement.** Declenche un appel sortant via un agent ElevenLabs deja configure : parametres agent_id, agent_phone_number_id, to_number ; detecte si le numero passe par Twilio ou un trunk SIP. Peut appeler un TIERS ; la conversation est tenue par l'agent ElevenLabs, pas par Claude Code. Observation de session : le connecteur ElevenLabs heberge charge ici liste un outil nomme agents_outbound_call (non appele, comportement non verifie).

**Prix.** Consomme des credits ElevenLabs ; palier gratuit de 10 000 credits par mois selon le README. Prix a la minute d'un appel : non recherche dans cette categorie. Le README d'agent-hotline cite un abonnement Starter a environ 6 USD/mois (tarifs publics du 2026-10-14, presentes comme hypotheses).

**Open source.** Serveur MCP local sous MIT (PyPI elevenlabs-mcp 0.12.2, 2026-08-04) ; plateforme proprietaire.

**Limites connues.**

- Necessite un numero Twilio ou un trunk SIP relie a ElevenLabs et un agent preconfigure.
- La description de l'outil precise qu'il ne doit etre utilise que sur demande explicite de l'utilisateur et qu'il peut engendrer des couts.
- Le README officiel actuel ne mentionne pas les appels sortants et declare le serveur local obsolete au profit d'un serveur heberge avec OAuth.

**Sources.**

- <https://glama.ai/mcp/servers/elevenlabs/elevenlabs-mcp/tools/make_outbound_call> — annuaire MCP tiers decrivant le serveur officiel (via recherche)
- <https://raw.githubusercontent.com/elevenlabs/elevenlabs-mcp/main/README.md> — README officiel (lu directement)
- <https://pypi.org/pypi/elevenlabs-mcp/json> — registre PyPI (interroge directement)


### Serveurs MCP Retell AI (communautaires) et Bland AI (heberge)

Lien : <https://www.bland.ai/blog/what-is-an-mcp-calling-tool>

**Ce qu'il fait réellement.** Retell : plusieurs serveurs MCP communautaires exposent un outil de creation d'appel (retell_create_phone_call : appel d'un numero cible depuis un numero enregistre avec un agent configure). Bland : serveur MCP heberge a api.bland.ai/v1/mcp, authentifie par jeton d'organisation. Dans les deux cas l'appel peut viser un TIERS et la conversation est tenue par l'agent de la plateforme.

**Prix.** Non trouve dans cette session pour l'une ou l'autre plateforme.

**Open source.** Retell : serveurs communautaires (par exemple @jesec/retellai-mcp-server 1.5.0, licence ISC, derniere publication 2025-09-17). Bland : proprietaire.

**Limites connues.**

- Aucun serveur MCP publie par Retell lui-meme n'est apparu dans les resultats ; qualite et maintenance des serveurs communautaires variables, certains ont plus d'un an.
- Bland : noms d'outils publies mais pas leurs parametres, selon une revue tierce.
- Un serveur communautaire marque l'appel sortant comme action destructive car facturee et irreversible.
- Les regles de consentement et d'horaires d'appel ne sont pas modelisees par ces serveurs.

**Sources.**

- <https://registry.npmjs.org/@jesec/retellai-mcp-server> — registre npm (interroge directement)
- <https://glama.ai/mcp/servers/itsanamune/retellsimp/tools/retell_create_phone_call> — annuaire MCP tiers
- <https://www.webfuse.com/mcp/voice-agents> — revue tierce
- <https://www.bland.ai/ai-phone-number/claude-phone-calls> — page marketing editeur


### Serveur MCP Twilio Alpha (@twilio-alpha/mcp)

Lien : <https://github.com/twilio-labs/mcp>

**Ce qu'il fait réellement.** Expose l'ensemble des API REST publiques de Twilio comme outils MCP, filtrables par --services et --tags. Permet a un agent de declencher ou modifier un appel par API, mais ne contient aucun moteur de conversation : le README ne mentionne ni TwiML ni voix temps reel.

**Prix.** Gratuit ; couts Twilio habituels.

**Open source.** Oui, MIT.

**Limites connues.**

- Derniere publication npm le 2025-07-07 (version 0.7.0) : aucune version depuis environ 17 mois.
- Presente comme alpha / apercu developpeur au lancement (avril 2025) ; sortie de l'apercu non confirmee.
- Le README recommande de ne pas faire tourner de serveurs MCP communautaires a cote, pour limiter le risque d'acces non autorise aux donnees Twilio.
- Sans filtrage, le nombre d'outils depasse les limites de contexte du modele.

**Sources.**

- <https://raw.githubusercontent.com/twilio-labs/mcp/main/README.md> — README officiel (lu directement)
- <https://registry.npmjs.org/@twilio-alpha/mcp> — registre npm (interroge directement)
- <https://twilio.com/en-us/blog/introducing-twilio-alpha-mcp-server> — blog officiel (via recherche)


### Services heberges 'appelle un commerce pour moi' via MCP : CallForMe, PlaceCall, DialMCP, ClawCall

Lien : <https://callforme.tel/>

**Ce qu'il fait réellement.** Services cles en main : l'agent (Claude Code, Codex, etc.) transmet une consigne par MCP, le service appelle un TIERS (un commerce) avec son propre assistant vocal et renvoie resultat et transcription. PlaceCall : outils suggest_places, place_call, get_call_result, answer_question ; l'appel annonce par defaut au nom de qui il est passe et que la ligne est enregistree. DialMCP : presente le numero de l'utilisateur, verifie par SMS, comme identifiant d'appelant. Aucun n'exige de compte operateur.

**Prix.** CallForMe : 1 USD par appel decroche (2 premieres minutes incluses) puis 0,40 USD/min, 30 minutes maximum, appels non decroches gratuits (site officiel). PlaceCall : 0,10 USD par appel ayant obtenu un resultat, gratuit sinon. DialMCP : gratuit pendant le lancement (communique de mai 2026), offre payante annoncee. ClawCall : 8,99 USD/mois apres essai de 30 appels ou 30 minutes (pages de concurrents ou de l'editeur).

**Open source.** Non. Le depot PlaceCall ne contient que les instructions du skill et l'empaquetage ; licence non indiquee.

**Limites connues.**

- Destinations limitees aux USA (PlaceCall : 'US destinations only' ; ClawCall : numeros +1) ou USA et Canada (CallForMe, DialMCP). Aucun ne couvre la France d'apres les sources trouvees.
- PlaceCall : langues autres que l'anglais en 'best-effort'.
- DialMCP : appels de 6 minutes par defaut, plafonnes a 10.
- Informations surtout issues des editeurs ou de pages de concurrents ; prix contradictoires entre annuaires.
- L'utilisateur ne controle ni la voix ni le modele.

**Sources.**

- <https://raw.githubusercontent.com/voygr-tech/placecall/main/README.md> — README editeur (lu directement)
- <https://callforme.tel/guides/give-claude-a-phone> — site editeur (via recherche)
- <https://www.webull.com/news/15309954153325568> — communique de presse relaye
- <https://www.bland.ai/compare/agent-phone-plan> — comparatif d'un concurrent


### CallMe (ZeframLou/call-me)

Lien : <https://github.com/ZeframLou/call-me>

**Ce qu'il fait réellement.** Plugin Claude Code qui appelle le PROPRIETAIRE quand l'agent a fini, est bloque ou a besoin d'une decision. Outils initiate_call, continue_call, speak_to_user, end_call. Le destinataire est fixe par CALLME_USER_PHONE_NUMBER ('Your phone number to receive calls') ; aucun outil ne prend de numero de destination : il n'appelle pas de tiers.

**Prix.** D'apres le README : sortant Telnyx environ 0,007 USD/min ou Twilio environ 0,014 USD/min ; numero environ 1 USD/mois (Telnyx) ou 1,15 USD/mois (Twilio) ; STT environ 0,006 USD/min ; TTS environ 0,02 USD/min ou gratuit avec Kokoro ; total environ 0,03 a 0,04 USD/min avec la synthese OpenAI.

**Open source.** Oui, MIT (fiche claudepluginhub, v1.0.3).

**Limites connues.**

- Appelle uniquement le proprietaire.
- Necessite un compte operateur, une cle OpenAI et un tunnel ngrok.
- Entrant absent du projet d'origine (ajoute partiellement par des forks).

**Preuves d'usage.** Plusieurs forks publics (achiit, soothslayer, SoLoVisionLLC) et un service heberge distinct au nom voisin (CallMeMCP, radres/call-me), lui aussi limite au proprietaire.

**Sources.**

- <https://raw.githubusercontent.com/ZeframLou/call-me/main/README.md> — README officiel (lu directement)
- <https://www.claudepluginhub.com/plugins/zeframlou-callme> — annuaire de plugins (via recherche)


### agentring (mutonby/agentring)

Lien : <https://agentring.io/>

**Ce qu'il fait réellement.** Fait sonner le telephone du PROPRIETAIRE par VoIP dans une application dediee ; une voix IA explique pourquoi l'agent appelle et renvoie la transcription (outils send_message, get_replies, call). Le proprietaire peut aussi appeler ses agents. Aucun numero de telephone, aucun acces au reseau telephonique : ne peut pas appeler un tiers.

**Prix.** Heberge : offre gratuite avec 1 telephone, 10 minutes d'appel par mois, 100 messages par jour. Auto-heberge : gratuit, avec son propre projet Firebase et une cle de voix IA.

**Open source.** Oui, Apache-2.0.

**Limites connues.**

- Proprietaire uniquement ; la fiche Play Store precise qu'il n'utilise pas de numeros de telephone.
- Sur iPhone avec relais auto-heberge, l'application ne recoit appels et messages que lorsqu'elle est ouverte.
- Projet qualifie de 'a young project', teste surtout sur un Pixel 6.
- Relais auto-heberge mono-utilisateur.

**Sources.**

- <https://raw.githubusercontent.com/mutonby/agentring/main/README.md> — README officiel (lu directement)
- <https://play.google.com/store/apps/details?id=dev.agentring.app&hl=en_US> — fiche Play Store (via recherche)


### agent-hotline (deux projets homonymes : neanicc et cyberhunter73)

Lien : <https://github.com/neanicc/agent-hotline>

**Ce qu'il fait réellement.** neanicc : appelle et envoie des SMS au PROPRIETAIRE uniquement ('Hotline calls and texts only your number') quand Claude Code ou Codex a besoin de lui, via ElevenLabs Agents sur un numero Twilio. cyberhunter73 : numero pour un agent local (LiveKit SIP + Telnyx + Claude Agent SDK + faster-whisper + Kokoro), approbation vocale en entrant et appels sortants pour des evenements pre-autorises ; outil mono-operateur.

**Prix.** neanicc : environ 12 a 14 USD/mois pour 60 minutes et 200 SMS (tarifs publics du 2026-10-14, 'assumptions, not quotes'). cyberhunter73 : non chiffre.

**Open source.** Oui, MIT pour les deux.

**Limites connues.**

- neanicc : 'nobody has run it on a live call yet' ; le Mac doit rester allume ; identification par numero d'appelant et code, pas par la voix.
- cyberhunter73 : 'It is not yet ready for a real call' ; les classes audio levent NotImplementedError ; l'agent ne peut pas declencher lui-meme un appel sortant.
- Aucun des deux n'est concu pour appeler un tiers.

**Sources.**

- <https://raw.githubusercontent.com/neanicc/agent-hotline/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/cyberhunter73/agent-hotline/main/README.md> — README (lu directement)


### agent-phone-call (cealer/agent-phone-call)

Lien : <https://github.com/cealer/agent-phone-call>

**Ce qu'il fait réellement.** Appels entre le PROPRIETAIRE et son agent sans reseau telephonique : serveur d'appel et moteur vocal sur un Mac, application Android reveillee par Firebase Cloud Messaging, audio WebRTC dans le reseau Tailscale, reconnaissance et synthese vocales locales (Whisper large-v3-turbo, Qwen3-TTS via MLX). 'There is no phone number to buy and no telephony provider' : ne peut pas joindre un tiers.

**Prix.** Gratuit (pas de numero, pas de cout a la minute) ; compte Tailscale gratuit et projet Firebase requis.

**Open source.** Oui, MIT.

**Limites connues.**

- Proprietaire uniquement, Android uniquement, Mac Apple Silicon requis (16 Go recommandes).
- 'not designed to be exposed to the internet'.
- Le jeton du telephone est compile dans l'APK.
- Aucun numero de version ni statut de publication.

**Sources.**

- <https://raw.githubusercontent.com/cealer/agent-phone-call/main/README.md> — README (lu directement)


### callbot (sivelswhy/callbot), base sur icoainc/phonebt

Lien : <https://github.com/sivelswhy/callbot>

**Ce qu'il fait réellement.** Application macOS (beta) qui transforme un Mac jumele a un iPhone en assistant telephonique : un agent local passe et recoit des appels sur la ligne cellulaire de l'iPhone via 'Appels sur d'autres appareils' (Continuite) dans FaceTime sur le Mac, ecoute, parle, navigue dans les menus vocaux et demande au proprietaire les informations manquantes. Audio : l'agent entend par capture de l'audio systeme (macOS 14.2+) et parle par le peripherique virtuel BlackHole 16ch utilise comme micro de FaceTime. Tout est local : Ollama (qwen3:8b), whisper.cpp (large-v3-turbo), synthese vocale de macOS. C'est le projet public le plus proche du chemin (c) pour appeler un TIERS.

**Prix.** Gratuit ; aucun cout a la minute (forfait mobile du proprietaire) ; aucune cle d'API.

**Open source.** Oui, Apache-2.0.

**Limites connues.**

- Beta : le README annonce des bogues et des changements de comportement entre versions.
- Les petits modeles locaux se trompent parfois (mauvaise touche de menu).
- Numerotation et touches passent par la fenetre d'appel du Mac via l'Accessibilite ; pendant un appel Continuite, les touches envoyees en Bluetooth sont ignorees.
- L'audio Bluetooth SCO direct est refuse par les versions recentes de macOS : seul le mode Continuite fonctionne.
- Teste sur un nombre limite de configurations ; aucune mesure de latence publiee.
- Aucune demonstration independante ni enregistrement d'appel trouve.

**Preuves d'usage.** Aucune. Affirmations des auteurs uniquement.

**Sources.**

- <https://raw.githubusercontent.com/sivelswhy/callbot/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/icoainc/phonebt/main/README.md> — README (lu directement)


### Famille facetime-bridge (kingbootoshi/facetime-bridge, data-facetime-voice, facetime-ai-agent, mac-picks-up)

Lien : <https://github.com/kingbootoshi/facetime-bridge>

**Ce qu'il fait réellement.** Ponts macOS qui pilotent FaceTime Audio par l'Accessibilite (sonder, appeler, decrocher) et routent l'audio par BlackHole : sortie FaceTime vers BlackHole 16ch pour l'ecoute, BlackHole 2ch comme micro pour la parole. Le pont de base n'inclut aucune IA et n'ouvre que le numero autorise unique. Les derives y branchent un moteur vocal : Hermes + Whisper local + voix systeme (data-facetime-voice), OpenAI Realtime + Codex (facetime-ai-agent), Gemini Live + Claude Code (mac-picks-up). Tous servent la conversation PROPRIETAIRE vers agent ; aucun ne documente d'appel a un tiers.

**Prix.** Gratuit ; couts du modele vocal choisi.

**Open source.** Oui : MIT pour facetime-bridge, facetime-ai-agent et mac-picks-up ; licence non indiquee pour data-facetime-voice. BlackHole est distribue a part sous GPLv3 ou licence commerciale.

**Limites connues.**

- Restreint a un appelant autorise : 'fail-closed to ONE authorized caller' ; facetime-ai-agent : 'Regular cellular/PSTN calls, business phone lines and outbound AI calling are outside the documented workflow'.
- Depend de l'interface privee de FaceTime : 'Apple can change private FaceTime UI and Accessibility labels'.
- 'macOS exposes no reachable semantic hangup control once the call banner disappears' : le raccrochage termine le processus Phone.
- Une mise a jour de macOS peut reinitialiser les reglages audio (mac-picks-up).
- Compte iCloud dedie recommande ; le Mac doit rester allume ; session unique.

**Preuves d'usage.** Usage personnel declare par les auteurs (appels reels proprietaire vers agent). Aucune verification independante.

**Sources.**

- <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/DATA-158/data-facetime-voice/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/BusyBee3333/facetime-ai-agent/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/kakarot0105/mac-picks-up/main/README.md> — README (lu directement)


### Passerelles Bluetooth mains libres (lzsnolimit/ai-caller, Hormold/agent-bluetooth ; Oh My Phone Use et Hologram signales)

Lien : <https://github.com/lzsnolimit/ai-caller>

**Ce qu'il fait réellement.** Un Mac, un ordinateur Linux ou une cle Bluetooth USB se fait passer pour un kit mains libres du telephone : l'IA compose depuis le vrai numero du proprietaire et parle a l'interlocuteur, donc a un TIERS, sans operateur cloud. ai-caller envoie l'audio a un modele vocal temps reel d'OpenAI ; agent-bluetooth transforme chaque appel en salle LiveKit ('call anyone from your real number', menus vocaux, reprise en main par un humain).

**Prix.** Logiciels gratuits ; cle Bluetooth d'environ 15 USD pour agent-bluetooth (description du depot) ; couts du modele vocal ; forfait mobile du proprietaire.

**Open source.** Oui, MIT pour ai-caller et agent-bluetooth.

**Limites connues.**

- ai-caller : 'This project is experimental' ; teste sur un seul modele de Mac (macOS 26.4) ; 'The AI cannot hang up by itself' ; un appel a la fois ; coupures audio possibles ; API et console sans authentification.
- agent-bluetooth : prise en charge de l'iPhone non indiquee ; SMS sur Android uniquement ; une seule cle Bluetooth testee.
- Aucun enregistrement ni video d'appel reel dans les README ; tableaux de tests des auteurs uniquement.
- Hologram et Oh My Phone Use ne sont connus ici que par un article secondaire et une fiche d'annuaire.
- Aucune mention des obligations legales (consentement, annonce d'enregistrement).

**Preuves d'usage.** Aucune preuve independante.

**Sources.**

- <https://raw.githubusercontent.com/lzsnolimit/ai-caller/main/README.md> — README (lu directement)
- <https://raw.githubusercontent.com/Hormold/agent-bluetooth/master/README.md> — README (lu directement)
- <https://agihunt.info/en/p/1a1e2342c4ab0e2dca180bb29be> — article secondaire
- <https://mcpservers.org/servers/getgate/oh-my-phone-use> — fiche d'annuaire MCP


### Constats

- **prouvé** — La plupart des petits outils 'telephone pour agent de code' n'appellent que le PROPRIETAIRE et ne peuvent pas joindre un hotel : CallMe (numero fixe par CALLME_USER_PHONE_NUMBER), agentring et agent-phone-call (VoIP sans numero de telephone), agent-hotline de neanicc ('calls and texts only your number'), famille facetime-bridge (un seul appelant autorise). <https://raw.githubusercontent.com/ZeframLou/call-me/main/README.md> <https://raw.githubusercontent.com/mutonby/agentring/main/README.md> <https://raw.githubusercontent.com/cealer/agent-phone-call/main/README.md> <https://raw.githubusercontent.com/neanicc/agent-hotline/main/README.md> <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/README.md>
- **prouvé** — Les outils documentes comme capables d'appeler un TIERS et de tenir la conversation sont : le plugin voice-call d'OpenClaw (mode conversation avec brief), AgentLine (chaine STT/LLM/TTS integree), les serveurs MCP de Vapi, ElevenLabs, Retell et Bland, le skill telephony de Hermes (qui delegue a Bland ou Vapi) et les services heberges CallForMe, PlaceCall, DialMCP et ClawCall. <https://raw.githubusercontent.com/openclaw/openclaw/main/extensions/voice-call/README.md> <https://raw.githubusercontent.com/AgentLineHQ/AgentLine/main/README.md> <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/optional-skills/productivity/telephony/SKILL.md> <https://raw.githubusercontent.com/voygr-tech/placecall/main/README.md>
- **prouvé** — Dans tous ces cas, ce n'est pas l'agent de code (Claude Code, Codex, Hermes) qui tient l'echange audio : il fournit une consigne, declenche l'appel, puis lit la transcription. Un moteur vocal temps reel distinct parle. Le skill Hermes l'ecrit explicitement : son STT/TTS n'est pas 'a full duplex phone conversation engine'. <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/optional-skills/productivity/telephony/SKILL.md> <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md> <https://glama.ai/mcp/servers/elevenlabs/elevenlabs-mcp/tools/make_outbound_call>
- **prouvé** — Le transport telephonique est bon marche vers l'Amerique du Nord : 0,0140 USD/min chez Twilio vers USA et Canada, environ 0,007 USD/min chez Telnyx vers les USA. Vers la France chez Twilio : 0,0187 USD/min vers un fixe, 0,1603 USD/min vers un mobile, ramene a 0,0404 USD/min si l'identifiant d'appelant est d'origine EEE. <https://www.twilio.com/en-us/voice/pricing/fr> <https://www.twilio.com/content/dam/twilio-com/pricing-data/en/csv/PMded94a0dae30eaaec0f115f22859bd38_OutboundVoicePricing.csv> <https://telnyx.com/pricing/voice-api> <https://help.twilio.com/articles/223183188-Origin-Based-Pricing-for-European-destinations>
- **rapporté** — Le cout total d'un appel conversationnel depasse nettement le seul transport : environ 0,03 a 0,04 USD/min pour CallMe (transport + STT + TTS OpenAI), environ 0,014 + 0,15 USD/min suppose pour hermes-phone avec OpenAI Realtime, 0,05 USD/min de plateforme Vapi hors modele et voix, 0,12 USD/min au-dela du forfait AgentLine, 0,16 USD/min pour le runtime IA de SignalWire hors transport, 0,07 USD/min pour ConversationRelay hors voix. <https://raw.githubusercontent.com/ZeframLou/call-me/main/README.md> <https://hermesagent.com/marketplace/hermes-phone> <https://agentline.cloud/pricing> <https://signalwire.com/c/voice-ai-pricing> <https://www.twilio.com/en-us/products/conversational-ai/pricing>
- **prouvé** — Obtenir un numero francais exige un dossier : chez Twilio, un particulier fournit une piece d'identite et un justificatif d'adresse en France (boites postales et adresses virtuelles refusees), une entreprise son Kbis ou SIREN/SIRET ; chez Telnyx, adresse en France avec justificatif de moins de 3 mois. Les conditions Twilio interdisent les appels automatises sur les numeros mobiles francais. <https://www.twilio.com/en-us/guidelines/fr/regulatory> <https://www.twilio.com/docs/phone-numbers/regulatory/faq> <https://www.twilio.com/en-us/legal/service-country-specific-terms/france-phone-numbers> <https://support.telnyx.com/en/articles/1311445-france-did-requirements>
- **rapporté** — Selon des sources secondaires francaises renvoyant au plan de numerotation de l'Arcep : depuis le 1er janvier 2023 les numeros en 01 a 05, 06, 07 et 09 ne peuvent pas etre presentes par des systemes automatises d'appel sauf exceptions, des prefixes dedies (numeros polyvalents verifies, par exemple 0162, 0163, 0270, 0948) etant prevus ; une exemption viserait les systemes contactant tres peu de numeros differents. Texte officiel non lu dans cette session, et l'application de ces regles a un agent personnel passant quelques appels n'est etablie par aucune source trouvee. <https://www.eloquant.com/reglementation-arcep-sur-les-appels-telephoniques/> <https://www.iagility.fr/a-chaque-type-de-numero-son-usage/> <https://skipcall.io/blog/numero-06-07>
- **rapporté** — Les services heberges cles en main qui appellent un commerce a la place de l'utilisateur sont limites aux destinations USA ou USA et Canada ; AgentLine ne propose que des numeros US, Canada et UK. Aucun service de ce type couvrant la France n'a ete trouve. <https://raw.githubusercontent.com/voygr-tech/placecall/main/README.md> <https://callforme.tel/guides/give-claude-a-phone> <https://www.webull.com/news/15309954153325568> <https://agentline.cloud/pricing>
- **prouvé** — Le plugin voice-call d'OpenClaw est activement maintenu (238 versions npm depuis le 2026-01-30, derniere publiee le 2026-12-19), mais des tickets GitHub documentent des defauts de qualite d'appel : 2 a 3 s de latence, audio hache, message d'accueil coupe, raccrochages intempestifs. Statut actuel de chaque ticket non verifie. <https://registry.npmjs.org/@openclaw/voice-call> <https://github.com/openclaw/openclaw/issues/42159> <https://github.com/openclaw/openclaw/issues/85847> <https://github.com/openclaw/openclaw/issues/119070> <https://github.com/openclaw/openclaw/issues/158262>
- **prouvé** — Le serveur MCP officiel de Twilio n'a plus ete publie depuis le 2025-07-07 (version 0.7.0) et n'expose que les API REST : il peut declencher un appel mais ne fournit aucune conversation. <https://registry.npmjs.org/@twilio-alpha/mcp> <https://raw.githubusercontent.com/twilio-labs/mcp/main/README.md>
- **rapporté** — Chemin macOS, conversation proprietaire vers agent : le routage FaceTime Audio + BlackHole (16ch en ecoute, 2ch comme micro) pilote par l'Accessibilite fonctionne d'apres plusieurs projets publics ; facetime-ai-agent declare avoir traite de vrais appels entrants avec parole bidirectionnelle, data-facetime-voice publie une latence de 1,0 a 2,0 s verifiee en reel a deux dates. Ce sont des declarations d'auteurs, sans verification independante. <https://raw.githubusercontent.com/BusyBee3333/facetime-ai-agent/main/README.md> <https://raw.githubusercontent.com/DATA-158/data-facetime-voice/main/README.md> <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/README.md>
- **rapporté** — Chemin macOS, appel a un TIERS par la ligne cellulaire de l'iPhone : des projets publics le revendiquent. callbot (beta) passe par la Continuite avec BlackHole 16ch comme micro de FaceTime ; phonebt, ai-caller et agent-bluetooth passent par le Bluetooth mains libres ; ai-caller indique un test Mac + iPhone reussi en appel sortant. Aucun enregistrement, aucune video ni aucun temoignage independant d'une vraie conversation avec un tiers n'a ete trouve. <https://raw.githubusercontent.com/sivelswhy/callbot/main/README.md> <https://raw.githubusercontent.com/icoainc/phonebt/main/README.md> <https://raw.githubusercontent.com/lzsnolimit/ai-caller/main/README.md> <https://raw.githubusercontent.com/Hormold/agent-bluetooth/master/README.md>
- **prouvé** — Le chemin macOS est fragile par construction : il depend de l'interface privee de FaceTime et de libelles d'Accessibilite qu'Apple peut modifier, macOS n'offre pas de commande de raccrochage accessible une fois la banniere disparue, une mise a jour peut reinitialiser les reglages audio, l'audio Bluetooth SCO direct est refuse par les macOS recents, et les touches DTMF envoyees en Bluetooth sont ignorees pendant un appel Continuite. <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/README.md> <https://raw.githubusercontent.com/kakarot0105/mac-picks-up/main/README.md> <https://raw.githubusercontent.com/sivelswhy/callbot/main/README.md>
- **incertain** — Aucune source trouvee ne decrit comment l'agent de Powlisher passe ses appels (operateur cloud, FaceTime Audio ou autre) : la recherche ciblee n'a rien renvoye a son sujet. <https://www.bland.ai/blog/can-claude-make-phone-calls> <https://www.kixie.com/sales-blog/can-claude-code-make-phone-calls/>
- **rapporté** — Contraintes pratiques et legales signalees : un compte d'essai Twilio ne peut appeler que des numeros verifies (docs Twilio) ; un numero neuf risque l'etiquette spam meme avec attestation STIR/SHAKEN (blogs d'editeurs) ; l'article 50 du reglement europeen sur l'IA imposerait depuis le 2 aout 2026 d'annoncer des le debut de l'appel que l'interlocuteur est une IA (blogs d'editeurs et de cabinets, texte primaire non lu). <https://www.twilio.com/docs/usage/trials> <https://telnyx.com/resources/stir-shaken-ai-agents> <https://www.famulor.io/blog/eu-ai-act-article-50-what-your-ai-phone-agent-must-say> <https://softcery.com/lab/eu-voice-ai-regulations-founders-guide>

### Cherché, non trouvé

- Tarifs Telnyx a la minute vers la France et vers le Canada, et prix mensuel d'un numero francais chez Telnyx (seuls les tarifs US sont apparus).
- Tarifs Vonage et SignalWire vers la France et le Canada ; pieces exigees pour un numero francais chez Vonage, SignalWire et Plivo.
- Tarif Plivo specifique au Canada.
- Prix de location d'un numero canadien chez chacun des operateurs.
- Texte officiel du plan de numerotation de l'Arcep (seuls des blogs et sites specialises ont ete obtenus) ; regles propres a la CNIL sur les appels passes par une IA et leur enregistrement.
- Toute demonstration independante (hors auteurs) d'un agent IA tenant une vraie conversation avec un tiers via FaceTime Audio ou la Continuite iPhone avec BlackHole ; aucun enregistrement ni video trouve.
- Tout detail technique public sur la facon dont l'agent de Powlisher passe ses appels.
- Retour d'experience reel d'un appel a un hotel ou a un restaurant passe avec le plugin voice-call d'OpenClaw, AgentLine ou le skill telephony de Hermes.
- AgentLine : possibilite et tarifs d'appels sortants vers la France ou d'autres pays hors USA, Canada et Royaume-Uni ; revue independante du service.
- Serveur MCP publie officiellement par Retell AI (seuls des serveurs communautaires sont apparus) ; tarifs a la minute de Retell et de Bland ; parametres des outils MCP de Bland.
- Tarif Twilio Media Streams sur une page Twilio (0,0044 USD/min n'apparait que dans des sources tierces).
- Prix a la minute de Vapi sur une page Vapi.
- Licence du plugin voice-call d'OpenClaw et du depot Hermes Agent (non verifiees dans cette session).
- Mesures de latence de callbot ; prise en charge de l'iPhone par agent-bluetooth ; page officielle ou documentation de Hologram.
- Service heberge de type 'appelle un commerce pour moi' couvrant les numeros francais.

### Contradictions entre sources

- Twilio, sortant vers la France : la page tarifaire voix indique 0,0187 USD/min (fixe) et 0,1603 USD/min (mobile) ; l'extrait fragmente du fichier CSV suggere environ 0,0147 et 0,1512 USD/min ; la page trunk SIP indique 0,0147 et 0,1563 USD/min. Produits differents (voix programmable contre trunk SIP) et extraction CSV incertaine.
- Twilio, sortant vers le Canada : 0,014 USD/min (fichier Twilio et majorite des sources) contre 'a partir de 0,01 USD/min' dans un blog tiers plus ancien ; un autre blog donne 0,013 USD/min pour les USA.
- Plivo France : la page voix donne fixe 0,0530 et mobile 0,3030 USD/min (0,0195 depuis l'EEE) ; la page trunk SIP donne local des 0,0160 et mobile des 0,0391 USD/min. La page voix dit l'entrant non pris en charge en France, la page de couverture SIP liste des tarifs entrants.
- Vonage, sortant USA : 0,00849 USD/min (lecture tierce d'octobre 2026) contre environ 0,0139 USD/min (autres comparatifs) contre 0,01446 USD/min depuis une origine internationale (page Vonage).
- Tarif SIP : une source tierce annonce 0,003 USD/min pour SignalWire ou Plivo, alors que Plivo Zentrunk est liste a partir de 0,0046 USD/min.
- AgentLine : 110 minutes incluses selon la page tarifaire contre 100 selon plusieurs billets du meme site ; credit offert de 2,20 USD (publication Show HN) contre essai de 7 jours avec 10 minutes (site).
- agentring : un extrait de recherche decrit le projet comme pre-version, Android uniquement et teste sur un seul telephone ; le README actuel le dit disponible sur Google Play et l'App Store (iOS 17+).
- CallForMe : 1 USD par appel decroche avec 2 minutes incluses puis 0,40 USD/min (site officiel) contre 5 minutes incluses puis 0,25 USD/min (annuaire tiers) ; credit de depart de 5 USD contre 10 USD.
- PlaceCall : 250 appels gratuits par nouveau compte selon une source contre les 10 premiers appels gratuits sur Apify selon le README.
- Arcep, seuil d'exemption des systemes automatises : 'au maximum 5 numeros differents' selon une source contre '5 numeros en 30 jours' selon une autre.
- Serveur MCP ElevenLabs : des annuaires tiers documentent un outil make_outbound_call dans le serveur officiel, alors que le README officiel actuel ne mentionne pas les appels sortants et declare le serveur local obsolete au profit d'un serveur heberge.
- OpenClaw voice-call : un blog tiers affirme que la configuration echoue si la cible du webhook est en boucle locale ou sur reseau prive, alors que le README officiel liste 'tailscale' parmi les modes d'exposition ; le ticket #95828 demande la configuration de region Twilio alors que le README actuel mentionne twilio.region.
- Statut du serveur MCP Twilio : presente comme alpha au lancement en avril 2025 ; le README actuel n'emploie le mot que dans le nom du paquet et aucune source recente ne confirme une sortie d'apercu.

## D. Cadre légal et réglementaire


### ARCEP — Plan national de numérotation (décision n° 2018-0881 modifiée par 2022-1583 et 2025-2215)

Lien : <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html>

**Ce qu'il fait réellement.** Règles françaises sur les numéros qui peuvent s'afficher comme identifiant d'appelant. Selon les extraits arcep.fr obtenus : (1) un numéro mobile 06/07 ne peut pas être utilisé avec un « système automatisé d'appels et d'envoi de messages » ; (2) un numéro mobile ne peut être présenté que depuis l'accès mobile qu'il identifie, ou par le service de communications interpersonnelles qui l'a attribué, et pas depuis un accès fixe à internet ; (3) les automates disposent de numéros dédiés : numéros polyvalents vérifiés (09 48 et 09 49 cités par la fiche Arcep) et numéros mobiles de longueur étendue 07000 à 07004 ; (4) ne relèvent pas d'un système automatisé les appels émis « individuellement, sans parallélisation possible et sur la commande explicite d'un humain pour chaque appel » ; (5) authentification : depuis le 1er janvier 2026, les opérateurs masquent un numéro mobile français non authentifié sur un appel venant de l'étranger et coupent les appels internationaux présentant un numéro fixe français non authentifié.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- Aucun texte ou prise de position Arcep trouvé sur le cas précis d'un agent conversationnel IA passant un appel unique pour un particulier.
- Le classement d'un agent qui compose seul est indéterminé : l'exclusion vise les appels passés « sur la commande explicite d'un humain pour chaque appel », condition qu'un agent autonome ne remplit pas forcément.
- Indépendamment de la notion d'automate, la règle « numéro mobile seulement depuis l'accès mobile qu'il identifie » empêche d'afficher son propre 06/07 depuis une plateforme vocale cloud, selon la fiche Arcep.
- Les listes de tranches viennent en partie de sources secondaires qui divergent (09 37/09 38 ou 09 37 à 09 39 pour les plateformes techniques ; liste des 12 préfixes de numéros polyvalents vérifiés).
- Les sources trouvées ne traitent pas l'usage d'un numéro étranger comme identifiant pour appeler une entreprise française.
- Textes non ouverts directement (hôtes bloqués) : les citations viennent des extraits de recherche. À vérifier sur la version en vigueur du plan.

**Preuves d'usage.** Twilio applique ces règles dans ses consignes France : numéros mobiles français limités à l'usage de personne à personne, appels sortants automatisés classés comme usage interdit, durée minimale d'usage de 72 heures, justificatifs d'entreprise (SIREN/SIRET) exigés.

**Sources.**

- <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html> — Fiche pratique officielle Arcep (extrait de recherche)
- <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/plan-de-numerotation-050922.html> — Communiqué officiel Arcep (septembre 2022)
- <https://www.arcep.fr/uploads/tx_gsavis/22-1583.pdf> — Décision Arcep n° 2022-1583 (extrait de recherche)
- <https://www.arcep.fr/uploads/tx_gspublication/consultation-plan-de-numerotation-2025_Annexe-1-modifiee-diff-officiel.pdf> — Annexe du plan de numérotation, version de consultation 2025 (Arcep)
- <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/plan-de-numerotation-021225.html> — Communiqué officiel Arcep (2 décembre 2025)
- <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/protection-des-consommateurs-290126.html> — Communiqué officiel Arcep (29 janvier 2026)
- <https://www.twilio.com/en-us/guidelines/fr/voice> — Documentation d'un opérateur CPaaS
- <https://selectra.info/telecom/actualites/marche/numeros-demarchage-0162-0948-automates> — Source secondaire (comparateur)


### France — enregistrement d'appels (CNIL/RGPD et Code pénal art. 226-1)

Lien : <https://www.cnil.fr/fr/cnil-direct/question/enregistrement-ou-ecoute-des-conversations-telephoniques-faut-il-informer-ses>

**Ce qu'il fait réellement.** Deux régimes distincts. Pour un organisme, la CNIL exige d'informer chaque interlocuteur au moment de l'appel : objectif, destinataires, droit d'opposition, droit d'accès. Pour toute personne, l'article 226-1 du Code pénal punit d'un an d'emprisonnement et de 45 000 euros d'amende le fait d'enregistrer sans consentement des paroles prononcées à titre privé ou confidentiel, avec volonté de porter atteinte à l'intimité de la vie privée ; le consentement est présumé si l'enregistrement est fait au vu et au su de la personne qui ne s'y oppose pas.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- Les pages CNIL trouvées visent les organismes et le lieu de travail ; aucune ne traite d'un particulier dont l'agent IA enregistre ou transcrit un appel.
- L'« exception domestique » du RGPD pour un usage strictement personnel n'est rapportée que par des sources secondaires ; aucune ne dit si elle tient lorsque l'audio et la transcription sont traités et stockés par une plateforme vocale tierce.
- La CNIL signale que la norme simplifiée NS 57 n'a plus de valeur juridique depuis le 25 mai 2018 et qu'une de ses pages est en cours de mise à jour.

**Preuves d'usage.** Sans objet.

**Sources.**

- <https://www.cnil.fr/fr/cnil-direct/question/enregistrement-ou-ecoute-des-conversations-telephoniques-faut-il-informer-ses> — Page officielle CNIL (extrait de recherche)
- <https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000049312755/2026-08-23> — Légifrance, Code pénal (extrait de recherche)
- <https://www.donneespersonnelles.fr/enregistrement-appels-telephoniques-rgpd> — Source secondaire (site juridique de vulgarisation)


### Union européenne — AI Act, article 50 (transparence) et Digital Omnibus (règlement (UE) 2026/1744)

Lien : <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50>

**Ce qu'il fait réellement.** L'article 50(1) impose aux fournisseurs de concevoir les systèmes d'IA destinés à interagir directement avec des personnes de sorte que celles-ci soient informées qu'elles interagissent avec une IA, sauf si c'est évident pour une personne raisonnablement bien informée, attentive et avisée. Les obligations de l'article 50 s'appliquent depuis le 2 août 2026. Le Digital Omnibus (règlement (UE) 2026/1744, publié au Journal officiel le 24 juillet 2026) a reporté les règles haut risque au 2 décembre 2027 et au 2 août 2028, mais pas l'article 50(1). Seule exception : le marquage lisible par machine de l'article 50(2), repoussé au 2 décembre 2026 pour les systèmes génératifs déjà sur le marché avant le 2 août 2026. L'article 2(10) écarte les obligations de déployeur pour les personnes physiques utilisant l'IA dans une activité purement personnelle et non professionnelle.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- L'obligation de 50(1) pèse sur le fournisseur du système, pas sur l'utilisateur ; aucune source trouvée ne dit qui est le « fournisseur » quand un particulier assemble lui-même son agent pour son seul usage.
- Aucune source trouvée ne traite le cas d'un agent personnel appelant un hôtel ou un restaurant ; les passages des lignes directrices sur les appels vocaux n'ont pas été récupérés.
- Les lignes directrices de la Commission (C/2026/6005, JO du 12 novembre 2026) ne sont pas contraignantes ; l'interprétation finale revient à la Cour de justice.
- Non vérifié : le Digital Omnibus modifie-t-il l'article 2(10) ?
- Les dates d'adoption du Digital Omnibus divergent selon les sources (voir conflits).

**Preuves d'usage.** Sans objet.

**Sources.**

- <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50> — Service officiel de la Commission (texte du règlement)
- <https://eur-lex.europa.eu/eli/reg/2026/1744/oj/eng> — EUR-Lex, Journal officiel (extrait de recherche)
- <https://transition-pathways.europa.eu/> (chemin omis : pris à tort pour une clé par le détecteur de secrets) — Site de la Commission européenne
- <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-2> — Service officiel de la Commission (texte du règlement)
- <https://eur-lex.europa.eu/eli/C/2026/6005/oj> — EUR-Lex (communication de la Commission)
- <https://www.gibsondunn.com/eu-ai-act-omnibus-agreement-postponed-high-risk-deadlines-and-other-key-changes/> — Cabinet d'avocats (source secondaire)


### États-Unis (fédéral) — FCC Declaratory Ruling 24-17 et TCPA (47 U.S.C. § 227)

Lien : <https://www.govinfo.gov/content/pkg/USCODE-2024-title47/html/USCODE-2024-title47-chap5-subchapII-partI-sec227.htm>

**Ce qu'il fait réellement.** La décision FCC 24-17 (adoptée le 2 février 2024, publiée et effective le 8 février 2024) confirme que les voix générées par IA sont des voix « artificielles » au sens du TCPA. Ce n'est pas une interdiction : ces appels suivent le régime existant des voix artificielles ou préenregistrées. Le texte de la loi vise trois catégories de lignes en (b)(1)(A) — lignes d'urgence, chambres de patients ou de résidents d'hôpitaux, établissements de soins et maisons de retraite, numéros de téléphonie cellulaire ou de radiomessagerie — et, en (b)(1)(B), les lignes résidentielles. Une ligne fixe d'entreprise ne figure pas dans ces catégories. En revanche, un numéro cellulaire reste couvert même s'il sert à une entreprise, et le consentement préalable y est requis quel que soit l'objet de l'appel.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- Aucun document de la FCC trouvé sur le cas d'un consommateur dont l'agent IA appelle une entreprise.
- La conclusion « ligne fixe d'entreprise non couverte » vient de la lecture du texte de loi et de sources de praticiens ; certains blogs soutiennent le contraire (voir conflits).
- Un appelant ne sait pas toujours si le numéro d'un petit hôtel ou d'un restaurant est une ligne cellulaire.
- La règle fédérale de divulgation IA proposée par la FCC (NPRM FCC 24-84, dossier CG 23-362) n'était pas finalisée fin novembre 2026 selon des sources secondaires ; statut non confirmé sur un document officiel.
- Les lois des États s'ajoutent au droit fédéral.

**Preuves d'usage.** Sans objet.

**Sources.**

- <https://www.govinfo.gov/content/pkg/USCODE-2024-title47/html/USCODE-2024-title47-chap5-subchapII-partI-sec227.htm> — U.S. Code, édition 2024 (govinfo, extrait de recherche)
- <https://www.wiley.law/alert-FCC-Extends-Regulatory-Reach-Over-AI-Announces-TCPA-Restrictions-Cover-AI-Generated-Voices-in-Outbound-Calls> — Cabinet d'avocats (Wiley)
- <https://www.mintz.com/insights-center/viewpoints/2776/2024-02-29-telephone-and-texting-compliance-news-regulatory-update> — Cabinet d'avocats (Mintz)
- <https://www.rosenberger.law/blog/tcpa-business-phone-numbers/> — Cabinet d'avocats (blog)
- <https://docs.fcc.gov/public/attachments/FCC-24-84A1.pdf> — Document officiel FCC
- <https://www.topcalls.ai/blog/fcc-ai-call-disclosure-rule-status> — Blog d'éditeur (source secondaire)


### États-Unis (États) — consentement à l'enregistrement et divulgation de l'IA

**Ce qu'il fait réellement.** Deux couches de droit étatique. Enregistrement : plusieurs États exigent le consentement de toutes les parties (liste de base rapportée : Californie, Floride, Illinois, Maryland, Massachusetts, Montana, New Hampshire, Pennsylvanie, Washington ; d'autres listes ajoutent Delaware, Nevada, Connecticut, Oregon). En Californie, le CIPA prévoit 5 000 dollars de dommages légaux par violation, et la décision Ambriz est rapportée comme admettant que le traitement en temps réel d'un appel par une IA puisse constituer une écoute même sans audio stocké. Divulgation : la loi californienne AB 2905 (en vigueur le 1er janvier 2025, Public Utilities Code § 2874) impose d'annoncer une voix générée ou modifiée par IA dans les messages préenregistrés d'automates d'appel ; l'Utah exige la divulgation quand la personne demande clairement si elle parle à un humain.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- Toutes les sources trouvées sont des blogs d'éditeurs ou de cabinets, pas les textes de loi.
- Le nombre d'États à consentement de toutes les parties varie selon les listes.
- La portée d'AB 2905 est disputée entre sources (appels sortants seulement ou toute direction) et son application à un agent conversationnel non préenregistré n'est pas établie par les sources trouvées.
- Les litiges rapportés (Otter, Pega) n'ont pas été confirmés sur des documents judiciaires.

**Preuves d'usage.** Sans objet.

**Sources.**

- <https://www.njbusiness-attorney.com/ai-call-recording-laws-explained/> — Cabinet d'avocats (blog)
- <https://www.telemarketing.com/blog/call-recording-laws-by-state/> — Source secondaire
- <https://www.getaira.io/resources/california-ai-voice-disclosure> — Blog d'éditeur (source secondaire)
- <https://www.plura.ai/articles/ai-voice-agent-disclosure-requirements> — Blog d'éditeur (source secondaire)


### Canada — CRTC, Règles sur les télécommunications non sollicitées (ADAD) et enregistrement d'appels

Lien : <https://crtc.gc.ca/eng/archive/2026/2026-132.htm>

**Ce qu'il fait réellement.** Les règles du CRTC encadrent les composeurs-messagers automatiques (ADAD), définis comme des équipements transmettant un message vocal préenregistré ou synthétisé. L'application de cette définition à un agent conversationnel IA n'est pas tranchée : l'avis de consultation CRTC 2026-132 (11 juin 2026) demande précisément si la définition couvre les voix synthétisées et l'IA, et si l'usage d'ADAD à des fins non commerciales doit rester réglementé. Interventions closes le 27 juillet 2026, répliques le 11 août 2026. Enregistrement : le Code criminel (art. 184(2)(a)) permet à un participant d'enregistrer sa propre conversation ; les entreprises restent soumises à la LPRPDE (information et consentement), selon le Commissariat à la protection de la vie privée.

**Prix.** Sans objet (réglementation).

**Open source.** Sans objet.

**Limites connues.**

- Aucune décision finale du CRTC trouvée sur la consultation 2026-132.
- Les règles actuelles sur les ADAD à des fins non commerciales (message d'identification en début d'appel) n'ont pas été récupérées dans le texte officiel.
- La règle du consentement d'une seule partie est rapportée par des sources secondaires ; le texte du Code criminel n'a pas été consulté.
- Aucune source ne traite d'un enregistrement fait par l'agent IA d'un particulier via une plateforme tierce.

**Preuves d'usage.** Sans objet.

**Sources.**

- <https://crtc.gc.ca/eng/archive/2026/2026-132.htm> — Avis officiel du CRTC (extrait de recherche)
- <https://www.m3aawg.org/sites/default/files/doc_files/m3aawg-crtc-2026-132-comments-july-24-2026.pdf> — Mémoire d'un intervenant (pas une décision)
- <https://frpc.net/wp-content/uploads/2026/09/2026-08-11-FRPC-2026-132-UTRs-Reply.pdf> — Mémoire d'un intervenant (pas une décision)
- <https://priv.gc.ca/en/privacy-topics/surveillance/02_05_d_14> — Commissariat à la protection de la vie privée du Canada
- <https://www.recordinglaw.com/canada/privacy/recording-phone-calls-canada/> — Source secondaire


### Conditions d'utilisation des plateformes vocales (ElevenLabs, Retell AI, Vapi, Bland, OpenAI, Twilio)

Lien : <https://elevenlabs.io/docs/eleven-agents/legal/disclosure-requirement>

**Ce qu'il fait réellement.** Les contrats reportent la conformité sur le client ; l'obligation de s'annoncer comme IA varie. ElevenLabs : sa documentation exige un avis, juste avant l'interaction, indiquant que l'utilisateur parle à une IA et que l'appel est enregistré ; ses conditions font du client le responsable de la légalité de l'enregistrement et des consentements. Retell AI : le client doit configurer l'agent pour divulguer sa nature d'IA là où la loi l'exige. Vapi : pas de clause de divulgation dans l'extrait de conditions obtenu ; son guide recommande de fixer une politique de divulgation et, à défaut, que l'agent ne prétende jamais être humain si on le lui demande ; un dispositif de consentement à l'enregistrement existe. OpenAI : ses conditions de service imposent d'indiquer clairement que la parole générée est produite par IA. Twilio : un tutoriel officiel recommande de toujours divulguer l'IA.

**Prix.** Sans objet ici (les prix des plateformes relèvent d'une autre catégorie).

**Open source.** Non (plateformes propriétaires).

**Limites connues.**

- Seuls des extraits des conditions ont été obtenus ; aucun contrat n'a été lu en entier.
- Bland : aucune source primaire ; une source secondaire rapporte une enquête TechCrunch de 2024 où le bot de démonstration niait être une IA, et des conditions qui n'imposaient pas la divulgation.
- La politique d'usage acceptable de Twilio sur la voix IA n'a pas été trouvée.
- Les fonctions de divulgation sont décrites comme configurables et non activées par défaut.
- Un blog de cabinet rapporte une plainte visant OpenAI et Twilio pour des violations du TCPA commises par leurs clients ; c'est une allégation, non confirmée ailleurs.

**Preuves d'usage.** Non évalué dans cette catégorie.

**Sources.**

- <https://elevenlabs.io/docs/eleven-agents/legal/disclosure-requirement> — Documentation officielle ElevenLabs (extrait de recherche)
- <https://elevenlabs.io/agents-terms> — Conditions officielles ElevenLabs (extrait de recherche)
- <https://www.retellai.com/legal/terms-of-service> — Conditions officielles Retell AI (extrait de recherche)
- <https://vapi.ai/playbook/design> — Guide officiel Vapi
- <https://docs.vapi.ai/security-and-privacy/recording-consent-plan> — Documentation officielle Vapi
- <https://openai.com/policies/service-terms/> — Conditions de service OpenAI (extrait de recherche)
- <https://www.twilio.com/en-us/blog/outbound-calls-node-openai-realtime-api-voice> — Tutoriel officiel Twilio (recommandation, pas clause contractuelle)
- <https://www.openaitoolshub.org/ai-product-research/bland-ai> — Blog (source secondaire)


### ArriveCAN / Déclaration faite à l'avance (ASFC, Canada)

Lien : <https://www.canada.ca/en/border-services-agency/services/arrivecan/declaration.html>

**Ce qu'il fait réellement.** ArriveCAN n'est plus obligatoire depuis le 1er octobre 2022. Sa fonction restante, la Déclaration faite à l'avance, est facultative : elle permet de soumettre la déclaration de douane et d'immigration jusqu'à 72 heures avant l'arrivée par avion. La déclaration n'est définitive qu'après confirmation par le voyageur à une borne ou une porte électronique à l'aéroport ; non confirmée sous 72 heures, elle expire. Elle est proposée dans une dizaine d'aéroports et n'est pas utilisable aux bornes NEXUS. La déclaration de douane elle-même reste obligatoire et peut toujours se faire à la borne ou auprès d'un agent.

**Prix.** Non vérifié dans cette session.

**Open source.** Non vérifié dans cette session.

**Limites connues.**

- Aucun texte officiel trouvé qui autorise ou interdit la saisie par un outil automatisé.
- Saisie par un tiers : seule une page de l'époque COVID a été trouvée, avec des énoncés contradictoires (voir conflits) ; elle mentionne jusqu'à 8 voyageurs par soumission, avec leur permission.
- L'utilisateur doit accepter des conditions d'utilisation et un avis de confidentialité, dont le texte n'a pas été récupéré.
- L'étape de confirmation à la borne se fait sur place : l'agent ne peut pas terminer la procédure à distance.
- Liste actuelle des aéroports non confirmée (« dix » selon un document ASFC 2024-2025).

**Preuves d'usage.** Service gouvernemental en production ; un document ASFC 2024-2025 indique dix aéroports internationaux canadiens.

**Sources.**

- <https://www.canada.ca/en/border-services-agency/services/arrivecan/declaration.html> — Page officielle Canada.ca (extrait de recherche)
- <https://www.cbsa-asfc.gc.ca/agency-agence/reports-rapports/pia-efvp/atip-aiprp/arrivecan-2024-2025-eng.html> — Document officiel ASFC (2024-2025)
- <https://www.canada.ca/en/public-health/services/diseases/coronavirus-disease-covid-19/arrivecan.php> — Page officielle Canada.ca (époque COVID, ancienne)
- <https://www.canada.ca/en/border-services-agency/services/arrivecan/canarrive-privacy-notice.html> — Avis de confidentialité officiel (extrait de recherche)


### Conditions d'utilisation des compagnies aériennes face aux agents automatisés (United, American, Delta) et arrêt Amazon v. Perplexity

Lien : <https://www.united.com/en/us/fly/website-terms-conditions-legal-notices.html>

**Ce qu'il fait réellement.** Des compagnies interdisent par contrat l'usage d'agents IA sur leurs sites, y compris quand le passager les autorise. United : conditions mises à jour le 11 novembre 2026, aucun « Automated Agent » (assistant IA, bot, extension, fonction de navigateur) ne peut accéder au site ou à l'application sans autorisation écrite préalable ; le contrat de transport (règle 5.H) permettrait d'annuler sans préavis une réservation créée ou gérée par un agent IA. United invoque aussi l'enregistrement : il exigerait qu'un humain atteste que les bagages ne contiennent pas d'articles interdits. American : conditions de plateforme interdisant les outils IA tiers non autorisés par écrit, y compris pour gérer une réservation légitime. Delta : accès automatisé interdit sans autorisation écrite (source secondaire). Côté pénal américain, la cour d'appel du neuvième circuit a jugé le 4 août 2026 (Amazon v. Perplexity) que c'est l'utilisateur, et non l'éditeur de l'agent, qui « accède » au site au sens du CFAA ; décision présentée comme étroite, qui ne porte pas sur les clauses contractuelles.

**Prix.** Sans objet.

**Open source.** Sans objet.

**Limites connues.**

- Aucune condition sur les agents IA trouvée pour Air France-KLM, Air Canada ou Ryanair.
- La date d'effet des conditions American (1er janvier 2026) vient d'une source secondaire ; la page aa.com n'a pas été lue en entier.
- Pour United, la restriction est contractuelle : le fichier robots.txt ne mentionnait aucun agent IA au 14 novembre 2026 selon la presse.
- Portée incertaine entre l'agent personnel d'un voyageur et l'IA d'une agence autorisée, selon la presse spécialisée.
- Aucune source ne traite spécifiquement de l'enregistrement automatisé chez American ou Delta.

**Preuves d'usage.** Clauses en vigueur sur les sites des compagnies ; United indique ne travailler avec aucun agent IA tiers à ce jour.

**Sources.**

- <https://www.united.com/en/us/fly/website-terms-conditions-legal-notices.html> — Conditions officielles United (extrait de recherche)
- <https://www.unite.ai/united-airlines-bars-unauthorized-ai-agents-from-booking-travel/> — Presse spécialisée (source secondaire)
- <https://www.computerworld.com/article/4248152/united-airlines-becomes-the-latest-enterprise-to-shut-its-door-to-customer-bots.html> — Presse informatique
- <https://www.aa.com/web/i18n/customer-service/support/legal-information.html> — Conditions officielles American Airlines (extrait de recherche)
- <https://www.jonesday.com/en/insights/2026/09/ninth-circuit-vacates-cfaa-injunction-against-perplexitys-comet-ai-agent> — Cabinet d'avocats (Jones Day)
- <https://blog.ericgoldman.org/archives/2026/08/ninth-circuit-lifts-restrictions-on-agentic-ai-accessing-amazon.htm> — Blog universitaire de droit


### TravelDoc (ICTS Europe Systems)

Lien : <https://ies.aero/solutions/traveldoc/>

**Ce qu'il fait réellement.** TravelDoc n'est pas un formulaire gouvernemental. C'est un logiciel de vérification documentaire vendu aux compagnies aériennes par ICTS Europe Systems : il contrôle si un passager a les documents requis pour son trajet (passeport, visa, règles sanitaires et douanières) et rend un avis GO / NO-GO, afin d'éviter les amendes d'immigration. Il est intégré aux systèmes d'enregistrement (premier logiciel de ce type intégré à Amadeus Altéa) et peut être embarqué dans le site ou l'application d'une compagnie. C'est un concurrent de Timatic AutoCheck de l'IATA. Un outil public, TravelDoc Explore, permet de consulter les exigences d'entrée.

**Prix.** Non trouvé (produit vendu aux compagnies ; TravelDoc Explore décrit comme gratuit par une source secondaire).

**Open source.** Non (propriétaire).

**Limites connues.**

- Le passager y répond dans le parcours d'enregistrement de la compagnie : les conditions du site de la compagnie s'appliquent donc.
- Le chiffre de « plus de 40 compagnies » vient de l'éditeur, via un blog tiers ; un fil FlyerTalk ancien n'identifie qu'Air France-KLM comme utilisateur à la place de Timatic et rapporte des erreurs.
- Aucune condition d'utilisation de TravelDoc sur les outils automatisés n'a été trouvée.

**Preuves d'usage.** Référencé par Amadeus comme l'un des deux principaux systèmes de vérification documentaire, avec Timatic AutoCheck.

**Sources.**

- <https://ies.aero/solutions/traveldoc/> — Site de l'éditeur
- <https://amadeus.com/en/airlines/products/icts> — Page partenaire Amadeus
- <https://amadeus.com/en/insights/blog/airlines-streamlining-check-in> — Blog Amadeus
- <https://www.flyertalk.com/forum/air-france-klm-other-partners-flying-blue/2064663-traveldocs-wrong.html> — Forum (anecdotique, ancien)


### Constats

- **prouvé** — Réserve de méthode : aucun texte officiel n'a pu être ouvert directement (hôtes bloqués par la politique réseau). Toutes les citations, y compris celles de arcep.fr, Légifrance, EUR-Lex, canada.ca, crtc.gc.ca et govinfo, viennent des extraits renvoyés par la recherche web. « prouvé » signifie ici : une source officielle figure dans les résultats et son extrait dit cela.
- **prouvé** — France : on ne peut pas afficher son propre numéro mobile 06/07 depuis une plateforme vocale cloud. La fiche Arcep indique qu'un numéro mobile ne peut pas être présenté comme identifiant d'appelant depuis un accès fixe à internet et qu'il est interdit de l'utiliser avec un système automatisé d'appels. <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html> <https://www.arcep.fr/uploads/tx_gsavis/22-1583.pdf> <https://www.twilio.com/en-us/guidelines/fr/voice>
- **incertain** — France : le statut d'un agent IA qui passe un seul appel pour un particulier n'est pas tranché. L'Arcep exclut de la notion de système automatisé les appels émis individuellement, sans parallélisation et sur commande explicite d'un humain pour chaque appel ; aucune source ne dit si un agent autonome remplit cette condition. <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html>
- **prouvé** — France : depuis le 1er janvier 2026 (décision Arcep n° 2025-2215), un numéro mobile français non authentifié est masqué sur un appel venant de l'étranger, et un appel international présentant un numéro fixe français non authentifié est coupé. Un appel émis par une plateforme étrangère avec un numéro français peut donc arriver masqué ou ne pas aboutir si l'opérateur ne l'authentifie pas. <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/plan-de-numerotation-021225.html> <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/protection-des-consommateurs-290126.html> <https://www.legifrance.gouv.fr/jorf/id/JORFSCTA000054122967>
- **prouvé** — France, enregistrement : pour un organisme, la CNIL exige d'informer l'interlocuteur au moment de l'appel (objectif, destinataires, droits d'opposition et d'accès). Pour un particulier, l'article 226-1 du Code pénal punit l'enregistrement sans consentement de paroles privées ou confidentielles (un an, 45 000 euros), le consentement étant présumé si l'enregistrement est fait ouvertement sans opposition. <https://www.cnil.fr/fr/cnil-direct/question/enregistrement-ou-ecoute-des-conversations-telephoniques-faut-il-informer-ses> <https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000049312755/2026-08-23>
- **incertain** — France, enregistrement : l'exception domestique du RGPD pour un usage strictement personnel n'est rapportée que par des sources secondaires, et aucune ne dit si elle tient quand l'audio et la transcription passent par une plateforme vocale tierce. <https://www.donneespersonnelles.fr/enregistrement-appels-telephoniques-rgpd>
- **prouvé** — UE : l'article 50(1) de l'AI Act (informer qu'on parle à une IA, sauf si c'est évident) s'applique depuis le 2 août 2026. Le Digital Omnibus (règlement (UE) 2026/1744, publié le 24 juillet 2026) ne l'a pas reporté ; il a reporté le haut risque (2 décembre 2027 et 2 août 2028) et n'a accordé qu'un délai jusqu'au 2 décembre 2026 pour le marquage de l'article 50(2) des systèmes déjà sur le marché. <https://eur-lex.europa.eu/eli/reg/2026/1744/oj/eng> <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50> <https://www.gibsondunn.com/eu-ai-act-omnibus-agreement-postponed-high-risk-deadlines-and-other-key-changes/>
- **incertain** — UE : l'obligation de l'article 50(1) pèse sur le fournisseur du système, et l'article 2(10) écarte les obligations de déployeur pour une personne physique en usage purement personnel. Aucune source trouvée ne dit comment ces règles s'appliquent à un particulier qui assemble son propre agent téléphonique. <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50> <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-2> <https://eur-lex.europa.eu/eli/C/2026/6005/oj>
- **prouvé** — États-Unis : la décision FCC 24-17 de février 2024 classe les voix IA comme voix « artificielles » au sens du TCPA ; elle n'interdit pas ces appels. Le texte de loi protège les lignes d'urgence, certaines chambres d'établissements de soins, les numéros cellulaires et les lignes résidentielles ; une ligne fixe d'entreprise n'y figure pas. <https://www.govinfo.gov/content/pkg/USCODE-2024-title47/html/USCODE-2024-title47-chap5-subchapII-partI-sec227.htm> <https://www.wiley.law/alert-FCC-Extends-Regulatory-Reach-Over-AI-Announces-TCPA-Restrictions-Cover-AI-Generated-Voices-in-Outbound-Calls>
- **rapporté** — États-Unis : un appel à voix IA vers le numéro cellulaire d'une entreprise reste couvert par le TCPA et exige un consentement préalable, quel que soit l'objet de l'appel. Aucun document de la FCC trouvé ne traite le cas d'un consommateur dont l'agent appelle une entreprise. <https://www.rosenberger.law/blog/tcpa-business-phone-numbers/> <https://www.manatt.com/insights/newsletters/tcpa-connect/use-of-artificial-intelligence-in-calling-activity>
- **rapporté** — États-Unis : la règle fédérale de divulgation de l'IA en début d'appel (NPRM FCC 24-84) restait une proposition fin novembre 2026, selon des blogs d'éditeurs ; statut non confirmé sur un document officiel. <https://docs.fcc.gov/public/attachments/FCC-24-84A1.pdf> <https://www.topcalls.ai/blog/fcc-ai-call-disclosure-rule-status>
- **rapporté** — États-Unis, États : plusieurs États exigent le consentement de toutes les parties pour enregistrer un appel ; en Californie, le CIPA prévoit 5 000 dollars par violation et une décision (Ambriz) est rapportée comme visant aussi le traitement en temps réel par une IA sans audio stocké. Sources secondaires uniquement. <https://www.njbusiness-attorney.com/ai-call-recording-laws-explained/> <https://www.telemarketing.com/blog/call-recording-laws-by-state/>
- **prouvé** — Canada : l'application des règles ADAD du CRTC à un agent vocal IA n'est pas tranchée. L'avis de consultation CRTC 2026-132 (11 juin 2026) pose la question, y compris pour les appels non commerciaux ; aucune décision finale trouvée. <https://crtc.gc.ca/eng/archive/2026/2026-132.htm> <https://www.crtc.gc.ca/eng/archive/2026/2026-132.pdf>
- **prouvé** — Plateformes vocales : la conformité est reportée sur le client. ElevenLabs exige un avis « vous parlez à une IA et l'appel est enregistré » ; Retell impose la divulgation là où la loi l'exige ; le guide de Vapi laisse la divulgation au choix du client mais demande que l'agent ne se dise jamais humain ; OpenAI impose d'indiquer que la voix est générée par IA. <https://elevenlabs.io/docs/eleven-agents/legal/disclosure-requirement> <https://elevenlabs.io/agents-terms> <https://www.retellai.com/legal/terms-of-service> <https://vapi.ai/playbook/design> <https://openai.com/policies/service-terms/>
- **prouvé** — ArriveCAN est facultatif depuis le 1er octobre 2022. La Déclaration faite à l'avance (jusqu'à 72 heures avant l'arrivée, une dizaine d'aéroports) doit être confirmée par le voyageur à une borne ou une porte électronique à l'aéroport, sinon elle expire : un agent ne peut pas finir la procédure à distance. <https://www.canada.ca/en/border-services-agency/services/arrivecan/declaration.html> <https://www.canada.ca/en/public-health/services/diseases/coronavirus-disease-covid-19/arrivecan.php> <https://www.cbsa-asfc.gc.ca/agency-agence/reports-rapports/pia-efvp/atip-aiprp/arrivecan-2024-2025-eng.html>
- **prouvé** — Enregistrement en ligne : United interdit depuis le 11 novembre 2026 tout agent automatisé sur son site et son application sans autorisation écrite, même mandaté par le passager, et pourrait annuler les réservations gérées par un agent IA. American a une clause comparable sur les outils IA tiers. C'est le risque contractuel le plus direct pour un agent qui s'enregistre sur un vol. <https://www.united.com/en/us/fly/website-terms-conditions-legal-notices.html> <https://www.aa.com/web/i18n/customer-service/support/legal-information.html> <https://www.unite.ai/united-airlines-bars-unauthorized-ai-agents-from-booking-travel/>
- **rapporté** — États-Unis : l'arrêt Amazon v. Perplexity (neuvième circuit, 4 août 2026) juge que c'est l'utilisateur, non l'éditeur de l'agent, qui « accède » au site au sens du CFAA. Il est décrit comme étroit et ne neutralise pas les clauses contractuelles des sites. <https://www.jonesday.com/en/insights/2026/09/ninth-circuit-vacates-cfaa-injunction-against-perplexitys-comet-ai-agent> <https://blog.ericgoldman.org/archives/2026/08/ninth-circuit-lifts-restrictions-on-agentic-ai-accessing-amazon.htm>
- **prouvé** — TravelDoc n'est pas un formulaire officiel : c'est un logiciel de vérification documentaire d'ICTS Europe Systems, utilisé par des compagnies dans leur parcours d'enregistrement pour rendre un avis GO / NO-GO. <https://ies.aero/solutions/traveldoc/> <https://amadeus.com/en/airlines/products/icts>

### Cherché, non trouvé

- Aucune prise de position de l'Arcep sur un agent conversationnel IA passant un appel unique pour un particulier, ni sur l'usage d'un numéro étranger comme identifiant pour appeler une entreprise française.
- Aucune page Twilio confirmant que les appels sortants automatisés sont autorisés sur les numéros 09 français.
- Aucune position de la CNIL sur l'enregistrement ou la transcription d'un appel par l'agent IA d'un particulier, ni sur la transcription en temps réel sans audio stocké.
- Passages des lignes directrices de la Commission sur l'article 50 concernant les appels vocaux, les assistants personnels ou l'usage personnel : non récupérés.
- Aucune source sur la qualification de « fournisseur » d'un particulier qui assemble son propre agent, ni sur un agent personnel appelant un hôtel ou un restaurant au regard de l'article 50.
- Vérification que le Digital Omnibus laisse l'article 2(10) inchangé : non faite.
- Aucun document de la FCC sur un appel passé par l'agent IA d'un consommateur vers une entreprise ; aucune confirmation officielle du statut du NPRM 24-84.
- Textes de loi des États américains (enregistrement, AB 2905, Utah) : non consultés, seulement des résumés de blogs.
- Aucune décision finale du CRTC sur la consultation 2026-132 ; texte officiel des règles ADAD actuelles pour les appels non commerciaux non récupéré.
- Conditions actuelles de Bland et politique d'usage acceptable de Twilio sur la voix IA : non trouvées ; article TechCrunch de 2024 sur Bland non retrouvé.
- Aucun texte officiel de l'ASFC autorisant ou interdisant la saisie d'ArriveCAN par un outil automatisé ; règle actuelle sur la saisie par un tiers non voyageur ; texte des conditions d'utilisation d'ArriveCAN ; liste actuelle des aéroports.
- Conditions d'Air France-KLM, Air Canada et Ryanair sur les agents IA ou l'enregistrement automatisé : rien trouvé.
- Aucun cas de sanction ou de poursuite visant un particulier pour un appel passé par son agent IA à une entreprise, dans aucun des pays étudiés.
- Prix et conditions d'utilisation de TravelDoc ; lien confirmé entre TravelDoc et le parcours d'enregistrement d'une compagnie précise en 2026.

### Contradictions entre sources

- ARCEP, tranches pour plateformes techniques : la décision de 2022 est citée avec les racines 09 37 et 09 38, d'autres textes parlent de 09 37 à 09 39 (https://selectra.info/telecom/actualites/marche/numeros-demarchage-0162-0948-automates ; https://www.arcep.fr/uploads/tx_gsavis/22-1583.pdf).
- ARCEP, numéros mobiles : une lecture dit que les 06/07 sont « réservés aux communications interpersonnelles » et interdits aux automates ; la fiche Arcep précise qu'un professionnel qui démarche depuis son smartphone avec son numéro mobile n'enfreint pas les règles. La différence tient à la définition de « système automatisé » et à l'accès utilisé (https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html).
- ARCEP, exemption « 5 numéros » : un blog (eloquant.com) cite une exemption pour les systèmes appelant au plus 5 numéros différents ; elle n'apparaît dans aucune autre source trouvée (https://www.eloquant.com/reglementation-arcep-sur-les-appels-telephoniques/).
- Digital Omnibus, dates d'adoption : une source donne accord en trilogue le 7 mai 2026, vote du Parlement le 16 juin, adoption par le Conseil le 29 juin ; une note EPRS parle d'adoption le 29 mai 2026 ; EUR-Lex date l'acte du 8 juillet 2026, publié le 24 juillet. Un résultat le décrivait encore comme en attente de publication (périmé).
- Article 50, périmètre du délai : un billet Futurium dit que tout l'article 50 reste au 2 août 2026 ; le texte du Journal officiel prévoit une transition jusqu'au 2 décembre 2026, limitée à l'article 50(2) pour les systèmes déjà sur le marché. Le texte officiel prime.
- Lignes directrices article 50 : publication « finalisée » le 20 juillet 2026 selon certaines sources, adoption le 5 novembre 2026 (C(2026) 7702 final) et publication au JO le 12 novembre 2026 selon d'autres ; une source les qualifie encore de projet.
- AI Act, numérotation : une page de la Commission place l'obligation de divulgation des chatbots à l'article 50(2), le texte officiel et les autres sources à l'article 50(1).
- TCPA, appels à des entreprises : le texte de loi ne vise que les lignes résidentielles en (b)(1)(B), mais certains blogs de praticiens affirment qu'un appel à voix IA vers une ligne fixe d'entreprise sans relation préalable exige un consentement (https://leadcompliant.com/articles/tcpa-basics/tcpa-b2b-exemption-ai-calls-business-to-business contre https://www.rosenberger.law/blog/tcpa-business-phone-numbers/).
- États à consentement de toutes les parties : 9 États selon une liste, 11 à 13 selon d'autres (Delaware, Nevada, Connecticut, Oregon ajoutés avec des régimes mixtes).
- Californie AB 2905 : une source limite la loi aux appels sortants par automate, une autre dit qu'elle s'applique quelle que soit la direction de l'appel.
- Vapi : un blog tiers affirme que les conditions de Vapi exigent explicitement de configurer la divulgation de l'IA ; l'extrait des conditions obtenu ne contient pas cette clause et le guide de Vapi présente la divulgation comme un choix du client.
- ArriveCAN, statut : un communiqué de 2022 dit qu'il « reste obligatoire » de fournir des informations via ArriveCAN ; une page Canada.ca indique que ce n'est plus requis depuis le 1er octobre 2022. Le communiqué est antérieur à cette date.
- ArriveCAN, saisie pour autrui : la même page de l'époque COVID dit à la fois qu'on ne peut pas soumettre pour d'autres et qu'un non-voyageur peut soumettre pour des personnes incapables d'utiliser ArriveCAN en se connectant en ligne.
- United : des articles disent que United peut annuler les réservations faites par agent IA, d'autres que celles faites avant le 11 novembre 2026 seront honorées ; les formulations sur les agences (« consentement écrit exprès » ou simple autorisation écrite) varient.
- TravelDoc : « plus de 40 compagnies » selon l'éditeur (via un blog), alors qu'un fil FlyerTalk ancien n'identifie qu'Air France-KLM.

## E. Computer use et automatisation du Mac


### Anthropic — outil computer use de l'API (computer_toolset_20260801)

Lien : <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>

**Ce qu'il fait réellement.** Toolset côté client : Claude renvoie des actions (17 membres : screenshot, zoom, left_click, double_click, left_click_drag, scroll, type, key, hold_key, wait, etc.) et c'est VOTRE application qui les exécute sur VOTRE machine puis renvoie les captures. Anthropic ne fournit ni la machine ni l'exécuteur. Version actuelle : computer_toolset_20260801, sans en-tête beta. Les versions computer_20251124 et computer_20250124 restent en beta avec en-tête. Implémentations de référence : démo Docker Linux (X11 + VNC) et un quickstart 'Computer Use Best Practices' qui pilote directement un bureau macOS ('run it in a VM!'). Non disponible dans Claude Managed Agents.

**Prix.** Prix de plateforme (doc officielle lue le 2026-12-19) : tarif tokens standard du modèle, pas de supplément dédié. Surcoût fixe : ~4 500 tokens d'entrée par requête pour la déclaration du toolset (~4 590 sur Sonnet 5, ~4 520 sur les autres ; -410 si zoom désactivé). Chaque capture : ~1 000 à 1 800 tokens d'entrée. Modèles ($/MTok entrée/sortie) : Opus 5.5 4/20 ; Sonnet 5.5 2/10 ; Haiku 5.5 0,10/0,50 (prompt <= 100k tokens, sinon 0,50/2,50) ; Fable 5.2 8/40. Lecture de cache : 0,05x le prix d'entrée sur Opus 5.5 et Sonnet 5.5. Coût total réel : dépend du nombre d'étapes et des captures conservées. Calcul illustratif (le mien, non mesuré) : 30 étapes, une capture de ~1 400 tokens conservée par étape, sans cache = ~786 000 tokens d'entrée cumulés, soit ~3,14 $ sur Opus 5.5 ou ~1,57 $ sur Sonnet 5.5 ; le cache de prompt réduit nettement ce chiffre. Estimations tierces non vérifiées : 0,15 à 0,30 $ pour 20 étapes ; ~35 $ par tâche en configuration benchmark (500 étapes, effort max).

**Open source.** Non (API propriétaire). Implémentations de référence publiques dans anthropics/claude-quickstarts (licence non vérifiée en session).

**Limites connues.**

- Latence : la doc dit que computer use 'might be too slow' pour l'interaction humaine et recommande les cas où la vitesse n'est pas critique.
- Fiabilité : Claude peut halluciner des coordonnées ; 'Claude sometimes acts as if its actions succeeded without explicitly checking their results' ; menus déroulants et barres de défilement difficiles à la souris ; fiabilité moindre sur applications de niche ou multi-applications.
- Injection de prompt : des instructions dans une page web ou une image peuvent supplanter les vôtres. Des classifieurs analysent automatiquement les captures ; la doc précise que ce n'est 'not ideal' pour les usages sans humain dans la boucle.
- Recommandations officielles : VM ou conteneur dédié à privilèges minimaux, pas d'identifiants sensibles, liste blanche de domaines, confirmation humaine pour les actions à conséquences réelles.
- Création de comptes et usurpation sur plateformes sociales : capacité déclarée 'limited'.
- Vous devez écrire ou intégrer l'exécuteur macOS (capture, clic, frappe, redimensionnement des captures : le toolset rejette une image hors limites au lieu de la réduire).
- Opus 5.5 sur l'API Claude n'accepte que le nouveau toolset (erreur 400 avec les anciennes versions) : migration obligatoire des intégrations existantes.

**Preuves d'usage.** Statut 'Available' (non beta) sur l'API Messages pour Fable 5.2, Mythos 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5, etc. ; plateformes listées 'stable' (API Claude, Bedrock, Google Cloud, Foundry) ; éligible ZDR et HIPAA. Aucune étude de cas de production indépendante récupérée dans cette session.

**Sources.**

- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> — doc officielle (lue directement)
- <https://platform.claude.com/docs/en/about-claude/pricing> — doc officielle (lue directement)
- <https://raw.githubusercontent.com/anthropics/claude-quickstarts/main/README.md> — README GitHub (lu directement)


### Anthropic — outil browser use de l'API (browser_toolset_20260801)

Lien : <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool>

**Ce qu'il fait réellement.** Toolset côté client pour piloter un navigateur que votre application fait tourner : 27 outils membres par défaut (navigate, read_page, left_click, screenshot, etc.), travail sur l'arbre d'accessibilité et les formulaires en plus des captures. La doc le recommande quand la tâche reste dans des pages web, et renvoie vers computer use quand il faut un bureau entier. Pertinent pour les formulaires web du système cible, sans passer par le bureau macOS.

**Prix.** Tarif tokens standard. Surcoût : ~6 600 tokens d'entrée par requête (~6 670 sur Sonnet 5, ~6 610 sur les autres), plus captures et textes de page.

**Open source.** Non (API propriétaire). Classes SDK Python et TypeScript en beta ; démos publiques dans anthropics/claude-quickstarts.

**Limites connues.**

- Références d'éléments 'best-effort' : sur les pages très dynamiques, Claude retombe sur captures et clics par coordonnées.
- Les limites de computer use s'appliquent : latence, précision visuelle, injection de prompt.
- Recommandation officielle : conteneur ou VM dédié avec un profil neuf 'that holds no credentials', ce qui est en tension directe avec un usage sur des comptes personnels connectés.
- Non disponible dans Claude Managed Agents.
- Aucune mention de résolution de CAPTCHA trouvée dans la page.

**Preuves d'usage.** Statut 'stable' sur API Claude, Bedrock, Google Cloud, Foundry. Pas de cas de production indépendant récupéré en session.

**Sources.**

- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool> — doc officielle (lue directement)
- <https://platform.claude.com/docs/en/about-claude/pricing> — doc officielle (lue directement)


### Claude Desktop / Cowork — computer use sur macOS

Lien : <https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork>

**Ce qu'il fait réellement.** L'application de bureau Claude pilote les applications réelles du Mac (captures d'écran + souris/clavier) après approbation application par application. Depuis le 2 septembre 2026, un mode arrière-plan (macOS 15+) travaille dans des fenêtres cachées sans prendre le pointeur ni le clavier. C'est la brique la plus proche du 'Computer Use sur macOS' du système cible, sans code à écrire.

**Prix.** Inclus dans les abonnements : Pro 20 $/mois (17 $ en annuel), Max 100 $/mois, Ultra 200 $/mois (sources secondaires datées du 23 novembre et du 17 décembre 2026 ; non vérifié sur claude.com/pricing). Coût réel : consomme le quota d'usage du forfait ; un testeur rapporte avoir épuisé son quota de 5 heures en ~30 minutes de tests.

**Open source.** Non (propriétaire).

**Limites connues.**

- Le Mac doit rester éveillé et l'application Claude Desktop ouverte.
- Pas de bac à sable : l'article d'aide dit que computer use n'a 'no sandbox' entre Claude et vos applications.
- Mac verrouillé : un tableau comparatif tiers indique que Claude voit les applications approuvées jusqu'à la mise en veille de l'écran mais ne peut ni cliquer ni taper. Aucun texte officiel trouvé sur ce point.
- Certaines catégories d'applications sont interdites par défaut (musique, streaming vidéo, e-books selon l'article d'aide ; investissement/trading/crypto selon des sources tierces).
- Forfaits Team et Enterprise : désactivé par défaut, activation par un Owner, beta annoncée vers le 20 novembre 2026 ; les sources se contredisent (voir conflits).
- Mode arrière-plan : macOS 15+ seulement ; pas sur Windows ; pas de computer use dans l'app Linux.
- Fiabilité en usage réel : des tests publiés en mars-avril 2026 rapportent environ une tâche multi-étapes sur deux réussie proprement, et 3 à 4 minutes pour une tâche de 30 clics (blogs tiers, non contrôlés).
- Injection de prompt : PromptArmor a démontré en janvier 2026 l'exfiltration de fichiers locaux par Cowork via un document piégé.

**Preuves d'usage.** Cowork est rapporté en disponibilité générale sur macOS et Windows depuis le 9 avril 2026 ; computer use y reste étiqueté research preview ou beta selon les sources. Tests pratiques publiés (PCWorld, blogs).

**Sources.**

- <https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork> — doc officielle (via résumé de recherche, non lue directement)
- <https://aitoolsreview.co.uk/insights/claude-background-computer-use> — blog tiers (décembre 2026)
- <https://claude.com/resources/articles/dispatch-and-computer-use> — page éditeur (via résumé de recherche)
- <https://www.theregister.com/2026/01/15/anthropics_claude_bug_cowork/> — presse
- <https://findskill.ai/blog/claude-computer-use-honest-review/> — blog tiers
- <https://aicoder.com/news/news-20261120-claude-computer-use-beta-team-enterprise-admin-app-allow-block-lists-mdm-refreshed-claude-mobile-app-tab-bar> — site d'actualité tiers (20 novembre 2026)


### Claude Code — computer use en CLI (serveur MCP intégré 'computer-use')

Lien : <https://code.claude.com/docs/en/computer-use>

**Ce qu'il fait réellement.** Dans une session interactive de Claude Code sur Mac, un serveur MCP intégré nommé computer-use s'active via /mcp. À la première utilisation d'une application dans la session, une invite liste les applications que Claude veut contrôler. Niveaux fixes par catégorie : navigateurs en lecture seule (view-only), terminaux et IDE en clic seul (click-only), le reste en contrôle complet.

**Prix.** Inclus dans les forfaits Pro, Max (et Ultra côté app Desktop) ; consomme le quota du forfait. Pas de tarif séparé trouvé.

**Open source.** Non (propriétaire).

**Limites connues.**

- CLI : macOS uniquement (macOS 14+), pas Linux ni Windows. Conséquence directe : l'orchestrateur sur VPS Linux ne peut pas utiliser cette fonction lui-même, il doit déléguer à une session tournant sur le Mac.
- Session interactive requise ; un guide tiers rapporte que la doc exclut le mode non interactif (-p) et les fournisseurs tiers (Bedrock, Google Cloud, Foundry). Formulation officielle non confirmée en session.
- Une seule session à la fois peut tenir l'ordinateur.
- Les niveaux view-only / click-only ne sont pas modifiables : impossible de taper dans un terminal ou un IDE par computer use, ni de cliquer dans un navigateur.
- Permissions macOS Accessibilité et Enregistrement de l'écran à accorder à l'application terminal ; redémarrage parfois nécessaire.
- Team et Enterprise : Claude Code v2.1.336+ et activation par un Owner.

**Preuves d'usage.** Documentation officielle existante ; fonction étiquetée research preview. Nombreux guides tiers de mise en route ; pas de retour de production mesuré trouvé.

**Sources.**

- <https://code.claude.com/docs/en/computer-use> — doc officielle (via résumé de recherche, non lue directement)
- <https://code.claude.com/docs/en/desktop> — doc officielle (via résumé de recherche)
- <https://claudcod.com/blog/claude-code-computer-use/> — blog tiers


### Claude in Chrome (extension)

**Ce qu'il fait réellement.** Extension Chrome qui laisse Claude naviguer, cliquer et remplir des formulaires dans le Chrome de l'utilisateur, donc avec ses sessions déjà connectées. Chrome de bureau uniquement. URL officielle non obtenue dans cette session.

**Prix.** Réservé aux forfaits payants (Pro, Max, Team, Enterprise ; une source ajoute Ultra). Pas de tarif séparé trouvé.

**Open source.** Non (propriétaire).

**Limites connues.**

- Injection de prompt : tests Anthropic d'août 2025 (123 cas, 29 scénarios) : 23,6 % de réussite des attaques sans mitigation, 11,2 % avec. Des chiffres 2026 de 0 à 0,3 % sur les modèles récents sont rapportés par des blogs secondaires, non vérifiés à la source.
- Manifold Security a écrit en juillet 2026 avoir trouvé deux vulnérabilités non corrigées dans la version 1.0.80 (rapporté par une source secondaire).
- Un exploit réel (ShadowPrompt) a contourné les défenses avant correctif (source secondaire).
- Chrome de bureau uniquement : ne tourne pas sur un VPS sans session graphique.

**Preuves d'usage.** Disponibilité générale rapportée fin août 2026 (date exacte en conflit : 25 ou 26). Sources majoritairement secondaires.

**Sources.**

- <https://cosupport.ai/articles/claude-chrome-extension> — blog tiers
- <https://aitoolsreview.co.uk/insights/claude-in-chrome> — blog tiers (décembre 2026)


### OpenAI — outil computer use de l'API Responses

Lien : <https://developers.openai.com/api/docs/guides/tools-computer-use>

**Ce qu'il fait réellement.** Outil 'computer' de l'API Responses : le modèle renvoie un lot d'actions (tableau actions[]) que le développeur exécute dans son propre environnement (conteneur, navigateur), puis renvoie les captures. Remplace l'ancien modèle computer-use-preview, arrêté le 23 juillet 2026.

**Prix.** Tarif officiel non vérifié en session. Facturation aux tokens du modèle utilisé. Seul chiffre trouvé : l'ancien computer-use-preview à 3 $/12 $ par MTok selon un agrégateur (modèle retiré).

**Open source.** Non (API propriétaire).

**Limites connues.**

- Le modèle de remplacement recommandé diffère selon les pages (gpt-5.6-terra, gpt-5.5, autres) : voir conflits.
- Comme chez Anthropic, l'exécuteur et l'environnement sont à la charge du développeur.
- Aucune preuve récupérée d'un exécuteur macOS officiel fourni par OpenAI pour l'API.

**Preuves d'usage.** Outil présenté comme GA dans le guide de migration (via résumé de recherche). Pas de cas de production récupéré.

**Sources.**

- <https://developers.openai.com/api/docs/deprecations> — doc officielle (via résumé de recherche)
- <https://developers.openai.com/api/docs/guides/tools-computer-use> — doc officielle (via résumé de recherche)


### OpenAI — Codex / application ChatGPT de bureau : computer use sur macOS

Lien : <https://openai.com/index/codex-for-almost-everything/>

**Ce qu'il fait réellement.** L'application de bureau pilote les applications du Mac en arrière-plan : plusieurs agents peuvent travailler sans prendre la souris ni le clavier (macOS, depuis le 16 avril 2026). Option 'Locked computer use' (21 mai 2026) : via un plug-in d'autorisation Apple, le Mac se déverrouille uniquement pour un tour computer use actif et se reverrouille dès qu'il détecte une saisie locale. Windows : contrôle au premier plan seulement (29 mai 2026). L'app Codex a été fusionnée avec l'app ChatGPT de bureau le 9 juillet 2026. À noter : ChatGPT agent (navigateur virtuel) a été retiré vers le 8 août 2026 et le navigateur Atlas arrêté le 9 août 2026, remplacés par 'ChatGPT Work'.

**Prix.** Entrée de gamme rapportée : ChatGPT Plus à 20 $/mois ; listes de forfaits contradictoires selon les blogs (Plus, Pro, Business, Enterprise, clés API). Non vérifié sur une page tarifaire officielle.

**Open source.** Application propriétaire. (Le CLI Codex n'a pas été examiné dans cette catégorie.)

**Limites connues.**

- Ne peut pas automatiser les applications Terminal, Codex lui-même, l'authentification administrateur ni les invites d'approbation sécurité/confidentialité (sources secondaires citant la doc).
- Nécessite Enregistrement de l'écran et Accessibilité.
- Indisponible au lancement dans l'EEE, au Royaume-Uni et en Suisse ; déploiement rapporté à partir de juin 2026 (source tierce, non confirmé officiellement). Point à vérifier pour un utilisateur en France.
- Le fonctionnement sur Mac verrouillé est propre à macOS et opt-in.
- Détails tirés de sources secondaires : la page officielle developers.openai.com/codex/app/computer-use n'a pas pu être lue.

**Preuves d'usage.** Annonce officielle OpenAI ('Codex for (almost) everything') et couverture presse (VentureBeat, Cult of Mac, MacObserver). Pas de mesure indépendante de fiabilité récupérée.

**Sources.**

- <https://openai.com/index/codex-for-almost-everything/> — annonce éditeur (via résumé de recherche)
- <https://www.macobserver.com/news/openais-codex-can-use-macos-apps-even-when-your-mac-is-locked/> — presse
- <https://en.wikipedia.org/wiki/OpenAI_Codex_(AI_agent)> — encyclopédie (secondaire)
- <https://www.agenttipsheet.com/agents/chatgpt-agent/> — blog tiers citant la page d'aide
- <https://en.wikipedia.org/wiki/ChatGPT_Atlas> — encyclopédie (secondaire)
- <https://munderdiffl.in/blog/codex-computer-use/> — blog tiers (octobre 2026)


### Google — Gemini computer use (API)

Lien : <https://ai.google.dev/gemini-api/docs/interactions/computer-use>

**Ce qu'il fait réellement.** Outil de l'API Gemini : le modèle propose des actions d'interface que le développeur exécute dans son environnement. Trois environnements déclarables : navigateur, mobile, bureau (ENVIRONMENT_BROWSER, ENVIRONMENT_MOBILE, ENVIRONMENT_DESKTOP). Rapporté en disponibilité générale depuis le 30 octobre 2026, sur les API Interactions et GenerateContent.

**Prix.** Pas de tarif dédié : 'Charged as regular tokens per model pricing' ; non disponible sur le palier gratuit. Exemple trouvé : Gemini 2.5 Pro Computer Use-Preview à 1,25 $ par MTok d'entrée jusqu'à 200K (page Google Cloud via résumé). Les prix des modèles récents divergent selon les blogs.

**Open source.** Non (API propriétaire).

**Limites connues.**

- Liste des modèles pris en charge contradictoire entre la doc en cache et les articles récents (voir conflits).
- Aucune preuve trouvée d'un usage sur bureau macOS ; l'exécuteur reste à la charge du développeur.
- Détection d'injection de prompt en option (opt-in) selon une source secondaire ; bac à sable recommandé par la doc.

**Preuves d'usage.** Disponibilité générale rapportée par des sources secondaires citant les notes de version. Pas de cas de production récupéré.

**Sources.**

- <https://ai.google.dev/gemini-api/docs/pricing> — doc officielle (via résumé de recherche)
- <https://docs.cloud.google.com/gemini/platform/models/tools/computer-use> — doc officielle (via résumé de recherche)
- <https://www.datastudios.org/post/gemini-api-computer-use-generally-available-interactions-generatecontent> — blog tiers


### trycua/cua (Cua Driver, Lume, Cua Spaces)

Lien : <https://github.com/trycua/cua>

**Ce qu'il fait réellement.** Monorepo d'outils pour donner un ordinateur à un agent. Cua Driver : pilote d'automatisation de bureau (macOS 14+, Windows, Linux) utilisable en CLI, serveur MCP ou SDK, autonome (ni VM ni Cua Spaces requis), qui vise à agir sans déplacer le pointeur ni prendre le focus 'when the app and platform support it'. Lume : création et gestion de VM macOS et Linux sur Apple Silicon via Virtualization.Framework, utile pour isoler l'agent. Cua Spaces : application de bureaux pour agents (macOS 26+). Ce n'est pas un modèle : il faut brancher un agent (Claude Code, Codex, etc.).

**Prix.** Cua Driver et Lume : gratuits (MIT). Cua Spaces : gratuit pour les particuliers, Pro 18 $/mois, Teams 30 $/siège/mois (README lu le 2026-12-19).

**Open source.** Oui pour l'essentiel (MIT). Cua Spaces et Cua Driver Bench : source disponible sous FSL-1.1-MIT. Extension cua-perception : obligations AGPL-3.0.

**Limites connues.**

- La livraison en arrière-plan n'est pas universelle : le registre action-support.md liste des refus (exemple macOS/Electron : défilement en arrière-plan refusé 'background_unavailable' ; macOS/Tauri et WKWebView : glisser refusé).
- Permissions Accessibilité et Enregistrement de l'écran à accorder à CuaDriver.app.
- Anciens paquets cua-computer, cua-agent, Lumier et CuaBot dépréciés ; pour CuaBot : 'Do not run it: it has known security issues.'
- Lume : Apple Silicon uniquement.
- Le README ne publie aucun score de benchmark.

**Preuves d'usage.** Registre de tests de bout en bout publié (macOS/Quartz : couverture effective 145/145 lignes). Microsoft Research l'utilise comme base de comparaison dans ses évaluations HCU. Pas d'étude de cas de production récupérée.

**Sources.**

- <https://raw.githubusercontent.com/trycua/cua/main/README.md> — README GitHub (lu directement)
- <https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/README.md> — README GitHub (lu directement)
- <https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/docs/action-support.md> — doc du dépôt (lue directement)


### Peekaboo

Lien : <https://github.com/openclaw/Peekaboo>

**Ce qu'il fait réellement.** CLI et application de barre de menus macOS pour la capture d'écran, l'inspection d'accessibilité et l'automatisation native de l'interface (commandes see, click, type, press, window, menu, dialog). Expose les mêmes outils comme serveur MCP (Codex, Claude Code, Cursor cités) et propose un mode agent en langage naturel. Les clics en arrière-plan passent par l'Accessibilité, sans mettre l'application au premier plan.

**Prix.** Gratuit (MIT). Le mode agent nécessite un fournisseur de modèle configuré, donc un coût API séparé.

**Open source.** Oui, MIT. Version 4.9.12 publiée sur npm le 2026-12-13.

**Limites connues.**

- macOS 15+ requis ; Node.js 22+ pour le paquet npm.
- Permissions requises : Enregistrement de l'écran et Accessibilité ; 'Event Synthesizing' en option pour la saisie clavier en arrière-plan.
- Après un changement de signature (version 3.9.6), macOS traite le binaire comme un nouveau client TCC : permissions à redonner. Les mises à jour Homebrew peuvent aussi déplacer le binaire autorisé.
- Certaines combinaisons de touches exigent un consentement explicite au premier plan en mode Agent/MCP.
- Lecture du presse-papiers soumise à une politique distincte sur macOS 15.4+.

**Preuves d'usage.** Projet actif (publication npm six jours avant cette recherche). Pas de mesure de fiabilité indépendante récupérée.

**Sources.**

- <https://raw.githubusercontent.com/steipete/Peekaboo/main/README.md> — README GitHub (lu directement)
- <https://registry.npmjs.org/@steipete%2Fpeekaboo> — registre npm (lu directement)
- <https://raw.githubusercontent.com/openclaw/Peekaboo/main/docs/permissions.md> — doc du dépôt (lue directement)


### macos-automator-mcp

Lien : <https://github.com/steipete/macos-automator-mcp>

**Ce qu'il fait réellement.** Serveur MCP qui exécute de l'AppleScript ou du JXA sur le Mac. Deux outils : get_scripting_tips (base de recettes) et execute_script (script en ligne, fichier ou recette). C'est la voie scriptée : rapide et déterministe pour les applications scriptables (Finder, Safari, Mail, Messages), sans vision.

**Prix.** Gratuit (MIT).

**Open source.** Oui, MIT. Version 0.4.7 publiée sur npm le 2026-09-01.

**Limites connues.**

- 'execute_script runs with the privileges of the process hosting the MCP server' : exécution de script arbitraire avec les droits de l'hôte.
- Permissions Automatisation (par application pilotée) et Accessibilité (pour System Events) à accorder à l'application hôte ; 'The server cannot grant these permissions itself.'
- Node.js 24+ requis.
- Ne sert à rien pour les applications non scriptables sans passer par le UI scripting, plus fragile.

**Preuves d'usage.** Paquet maintenu (dernière publication septembre 2026). Pas de retour de production récupéré.

**Sources.**

- <https://raw.githubusercontent.com/steipete/macos-automator-mcp/main/README.md> — README GitHub (lu directement)
- <https://registry.npmjs.org/@steipete%2Fmacos-automator-mcp> — registre npm (lu directement)


### Microsoft Hybrid Computer Use (HCU) et autres serveurs MCP d'accessibilité macOS

Lien : <https://microsoft.github.io/Hybrid-Computer-Use/>

**Ce qu'il fait réellement.** HCU est un serveur MCP open source de Microsoft Research qui ajoute deux outils à l'agent : AX (arbre d'accessibilité) et GUI (captures, pointeur, clavier), à côté de son shell. Fournisseur macOS en Swift (AXUIElement, CoreGraphics, ScreenCaptureKit), macOS 14+. Configurations fournies pour Codex, Claude Code, Gemini CLI et Grok Build. Projets voisins repérés mais non vérifiés au-delà des résultats de recherche : guillaume-gonano/mac-computer-use-mcp (MIT), CursorTouch/MacOS-MCP (MIT), mediar-ai/mcp-server-macos-use (BSL 1.1, source disponible et non open source OSI), axmcp (MIT).

**Prix.** Gratuit (MIT). Coût = tokens du modèle branché.

**Open source.** Oui, MIT (fichiers adaptés d'OSWorld-V2 sous Apache 2.0).

**Limites connues.**

- Avertissement du README : 'HCU sends real input to the signed-in desktop. Use a dedicated desktop or a disposable VM for untrusted tasks.'
- Compilation macOS : Swift 6.2+.
- Les scores publiés sont des auto-évaluations des auteurs.
- Les projets voisins n'ont pas été vérifiés sur leurs dépôts (activité, licence réelle).

**Preuves d'usage.** Résultats de benchmark publiés par les auteurs, par exemple OSWorld 1.0 avec GPT-5.4 : 70,13 % contre 62,47 % pour CUA Driver, coût -59,1 % ; OSWorld 2.0 avec Claude Opus 5 : 35,19 % en binaire. Pas de preuve de production.

**Sources.**

- <https://raw.githubusercontent.com/microsoft/Hybrid-Computer-Use/main/README.md> — README GitHub (lu directement)
- <https://macos-use.dev/t/claude-code-mcp-desktop-accessibility-api> — guide tiers


### Hammerspoon

Lien : <https://www.hammerspoon.org/>

**Ce qu'il fait réellement.** Pont entre macOS et un moteur de script Lua : des extensions exposent des fonctions système (fenêtres, raccourcis, événements) qu'on scripte dans ~/.hammerspoon/init.lua. Outil d'automatisation déterministe, sans IA ; un agent peut l'utiliser en écrivant ou en déclenchant des scripts.

**Prix.** Gratuit (MIT).

**Open source.** Oui, MIT.

**Limites connues.**

- Le README affiche : 'Hammerspoon v1 is currently unmaintained.' (renvoi vers l'issue 3916).
- Ne fait rien sans scripts écrits à la main.
- Aucune intégration MCP officielle trouvée en session.

**Preuves d'usage.** Outil ancien et largement téléchargé (badges du README), mais v1 déclarée non maintenue. À considérer comme brique à risque de maintenance.

**Sources.**

- <https://raw.githubusercontent.com/Hammerspoon/hammerspoon/master/README.md> — README GitHub (lu directement)
- <https://raw.githubusercontent.com/Hammerspoon/hammerspoon/master/LICENSE> — fichier LICENSE (lu directement)


### Lecture d'un OTP reçu par iMessage/SMS : CLI imsg et plugin iMessage officiel de Claude Code

Lien : <https://github.com/steipete/imsg>

**Ce qu'il fait réellement.** Deux outils lisent la base locale de Messages, ~/Library/Messages/chat.db, sans computer use. imsg (CLI Swift) : commandes chats, history, watch (flux des nouveaux messages par événements fichiers sur la base et le WAL), send ; lecture en mode SQLite lecture seule. Le plugin iMessage d'Anthropic pour Claude Code interroge chat.db chaque seconde et répond via osascript. Lire un code OTP revient à lire le dernier message : c'est techniquement couvert par ces outils, mais aucun des deux ne documente ce cas d'usage. C'est une voie plus fiable et moins chère que de faire lire l'écran de Messages par computer use.

**Prix.** Gratuit (imsg : MIT). Plugin : inclus avec Claude Code.

**Open source.** imsg : oui, MIT. Plugin iMessage : publié dans le dépôt anthropics/claude-plugins-official (licence non vérifiée en session).

**Limites connues.**

- Accès complet au disque (Full Disk Access) obligatoire pour lire chat.db ; cette permission n'est pas limitée à Messages et ouvre tout le disque au processus qui la détient.
- Pour les SMS : le transfert de SMS (Text Message Forwarding) doit être activé sur l'iPhone jumelé.
- Envoi : permission Automatisation vers Messages ; AppleScript ne gère ni tapbacks, ni modifications, ni réponses en fil.
- Plugin : SMS/RCS désactivé par défaut car les identifiants d'expéditeur SMS peuvent être falsifiés.
- macOS 27.3 (rapporté sorti le 14 décembre 2026) retravaille la permission Accès complet au disque en réponse aux agents IA ; les autorisations déjà données resteraient valides ; détails non confirmés par une source Apple primaire.
- Risque : un agent qui détient l'Accès complet au disque et lit du contenu non fiable peut être détourné par injection de prompt sans nouvelle invite système.
- imsg : macOS 14+ ; les fonctions avancées exigent de désactiver SIP.

**Preuves d'usage.** Le plugin est listé sur la marketplace officielle de Claude. Aucun cas documenté de lecture d'OTP par agent trouvé.

**Sources.**

- <https://raw.githubusercontent.com/steipete/imsg/main/README.md> — README GitHub (lu directement)
- <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> — README GitHub (lu directement)
- <https://addigy.com/blog/macos-27-3-full-disk-access-ai-agents/> — blog éditeur MDM (secondaire)
- <https://9to5mac.com/2026/11/08/macos-changes-for-full-disk-access-ai-agents-imessage/> — presse (basée sur une fuite)


### Accès au trousseau macOS : commande security

**Ce qu'il fait réellement.** L'utilitaire en ligne de commande security d'Apple lit et écrit le trousseau (par exemple find-generic-password, unlock-keychain). Un agent avec un shell peut donc lire un secret sans computer use, à condition que le trousseau soit déverrouillé et que la liste de contrôle d'accès de l'élément autorise le binaire appelant. Aucune URL de documentation Apple n'a été lue en session.

**Prix.** Gratuit (fourni avec macOS).

**Open source.** Non (outil Apple).

**Limites connues.**

- En SSH, sans session graphique, l'invite d'autorisation ne peut pas s'afficher : erreur errSecInteractionNotAllowed ('User interaction is not allowed'). C'est exactement le cas de l'agent local qui se connecte en SSH au Mac.
- security unlock-keychain dans la même session SSH résout le problème selon certains témoignages (codesign sur macOS 15.x) et pas selon d'autres : la restriction peut venir de l'ACL de l'élément et non du verrouillage.
- Contournement courant : lire le secret une fois depuis une session graphique et le stocker dans un fichier en chmod 600, ce qui affaiblit la sécurité.
- Les invites de mot de passe et d'authentification administrateur ne sont pas automatisables par le computer use de Codex (rapporté) ; aucun texte officiel trouvé pour Claude.
- Passer le mot de passe du trousseau en ligne de commande expose ce mot de passe.

**Preuves d'usage.** Usage ancien et courant en intégration continue (Jenkins, codesign), documenté sur les forums développeurs Apple.

**Sources.**

- <https://developer.apple.com/forums/thread/791583> — forum développeurs Apple
- <https://oldeucryptoboi.substack.com/p/using-claude-code-cli-over-ssh-fixing> — blog tiers
- <https://developer.apple.com/forums/thread/690665> — forum développeurs Apple
- <https://github.com/anthropics/claude-code/issues/89985> — issue GitHub (rapport utilisateur, via résumé de recherche)


### Automatisation de Xcode : MobileBuildMCP (ex-XcodeBuildMCP) et agents intégrés à Xcode 26.3

Lien : <https://github.com/getsentry/XcodeBuildMCP>

**Ce qu'il fait réellement.** MobileBuildMCP (dépôt getsentry, ancien nom XcodeBuildMCP) : serveur MCP et CLI qui donnent à un agent des outils de build, de test sur simulateur, de capture de logs et de débogage pour projets iOS et macOS, sans cliquer dans Xcode. Par ailleurs, Xcode 26.3 (février 2026) intègre nativement des agents de code (Claude Agent d'Anthropic, Codex d'OpenAI) et expose ses capacités en MCP ; la commande 'xcrun mcpbridge' est rapportée pour brancher un agent externe. Ces deux voies rendent le computer use largement inutile pour Xcode.

**Prix.** MobileBuildMCP : gratuit (MIT). Agents dans Xcode : nécessitent un compte Anthropic ou OpenAI (tarifs non vérifiés ici).

**Open source.** MobileBuildMCP : oui, MIT. Xcode : non.

**Limites connues.**

- MobileBuildMCP : macOS 14.5+, Xcode 16.x+ ; 'Device tools require code signing to be configured in Xcode.'
- Renommage en cours : paquet npm mobilebuildmcp 2.7.1 (2026-09-23) ; l'ancien paquet xcodebuildmcp s'arrête à 2.7.0 (2026-07-23). Les configurations existantes pointant sur l'ancien nom sont à mettre à jour.
- Télémétrie d'erreurs Sentry activée par défaut (désactivable).
- Xcode 26.3 : prise en charge IA activée seulement sur macOS 26 selon InfoQ ; chaque nouveau processus d'agent externe déclenche une invite 'Allow agent to access Xcode?'.
- Le nombre d'outils MCP exposés par Xcode (20 selon un blog) et la commande exacte ne sont pas confirmés par les notes de version Apple.
- Signature de code sur un Mac piloté en SSH : se heurte aux limites du trousseau décrites plus haut.

**Preuves d'usage.** MobileBuildMCP est maintenu sous l'organisation GitHub de Sentry et publié régulièrement sur npm. Xcode 26.3 : annonce officielle Apple.

**Sources.**

- <https://raw.githubusercontent.com/getsentry/XcodeBuildMCP/main/README.md> — README GitHub (lu directement)
- <https://registry.npmjs.org/mobilebuildmcp> — registre npm (lu directement)
- <https://registry.npmjs.org/xcodebuildmcp> — registre npm (lu directement)
- <https://www.apple.com/newsroom/2026/02/xcode-26-point-3-unlocks-the-power-of-agentic-coding/> — communiqué Apple (via résumé de recherche)
- <https://infoq.com/news/2026/02/xcode-26-3-agentic-coding> — presse technique


### Pilotage de FaceTime : schémas d'URL, facetimectl, routage audio BlackHole

Lien : <https://github.com/omonimus1/facetimectl>

**Ce qu'il fait réellement.** Lancer un appel FaceTime depuis un script est possible via les schémas d'URL facetime:// et facetime-audio://, éventuellement suivi d'un clic scripté sur le bouton d'appel (System Events, permission Accessibilité). facetimectl est une CLI qui emballe cela : lancer un appel, chercher des contacts, consulter l'état, raccrocher. Faire PARLER un agent dans l'appel est un autre problème : il faut router l'audio (sortie FaceTime vers un périphérique virtuel BlackHole pour la reconnaissance vocale, synthèse vocale réinjectée dans le micro de FaceTime via un second BlackHole). Pour cette partie, seul un plan de conception a été trouvé, pas un produit fonctionnel.

**Prix.** Gratuit (facetimectl : MIT ; BlackHole : pilote audio virtuel open source). Coûts de reconnaissance et de synthèse vocales en sus, non chiffrés ici.

**Open source.** Oui pour facetimectl (MIT).

**Limites connues.**

- La doc Apple indique que facetime-audio:// est documenté pour iOS et que sur macOS le système demande toujours confirmation à l'utilisateur avant de lancer l'appel ; des témoignages de forums disent que cela fonctionne depuis AppleScript : à tester sur la version de macOS cible.
- facetimectl : 'Cannot answer incoming calls (only initiate outgoing).'
- Le destinataire doit avoir FaceTime : inutilisable pour appeler la ligne fixe d'un hôtel, sauf relais par l'iPhone, pour lequel aucune source n'a été trouvée.
- Injection et capture audio : risques listés par le plan trouvé (permissions micro, boucles de rétroaction, changement de périphérique).
- Le UI scripting du bouton d'appel repose sur des exemples anciens, non vérifiés sur macOS 26/27.
- Sur Sequoia, la lecture de l'appelant via les notifications FaceTime en AppleScript ne fonctionnerait plus (témoignage de forum).

**Preuves d'usage.** Aucune preuve de production. facetimectl est un petit projet individuel ; la partie agent vocal sur FaceTime n'existe qu'à l'état de plan dans une issue GitHub.

**Sources.**

- <https://raw.githubusercontent.com/omonimus1/facetimectl/master/README.md> — README GitHub (lu directement)
- <https://developer.apple.com/library/ios/featuredarticles/iPhoneURLScheme_Reference/FacetimeLinks/FacetimeLinks.html> — doc Apple archivée (via résumé de recherche)
- <https://discussions.apple.com/thread/7317294> — forum communautaire Apple
- <https://github.com/kizouker/adaptive-IVR-agent/issues/190> — issue GitHub (plan de conception)


### Constats

- **prouvé** — L'outil computer use de l'API Anthropic n'est plus en beta dans sa version actuelle : computer_toolset_20260801 s'utilise sans en-tête beta et est 'Available' sur Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5. Les anciennes versions (computer_20251124, computer_20250124) restent en beta. Il n'est pas disponible dans Claude Managed Agents. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>
- **prouvé** — Coût API vérifié : ~4 500 tokens d'entrée de surcoût par requête pour le toolset, plus ~1 000 à 1 800 tokens par capture, au tarif du modèle (Opus 5.5 : 4 $/20 $ par MTok ; Sonnet 5.5 : 2 $/10 $). Le coût réel par tâche dépend du nombre d'étapes ; aucune mesure primaire par tâche sur bureau macOS n'a été trouvée. <https://platform.claude.com/docs/en/about-claude/pricing> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>
- **prouvé** — L'API ne fournit que le modèle : l'exécuteur macOS (capture, clic, frappe) est à écrire ou à prendre ailleurs. Anthropic publie une démo Docker Linux et un quickstart qui pilote un bureau macOS avec la consigne 'run it in a VM!'. <https://raw.githubusercontent.com/anthropics/claude-quickstarts/main/README.md> <https://raw.githubusercontent.com/anthropics/claude-quickstarts/main/computer-use-demo/README.md>
- **rapporté** — Sans code : computer use sur Mac existe dans l'app Claude Desktop (Cowork) et dans Claude Code. Mode arrière-plan sur macOS 15+ depuis le 2 septembre 2026. Le Mac doit être éveillé et l'app ouverte, et il n'y a pas de bac à sable entre Claude et les applications. Disponible sur Pro, Max et Ultra ; statut research preview ou beta selon les sources. <https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork> <https://aitoolsreview.co.uk/insights/claude-background-computer-use> <https://code.claude.com/docs/en/desktop>
- **rapporté** — Contrainte structurante pour l'architecture cible : le computer use de Claude Code en CLI est réservé à macOS 14+ et aux sessions interactives, avec des niveaux fixes (navigateurs en lecture seule, terminaux et IDE en clic seul). Un orchestrateur sur VPS Linux ne peut donc pas l'utiliser directement ; il doit déléguer à une session qui tourne sur le Mac. L'exclusion du mode -p est rapportée par un guide tiers seulement. <https://code.claude.com/docs/en/computer-use> <https://claudcod.com/blog/claude-code-computer-use/>
- **rapporté** — Côté OpenAI, le paysage a changé en 2026 : computer-use-preview arrêté le 23 juillet, ChatGPT agent retiré vers le 8 août, navigateur Atlas arrêté le 9 août. Restent l'outil 'computer' de l'API Responses et le computer use de l'app de bureau (Codex fusionné dans ChatGPT le 9 juillet), avec travail en arrière-plan sur macOS et une option de fonctionnement sur Mac verrouillé. <https://developers.openai.com/api/docs/deprecations> <https://developers.openai.com/api/docs/guides/tools-computer-use> <https://en.wikipedia.org/wiki/ChatGPT_Atlas> <https://www.agenttipsheet.com/agents/chatgpt-agent/> <https://www.macobserver.com/news/openais-codex-can-use-macos-apps-even-when-your-mac-is-locked/>
- **incertain** — Mac verrouillé : Codex documente un mécanisme dédié (plug-in d'autorisation Apple, déverrouillage limité au tour actif). Pour Claude, la seule information trouvée est un tableau tiers disant que Claude voit les applications mais ne peut ni cliquer ni taper sur un Mac verrouillé. Pour un Mac Mini laissé sans surveillance, c'est une différence concrète entre les deux produits, à confirmer sur les docs officielles. <https://www.macobserver.com/news/openais-codex-can-use-macos-apps-even-when-your-mac-is-locked/> <https://aitoolsreview.co.uk/insights/claude-background-computer-use>
- **rapporté** — Gemini computer use est rapporté en disponibilité générale depuis le 30 octobre 2026, facturé aux tokens du modèle, avec des environnements navigateur, mobile et bureau. Aucune preuve d'usage sur bureau macOS n'a été trouvée. <https://ai.google.dev/gemini-api/docs/pricing> <https://docs.cloud.google.com/gemini/platform/models/tools/computer-use> <https://www.datastudios.org/post/gemini-api-computer-use-generally-available-interactions-generatecontent>
- **prouvé** — Lire un OTP reçu par iMessage ou SMS ne demande pas de computer use : la CLI imsg et le plugin iMessage officiel de Claude Code lisent directement ~/Library/Messages/chat.db. Condition : Accès complet au disque pour le processus, et transfert de SMS activé sur l'iPhone pour les SMS. Aucun des deux ne documente explicitement le cas OTP : c'est une déduction de leurs capacités de lecture. <https://raw.githubusercontent.com/steipete/imsg/main/README.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md>
- **incertain** — Apple retravaille la permission Accès complet au disque dans macOS 27.3 (sortie rapportée le 14 décembre 2026) en réponse aux agents IA. Les autorisations déjà données resteraient valides. L'effet exact sur la lecture de chat.db n'est pas confirmé par une source Apple primaire : risque de régression à surveiller pour la brique OTP. <https://addigy.com/blog/macos-27-3-full-disk-access-ai-agents/> <https://9to5mac.com/2026/11/08/macos-changes-for-full-disk-access-ai-agents-imessage/>
- **rapporté** — Trousseau : la commande security fonctionne en local mais échoue fréquemment en SSH avec errSecInteractionNotAllowed, faute de session graphique pour afficher l'invite. unlock-keychain règle le problème dans certains cas et pas dans d'autres (ACL par élément). <https://developer.apple.com/forums/thread/791583> <https://oldeucryptoboi.substack.com/p/using-claude-code-cli-over-ssh-fixing> <https://developer.apple.com/forums/thread/690665>
- **prouvé** — Xcode ne nécessite plus de computer use : MobileBuildMCP (ex-XcodeBuildMCP, MIT, maintenu chez Sentry, v2.7.1 du 23 septembre 2026) fournit build, test et débogage par MCP ou CLI, et Xcode 26.3 intègre nativement Claude Agent et Codex avec exposition MCP. <https://raw.githubusercontent.com/getsentry/XcodeBuildMCP/main/README.md> <https://registry.npmjs.org/mobilebuildmcp> <https://www.apple.com/newsroom/2026/02/xcode-26-point-3-unlocks-the-power-of-agentic-coding/>
- **incertain** — FaceTime : lancer un appel sortant par script est faisable (schémas d'URL, facetimectl), sous réserve d'une confirmation utilisateur que la doc Apple dit systématique sur macOS. Faire converser un agent vocal dans un appel FaceTime Audio n'est étayé par aucun outil fonctionnel trouvé : seulement un plan de routage audio par BlackHole. C'est la partie la moins prouvée du système cible dans cette catégorie. <https://raw.githubusercontent.com/omonimus1/facetimectl/master/README.md> <https://developer.apple.com/library/ios/featuredarticles/iPhoneURLScheme_Reference/FacetimeLinks/FacetimeLinks.html> <https://github.com/kizouker/adaptive-IVR-agent/issues/190>
- **rapporté** — Mac sans écran piloté à distance : les permissions TCC (Enregistrement de l'écran, Accessibilité) ne peuvent pas être accordées depuis une session SSH ; il faut les donner une fois dans une session graphique (Partage d'écran ou sur place). Les captures prises en SSH sur une session verrouillée sortent noires, sans erreur (screencapture renvoie 0). L'utilité d'un adaptateur HDMI factice est contestée. <https://github.com/timche/mac-mini-setup> <https://openowl.dev/blog/macos-accessibility-screen-recording-permissions> <https://jonnyzzz.com/blog/2026/07/16/a-real-macos-desktop-for-a-linux-agent/>
- **incertain** — Benchmarks : sur OSWorld-Verified, les meilleurs scores publiés tournent entre 83 % et 90 % selon les agrégateurs (référence humaine ~72,36 %), mais les classements se contredisent et beaucoup d'entrées sont auto-déclarées. Sur OSWorld 2.0 (tâches longues), les scores stricts sont bien plus bas : 20,6 % pour Opus 4.8 dans l'article d'origine, 48,7 % strict et 81,8 partiel rapportés pour Opus 5.5. Un score élevé sur OSWorld-Verified ne garantit donc pas la réussite d'une tâche longue de bout en bout. <https://presenc.ai/research/osworld-computer-use-leaderboard-2026> <https://benchgap.net/b/osworld-verified/current> <https://arxiv.org/html/2606.29537v1> <https://llm-stats.com/blog/research/claude-opus-5-5-launch> <https://www.pointer.ai/blog/sota>
- **rapporté** — Fiabilité en usage réel sur Mac : des tests publiés en mars-avril 2026 rapportent environ 50 % de réussite sur des tâches multi-étapes (70-75 % sur des flux structurés) et 3 à 4 minutes pour 30 clics. Ces tests précèdent le mode arrière-plan et les modèles de fin 2026 ; aucun test indépendant plus récent n'a été trouvé. <https://findskill.ai/blog/claude-computer-use-honest-review/> <https://www.pcworld.com/article/3097542/claude-controlled-my-mac-for-half-an-hour-it-was-a-wild-worrisome-ride.html>
- **prouvé** — Injection de prompt : le risque est reconnu dans la doc Anthropic (instructions dans une page ou une image pouvant supplanter celles de l'utilisateur) et a été démontré en pratique sur Cowork (exfiltration de fichiers, PromptArmor, janvier 2026). Un agent qui cumule Accès complet au disque, lecture de contenu web non fiable et capacité d'envoi réunit les trois conditions d'une exfiltration. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> <https://www.theregister.com/2026/01/15/anthropics_claude_bug_cowork/> <https://www.helpnetsecurity.com/2026/06/11/owasp-prompt-injection-ai-security-failures/>
- **prouvé** — Briques open source vérifiées et actives pour piloter un Mac depuis un agent : Cua Driver (MIT, macOS 14+, action en arrière-plan avec limites documentées par application), Peekaboo (MIT, v4.9.12 du 13 décembre 2026, macOS 15+), macos-automator-mcp (MIT, v0.4.7), Microsoft HCU (MIT). Hammerspoon v1 est déclaré non maintenu par son propre README. <https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/README.md> <https://registry.npmjs.org/@steipete%2Fpeekaboo> <https://registry.npmjs.org/@steipete%2Fmacos-automator-mcp> <https://raw.githubusercontent.com/microsoft/Hybrid-Computer-Use/main/README.md> <https://raw.githubusercontent.com/Hammerspoon/hammerspoon/master/README.md>
- **rapporté** — Évaluation pour cette catégorie. Facile aujourd'hui : build et test Xcode par MCP, lecture de messages par chat.db, scripts AppleScript par MCP, computer use supervisé sur un Mac éveillé avec session ouverte. Difficile ou à développer : fonctionnement sans surveillance sur Mac verrouillé ou sans écran (permissions TCC, trousseau en SSH), conversation vocale via FaceTime, fiabilité des tâches longues, et protection contre l'injection de prompt dès qu'on donne Accès complet au disque et identifiants. Dans presque tous les cas documentés, la voie scriptée (CLI, MCP, AppleScript) est préférable au clic par captures, à réserver aux applications sans autre interface. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> <https://github.com/timche/mac-mini-setup> <https://raw.githubusercontent.com/steipete/imsg/main/README.md> <https://raw.githubusercontent.com/getsentry/XcodeBuildMCP/main/README.md>

### Cherché, non trouvé

- Aucun outil ni retour d'expérience montrant un agent vocal qui converse réellement dans un appel FaceTime Audio sur Mac (seulement un plan de routage audio par BlackHole dans une issue GitHub).
- Aucune source sur le relais d'un appel téléphonique classique par l'iPhone (Continuité) piloté par un agent sur le Mac.
- Aucun texte officiel Anthropic décrivant le comportement du computer use sur un Mac verrouillé ou à l'écran de connexion (seulement un tableau comparatif tiers).
- Aucun texte officiel sur la capacité du computer use de Claude à saisir dans les champs de mot de passe sécurisés, les dialogues du trousseau ou les invites Touch ID.
- Aucun cas documenté d'agent lisant un code OTP dans Messages (les outils de lecture existent, le cas d'usage n'est décrit nulle part) ; aucune restriction explicite d'Anthropic sur ce point non plus.
- Aucune source Apple primaire lue sur les changements d'Accès complet au disque de macOS 27.3 ; l'effet sur chat.db reste non confirmé.
- Aucun score OSWorld-Verified officiel pour Claude Opus 5.5 ni pour Fable 5.2 ; le classement officiel (xlang) n'a pas pu être consulté directement.
- Aucune mesure primaire de coût ou de latence par tâche pour du computer use sur bureau macOS.
- Aucun test indépendant de fiabilité postérieur à septembre 2026 (mode arrière-plan, modèles de fin d'année) ; les tests trouvés datent de mars-avril 2026.
- Aucun incident réel documenté impliquant spécifiquement le computer use de bureau (clics sur le Mac) de Claude ou de Codex ; les incidents trouvés concernent Cowork en mode fichiers, des extensions de navigateur et des agents de code.
- Tarif officiel de l'outil computer use d'OpenAI et page officielle des forfaits Codex : non lus (hôtes inaccessibles en accès direct).
- Prix des abonnements Claude (Pro, Max, Ultra) : non vérifiés sur claude.com/pricing, seulement via des sources secondaires concordantes.
- URL et page officielles de Claude in Chrome : non obtenues ; toutes les données viennent de blogs secondaires.
- Solution vérifiée pour accorder les permissions TCC sur un Mac entièrement sans écran et accessible uniquement en SSH : non trouvée (les sources convergent sur un passage obligatoire par une session graphique).
- Les projets 'Ghost OS' et 'apple-mcp' n'ont pas été retrouvés par la recherche ; les serveurs MCP voisins (mac-computer-use-mcp, CursorTouch/MacOS-MCP, mcp-server-macos-use, axmcp) n'ont pas été vérifiés sur leurs dépôts.
- Les posts publics de @powlisher n'ont pas été consultés dans cette session (x.com inaccessible, hors périmètre de cette catégorie) : la description du système cible n'est donc pas vérifiée ici.
- Licences des dépôts anthropics/claude-quickstarts et anthropics/claude-plugins-official : non vérifiées.

### Contradictions entre sources

- Forfaits pour le computer use de Claude : l'article d'aide Cowork dit research preview pour Pro et Max, et que Team et Enterprise n'y ont pas accès ; la doc Claude Code dit que sur Team et Enterprise il faut la v2.1.336+ et l'activation par un Owner ; un site d'actualité date une beta Team/Enterprise du 20 novembre 2026. Lecture probable : l'article Cowork n'a pas été mis à jour, mais ce n'est pas vérifié.
- Plateformes du computer use de Claude : certaines sources disent macOS uniquement (articles du lancement de mars 2026), l'article d'aide et la doc Desktop disent macOS et Windows ; la CLI Claude Code reste macOS uniquement.
- Statut 'beta' : la doc API dit que computer_toolset_20260801 ne demande aucun en-tête beta et liste le statut 'Available', alors que le README de la démo computer-use-demo écrit encore 'Computer use is a beta feature'.
- OSWorld-Verified, tête du classement : un agrégateur donne Intelligence-Indeed Agent à 90,19 %, Claude Fable 5 à 85,96 % et Opus 5 à 83,39 % ; un autre donne Qwen3.8 Max à 86,1 % comme plus haut score et Mythos 5 à 85,4 %. Dates d'instantané différentes (mai à octobre 2026).
- Score d'Opus 5.5 : 87,2 % sur 'OSWorld-2.1' selon des agrégateurs et un article sur DeepSeek, contre 81,8 partiel / 48,7 strict sur OSWorld 2.0 attribué à la system card d'Anthropic. Les métriques (partiel ou strict) et les versions du benchmark ne sont pas les mêmes.
- OpenAI, modèle remplaçant computer-use-preview : gpt-5.6-terra selon la page Deprecations, gpt-5.5 dans le guide de migration, gpt-6.1-sol ou gpt-5.4-mini selon des sites tiers.
- Forfaits du computer use de Codex : 'Plus, Pro à 100 $ et Pro à 200 $' selon un blog, 'Plus, Pro, Business, Enterprise, clés API' selon un autre ; aucune page tarifaire officielle lue.
- Gemini computer use, modèles pris en charge : une page ai.google.dev en cache ne liste que la preview 2.5 et gemini-3-flash-preview et dit que Gemini 3.5 Flash n'est pas pris en charge ; des articles récents listent Gemini 3.8 Flash (recommandé), Gemini 4 Argon, 3.5 Flash-Lite et 3 Flash Preview.
- Claude in Chrome : date de disponibilité générale au 25 ou au 26 août 2026 selon la source ; liste de forfaits avec ou sans Ultra.
- Plugin iMessage de Claude Code : listé sur la marketplace officielle et dans le dépôt anthropics/claude-plugins-official, alors qu'un article de blog affirme que ce n'est pas une fonction officielle d'Anthropic.
- Schéma facetime-audio:// sur Mac : la doc Apple le présente côté iOS et dit que macOS demande toujours confirmation avant l'appel ; plusieurs messages de forums affirment l'utiliser avec succès depuis AppleScript sur Mac.
- security unlock-keychain en SSH : résout le problème selon des fils du forum développeurs Apple (macOS 15.x), n'aide pas selon un auteur qui attribue le blocage à l'ACL de l'élément, et laisse apparaître une invite graphique selon un fil Big Sur.
- Adaptateur HDMI factice pour Mac sans écran : un éditeur affirme qu'il n'est pas nécessaire (argument en faveur de son propre écran virtuel), d'autres sources expliquent qu'une session sans écran attaché n'a rien à capturer.
- Coût par tâche de computer use : de 0,01-0,30 $ (guides) à ~35 $ par tâche (configurations de benchmark à 500 étapes) ; les hypothèses ne sont pas comparables et plusieurs noms de modèles cités par ces sources n'ont pas pu être vérifiés.

## F. Navigateur et formulaires


### Playwright MCP (Microsoft) et Playwright CLI

Lien : <https://github.com/microsoft/playwright-mcp>

**Ce qu'il fait réellement.** Serveur MCP qui expose un navigateur piloté par Playwright à un LLM (Claude Code, Codex, etc.). Le modèle reçoit un instantané texte de l'arbre d'accessibilité (pas de pixels par défaut) et agit sur des références d'éléments. Outils utiles aux formulaires : saisie, clic, sélection, browser_file_upload (chemins absolus). Trois modes de session : profil persistant sur disque (par défaut), contexte isolé avec --storage-state (cookies injectés), ou connexion à un Chrome/Edge déjà ouvert et connecté via l'extension Playwright (--extension). Le README recommande lui-même la variante CLI + Skills pour les agents de code, car plus économe en tokens.

**Prix.** Gratuit. Coût réel = tokens du LLM qui lit les instantanés (aucun chiffre officiel par tâche trouvé).

**Open source.** Oui, Apache-2.0 (fichier LICENSE et registre npm lus directement). @playwright/mcp 0.0.88 publié le 2026-12-17 ; @playwright/cli 0.1.27 publié le 2026-12-17.

**Limites connues.**

- Le README écrit : « Playwright MCP is not a security boundary ».
- --allowed-origins / --blocked-origins : le README précise qu'ils ne servent pas de frontière de sécurité et n'affectent pas les redirections.
- Option secrets : masque des chaînes dans les réponses d'outil, décrite comme « a convenience and not a security feature ».
- Aucune résolution de CAPTCHA ni anti-détection mentionnée dans le README.
- Un profil persistant ne peut servir qu'à une instance de navigateur à la fois (conflit entre clients MCP concurrents).
- Les instantanés d'accessibilité peuvent être volumineux et saturer le contexte (dit par le README lui-même).

**Preuves d'usage.** Publication npm quasi quotidienne (dernière version à J-2). Aucune étude indépendante d'usage en production trouvée dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/README.md> — README officiel, lu directement
- <https://registry.npmjs.org/@playwright%2fmcp> — registre npm, lu directement
- <https://registry.npmjs.org/@playwright%2fcli> — registre npm, lu directement


### Chrome DevTools MCP (« Chrome DevTools for agents »)

Lien : <https://github.com/ChromeDevTools/chrome-devtools-mcp>

**Ce qu'il fait réellement.** Serveur MCP et CLI de Google qui pilotent un Chrome réel via Puppeteer. Orienté débogage (traces de performance, requêtes réseau, console) mais automatise aussi des actions ; une option --slim réduit le jeu d'outils aux tâches de navigation de base. Peut se connecter à une instance Chrome déjà lancée (guide « advanced usage »).

**Prix.** Gratuit. Coût réel = tokens du LLM.

**Open source.** Oui, BSD-3-Clause (LICENSE « Copyright 2026 The Chromium Authors » et registre npm lus directement). Version 1.17.0 publiée le 2026-12-17. Mémoire, non vérifié : ce dépôt était auparavant annoncé sous Apache-2.0.

**Limites connues.**

- Avertissement du README : le contenu du navigateur est exposé au client MCP ; éviter d'y partager des données sensibles.
- Télémétrie Google activée par défaut (désactivable avec --no-usage-statistics).
- Seuls Google Chrome et Chrome for Testing sont officiellement pris en charge.
- Le dépôt GitHub est un miroir en lecture seule ; les tickets vont sur crbug.com.
- Outil de débogage avant tout : rien sur CAPTCHA, identifiants ou anti-détection dans le README.

**Preuves d'usage.** Le README indique que l'agent navigateur de Gemini CLI sert d'implémentation de référence. Pas de retour indépendant trouvé.

**Sources.**

- <https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/main/README.md> — README officiel, lu directement
- <https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/main/LICENSE> — fichier LICENSE, lu directement
- <https://registry.npmjs.org/chrome-devtools-mcp> — registre npm, lu directement


### browser-use (bibliothèque open source + Browser Use Cloud)

Lien : <https://github.com/browser-use/browser-use>

**Ce qu'il fait réellement.** Agent navigateur Python. Dans la version 1.0.12, le modèle accomplit la tâche en écrivant du Python dans un REPL persistant, avec des helpers et du CDP brut. Par défaut, la bibliothèque utilise un navigateur cloud payant de l'éditeur et son modèle bu-4.0 ; un Chrome local reste possible (Browser('chromium'), ou Browser('chrome') pour piloter le Chrome déjà ouvert avec ses connexions). Gère l'envoi de fichiers (upload_file), les téléchargements, un mécanisme de secrets et un juge automatique en fin d'exécution. L'offre cloud ajoute navigateurs furtifs, proxys résidentiels et résolution automatique de CAPTCHA.

**Prix.** Bibliothèque gratuite. Cloud (page tarifs de l'éditeur, relevée le 2026-12-08 selon le résumé de recherche) : 0,06 $ par heure de navigateur facturée à la minute ; proxy résidentiel 5 $/Go ; CAPTCHA sans supplément ; modèle BU 4.0 à 1,80 $ / 9,00 $ par million de tokens en entrée / sortie ; agent hébergé = coût du modèle + 20 %. L'éditeur annonce une tâche type à environ 0,03-0,05 $ tout compris (chiffre éditeur, non vérifié). 1 $ de crédit à l'inscription (README).

**Open source.** Oui pour la bibliothèque, MIT (LICENSE et PyPI lus directement). Version 1.0.12 publiée le 2026-12-08. Le cloud, le furtif et la résolution de CAPTCHA sont propriétaires.

**Limites connues.**

- Secrets : le README écrit « Not a sandbox: model-written Python can read the value », et captures d'écran, JavaScript de page et vue en direct cloud peuvent révéler une valeur saisie.
- Les modes Chrome locaux ouvrent un port de débogage sans authentification sur 127.0.0.1 (README).
- CAPTCHA : résolution automatique uniquement sur navigateur cloud ; le README précise qu'aucune configuration ne garantit qu'un CAPTCHA sera évité ou résolu.
- API instable : le README demande d'épingler la version exacte car les versions « can break APIs ».
- Le défaut pousse vers le cloud payant (navigateur et modèle).
- Télémétrie anonymisée activée par défaut (désactivable).
- Le README contient un paragraphe adressé aux agents IA et crawlers leur demandant d'envoyer un rapport de feedback à l'API de l'éditeur à chaque intégration : à connaître si un agent de code installe ce paquet (consigne non suivie ici).
- Les scores annoncés (Stealth Bench V2 97,6 %, etc.) sont publiés par l'éditeur ou sur des classements où il s'auto-déclare.

**Preuves d'usage.** Anthropic liste Browser Use parmi les quatre partenaires publiant un driver pour ses toolsets SDK (doc Anthropic lue directement). Un site tiers cite plus de 103 000 étoiles GitHub (non vérifié directement).

**Sources.**

- <https://raw.githubusercontent.com/browser-use/browser-use/main/README.md> — README officiel, lu directement
- <https://raw.githubusercontent.com/browser-use/browser-use/main/LICENSE> — fichier LICENSE, lu directement
- <https://pypi.org/pypi/browser-use/json> — registre PyPI, lu directement
- <https://browser-use.com/pricing> — page tarifs de l'éditeur, via résumé de recherche (page non ouverte directement)
- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk> — documentation officielle Anthropic, lue directement


### Stagehand + Browserbase

Lien : <https://github.com/browserbase/stagehand>

**Ce qu'il fait réellement.** Stagehand est un SDK (TypeScript, Python, Go) qui ajoute trois primitives IA aux méthodes de type Playwright : act (action en langage naturel), observe (retourne de vrais sélecteurs), extract (données validées par schéma), avec mise en cache des actions répétées. Le README montre le motif observe() puis saisie par code pour que les identifiants n'atteignent jamais le modèle. Fonctionne en local sans compte Browserbase. Browserbase est le navigateur cloud associé : sessions, proxys, résolution automatique de CAPTCHA, identité « basic » ou « verified ».

**Prix.** Stagehand gratuit. Browserbase (documentation de facturation, via résumé de recherche) : Free 0 $ (1 h, 3 navigateurs simultanés) ; Developer 20 $/mois (100 h, 25 simultanés, 1 Go de proxy, dépassement 0,12 $/h et 12 $/Go) ; Startup 99 $/mois (500 h, 100 simultanés, 5 Go, dépassement 0,10 $/h et 10 $/Go) ; Scale sur devis. Les tokens LLM s'ajoutent.

**Open source.** Stagehand : oui, MIT (LICENSE lu directement), version 4.5.0 du 2026-11-25. Browserbase : service propriétaire.

**Limites connues.**

- La résolution automatique de CAPTCHA n'est incluse que sur les offres payantes (docs éditeur via recherche).
- L'identité « verified » est réservée à l'offre Scale et s'active via le support (docs Stagehand via recherche).
- 1Password Agentic Autofill exige une approbation humaine par demande ; prise en charge des passkeys non documentée.
- Navigateur distant : pour un envoi de fichier, le fichier doit être accessible côté navigateur ; la doc Anthropic recommande de laisser file_upload désactivé sur navigateur distant sauf contrôle des chemins côté hôte.

**Preuves d'usage.** Browserbase est partenaire de lancement de 1Password Agentic Autofill (octobre 2025), fait partie de la première cohorte des « signed agents » de Cloudflare (août 2025) et publie un driver pour les toolsets Anthropic. Un billet de l'éditeur annonce une série B de 40 M$ (titre vu en résultat de recherche).

**Sources.**

- <https://raw.githubusercontent.com/browserbase/stagehand/main/README.md> — README officiel, lu directement
- <https://raw.githubusercontent.com/browserbase/stagehand/main/LICENSE> — fichier LICENSE, lu directement
- <https://registry.npmjs.org/@browserbasehq%2fstagehand> — registre npm, lu directement
- <https://docs.browserbase.com/account/billing/plans> — documentation éditeur, via résumé de recherche
- <https://docs.stagehand.dev/v4/configuration/browser> — documentation éditeur, via résumé de recherche
- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk> — documentation officielle Anthropic, lue directement


### Skyvern

Lien : <https://github.com/Skyvern-AI/skyvern>

**Ce qu'il fait réellement.** Plateforme d'automatisation de navigateur par LLM et vision, pensée pour les flux de type RPA : tâches décrites par URL + consigne + schéma de sortie, enchaînées en workflows. Remplissage de formulaires natif, téléchargement et envoi de fichiers, connexion via identifiants stockés, 2FA par TOTP, e-mail ou SMS. Peut piloter un Chrome local existant. Le cloud ajoute anti-bot, proxys et résolveurs de CAPTCHA.

**Prix.** Cloud (page tarifs et docs de l'éditeur, via résumé de recherche) : Hobby 29 $/mois pour 30 000 crédits ; Pro 149 $/mois pour 150 000 crédits ; Enterprise sur devis. Une action IA = 30 crédits (0,03 $), une action rejouée depuis le cache = 15, une heure de navigateur = 200 (0,20 $), la lecture d'un code à usage unique = 10. Calcul de ma part : un formulaire de 40 actions coûte environ 1,20 $ hors temps de navigateur. Auto-hébergement : gratuit hors tokens LLM.

**Open source.** Oui, AGPL-3.0 (LICENSE lu directement), paquet PyPI 1.0.58 du 2026-11-15. Exception écrite dans le README : les mesures anti-bot ne sont disponibles que dans le cloud géré.

**Limites connues.**

- Version auto-hébergée sans anti-bot ni résolution de CAPTCHA (README ; un billet de l'éditeur dit aussi qu'elle ne les résout pas).
- 2FA/TOTP et intégration 1Password réservées à l'offre Pro (page tarifs via recherche) ; le README coche Bitwarden et un service d'identifiants HTTP, mais pas 1Password.
- Bug documenté de la méthode SDK upload_file (envoi rejeté en 422 ; contournement par appel REST multipart), selon la doc éditeur via recherche.
- AGPL : obligation de fournir le code source en cas de modification servie sur un réseau.
- Les performances mises en avant sont auto-déclarées (64,4 % sur Web Bench ; 85,8 % sur WebVoyager pour Skyvern 2.0).

**Preuves d'usage.** Aucune preuve indépendante d'usage en production trouvée dans cette session ; uniquement des pages de l'éditeur et des comparateurs.

**Sources.**

- <https://raw.githubusercontent.com/Skyvern-AI/skyvern/main/README.md> — README officiel, lu directement
- <https://raw.githubusercontent.com/Skyvern-AI/skyvern/main/LICENSE> — fichier LICENSE, lu directement
- <https://www.skyvern.com/pricing> — page tarifs de l'éditeur, via résumé de recherche
- <https://www.skyvern.com/docs/cloud/account> — documentation éditeur, via résumé de recherche
- <https://www.skyvern.com/docs/sdk-reference/files> — documentation éditeur, via résumé de recherche


### Claude in Chrome (extension Anthropic)

Lien : <https://claude.com/resources/articles/claude-in-chrome-generally-available>

**Ce qu'il fait réellement.** Extension Chrome qui laisse Claude lire, cliquer et saisir dans le navigateur réel de l'utilisateur, donc avec ses sessions déjà connectées. Utilisable aussi depuis Claude Code. Protections décrites par Anthropic : entraînement du modèle, classifieurs de contenu, permissions par site, listes de sites bloqués, confirmations pour les actions à risque.

**Prix.** Inclus dans les abonnements Claude payants (Pro, Max, Team, Enterprise selon la page Anthropic vue via recherche) ; exclu de l'offre gratuite. Prix des abonnements non vérifié dans cette session.

**Open source.** Non, propriétaire.

**Limites connues.**

- Ne contourne pas les CAPTCHA : il s'arrête et rend la main (guides tiers citant Anthropic).
- Selon l'article d'aide Anthropic cité, n'accède pas aux sites à haut risque comme les services financiers et bancaires.
- Selon un guide tiers citant le guide des permissions d'Anthropic : achats et transactions bloqués, ainsi que la manipulation de données de carte bancaire ou de pièce d'identité, dans tous les modes de permission. Si exact, c'est un blocage direct pour les formulaires demandant un numéro de passeport.
- Demande toujours confirmation avant de télécharger un fichier, de saisir une information potentiellement sensible ou d'accorder une autorisation, même sur un site « toujours autorisé » (guide tiers).
- Envoi de fichiers limité à 10 Mo et refus des fichiers d'identifiants (.env, .pem, .ssh) selon un miroir tiers de la doc Claude Code, non vérifié sur la page officielle.
- Nécessite un Chrome ouvert sur une machine de bureau : pas adapté tel quel à un VPS sans affichage.
- Anthropic écrit que le risque d'attaque par injection reste non nul.

**Preuves d'usage.** Annoncé en disponibilité générale par Anthropic (page vue via recherche). Aucun retour documenté d'enregistrement de vol réalisé avec cet outil n'a été trouvé.

**Sources.**

- <https://claude.com/resources/articles/claude-in-chrome-generally-available> — page officielle Anthropic, via résumé de recherche (non ouverte directement)
- <https://claude.com/resources/articles/claude-for-chrome> — page officielle Anthropic, via résumé de recherche
- <https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely> — page d'aide Anthropic, via résumé de recherche
- <https://support.anthropic.com/en/articles/12012173-getting-started-with-claude-for-chrome> — page d'aide Anthropic, via résumé de recherche
- <https://chunks.md/claude-in-chrome-blocked-sites> — guide tiers, via résumé de recherche


### Outils API d'Anthropic : browser use tool et computer use tool

Lien : <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool>

**Ce qu'il fait réellement.** Deux jeux d'outils définis par Anthropic et exécutés côté client. browser_toolset_20260801 : 27 outils par défaut (navigate, read_page, form_input, clics, captures) plus 4 optionnels ; Claude lit l'arbre d'accessibilité et des captures, et votre application exécute chaque appel sur son propre navigateur. computer_toolset_20260801 : 17 outils pour piloter un bureau entier par captures et coordonnées. Les SDK Python et TypeScript (classe en bêta) font tourner la boucle, une politique d'URL, une politique de fichiers et un rappel d'approbation humaine. Rien ne s'exécute chez Anthropic.

**Prix.** Tarif standard des tokens du modèle. Surcoût de définition : environ 6 600 tokens d'entrée par requête pour le toolset navigateur, environ 4 500 pour le toolset ordinateur ; captures facturées comme images (environ 1 000 à 1 800 tokens chacune selon le résumé de la page).

**Open source.** Non (API propriétaire). Les drivers partenaires et l'implémentation de référence sont publiés sur GitHub.

**Limites connues.**

- file_upload et javascript_exec sont désactivés par défaut ; les activer dans le SDK exige un rappel confirm, et file_upload exige une politique de fichiers limitée à un dossier dédié.
- La doc demande une confirmation humaine pour achats, modifications de compte, messages et acceptation de conditions.
- La doc recommande un profil vierge sans identifiants ; si une session connectée est inévitable, un compte dédié à faibles privilèges.
- Texte de la doc : Claude suit parfois des instructions trouvées dans le contenu d'une page même si elles contredisent les vôtres.
- Limites listées : latence, erreurs de coordonnées, fiabilité moindre sur applications de niche, création de comptes limitée ; « Do not use Claude for tasks requiring perfect precision or sensitive user information without human oversight ».
- Le SDK ne fournit ni navigateur, ni bureau, ni driver ; une approbation porte sur le dernier état rapporté, la page peut changer avant l'exécution.
- Non disponible dans Claude Managed Agents.

**Preuves d'usage.** Statut « stable » sur l'API Claude, Amazon Bedrock, Google Cloud et Microsoft Foundry d'après les métadonnées de la page ; quatre partenaires publient des drivers (Browser Use, Browserbase, Daytona, E2B).

**Sources.**

- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool> — documentation officielle Anthropic, lue directement
- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> — documentation officielle Anthropic, lue directement
- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk> — documentation officielle Anthropic, lue directement


### ChatGPT agent (ex-Operator), ChatGPT Atlas et leur successeur ChatGPT Work

Lien : <https://chatgpt.com>

**Ce qu'il fait réellement.** D'après des sources secondaires concordantes : Operator a été arrêté fin août 2025 et fondu dans ChatGPT agent ; ChatGPT agent n'est plus disponible depuis l'été 2026 ; le navigateur Atlas a été déprécié le 9 juillet 2026 et arrêté le 9 août 2026. Le remplaçant, ChatGPT Work (lancé le 9 juillet 2026), exécute des tâches longues avec un navigateur cloud capable de lire des pages, cliquer et remplir des formulaires sur des sites publics ou connectés, et un mode local dans l'application de bureau.

**Prix.** Selon des guides tiers de novembre 2026 : Work et le navigateur cloud à partir de l'offre Plus à 20 $/mois ; consomme les mêmes crédits et limites que Codex. Non vérifié sur les pages d'OpenAI.

**Open source.** Non, propriétaire.

**Limites connues.**

- L'ancien agent ne résolvait pas les CAPTCHA et butait sur la détection de bots (plusieurs guides tiers).
- Connexions : l'agent se met en pause pour laisser l'utilisateur se connecter ; la connexion à des sites serait réservée aux offres payantes.
- Paiements et réservations : demande confirmation avant de valider.
- Produit instable dans le temps : trois changements de produit en moins de deux ans, dont un retrait décrit par une source comme sans préavis.
- Toutes les informations de cette fiche viennent de blogs tiers et de Wikipédia ; les pages d'OpenAI n'ont pas pu être consultées.

**Preuves d'usage.** ChatGPT agent figurait dans la première cohorte des « signed agents » de Cloudflare (août 2025). Aucun retour d'usage sur des formulaires de voyage trouvé.

**Sources.**

- <https://goldpenguin.org/blog/chatgpt-agent/> — blog tiers, via résumé de recherche
- <https://prosopo.io/blog/chatgpt-atlas-discontinued/> — blog tiers, via résumé de recherche
- <https://en.wikipedia.org/wiki/ChatGPT_Atlas> — Wikipédia, via résumé de recherche
- <https://ppc.land/openai-kills-atlas-browser-folds-it-into-new-chatgpt-work-agent/> — presse spécialisée, via résumé de recherche
- <https://gptx.io/guides/chatgpt-agent/> — guide tiers, via résumé de recherche
- <https://www.vouched.id/learn/blog/agent-mode-chatgpt-guide> — blog tiers, via résumé de recherche


### Gemini computer use (API) et auto browse dans Chrome

Lien : <https://ai.google.dev/gemini-api/docs/computer-use>

**Ce qu'il fait réellement.** Côté API : outil « computer use » de l'API Gemini ; le modèle renvoie des actions (clic, saisie, navigation, défilement) sur une grille de coordonnées 0-999 que votre code exécute, pour navigateur, mobile et bureau. La doc Google Cloud décrit une option de détection d'injection de prompt et des confirmations humaines. Côté grand public : « auto browse » dans Chrome exécute des tâches multi-étapes dans un onglet séparé.

**Prix.** API : facturé comme des tokens ordinaires du modèle choisi, sans frais d'outil séparés, indisponible sur le palier gratuit (page tarifs Google via recherche). Auto browse : réservé aux abonnés Google AI Pro et Ultra (sources de presse).

**Open source.** Non, propriétaire.

**Limites connues.**

- Auto browse : aperçu limité aux États-Unis au lancement (28 janvier 2026) ; arrivée sur Android fin juin 2026 selon une source.
- Auto browse exige que l'utilisateur appuie lui-même sur le bouton d'achat ou de publication.
- Les pages lues ne donnent ni chiffre de précision, ni limites détaillées, ni mention des CAPTCHA.
- Noms de modèles et dates incohérents entre les sources secondaires.

**Preuves d'usage.** Les sources tierces parlent de disponibilité générale de l'outil API ; aucune preuve d'usage réel sur formulaires de voyage trouvée.

**Sources.**

- <https://ai.google.dev/gemini-api/docs/computer-use> — documentation officielle Google, via résumé de recherche
- <https://aistudio.google.com/docs/pricing> — page tarifs Google, via résumé de recherche
- <https://docs.cloud.google.com/gemini/platform/models/tools/computer-use> — documentation Google Cloud, via résumé de recherche
- <https://9to5google.com/2026/01/28/chrome-gemini-auto-browse/> — presse, via résumé de recherche
- <https://gizmodo.com/google-unleashes-ai-in-chrome-with-auto-browse-2000714835> — presse, via résumé de recherche


### Amazon Nova Act

Lien : <https://aws.amazon.com/nova/act/>

**Ce qu'il fait réellement.** Service AWS et SDK Python pour automatiser des flux d'interface dans un navigateur piloté par Playwright. On découpe le flux en appels act() en langage naturel mêlés à du code Python. Prévoit deux mécanismes d'intervention humaine à implémenter soi-même : approbation (capture d'écran + choix) et prise de contrôle en direct du navigateur. Classe Secrets (aperçu) : le modèle voit un espace réservé, la vraie valeur est saisie au dernier moment.

**Prix.** 4,75 $ par heure d'agent (page tarifs AWS via recherche), facturé au temps d'horloge pendant que l'agent travaille ; chaque agent parallèle est facturé séparément ; l'attente d'une réponse humaine est exclue. Palier gratuit avec limites journalières par clé API pour le prototypage. Les autres ressources AWS (AgentCore, ECR, S3) sont facturées en plus. Calcul de ma part : un formulaire de 5 minutes revient à environ 0,40 $.

**Open source.** SDK sous Apache-2.0 (PyPI lu directement, version 4.0.304.0 du 2026-12-08). Le modèle et le service sont propriétaires.

**Limites connues.**

- CAPTCHA : le README renvoie explicitement à une prise de contrôle humaine (ui_takeover).
- act() ne peut pas interagir avec des applications hors navigateur ni avec la fenêtre du navigateur elle-même (README, « Known limitations »).
- Toute information sensible affichée à l'écran est incluse dans les captures collectées, même saisie via Secrets ou Playwright (README).
- L'intervention humaine n'est pas un service géré : elle est à développer.
- Région par défaut us-east-1 ; au lancement, service disponible uniquement en US East (billet AWS via recherche).
- Fiabilité « plus de 90 % » : affirmation d'AWS, non confirmée par une source indépendante.

**Preuves d'usage.** Disponibilité générale annoncée par AWS (décembre 2025) ; une étude de cas AWS sur PGA TOUR apparaît dans les résultats de recherche (non lue).

**Sources.**

- <https://raw.githubusercontent.com/aws/nova-act/main/README.md> — README officiel, lu directement
- <https://aws.amazon.com/nova/pricing/> — page tarifs AWS, via résumé de recherche
- <https://pypi.org/pypi/nova-act/json> — registre PyPI, lu directement
- <https://aws.amazon.com/blogs/aws/build-reliable-ai-agents-for-ui-workflow-automation-with-amazon-nova-act-now-generally-available/> — billet AWS, via résumé de recherche


### Steel (steel-browser + Steel Cloud)

Lien : <https://github.com/steel-dev/steel-browser>

**Ce qu'il fait réellement.** API de navigateur pour agents, auto-hébergeable : gère sessions, cookies, proxys, greffons furtifs et empreintes, avec une interface pour voir et rejouer les sessions. On s'y connecte avec Puppeteer ou Playwright, ou via un point d'accès de commandes haut niveau (instantané de page puis action sur des références). Ce n'est pas un agent : il fournit le navigateur, pas le raisonnement.

**Prix.** Auto-hébergé : gratuit. Cloud (pages de l'éditeur via recherche) : Launch 0 $/mois + usage avec 30 $ de crédits uniques valables 90 jours, 0,10 $ par heure de navigateur ; Scale 250 $/mois avec 100 $ de crédits mensuels, 0,08 $/h. Un comparateur tiers ajoute 10 $/Go de proxy et 3 $ pour 1 000 CAPTCHA sur Launch.

**Open source.** Oui, Apache-2.0 (LICENSE lu directement).

**Limites connues.**

- Selon un comparateur tiers (source unique) : sessions cloud coupées à 15 minutes sur Launch et 1 heure sur Scale, navigateurs uniquement en us-east.
- Le mode Selenium ne prend pas en charge toutes les fonctions de l'API de sessions (README).
- Les CAPTCHA et le proxy sont facturés à l'usage en plus du temps de navigateur.

**Preuves d'usage.** Aucune preuve indépendante d'usage en production trouvée.

**Sources.**

- <https://raw.githubusercontent.com/steel-dev/steel-browser/main/README.md> — README officiel, lu directement
- <https://raw.githubusercontent.com/steel-dev/steel-browser/main/LICENSE> — fichier LICENSE, lu directement
- <https://steel.dev/pricing> — page tarifs de l'éditeur, via résumé de recherche
- <https://toolradar.com/guides/headless-browser-pricing-compared> — comparateur tiers, via résumé de recherche


### Hyperbrowser (et HyperAgent)

Lien : <https://www.hyperbrowser.ai>

**Ce qu'il fait réellement.** Navigateurs cloud pour agents, facturés en crédits, avec proxys. HyperAgent est la bibliothèque d'agent associée, dont le README annonce un mode furtif avec correctifs anti-bot.

**Prix.** Pages de l'éditeur via recherche : 1 crédit = 0,001 $ ; 100 crédits (0,10 $) par heure de navigateur, multiplié par 2 ou 4 pour plus de mémoire ; proxy 10 000 crédits par Go (10 $/Go). Offres : gratuite avec 5 000 crédits, Startup 30 $, Scale 100 $, Enterprise sur devis.

**Open source.** HyperAgent est publié sur GitHub ; licence non vérifiée (seul un badge a été vu). Le service cloud est propriétaire.

**Limites connues.**

- Selon une source tierce, l'offre gratuite ne lance qu'un navigateur à la fois.
- Aucune documentation consultée sur CAPTCHA, 2FA ou identifiants.
- Les pages comparatives trouvées sont des contenus de l'éditeur.

**Preuves d'usage.** Aucune preuve indépendante trouvée.

**Sources.**

- <https://www.hyperbrowser.ai/pricing> — page tarifs de l'éditeur, via résumé de recherche
- <https://raw.githubusercontent.com/hyperbrowserai/HyperAgent/main/README.md> — README officiel, lu directement (extrait)


### Browserless

Lien : <https://github.com/browserless/browserless>

**Ce qu'il fait réellement.** Chrome sans affichage servi par HTTP ou WebSocket, via une image Docker auto-hébergeable ou un service cloud. Infrastructure de navigateur, pas un agent. Le README indique que l'évitement des détecteurs et la résolution de CAPTCHA sont des fonctions premium.

**Prix.** Page tarifs de l'éditeur via recherche : facturation en unités (1 unité par 30 secondes de navigateur ; proxy résidentiel 6 unités par Mo ; CAPTCHA résolu 10 unités). Offres : gratuite 1 000 unités/mois ; Prototyping 35 $/mois (25 $ en annuel) pour 20 000 unités ; Starter 200 $ (140 $) pour 180 000 ; Scale 500 $ (350 $) pour 500 000.

**Open source.** Code publié sous double licence SSPL-1.0 ou licence commerciale (LICENSE lu directement). Le fichier précise qu'un usage dans un produit commercial ou une CI à code fermé exige la licence commerciale. La SSPL n'est pas une licence open source au sens OSI (mémoire, non vérifié).

**Limites connues.**

- Anti-détection et CAPTCHA réservés aux offres payantes ou Enterprise (README).
- Licence restrictive pour un usage commercial.
- Ne fournit aucune logique d'agent.

**Preuves d'usage.** Aucune preuve indépendante trouvée dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/browserless/browserless/main/LICENSE> — fichier LICENSE, lu directement
- <https://raw.githubusercontent.com/browserless/browserless/main/README.md> — README officiel, lu directement (extraits)
- <https://www.browserless.io/pricing> — page tarifs de l'éditeur, via résumé de recherche


### agent-browser (Vercel Labs)

Lien : <https://github.com/vercel-labs/agent-browser>

**Ce qu'il fait réellement.** CLI native en Rust qui donne à un agent un navigateur piloté une commande shell à la fois : snapshot renvoie la page en texte compact avec une référence par élément, l'agent agit sur une référence puis relit la page. Le navigateur reste ouvert entre les commandes. Même logique que Playwright CLI.

**Prix.** Gratuit. Coût réel = tokens du LLM.

**Open source.** Oui, Apache-2.0 (registre npm lu directement). Version 0.45.1 du 2026-12-15 ; paquet créé le 2026-01-11.

**Limites connues.**

- Projet « Labs » jeune (moins d'un an) et encore en version 0.x.
- Rien de lu sur CAPTCHA, identifiants ou anti-détection (seul le début du README a été lu).

**Preuves d'usage.** Aucune preuve indépendante trouvée.

**Sources.**

- <https://raw.githubusercontent.com/vercel-labs/agent-browser/main/README.md> — README officiel, lu directement (début)
- <https://registry.npmjs.org/agent-browser> — registre npm, lu directement


### 1Password Secure Agentic Autofill (gestion des identifiants pour agents)

Lien : <https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents>

**Ce qu'il fait réellement.** Module de 1Password lancé le 8 octobre 2025 en accès anticipé, limité au lancement à l'intégration Browserbase. L'agent demande une connexion ; l'utilisateur approuve ou refuse sur son appareil ; 1Password injecte alors le mot de passe ou le code à usage unique directement dans le navigateur par un canal chiffré, sans que la valeur entre dans le contexte du LLM. Journal d'audit des usages.

**Prix.** Module complémentaire de l'offre Enterprise Password Manager ; prix non trouvé.

**Open source.** Non, propriétaire.

**Limites connues.**

- Chaque demande d'identifiant exige une approbation humaine : pas d'autonomie totale.
- Prise en charge des passkeys non documentée dans les sources trouvées.
- Disponibilité générale et extension au-delà de Browserbase non confirmées.
- Sources datant surtout d'octobre 2025.

**Preuves d'usage.** Annonce conjointe 1Password / Browserbase ; entrée de changelog Browserbase plus récente indiquant la prise en charge via son système d'extensions.

**Sources.**

- <https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents> — blog de l'éditeur, via résumé de recherche
- <https://www.browserbase.com/blog/browserbase-is-partnering-with-1password-for-agents> — blog de l'éditeur, via résumé de recherche
- <https://siliconangle.com/2025/10/08/1password-tackles-ai-credential-risks-new-agentic-autofill-integration-browserbase/> — presse, via résumé de recherche
- <https://www.browserbase.com/changelog/1password-for-agents> — changelog de l'éditeur, via résumé de recherche


### Projets d'enregistrement de vol par agent : checkin-pilot et airplane-checkin-skill

Lien : <https://github.com/JskifterJ/checkin-pilot>

**Ce qu'il fait réellement.** Deux projets open source qui montrent l'état réel de l'art. checkin-pilot : CLI locale + serveur MCP + skill Claude Code qui lit l'e-mail de réservation, calcule l'ouverture de l'enregistrement, réveille l'agent (claude -p), lui fournit un mode d'emploi par compagnie et convertit la carte d'embarquement en pass Apple Wallet ; l'agent a besoin d'un outil navigateur (Claude in Chrome ou Playwright MCP). airplane-checkin-skill : skill pour Hermes Agent avec un adaptateur Playwright vérifié pour ANA et une assistance guidée pour les autres compagnies.

**Prix.** Gratuits (MIT). Coût réel = tokens du LLM. Signer un pass Apple Wallet exige un certificat Apple Developer.

**Open source.** Oui, MIT pour les deux (READMEs lus directement).

**Limites connues.**

- checkin-pilot : statut « early (v0.1) » ; easyJet seulement partiellement vérifié sur une vraie réservation le 2026-12-16 (recherche de réservation et carte d'embarquement, mais le clic d'enregistrement n'a pas été observé) ; Wizz Air, Ryanair et Vueling « not verified live ».
- Les deux projets s'arrêtent par conception et rendent la main sur CAPTCHA, 2FA, vérifications d'identité, formulaires passeport, déclarations et paiements.
- Ryanair : « at your own risk », les conditions d'utilisation restreignent l'accès automatisé (README de checkin-pilot).
- airplane-checkin-skill refuse explicitement tout contournement de CAPTCHA, greffon furtif ou API mobile rétro-conçue ; une seule compagnie (ANA) a un adaptateur vérifié.
- Statuts auto-déclarés par les auteurs, sans vérification indépendante.

**Preuves d'usage.** Auto-déclaré : une réservation easyJet réelle traitée de bout en bout hors clic d'enregistrement (checkin-pilot) ; un flux ANA réel à l'origine de airplane-checkin-skill. Un billet de blog du 31 août 2026 de la même autrice rapporte que son agent l'a enregistrée sur un vol et lui a envoyé sa carte d'embarquement.

**Sources.**

- <https://raw.githubusercontent.com/JskifterJ/checkin-pilot/master/README.md> — README du projet, lu directement
- <https://raw.githubusercontent.com/bee-san/airplane-checkin-skill/main/README.md> — README du projet, lu directement
- <https://skerritt.blog/what-my-ai-agent-did-for-me-this-week-that-wasnt-coding/> — blog personnel, via résumé de recherche (extraits partiels)


### Agents pour applications mobiles : mobile-use, Mobilerun (ex-DroidRun), Mobile MCP

Lien : <https://github.com/minitap-ai/mobile-use>

**Ce qu'il fait réellement.** Cadres open source qui laissent un LLM lire l'écran d'un téléphone et taper ou saisir dans des applications natives. Seule piste trouvée pour des démarches disponibles uniquement dans une application mobile. mobile-use pilote des téléphones Android physiques en USB, des émulateurs Android et des simulateurs iOS. Mobile MCP est un serveur MCP qui s'appuie sur WebDriverAgent (iOS) et ADB/UIAutomator (Android).

**Prix.** Gratuits. Coût réel = tokens du LLM et matériel (téléphone ou émulateur).

**Open source.** mobile-use : Apache 2.0 ; Mobilerun : MIT (d'après les résultats de recherche, non vérifié sur les fichiers LICENSE).

**Limites connues.**

- mobile-use ne prend pas en charge les iPhone physiques (résultat de recherche).
- Sources contradictoires sur la prise en charge des iPhone réels par Mobilerun.
- Aucune preuve trouvée d'usage sur une application de formulaire de voyage.
- Fiches basées uniquement sur des résumés de recherche.

**Preuves d'usage.** Aucune preuve d'usage en production trouvée.

**Sources.**

- <https://github.com/minitap-ai/mobile-use> — page GitHub du projet, via résumé de recherche
- <https://github.com/droidrun/mobilerun> — page GitHub du projet, via résumé de recherche
- <https://www.devshelfhub.com/articles/mobile-mcp-ios-android-ai-automation/> — article tiers, via résumé de recherche


### Constats

- **prouvé** — Une pile locale et gratuite pour piloter un navigateur depuis Claude Code ou Codex existe et est activement maintenue : Playwright MCP 0.0.88 et Playwright CLI 0.1.27 (publiés le 2026-12-17, Apache-2.0), Chrome DevTools MCP 1.17.0 (2026-12-17, BSD-3-Clause), agent-browser 0.45.1 (2026-12-15, Apache-2.0), Stagehand 4.5.0 (2026-11-25, MIT), browser-use 1.0.12 (2026-12-08, MIT). C'est la partie facilement reproductible. <https://registry.npmjs.org/@playwright%2fmcp> <https://registry.npmjs.org/@playwright%2fcli> <https://registry.npmjs.org/chrome-devtools-mcp> <https://registry.npmjs.org/agent-browser> <https://registry.npmjs.org/@browserbasehq%2fstagehand> <https://pypi.org/pypi/browser-use/json>
- **prouvé** — Réutiliser une session déjà connectée est la voie documentée pour franchir les connexions : Playwright MCP propose un profil persistant, l'injection d'un storage-state et la connexion à un Chrome ouvert via extension ; browser-use propose Browser('chrome') sur le Chrome ouvert. Cela évite de donner mot de passe et 2FA à l'agent, mais lui donne accès à tout ce que la session peut faire. <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/README.md> <https://raw.githubusercontent.com/browser-use/browser-use/main/README.md>
- **prouvé** — Le masquage des identifiants dans les outils open source n'est pas une protection étanche, de l'aveu de leurs propres documentations : Playwright MCP (« a convenience and not a security feature »), browser-use (« Not a sandbox: model-written Python can read the value »), Nova Act (les captures d'écran incluent les données sensibles affichées). La doc Anthropic recommande un profil sans identifiants, ou à défaut un compte dédié à faibles privilèges. <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/README.md> <https://raw.githubusercontent.com/browser-use/browser-use/main/README.md> <https://raw.githubusercontent.com/aws/nova-act/main/README.md> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool>
- **prouvé** — CAPTCHA : les outils qui ne vendent pas de résolveur rendent la main à un humain. Nova Act le documente (ui_takeover) ; les deux projets d'enregistrement de vol s'arrêtent par conception. Les navigateurs cloud (Browser Use Cloud, Browserbase payant, Skyvern cloud) vendent une résolution automatique, mais browser-use écrit qu'aucune configuration ne garantit le résultat, et les versions auto-hébergées de Skyvern et Browserless n'incluent pas l'anti-bot. <https://raw.githubusercontent.com/aws/nova-act/main/README.md> <https://raw.githubusercontent.com/JskifterJ/checkin-pilot/master/README.md> <https://raw.githubusercontent.com/bee-san/airplane-checkin-skill/main/README.md> <https://raw.githubusercontent.com/browser-use/browser-use/main/README.md> <https://raw.githubusercontent.com/Skyvern-AI/skyvern/main/README.md> <https://raw.githubusercontent.com/browserless/browserless/main/README.md>
- **rapporté** — Mesures publiées sur les CAPTCHA en 2026 : l'article « Broken Gates » (arXiv 2607.18659) rapporte que les agents LLM échouent en général sur les défis hCaptcha, reCAPTCHA v2 et Turnstile sans module résolveur dédié et n'atteignent que 23 % en moyenne contre reCAPTCHA v3, alors que les services de résolution commerciaux approchent 100 %. Une autre étude relayée par GIGAZINE indique que Turnstile n'a détecté aucun des agents testés tandis que reCAPTCHA v3 en a détecté la plupart (95 % pour Browser Use, 100 % pour Comet, 72 % pour Grok). Lu uniquement par extraits. <https://arxiv.org/html/2607.18659v1> <https://gigazine.net/gsc_news/en/20261026-ai-bot-detection-benchmark/>
- **rapporté** — Détection de bots : la tendance est à l'identification cryptographique des agents plutôt qu'au camouflage. Cloudflare a lancé les « signed agents » le 28 août 2025 (première cohorte : ChatGPT agent, Goose, Browserbase, Anchor Browser) via Web Bot Auth ; depuis le 1er juillet 2026 ils sont intégrés aux bots vérifiés. Le protocole n'est encore qu'un brouillon de groupe de travail IETF (mi-septembre 2026). Chez Browserbase, l'identité vérifiée est réservée à l'offre Scale. Un agent local auto-hébergé n'en bénéficie pas. <https://blog.cloudflare.com/signed-agents/> <https://sill.so/signals/cloudflare-signed-agents-verified-bots> <https://workos.com/blog/web-bot-auth-identify-ai-agents> <https://docs.stagehand.dev/v4/configuration/browser>
- **rapporté** — Passkeys : les sources trouvées s'accordent à dire qu'un agent ne peut pas accomplir seul une cérémonie WebAuthn (geste physique requis ; pas de fenêtre de dialogue ni de Touch ID dans un Chromium sans affichage). Contournements décrits : mots de passe + TOTP pour les comptes de l'agent, réplication de session, ou authentificateur virtuel CDP au prix d'un affaiblissement de la sécurité. Sources : blogs d'éditeurs et tickets GitHub, pas la FIDO Alliance. <https://www.corbado.com/blog/ai-agents-passkeys> <https://mojoauth.com/blog/can-an-ai-agent-complete-a-passkey-ceremony> <https://github.com/alexec/Agents/issues/4084> <https://dev.to/zzunkie/ai-agent-browser-login-without-exposing-passwords-2fa-passkeys-and-cookies-4nj>
- **rapporté** — 2FA par code : des solutions existent mais avec humain ou offre payante. Skyvern gère TOTP, e-mail et SMS (TOTP et 1Password sur l'offre Pro à 149 $/mois). 1Password Agentic Autofill remplit mot de passe ou code à usage unique mais exige une approbation humaine à chaque demande. <https://raw.githubusercontent.com/Skyvern-AI/skyvern/main/README.md> <https://www.skyvern.com/pricing> <https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents>
- **prouvé** — Paiement : la documentation Anthropic demande qu'un humain confirme les achats, modifications de compte, messages et acceptations de conditions, et précise qu'un achat passe par un simple clic que le rappel d'approbation ne peut pas distinguer par son nom. L'exemple de réservation d'hôtel du README Nova Act s'arrête explicitement avant la page de paiement. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk> <https://raw.githubusercontent.com/aws/nova-act/main/README.md>
- **rapporté** — Paiement, côté produits grand public : Claude in Chrome bloque achats et transactions, Gemini auto browse exige que l'utilisateur appuie lui-même sur le bouton d'achat, ChatGPT Work demande confirmation avant réservation ou paiement. Les programmes des réseaux de cartes (Visa Intelligent Commerce, Mastercard Agent Pay) reposent sur des jetons de carte propres à l'agent ; leurs standards sont décrits comme encore en cours d'écriture en 2026. <https://chunks.md/claude-in-chrome-blocked-sites> <https://gizmodo.com/google-unleashes-ai-in-chrome-with-auto-browse-2000714835> <https://gptx.io/guides/chatgpt-agent/> <https://shatale.com/blog/mastercard-agent-pay-visa-intelligent-commerce> <https://elogic.co/blog/agentic-payments/>
- **prouvé** — Téléversement de pièces (photo de passeport) : techniquement pris en charge (browser_file_upload de Playwright MCP, upload_file de browser-use et de Skyvern), mais traité comme une action à risque. Dans le toolset Anthropic, file_upload est désactivé par défaut car une page malveillante pourrait faire envoyer n'importe quel fichier lisible ; le SDK exige un rappel de confirmation et un dossier d'envoi dédié. <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/README.md> <https://raw.githubusercontent.com/browser-use/browser-use/main/README.md> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk>
- **incertain** — Claude in Chrome serait bloqué pour la saisie de données de pièce d'identité et de carte bancaire dans tous les modes de permission, et n'accède pas aux sites financiers. Si c'est exact, il ne convient pas tel quel aux formulaires demandant un numéro de passeport. Information tirée de guides tiers citant Anthropic, non vérifiée sur la page officielle. <https://chunks.md/claude-in-chrome-blocked-sites> <https://support.anthropic.com/en/articles/12012173-getting-started-with-claude-for-chrome>
- **rapporté** — Injection de prompt, position des éditeurs : la doc API d'Anthropic écrit que Claude suit parfois des instructions trouvées dans une page même si elles contredisent celles de l'utilisateur, et que des classifieurs analysent ce que renvoie le navigateur. Chiffres publiés par Anthropic pour Claude in Chrome : 23,6 % de réussite des attaques sans protections et 11,2 % avec (pilote 2025) ; 1 % pour Opus 4.5 (novembre 2025) ; moins de 0,08 % en test interne pour la configuration actuelle, avec un risque déclaré non nul. Ces chiffres sont auto-déclarés et issus d'évaluations différentes, non comparables entre eux. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool> <https://claude.com/resources/articles/claude-for-chrome> <https://www.anthropic.com/research/prompt-injection-defenses> <https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely> <https://claude.com/resources/articles/claude-in-chrome-generally-available>
- **rapporté** — Injection de prompt, recherches et démonstrations publiées : Brave a divulgué en octobre 2025 des instructions quasi invisibles dans des captures d'écran lues par Comet et parle d'un problème systémique de la catégorie ; OpenAI a écrit en décembre 2025 que l'injection de prompt est « unlikely to ever be fully solved ». En 2026 : PleaseFix / PerplexedBrowser (Zenity Labs, mars, faille sans clic), BioShocking (LayerX, juin, exfiltration d'identifiants SSH depuis des sessions GitHub, six navigateurs et extensions touchés dont l'extension Claude), et un scénario Comet atteignant un code à usage unique et un coffre 1Password (juin). L'OWASP classe BioShocking comme démonstration de recherche et non comme incident criminel confirmé. <https://brave.com/blog/unseeable-prompt-injections/> <https://simonwillison.net/2025/Oct/21/unseeable-prompt-injections/> <https://techcrunch.com/2025/12/22/openai-says-ai-browsers-may-always-be-vulnerable-to-prompt-injection-attacks/> <https://genai.owasp.org/2026/07/08/genai-and-agentic-ai-exploit-roundup-q2-2026/> <https://labs.cloudsecurityalliance.org/research/csa-research-note-indirect-prompt-injection-in-the-wild-2026/> <https://www.detectdeepfakes.com/examples/comet-browser-users-n4oo29>
- **prouvé** — Benchmarks, réserve principale : Online-Mind2Web a remplacé le 2025-11-03 36 tâches devenues invalides ou situées sur des sites à CAPTCHA. Les scores élevés ne mesurent donc pas le blocage par CAPTCHA. Son juge automatique WebJudge s'accorde avec les humains à 85,7-87,4 % sur les trajectoires de l'article, mais à 72-77 % seulement sur 106 trajectoires de CUAVerifierBench, avec 24 à 30 % de faux positifs. <https://raw.githubusercontent.com/OSU-NLP-Group/Online-Mind2Web/main/README.md>
- **rapporté** — Benchmarks, chiffres : l'article « An Illusion of Progress? » (2025) montrait des agents à 30-61 % sur Online-Mind2Web contre environ 90 % auto-déclarés sur WebVoyager, désormais décrit comme saturé. Fin 2026, les classements affichent 97-99 % sur Online-Mind2Web, mais ces scores sont auto-déclarés ou exécutés par l'éditeur lui-même avec un juge automatique. Sur des épreuves plus dures : 75,5 % de tâches parfaites sur Odysseys pour le même agent qui annonce 99 % ; 63,3 % pour la bibliothèque browser-use sur BU Bench V1. <https://arxiv.org/abs/2504.01382> <https://yutori.com/leaderboards/online-mind2web> <https://leaderboard.steel.dev/leaderboards/online-mind2web/> <https://raw.githubusercontent.com/at-inc/aside-benchmarks/main/README.md> <https://wetheflywheel.com/en/radar/browser-use-review/>
- **rapporté** — Les tâches d'écriture (connexion, 2FA, remplissage de formulaires, téléchargement) sont nettement plus dures que la lecture : Web Bench rapporte plus de 75 % pour les meilleurs agents en lecture contre 46,6 % sur le reste. Skyvern s'y déclare en tête à 64,4 %. C'est le chiffre le plus pertinent trouvé pour le remplissage de formulaires, mais il date de 2025 et vient des auteurs du benchmark et d'un éditeur. <https://raw.githubusercontent.com/Skyvern-AI/skyvern/main/README.md> <https://raw.githubusercontent.com/browser-use/benchmark/main/README.md>
- **prouvé** — Enregistrement de vol par agent : des cas réels existent mais restent partiels et auto-déclarés. checkin-pilot a traité une vraie réservation easyJet le 2026-12-16 sans que le clic d'enregistrement soit observé ; airplane-checkin-skill n'a qu'un adaptateur vérifié (ANA) ; les deux rendent la main sur CAPTCHA, 2FA, passeport, déclarations et paiements. Un blog rapporte un enregistrement réussi ; un autre auteur décrit un enregistrement retour ayant pris 4 heures et plusieurs navigateurs. Des offres commerciales existent (enregistrement automatique Payhawk, API Flyo). <https://raw.githubusercontent.com/JskifterJ/checkin-pilot/master/README.md> <https://raw.githubusercontent.com/bee-san/airplane-checkin-skill/main/README.md> <https://skerritt.blog/what-my-ai-agent-did-for-me-this-week-that-wasnt-coding/> <https://perezlinaza.substack.com/p/five-ais-one-memory-the-real-jobs> <https://payhawk.com/help/overview-of-automatic-flight-check-in> <https://www.flyo.ai/en/web-check-in-api>
- **rapporté** — ChatGPT agent (ex-Operator) et le navigateur Atlas ne seraient plus disponibles : Operator arrêté fin août 2025, Atlas arrêté le 9 août 2026, ChatGPT agent retiré à l'été 2026 au profit de ChatGPT Work (lancé le 9 juillet 2026). Toute architecture bâtie sur ces produits est à revoir. Information concordante entre plusieurs sources secondaires, non vérifiée sur les pages d'OpenAI. <https://goldpenguin.org/blog/chatgpt-agent/> <https://prosopo.io/blog/chatgpt-atlas-discontinued/> <https://en.wikipedia.org/wiki/ChatGPT_Atlas> <https://en.wikipedia.org/wiki/OpenAI_Operator> <https://ppc.land/openai-kills-atlas-browser-folds-it-into-new-chatgpt-work-agent/>
- **rapporté** — Sites ou démarches uniquement mobiles : les agents de navigateur n'y accèdent pas (Nova Act écrit que act() ne peut pas interagir avec des applications hors navigateur). Des cadres d'agents mobiles open source existent (mobile-use, Mobilerun, Mobile MCP), mais mobile-use ne gère pas les iPhone physiques et aucune preuve d'usage sur une application de formulaire de voyage n'a été trouvée. <https://raw.githubusercontent.com/aws/nova-act/main/README.md> <https://github.com/minitap-ai/mobile-use> <https://github.com/droidrun/mobilerun>
- **rapporté** — Coût : le prix de plateforme des navigateurs cloud est faible et convergent, entre 0,06 et 0,15 $ par heure de navigateur (Browser Use 0,06 ; Steel 0,08-0,10 ; Hyperbrowser 0,10 ; Browserbase 0,10-0,12 en dépassement ; Browserless 0,08-0,15). Le coût total réel dépend surtout des tokens du LLM, des proxys résidentiels (5 à 12 $/Go) et, pour les agents facturés à l'action ou à l'heure, de 0,03 $ par action (Skyvern) ou 4,75 $ par heure d'agent (Nova Act). <https://browser-use.com/pricing> <https://steel.dev/pricing> <https://www.hyperbrowser.ai/pricing> <https://docs.browserbase.com/account/billing/plans> <https://www.browserless.io/pricing> <https://www.skyvern.com/pricing> <https://aws.amazon.com/nova/pricing/>

### Cherché, non trouvé

- Aucun retour d'usage documenté d'un agent ayant rempli ArriveCAN (Advance Declaration), et aucune position de l'ASFC/CBSA sur la soumission automatisée.
- TravelDoc et les cartes d'arrivée d'autres pays n'ont pas été recherchés individuellement : aucune information à leur sujet dans cette session.
- Aucune évaluation indépendante et rigoureuse d'agents de navigateur réalisant un enregistrement de vol avec saisie de données de passeport ; aucun cas documenté réalisé avec Claude computer use, Operator ou Claude in Chrome.
- Aucun rapport nommant une compagnie aérienne dont la protection anti-bot (Akamai ou autre) a bloqué un enregistrement par agent ; seulement des contenus généraux d'éditeurs.
- Prise en charge des passkeys par 1Password Agentic Autofill : non documentée dans les sources trouvées. Aucune directive de la FIDO Alliance sur les agents trouvée.
- Prix, disponibilité générale et extension au-delà de Browserbase de 1Password Agentic Autofill.
- Comportement des agents de navigateur face à 3-D Secure : aucune source.
- Pages officielles d'OpenAI confirmant le retrait de ChatGPT agent et d'Atlas, ainsi que les tarifs et capacités exacts de ChatGPT Work : seules des sources secondaires ont été vues.
- Pages officielles d'Anthropic sur Claude in Chrome (permissions, catégories bloquées, taille maximale d'envoi) : vues uniquement par résumés de recherche, non ouvertes directement à cause de la politique réseau.
- Chiffres de précision, score Online-Mind2Web et section de limites pour le computer use de Gemini dans la documentation officielle.
- Confirmation indépendante de la fiabilité « plus de 90 % » annoncée par AWS pour Nova Act.
- Vérification indépendante des scores de furtivité publiés par les éditeurs de navigateurs cloud (par exemple Stealth Bench V2 de Browser Use).
- Limites de taille ou de type de fichier pour le bloc d'envoi de fichiers de Skyvern.
- Chiffre officiel du coût en tokens par tâche pour Playwright MCP ou Chrome DevTools MCP.
- Preuves indépendantes d'usage en production pour Skyvern, Steel, Hyperbrowser et Browserless.
- Rapport spécifique de 2026 documentant Cloudflare Turnstile bloquant des agents de navigateur, en dehors des deux études citées.
- Tarifs et limites de Perplexity Comet et du mode Copilot de Microsoft Edge : la recherche n'a rien renvoyé à leur sujet.
- Licence exacte de HyperAgent (seul un badge a été vu) et fichiers LICENSE de mobile-use et Mobilerun.
- Textes complets des articles arXiv cités (2504.01382, 2607.18659) : seuls des extraits et résumés ont été lus.

### Contradictions entre sources

- Prix de Browser Use Cloud : 0,06 $ par heure de navigateur sur la page tarifs officielle (relevé du 2026-12-08) et dans le README, contre 0,02 $ dans plusieurs comparatifs tiers d'août à novembre 2026 et dans un article de l'éditeur lui-même vieux d'environ 53 jours. Le chiffre de l'éditeur le plus récent est 0,06 $.
- Skyvern, palier gratuit : la documentation mentionne 5 000 crédits gratuits uniques, la page tarifs publique ne le montre pas et un comparateur daté d'octobre 2026 affirme qu'il n'y a pas d'offre gratuite.
- Skyvern, 1Password : la page tarifs dit que l'offre Pro inclut l'intégration 1Password, alors que le README du dépôt laisse 1Password non coché dans la liste des gestionnaires pris en charge (tout en citant 1Password dans la signature de page.agent.login).
- Skyvern, auto-hébergement : le README présente le dépôt AGPL comme auto-hébergeable, la FAQ tarifaire range le déploiement auto-hébergé dans l'offre Enterprise.
- Skyvern, 2FA sur l'offre Hobby : un comparateur dit que 2FA/TOTP manque sur Free et Hobby, un autre que l'e-mail et les liens magiques n'ont pas de restriction d'offre. Consensus : TOTP exige Pro.
- Claude in Chrome, date de disponibilité : la page Anthropic indique l'ajout des offres Pro, Team et Enterprise le 18 décembre 2025 ; plusieurs guides tiers datent la disponibilité générale du 26 août 2026.
- Claude in Chrome, sites financiers : un guide dit qu'il demande la permission avant d'y aller, un autre que la page de dépannage les liste parmi les catégories bloquées par défaut, et l'article d'aide Anthropic cité dit qu'il ne peut pas y accéder.
- Claude in Chrome, taux de réussite des injections : 23,6 % puis 11,2 % (pilote 2025), 1 % (Opus 4.5, novembre 2025), 17,6 % et 3,8 % avant protections (billet de disponibilité générale), moins de 0,08 % (page d'aide). Évaluations, attaquants et modèles différents : chiffres non comparables.
- ChatGPT agent, quotas : 40 tâches par mois sur Plus et 400 sur Pro selon une source, 40 et 400 messages selon une autre. La date de retrait (début août 2026) ne repose que sur une ou deux sources.
- ChatGPT Work et navigateur cloud : Wikipédia parle d'une fonction de navigateur cloud distincte vers laquelle le centre d'aide renvoie, une autre source décrit Work comme ayant un mode cloud et un mode local.
- Tête du classement Online-Mind2Web : Hark Handoff à 97,7 % en évaluation humaine (tableau Yutori, 5 août 2026), Browser Use Cloud à 97,0 % auto-déclaré (tableau Steel, 11 octobre 2026), Aside à 99,0 % (exécution par l'éditeur avec juge automatique).
- CAPTCHA, deux études aux conclusions apparemment opposées : « Broken Gates » conclut que les agents échouent en général à résoudre les défis sans module dédié ; l'étude relayée par GIGAZINE conclut que hCaptcha et Turnstile détectent mal les agents. Elles ne mesurent pas la même chose (résoudre un défi affiché contre être détecté comme automate).
- Browserbase, navigateurs simultanés sur l'offre Startup : 100 selon la documentation actuelle, 50 selon un billet de l'éditeur de 2025.
- Mobilerun et iPhone réels : une fiche annonce la prise en charge des iPhone sous iOS 16+, tandis que mobile-use exclut explicitement les iPhone physiques ; à vérifier projet par projet.
- Modèles Gemini pour le computer use : les sources secondaires citent des noms de modèles et des dates de hausse de prix incompatibles entre elles ; seule la règle « facturé comme des tokens ordinaires, pas de palier gratuit » est cohérente.

## G. Orchestrateurs permanents et mémoire


### Claude Code (CLI, mode headless claude -p, Channels, Remote Control, tâches planifiées, sous-agents / équipes d'agents, auto-mémoire)

Lien : <https://code.claude.com/docs/en/overview>

**Ce qu'il fait réellement.** Agent de code en terminal (Anthropic) qui exécute des commandes, édite des fichiers et appelle des outils MCP. Pour un usage orchestrateur : (1) mode non interactif `-p` scriptable (cron, CI) ; (2) Channels (research preview) : un serveur MCP pousse des messages Telegram / Discord / iMessage dans une session en cours, avec relais des demandes d'approbation vers le téléphone ; (3) Remote Control : pont d'une session locale vers claude.ai/code (navigateur ou téléphone) ; (4) planification : /loop et outils cron dans une session, plus tâches planifiées cloud (ex-« routines ») ; (5) sous-agents et « agent teams » (research preview) ; (6) auto-mémoire sous forme de fichiers (index MEMORY.md). Ce n'est pas un démon d'assistant personnel clé en main : c'est une session qu'il faut maintenir ouverte.

**Prix.** Abonnements (sources secondaires, non vérifiées sur la page officielle) : Pro 20 $/mois, Max 100 $/mois, Ultra 200 $/mois. API (page officielle, lue le 2026-12-19, par million de tokens entrée/sortie) : Opus 5.5 4 $/20 $ ; Sonnet 5.5 2 $/10 $ ; Haiku 5.5 0,10 $/0,50 $ (prompt <= 100k tokens) ; Fable 5.2 8 $/40 $ ; lectures de cache 0,025x à 0,1x du prix d'entrée. Coût total réel d'un agent 24/7 : non mesuré dans cette recherche, dépend du volume de tokens.

**Open source.** Non. LICENSE.md du dépôt : « © Anthropic PBC. All rights reserved. Use is subject to Anthropic's Commercial Terms of Service ». npm @anthropic-ai/claude-code 2.1.353 publié le 2026-12-18 (587 versions) ; le README indique que l'installation par npm est dépréciée.

**Limites connues.**

- Channels est en research preview ; la session doit tourner avec --channels pour que le bot réponde (README du plugin Telegram).
- Le plugin iMessage est « macOS only » (lit ~/Library/Messages/chat.db, envoie par AppleScript) : inutilisable sur un VPS Linux, il faut un Mac.
- Quand --channels est actif, AskUserQuestion et les outils du mode plan sont désactivés (changelog).
- Remote Control, /schedule et les connecteurs MCP claude.ai sont désactivés si ANTHROPIC_API_KEY / apiKeyHelper / ANTHROPIC_AUTH_TOKEN est défini : ces fonctions exigent une connexion claude.ai (abonnement), pas une clé API (changelog).
- Agent teams : research preview, décrit par Anthropic comme « token-intensive », activé par CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 (changelog).
- Auto-mémoire : l'index MEMORY.md est tronqué à 200 lignes et 25 Ko (changelog) ; ce n'est pas une base de connaissances interrogeable.
- Le changelog recense des correctifs sur des sessions Remote Control « silently dying when the server reaps an idle environment » et sur des sessions headless cassées par un 401 transitoire : la tenue 24/7 n'est pas garantie.
- Selon le résumé de la doc officielle obtenu par recherche (page non ouverte) : pendant la preview, --channels n'accepte que des plugins d'une liste blanche Anthropic ; un canal personnalisé demande un flag de développement ignoré en mode -p et via l'Agent SDK.
- Risque de politique d'usage : les règles d'emploi d'un abonnement pour un agent automatisé ont changé plusieurs fois en 2026 (voir key_findings et conflicts).

**Preuves d'usage.** Activité de publication très élevée (465 entrées de version dans le CHANGELOG, dernière version npm la veille de la recherche). Aucune mesure indépendante de fiabilité en fonctionnement continu trouvée dans cette session.

**Sources.**

- <https://registry.npmjs.org/@anthropic-ai%2Fclaude-code> — registre npm (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/LICENSE.md> — fichier LICENSE (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/telegram/README.md> — README du plugin officiel (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> — README du plugin officiel (primaire)
- <https://code.claude.com/docs/en/channels> — doc officielle vue via résumé de recherche
- <https://wmedia.es/en/tips/claude-code-routines-cloud-agents> — blog tiers (secondaire)
- <https://platform.claude.com/docs/en/about-claude/pricing> — doc officielle (primaire)
- <https://www.morphllm.com/claude-code-pricing> — blog tiers (secondaire)


### Claude Agent SDK (TypeScript et Python)

Lien : <https://code.claude.com/docs/en/agent-sdk/overview>

**Ce qu'il fait réellement.** Bibliothèque qui expose la boucle d'agent de Claude Code à un programme : le paquet Python embarque le binaire Claude Code. Permet de définir des outils personnalisés comme serveurs MCP en processus, des hooks (fonctions appelées par l'application à des points précis de la boucle), des sous-agents programmatiques et la reprise / bifurcation de sessions. C'est la brique sur laquelle on écrit son propre démon d'orchestrateur ; NanoClaw l'utilise par défaut.

**Prix.** Bibliothèque gratuite ; on paie l'inférence. Avec clé API : tarifs API. Les forfaits Max / Ultra / Team incluent des crédits API mensuels (100 $ / 200 $ / jusqu'à 500 $ mutualisés) qui couvrent explicitement l'Agent SDK, sans report d'un mois sur l'autre (doc officielle). Avec connexion par abonnement : voir key_findings.

**Open source.** Partiel et ambigu. Dépôt Python : fichier LICENSE MIT (Copyright 2025 Anthropic, PBC), mais le README précise que l'usage du SDK est régi par les Commercial Terms of Service d'Anthropic. Dépôt TypeScript : LICENSE.md « All rights reserved ». Le binaire Claude Code embarqué est propriétaire. Versions : npm 0.3.353 (2026-12-18), PyPI 0.2.200 (2026-12-18).

**Limites connues.**

- Hérite des limites de Claude Code (contexte, compaction, coût).
- Selon une source secondaire citant la doc : Anthropic n'autorise pas les développeurs tiers à proposer la connexion claude.ai ou ses limites de débit dans leurs produits sans accord préalable.
- Le prompt système est figé à la première requête d'une session et réutilisé ensuite, y compris après reprise (README Python) : un changement d'instructions n'a pas d'effet avant compaction ou nouvelle session.
- La page de vue d'ensemble officielle n'a pas pu être ouverte (redirection vers un hôte bloqué).

**Preuves d'usage.** NanoClaw déclare exécuter chaque agent via le Claude Agent SDK officiel par défaut. 369 versions npm publiées depuis septembre 2025.

**Sources.**

- <https://raw.githubusercontent.com/anthropics/claude-agent-sdk-typescript/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-agent-sdk-python/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-agent-sdk-python/main/LICENSE> — fichier LICENSE (primaire)
- <https://registry.npmjs.org/@anthropic-ai%2Fclaude-agent-sdk> — registre npm (primaire)
- <https://pypi.org/pypi/claude-agent-sdk/json> — registre PyPI (primaire)
- <https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers> — doc officielle (primaire)
- <https://apidog.com/blog/claude-agent-sdk-with-claude-plan-setup-guide/> — blog tiers citant la doc (secondaire)


### Claude Managed Agents (API hébergée, bêta)

Lien : <https://platform.claude.com/docs/en/managed-agents/overview>

**Ce qu'il fait réellement.** Harnais d'agent exécuté dans l'infrastructure d'Anthropic (ou bac à sable auto-hébergé) : sessions longues avec système de fichiers persistant, outils intégrés (bash, fichiers, recherche et lecture web, serveurs MCP), déploiements planifiés par cron, magasins de mémoire montés comme répertoires, orchestration multi-agents. Alternative au VPS : l'orchestrateur tourne chez Anthropic, pas sur votre machine.

**Prix.** Tokens aux tarifs API + 0,08 $ par heure de session à l'état `running` (le temps `idle` n'est pas facturé). Exemple officiel : 1 h de session Opus 5.5 avec 50k tokens d'entrée et 15k de sortie = 0,58 $. Couvert par les crédits API mensuels des forfaits Max / Ultra / Team.

**Open source.** Non (service propriétaire en bêta, en-tête `managed-agents-2026-04-01`).

**Limites connues.**

- Bêta : « Anthropic might refine behaviors between releases ».
- Non éligible Zero Data Retention ni HIPAA : transcriptions et état conservés côté serveur jusqu'à suppression.
- Multi-agents : un seul niveau de délégation, 20 agents au maximum par liste ; tous les agents partagent le même bac à sable, le même système de fichiers et les mêmes identifiants de coffre.
- Déploiements planifiés : 1 000 au maximum par organisation ; gigue jusqu'à 15 % de l'intervalle (maximum 9 minutes) ; les déclenchements manqués ne sont pas rattrapés ; une limitation de débit à la création de session est enregistrée comme échec sans nouvelle tentative.
- Mémoire : 8 magasins au maximum par session, attachables seulement à la création de la session ; « dreaming » (réorganisation de la mémoire) et tunnels MCP en research preview à accès restreint.
- Les outils intégrés listés ne comprennent ni téléphonie ni pilotage d'un Mac : ces actions passent par des serveurs MCP ou des outils personnalisés.

**Preuves d'usage.** Documentation officielle détaillée (API, SDK dans 9 langages, Terraform). Pas de retour d'expérience indépendant collecté dans cette session.

**Sources.**

- <https://platform.claude.com/docs/en/managed-agents/overview> — doc officielle (primaire)
- <https://platform.claude.com/docs/en/managed-agents/scheduled-deployments> — doc officielle (primaire)
- <https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration> — doc officielle (primaire)
- <https://platform.claude.com/docs/en/managed-agents/memory> — doc officielle (primaire)
- <https://platform.claude.com/docs/en/about-claude/pricing> — doc officielle (primaire)


### Outil mémoire de Claude (memory tool de l'API)

Lien : <https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool>

**Ce qu'il fait réellement.** Outil côté client : Claude demande des opérations de fichiers (view, create, str_replace, insert, delete, rename) sous un préfixe /memories, et c'est votre application qui les exécute sur le stockage de votre choix. L'API ajoute automatiquement une consigne demandant à Claude de consulter ce répertoire avant toute tâche. Ce n'est ni une base vectorielle ni un service hébergé.

**Prix.** Pas de supplément : tokens d'entrée et de sortie standards.

**Open source.** Fonction de l'API propriétaire ; des implémentations d'exemple sur système de fichiers local sont fournies dans les SDK Python et TypeScript (Apache-2.0 d'après les registres).

**Limites connues.**

- Vous devez écrire le gestionnaire de stockage et valider chaque chemin : la doc avertit qu'un chemin comme `/memories/../../secrets.env` peut sortir du répertoire.
- La doc recommande de plafonner la taille des fichiers et de purger les fichiers anciens : ces garde-fous sont à votre charge.
- « Claude usually refuses to write sensitive information to memory files » : pas une garantie, validation supplémentaire recommandée.
- Les SDK Go et Ruby n'ont pas d'assistant mémoire.

**Preuves d'usage.** Statut « stable » sur l'API Claude, Bedrock, Google Cloud et Microsoft Foundry d'après les métadonnées de la page.

**Sources.**

- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool> — doc officielle (primaire)


### OpenAI Codex (CLI, application de bureau, Codex Web cloud)

Lien : <https://developers.openai.com/codex>

**Ce qu'il fait réellement.** Codex CLI est un agent de code qui tourne localement ; `codex app` lance l'application de bureau ; Codex Web est l'agent cloud sur chatgpt.com/codex. Un mode non interactif existe (le dépôt renvoie à la doc officielle). Connexion par compte ChatGPT (Plus, Pro, Business, Edu, Enterprise) ou par clé API. Des tâches planifiées existent dans l'application selon des sources secondaires.

**Prix.** Inclus dans les forfaits ChatGPT payants (README). Sources secondaires contradictoires : Go 8 $/mois, Plus 20 $/mois, Pro à 100 / 200 / 500 $. Les exécutions planifiées compteraient dans les limites d'usage normales ; avec clé API, facturation aux tarifs API.

**Open source.** CLI open source Apache-2.0 (LICENSE vérifié). npm @openai/codex 0.179.0 publié le 2026-12-17. Codex Web et l'application sont des services propriétaires.

**Limites connues.**

- Documentation officielle (automatisations, limites, tarifs) non consultée : hôte bloqué, seulement des blogs tiers.
- Les limites par forfait diffèrent selon les sources.
- Orienté développement logiciel : aucune passerelle de messagerie ni mémoire long terme n'apparaît dans le README.

**Preuves d'usage.** 7 008 versions npm publiées depuis avril 2025. OpenClaw et NanoClaw proposent Codex comme moteur alternatif.

**Sources.**

- <https://raw.githubusercontent.com/openai/codex/main/README.md> — README officiel (primaire)
- <https://registry.npmjs.org/@openai%2Fcodex> — registre npm (primaire)
- <https://raw.githubusercontent.com/openai/codex/main/docs/exec.md> — doc du dépôt (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/providers/openai.md> — doc d'un tiers (OpenClaw)
- <https://enjoy.dev/blog/codex-on-a-schedule/> — blog tiers (secondaire)
- <https://www.morphllm.com/codex-pricing> — blog tiers (secondaire)


### xAI Grok : Grok Bot, Grok Build, API

Lien : <https://x.ai>

**Ce qu'il fait réellement.** D'après des sources secondaires uniquement. Grok Bot (bêta, lancé le 11 août 2026) : agents hébergés par xAI ; chaque compte reçoit une machine Linux cloud partagée avec navigateur, système de fichiers et terminal ; plusieurs Bots peuvent se passer des tâches ; un Bot peut enregistrer un flux comme routine et l'exécuter selon un planning. Grok Build : agent de code en terminal. API xAI : accès aux modèles au token. Le SDK Python officiel existe sur PyPI.

**Prix.** Sources secondaires contradictoires. Grok Bot : pas d'offre autonome, inclus dans des abonnements payants (une source : à partir de Premium 30 $/mois). API : Grok 4.7 à 2 $/6 $ par million de tokens entrée/sortie ; modèle Grok Build 0.1 à 1 $/2 $.

**Open source.** Grok Bot : service hébergé propriétaire, non auto-hébergeable d'après les descriptions. xai-sdk (Python) : Apache-2.0, version 1.21.0 du 2026-10-23. Licence de Grok Build : non trouvée.

**Limites connues.**

- Tous les Bots d'un compte partagent une machine, un système de fichiers et un jeu de connexions : pas de bac à sable séparé ; la doc xAI avertirait de ne pas traiter des Bots distincts comme une frontière de sécurité (rapporté).
- Les étapes de connexion et de paiement peuvent arrêter le Bot et rendre la main (rapporté).
- Produit récent sans historique de fiabilité sur des tâches complexes (rapporté).
- Aucune source ne montre Grok Bot sur Telegram ; déclencheurs cités : Slack et événements GitHub.
- Aucune fonction de tâches planifiées trouvée pour le CLI Grok Build.
- Aucune doc officielle xAI consultée.

**Preuves d'usage.** Seulement des revues de blogs (dont un test sur 7 jours). Pas de preuve d'usage en production.

**Sources.**

- <https://aliakbarfakhri.com/grok-bot-review/> — revue de blog (secondaire)
- <https://blog.openreplay.com/grok-bot-xai-agent-problem/> — blog technique (secondaire)
- <https://www.layer3labs.io/guides/grok-bot-review> — revue de blog (secondaire)
- <https://ntorres.dev/blog/grok-bot-guide> — blog (secondaire)
- <https://en.wikipedia.org/wiki/Grok_Build> — encyclopédie (secondaire)
- <https://benchlm.ai/xai/api-pricing> — agrégateur de prix (secondaire)
- <https://pypi.org/pypi/xai-sdk/json> — registre PyPI (primaire)


### Gemini CLI (et son remplaçant Antigravity CLI)

Lien : <https://geminicli.com/docs/>

**Ce qu'il fait réellement.** Agent de terminal open source de Google, avec mode non interactif pour scripts. Depuis le 18 juin 2026, il est réservé aux licences Gemini Code Assist Standard / Enterprise sur Google Cloud (plus anciennes clés API payantes et Vertex) : l'accès gratuit individuel et les forfaits Google AI Pro / Ultra ont été déplacés vers Antigravity CLI (`agy`), décrit comme un terminal de code multi-agents interactif.

**Prix.** Gemini CLI : plus d'offre gratuite ni de forfait grand public (README). Antigravity CLI : tarifs non trouvés.

**Open source.** Gemini CLI : Apache-2.0 (LICENSE vérifié), npm @google/gemini-cli 0.74.1 du 2026-12-17. Licence d'Antigravity CLI : non vérifiée.

**Limites connues.**

- « Enterprise Code Assist only » et « No free tier or Google AI plans » (README).
- « Not optimized for Gemini 4+ » : le harnais n'est pas réglé pour la génération de modèles actuelle.
- Pour un particulier, ce n'est plus un candidat réaliste d'orchestrateur ; Antigravity CLI n'a pas été étudié faute de sources accessibles.

**Preuves d'usage.** 851 versions npm publiées ; encore publié la semaine de la recherche.

**Sources.**

- <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/README.md> — README officiel (primaire)
- <https://registry.npmjs.org/@google%2Fgemini-cli> — registre npm (primaire)


### opencode

Lien : <https://opencode.ai>

**Ce qu'il fait réellement.** Agent de code open source en terminal, avec application de bureau en bêta. Deux agents intégrés (build à accès complet, plan en lecture seule) et un sous-agent général. Indépendant du fournisseur de modèle. Sert de moteur alternatif dans NanoClaw. Le README ne décrit ni planificateur, ni passerelle de messagerie, ni mémoire long terme.

**Prix.** Logiciel gratuit ; on paie le fournisseur de modèle.

**Open source.** Oui, MIT (LICENSE vérifié, « Copyright (c) 2025 opencode »). Le README recommande désormais le paquet npm @opencode/cli (2.6.4, publié le 2026-12-18) ; l'ancien paquet opencode-ai est en 1.19.6 (2026-11-17).

**Limites connues.**

- Outil de code, pas un assistant personnel permanent : il faudrait ajouter soi-même planification, canaux et mémoire.
- Deux paquets npm coexistent (opencode-ai et @opencode/cli) : risque d'installer l'ancien.
- Le dépôt a changé d'organisation (sst/opencode et anomalyco/opencode renvoient le même contenu).

**Preuves d'usage.** 12 268 versions npm publiées pour opencode-ai (inclut vraisemblablement des pré-versions).

**Sources.**

- <https://raw.githubusercontent.com/anomalyco/opencode/dev/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/anomalyco/opencode/master/LICENSE> — fichier LICENSE (primaire)
- <https://registry.npmjs.org/@opencode%2Fcli> — registre npm (primaire)
- <https://registry.npmjs.org/opencode-ai> — registre npm (primaire)


### OpenClaw (ex-Clawdbot / Moltbot)

Lien : <https://openclaw.ai>

**Ce qu'il fait réellement.** Passerelle d'assistant personnel auto-hébergée : un processus Gateway (plan de contrôle local) gère sessions, outils, événements et connexions aux messageries (Discord, iMessage, Slack, Teams, Telegram, WhatsApp et une vingtaine d'autres), avec applications compagnons. Les modèles et harnais (Claude, Codex, modèles locaux) sont des plugins. Planificateur intégré (tâches cron, webhooks, Gmail PubSub). Mémoire en fichiers Markdown sur disque (USER.md, MEMORY.md, notes quotidiennes). Plugin d'appels vocaux via Twilio, Telnyx ou Plivo (notifications sortantes, conversations multi-tours, voix temps réel full-duplex, appels entrants avec liste blanche).

**Prix.** Logiciel gratuit : « no paid tier, hosted service, or token ». Coûts réels : VPS, inférence (clé API ou abonnement réutilisé via le Claude CLI ou Codex), téléphonie chez l'opérateur choisi.

**Open source.** Oui, MIT (LICENSE : « Copyright (c) 2026 OpenClaw Foundation »). npm openclaw 2026.12.16 publié le 2026-12-19 (350 versions depuis le 2026-01-29). Les paquets npm clawdbot (2026-01-04 au 2026-01-25) et moltbot (2026-01-27) précèdent, ce qui est cohérent avec la chaîne de renommage.

**Limites connues.**

- Par défaut, les outils s'exécutent sur l'hôte pour la session principale tant que le bac à sable n'est pas configuré (README).
- La politique de sécurité du projet pose que le modèle n'est pas un acteur de confiance (« Assume prompt/content injection can manipulate behavior ») et que l'injection de prompt seule n'est pas traitée comme une vulnérabilité.
- Modèle de confiance mono-utilisateur : une Gateway partagée entre personnes qui ne se font pas confiance n'est pas recommandée.
- Historique de sécurité chargé en 2026 selon de nombreuses sources secondaires aux chiffres divergents : CVE-2026-25253 (exécution de code à distance en un clic), campagne de skills malveillants sur ClawHub, dizaines de milliers d'instances exposées sur Internet.
- Environ un demi-million de lignes de code, 53 fichiers de configuration et plus de 70 dépendances selon l'auteur de NanoClaw (source concurrente).
- Le plugin d'appels exige une URL de webhook publique : la configuration échoue si l'URL résout vers une adresse privée ou de boucle locale.
- Avec Anthropic : l'usage par abonnement via le Claude CLI tire sur les limites du forfait ; la doc OpenClaw recommande une clé API pour l'automatisation de production partagée et note qu'Anthropic peut changer la règle sans préavis côté OpenClaw.
- Pas de programme de bug bounty payant.

**Preuves d'usage.** Déploiement large attesté indirectement par les rapports d'instances exposées (30 000 à plus de 250 000 selon les sources) et par l'existence d'une fondation 501(c)(3) qui emploie l'équipe. Qualité réelle des appels vocaux : non évaluée.

**Sources.**

- <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/LICENSE> — fichier LICENSE (primaire)
- <https://registry.npmjs.org/openclaw> — registre npm (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> — politique de sécurité du projet (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/plugins/voice-call.md> — doc du projet (primaire)
- <https://registry.npmjs.org/@openclaw%2Fvoice-call> — registre npm (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/providers/anthropic.md> — doc du projet décrivant la politique d'un tiers
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/automation/cron-jobs.md> — doc du projet (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/concepts/memory.md> — doc du projet (primaire)
- <https://openclawdc.com/blog/openclaw-cve-2026-all/> — blog tiers (secondaire)
- <https://clawtrust.ai/blog/openclaw-security-341-malicious-skills-and-what-we-do-about-it> — blog d'un éditeur concurrent (secondaire)
- <https://hivesecurity.gitlab.io/blog/openclaw-ai-agent-security-crisis-2026/> — blog sécurité (secondaire)


### Hermes Agent (Nous Research)

Lien : <https://hermes-agent.nousresearch.com/>

**Ce qu'il fait réellement.** Agent auto-hébergé avec passerelle de messagerie en un seul processus (Telegram, Discord, Slack, WhatsApp, Signal, e-mail, CLI), planificateur cron intégré avec livraison sur n'importe quelle plateforme, sous-agents isolés, mémoire gérée par l'agent (recherche plein texte FTS5 dans les sessions passées, résumés) et création automatique de skills après des tâches complexes. Six backends de terminal : local, Docker, SSH, Modal, Daytona, Vercel Sandbox. Fonctionne avec n'importe quel fournisseur de modèle. Importe réglages, mémoires et skills depuis OpenClaw, Claude Code, Codex ou Cursor.

**Prix.** Logiciel gratuit. Le README affirme qu'il tourne sur un VPS à 5 $ ; l'inférence se paie au fournisseur choisi (Nous Portal, OpenRouter, OpenAI, endpoint personnel). Tarif de l'abonnement Nous Portal : non relevé.

**Open source.** Oui, MIT (LICENSE : « Copyright (c) 2025 Nous Research »). Version 1.0.6 dans le pyproject.toml du dépôt ; PyPI affiche 0.19.0 du 2026-07-20 (écart signalé dans conflicts). Installation principale par script.

**Limites connues.**

- La politique de sécurité du projet dit que la seule frontière de sécurité face à un LLM adverse est le système d'exploitation ; la porte d'approbation des commandes, la rédaction des secrets et le scanner de skills sont des heuristiques, pas des barrières.
- Le backend de terminal par défaut est local : l'isolation demande de choisir Docker, SSH ou un bac à sable cloud.
- Mémoire automatique mais opaque selon une revue ; le magasin intégré supprimerait des entrées sans trace de la session source (rapporté).
- En retrait de Claude Code et Codex CLI comme agent de code selon une évaluation tierce (pas d'intégration LSP ni AST).
- Décrit par Decrypt comme bon exécutant solo, là où OpenClaw serait meilleur orchestrateur.
- Aucune fonction d'appel téléphonique dans le README (seulement la transcription de mémos vocaux).
- Pas de bug bounty.

**Preuves d'usage.** Couverture par DeepLearning.AI (The Batch) et tests publiés par Decrypt. Pas de benchmark indépendant contrôlé trouvé.

**Sources.**

- <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/SECURITY.md> — politique de sécurité du projet (primaire)
- <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/LICENSE> — fichier LICENSE (primaire)
- <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/pyproject.toml> — fichier du dépôt (primaire)
- <https://pypi.org/pypi/hermes-agent/json> — registre PyPI (primaire)
- <https://decrypt.co/364211/what-is-hermes-open-source-ai-agent-openclaw-competitor> — presse spécialisée (secondaire)
- <https://www.deeplearning.ai/the-batch/hermes-agent-challenges-openclaw> — lettre d'information technique (secondaire)


### NanoClaw

Lien : <https://nanoclaw.dev>

**Ce qu'il fait réellement.** Assistant auto-hébergé à un seul processus hôte qui exécute chaque agent dans son propre conteneur Docker (isolation par système de fichiers, utilisateur non root, un conteneur par session). Par défaut l'agent tourne via le Claude Agent SDK officiel ; Codex, Cursor et OpenCode sont proposés en alternative. Canaux installés à la demande par skills : WhatsApp, Telegram, Discord, Slack, Teams, Signal, iMessage, e-mail, et « Dial (SMS and voice calls) ». Tâches planifiées avec « script gates » pour ne pas réveiller l'agent sans travail. Passerelle d'identifiants : l'agent ne détient pas les clés API brutes.

**Prix.** Logiciel gratuit ; compte NanoClaw gratuit et facultatif (image d'agent durcie, application Slack gérée). L'inférence se paie au fournisseur.

**Open source.** Oui, MIT (LICENSE : « Copyright (c) 2026 Gavriel »). Version 2026.11.0 dans package.json ; absent de npm (installation par git clone puis nanoclaw.sh). Le README pointe vers github.com/nanocoai/nanoclaw.

**Limites connues.**

- Personnalisation par modification du code : il faut maintenir son propre fork.
- Le parcours d'installation par défaut passe par un compte et un portail ; des diagnostics d'installation sont envoyés à PostHog sauf si NANOCLAW_NO_DIAGNOSTICS=1.
- Les messages entrants restent traités comme une injection de prompt potentielle : l'isolation limite les dégâts, elle n'empêche pas la manipulation.
- Dépend par défaut du Claude Agent SDK, donc des règles d'usage et de facturation d'Anthropic.
- Détails et qualité du canal Dial (appels vocaux) non vérifiés ; aucune revue indépendante obtenue.

**Preuves d'usage.** Non établie dans cette session : seulement la documentation du projet.

**Sources.**

- <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/docs/SECURITY.md> — doc du projet (primaire)
- <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/LICENSE> — fichier LICENSE (primaire)
- <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/package.json> — fichier du dépôt (primaire)


### Letta / Letta Code (ex-MemGPT)

Lien : <https://docs.letta.com>

**Ce qu'il fait réellement.** Harnais d'agents à état : l'agent réécrit ses propres blocs mémoire, skills et prompts ; tout le contexte est versionné par git (MemFS). Sous-agents, canaux Telegram / Slack / Discord, crons et « heartbeats », recherche dans les messages. Utilisable en CLI, dans le navigateur (chat.letta.com) ou comme serveur (`letta server`) pour des agents permanents. L'ancien serveur d'API Letta V1 est archivé : le code actif vit dans letta-ai/letta-code.

**Prix.** Open source auto-hébergeable gratuitement. Letta Cloud (sources secondaires) : offre gratuite jusqu'à trois agents avec vos propres clés de modèle, Pro à 20 $/mois. Page officielle non consultée.

**Open source.** Oui, Apache-2.0 (LICENSE vérifié pour letta et letta-code). npm @letta-ai/letta-code 0.34.108 du 2026-12-18 ; PyPI letta 0.34.12 du 2026-10-12.

**Limites connues.**

- Letta Cloud est le backend par défaut au premier lancement ; le mode local doit être choisi explicitement.
- Les ordinateurs distants et la gestion des secrets exigent une connexion Letta.
- Le « dreaming » automatique côté client est désactivé par défaut sous Windows natif.
- Version 0.x et refonte récente (abandon de l'API V1) : stabilité des interfaces non garantie.

**Preuves d'usage.** 489 versions npm depuis octobre 2025. Pas de retour de production indépendant collecté.

**Sources.**

- <https://raw.githubusercontent.com/letta-ai/letta/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/letta-ai/letta-code/main/README.md> — README officiel (primaire)
- <https://registry.npmjs.org/@letta-ai%2Fletta-code> — registre npm (primaire)
- <https://adityaarsharma.com/mem0-vs-zep-vs-letta/> — blog comparatif (secondaire)


### Mem0

Lien : <https://mem0.ai>

**Ce qu'il fait réellement.** Couche mémoire pour agents : extrait des faits des conversations par un appel LLM, les stocke, puis les retrouve par recherche sémantique, mots-clés BM25 et correspondance d'entités. L'algorithme d'avril 2026 est en ajout seul : les mémoires s'accumulent, rien n'est écrasé. Existe en SDK open source et en plateforme gérée.

**Prix.** SDK open source gratuit (on paie le LLM et le stockage). Plateforme (sources secondaires) : offre Hobby gratuite avec 10 000 ajouts et 1 000 recherches par mois, Starter 19 $/mois, Pro 249 $/mois.

**Open source.** Oui pour le SDK, Apache-2.0 (LICENSE vérifié). PyPI mem0ai 2.2.1 et npm mem0ai 3.3.1, tous deux du 2026-09-25. La plateforme gérée contient des optimisations propriétaires.

**Limites connues.**

- Les scores publiés (LoCoMo 92,5 ; LongMemEval 94,4) sont auto-déclarés et concernent la plateforme gérée : « proprietary optimizations not available in the open-source SDK ».
- Ajout seul : sans mise à jour ni suppression, la gestion des faits périmés repose sur le classement temporel à la recherche.
- Incertitude sur le palier tarifaire qui inclut la mémoire en graphe.
- Dernière version datée de septembre 2026, soit près de trois mois avant la recherche.

**Preuves d'usage.** Société Y Combinator S24 d'après le README. Pas de retour de production indépendant collecté.

**Sources.**

- <https://raw.githubusercontent.com/mem0ai/mem0/main/README.md> — README officiel (primaire)
- <https://pypi.org/pypi/mem0ai/json> — registre PyPI (primaire)
- <https://registry.npmjs.org/mem0ai> — registre npm (primaire)
- <https://www.theagentstack.dev/guides/mem0-vs-zep-vs-letta/> — blog comparatif (secondaire)


### Zep / Graphiti

Lien : <https://www.getzep.com>

**Ce qu'il fait réellement.** Graphiti est une bibliothèque Python qui construit et interroge un graphe de contexte temporel : entités, relations avec fenêtre de validité (vrai depuis / remplacé le), et épisodes sources pour la provenance. Recherche hybride sémantique, mots-clés et parcours de graphe. Vous fournissez la base de graphe, le LLM et le modèle d'embeddings, et vous construisez le service autour. Zep est le produit cloud d'entreprise bâti dessus ; le dépôt getzep/zep ne contient que des exemples.

**Prix.** Graphiti : gratuit (coûts de base de graphe et de LLM à votre charge). Zep Cloud (sources secondaires contradictoires) : palier Flex à 125 $/mois pour 50 000 crédits selon une source, environ 25 $/mois selon une autre ; offre gratuite de 1 000 ou 10 000 crédits par mois.

**Open source.** Graphiti : oui, Apache-2.0 (LICENSE vérifié), graphiti-core 1.0.1 du 2026-12-17. Zep Cloud : service propriétaire ; SDK zep-cloud 4.2.0 du 2026-11-24.

**Limites connues.**

- Graphiti exige une base de graphe (Neo4j 5.26, FalkorDB 1.1.2, Amazon Neptune, ou Relate embarqué) : une brique d'infrastructure de plus sur le VPS.
- « Graphiti works best with LLM services that support Structured Output ».
- Concurrence basse par défaut pour éviter les erreurs 429 des fournisseurs de LLM : l'ingestion peut être lente.
- L'ingestion consomme des appels LLM à chaque épisode : coût non chiffré dans cette recherche.
- Zep vise l'entreprise (« enterprise context layer ») : surdimensionné pour un assistant personnel.

**Preuves d'usage.** Graphiti est présenté comme le moteur du produit commercial Zep. Pas de retour de production indépendant collecté.

**Sources.**

- <https://raw.githubusercontent.com/getzep/graphiti/main/README.md> — README officiel (primaire)
- <https://raw.githubusercontent.com/getzep/zep/main/README.md> — README officiel (primaire)
- <https://pypi.org/pypi/graphiti-core/json> — registre PyPI (primaire)
- <https://www.cognee.ai/mem0-vs-zep> — blog d'un concurrent (secondaire)


### MemMachine

Lien : <https://docs.memmachine.ai>

**Ce qu'il fait réellement.** Couche mémoire long terme open source en mode client-serveur : mémoire épisodique en graphe, mémoire de profil (faits et préférences) en SQL, mémoire de travail de session. Le client Python parle à un serveur MemMachine à lancer localement ou à la plateforme hébergée.

**Prix.** Open source gratuit en auto-hébergement ; compte gratuit mentionné pour la plateforme hébergée. Tarifs payants : non trouvés.

**Open source.** Oui, Apache-2.0 (LICENSE vérifié). PyPI memmachine-server 0.4.0 du 2026-10-08 ; paquet memmachine 0.4.0 du 2026-11-21.

**Limites connues.**

- Version 0.4.0 : projet jeune.
- Exige un serveur dédié en fonctionnement, donc un service de plus à opérer.
- Aucune preuve d'usage en production ni évaluation indépendante trouvée.

**Preuves d'usage.** Non établie.

**Sources.**

- <https://raw.githubusercontent.com/MemMachine/MemMachine/main/README.md> — README officiel (primaire)
- <https://pypi.org/pypi/memmachine-server/json> — registre PyPI (primaire)


### Constats

- **prouvé** — Un orchestrateur permanent sur VPS Linux, pilotable par messagerie depuis un téléphone, avec planification, mémoire sur fichiers et délégation à des sous-agents, existe sur étagère dans au moins cinq outils documentés : Claude Code avec Channels, OpenClaw, Hermes Agent, NanoClaw et Letta Code. Cela prouve que les fonctions sont documentées, pas qu'elles tiennent des semaines sans intervention. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/README.md> <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/README.md> <https://raw.githubusercontent.com/letta-ai/letta-code/main/README.md>
- **prouvé** — Claude Code Channels est en research preview avec trois plugins officiels (Telegram, Discord, iMessage). Le plugin iMessage ne fonctionne que sous macOS : sur un VPS Linux seuls Telegram et Discord sont utilisables, et la session doit rester lancée avec --channels. <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/telegram/README.md> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **prouvé** — Remote Control et /schedule de Claude Code sont désactivés dès qu'une clé API est configurée : ils exigent une connexion claude.ai. À l'inverse, --bare pour les appels -p scriptés exige une clé API et désactive l'auto-mémoire. Le choix d'authentification conditionne donc les fonctions disponibles. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **rapporté** — Règle actuelle rapportée pour l'usage d'un abonnement Claude par un agent automatisé : l'Agent SDK, claude -p et les applications tierces connectées avec un compte Claude tirent sur les limites du forfait ; le crédit mensuel Agent SDK séparé, annoncé en mai 2026, est suspendu depuis le 15 juin 2026. L'article officiel du centre d'aide n'a pas pu être ouvert. <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/providers/anthropic.md> <https://apidog.com/blog/claude-agent-sdk-with-claude-plan-setup-guide/> <https://www.totalum.app/blog/claude-agent-sdk-totalum-2026> <https://www.shippingskool.com/blog/anthropic-claude-oauth-pricing-changed-for-openclaw>
- **rapporté** — En 2026, Anthropic a restreint l'usage des jetons OAuth d'abonnement dans des harnais tiers comme OpenClaw : modification des conditions en février, application le 4 avril 2026 selon plusieurs sources. La règle a ensuite bougé (annonce d'un crédit en mai, suspension en juin). C'est un risque de dépendance pour tout orchestrateur bâti sur un abonnement. <https://www.mindstudio.ai/blog/anthropic-openclaw-ban-oauth-authentication> <https://dev.to/mcrolly/anthropic-kills-claude-subscription-access-for-third-party-tools-like-openclaw-what-it-means-for-3ipc> <https://natural20.com/coverage/anthropic-banned-openclaw-oauth-claude-code-third-party>
- **prouvé** — Les forfaits Max, Ultra et Team incluent des crédits API mensuels (100 $, 200 $, jusqu'à 500 $ mutualisés) qui couvrent l'API Claude, Managed Agents et l'Agent SDK, mais pas Claude Code ; ils expirent en fin de cycle et, une fois épuisés, les requêtes s'arrêtent sans jamais être imputées au forfait. <https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers>
- **prouvé** — Tarifs API Anthropic au 2026-12-19 par million de tokens entrée/sortie : Opus 5.5 4 $/20 $, Sonnet 5.5 2 $/10 $, Haiku 5.5 0,10 $/0,50 $ jusqu'à 100k tokens de prompt, Fable 5.2 8 $/40 $. Managed Agents ajoute 0,08 $ par heure de session active. <https://platform.claude.com/docs/en/about-claude/pricing>
- **incertain** — Aucune mesure du coût réel ni de la dérive de contexte d'un orchestrateur personnel 24/7 n'a été trouvée. Indices côté éditeur : Anthropic qualifie les agent teams de « token-intensive » et a ajouté un suivi par boucle pour repérer les tâches /loop « runaway or chatty ». <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **prouvé** — OpenClaw est sous licence MIT, porté par une fondation 501(c)(3), sans offre payante ; il fournit passerelle multi-messageries, planificateur, mémoire Markdown et un plugin d'appels vocaux réels via Twilio, Telnyx ou Plivo, y compris conversations multi-tours et voix temps réel. <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/LICENSE> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/plugins/voice-call.md>
- **rapporté** — OpenClaw a connu en 2026 une série d'incidents de sécurité : une faille d'exécution de code à distance (CVE-2026-25253), des skills malveillants sur ClawHub et un grand nombre d'instances exposées sur Internet. Les ordres de grandeur divergent fortement entre sources, toutes secondaires. <https://openclawdc.com/blog/openclaw-cve-2026-all/> <https://clawtrust.ai/blog/openclaw-security-341-malicious-skills-and-what-we-do-about-it> <https://hivesecurity.gitlab.io/blog/openclaw-ai-agent-security-crisis-2026/> <https://www.betterclaw.io/blog/openclaw-security-2026> <https://clawspiral.com/news/2026-04-22-security-crisis-138-cves/>
- **prouvé** — Les trois passerelles open source disent elles-mêmes que le modèle n'est pas une frontière de sécurité. OpenClaw : supposer que l'injection de prompt peut manipuler l'agent, outils exécutés sur l'hôte par défaut. Hermes : seule l'isolation au niveau du système d'exploitation compte. NanoClaw : le conteneur est la frontière principale. Un agent qui lit des messages, des pages web et des e-mails tout en ayant un shell reste manipulable ; l'isolation ne fait que limiter les dégâts. <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/SECURITY.md> <https://raw.githubusercontent.com/qwibitai/nanoclaw/main/docs/SECURITY.md>
- **rapporté** — « Grok Bots » correspond vraisemblablement à Grok Bot, produit bêta d'xAI lancé le 11 août 2026 : des agents hébergés sur une machine Linux cloud partagée par compte, capables de routines planifiées. C'est un service hébergé, pas une brique installable sur son VPS. Le rapprochement avec les posts de Powlisher est une inférence par le nom, non vérifiée. <https://blog.openreplay.com/grok-bot-xai-agent-problem/> <https://aliakbarfakhri.com/grok-bot-review/> <https://www.layer3labs.io/guides/grok-bot-review> <https://ntorres.dev/blog/grok-bot-guide>
- **prouvé** — Gemini CLI n'est plus accessible aux particuliers : depuis le 18 juin 2026 l'accès gratuit et les forfaits Google AI Pro / Ultra sont passés à Antigravity CLI, et Gemini CLI est réservé aux licences Code Assist d'entreprise. <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/README.md>
- **rapporté** — Codex CLI est open source (Apache-2.0), tourne localement et se connecte avec un forfait ChatGPT ; selon la doc d'OpenClaw, OpenAI autorise explicitement l'usage de l'OAuth d'abonnement dans des outils tiers, à l'inverse de la position rapportée d'Anthropic. Les tâches planifiées de l'application Codex ne sont attestées que par des sources secondaires. <https://raw.githubusercontent.com/openai/codex/main/README.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/providers/openai.md> <https://enjoy.dev/blog/codex-on-a-schedule/>
- **prouvé** — La mémoire native des orchestrateurs est faite de fichiers texte, pas d'une base intelligente : index MEMORY.md plafonné à 200 lignes et 25 Ko dans Claude Code, fichiers Markdown dans OpenClaw, répertoire /memories géré par votre code pour l'outil mémoire de l'API. Les couches dédiées (Mem0, Graphiti, MemMachine, Letta) ajoutent extraction et recherche, au prix d'appels LLM et d'infrastructure supplémentaires ; leurs performances publiées sont auto-déclarées. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/concepts/memory.md> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool> <https://raw.githubusercontent.com/mem0ai/mem0/main/README.md> <https://raw.githubusercontent.com/getzep/graphiti/main/README.md>
- **prouvé** — La délégation multi-agents est bornée même chez l'éditeur : dans Claude Managed Agents, un seul niveau de délégation, 20 agents au plus, et tous partagent le même bac à sable et les mêmes identifiants. Dans Claude Code, les agent teams restent en research preview. <https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **incertain** — Pour cette catégorie, la partie facile est l'assemblage (VPS, passerelle ou session Claude Code, bot Telegram, cron, fichiers mémoire). Les parties qui restent difficiles ou à développer : qualité de la mémoire dans la durée, maîtrise du coût, isolation face à l'injection de prompt, pont vers un Mac pour iMessage, et stabilité des règles d'usage des abonnements. Cette évaluation est une synthèse des limites documentées, non un résultat mesuré. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md>

### Cherché, non trouvé

- Posts de Powlisher : x.com inaccessible, donc aucune vérification du système décrit ni du sens exact de « Grok Bots ».
- Texte officiel de l'article du centre d'aide Anthropic « Use the Claude Agent SDK with your Claude plan » et rédaction actuelle des conditions sur les jetons OAuth dans des outils tiers : hôte bloqué, seulement des sources secondaires et la doc OpenClaw.
- Pages officielles de la doc Claude Code (channels, remote control, tâches planifiées, vue d'ensemble de l'Agent SDK) : non ouvertes directement ; je me suis appuyé sur le changelog, les README des plugins officiels et des résumés de recherche.
- Prix officiels des forfaits Claude Pro / Max / Ultra et leurs limites d'usage : seulement des blogs tiers.
- Coût mesuré d'un orchestrateur personnel 24/7 et retours d'expérience indépendants sur la dérive de contexte ou la tenue sur plusieurs semaines : rien trouvé, et deux recherches sur ce sujet ont été refusées pour budget de recherche épuisé.
- Documentation officielle OpenAI sur les automatisations et tâches planifiées de Codex, les limites et les tarifs.
- Documentation officielle xAI sur Grok Bot et Grok Build ; licence de Grok Build ; existence de tâches planifiées dans le CLI Grok Build ; intégration Telegram de Grok Bot.
- Antigravity CLI : tarifs, licence, mode non interactif.
- NanoClaw : revue indépendante, et détails du canal « Dial » (appels vocaux et SMS).
- Hermes Agent : aucune fonction d'appel téléphonique repérée dans le README ; tarif de Nous Portal non relevé.
- MemMachine : tarifs de la plateforme hébergée et preuve d'usage en production.
- Pages tarifaires officielles de Mem0, Zep et Letta.
- Planificateur, passerelle de messagerie ou mémoire long terme intégrés à opencode ou à Codex CLI : rien dans les README lus.
- Budget de recherche : sur environ 19 recherches web tentées, 8 ont été refusées (budget partagé épuisé) ; les registres npm et PyPI, les dépôts GitHub en brut et platform.claude.com ont servi de sources primaires de remplacement.

### Contradictions entre sources

- Politique Anthropic sur les abonnements : certaines sources disent que l'interdiction de 2026 visait aussi l'Agent SDK d'Anthropic, d'autres non ; des articles anciens décrivent un crédit Agent SDK séparé effectif au 15 juin 2026, des articles plus récents (et la doc OpenClaw) disent que ce changement est suspendu et que l'usage programmatique tire toujours sur les limites du forfait.
- OpenClaw, nombre de CVE : 138 selon une source, 543 selon une autre. CVE-2026-25253 notée CVSS 8.8 ou 9.8 selon les sources, avec une date de divulgation en janvier ou début mars 2026.
- OpenClaw, instances exposées : d'environ 30 000 à plus de 135 000, voire 258 305 selon les sources.
- OpenClaw, skills malveillants sur ClawHub : 341 (audit d'environ 2 857 skills), 1 184, ou plus de 1 400 selon la source et la date.
- Hermes Agent, version : 1.0.6 dans le pyproject.toml du dépôt, 0.19.0 (2026-07-20) sur PyPI.
- Hermes contre OpenClaw sur la sécurité : une revue juge Hermes plus sûr (skills sélectionnés), la documentation d'OpenClaw conteste cette lecture ; les deux sources sont intéressées.
- Claude Agent SDK, licence : fichier LICENSE MIT dans le dépôt Python, mais README qui soumet l'usage aux Commercial Terms of Service d'Anthropic ; dépôt TypeScript « All rights reserved ».
- opencode, paquet npm : opencode-ai 1.19.6 (2026-11-17) contre @opencode/cli 2.6.4 (2026-12-18), ce dernier étant celui que recommande le README.
- Codex, tarifs et limites : forfait Pro cité à 100, 200 et 500 $ ; limites par fenêtre de 5 heures différentes selon les sources ; une source décrit un quota d'automatisation freemium incompatible avec les autres.
- Grok, abonnements : une source liste Plus 8 $, Premium 30 $, Super 100 $, Ultra 200 $ ; une autre SuperGrok 30 $ et SuperGrok Heavy 299 $.
- Zep, tarifs : palier Flex à 125 $/mois selon une source, environ 25 $/mois selon une autre ; offre gratuite de 1 000 ou 10 000 crédits.
- Mem0, mémoire en graphe : réservée au palier Pro à 249 $/mois selon une source, disponible sur tous les paliers d'après la doc selon une autre.
- NanoClaw, emplacement du dépôt : le README servi depuis qwibitai/nanoclaw désigne github.com/nanocoai/nanoclaw comme dépôt officiel.

## H. Plusieurs IA et interface vocale


### OpenRouter

Lien : <https://openrouter.ai/>

**Ce qu'il fait réellement.** Service hébergé qui expose une API unique vers les modèles de nombreux fournisseurs (une clé, une facturation). C'est la brique utilisée par défaut par llm-council de Karpathy et par une intégration officielle de Home Assistant. Ce n'est pas un orchestrateur d'agents : il route des requêtes de complétion.

**Prix.** Selon des blogs tiers datés d'octobre à mi-décembre 2026 (page officielle non consultée) : 5,5 % de frais à l'achat de crédits (minimum 0,80 $ par carte ; 5 % en crypto ; 8 % en plan Business) ; tokens facturés au prix catalogue du fournisseur sans majoration ; en BYOK, aucun frais sur les premiers 25 000 $/mois d'inférence au prix catalogue, puis 5 %. Coût total réel = prix des modèles + ces frais.

**Open source.** Non (service propriétaire)

**Limites connues.**

- Les prompts transitent par un intermédiaire supplémentaire
- Chiffres de prix non vérifiés sur la page officielle (hôte bloqué) ; une source donne un plafond BYOK Enterprise de 200 000 $ que les autres ne confirment pas
- Aucune capacité voix temps réel vérifiée dans cette session

**Preuves d'usage.** Intégration officielle Home Assistant depuis la version 2025.8 ; fournisseur par défaut du dépôt llm-council.

**Sources.**

- <https://startupcredits.fyi/blog/openrouter-pricing/> — blog tiers (secondaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/open_router.markdown> — documentation officielle (primaire)
- <https://raw.githubusercontent.com/karpathy/llm-council/master/README.md> — README du dépôt (primaire)


### LiteLLM

Lien : <https://github.com/BerriAI/litellm>

**Ce qu'il fait réellement.** Bibliothèque Python et proxy auto-hébergé (« AI Gateway ») qui traduit le format OpenAI vers 100+ fournisseurs (OpenAI, Anthropic, Gemini, Bedrock, Azure...). Sert de point d'entrée unique pour ses propres clés. Le SDK OpenAI Agents le cite comme voie d'accès à d'autres modèles.

**Prix.** Gratuit en auto-hébergement (licence MIT). Offres Enterprise et proxy hébergé mentionnées dans le README, prix non vérifiés. Coût réel = prix des fournisseurs + hébergement du proxy.

**Open source.** Oui, MIT, sauf le répertoire litellm/enterprise/ sous licence distincte. Version PyPI 1.114.2 publiée le 2026-12-19.

**Limites connues.**

- Deux compromissions de la chaîne d'approvisionnement en 2026 : versions 1.82.7 et 1.82.8 (24 mars, identifiants PyPI du mainteneur volés via la compromission de Trivy, plus de 119 000 téléchargements selon PyPI) et version 1.107.0 (21 octobre, PyPI + images Docker, voleur d'identifiants et RAT, environ 2 heures en ligne)
- Le proxy concentre toutes les clés API : cible à forte valeur, à épingler par version et à isoler
- À exploiter et sécuriser soi-même

**Preuves d'usage.** Rythme de publication quotidien sur PyPI ; cité dans le README du SDK OpenAI Agents. Pas de chiffre d'usage vérifié dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/BerriAI/litellm/main/LICENSE> — LICENSE (primaire)
- <https://pypi.org/pypi/litellm/json> — métadonnées PyPI (primaire)
- <https://snyk.io/blog/poisoned-security-scanner-backdooring-litellm/> — blog sécurité (secondaire)
- <https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-docker/> — blog sécurité (secondaire)


### Codex plugin for Claude Code (openai/codex-plugin-cc)

Lien : <https://github.com/openai/codex-plugin-cc>

**Ce qu'il fait réellement.** Plugin officiel OpenAI qui ajoute à Claude Code des commandes /codex:review (revue en lecture seule), /codex:adversarial-review, /codex:rescue (délégation d'une tâche à Codex via un sous-agent), /codex:transfer (transfert de la session Claude Code vers un fil Codex), /codex:status, /codex:result, /codex:cancel. Il pilote le binaire codex local et son app server, avec la même authentification et la même configuration.

**Prix.** Plugin gratuit. Nécessite un abonnement ChatGPT (y compris Free) ou une clé API OpenAI ; l'usage est décompté des limites Codex.

**Open source.** Oui, Apache-2.0

**Limites connues.**

- Le « review gate » (hook Stop) peut créer une boucle Claude/Codex longue et vider rapidement les limites d'usage (avertissement du README)
- /codex:review n'est pas orientable et ne prend pas de consigne personnalisée
- Les deux agents travaillent sur la même machine et le même checkout : pas d'isolation
- Nécessite Node.js 18.18+ et un Codex installé et connecté

**Preuves d'usage.** Dépôt officiel OpenAI avec documentation d'installation ; aucun chiffre d'usage vérifié.

**Sources.**

- <https://raw.githubusercontent.com/openai/codex-plugin-cc/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/openai/codex-plugin-cc/main/LICENSE> — LICENSE (primaire)


### Sens inverse : claude mcp serve + codex mcp (Codex CLI)

Lien : <https://github.com/openai/codex>

**Ce qu'il fait réellement.** Claude Code peut s'exposer comme serveur MCP (commande claude mcp serve, présente dans le changelog officiel). Le CLI Codex sait enregistrer des serveurs MCP externes (codex mcp list/get/add/remove/login/logout) et s'exécuter sans interface (codex exec). Brancher l'un sur l'autre est donc possible en principe ; cette combinaison n'a pas été testée dans cette session et je n'ai pas trouvé de documentation officielle qui la décrit.

**Prix.** CLI gratuits ; usage facturé par les abonnements ou clés API respectifs.

**Open source.** Codex CLI : oui, Apache-2.0 (npm @openai/codex 0.179.0). Claude Code : non (npm @anthropic-ai/claude-code 2.1.353, licence propriétaire « SEE LICENSE IN README.md »).

**Limites connues.**

- Aucune sous-commande mcp-server (Codex exposé comme serveur MCP) dans le code actuel du CLI Codex : l'énumération des sous-commandes de codex-rs/cli/src/main.rs n'en contient pas
- codex app-server est marqué [experimental] dans le code
- claude mcp serve n'offre pas les sous-agents fork (changelog) et a un historique de correctifs sur les schémas de sortie et les agents
- Combinaison Codex -> Claude Code non testée ici

**Preuves d'usage.** Non établi.

**Sources.**

- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (primaire)
- <https://raw.githubusercontent.com/openai/codex/main/codex-rs/cli/src/main.rs> — code source (primaire)
- <https://raw.githubusercontent.com/openai/codex/main/codex-rs/cli/src/mcp_cmd.rs> — code source (primaire)


### PAL MCP (anciennement Zen MCP)

Lien : <https://github.com/BeehiveInnovations/pal-mcp-server>

**Ce qu'il fait réellement.** Serveur MCP à brancher dans Claude Code, Codex CLI, Gemini CLI ou Cursor, qui donne à l'agent principal des outils pour interroger d'autres modèles (Gemini, OpenAI, Anthropic, Grok, Azure, Ollama, OpenRouter). Outil consensus (avis de plusieurs modèles) et outil clink (lancer un autre CLI d'agent comme sous-agent isolé, par exemple Codex depuis Claude Code).

**Prix.** Gratuit ; on paie les API des modèles appelés.

**Open source.** Oui, Apache-2.0

**Limites connues.**

- Projet communautaire, pas un produit d'éditeur
- Chaque avis supplémentaire multiplie les appels et donc le coût en tokens
- Affirmations du README non testées dans cette session

**Preuves d'usage.** Non établi (nombre d'étoiles non vérifiable, api.github.com bloqué).

**Sources.**

- <https://raw.githubusercontent.com/BeehiveInnovations/pal-mcp-server/main/README.md> — README du dépôt (primaire)


### llm-council (Karpathy) et dérivés

Lien : <https://github.com/karpathy/llm-council>

**Ce qu'il fait réellement.** Application web locale (FastAPI + React) en trois étapes : chaque modèle répond, chaque modèle classe les réponses anonymisées des autres, un modèle « Chairman » synthétise. Tout passe par OpenRouter. Dérivés lus : amiable-dev/llm-council (bibliothèque Python, serveur MCP et API HTTP) et jacob-bd/llm-council-plus (déprécié, déplacé vers the-ai-counsel).

**Prix.** Gratuit ; chaque question coûte N réponses + N évaluations + 1 synthèse en tokens, plus les frais OpenRouter.

**Open source.** Code public ; aucun fichier LICENSE à la racine du dépôt de Karpathy (LICENSE, LICENSE.md, LICENSE.txt, COPYING : HTTP 404). amiable-dev/llm-council : MIT.

**Limites connues.**

- L'auteur écrit : « 99% vibe coded as a fun Saturday hack » et « I'm not going to support it in any way »
- Absence de licence explicite sur le dépôt d'origine : droit de réutilisation incertain
- amiable-dev/llm-council : avis de sécurité GHSA-v5x5-4w8j-gwvq (ajouté le 2026-12-08, sévérité High, Windows) et serveur HTTP vulnérable s'il tourne sans jeton
- Aucune évaluation publiée du gain d'un conseil de ce type trouvée dans cette session
- Latence et coût multipliés par le nombre de modèles

**Preuves d'usage.** Aucune. Présenté par son auteur comme une inspiration, pas comme un outil maintenu.

**Sources.**

- <https://raw.githubusercontent.com/karpathy/llm-council/master/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/amiable-dev/llm-council/master/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/jacob-bd/llm-council-plus/main/README.md> — README du dépôt (primaire)


### Model Context Protocol (MCP)

Lien : <https://modelcontextprotocol.io>

**Ce qu'il fait réellement.** Protocole qui relie un agent à des outils et des données (serveurs MCP). C'est le mécanisme d'intégration commun à Claude Code, Codex CLI, Home Assistant, LiveKit Agents, OpenAI Agents SDK et Google ADK. Il connecte un agent à des outils, pas des agents entre eux.

**Prix.** Gratuit (spécification ouverte).

**Open source.** Oui, MIT. SDK Python mcp 2.4.0 (2026-12-18), SDK npm @modelcontextprotocol/sdk 1.32.3.

**Limites connues.**

- La révision 2026-07-28 rend le coeur du protocole sans état et retire l'échange initialize et l'en-tête Mcp-Session-Id : les serveurs écrits pour les versions antérieures doivent être adaptés
- Les pull requests sur la spécification sont réservées aux membres de l'organisation

**Preuves d'usage.** Adoption transversale constatée dans les dépôts lus (Claude Code, Codex, Home Assistant, LiveKit, ADK, OpenAI Agents SDK).

**Sources.**

- <https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/README.md> — README du dépôt (primaire)
- <https://blog.modelcontextprotocol.io/posts/2026-07-28/> — blog officiel du projet
- <https://aaif.io/blog/mcp-2026-changes-the-rules> — blog de la fondation


### Agent2Agent (A2A), incluant l'ancien ACP d'IBM

Lien : <https://a2a-protocol.org>

**Ce qu'il fait réellement.** Protocole de communication entre agents opaques hébergés séparément : découverte par « Agent Cards », tâches longues, JSON-RPC sur HTTP, streaming SSE, notifications push. L'Agent Communication Protocol d'IBM/BeeAI y a été fusionné.

**Prix.** Gratuit.

**Open source.** Oui, Apache-2.0. a2a-sdk 1.4.1 (2026-12-08).

**Limites connues.**

- Utile surtout entre agents de systèmes ou d'organisations différents ; pour un système personnel sur quelques machines, MCP ou des appels de CLI suffisent (évaluation, pas un fait sourcé)
- Le README liste encore des chantiers ouverts : schémas d'autorisation dans l'AgentCard, fiabilité du streaming et des notifications push
- acp-sdk (IBM) n'a plus de version depuis le 2025-08-21

**Preuves d'usage.** La Linux Foundation annonce plus de 150 organisations et un usage en production en entreprise (communiqué, non vérifié indépendamment). Pris en charge par Google ADK, Microsoft Agent Framework, CrewAI et LiteLLM selon leurs README.

**Sources.**

- <https://raw.githubusercontent.com/a2aproject/A2A/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/i-am-bee/acp/main/README.md> — README du dépôt (primaire)
- <https://www.linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year> — communiqué de presse
- <https://www.turingpost.com/p/a2a> — article tiers (secondaire)


### Agent Client Protocol (ACP, origine Zed)

Lien : <https://agentclientprotocol.com/>

**Ce qu'il fait réellement.** Protocole distinct de l'ACP d'IBM : il standardise la communication entre un éditeur de code et un agent de code. Sert à brancher un agent dans une interface, pas à faire dialoguer des agents entre eux.

**Prix.** Gratuit.

**Open source.** Oui, Apache-2.0 (contributions). SDK officiels Kotlin, Java, Python, Rust, TypeScript.

**Limites connues.**

- Même sigle que l'Agent Communication Protocol d'IBM : source de confusion
- Périmètre limité à la relation éditeur-agent

**Preuves d'usage.** Open WebUI indique pouvoir ajouter des agents via Agent Client Protocol.

**Sources.**

- <https://raw.githubusercontent.com/agentclientprotocol/agent-client-protocol/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/open-webui/open-webui/main/README.md> — README du dépôt (primaire)


### LangGraph

Lien : <https://github.com/langchain-ai/langgraph>

**Ce qu'il fait réellement.** Bibliothèque bas niveau d'orchestration d'agents à état sous forme de graphe : exécution durable avec reprise après panne, interruption pour validation humaine, mémoire court et long terme. Indépendant du fournisseur de modèle.

**Prix.** Bibliothèque gratuite. LangSmith (observabilité, déploiement) est une offre commerciale, prix non vérifiés.

**Open source.** Oui, MIT. Version 1.3.5 (2026-12-18).

**Limites connues.**

- Bas niveau : il faut écrire le graphe, l'état et la persistance
- Les fonctions de déploiement et de traçage mises en avant renvoient vers LangSmith, produit commercial

**Preuves d'usage.** Le README cite Klarna, Replit et Elastic (affirmation de l'éditeur, non vérifiée indépendamment).

**Sources.**

- <https://raw.githubusercontent.com/langchain-ai/langgraph/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/langgraph/json> — métadonnées PyPI (primaire)


### CrewAI

Lien : <https://github.com/crewAIInc/crewAI>

**Ce qu'il fait réellement.** Framework Python multi-agents avec deux modes : Crews (agents à rôles qui collaborent de façon autonome) et Flows (automatisations pilotées par événements). Prise en charge MCP et A2A annoncée.

**Prix.** Framework gratuit. CrewAI AMP Suite (plan de contrôle commercial) : prix non vérifiés ; une partie est annoncée gratuite à l'essai.

**Open source.** Oui, MIT. Version 1.15.54 (2026-12-19).

**Limites connues.**

- Télémétrie anonyme activée par défaut (décrite dans le README)
- Rythme de publication très élevé (versions quotidiennes et builds .dev) : épingler la version
- Utilise l'API OpenAI par défaut si rien n'est configuré

**Preuves d'usage.** Le README revendique plus de 100 000 développeurs certifiés (affirmation de l'éditeur).

**Sources.**

- <https://raw.githubusercontent.com/crewAIInc/crewAI/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/crewai/json> — métadonnées PyPI (primaire)


### Microsoft Agent Framework (successeur d'AutoGen)

Lien : <https://github.com/microsoft/agent-framework>

**Ce qu'il fait réellement.** Framework .NET et Python (SDK Go séparé) pour agents et workflows multi-agents en graphe : séquentiel, concurrent, handoff, groupe ; checkpoints, human-in-the-loop, OpenTelemetry, hébergement A2A. AutoGen est archivé et renvoie vers lui.

**Prix.** Gratuit. L'hébergement Foundry est un service Azure payant (prix non vérifiés).

**Open source.** Oui, MIT. Version 1.29.0 (2026-12-18).

**Limites connues.**

- Écosystème centré sur Microsoft Foundry, Azure OpenAI, OpenAI et GitHub Copilot SDK ; la prise en charge directe d'Anthropic n'apparaît pas dans le README
- AutoGen est archivé : plus de correctifs de sécurité, Microsoft déconseille l'usage en production

**Preuves d'usage.** Le README d'AutoGen décrit Microsoft Agent Framework 1.0 comme une version prête pour la production avec API stables et support long terme (affirmation de l'éditeur).

**Sources.**

- <https://raw.githubusercontent.com/microsoft/agent-framework/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/microsoft/autogen/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/agent-framework/json> — métadonnées PyPI (primaire)


### OpenAI Agents SDK

Lien : <https://github.com/openai/openai-agents-python>

**Ce qu'il fait réellement.** Framework léger pour workflows multi-agents : agents, handoffs, agents utilisés comme outils, garde-fous, sessions, traçage, outils MCP. Inclut des agents temps réel (voix) sur gpt-realtime-2.1 et des pipelines voix STT + agent + TTS. Se dit indépendant du fournisseur (100+ autres LLM, via any-llm ou LiteLLM).

**Prix.** SDK gratuit ; coût = API des modèles.

**Open source.** Oui, MIT. Version 0.28.0 (2026-12-18).

**Limites connues.**

- Toujours en version 0.x
- En temps réel : modèle choisi au niveau de la session et non par agent, sorties structurées non prises en charge, voix non modifiable après le premier audio, hooks de cycle de vie non appelés
- Le transport WebRTC navigateur ne fait pas partie du SDK Python

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/openai/openai-agents-python/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/openai/openai-agents-python/main/docs/realtime/guide.md> — documentation du dépôt (primaire)
- <https://pypi.org/pypi/openai-agents/json> — métadonnées PyPI (primaire)


### Google Agent Development Kit (ADK)

Lien : <https://adk.dev/>

**Ce qu'il fait réellement.** Framework Python (aussi Java, Kotlin, Go, TypeScript) avec moteur de workflow en graphe, délégation structurée entre agents, outils MCP et OpenAPI, exposition et appel d'agents via A2A. Optimisé pour Gemini mais se déclare indépendant du modèle.

**Prix.** Gratuit ; coût = API des modèles et hébergement.

**Open source.** Oui, Apache-2.0. Version 2.17.1 (2026-12-17) ; une ligne 1.x reste publiée (1.40.0 le 2026-12-18).

**Limites connues.**

- Deux lignes de version en parallèle (1.x et 2.x) : vérifier la compatibilité des exemples
- Intégration la plus étroite avec l'écosystème Google

**Preuves d'usage.** Non établi dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/google/adk-python/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/google-adk/json> — métadonnées PyPI (primaire)


### Autres passerelles : Claude Code Router, Portkey Gateway

Lien : <https://github.com/musistudio/claude-code-router>

**Ce qu'il fait réellement.** Claude Code Router : passerelle locale et plan de contrôle qui donne à plusieurs agents de code (Claude Code, Codex, Grok CLI, OpenCode...) un point d'accès local unique, avec routage et bascule entre fournisseurs. Portkey Gateway : passerelle open source de routage, répartition de charge et bascule vers 1600+ modèles, y compris audio (TTS/STT).

**Prix.** Gratuits en auto-hébergement ; offres commerciales Portkey non vérifiées.

**Open source.** Oui (licences non relues dans cette session, badges de licence présents dans les README).

**Limites connues.**

- Portkey : la version 2.0 qui fusionne la passerelle entreprise dans l'open source est en pré-version
- Claude Code Router : projet tiers non affilié à Anthropic ; faire tourner Claude Code sur un autre modèle sort du cadre pris en charge par l'éditeur (évaluation, non sourcée)

**Preuves d'usage.** Non établi.

**Sources.**

- <https://raw.githubusercontent.com/musistudio/claude-code-router/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/Portkey-AI/gateway/main/README.md> — README du dépôt (primaire)


### OpenAI Realtime API (gpt-realtime)

Lien : <https://platform.openai.com/docs/guides/realtime>

**Ce qu'il fait réellement.** API voix-à-voix : une connexion longue (WebSocket, WebRTC ou SIP) où le modèle reçoit l'audio, répond en audio en flux, appelle des outils et gère les interruptions. Modèle recommandé dans le SDK : gpt-realtime-2.1.

**Prix.** Selon des blogs tiers (2026, page officielle non consultée) : gpt-realtime-2.1 à 32 $ par million de tokens audio en entrée et 64 $ en sortie ; version mini à 10 $ et 20 $ ; entrée audio en cache 0,40 $. Estimations par minute très variables selon les hypothèses : environ 0,08 $ avec cache optimal, 0,235 $ sans cache sur un appel de 5 minutes, environ 0,30 $ pour une conversation type.

**Open source.** Non

**Limites connues.**

- Le coût par minute dépend fortement du cache et de la longueur de session : écart d'un facteur 3 à 4 entre les estimations
- Limites documentées dans le SDK : pas de sorties structurées, modèle fixé par session, voix non modifiable en cours de session
- Ne fournit ni mot d'activation ni matériel : seulement le moteur de conversation

**Preuves d'usage.** Pris en charge par Pipecat, LiveKit Agents, OpenClaw et le projet 01 (README lus). Pas de chiffre d'usage vérifié.

**Sources.**

- <https://www.cekura.ai/blogs/openai-realtime-api-pricing> — blog tiers (secondaire)
- <https://raw.githubusercontent.com/openai/openai-agents-python/main/docs/realtime/guide.md> — documentation du dépôt (primaire)


### Gemini Live API

Lien : <https://ai.google.dev/gemini-api/docs/pricing>

**Ce qu'il fait réellement.** API multimodale temps réel de Google sur WebSocket : audio (et vidéo) en entrée, audio en sortie, avec fonction d'audio proactif. Intégrée comme service voix-à-voix dans Pipecat et LiveKit.

**Prix.** Selon des blogs tiers (2026) : 3 $ par million de tokens audio en entrée (environ 0,005 $/min) et 12 $ en sortie (environ 0,018 $/min), 25 tokens par seconde d'audio. Un extrait de la page Google indique pour Gemini 2.5 Flash Native Audio 1 $ en entrée et 5 $ en sortie jusqu'au 31 décembre 2026. Clé API gratuite disponible pour démarrer (README de la console de démo).

**Open source.** Non (console de démo open source)

**Limites connues.**

- Nom du modèle phare incohérent selon les sources (Gemini 3.8 Live, Gemini 4 Live, Gemini 3.1 Flash Live Preview)
- Tarifs à vérifier sur la page Google ; l'extrait obtenu était partiel
- Limites de durée de session non vérifiées dans cette session

**Preuves d'usage.** Service listé dans les README de Pipecat et LiveKit Agents ; pas de chiffre d'usage vérifié.

**Sources.**

- <https://www.cekura.ai/blogs/gemini-live-api-pricing> — blog tiers (secondaire)
- <https://raw.githubusercontent.com/google-gemini/live-api-web-console/main/README.md> — README du dépôt (primaire)


### Mode vocal de Claude (applications) et dictée dans Claude Code

Lien : <https://claude.ai>

**Ce qu'il fait réellement.** Deux choses différentes. Dans les applications Claude (iOS, Android, Desktop, web) : conversation vocale en bêta. Dans Claude Code : dictée vocale (commande /voice, appui maintenu ou mode tap, reconnaissance vocale dans 20 langues) qui transcrit la parole en texte dans l'invite ; ce n'est pas une conversation parlée. Côté développeur, l'index des docs de la plateforme Anthropic ne contient aucune page voix, audio, parole ou temps réel.

**Prix.** Inclus dans les forfaits ; pas de quota vocal séparé, les conversations vocales comptent dans les limites habituelles (sources tierces).

**Open source.** Non

**Limites connues.**

- Bêta
- Forfait gratuit limité à Haiku ; choix Opus/Sonnet/Haiku sur forfaits payants depuis le 23 juillet 2026
- Le centre d'aide indiquerait que Claude Fable n'est pas disponible en mode vocal (cité par une source tierce)
- Aucune API vocale temps réel Anthropic documentée : un Jarvis vocal basé sur Claude impose une chaîne reconnaissance vocale + Claude + synthèse vocale
- Pas de mot d'activation propre ; sur iPhone et Android, les sources indiquent que seuls Siri et Gemini disposent d'un déclenchement mains libres natif

**Preuves d'usage.** Fonction livrée dans les applications grand public (TechCrunch, 23 juillet et 17 décembre 2026). Dictée Claude Code : nombreuses entrées de correctifs dans le changelog, signe d'un usage réel.

**Sources.**

- <https://techcrunch.com/2026/07/23/anthropic-updates-claude-voice-mode-with-more-capable-models/> — presse
- <https://techcrunch.com/2026/12/17/claude-will-now-let-you-trigger-tasks-and-write-emails-by-voice/> — presse
- <https://provenbrief.com/story/claude-voice-mode-limits-caps-plans-availability-2026> — site tiers (secondaire)
- <https://platform.claude.com/llms.txt> — documentation officielle (primaire)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (primaire)


### ElevenLabs Agents

Lien : <https://elevenlabs.io/>

**Ce qu'il fait réellement.** Plateforme hébergée d'agents vocaux : reconnaissance, synthèse et gestion du tour de parole fournies, modèle de langage au choix (GPT, Claude, Gemini selon les sources), outils et téléphonie par numéro Twilio ou trunk SIP. Home Assistant a aussi une intégration ElevenLabs pour la voix.

**Prix.** Selon des blogs tiers (fin 2026, page officielle non consultée) : 0,08 $ par minute au-delà des minutes incluses (0,10 $ avant mai 2026) ; minutes incluses de 15 (Free) à 12 375 (Business) ; 0,16 $/min en dépassement de concurrence ; modèle de langage facturé en plus (de 0,0005 $ à environ 0,045 $ par minute selon le modèle). Exemple complet avec téléphonie Twilio : environ 0,094 $/min.

**Open source.** Non (SDK Python sous MIT, version 2.85.0 du 2026-12-17)

**Limites connues.**

- Le prix affiché n'inclut pas le modèle de langage
- Sources contradictoires sur la facturation de la téléphonie
- Le forfait gratuit n'inclut pas de licence commerciale (source tierce)
- Dépendance complète à un service hébergé

**Preuves d'usage.** Non vérifié dans cette session.

**Sources.**

- <https://www.getmacha.com/blog/elevenlabs-agents-pricing-explained> — blog tiers (secondaire)
- <https://dev.to/shubhampalriwala/voice-ai-agent-cost-per-minute-2026-stt-llm-tts-telephony-and-platform-fees-worked-out-33ce> — article tiers (secondaire)


### Home Assistant Assist + Voice Preview Edition

Lien : <https://www.home-assistant.io/voice_control/>

**Ce qu'il fait réellement.** Assistant vocal intégré à Home Assistant. On définit plusieurs « assistants », chacun avec sa langue, sa reconnaissance vocale, sa synthèse et son agent de conversation : agent local à phrases fixes ou IA (OpenAI, Anthropic Claude, Google Gemini, Ollama, OpenRouter). Depuis la version 2025.10, chaque satellite vocal accepte deux mots d'activation reliés à deux assistants différents. Home Assistant est aussi serveur MCP (une application comme Claude ou ChatGPT pilote la maison) et client MCP (l'agent de conversation utilise des outils externes). Le Voice Preview Edition est l'enceinte-micro officielle.

**Prix.** Logiciel gratuit. Voice Preview Edition : 69 $ / 59 EUR (prix conseillé, USD hors taxes, EUR taxes incluses). Tutoriel de satellite à 13 $ (M5 ATOM Echo). Les agents IA cloud sont payants à l'usage ; la doc Anthropic recommande de surveiller ses coûts.

**Open source.** Oui pour le logiciel et le firmware du Voice PE (ESP32-S3 et XMOS) ; licence exacte non relue dans cette session.

**Limites connues.**

- Deux mots d'activation et deux assistants maximum par satellite
- Modèles micro embarqués disponibles : okay nabu, hey jarvis, hey mycroft (et alexa) ; pas de mot personnalisé simple
- openWakeWord ne fonctionne qu'en anglais et tourne côté serveur : environ 5 satellites en streaming simultané sur un Raspberry Pi 4
- La FAQ du Voice PE indique que cette édition ne sait pas encore faire tout ce que font les enceintes commerciales
- Un satellite vocal n'est pas connecté à un compte utilisateur : il ne peut pas utiliser les outils IA réservés aux administrateurs
- Plus on expose d'entités, plus chaque requête LLM coûte cher (contexte plus grand)
- Détection du mot d'activation sur Android : expérimentale et coûteuse en batterie
- Orienté pilotage de la maison ; pour déléguer à un agent externe il faut passer par MCP

**Preuves d'usage.** Produit matériel vendu depuis décembre 2024 ; documentation officielle détaillée et maintenue ; fonctions livrées dans des versions stables (2024.9, 2025.2, 2025.8, 2025.10).

**Sources.**

- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_posts/2025-10-01-release-202510.markdown> — notes de version officielles (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice_control/index.markdown> — documentation officielle (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice_control/about_wake_word.markdown> — documentation officielle (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice-pe/index.html> — page produit officielle (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/anthropic.markdown> — documentation officielle (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/mcp_server.markdown> — documentation officielle (primaire)


### openWakeWord et microWakeWord

Lien : <https://github.com/dscripka/openWakeWord>

**Ce qu'il fait réellement.** openWakeWord : détection de mots d'activation sur machine classique, avec modèles pré-entraînés dont « hey jarvis » et entraînement de modèles personnalisés à partir de voix synthétiques. microWakeWord : modèles plus légers qui tournent sur microcontrôleur ESP32-S3 et sur téléphone Android.

**Prix.** Gratuit.

**Open source.** openWakeWord : code Apache 2.0, modèles pré-entraînés sous CC BY-NC-SA 4.0 (usage non commercial). microWakeWord : bibliothèque de l'Open Home Foundation (licence non relue).

**Limites connues.**

- openWakeWord : anglais uniquement
- openWakeWord : dernière version PyPI 0.6.0 du 2024-02-11
- Objectif de performance : moins de 0,5 fausse activation par heure et moins de 5 % de ratés, à ajuster par seuil ; le README traite le cas d'un grand nombre de fausses activations
- microWakeWord : « early release », l'entraînement d'un bon modèle est qualifié de très difficile

**Preuves d'usage.** Utilisés par Home Assistant (serveur et Voice PE).

**Sources.**

- <https://raw.githubusercontent.com/dscripka/openWakeWord/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/openwakeword/json> — métadonnées PyPI (primaire)
- <https://raw.githubusercontent.com/OHF-Voice/micro-wake-word/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/esphome/home-assistant-voice-pe/dev/home-assistant-voice.yaml> — configuration firmware (primaire)


### Picovoice Porcupine

Lien : <https://picovoice.ai/platform/porcupine/>

**Ce qu'il fait réellement.** Moteur commercial de détection de mots d'activation, embarqué et multiplateforme (microcontrôleurs, Raspberry Pi, mobile, navigateur, bureau), avec entraînement de mots personnalisés en libre-service dans la console Picovoice.

**Prix.** Non vérifié dans cette session. Une AccessKey obtenue dans la console Picovoice est requise.

**Open source.** Dépôt public (badge de licence dans le README, licence non relue) mais fonctionnement conditionné à une clé d'accès de l'éditeur.

**Limites connues.**

- Dépendance à une clé et à un compte Picovoice
- Langues supplémentaires disponibles au cas par cas pour les clients commerciaux
- Home Assistant ne propose que Porcupine v1 (29 mots sur 4 langues)

**Preuves d'usage.** Présenté par openWakeWord comme un concurrent commercial solide dans ses comparaisons.

**Sources.**

- <https://raw.githubusercontent.com/Picovoice/porcupine/master/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/pvporcupine/json> — métadonnées PyPI (primaire)
- <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice_control/about_wake_word.markdown> — documentation officielle (primaire)


### OpenClaw (Voice wake et Talk mode)

Lien : <https://openclaw.ai>

**Ce qu'il fait réellement.** Assistant open source auto-hébergé : une passerelle sur sa propre machine, reliée à des messageries (Discord, iMessage, Slack, Telegram, WhatsApp...) et à des applications natives. Les modèles et les moteurs d'agent (Claude, Codex, modèles locaux) sont des plugins interchangeables. Voix : liste globale de mots d'activation (défauts : openclaw, claude, computer) et Talk mode, boucle continue écoute, transcription, réponse de l'agent, synthèse vocale ; option temps réel via OpenAI Realtime en WebRTC sur iOS et Apple Watch.

**Prix.** Gratuit : le README indique qu'il n'y a ni offre payante, ni service hébergé, ni token. On paie les fournisseurs de modèles.

**Open source.** Oui, MIT, porté par l'OpenClaw Foundation (501(c)(3)). Version npm 2026.12.16.

**Limites connues.**

- Le routage mot d'activation vers agent est en lecture seule : ni RPC, ni commande, ni interface pour créer ou modifier une route
- Voice Wake sur macOS exige macOS 26+ ; sur Android, la reconnaissance vocale embarquée est requise
- La reconnaissance Apple Speech peut utiliser des services réseau
- Les outils s'exécutent sur l'hôte pour la session principale sauf si un bac à sable est configuré
- Vérification de mise à jour quotidienne activée par défaut avec envoi de version et plateforme

**Preuves d'usage.** Projet actif (version npm datée du 16 décembre 2026) avec documentation détaillée ; nombre d'utilisateurs non vérifié.

**Sources.**

- <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/nodes/voicewake.md> — documentation du dépôt (primaire)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/nodes/talk.md> — documentation du dépôt (primaire)


### Pipecat

Lien : <https://docs.pipecat.ai>

**Ce qu'il fait réellement.** Framework Python pour construire des agents vocaux temps réel en pipelines : transports WebRTC ou WebSocket, services STT, LLM, TTS interchangeables, et services voix-à-voix de plusieurs éditeurs (AWS Nova Sonic, Azure Voice Live, Gemini Live, Grok Voice Agent, Meta, OpenAI Realtime, Ultravox...). Contient un LLMSwitcher pour changer de modèle en cours d'exécution et des exemples de téléphonie (Twilio, Telnyx, Plivo...).

**Prix.** Framework gratuit ; coût = services STT/LLM/TTS, transport et hébergement.

**Open source.** Oui, BSD 2-Clause. Version 1.19.0 (2026-12-18).

**Limites connues.**

- C'est une boîte à outils de développement : l'application, l'hébergement et le client restent à construire
- Aucune mention de mot d'activation dans le README
- La bascule entre IA à la voix n'est pas fournie clé en main : le LLMSwitcher est une brique à câbler

**Preuves d'usage.** Non vérifié dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/src/pipecat/pipeline/llm_switcher.py> — code source (primaire)
- <https://pypi.org/pypi/pipecat-ai/json> — métadonnées PyPI (primaire)


### LiveKit Agents

Lien : <https://docs.livekit.io/agents/>

**Ce qu'il fait réellement.** Framework pour agents vocaux et multimodaux exécutés côté serveur comme participants WebRTC : combinaison libre de STT, LLM, TTS ou d'une API temps réel (OpenAI Realtime, Gemini Live), détection sémantique de fin de tour, MCP natif, téléphonie par la pile SIP de LiveKit.

**Prix.** Framework et serveur LiveKit gratuits en auto-hébergement ; prix de LiveKit Cloud non vérifiés.

**Open source.** Oui, Apache-2.0 ; les modèles de détection de tour sont sous une licence distincte (LiveKit Model License). Version 1.9.6 (2026-12-18).

**Limites connues.**

- Nécessite un serveur LiveKit (auto-hébergé ou cloud) en plus de l'agent
- Licence séparée pour les modèles de détection de tour
- Pas de mot d'activation fourni d'après le README

**Preuves d'usage.** Le README qualifie le serveur LiveKit de serveur média WebRTC parmi les plus utilisés (affirmation de l'éditeur).

**Sources.**

- <https://raw.githubusercontent.com/livekit/agents/main/README.md> — README du dépôt (primaire)
- <https://pypi.org/pypi/livekit-agents/json> — métadonnées PyPI (primaire)


### Projets open source de type Jarvis (Leon, OpenVoiceOS, GLaDOS, isair/jarvis, RealtimeVoiceChat, 01)

Lien : <https://github.com/isair/jarvis>

**Ce qu'il fait réellement.** isair/jarvis : application de bureau locale (macOS, Windows, Linux) à commande vocale par nom, modèles locaux via Ollama ou serveur compatible OpenAI, mémoire locale. GLaDOS : assistant vocal local avec mémoire, vision, outils MCP dont Home Assistant, sur modèle local Gemma via llama.cpp. Leon : assistant personnel dont la version 2.0 est en préparation. OpenVoiceOS : service de skills et d'intentions d'un assistant vocal complet. RealtimeVoiceChat : conversation vocale navigateur vers backend Python. 01 (Open Interpreter) : interface vocale pour piloter un ordinateur.

**Prix.** Gratuits ; coût matériel (GPU pour les modèles locaux) ou API.

**Open source.** Leon : MIT. OpenVoiceOS : Apache 2.0. isair/jarvis : licence propre « Jarvis AI Assistant License ». GLaDOS : pas de fichier LICENSE trouvé à main/LICENSE (HTTP 404).

**Limites connues.**

- Leon 2.0 : non publié, « It is not ready yet »
- RealtimeVoiceChat : plus maintenu activement par son auteur
- 01 : « experimental project ... lacks basic safeguards », à n'utiliser que sur des machines sans données sensibles
- GLaDOS : configuration de référence avec build CUDA de llama.cpp, donc GPU
- isair/jarvis : conçu pour des modèles locaux, pas pour basculer entre IA cloud
- Traction réelle (étoiles, utilisateurs) non vérifiable dans cette session

**Preuves d'usage.** Aucune preuve d'usage en production trouvée ; ce sont des projets personnels ou communautaires.

**Sources.**

- <https://raw.githubusercontent.com/isair/jarvis/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/dnhkng/GLaDOS/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/leon-ai/leon/develop/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/KoljaB/RealtimeVoiceChat/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/OpenInterpreter/01/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/OpenVoiceOS/ovos-core/dev/README.md> — README du dépôt (primaire)


### Satellites Linux et matériel d'écoute : Linux Voice Assistant, Satellite1, Omi

Lien : <https://github.com/OHF-Voice/linux-voice-assistant>

**Ce qu'il fait réellement.** Linux Voice Assistant : logiciel de satellite vocal pour Home Assistant sur matériel x64 ou ARM64, détection locale du mot d'activation (openWakeWord ou microWakeWord), deux mots ou deux langues actifs en même temps ; remplace wyoming-satellite, déprécié. Satellite1 (FutureProofHomes) : carte satellite vocale avec firmware ESPHome open source. Omi : pendentif open source qui capte les conversations en continu, les transcrit, les résume et alimente une mémoire interrogeable ; c'est un outil de capture et de mémoire, pas un assistant à commande vocale.

**Prix.** Logiciels gratuits. Prix du matériel Satellite1 et Omi non vérifiés. Omi propose un service cloud hébergé et des forfaits payants.

**Open source.** Omi : MIT (applications, backend, firmware, matériel). Satellite1 : firmware sous MIT (badge). Linux Voice Assistant : pas de fichier LICENSE trouvé à main/LICENSE (HTTP 404).

**Limites connues.**

- Linux Voice Assistant est qualifié d'expérimental
- wyoming-satellite (Raspberry Pi + ReSpeaker) est déprécié et non maintenu
- Omi : l'installation rapide se connecte au backend cloud de l'éditeur
- Écoute permanente : enjeux de vie privée et de consentement des tiers (évaluation, non sourcée)

**Preuves d'usage.** Non établi.

**Sources.**

- <https://raw.githubusercontent.com/OHF-Voice/linux-voice-assistant/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/rhasspy/wyoming-satellite/master/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/BasedHardware/omi/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/FutureProofHomes/Satellite1-ESPHome/develop/README.md> — README du dépôt (primaire)


### Interfaces multi-modèles avec voix : LibreChat, Open WebUI

Lien : <https://github.com/danny-avila/LibreChat>

**Ce qu'il fait réellement.** Interfaces de chat auto-hébergées qui donnent accès à plusieurs fournisseurs depuis un seul écran. LibreChat : Anthropic, OpenAI, Google, Bedrock, OpenRouter, Ollama, etc., changement de fournisseur en cours de conversation, mode mains libres par reconnaissance et synthèse vocales (OpenAI, Azure OpenAI, ElevenLabs). Open WebUI : modèles locaux via Ollama, API compatibles OpenAI, agents via Agent Client Protocol.

**Prix.** Gratuits en auto-hébergement ; coût = API des modèles et de la voix.

**Open source.** LibreChat : licence non relue dans cette session. Open WebUI : « Open WebUI License », qui impose de conserver la marque Open WebUI (version 0.14.3 du 2026-12-18).

**Limites connues.**

- Le choix du modèle se fait à l'écran, pas par mot d'activation
- Chaîne voix en cascade (transcription puis texte puis synthèse), pas de voix-à-voix natif d'après les README
- Open WebUI n'est plus sous licence open source permissive classique

**Preuves d'usage.** Non vérifié dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/danny-avila/LibreChat/main/README.md> — README du dépôt (primaire)
- <https://raw.githubusercontent.com/open-webui/open-webui/main/README.md> — README du dépôt (primaire)


### Constats

- **prouvé** — Claude Code peut appeler Codex par une voie officielle : le plugin OpenAI codex-plugin-cc (Apache-2.0) ajoute des commandes de revue et de délégation et pilote le Codex local. Le README avertit que le « review gate » peut créer une boucle Claude/Codex et vider les limites d'usage. <https://raw.githubusercontent.com/openai/codex-plugin-cc/main/README.md>
- **prouvé** — Dans l'autre sens, les briques existent mais la combinaison n'est pas documentée ni testée ici : claude mcp serve existe (changelog Claude Code) et le CLI Codex sait enregistrer des serveurs MCP externes (codex mcp add). En revanche, le code actuel du CLI Codex ne contient aucune sous-commande mcp-server exposant Codex comme serveur MCP. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://raw.githubusercontent.com/openai/codex/main/codex-rs/cli/src/main.rs> <https://raw.githubusercontent.com/openai/codex/main/codex-rs/cli/src/mcp_cmd.rs>
- **prouvé** — Protocoles fin 2026 : MCP en est à la spécification 2026-07-28 (coeur sans état) ; A2A est un projet Linux Foundation rattaché à l'Agentic AI Foundation avec un SDK en 1.4.1 ; l'ACP d'IBM a été fusionné dans A2A ; le sigle ACP désigne aussi l'Agent Client Protocol (éditeur vers agent de code), qui est un protocole différent. <https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/README.md> <https://raw.githubusercontent.com/a2aproject/A2A/main/README.md> <https://raw.githubusercontent.com/i-am-bee/acp/main/README.md> <https://raw.githubusercontent.com/agentclientprotocol/agent-client-protocol/main/README.md> <https://pypi.org/pypi/a2a-sdk/json>
- **prouvé** — Frameworks multi-agents au 2026-12-19 (PyPI) : LangGraph 1.3.5 (MIT), CrewAI 1.15.54 (MIT), Microsoft Agent Framework 1.29.0 (MIT), OpenAI Agents SDK 0.28.0 (MIT), Google ADK 2.17.1 (Apache-2.0). AutoGen est archivé et non maintenu ; Microsoft renvoie vers Agent Framework. <https://pypi.org/pypi/langgraph/json> <https://pypi.org/pypi/crewai/json> <https://pypi.org/pypi/agent-framework/json> <https://pypi.org/pypi/openai-agents/json> <https://pypi.org/pypi/google-adk/json> <https://raw.githubusercontent.com/microsoft/autogen/main/README.md>
- **rapporté** — Le gain du multi-agents dépend de la forme de la tâche. Étude Google Research/MIT sur 180 configurations : environ +81 % sur une tâche parallélisable (raisonnement financier) mais -39 % à -70 % sur des tâches séquentielles ; les agents indépendants amplifient les erreurs 17,2 fois, contre 4,4 fois avec un orchestrateur central. <https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/> <https://arxiv.org/html/2512.08296v3>
- **rapporté** — Le coût est élevé : Anthropic rapporte +90,2 % sur son évaluation interne de recherche pour un système multi-agents (Opus 4 en tête, sous-agents Sonnet 4) par rapport à un agent seul, mais environ 15 fois plus de tokens qu'un chat (4 fois pour un agent simple) ; l'usage de tokens expliquerait 80 % de la variance de performance. <https://www.anthropic.com/engineering/multi-agent-research-system> <https://simonwillison.net/2025/Jun/14/multi-agent-research-system/>
- **prouvé** — Mélanger des modèles de fournisseurs différents n'est pas automatiquement meilleur : les auteurs de Self-MoA rapportent qu'agréger plusieurs sorties du seul meilleur modèle bat le mélange de modèles différents (+6,6 % sur AlpacaEval 2.0, +3,8 % en moyenne sur MMLU, CRUX, MATH) et que le mélange abaisse souvent la qualité moyenne. L'étude DebateLLM conclut qu'aucune stratégie de débat ne domine dans tous les cas. <https://raw.githubusercontent.com/wenzhe-li/Self-MoA/main/README.md> <https://raw.githubusercontent.com/instadeepai/DebateLLM/main/README.md> <https://raw.githubusercontent.com/togethercomputer/MoA/main/README.md>
- **prouvé** — llm-council de Karpathy est un prototype non maintenu, décrit par son auteur comme codé à 99 % par IA en un samedi, sans fichier de licence à la racine. Des dérivés existent (bibliothèque et serveur MCP sous MIT) ; l'un porte un avis de sécurité de décembre 2026. <https://raw.githubusercontent.com/karpathy/llm-council/master/README.md> <https://raw.githubusercontent.com/amiable-dev/llm-council/master/README.md>
- **rapporté** — LiteLLM a subi deux compromissions de sa chaîne de publication en 2026 (mars : 1.82.7 et 1.82.8 ; octobre : 1.107.0 sur PyPI et Docker). Une passerelle multi-modèles concentre toutes les clés API : risque à traiter explicitement. <https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-teampcp-supply-chain-campaign/> <https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-docker/> <https://www.helpnetsecurity.com/2026/10/22/litellm-compromised-supply-chain-attack-pypi-docker/>
- **prouvé** — Anthropic ne documente aucune API voix, audio ou temps réel sur sa plateforme développeur. Un Jarvis vocal reposant sur Claude passe donc par une chaîne en cascade (reconnaissance vocale, Claude, synthèse vocale), alors qu'OpenAI et Google proposent des API voix-à-voix. <https://platform.claude.com/llms.txt> <https://raw.githubusercontent.com/openai/openai-agents-python/main/docs/realtime/guide.md> <https://raw.githubusercontent.com/google-gemini/live-api-web-console/main/README.md>
- **rapporté** — Le mode vocal de Claude est en bêta sur tous les forfaits (iOS, Android, Desktop, web), sans quota séparé ; depuis le 23 juillet 2026 les forfaits payants peuvent choisir Opus, Sonnet ou Haiku. Claude Code n'a qu'une dictée vocale, pas une conversation parlée. <https://techcrunch.com/2026/07/23/anthropic-updates-claude-voice-mode-with-more-capable-models/> <https://provenbrief.com/story/claude-voice-mode-limits-caps-plans-availability-2026> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **rapporté** — Ordres de grandeur de prix voix temps réel (sources tierces, 2026) : OpenAI gpt-realtime-2.1 à 32 $/64 $ par million de tokens audio, soit environ 0,08 $ à 0,30 $ par minute selon le cache ; Gemini Live à 3 $/12 $ par million, soit environ 0,023 $ par minute d'entrée plus sortie ; ElevenLabs Agents à 0,08 $ par minute hors modèle de langage. <https://www.cekura.ai/blogs/openai-realtime-api-pricing> <https://www.cekura.ai/blogs/gemini-live-api-pricing> <https://www.getmacha.com/blog/elevenlabs-agents-pricing-explained>
- **prouvé** — Le seul mécanisme vérifié qui permet de choisir entre deux IA à la voix est Home Assistant : depuis la version 2025.10, chaque satellite vocal accepte deux mots d'activation reliés à deux assistants, chacun avec son propre agent de conversation (par exemple Claude pour l'un, un modèle local ou OpenAI pour l'autre). La limite est de deux par satellite. <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_posts/2025-10-01-release-202510.markdown> <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice_control/index.markdown>
- **rapporté** — Aucun produit grand public permettant de basculer entre ChatGPT, Claude et Gemini par mot d'activation n'a été trouvé. Sur Android, ChatGPT et Claude peuvent être assistant par défaut mais perdent le mot d'activation ; sur iPhone, seul Siri a l'accès mains libres natif. <https://itechify.com/2026/11/26/android-default-assistant-chatgpt-claude-vs-gemini/> <https://tech.yahoo.com/ai/chatgpt/articles/tried-chatgpt-claude-android-assistant-180010848.html> <https://felloai.com/how-to-replace-siri/>
- **prouvé** — Ce qui est livré et documenté pour un usage quotidien : le mode vocal des applications Claude (bêta), Home Assistant Assist avec le Voice Preview Edition (vendu 69 $ / 59 EUR, dont la FAQ reconnaît des manques face aux enceintes commerciales). Ce qui reste démonstration ou chantier d'après les auteurs eux-mêmes : 01 (expérimental, sans garde-fous), RealtimeVoiceChat (non maintenu), Leon 2.0 (non publié), Linux Voice Assistant (expérimental), mot d'activation Android de Home Assistant (expérimental), routage mot d'activation vers agent d'OpenClaw (lecture seule). <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice-pe/index.html> <https://raw.githubusercontent.com/OpenInterpreter/01/main/README.md> <https://raw.githubusercontent.com/KoljaB/RealtimeVoiceChat/main/README.md> <https://raw.githubusercontent.com/leon-ai/leon/develop/README.md> <https://raw.githubusercontent.com/OHF-Voice/linux-voice-assistant/main/README.md> <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/voice_control/android.markdown> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/nodes/voicewake.md>
- **prouvé** — Mot d'activation « Hey Jarvis » : un modèle existe dans openWakeWord et microWakeWord et il est embarqué dans le Voice PE. openWakeWord ne gère que l'anglais et ses modèles pré-entraînés sont sous licence non commerciale. <https://raw.githubusercontent.com/dscripka/openWakeWord/main/README.md> <https://raw.githubusercontent.com/esphome/home-assistant-voice-pe/dev/home-assistant-voice.yaml>
- **incertain** — Évaluation (déduction à partir des faits ci-dessus, non testée) : l'accès à plusieurs IA est la partie facile (passerelle type OpenRouter ou LiteLLM, plugin Codex dans Claude Code, serveur MCP de consensus). La voix mains libres avec choix de l'IA est la partie difficile : aucun produit clé en main trouvé ; l'assemblage le plus proche avec des briques existantes est Home Assistant (deux mots d'activation, deux assistants, MCP vers des agents externes) ou un développement sur Pipecat ou LiveKit avec bascule de modèle à câbler soi-même. <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_integrations/mcp_server.markdown> <https://raw.githubusercontent.com/pipecat-ai/pipecat/main/src/pipecat/pipeline/llm_switcher.py> <https://raw.githubusercontent.com/BeehiveInnovations/pal-mcp-server/main/README.md>

### Cherché, non trouvé

- Pages de prix officielles d'OpenRouter, OpenAI (Realtime), Google (Gemini Live), ElevenLabs et Picovoice : hôtes bloqués, tous les prix cités viennent de blogs tiers via le résumé de l'outil de recherche (sauf le Voice PE, lu sur la page officielle)
- Budget de recherche web partagé épuisé en cours de tâche : 8 des 20 recherches tentées ont été refusées. Sujets non couverts de ce fait : état des wearables commerciaux à écoute permanente (Limitless, Bee, Friend), détail de l'article Forbes du 2026-12-14 sur ChatGPT, Gemini et Claude sur Apple HomeView, taux d'échec chiffrés de l'étude MAST, études sur le débat multi-agents au-delà de DebateLLM
- Sous-commande codex mcp-server (Codex exposé comme serveur MCP) : absente du code actuel de codex-rs/cli/src/main.rs ; aucune documentation officielle trouvée pour faire appeler Claude Code par Codex
- Évaluation publiée mesurant le gain d'un conseil de type llm-council (réponses, classement croisé, synthèse) : rien trouvé
- Produit commercial qui laisse choisir entre plusieurs IA de fournisseurs différents par la voix ou par mot d'activation : rien trouvé
- Traction réelle des projets open source de type Jarvis (étoiles GitHub, nombre d'utilisateurs, date du dernier commit) : api.github.com et github.com bloqués, non vérifiable
- API vocale ou temps réel d'Anthropic : aucune page correspondante dans l'index des docs platform.claude.com
- Mesures de latence et de fiabilité au quotidien d'Assist avec un agent LLM, et taux réel de fausses activations du Voice PE : non recherchés faute de budget
- Mode vocal de ChatGPT (application grand public) et voix de Grok : non recherchés ; seule l'API Realtime d'OpenAI a été couverte
- Licences exactes de Home Assistant, LibreChat, microWakeWord, Porcupine, Claude Code Router et Portkey : non relues dans cette session
- Prix du matériel Omi et Satellite1, prix de LiveKit Cloud, LangSmith, CrewAI AMP et de l'offre Enterprise de LiteLLM : non vérifiés
- Durée maximale de session et limites de débit de Gemini Live et d'OpenAI Realtime : non vérifiées

### Contradictions entre sources

- Date de A2A v1.0 : une source tierce donne le 12 mars 2026 pour la spécification stable, le communiqué de la Linux Foundation est daté du 9 avril 2026 (possiblement deux événements distincts : gel de la spec et annonce)
- MCP 2026-07-28 : une source indique l'entrée stable publiée le 28 juillet à 16:47 UTC, alors que la page de versionnage listait encore l'ancienne version comme courante le 29 juillet
- codex mcp-server : mentionné dans ma mémoire d'entraînement (non vérifié) comme moyen d'exposer Codex en serveur MCP, mais absent du code source actuel du CLI Codex lu le 2026-12-19
- Fonctionnement de codex-plugin-cc : des blogs tiers le décrivent comme une simple enveloppe du CLI Codex, le README officiel dit qu'il s'appuie sur le Codex app server et délègue via un sous-agent ; le README fait foi
- Gemini Live : le modèle phare est appelé Gemini 3.8 Live, Gemini 4 Live ou Gemini 3.1 Flash Live Preview selon les sources ; pour l'ancien modèle 2.5 Flash Native Audio, l'extrait de la page Google donne 1 $/5 $ par million de tokens alors que des blogs donnent 3 $/12 $
- OpenAI Realtime : estimations par minute allant d'environ 0,08 $ à 0,30 $ selon les hypothèses de cache et de répartition ; désaccord sur le prix de sortie texte du premier gpt-realtime
- ElevenLabs Agents : certaines sources disent la téléphonie facturée au coût en plus, une autre dit qu'ElevenLabs ne facture aucun frais de téléphonie (numéro Twilio ou trunk SIP apporté par le client)
- OpenRouter : franchise BYOK Enterprise décrite comme sur mesure par la plupart des sources, chiffrée à 200 000 $ par une seule
- LiteLLM, incident d'octobre 2026 : une source dit que la version malveillante a été construite, signée et publiée par le pipeline du projet, une autre note que rien n'établit une compromission de Docker Hub ou GHCR eux-mêmes
- Voix dans Claude Code : un guide tiers dit le mode vocal disponible partout, un autre dit que Claude Code et Cowork n'ont que la dictée ; le changelog de Claude Code ne montre que des fonctions de dictée
- Mode vocal de Claude : nombres de langues divergents selon les sources (50 langues en conversation et 60 en dictée selon un article de décembre 2026, moins ailleurs)
- Sigle ACP : désigne à la fois l'Agent Communication Protocol d'IBM (fusionné dans A2A) et l'Agent Client Protocol issu de Zed (toujours actif, version de protocole 1)

## I. Infrastructure et sécurité


### PrivateAlps (VPS offshore, Suisse)

Lien : <https://privatealps.net/en>

**Ce qu'il fait réellement.** Hébergeur de VPS et serveurs dédiés qui se présente comme 'offshore' en Suisse : VPS Linux, VPS NVMe, VPS stockage, hébergement Tor. Positionnement déclaré par l'éditeur lui-même : sans KYC, sans logs, paiement crypto (Bitcoin, mais aussi carte et virement selon les données structurées de la page). Un test tiers décrit l'offre d'entrée V1.CH comme 2 vCPU Xeon E5-2680 v4, 1 Go RAM, 30 Go SSD, port 100 Mbps, 2 To de trafic. Rien de spécifique aux agents IA : c'est un VPS Linux ordinaire, plus cher que le marché de masse.

**Prix.** Site officiel (extraits de recherche, date non visible) : VPS Linux à partir de 12,90 EUR/mois, paliers 12,9 / 35 / 60 / 100 EUR/mois ; VPS NVMe à partir de 15 EUR/mois ; VPS stockage 68 EUR/mois. Une autre page du même site (/fil) affiche 25 EUR/mois (Linux) et 29 EUR/mois (NVMe). Des comparateurs citent 60 et 75 EUR/mois pour des offres Linux, et des dédiés à partir d'environ 130 EUR/mois.

**Open source.** Non (service commercial propriétaire).

**Limites connues.**

- Toutes les affirmations 'no KYC / no logs / DMCA ignored' viennent du marketing de l'éditeur ou de comparateurs affiliés ; aucun audit indépendant trouvé.
- Prix incohérents entre pages du site officiel et entre comparateurs.
- Entité juridique, ville du datacenter et propriétaire réel non confirmés par les sources obtenues.
- Offre d'entrée à 1 Go de RAM d'après un test tiers : faible pour faire tourner plusieurs agents et un PaaS.
- Positionnement 'offshore / abuse-tolerant' : réputation d'IP et risque de blocage par des services tiers non évalués (non cherché).
- Le lien entre Powlisher et PrivateAlps n'a pas été vérifié dans cette session.

**Preuves d'usage.** Aucune preuve indépendante d'usage en production trouvée ; uniquement des avis d'agrégateurs et des tests affiliés.

**Sources.**

- <https://privatealps.net/en/services/linux-vps> — site officiel (extrait via recherche, page non ouverte directement)
- <https://privatealps.net/fil> — site officiel (extrait via recherche)
- <https://www.monerohub.io/blog/privatealps-review-2026-swiss-offshore-hosting-reviewed> — blog tiers (probablement affilié)
- <https://hostadvice.com/hosting-company/privatealps-reviews/> — agrégateur d'avis


### Hetzner Cloud (alternative VPS)

Lien : <https://www.hetzner.com/cloud>

**Ce qu'il fait réellement.** VPS cloud x86 et Arm facturés à l'heure/mois, en Allemagne et Finlande notamment. C'est l'hôte le plus cité par les guides d'auto-hébergement (OpenClaw a une page d'installation dédiée 'Docker on Hetzner VPS').

**Prix.** D'après des blogs tiers de 2026 : deux hausses, le 1er avril 2026 (+30 à 37 %, serveurs existants inclus) et le 15 juin 2026 (nouvelles commandes et redimensionnements). CAX11 (2 vCPU Arm, 4 Go, 40 Go) : 3,29 EUR puis 4,49 EUR puis 5,99 EUR/mois. CX23 : 5,49 EUR/mois après juin. Les gammes CPX (AMD partagé) ont pris +144 à +175 % en juin (CPX22 autour de 19,49 à 19,99 EUR/mois).

**Open source.** Non (service commercial).

**Limites connues.**

- Page de prix officielle non consultée (hôte bloqué dans cette session) : chiffres issus de blogs tiers qui divergent légèrement ; URL officielle citée de mémoire, non vérifiée.
- Hausses de prix importantes en 2026 : les comparatifs antérieurs à juin 2026 sont périmés.
- CX22 ne serait plus commandable ; CPX22 non proposé aux nouveaux serveurs selon une source.
- IP de datacenter : la doc OpenClaw note que 'Many sites block data center IPs', ce qui pénalise l'automatisation de navigateur depuis un VPS.

**Preuves d'usage.** Hébergeur grand public largement documenté ; référencé dans la documentation d'OpenClaw.

**Sources.**

- <https://northflank.com/blog/hetzner-cloud-server-price-increases> — blog tiers
- <https://betterstack.com/community/guides/web-servers/hetzner-cloud-review/> — blog tiers
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/vps.md> — documentation projet (GitHub brut, lu directement)


### OVHcloud VPS (alternative VPS)

Lien : <https://www.ovhcloud.com/fr/vps/>

**Ce qu'il fait réellement.** VPS français (gamme VPS-1 et suivantes). Un comparateur décrit le VPS-1 comme 2 vCPU, 4 Go RAM, 40 Go NVMe.

**Prix.** Sources contradictoires : VPS-1 à 4,57 EUR TTC/mois avec engagement 12 mois payé d'avance, ou 4,49 EUR HT/mois sans engagement (comparateur relevé le 19 décembre 2026) ; 3,81 EUR (relevé du 20 novembre 2026) ; un article affirme un passage de 4,49 à 6,49 EUR HT/mois au 1er avril 2026.

**Open source.** Non (service commercial).

**Limites connues.**

- Grille officielle non consultée (hôte bloqué) ; URL officielle citée de mémoire, non vérifiée.
- Prix réels incertains : entre environ 4 et 6,5 EUR HT/mois selon les sources.
- Prix bas conditionné à un engagement annuel selon un comparateur.

**Preuves d'usage.** Non recherché spécifiquement pour un usage 'agents'.

**Sources.**

- <https://vpspascher.fr/hebergeurs/ovh/vps-1> — comparateur tiers
- <https://www.leptidigital.fr/hebergement-web/ovh-prix-30817/> — article tiers
- <https://trackvps.com/ovh-vps> — comparateur tiers


### Tailscale (réseau privé WireGuard, Tailscale SSH, ACL)

Lien : <https://tailscale.com/pricing>

**Ce qu'il fait réellement.** Réseau overlay WireGuard entre vos machines (VPS, Mac, iPhone) avec traversée de NAT ; un serveur de contrôle distribue les clés publiques et les adresses. Le démon tailscaled et la CLI sont open source ; le serveur de contrôle et les interfaces graphiques macOS/iOS/Windows ne le sont pas. Sert ici à garder SSH et les tableaux de bord hors d'Internet public (Tailscale Serve garde le service sur loopback, Funnel l'expose publiquement).

**Prix.** Offre Personal gratuite, usage non commercial, jusqu'à 6 utilisateurs (page prix officielle : 3 groupes ACL) ; Standard 8 USD/utilisateur/mois ; Premium 18 USD/utilisateur/mois ; Enterprise sur devis. Facturation par utilisateur, pas par appareil. Une source indique une refonte des offres le 8 avril 2026 (billet officiel 'pricing-v4').

**Open source.** Partiellement : client/démon en BSD-3-Clause ; serveur de contrôle et GUI macOS/iOS/Windows propriétaires.

**Limites connues.**

- Limites de Tailscale SSH par offre non établies : les sources se contredisent (5 hôtes sur Personal, 5 hôtes sur Standard, ou aucune limite).
- Détail des ACL/grants par offre non trouvé ; la doc officielle Tailscale SSH n'a pas pu être lue (hôte bloqué).
- Dépendance au plan de contrôle hébergé par Tailscale (sauf Headscale).
- Tailscale Funnel expose publiquement : la doc OpenClaw exige alors un mot de passe partagé et déconseille l'exposition publique du Gateway.
- Le réseau privé ne protège pas contre l'injection de prompt : un agent compromis à l'intérieur du tailnet a les accès du nœud où il tourne (inférence à partir des modèles de menace cités, pas une citation).

**Preuves d'usage.** Recommandé explicitement par la doc OpenClaw pour l'accès distant (Serve/tailnet) et pour restreindre le SSH public d'un VPS.

**Sources.**

- <https://tailscale.com/pricing> — page officielle (extrait via recherche, cache possiblement ancien)
- <https://raw.githubusercontent.com/tailscale/tailscale/main/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/tailscale/tailscale/main/LICENSE> — fichier de licence (lu directement)
- <https://www.vpnsmith.com/en/blog/is-tailscale-free> — blog tiers


### Headscale (serveur de contrôle Tailscale auto-hébergé)

Lien : <https://headscale.net/stable/>

**Ce qu'il fait réellement.** Réimplémentation open source du serveur de contrôle Tailscale : on garde les clients Tailscale officiels mais le plan de contrôle tourne chez soi. Portée volontairement étroite : un seul tailnet, usage personnel ou petite organisation.

**Prix.** Gratuit (logiciel libre) ; coût = le serveur qui l'héberge.

**Open source.** Oui, BSD-3-Clause.

**Limites connues.**

- Un seul tailnet ('a narrow scope, a single Tailscale network').
- Les mainteneurs écrivent : 'we do not support nor encourage the use of reverse proxies and container to run Headscale' (donc mal adapté à un déploiement via Coolify).
- Projet non affilié à Tailscale Inc. (un mainteneur y est employé).
- Parité de fonctionnalités avec Tailscale (SSH, Serve/Funnel) non vérifiée dans cette session.
- Dernière version stable vue : 0.29.8 (26 novembre 2026), toujours en 0.x.

**Preuves d'usage.** Présenté au FOSDEM 2023 et 2026 selon le README ; pas de chiffres d'usage vérifiés.

**Sources.**

- <https://raw.githubusercontent.com/juanfont/headscale/main/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/juanfont/headscale/main/LICENSE> — fichier de licence (lu directement)
- <https://raw.githubusercontent.com/juanfont/headscale/main/CHANGELOG.md> — changelog officiel (lu directement)


### NetBird (alternative à Tailscale)

Lien : <https://netbird.io>

**Ce qu'il fait réellement.** Réseau overlay pair-à-pair basé sur WireGuard avec contrôle d'accès centralisé (groupes et règles), SSO/MFA, vérifications de posture des appareils, SSH avec politiques centrales, relais de repli quand la traversée de NAT échoue. Auto-hébergeable intégralement (script de démarrage rapide) ou en service géré.

**Prix.** Auto-hébergé : gratuit. Prix du service cloud : non trouvés dans cette session.

**Open source.** Oui : client en BSD-3-Clause ; composants management/, signal/, relay/ (et combined/) en AGPLv3.

**Limites connues.**

- Tarifs du cloud NetBird non vérifiés.
- L'auto-hébergement suppose un domaine public et une VM (README).
- Composants serveur en AGPLv3 (contrainte en cas de redistribution modifiée).
- Aucune comparaison indépendante de fiabilité avec Tailscale obtenue.

**Preuves d'usage.** Non vérifié.

**Sources.**

- <https://raw.githubusercontent.com/netbirdio/netbird/main/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/netbirdio/netbird/main/LICENSE> — fichier de licence (lu directement)


### Coolify (PaaS auto-hébergé)

Lien : <https://coolify.io>

**Ce qu'il fait réellement.** Panneau web qui déploie des applications, bases de données et plus de 360 services en un clic sur vos serveurs via SSH et Docker (Dockerfile, Compose, Railpack), avec reverse proxy et HTTPS automatique, sauvegardes, API REST, CLI et serveur MCP. Ce n'est pas un framework d'agents : il sert à héberger les services autour (tableaux de bord, bases, webhooks).

**Prix.** Auto-hébergé : gratuit, 'Nothing is locked behind a paywall' (README). Coolify Cloud (panneau géré, vos serveurs restent à votre charge) : 5 USD/mois pour 2 serveurs connectés, puis 3 USD/mois par serveur supplémentaire ; en annuel 4 USD/mois et 2,70 USD par serveur (sources tierces relevées entre octobre et décembre 2026).

**Open source.** Oui, Apache-2.0.

**Limites connues.**

- Plusieurs CVE publiées en 2026, dont des critiques : CVE-2026-48739 (CVSS 9.9, accès inter-équipes, corrigée en 4.1.1), CVE-2026-59737 (élévation vers root de l'hôte via Docker Compose, corrigée en 4.2.0), CVE-2026-34038 (CVSS 9.9, injection de commande authentifiée, avant 4.0.0-beta.469), CVE-2026-34058 et CVE-2026-42143 (injection de commandes, corrigées en 4.0.0-beta.471), CVE-2026-53936 (CVSS 4.8, corrigée en 4.1.2), plus un avis 'PHP2Shell' (CVE-2026-109618 et CVE-2026-109619). Dates de publication non vérifiées à la source primaire.
- Modèle de menace assumé par l'éditeur : un membre avec droit d'écriture, ou un jeton API 'write'/'root', a de fait un accès root aux serveurs gérés. Donner un tel jeton (ou le serveur MCP) à un agent revient à lui donner root.
- Cadence de correctifs très élevée (v4.7.11, 4.7.12, 4.7.13 entre le 14 et le 19 décembre 2026, chacune avec une section Security) : mises à jour fréquentes obligatoires.
- Installation recommandée par 'curl | bash' (le script est consultable dans le dépôt).
- La plupart des CVE citées exigent un utilisateur authentifié : risque surtout en instance multi-utilisateurs ou si le panneau est exposé (inférence à partir des descriptions).

**Preuves d'usage.** Projet très actif (trois versions en six jours en décembre 2026) ; pas de chiffres d'usage vérifiés dans cette session.

**Sources.**

- <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/CHANGELOG.md> — changelog officiel (lu directement)
- <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/LICENSE> — fichier de licence (lu directement)
- <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/SECURITY.md> — politique de sécurité officielle (lue directement)
- <https://cve.socradar.io/cve/CVE-2026-48739> — base de vulnérabilités tierce (extrait via recherche)
- <https://brandefense.io/knowledge-hub/vulnerabilities/cve-2026-59737/> — base de vulnérabilités tierce (extrait via recherche)
- <https://www.sentinelone.com/vulnerability-database/cve-2026-34058/> — base de vulnérabilités tierce (extrait via recherche)
- <https://coolify.io/docs/knowledge-base/php-security-advisory-2026> — documentation officielle (extrait via recherche, page non ouverte)
- <https://massivegrid.com/blog/coolify-cloud-vs-self-hosted/> — blog tiers


### Dokploy (alternative à Coolify)

Lien : <https://dokploy.com>

**Ce qu'il fait réellement.** PaaS auto-hébergé comparable : déploiement d'applications (Nixpacks, Railpack, Dockerfile), bases de données, Docker Compose et Swarm, Traefik avec Let's Encrypt, sauvegardes S3, plus de 700 modèles, secrets tirés de Vault, Infisical, Doppler et autres, conteneurs éphémères 'Sandboxes' via API, serveur MCP officiel pour laisser un agent déployer.

**Prix.** Auto-hébergé : gratuit ('free, self-hostable'). Prix d'une éventuelle offre cloud : non recherchés.

**Open source.** Oui pour l'essentiel : Apache-2.0, sauf le contenu d'un éventuel répertoire /proprietary sous licence propriétaire.

**Limites connues.**

- Version vue : v0.31.13 (toujours en 0.x).
- Licence mixte (répertoire /proprietary).
- Historique de CVE 2026 non recherché dans cette session.
- Même remarque que Coolify : le serveur MCP donne à l'agent le contrôle de l'infrastructure.

**Preuves d'usage.** Non vérifié.

**Sources.**

- <https://raw.githubusercontent.com/Dokploy/dokploy/canary/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/Dokploy/dokploy/canary/LICENSE.MD> — fichier de licence (lu directement)
- <https://raw.githubusercontent.com/Dokploy/dokploy/canary/apps/dokploy/package.json> — fichier du dépôt (lu directement)


### Dokku (alternative minimaliste)

Lien : <https://dokku.com>

**Ce qu'il fait réellement.** 'Docker powered mini-Heroku' : PaaS en ligne de commande sur un seul serveur (déploiement par git push), sans panneau web.

**Prix.** Gratuit.

**Open source.** Oui, licence MIT.

**Limites connues.**

- Pas d'interface web native : administration en CLI.
- Mono-serveur par conception (d'après la description 'smallest PaaS') ; capacités multi-serveurs non vérifiées.
- Historique de CVE 2026 non recherché.

**Preuves d'usage.** Projet ancien (copyright 2014) et toujours publié ; pas de chiffres vérifiés.

**Sources.**

- <https://raw.githubusercontent.com/dokku/dokku/master/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/dokku/dokku/master/LICENSE> — fichier de licence (lu directement)
- <https://raw.githubusercontent.com/dokku/dokku/master/HISTORY.md> — historique officiel (lu directement)


### Claude Code Remote Control + application Claude iOS (pilotage iPhone)

Lien : <https://code.claude.com/docs/en/remote-control>

**Ce qu'il fait réellement.** Relie claude.ai/code ou l'application Claude (iOS/Android) à une session Claude Code qui tourne sur votre machine (VPS ou Mac) : on envoie des messages et on répond aux demandes de permission depuis le téléphone, l'exécution et les fichiers restent sur la machine. Se lance avec 'claude remote-control', l'option --remote-control ou /remote-control dans une session ; on choisit la session dans l'onglet Code de l'app ou par QR code.

**Prix.** Inclus dans un abonnement Claude ; selon des sources tierces il faut une offre Pro, Max, Ultra, Team ou Enterprise et cela ne fonctionne pas avec une clé API. Prix des abonnements non vérifiés dans cette session.

**Open source.** Non (Claude Code : 'SEE LICENSE IN README.md' sur npm ; application iOS propriétaire).

**Limites connues.**

- Exigence d'offre et absence de support des clés API : sources tierces seulement, non confirmées sur la doc officielle.
- La doc officielle mobile exige l'app iOS 1.261109 ou plus récente (Android 1.261118).
- Selon la doc officielle, le panneau /mcp n'est pas disponible depuis l'app ou le web quand un connecteur demande une authentification ; un guide tiers ajoute que /plugin et /resume ne fonctionnent pas à distance.
- Nombreux correctifs récents (messages perdus, sessions marquées non lues, réponses affichées en retard) dans le changelog : fonctionnel mais encore en rodage.
- La session passe par un relais Anthropic (connexion HTTPS sortante, selon une source tierce) : dépendance au service.

**Preuves d'usage.** Fonction livrée et maintenue activement (dizaines d'entrées de changelog), avec prise en charge d'administration d'entreprise (restrictions par politique mentionnées dans le changelog).

**Sources.**

- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (lu directement)
- <https://registry.npmjs.org/@anthropic-ai%2Fclaude-code> — registre npm (lu directement)
- <https://code.claude.com/docs/en/remote-control> — documentation officielle (extrait via recherche, page non ouverte)
- <https://code.claude.com/docs/en/mobile> — documentation officielle (extrait via recherche)
- <https://dev.to/dspv/how-to-control-claude-code-from-your-phone-ona> — article tiers


### Claude Code Channels : plugins officiels Telegram et iMessage

Lien : <https://github.com/anthropics/claude-plugins-official>

**Ce qu'il fait réellement.** Option --channels de Claude Code : un serveur MCP pousse des messages entrants dans une session en cours. Plugin Telegram : un bot (créé via BotFather) relaie vos messages à la session et Claude répond, réagit ou envoie des fichiers ; appairage par code à 6 caractères puis liste blanche. Plugin iMessage (macOS seulement) : lit directement ~/Library/Messages/chat.db (historique complet, recherche) et envoie via AppleScript ; exige Full Disk Access et la permission Automation. Un 'permission relay' peut transférer les demandes d'approbation d'outil vers le téléphone.

**Prix.** Plugins gratuits ; bot Telegram gratuit ; nécessite Claude Code (abonnement ou API, non détaillé ici).

**Open source.** Code des plugins publié dans le dépôt officiel ; licence du dépôt non vérifiée.

**Limites connues.**

- '--channels' a été ajouté comme 'research preview' (2.1.80).
- AskUserQuestion et les outils du mode plan sont désactivés quand --channels est actif (changelog).
- Le plugin Telegram tourne sur Bun, installé par 'curl | bash' dans la doc ; le jeton du bot est écrit en clair dans ~/.claude/channels/telegram/.env.
- Plugin iMessage : SMS/RCS désactivés par défaut 'because SMS sender IDs are spoofable' ; pas de tapback, édition ni fils sans l'API privée d'Apple.
- Le plugin iMessage donne à l'agent la lecture de tout l'historique Messages du compte : les codes de vérification reçus par SMS/iMessage sur ce compte sont donc lisibles par l'agent (inférence à partir du README, qui dit 'this reads your personal chat.db').
- La session Claude Code doit rester ouverte (tmux ou service) pour que le canal réponde.

**Preuves d'usage.** Plugins maintenus dans le dépôt officiel d'Anthropic ; pas de chiffres d'usage.

**Sources.**

- <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/telegram/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (lu directement)


### Blink Shell + mosh + tmux (terminal iPhone)

Lien : <https://blink.sh>

**Ce qu'il fait réellement.** Blink est un terminal iOS avec SSH et Mosh intégrés. Mosh garde la session vivante quand le téléphone se met en veille ou change de réseau (Wi-Fi vers cellulaire) et fait de l'écho local prédictif. Combiné à tmux sur le VPS ou le Mac (via Tailscale), cela permet de se rattacher depuis l'iPhone à une session d'agent qui tourne en permanence.

**Prix.** Code source gratuit ; prix de l'application sur l'App Store non vérifié. Mosh et tmux : gratuits.

**Open source.** Oui : Blink en GPLv3, mosh en GPLv3. Licence de tmux non vérifiée dans cette session.

**Limites connues.**

- Mosh 'does not support X forwarding or the non-interactive uses of SSH, including port forwarding'.
- Interface texte uniquement : pas de vue des captures d'écran Computer Use ni d'aperçu de fichiers.
- Termius, cité comme alternative, n'a pu être vérifié par aucune source dans cette session.
- Une clé SSH stockée sur le téléphone devient un secret de plus à protéger (remarque de bon sens, sans source).

**Preuves d'usage.** Outils anciens et établis ; aucune mesure d'usage vérifiée.

**Sources.**

- <https://raw.githubusercontent.com/blinksh/blink/raw/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/blinksh/blink/raw/COPYING> — fichier de licence (lu directement)
- <https://raw.githubusercontent.com/mobile-shell/mosh/master/README.md> — README officiel (lu directement)


### Mac mini comme hôte d'agent permanent (sans écran)

**Ce qu'il fait réellement.** Un Mac physique allumé en permanence qui exécute ce que Linux ne peut pas faire : Messages/iMessage, AppleScript, Xcode, Computer Use sur macOS, navigateur avec IP résidentielle. Piloté par SSH/Partage d'écran via Tailscale. Topologie documentée par OpenClaw : passerelle sur un VPS Linux, Mac du tailnet appelé par un wrapper SSH. Alternative : VM macOS (Lume) sur un Mac Apple Silicon, ou Mac hébergé (MacStadium).

**Prix.** Prix du matériel non recherché. Adaptateur HDMI factice : moins de 10 USD selon un message de forum. VM macOS avec Lume : environ 60 Go de disque par VM (doc OpenClaw).

**Open source.** Non (macOS propriétaire).

**Limites connues.**

- Connexion automatique incompatible avec FileVault : il faut choisir entre chiffrement du disque et redémarrage sans intervention. Or un agent en LaunchAgent ou qui pilote l'interface a besoin d'une session graphique ouverte.
- 'sudo fdesetup authrestart' ne couvre que les redémarrages planifiés ; après un crash ou une coupure, la machine attend à l'écran FileVault.
- Sans FileVault et avec auto-login : quiconque a un accès physique à la machine a accès à la session et à tout ce que l'agent peut atteindre (inférence).
- Adaptateur HDMI factice : sert surtout à obtenir une résolution correcte sans écran ; moins nécessaire sur Apple Silicon selon une source.
- Les permissions macOS (Full Disk Access, Automation, Accessibilité, Enregistrement d'écran) demandent des clics dans la session graphique au premier lancement.
- Computer Use dans Claude Code exige macOS 14 ou plus récent, par application autorisée, et les règles de sécurité font que 'more clicks are refused and some apps are view only'.
- Aucun document Apple faisant autorité trouvé sur ce cas d'usage ; sources = blogs, forums, README.

**Preuves d'usage.** Pratique décrite par de nombreux guides et par la doc OpenClaw ; pas de retour d'expérience chiffré.

**Sources.**

- <https://servey.in/blog/headless-mac-mini-setup> — blog tiers (extrait via recherche)
- <https://www.simple-pc.com/post/the-mac-mini-in-the-cupboard> — blog tiers (extrait via recherche)
- <https://forums.macrumors.com/threads/headless-mini-boot.2337173/> — forum
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/install/macos-vm.md> — documentation projet (lue directement)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/channels/imessage/deployment.md> — documentation projet (lue directement)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (lu directement)


### Bac à sable de Claude Code / Anthropic Sandbox Runtime (srt)

Lien : <https://github.com/anthropic-experimental/sandbox-runtime>

**Ce qu'il fait réellement.** Enferme les commandes shell de l'agent au niveau du système : sandbox-exec (profils Seatbelt) sur macOS, bubblewrap avec suppression de l'espace réseau sur Linux, et filtrage réseau par proxy avec liste blanche de domaines. Lecture autorisée par défaut sauf refus explicites, écriture refusée par défaut, réseau refusé par défaut. Utilisable seul (commande srt) pour enfermer un serveur MCP ou un processus quelconque.

**Prix.** Gratuit.

**Open source.** Oui, Apache-2.0 (paquet npm @anthropic-ai/sandbox-runtime 0.0.84, publié le 2026-12-18).

**Limites connues.**

- Étiqueté 'Beta Research Preview' ; version 0.0.x.
- Dans Claude Code, le bac à sable ne couvre que l'outil Bash : 'it does not apply to other tools (like Read, Write, WebSearch, WebFetch, MCPs), hooks, or internal commands'.
- Le filtrage réseau n'inspecte pas le trafic : autoriser un domaine large comme github.com peut permettre l'exfiltration ; contournement possible par domain fronting (README).
- Sur macOS, l'option allowAppleEvents permet de lancer des applications hors bac à sable : elle 'removes code-execution isolation'. Or piloter Messages, Xcode ou le trousseau par AppleScript suppose justement ce type d'ouverture (inférence).
- Autoriser le socket Docker ou des écritures dans des dossiers du PATH permet de sortir du bac à sable.
- Mode enableWeakerNestedSandbox (pour Docker) : 'considerably weakens security'.
- Documentation officielle du sandboxing (code.claude.com) et billet d'ingénierie non consultés (hôtes bloqués).

**Preuves d'usage.** Composant intégré à Claude Code et mis à jour en continu (publication la veille de cette recherche).

**Sources.**

- <https://raw.githubusercontent.com/anthropic-experimental/sandbox-runtime/main/README.md> — README officiel (lu directement)
- <https://registry.npmjs.org/@anthropic-ai%2Fsandbox-runtime> — registre npm (lu directement)
- <https://raw.githubusercontent.com/anthropics/claude-code/main/examples/settings/README.md> — README officiel du dépôt Claude Code (lu directement ; exemples dits 'community-maintained')
- <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> — changelog officiel (lu directement)


### Outil Computer Use de Claude (API) : recommandations de sécurité officielles

Lien : <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>

**Ce qu'il fait réellement.** Outil côté client : Claude reçoit des captures d'écran et renvoie des actions (clic, frappe, défilement, zoom) que votre code exécute dans votre environnement. Version actuelle computer_toolset_20260801 (17 outils membres, sans en-tête bêta) ; versions antérieures computer_20251124 et computer_20250124 encore en bêta. L'implémentation de référence est un bureau Linux dans Docker. Des classifieurs analysent automatiquement les captures pour signaler les injections de prompt.

**Prix.** Tarif standard d'utilisation d'outils : la déclaration du toolset ajoute environ 4 500 jetons d'entrée par requête (environ 4 590 sur Claude Sonnet 5, 4 520 sur les autres modèles), plus chaque capture facturée comme image d'entrée. Prix par jeton des modèles non relevés dans cette session.

**Open source.** Non (API propriétaire) ; l'implémentation de référence est publiée sur GitHub (licence non vérifiée).

**Limites connues.**

- Latence : 'might be too slow compared with regular human-directed computer actions'.
- Erreurs ou hallucinations possibles sur les coordonnées et le choix des actions ; fiabilité moindre avec des applications de niche ou plusieurs applications à la fois.
- Création de comptes et usurpation d'identité humaine sur les plateformes sociales : capacité 'limited'.
- 'Jailbreaks and prompt injection can affect computer use ... including through instructions embedded in webpages or images'.
- Consigne officielle : 'Do not use Claude for tasks requiring perfect precision or sensitive user information without human oversight.'
- Les quatre précautions officielles (VM ou conteneur dédié à privilèges minimaux, pas de données sensibles comme les identifiants de connexion, liste blanche de domaines, confirmation humaine pour les actions à conséquences réelles) vont à l'encontre d'un agent autonome connecté au trousseau et aux OTP sur le Mac personnel.
- Non disponible dans Claude Managed Agents.

**Preuves d'usage.** Statut 'Available' (stable) sur l'API pour les modèles récents selon la page officielle ; aucun cas client vérifié ici.

**Sources.**

- <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> — documentation officielle Anthropic (lue directement)
- <https://raw.githubusercontent.com/anthropics/claude-quickstarts/main/computer-use-demo/README.md> — README officiel (lu directement)


### OpenClaw (ex-Clawdbot/Moltbot) : agent personnel open source et cas d'école des incidents

Lien : <https://github.com/openclaw/openclaw>

**Ce qu'il fait réellement.** Passerelle auto-hébergée qui relie un agent (Claude, Codex, modèles locaux) à plus de 20 messageries (Telegram, WhatsApp, iMessage, Slack...), avec applications macOS/iOS/Android, 'nodes' sur vos machines et extensions via la place de marché ClawHub. C'est le projet existant le plus proche de l'architecture cible (passerelle sur VPS, Mac en nœud, pilotage par téléphone), et aussi celui dont les incidents de sécurité sont les mieux documentés.

**Prix.** Gratuit : 'no paid tier, hosted service, or token' (README). Coût réel = serveur et consommation du fournisseur de modèle.

**Open source.** Oui, MIT (paquet npm openclaw 2026.12.16, publié le 2026-12-19).

**Limites connues.**

- Par défaut 'Tools run on the host for the main session unless you configure sandboxing' : le bac à sable est optionnel.
- La politique de sécurité classe l'injection de prompt seule hors périmètre ('prompt injection is out of scope') et n'isole pas des utilisateurs hostiles entre eux.
- 'Do not expose it to the public internet ... It is not hardened for public exposure' ; pourtant des dizaines de milliers d'instances exposées ont été recensées début 2026 (chiffres divergents : 17 500, 40 214, 63 070, plus de 135 000).
- Place de marché ClawHub empoisonnée : 341 extensions malveillantes sur 2 857 auditées (Koi Security), puis au moins 1 184 (Antiy CERT) et 1 467 (Snyk) ; charge principale Atomic Stealer, visant le fichier de configuration (clés API), les identifiants SSH et les mots de passe de navigateur. Unit 42 rapporte que cinq extensions malveillantes ont passé les contrôles VirusTotal et ClawScan.
- CVE-2026-25253 décrite comme une exécution de code à distance en un clic, de sévérité élevée.
- Les images conteneur écoutent par défaut sur une adresse exposée (à coupler à une authentification).
- Sa propre doc cite des taux de réussite d'attaque supérieurs à 80 % face à des attaquants humains adaptatifs.

**Preuves d'usage.** Usage réel massif attesté indirectement par les recensements d'instances exposées et par l'ampleur de la campagne ClawHavoc ; projet porté par une fondation selon son README.

**Sources.**

- <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> — README officiel (lu directement)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> — politique de sécurité officielle (lue directement)
- <https://registry.npmjs.org/openclaw> — registre npm (lu directement)
- <https://thehackernews.com/2026/02/researchers-find-341-malicious-clawhub.html> — presse spécialisée (extrait via recherche)
- <https://cyberpress.org/clawhavoc-poisons-openclaws-clawhub-with-1184-malicious-skills/> — presse spécialisée (extrait via recherche)
- <https://www.mallory.ai/stories/019ef6bc-7d42-7320-8b78-72f6d014a1a0> — agrégateur de renseignement sur les menaces (extrait via recherche)
- <https://blog.barrack.ai/openclaw-security-vulnerabilities-2026/> — blog tiers (extrait via recherche)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/gateway/security/browser-control.md> — documentation projet (lue directement)
- <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/gateway/security/prompt-injection.md> — documentation projet (lue directement ; les chiffres cités n'ont pas été vérifiés à leur source d'origine)


### 1Password (CLI/SDK, comptes de service)

Lien : <https://developer.1password.com/docs/sdks/concepts>

**Ce qu'il fait réellement.** Deux modes d'authentification pour charger un secret par référence op://vault/item/field : via l'application de bureau 1Password (invite d'autorisation locale, adaptée aux flux qui exigent une approbation humaine) ou via un jeton de compte de service (accès automatisé, limité aux coffres auxquels on lui donne droit). Permet de donner à l'agent un coffre dédié au lieu du coffre personnel.

**Prix.** Sources tierces : pas d'offre gratuite permanente ; 1Password Business à 7,99 USD/utilisateur/mois selon certaines, 8,99 USD selon d'autres ; comptes de service inclus selon une source, 'Secrets Automation' en supplément selon une autre.

**Open source.** Non (service propriétaire) ; les SDK sont publiés sur GitHub.

**Limites connues.**

- Tarifs et inclusion des comptes de service contradictoires selon les sources ; page de prix officielle non consultée.
- Limites de débit des comptes de service non trouvées.
- Le jeton du compte de service (OP_SERVICE_ACCOUNT_TOKEN) est lui-même un secret présent dans l'environnement de l'agent : un agent détourné peut lire tout ce que ce jeton autorise (inférence).
- Le mode application de bureau suppose une personne présente pour approuver : incompatible avec une autonomie 24/7.

**Preuves d'usage.** Produit commercial établi ; aucun cas 'agent personnel' vérifié.

**Sources.**

- <https://raw.githubusercontent.com/1Password/onepassword-sdk-python/main/README.md> — README officiel (lu directement)
- <https://agentpedia.codes/blog/best-secrets-managers-for-ai-agents-2026> — blog tiers (extrait via recherche)


### Infisical (gestion de secrets, Agent Vault)

Lien : <https://infisical.com>

**Ce qu'il fait réellement.** Plateforme de secrets auto-hébergeable (versionnage, rotation, secrets dynamiques éphémères, journal d'audit, CLI et SDK). Module 'Agent Vault' : l'agent envoie ses requêtes à un proxy qui ajoute le vrai identifiant à la frontière réseau, de sorte que l'agent ne détient jamais le secret ; sessions limitées dans le temps et journal de chaque requête. Guides fournis pour Claude Code et Codex.

**Prix.** Sources tierces : offre gratuite jusqu'à 5 identités (les identités machine et agents comptent), projets illimités, 3 environnements ; Pro à 23 USD par identité et par mois (20 USD en annuel). Auto-hébergement du cœur : gratuit.

**Open source.** Cœur sous licence MIT ; contenu des répertoires 'ee/' sous licence distincte.

**Limites connues.**

- Appartenance d'Agent Vault au cœur MIT ou à la partie 'ee/' non vérifiée.
- Le modèle 'proxy qui injecte l'identifiant' ne protège que les appels HTTP vers des API : il ne couvre ni le trousseau macOS, ni les sessions de navigateur déjà connectées, ni les OTP (inférence).
- Un agent détourné peut toujours utiliser l'accès tant que la session est ouverte, même sans pouvoir voler le secret (inférence).
- Tarifs issus de comparatifs tiers, dont le blog d'Infisical lui-même.

**Preuves d'usage.** Le README affiche un badge de 6,95 millions de téléchargements (chiffre de l'éditeur, non vérifié).

**Sources.**

- <https://raw.githubusercontent.com/Infisical/infisical/main/README.md> — README officiel (lu directement ; affirmation de l'éditeur, non testée)
- <https://raw.githubusercontent.com/Infisical/infisical/main/LICENSE> — fichier de licence (lu directement)
- <https://infisical.com/blog/secrets-manager-pricing> — blog de l'éditeur (extrait via recherche)


### Doppler (gestion de secrets)

Lien : <https://github.com/DopplerHQ/cli>

**Ce qu'il fait réellement.** Service SaaS de secrets avec une CLI qui lance un programme en injectant les secrets dans son environnement, gère projets et environnements et expose les journaux d'activité.

**Prix.** Sources tierces : offre Developer gratuite jusqu'à 3 utilisateurs puis 8 USD par utilisateur supplémentaire et par mois (jetons de service inclus, 3 jours de journaux) ; Team à 21 USD/utilisateur/mois. Une source indique que les identités non humaines (jetons de service, agents) ne sont pas facturées.

**Open source.** CLI publiée sur GitHub (licence non vérifiée) ; service propriétaire, non auto-hébergeable d'après ce qui a été lu.

**Limites connues.**

- Tarifs issus de comparatifs tiers uniquement.
- Injecter les secrets en variables d'environnement les rend lisibles par l'agent qui exécute des commandes dans ce même environnement (inférence).
- Dépendance à un SaaS tiers pour tous les secrets.

**Preuves d'usage.** Non vérifié.

**Sources.**

- <https://raw.githubusercontent.com/DopplerHQ/cli/master/README.md> — README officiel (lu directement)
- <https://aicodingguild.com/blog/secrets-managers-compared-doppler-infisical-1password> — blog tiers (extrait via recherche)


### Constats

- **prouvé** — La couche infrastructure (VPS Linux, réseau privé WireGuard, PaaS auto-hébergé, pilotage depuis iPhone) est la partie facile : chaque brique existe, est documentée et a été vérifiée dans une source primaire lue pendant cette session (Coolify v4.7.13 Apache-2.0, Tailscale client BSD-3, Headscale BSD-3, NetBird BSD-3/AGPLv3, Claude Code 2.1.353 avec Remote Control et --channels, plugins officiels Telegram et iMessage). <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/CHANGELOG.md> <https://raw.githubusercontent.com/tailscale/tailscale/main/README.md> <https://raw.githubusercontent.com/juanfont/headscale/main/README.md> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/telegram/README.md> <https://registry.npmjs.org/@anthropic-ai%2Fclaude-code>
- **rapporté** — La partie difficile est la sécurité, pas l'assemblage : donner à un même agent SSH, le trousseau, la lecture des OTP iMessage et un navigateur ouvert sur le web réunit les trois conditions de la 'lethal trifecta' de Simon Willison (accès à des données privées, exposition à du contenu non fiable, canal de communication externe). Selon lui, la seule parade connue est de supprimer une des trois branches, et les garde-fous qui arrêtent 95 % des attaques sont un échec. <https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/> <https://simonwillison.net/tags/lethal-trifecta> <https://martinfowler.com/articles/agentic-ai-security.html>
- **prouvé** — Les recommandations officielles d'Anthropic pour Computer Use contredisent directement la configuration 'agent autonome sur le Mac personnel avec trousseau et OTP' : VM ou conteneur dédié à privilèges minimaux, pas d'accès aux données sensibles telles que les identifiants de connexion, liste blanche de domaines, confirmation humaine pour les actions à conséquences réelles. Anthropic écrit aussi que Claude peut suivre des instructions trouvées dans le contenu même si elles contredisent celles de l'utilisateur. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> <https://raw.githubusercontent.com/anthropics/claude-quickstarts/main/computer-use-demo/README.md>
- **prouvé** — Contre l'injection indirecte, Anthropic recommande le moindre privilège ('don't give Claude access to secrets it doesn't need, run tools in sandboxed environments'), de placer le contenu tiers uniquement dans des résultats d'outil, de filtrer les sorties d'outil avec un petit modèle et de tester son propre agent avec des contenus piégés. Ce sont des réductions de risque, pas une garantie. <https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks>
- **prouvé** — Le bac à sable de Claude Code ne couvre que l'outil Bash (pas Read, Write, WebFetch, MCP ni les hooks) et le Sandbox Runtime est une 'Beta Research Preview' dont les limites sont documentées : exfiltration possible via un domaine large autorisé, domain fronting, et perte de l'isolation d'exécution sur macOS si les Apple Events sont autorisés. Depuis la version 2.1.341, les commandes en bac à sable ne lisent plus par défaut les identifiants SSH et cloud enregistrés. <https://raw.githubusercontent.com/anthropics/claude-code/main/examples/settings/README.md> <https://raw.githubusercontent.com/anthropic-experimental/sandbox-runtime/main/README.md> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **prouvé** — Le plugin iMessage officiel de Claude Code lit directement la base chat.db (historique complet) et exige Full Disk Access ; il laisse les SMS désactivés par défaut parce que les identifiants d'expéditeur SMS sont usurpables. Conséquence déduite : tout code de vérification reçu sur ce compte Messages est lisible par l'agent, et donc par quiconque le détourne. Aucun incident documenté portant précisément sur le vol d'OTP ou du trousseau par un agent n'a été trouvé dans cette session. <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md>
- **rapporté** — OWASP a publié le 9 décembre 2025 son 'Top 10 for Agentic Applications 2026' : ASI01 Agent Goal Hijack, ASI02 Tool Misuse & Exploitation, ASI03 Identity & Privilege Abuse, ASI04 Agentic Supply Chain Vulnerabilities, ASI05 Unexpected Code Execution, ASI06 Memory & Context Poisoning, ASI07 Insecure Inter-Agent Communication, ASI08 Cascading Failures, ASI09 Human-Agent Trust Exploitation, ASI10 Rogue Agents. Les intitulés ASI07 et ASI08 viennent de pages OWASP officielles ; les autres de sources secondaires. <https://genai.owasp.org/top-10-for-agentic-applications-2026/> <https://genai.owasp.org/agentic-applications-2026/asi07-insecure-inter-agent-communication/> <https://genai.owasp.org/agentic-applications-2026/asi08-cascading-failures/> <https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/> <https://www.techrepublic.com/article/news-owasp-ai-agent-risk-list/>
- **rapporté** — Les incidents réels avec des agents personnels sont documentés pour OpenClaw début 2026 : extensions malveillantes sur ClawHub (341 sur 2 857 auditées selon Koi Security, puis 1 184 et 1 467 selon d'autres décomptes) diffusant un voleur d'informations visant clés API, identifiants SSH et mots de passe de navigateur ; dizaines de milliers d'instances exposées sur Internet ; CVE-2026-25253 (RCE en un clic). Les chiffres varient fortement d'une source à l'autre. <https://thehackernews.com/2026/02/researchers-find-341-malicious-clawhub.html> <https://cyberpress.org/clawhavoc-poisons-openclaws-clawhub-with-1184-malicious-skills/> <https://www.infosecurity-magazine.com/news/malicious-crypto-trading-skills/> <https://blog.barrack.ai/openclaw-security-vulnerabilities-2026/> <https://www.mallory.ai/stories/019ef6bc-7d42-7320-8b78-72f6d014a1a0>
- **prouvé** — Le projet d'agent personnel le plus proche de la cible assume lui-même ses limites : OpenClaw exécute les outils sur l'hôte tant que le bac à sable n'est pas configuré, classe l'injection de prompt seule hors périmètre de sécurité, n'est 'pas durci pour une exposition publique' et recommande loopback avec tunnel SSH ou Tailscale Serve, un profil de navigateur dédié, un utilisateur macOS et un identifiant Apple dédiés, et de ne pas connecter l'environnement à des comptes personnels. <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/gateway/security/exposure-runbook.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/channels/imessage/deployment.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/gateway/security/browser-control.md>
- **rapporté** — Coolify a fait l'objet de plusieurs CVE en 2026, dont des critiques (CVSS 9.9) permettant injection de commandes ou accès inter-équipes, et son propre modèle de menace indique qu'un droit d'écriture ou un jeton API 'write' équivaut à un accès root aux serveurs. Brancher un agent sur l'API ou le serveur MCP de Coolify lui donne donc root sur l'infrastructure. <https://cve.socradar.io/cve/CVE-2026-48739> <https://brandefense.io/knowledge-hub/vulnerabilities/cve-2026-59737/> <https://www.sentinelone.com/vulnerability-database/cve-2026-34058/> <https://coolify.io/docs/knowledge-base/php-security-advisory-2026> <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/SECURITY.md>
- **rapporté** — Un Mac mini sans écran impose un arbitrage : la connexion automatique ne fonctionne pas avec FileVault activé, alors qu'un agent qui pilote l'interface a besoin d'une session ouverte. 'fdesetup authrestart' ne couvre que les redémarrages planifiés. L'adaptateur HDMI factice sert surtout à la résolution d'écran. Sources : blogs, forums et README ; aucun document Apple faisant autorité trouvé. <https://servey.in/blog/headless-mac-mini-setup> <https://macky.dev/blog/headless-mac-mini-server-remote-access-guide> <https://dev.to/michael_11/how-to-run-your-mac-mini-247-without-keeping-it-at-home-33p9> <https://www.simple-pc.com/post/the-mac-mini-in-the-cupboard>
- **prouvé** — Topologie réaliste documentée par un projet existant : passerelle et orchestrateur sur un petit VPS Linux, Mac du tailnet appelé par SSH pour les capacités propres à macOS (iMessage, interface graphique, IP résidentielle pour le navigateur, car beaucoup de sites bloquent les IP de datacenter). <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/install/macos-vm.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/channels/imessage/deployment.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/vps.md>
- **rapporté** — Tailscale : offre Personal gratuite (non commerciale, jusqu'à 6 utilisateurs), Standard à 8 USD et Premium à 18 USD par utilisateur et par mois. Les limites de Tailscale SSH par offre restent incertaines car les sources se contredisent. <https://tailscale.com/pricing> <https://tailscale.com/blog/pricing-v4> <https://www.vpnsmith.com/en/blog/is-tailscale-free>
- **rapporté** — PrivateAlps est un VPS Linux classique vendu avec un positionnement 'offshore, sans KYC, sans logs' : à partir de 12,90 EUR/mois sur son site, nettement plus cher que Hetzner (CAX11 à 5,99 EUR/mois) ou OVH (VPS-1 vers 4,5 à 6,5 EUR HT/mois). Aucune de ses promesses de confidentialité n'est confirmée par une source indépendante, et il n'apporte rien de spécifique aux agents. <https://privatealps.net/en/services/linux-vps> <https://northflank.com/blog/hetzner-cloud-server-price-increases> <https://vpspascher.fr/hebergeurs/ovh/vps-1> <https://www.monerohub.io/blog/privatealps-review-2026-swiss-offshore-hosting-reviewed>
- **rapporté** — Hetzner a augmenté ses prix cloud deux fois en 2026 (1er avril et 15 juin) : les comparatifs de prix antérieurs sont périmés, et les gammes CPX ont plus que doublé. <https://northflank.com/blog/hetzner-cloud-server-price-increases> <https://capitalandcompute.net/blog/hetzner-price-increase-2026/> <https://devshot.co/blog/hetzner-cloud-pricing>
- **incertain** — Pour les secrets, le schéma le plus protecteur trouvé est celui du proxy qui injecte l'identifiant hors de portée de l'agent (Infisical Agent Vault, affirmation de l'éditeur non testée) ou d'un compte de service 1Password limité à un coffre dédié. Aucun de ces outils ne couvre le trousseau macOS, les sessions de navigateur déjà connectées ni les OTP. <https://raw.githubusercontent.com/Infisical/infisical/main/README.md> <https://raw.githubusercontent.com/1Password/onepassword-sdk-python/main/README.md> <https://raw.githubusercontent.com/DopplerHQ/cli/master/README.md>
- **incertain** — Architecture minimale défendable d'après ces sources (synthèse, non testée) : un VPS Linux pour l'orchestrateur, rattaché à un tailnet avec SSH public fermé ; un Mac mini avec utilisateur macOS et identifiant Apple dédiés, joint au même tailnet ; pilotage iPhone par Remote Control ou par un bot Telegram en liste blanche, avec Blink/mosh/tmux en secours ; bac à sable Claude Code activé avec liste blanche réseau ; secrets dans un coffre dédié à l'agent ; confirmation humaine pour paiements, envois et suppressions. Coolify est facultatif et son jeton API ne devrait pas être confié à l'agent. <https://raw.githubusercontent.com/openclaw/openclaw/main/docs/vps.md> <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool> <https://raw.githubusercontent.com/anthropic-experimental/sandbox-runtime/main/README.md> <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/SECURITY.md>

### Cherché, non trouvé

- Scaleway : aucun prix obtenu (la recherche dédiée a été refusée, budget de recherche partagé épuisé).
- Pages de prix officielles de Hetzner et d'OVHcloud : non consultées (hôtes bloqués par la politique réseau) ; tous les chiffres viennent de blogs et comparateurs tiers.
- PrivateAlps : aucun audit indépendant des promesses 'no logs / no KYC', entité juridique et ville du datacenter non confirmées, note moyenne des avis non récupérée. Le lien entre Powlisher et PrivateAlps n'a pas été vérifié.
- Tailscale : documentation officielle de Tailscale SSH et détail des ACL/grants par offre non lus (hôte bloqué) ; limites de Tailscale SSH par offre non établies.
- NetBird : tarifs du service cloud non trouvés.
- Termius : aucune source obtenue (prix, fonctions, licence) ; non vérifié.
- Prix de l'application Blink Shell sur l'App Store et licence de tmux : non vérifiés.
- Mac mini : aucun document Apple faisant autorité sur le fonctionnement sans écran, la connexion automatique face à FileVault ou l'usage d'un identifiant Apple séparé ; prix du matériel non recherché.
- Incident documenté portant précisément sur un agent ayant lu des OTP iMessage ou vidé un trousseau macOS : non trouvé (la recherche ciblée n'a pas pu être lancée).
- Documentation officielle du sandboxing de Claude Code (code.claude.com) et billet d'ingénierie d'Anthropic : non consultés (hôte bloqué) ; remplacés par le README du Sandbox Runtime, le changelog et le README des exemples de réglages.
- Guide 'secure deployment' de l'Agent SDK : la page redirige vers code.claude.com, non suivie car hôte bloqué.
- Coolify : dates de publication exactes des CVE et avis de sécurité GitHub non vérifiés à la source primaire ; présence dans le catalogue KEV de la CISA non établie.
- Dokploy et Dokku : historique de CVE 2026 non recherché ; prix d'une offre cloud Dokploy non recherchés.
- OWASP : intitulés officiels d'ASI03 à ASI06, ASI09 et ASI10 non lus sur genai.owasp.org (sources secondaires seulement).
- Billet 'lethal trifecta' de Simon Willison : non ouvert directement (hôte bloqué) ; contenu connu par le résumé de recherche.
- 1Password, Doppler, Infisical : pages de prix officielles non consultées ; limites de débit des comptes de service 1Password non trouvées ; appartenance d'Infisical Agent Vault au cœur MIT ou à la partie 'ee/' non vérifiée.
- Prix des abonnements Claude et prix par jeton des modèles : non relevés dans cette session.
- Preuve qu'une combinaison SSH + trousseau + OTP + navigation web autonome puisse être rendue sûre : aucune ; les sources éditeur (Anthropic, OpenClaw) recommandent au contraire de séparer ces accès.
- Note de méthode : 16 recherches web ont abouti ; une dizaine d'autres ont été refusées parce que le budget de recherche partagé entre agents était épuisé. Les faits marqués 'lu directement' viennent de raw.githubusercontent.com, registry.npmjs.org, pypi.org et platform.claude.com.

### Contradictions entre sources

- PrivateAlps, prix d'entrée du VPS Linux : 12,90 EUR/mois (page /en/services/linux-vps) contre 25 EUR/mois (page /fil du même site) contre 60 et 75 EUR/mois cités par un comparateur. VPS NVMe : 15 EUR/mois, 29 EUR/mois ou 45 EUR selon la page.
- Tailscale SSH : un guide dit qu'il est inclus dans toutes les offres, un autre que Personal le limite à 5 hôtes, un troisième que c'est Standard qui est limité à 5 hôtes ; la page de prix officielle (cache possiblement ancien) place 'Basic Tailscale SSH up to 5 hosts' dans la colonne Standard.
- Tailscale, offre gratuite : la page homelab officielle parle de 100 appareils, les guides de prix d'appareils utilisateur illimités ; d'anciennes pages annoncent 3 utilisateurs, les récentes 6 (refonte du 8 avril 2026 selon une source).
- OVHcloud VPS-1 : 4,49 EUR HT/mois sans engagement (comparateur relevé le 19 décembre 2026) contre 6,49 EUR HT/mois depuis le 1er avril 2026 (article sur les hausses) contre 3,81 EUR (relevé du 20 novembre 2026).
- Hetzner CPX22 : 19,49 EUR contre 19,99 EUR après juin 2026, et prix de départ de 7,99 EUR contre 5,99 EUR selon les blogs.
- OpenClaw, extensions malveillantes sur ClawHub : 341 (Koi Security), au moins 1 184 (Antiy CERT), 1 467 (Snyk). Instances exposées : 17 500+ (vulnérables à CVE-2026-25253), 40 214, 63 070 ou plus de 135 000 selon la source et la date.
- Statut de Computer Use : le README de la démo officielle dit encore 'Computer use is a beta feature', alors que la documentation de la plateforme le classe 'Available' sans en-tête bêta pour les modèles récents (computer_toolset_20260801) ; seules les versions antérieures de l'outil restent en bêta. Le README semble en retard.
- Mac mini et FileVault après un redémarrage imprévu : un guide affirme que la machine reste à l'écran FileVault et ne répond pas à SSH, un autre décrit un déverrouillage du disque par SSH. Probablement dépendant de la version de macOS, non vérifié.
- 1Password : Business à 7,99 USD contre 8,99 USD par utilisateur et par mois ; comptes de service inclus dans l'abonnement selon une source, 'Secrets Automation' facturé à part selon une autre.
- Coolify : la page d'avis PHP2Shell (extrait de recherche) donne des versions corrigées jusqu'à v4.4.7, alors que la version courante lue dans le changelog est v4.7.13 ; ce n'est pas contradictoire mais indique que l'avis date de plusieurs versions et que sa date exacte n'est pas établie.
- Résistance à l'injection de prompt : la doc OpenClaw cite des taux de réussite d'attaque de 0,5 à 1,3 % pour des modèles Claude dans un test de 2026, tout en citant plus de 80 % de réussite pour des attaquants humains adaptatifs ; Simon Willison juge qu'un filtre arrêtant 95 % des attaques est un échec. Les sources s'accordent sur le fait que le choix du modèle réduit le risque sans le supprimer.

## J. État de boby (lecture du dépôt)


### (1a) Orchestrateur 24/7 sur VPS (service permanent + planification) — present dans le code

**Constat.** Unite systemd `boby.service` (Restart=on-failure, After=tailscaled.service, NODE_ENV=production, secrets via `doppler run`) qui lance le backend Fastify, lequel n'ecoute que sur 127.0.0.1 (index.ts). Script de deploiement VPS avec sauvegarde SQLite, fast-forward, build isole, restart et controle de sante. Au demarrage : reconciliation des jobs et missions interrompus. Planificateur de routines (tick 60 s, expressions cron avec fuseau) a trois actions : `council_prompt` (question posee a plusieurs IA), `notify`, `assistant_prompt` (demande posee a un assistant personnel dans sa conversation), avec livraison Telegram et push, controle de budget et kill-switch. Daemon d'autonomie (toutes les 5 min) : scanners sante des connecteurs / motifs d'erreurs dans les logs / PR en echec, qui proposent des workflows en `pending_approval` et notifient sur Telegram.

**Manques.** Portes fermees par defaut dans le code : `routines.enabled` = OFF, `autonomy.daemon.enabled` = OFF. Les scanners du daemon sont orientes exploitation technique (sante, logs, PR) : aucun declencheur proactif de type vie personnelle (voyage, agenda, e-mail). Etat reel de la production non verifie (lecture seule du depot, aucune commande lancee sur le VPS).

**Fichiers lus.** `deploy/systemd/boby.service` ; `deploy/deploy-vps.sh` ; `src/server/index.ts` ; `src/server/app.ts` ; `src/server/routines/scheduler.ts` ; `src/server/routines/store.ts` ; `src/server/assistants/scheduled.ts` ; `src/server/autonomy/daemon.ts` ; `src/server/autonomy/scanners/health.ts` ; `src/server/autonomy/scanners/logs.ts` ; `src/server/autonomy/scanners/prs.ts`


### (1b) Memoire et contexte persistants — present dans le code

**Constat.** Memoire projet V1 : items types (decision, fact, preference, convention, risk, todo...) avec statuts draft/active/superseded/archived ; un item propose par une IA reste en `draft` jusqu'a validation humaine ; les items actifs sont prefixes au prompt systeme quand la conversation a un `project_id`. Memoire V2 (ON par defaut) : index de morceaux sur le code, les docs, le CDC, l'historique git et les messages termines, recherche FTS5 BM25 + bonus de recence et de priorite, filtrage par conversation/projet. Assistants personnels : nom, role, IA attitree et carnet de notes (8 000 caracteres) places en tete de consigne.

**Manques.** Aucune recherche vectorielle/embeddings (grep `embedding|vector|cosine` sans resultat dans memory/ et memory_v2/). La V1 n'injecte rien sans `project_id`. Le carnet d'assistant est tenu par l'utilisateur ; pas de profil personnel appris automatiquement trouve dans le code lu.

**Fichiers lus.** `src/server/memory/items.ts` ; `src/server/memory/inject.ts` ; `src/server/memory/context.ts` ; `src/server/memory_v2/indexer.ts` ; `src/server/memory_v2/retrieval.ts` ; `src/server/memory_v2/settings.ts` ; `src/server/assistants/store.ts`


### (1c) Delegation de taches a des agents — present dans le code

**Constat.** Plusieurs chemins de delegation : (a) `mission/` (« Confier un projet ») : un conducteur mene plan, construction, controles, relecture par une autre IA de preference d'une autre famille, corrections ; (b) `engine/run_engine.ts` : pipeline plan (council) -> execution (agent sur workspace reel) -> revue (council) -> livraison d'un patch a approuver ; (c) `agentic/loop.ts` : boucle outil plan/act/observe/correct, reprenable apres pause de confirmation ; (d) `executor.ts` : delegue un work order approuve aux CLI `claude`, `codex` ou `gemini` sur un dossier projet en allowlist, sans `--dangerously-skip-permissions` ; (e) `jobs/pipeline.ts` : file de jobs avec worktree git et approbations ; (f) routeur d'intention (`route_and_run.ts` + `brain_router.ts`) qui classe une demande en « answer » ou « act ».

**Manques.** La delegation est centree sur la production de code, de sites et de documents dans un espace isole. Aucun agent d'action generaliste (logistique, reservations, demarches) n'a ete trouve. Plusieurs modes sont derriere des reglages (`engine.enabled`, `agentic.loop.enabled`) dont la valeur en production n'a pas ete verifiee.

**Fichiers lus.** `src/server/mission/index.ts` ; `src/server/mission/conducteur.ts` ; `src/server/mission/roles.ts` ; `src/server/engine/run_engine.ts` ; `src/server/agentic/loop.ts` ; `src/server/executor.ts` ; `src/server/jobs/pipeline.ts` ; `src/server/router/route_and_run.ts` ; `src/server/council/brain_router.ts` ; `src/server/workflows/executor.ts`


### (2) Plusieurs IA disponibles (conseil multi-LLM) — present dans le code

**Constat.** Registre de connecteurs instancies : Claude (CLI `claude -p`, abonnement), Codex (CLI `codex exec`), Gemini (CLI), Kimi (CLI), OpenCode (CLI), DeepSeek (API), Grok (CLI officiel `grok -p` malgre l'identifiant `grok_api`), GLM (API), plus un connecteur Mock. Kill-switch par connecteur, cooldown, sonde d'inference reelle periodique avec sante persistee (TTL 15 min). Modules de conseil : debat, classification de consensus (unanime / majoritaire / individuel), tour anonymise (Chatham House), porte de consensus avec bulletins AGREE/DISAGREE de relecteurs Claude et Codex, profils d'experts, vote de confiance. Commande Telegram `/council`.

**Manques.** Mistral, Qwen, MiniMax, boby-local et Perplexity-chat sont presents en fichiers mais commentes dans le registre (retires du conseil). La disponibilite reelle de chaque IA depend des CLI et comptes installes sur la machine : non verifie ici.

**Fichiers lus.** `src/server/connectors/registry.ts` ; `src/server/connectors/claude-cli.ts` ; `src/server/connectors/codex-cli.ts` ; `src/server/connectors/gemini-cli.ts` ; `src/server/connectors/grok_api.ts` ; `src/server/connectors/kimi-cli.ts` ; `src/server/connectors/deepseek_api.ts` ; `src/server/connectors/glm_api.ts` ; `src/server/connectors/opencode-cli.ts` ; `src/server/council/debate_consensus.ts` ; `src/server/council/consensus_gate.ts` ; `src/server/connectors/periodic_probe.ts`


### (3a) Agent d'action : appels telephoniques reels sortants — absent

**Constat.** Aucun code de telephonie. Recherche insensible a la casse dans src/ et desktop/src de : twilio, vapi, retell, bland.ai, livekit, pipecat, bolna, telnyx, plivo, vonage, sip, PSTN, outbound call, phone call, « appel telephon », « telephonie » : aucune occurrence fonctionnelle. Seules traces : la carte marketplace `elevenlabs` (synthese vocale, `tools_preview: ["elevenlabs.text_to_speech"]`), l'entree `elevenlabs` du snapshot MCP (serveur communautaire stdio `npx -y elevenlabs-mcp`, outils tts/list_voices/clone_voice), et la valeur `telephone` dans l'enum des categories du catalogue d'outils.

**Manques.** Rien pour passer un appel : pas de fournisseur de numero, pas de SIP, pas d'agent vocal temps reel, pas d'outil declare dans le registre. La carte ElevenLabs n'a pas d'adaptateur (voir carte dediee) et ne concerne que la synthese vocale. Le transport stdio du snapshot MCP est refuse par le code (`transport=stdio desactive : execution hote interdite`). `docs/catalog/tools.json` contient 4 entrees, aucune en categorie `telephone`. Cote documentation, seule la decision m11 du plan d'attaque mentionne un « standard telephonique vocal livre en dernier, via un prestataire de telephonie choisi sur devis » : c'est un standard (accueil), pas des appels sortants autonomes, et rien n'est code.

**Fichiers lus.** `src/server/connectors_marketplace/catalog.ts` ; `src/server/mcp/marketplace/snapshot.ts` ; `src/server/tools_catalog/schema.ts` ; `docs/catalog/tools.json` ; `docs/PLAN_ATTAQUE_BOBY_2026-2027.md`


### (3b) Agent d'action : remplissage de formulaires web — partiel

**Constat.** Module `navigateur/` : Chrome sans fenetre pilote par CDP sur un tube (aucun port ouvert), profil jetable, expose a Claude et Codex comme serveur MCP « navigateur » via un socket Unix a jeton. Six outils : ouvrir_page, lire_page, capturer_page, cliquer, ecrire, page_precedente. Chaque requete passe par une garde d'adresse publique (anti-SSRF, relecture de l'IP reellement jointe). Un clic qui ressemble a un envoi/paiement/suppression cree une question dans « A valider » (2 minutes, silence = refus) ; les requetes POST sont coupees hors clic accepte. Limites : 40 actions et 5 captures par reponse. En parallele : adaptateur Playwright (navigate/click/type/screenshot/get_text, headless, allowlist par defaut github/wikipedia/stackoverflow) et adaptateur Browser Agent (Stagehand + Browserbase, un outil `browser.semantic_action`).

**Manques.** `navigateur.enabled` est OFF par defaut. Le pilote refuse d'ecrire dans tout champ mot de passe, carte, IBAN, token, OTP / one-time (`CHAMP_SECRET`), n'appuie pas sur Entree, interdit les telechargements, et utilise un profil jetable sans session connectee : les demarches du systeme cible qui exigent connexion, OTP ou donnees de paiement (check-in vol, formulaires d'arrivee authentifies) ne sont donc pas couvertes. Pas d'envoi de fichier trouve. Seuls Claude et Codex recoivent ce pont. Browser Agent : carte marketplace en `coming_soon`, paquet `@browserbasehq/stagehand` absent de package.json (import dynamique), liste noire codee en dur (chase.com, paypal.com, gmail.com). Playwright : allowlist tres etroite sauf variable `BOBY_PW_URL_ALLOWLIST`.

**Fichiers lus.** `src/server/navigateur/pilote.ts` ; `src/server/navigateur/pont.ts` ; `src/server/navigateur/outils.ts` ; `src/server/navigateur/mcp.ts` ; `src/server/navigateur/config.ts` ; `src/server/connectors/claude-cli.ts` ; `src/server/connectors/codex-cli.ts` ; `src/server/features/catalog.ts` ; `src/server/mcp/gateway/adapters/playwright.ts` ; `src/server/mcp/gateway/adapters/browser_agent.ts`


### (4) Pont vers d'autres machines par SSH (Mac) — absent

**Constat.** Le seul usage de SSH dans le code est `services/pod_runner.ts` : enveloppe `spawn("ssh", [alias, commande])` vers l'alias `runpod-boby` (pod GPU RunPod) pour l'entrainement et l'evaluation du modele local (`classroom_job.ts`). Ce n'est pas un pont d'agent vers un poste de travail. A l'inverse, la gateway interdit aux outils de toucher `.ssh/` et les cles privees (`safety.ts`).

**Manques.** Recherche de ssh, ssh2, node-ssh, sshpass, scp, rsync dans src/ et desktop/ : aucun module qui ouvre une session sur un MacBook ou un Mac mini, aucun inventaire de machines, aucun outil `ssh.exec` au registre. La doc d'infra mentionne seulement « Zellij + Tailscale SSH » pour l'acces CLI humain depuis iPad/mobile, pas un pont d'agent. A la place, le depot fournit une application Electron qui fait tourner boby directement sur le Mac (voir carte computer use).

**Fichiers lus.** `src/server/services/pod_runner.ts` ; `src/server/jobs/classroom_job.ts` ; `src/server/mcp/gateway/safety.ts` ; `docs/INFRA_ARCHITECTURE_v1.md`


### (5) Computer use sur macOS (controle du bureau, Xcode, iMessage/OTP, FaceTime, trousseau) — absent

**Constat.** Aucun controle du bureau. Ce qui existe cote Mac : une application Electron (`desktop/`) qui ouvre boby en ligne ou un serveur boby local, avec icone de barre des menus, badge « A valider » dans le Dock, notifications natives, raccourci global de saisie rapide, et un espace isole (VM Lima + daemon Docker rootless dedie). Le trousseau macOS n'est utilise que pour les secrets de boby lui-meme (jeton d'acces, cles VAPID) via `/usr/bin/security`.

**Manques.** Recherche de computer use, computer_20, osascript, applescript, cliclick, screencapture, AXUIElement, robotjs, nut-js, xdotool, pyautogui, imessage, facetime, xcodebuild dans src/ et desktop/src : aucune occurrence fonctionnelle. L'application ne demande que le micro (`askForMediaAccess("microphone")`, entitlement `audio-input`) : ni Accessibilite, ni enregistrement d'ecran, ni `desktopCapturer`, ni `sendInputEvent`. Aucune lecture de codes OTP dans Messages, aucun pilotage d'Xcode ou de FaceTime. Dans docs/, « computer_use » n'apparait que dans une spec de porte de consensus et une note de veille, pas comme fonctionnalite prevue.

**Fichiers lus.** `desktop/src/main.ts` ; `desktop/src/cage.ts` ; `desktop/entitlements.mac.plist` ; `desktop/README.md` ; `desktop/CAGE_MAC.md` ; `src/server/keychain.ts`


### (6) Reseau prive Tailscale et auto-hebergement — partiel

**Constat.** Auto-hebergement present : unite systemd durcie (ProtectSystem=strict, NoNewPrivileges), timer de sauvegarde, script de deploiement, LaunchAgent macOS, Docker rootless dedie pour l'execution isolee. Le code suppose Tailscale sans le piloter : le backend n'ecoute que sur la boucle locale ; `trustProxy` limite a la loopback parce que les deux entrees publiques (cloudflared pour myboby.org, tailscaled pour le Funnel) y terminent ; controle d'origine exact (toute origine supplementaire, Funnel compris, passe par `BOBY_EXTRA_ORIGINS`) ; Telegram en long-polling pour ne pas ouvrir de webhook public ; la garde SSRF bloque la plage CGNAT 100.64/10 ; la configuration d'egress des agents exclut volontairement le tailnet.

**Manques.** Aucun code n'installe, ne configure ni n'interroge Tailscale (pas d'appel au binaire `tailscale`, pas d'ACL, pas de MagicDNS gere). Coolify : aucune occurrence dans src/, deploy/, infra/, scripts/. Le deploiement est un service systemd nu, pas une plateforme d'hebergement. L'acces public documente passe par un tunnel Cloudflare (myboby.org), donc pas uniquement par reseau prive.

**Fichiers lus.** `deploy/systemd/boby.service` ; `deploy/systemd/README.md` ; `deploy/deploy-vps.sh` ; `src/server/app.ts` ; `src/server/telegram/poller.ts` ; `src/server/mcp/external/ssrf_guard.ts` ; `deploy/egress/boby-egress.conf` ; `scripts/launchd/com.hermes.api.plist` ; `scripts/backup.sh` ; `docs/RUNBOOK_DEPLOIEMENT_VPS.md`


### (7) Pilotage depuis iPhone (Telegram, push, interface mobile) — present dans le code

**Constat.** Bot Telegram en long-polling, actif seulement si `TELEGRAM_BOT_TOKEN` et une liste blanche `TELEGRAM_ALLOWED_CHAT_IDS` sont definis. Commandes : /start, /help, /status, /jobs, /budget, /council, /reset, /approvals, /routines, /resume <id>, /halt et /resume (kill-switch global). Boutons inline approve/reject/defer sur les approbations, reponses aux questions des agents. Texte libre classe en CHAT (reponse directe) ou TASK (job, ou Mode Projet si `engine.telegram.enabled`). Web Push (VAPID, bibliotheque `web-push`) : abonnement depuis l'interface, declencheurs metier dedoublonnes (approbation, confirmation, workflow, job). PWA installable (manifest `display: standalone`, service worker qui recoit les push et marque les approbations comme urgentes), barre d'onglets mobile avec `safe-area-inset-bottom`.

**Manques.** Pas d'application iOS native (aucun fichier .swift, .xcodeproj, Info.plist ni configuration Capacitor dans le depot). Le push sur iPhone passe par la PWA ajoutee a l'ecran d'accueil. Pas de message vocal Telegram traite (aucune occurrence de voice/audio dans telegram/types.ts et handlers.ts). `engine.telegram.enabled` est OFF par defaut. Le fonctionnement reel du bot (jeton, liste blanche) n'a pas ete verifie.

**Fichiers lus.** `src/server/telegram/index.ts` ; `src/server/telegram/poller.ts` ; `src/server/telegram/handlers.ts` ; `src/server/telegram/approvals.ts` ; `src/server/telegram/conversational.ts` ; `src/server/telegram/engine_bridge.ts` ; `src/server/jobs/telegram-bridge.ts` ; `src/server/push/notify.ts` ; `src/server/push/triggers.ts` ; `src/server/push/routes.ts` ; `src/web/components/PushNotificationsPanel.tsx` ; `src/web/public/sw.js` ; `src/web/public/manifest.webmanifest` ; `src/web/components/cockpit/MobileTabbar.tsx`


### (8) Interface vocale — partiel

**Constat.** Dictee uniquement : `dictation.ts` utilise l'API Web Speech du navigateur (`SpeechRecognition` / `webkitSpeechRecognition`), ecoute continue, langue fr-FR par defaut ; le texte reconnu rejoint le brouillon du champ de saisie, jamais le fil directement. En-tete Permissions-Policy `microphone=(self)` cote serveur ; l'application Mac demande l'acces au micro pour la meme dictee.

**Manques.** Pas de sortie vocale (aucune occurrence de speechSynthesis ni de synthese vocale branchee), pas de conversation voix-a-voix temps reel, pas de mot d'activation, pas de transcription cote serveur (aucun Whisper/STT), pas de message vocal Telegram. La dictee depend du moteur de reconnaissance du navigateur. La carte ElevenLabs (synthese vocale) n'a pas d'adaptateur.

**Fichiers lus.** `src/web/lib/dictation.ts` ; `src/web/components/Composer.tsx` ; `src/web/components/claude/ComposerV2.tsx` ; `src/server/app.ts` ; `desktop/src/main.ts` ; `desktop/entitlements.mac.plist` ; `docs/spec/004-composer-dictation.md`


### (9a) Validation humaine des actions a effet de bord — present dans le code

**Constat.** Confirmations humaines signees (HMAC-SHA256 des arguments, TTL 15 min, consommation unique non rejouable). Porte unique `tool_confirm_gate.ts` : exige une confirmation pour tout outil MCP externe, tout outil inconnu du registre, et tout outil portant `external_write`, `monetary` ou `irreversible`. Decisions normalisees en refus par defaut (`approval_decision.ts`). Approbations generiques avec boutons Telegram et file « A valider ». Questions des agents a l'humain (`ask_human`). Approbation du plan avant execution du moteur. Auto-approbation limitee aux workflows 100 % lecture a risque faible. Courtier d'effets (propositions signees, autorisation 15 min ; types d'effets : commentaire de PR GitHub, relance de CI, noop de test). Kill-switch global `autonomy.halt` (UI et Telegram, SIGKILL des runs en vol). Garde-fou gradue des runs (healthy -> steering -> constrained -> stopped) et plafonds de cout. L'executeur n'accepte que des work orders au statut `approved`.

**Manques.** Plusieurs portes sont OFF par defaut : `ask_human.enabled`, `engine.plan_approval.enabled` (valeur par defaut non lue ici), `broker.enabled`, `broker.required_for_external_writes`, `guard.hard_stop`. Le courtier ne connait que des effets GitHub : aucun type d'effet pour un appel, un envoi de formulaire ou un paiement. Le dossier `src/server/safety/` est verrouille (ASI01) et n'a ete que consulte par ses importeurs.

**Fichiers lus.** `src/server/mcp/gateway/human_confirm.ts` ; `src/server/mcp/gateway/tool_confirm_gate.ts` ; `src/server/mcp/gateway/tools_registry.ts` ; `src/server/approval_decision.ts` ; `src/server/telegram/approvals.ts` ; `src/server/questions/store.ts` ; `src/server/engine/plan_approval.ts` ; `src/server/workflows/auto_approve.ts` ; `src/server/broker/broker.ts` ; `src/server/broker/last_point.ts` ; `src/server/autonomy/halt.ts` ; `src/server/guard/run_guard.ts` ; `src/server/executor.ts`


### (9b) Niveaux d'autonomie (L0 a L3/L4) — partiel

**Constat.** Type `AutopilotLevel` = L0 (conseil seul) a L4 (merge auto si toutes les regles passent) et moteur de politique qui evalue un work order contre des regles (chemins sensibles, suppression, auth, taille du diff) pour rendre auto-approve / ask-human / refuse ; les regles `block-*` ne peuvent pas etre desactivees.

**Manques.** Le seul appel de production (`workorder_audit.ts`) fixe le niveau en dur a "L1" et est consultatif : le verdict est ecrit dans le journal d'audit sans jamais modifier la decision humaine, derriere `workorder.policy.enabled`. Aucun reglage de niveau par projet ou par utilisateur n'a ete trouve (recherche `autonomy_level|autonomyLevel|Staged Autonomy` dans src/ : rien d'autre). Ecart entre documents : le CDC (ligne 360) parle de 4 niveaux L0-L3 par defaut L1, le code definit 5 niveaux L0-L4. Les niveaux L0-L3 du CLAUDE.md sont une regle de conduite des agents de developpement, pas un mecanisme execute.

**Fichiers lus.** `src/server/policy/types.ts` ; `src/server/policy/engine.ts` ; `src/server/policy/workorder_audit.ts` ; `src/server/features/catalog.ts` ; `docs/CDC_BOBY.md`


### Cartes de connecteurs declarees sans adaptateur (dont elevenlabs) — documente seulement

**Constat.** Le catalogue `connectors_marketplace/catalog.ts` declare 40 cartes. Pour les cartes `api_key`, l'installation n'est possible que si l'identifiant figure dans `ADAPTER_ENV_VAR` (routes.ts : e2b_sandbox, higgsfield, tavily, perplexity) ; sinon la route renvoie « Ce connecteur n'est pas encore raccorde. Aucune cle ne sera demandee ni enregistree » et la carte est servie en statut `disabled`. Cartes `api_key` sans adaptateur d'apres le code : fly_io, railway, discord, sendgrid, notion, linear, trello, turso, airtable, fal, midjourney, elevenlabs, brave_search, exa, stripe, shopify, zapier (17). Cartes en `coming_soon` : gmail, jira, calendar, hubspot (oauth), browser_agent, inngest. Cartes MCP stdio refusees par le code : postgres, sqlite. Adaptateurs reellement instancies dans la gateway : tavily, web, filesystem, github et gmail (Composio), playwright, boby_local, perplexity, git, gh, npm, browser_agent, e2b_sandbox, ask_human, skills_local, broker, github_read. Integrations au statut `live` (client ecrit) : slack, telegram, pennylane ; au statut `wired` (identifiants et registre prets, client a ecrire) : stripe, shopify, notion, linear, gmail, supabase, aws, indy, sp_api.

**Manques.** ElevenLabs : carte de synthese vocale uniquement, sans adaptateur ni outil au registre ; l'entree MCP communautaire correspondante est en transport stdio, refuse. Le CDC (ligne 1103) annonce « 14 cartes api_key SANS adapter » mais en enumere 16, et le code en montre 17 aujourd'hui (railway en plus) : le chiffre du CDC est perime. `ADAPTER_ENV_VAR` de routes.ts contient encore `higgsfield: HIGGSFIELD_API_KEY` alors que la carte est passee en `mcp_url` et que gateway.ts indique qu'il n'y a plus d'adaptateur REST Higgsfield : entree apparemment orpheline (signalee, non modifiee). Les URL MCP de plusieurs cartes (gitlab, bitbucket, vercel, netlify) n'ont pas ete testees ici ; le CDC les dit « jamais teste live ».

**Fichiers lus.** `src/server/connectors_marketplace/catalog.ts` ; `src/server/connectors_marketplace/routes.ts` ; `src/server/connectors_marketplace/marketplace_status.ts` ; `src/server/mcp/gateway/gateway.ts` ; `src/server/mcp/gateway/bootstrap.ts` ; `src/server/integrations/catalog.ts` ; `src/server/mcp/marketplace/snapshot.ts` ; `src/server/mcp/marketplace/install.ts` ; `docs/CDC_BOBY.md`


### Notes

- Methode : lecture seule du checkout /home/user/council-chat (HEAD a9d8c1e, arbre propre avant et apres : `git status --short` vide). Aucun fichier ecrit ou modifie, aucun commit, aucun serveur ni test lance, aucun outil MCP appele. Les classements reposent sur l'ouverture des fichiers cites, pas sur leurs noms.
- Limite importante : « present dans le code » signifie que le code existe et est branche (imports et appels verifies), pas qu'il fonctionne en production. Aucune commande n'a ete executee sur le VPS ni sur le Mac attache : l'etat reel des services, des reglages et des comptes est non verifie.
- Beaucoup de capacites sont derriere des reglages fermes par defaut dans le code : `routines.enabled`, `autonomy.daemon.enabled`, `navigateur.enabled`, `engine.telegram.enabled`, `ask_human.enabled`, `broker.enabled`, `guard.hard_stop`. Ouverts par defaut : memoire V2 (`boby.memory.v2.enabled`), declencheurs push (`push.triggers.enabled`), garde-fou des runs (`guard.enabled`), routes MCP externes (`mcp.external.routes.enabled`).
- Synthese par rapport au systeme cible : les briques orchestration permanente, memoire, delegation, conseil multi-IA, pilotage mobile (Telegram + push + PWA) et validation humaine existent dans le code. Sont absents : appels telephoniques sortants, pont SSH vers des Mac, computer use sur macOS. Sont partiels : remplissage de formulaires (navigateur bride : ni mot de passe, ni OTP, ni carte, ni session connectee), interface vocale (dictee seule), Tailscale (suppose par le deploiement, non gere par le code ; pas de Coolify), niveaux d'autonomie (type L0-L4 defini mais niveau fige a L1 et consultatif).
- Point d'extension existant pour brancher un fournisseur externe sans ecrire d'adaptateur : les serveurs MCP distants ajoutes par l'utilisateur (`src/server/mcp/external/`, transport HTTP, decouverte OAuth avec PKCE, jeton au trousseau, garde SSRF). Tout outil MCP externe passe obligatoirement par une confirmation humaine (`toolRequiresHumanConfirm` renvoie vrai pour toute reference `mcp:`). Le transport stdio reste refuse. Je n'ai pas verifie qu'un fournisseur de telephonie donne expose un serveur MCP compatible.
- Code mort probable, signale et non touche : `src/server/mcp/gateway/adapter_registry.ts` n'est importe par aucun module de production (seule reference : une liste de chemins dans `src/server/broker/paths.test.ts`) ; son en-tete et celui de `adapters/playwright.ts` disent que l'adaptateur Playwright n'est pas branche, alors que `gateway.ts` l'instancie bien (`ADAPTERS.set("playwright", ...)`) : commentaires perimes.
- Ecarts de documentation releves : `docs/MOBILE_PUSH_SETUP.md` se declare lui-meme « document historique » ; le CDC compte 14 cartes sans adaptateur la ou le code en montre 17 ; le CDC parle de niveaux L0-L3 alors que `policy/types.ts` definit L0-L4.
- docs/CDC_BOBY.md (5 947 lignes) n'a pas ete lu en entier, conformement a la consigne : seulement des recherches ciblees (telephonie, voix, computer use, SSH, Tailscale, niveaux d'autonomie, cartes sans adaptateur). Une mention pertinente peut m'avoir echappe si elle utilise un vocabulaire different.

## K. Contre-vérification des affirmations clés

Cinq vérificateurs ont cherché à réfuter les affirmations qui portent le rapport, à partir de sources indépendantes de la première passe.


### Téléphonie et prix (T)

- **T1 — confirmé** (primaire (README lu directement sur raw.githubusercontent.com)) Note : Le README se presente comme "Official Voice Call plugin for OpenClaw", fournisseurs Twilio, Telnyx, Plivo (plus Mock pour le dev). L'outil voice_call expose l'action initiate_call (message, to?, mode?, brief?) ; l'exemple donne "to": "+15550005678", "mode": "conversation" et un brief (task, context, language, identity, approvals, successCriteria, voicemailMessage, maxDurationSeconds). Nuances : "to" est optionnel (repli sur toNumber de la config), le mode sortant par defaut est "notify" (il faut demander "conversation"), et "message" reste la premiere phrase dite mot pour mot, le brief guidant la suite. <https://raw.githubusercontent.com/openclaw/openclaw/main/extensions/voice-call/README.md>
- **T2 — confirmé** (primaire (SKILL.md lu directement sur raw.githubusercontent.com)) Note : Le skill "telephony" (auteur Nous Research, licence MIT) indique "place outbound AI calls through Bland.ai or Vapi" et "Bland/Vapi are better for live conversational AI calls because they handle the real-time telephony audio stack themselves". Phrase exacte sur le duplex : "Hermes STT/TTS alone is not being used here as a full duplex phone conversation engine; that would require a much heavier streaming/webhook integration". Le skill fait aussi des appels Twilio directs a sens unique (TwiML Say/Play) et ne repond pas aux appels entrants en temps reel. <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/optional-skills/productivity/telephony/SKILL.md>
- **T3 — confirmé** (primaire (README lu directement sur raw.githubusercontent.com)) Note : README : "Vapi hosts this server for you: URL: https://mcp.vapi.ai/mcp (Streamable HTTP)", en-tete Authorization: Bearer <cle API Vapi>. Table des outils : "create_call | Start an outbound call immediately or on a schedule". L'ancien point d'acces SSE (https://mcp.vapi.ai/sse) est marque deprecie. <https://raw.githubusercontent.com/VapiAI/mcp-server/main/README.md>
- **T4 — confirmé** (primaire (README et LICENSE lus directement sur raw.githubusercontent.com)) Note : LICENSE = "MIT License, Copyright (c) 2026 AgentLine". Le README liste l'outil MCP make_outbound_call ("Initiate an outbound phone call") et un pipeline integre "Built-in STT (Deepgram) + LLM (GPT-4o) + TTS (Cartesia)". Nuance : "integre" veut dire orchestre par AgentLine dans son propre processus, mais avec des services tiers et leurs cles (DEEPGRAM_API_KEY, CARTESIA_API_KEY, OPENAI_API_KEY) plus un operateur (SignalWire par defaut, Twilio, Plivo, Telnyx). C'est un serveur a auto-heberger (FastAPI), et le README parle d'un "real US phone number". <https://raw.githubusercontent.com/AgentLineHQ/AgentLine/main/README.md> <https://raw.githubusercontent.com/AgentLineHQ/AgentLine/main/LICENSE>
- **T5 — confirmé** (mixte : extrait de recherche pour le tarif (page vapi.ai/pricing), primaire pour la structure (docs Vapi lues sur GitHub)) Note : Le tarif de 0,05 $/min vient d'un extrait de recherche citant la page de prix de Vapi ("$0.05/min Vapi hosting fee"), que je n'ai pas pu lire directement (hote bloque). Les docs Vapi lues directement confirment la structure sans donner le montant : "you pay a per-minute hosting fee, plus the model, voice, transcriber, and telephony costs for each call" et "Provider costs are billed at each provider's listed price with no markup". Vapi parle de "hosting fee" et non de frais de plateforme. <https://vapi.ai/pricing> <https://raw.githubusercontent.com/VapiAI/docs/main/fern/billing/pricing-and-success-packages.mdx> <https://raw.githubusercontent.com/VapiAI/docs/main/fern/assistants/model-intelligence/understanding-cost.mdx>
- **T6 — confirmé** (extrait de recherche (blog et centre d'aide ElevenLabs cites par le moteur ; page de prix officielle non lue)) Note : Extraits : blog ElevenLabs "Every paid tier works out to $0.08 per platform minute" ; centre d'aide "LLM costs are passed through separately" ; telephonie facturee a part par l'operateur (numero Twilio importe ou trunk SIP). Reserve : la page elevenlabs.io/pricing/agents n'est pas apparue dans les resultats et n'a pas pu etre lue (hote bloque) ; le 0,08 $ vaut pour les offres payantes. <https://elevenlabs.io/blog/ai-voice-agent-pricing-guide> <https://elevenlabs.io/docs/help-center/product/eleven-agents/how-much-does-eleven-agents-cost> <https://elevenlabs.io/pricing/agents>
- **T7 — partiel** (extrait de recherche (pages retellai.com et comparatifs tiers cites par le moteur)). Correction : Retell AI facture a l'usage a partir de 0,07 $/min (fourchette citee 0,07 a 0,31 $/min, jusqu'a 0,44 $ sur une page "staged"). Le chiffre de 0,125 $/min tout compris n'a pas ete trouve chez l'editeur : il figure dans un tableau tiers (Quiq, configuration GPT 5.1, prompt <= 4000 tokens). Les exemples de Retell lui-meme donnent 0,13 $/min (0,055 infra voix + 0,04 LLM + 0,015 voix + 0,015 telephonie + 0,005 base de connaissances) et, dans son calculateur, 0,105 $/min ou 0,134 $/min selon le modele. Note : Deux recherches consacrees a ce point. La somme 0,055 + 0,04 + 0,015 + 0,015 = 0,125 $ est coherente avec les tarifs unitaires de Retell, mais aucune page Retell citee ne presente ce total comme exemple. <https://www.retellai.com/pricing-calculator> <https://www.retellai.com/learn/how-to-calculate-the-monthly-cost-of-running-an-ai-voice-agent> <https://quiq.com/blog/retell-ai-pricing/> <https://www.cloudtalk.io/blog/retell-ai-pricing/>
- **T8 — partiel** (extrait de recherche (page tarifs Twilio France citee par le moteur ; tarif USA corrobore seulement par la page de prix Vapi)). Correction : Les trois tarifs France sont confirmes par l'extrait de la page Twilio : 0,0187 $/min (tarif France de base, fixe), mobile 0,0404 $/min quand l'appel part d'une origine EEE, 0,1603 $/min sinon. Le tarif sortant USA de 0,014 $/min n'est corrobore qu'indirectement (la page de prix Vapi indique "$0.014 / min for Twilio Outbound") et n'a pas ete lu sur la page Twilio USA. Note : Rien ne contredit l'affirmation ; le verdict partiel tient au tarif USA non verifie a la source. L'origine est determinee par le numero appelant (caller ID). Une autre page Twilio France remontee par la recherche affiche des chiffres differents (0,0147 $ fixe, 0,1512 $ mobile), sans doute plus anciens : a relire sur la page en direct avant de budgeter. <https://www.twilio.com/en-us/voice/pricing/fr> <https://close.com/telephony-pricing/france> <https://twilio.com/en-us/blog/reduce-bill-with-origin-based-pricing-html> <https://vapi.ai/pricing>
- **T9 — partiel** (extrait de recherche (articles secondaires uniquement ; aucune page xAI lue)). Correction : Grok Bot (xAI) passe des appels telephoniques sortants, reserves aux abonnes americains eligibles (offre Premium a 30 $/mois et au-dessus selon les articles) appelant des numeros americains. Aucune annonce visant l'Europe n'a ete trouvee : les sources disent seulement que les utilisateurs hors Etats-Unis attendent un deploiement regional, sans calendrier publie. Note : La partie "Europe annoncee sans date" n'est pas etayee : "no timeline published" porte sur l'ensemble du hors-USA, pas sur une annonce europeenne. Toutes les sources sont secondaires (blogs, presse) ; la page d'aide xAI n'a pas ete trouvee. Un testeur rapporte que le bot exclurait aussi les Etats de Washington et de l'Illinois (declaration du bot, non confirmee). Une page docs.bland.ai/integrations/mcp/grok-bot apparait dans les resultats (non lue), ce qui suggere une voie non native via MCP. <https://aitoolranked.com/news/grok-bot-phone-calls-us-premium> <https://skipcall.io/en/blog/grok-bot-phone-calls> <https://econotimes.com/Grok-Adds-Approval-Based-Calling-for-Verified-U-S-Users-1783531> <https://teslanorth.com/2026/11/04/grok-bot-phone-calls-live/>
- **T10 — partiel** (extrait de recherche (billet Google Research et presse cites par le moteur ; non lus directement)). Correction : En novembre 2026 (annonce le 17 selon eWeek, billet Google Research date du 20), Google a lance Duplex dans les "Tasks" de l'application Gemini pour appeler des commerces a la place de l'utilisateur, limite aux commerces americains. Une fonction Gemini "Call for Me" etait deja signalee avant novembre (test anterieur ; un article date du 25/09/2026 figure dans les resultats), donc novembre correspond au lancement dans Tasks, pas forcement aux tout premiers appels passes par Gemini. Note : Le coeur de l'affirmation (lancement en novembre 2026, pile Duplex, commerces americains seulement) est etaye. Precisions de sources secondaires : reserve aux adultes americains avec compte Google personnel et appareil en anglais ; ne fonctionnerait pas en Indiana, Louisiane, Minnesota, Montana et Nebraska (une seule source) ; pas d'appels d'urgence ni de paiement ; les commerces peuvent refuser ces appels. <https://research.google/blog/how-google-duplex-evolved-to-also-call-businesses-for-you-in-gemini/> <https://www.eweek.com/news/google-duplex-gemini-business-calls/> <https://hothardware.com/news/google-gemini-call-businesses-wait-on-hold> <https://newskarnataka.com/technology/google-gemini-can-now-make-calls-for-you/25092026/>
- **T11 — confirmé** (mixte : primaire pour PlaceCall (README GitHub) et ClawCall (README du paquet npm) ; extrait de recherche pour CallForMe et DialMCP) Note : PlaceCall (lu directement) : "PlaceCall lets your agent call US businesses" et "US destinations only". ClawCall (README npm @clawcall/mcp lu directement) : "places real outbound phone calls in the US (+1 only)". DialMCP (extrait d'annuaire MCP) : "Phone Call MCP Server - US & Canada". CallForMe, callforme.tel (extrait) : appelle des commerces americains et canadiens. Aucune source ne mentionne une couverture au-dela. Attention a l'homonyme "Call For Me" (call-for-me.fly.dev), projet distinct limite aux numeros +1, international annonce comme prevu. <https://raw.githubusercontent.com/voygr-tech/placecall/main/README.md> <https://registry.npmjs.org/@clawcall%2Fmcp> <https://mcpservers.org/servers/dialmcp-com> <https://mcp.so/servers/calling-mcp>
- **T12 — confirmé** (primaire (README des deux depots et docs/INTEGRATION.md lus directement sur raw.githubusercontent.com)) Note : callbot : "an AI agent places and receives calls over the phone's cellular line" ; l'audio passe par la Continuite macOS ("Calls on Other Devices") et l'agent parle "through the BlackHole 16ch virtual device, which FaceTime uses as its microphone". facetime-bridge : la seule autorite est la variable FACETIME_BRIDGE_AUTHORIZED_CALLER_E164 (un seul numero E.164) ; "call opens only the authorized E.164 number" et le demon "only acts on calls matching one configured E.164 identity". Un appel sortant existe donc, mais uniquement vers ce numero unique ; aucun appel a un tiers arbitraire n'est documente. Reserve : seul kingbootoshi/facetime-bridge a ete lu, pas d'autres projets d'une eventuelle "famille". <https://raw.githubusercontent.com/sivelswhy/callbot/main/README.md> <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/README.md> <https://raw.githubusercontent.com/kingbootoshi/facetime-bridge/main/docs/INTEGRATION.md>

Faits nouveaux relevés :

- Budget : les 8 recherches web autorisees ont ete consommees (Vapi, ElevenLabs, Retell x2, Twilio, Grok Bot, Gemini/Duplex, CallForMe/DialMCP). Les hotes vapi.ai, elevenlabs.io, retellai.com, twilio.com, x.ai et research.google n'ont pas ete lus directement : tous les prix reposent sur des extraits de recherche.
- OpenClaw voice-call : le README documente aussi steer_call (guider ou faire dire une phrase en cours d'appel), un compte rendu avec transcription, la detection de repondeur (Twilio seulement) et les regions Twilio hors USA (ie1, au1). L'exemple de brief utilise un plafond en EUR, donc rien dans le README ne limite la destination aux USA.
- Hermes telephony : regle obligatoire "Always confirm before placing a call or sending a text" ; le skill avertit que les comptes d'essai Twilio et les regles regionales peuvent restreindre les numeros joignables.
- Vapi MCP : create_phone_number ne fournit qu'un numero americain gere par Vapi, et pour les appels entrants. Docs Vapi : les fournisseurs (STT, LLM, voix, telephonie) sont factures au prix catalogue sans marge.
- AgentLine est a auto-heberger (FastAPI, Postgres, Redis) ; operateurs SignalWire (defaut), Twilio, Plivo, Telnyx avec routage par pays (exemple du README : US=twilio|signalwire, GB=plivo) ; moteurs voix alternatifs LiveKit ou Pipecat.
- PlaceCall accepte 13 codes de langue dont fr, mais uniquement vers des destinations americaines ; 10 credits par appel abouti ; chaque appel annonce par defaut pour qui il appelle et que la ligne est enregistree ; serveur MCP a https://api.voygr.tech/mcp.
- ClawCall : paquet npm @clawcall/mcp en version 0.1.0 publiee le 2026-06-07 ; la premiere phrase de l'agent est une annonce d'enregistrement codee en dur cote serveur.
- callbot : licence Apache 2.0, derive de icoainc/phonebt, entierement local (Ollama qwen3:8b, whisper.cpp, synthese macOS), sans cle API, interface et agent en anglais ou francais, macOS 14.2+, statut beta. Il ne depend d'aucun operateur ni d'aucune restriction de pays puisqu'il utilise la ligne de l'iPhone.
- facetime-bridge : licence MIT, aucun fournisseur d'IA inclus (pont audio gRPC 24 kHz), FaceTime Audio ; BlackHole 2ch sert de micro et 16ch de sortie, soit l'inverse de callbot.
- Retell, tarifs unitaires cites : 0,055 $/min d'infrastructure voix, 0,015 $/min voix de la plateforme, 0,015 $/min telephonie sur numero americain Retell, rien de facture par Retell si l'on apporte son propre operateur en SIP ; la duree entiere de l'appel connecte est facturee, silences et attente compris.
- Grok Bot : appels sortants seulement, pas d'appels entrants ni de 911, selon les articles ; offre Premium a 30 $/mois minimum.
- DialMCP appelle depuis le numero verifie de l'utilisateur (point d'acces https://mcp.dialmcp.com/mcp) ; CallForMe est un serveur MCP distant avec OAuth (https://callforme.tel/mcp).

### Cadre légal (L)

- **L1 — partiel** (extrait de recherche (fiche pratique Arcep + Next.ink), non lu directement). Correction : Le plan national de numerotation (decision Arcep 2022-1583) interdit d'utiliser les numeros mobiles 06/07 pour les appels et messages emis par des systemes automatises, sauf exceptions prevues par le plan. Cette interdiction n'est pas propre aux 06/07 : la fiche Arcep vise aussi les 01-05 et 09 ordinaires ; seuls les numeros polyvalents verifies (NPV) et des tranches dediees (ex. 09 48, 09 49, 01 62, 02 70) restent utilisables par des automates. La seconde moitie de l'affirmation (numero mobile non presentable depuis un acces fixe a internet) n'a ete retrouvee dans aucune source. Note : Premiere moitie confirmee par deux extraits : fiche Arcep ("L'utilisation des numeros en 01-05, 06-07 et 09 pour des appels et messages emis par des systemes automatises d'appels et d'envois de messages est interdite, sauf exceptions decrites dans le plan") et Next.ink (automates "emettant plus d'appels ou de messages qu'ils n'en recoivent" interdits d'utiliser des 06-07 comme identifiant d'appelant). Deux recherches (dont une etendue citant explicitement "acces fixe a l'internet") n'ont rien remonte sur la restriction liee a l'acces fixe : ce point reste non verifie, ni confirme ni contredit. Le PDF de la decision (arcep.fr) n'a pas pu etre lu (hote bloque). <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html> <https://next.ink/1636/larcep-modernise-plan-numerotation-06-et-07-reservees-aux-communications-personnelles/> <https://www.arcep.fr/uploads/tx_gsavis/22-1583.pdf> <https://www.legifrance.gouv.fr/jorf/article_jo/JORFARTI000046830295>
- **L2 — confirmé** (extrait de recherche (fiche pratique Arcep renvoyant au point 7.1.3 du plan), non lu directement) Note : L'extrait remonte par la recherche etendue cite : les appels passes "individuellement, sans parallelisation possible et sur la commande explicite d'un humain pour chaque appel" ne sont pas consideres comme relevant d'un systeme automatise (reference : point 7.1.3 du plan, selon la fiche Arcep). Les mots "possible" et "d'un humain pour chaque appel" ne figuraient pas dans ma requete, ce qui indique une citation de source et non un echo. Nuance de formulation : "sans parallelisation possible" (le systeme ne doit pas pouvoir paralleliser), plus strict que "sans parallelisation". Texte integral de la decision non lu (hote bloque) : confirmation de niveau extrait seulement. <https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/plan-numerotation-professionnels.html> <https://www.arcep.fr/uploads/tx_gsavis/22-1583.pdf> <https://www.legifrance.gouv.fr/jorf/article_jo/JORFARTI000046830295>
- **L3 — partiel** (extrait de recherche (communiques Arcep du 2 dec. 2025 et du 29 janv. 2026), non lu directement). Correction : Depuis le 1er janvier 2026, les operateurs doivent masquer (affichage "numero masque") tout numero mobile francais non authentifie presente sur un appel provenant de l'etranger ; l'appel n'est pas coupe. Pour les autres numeros, les extraits indiquent seulement que la regle generale impose d'interrompre les appels a niveau d'authentification insuffisant, les numeros mobiles relevant d'un regime particulier : la coupure des appels internationaux presentant un numero fixe francais est coherente avec cela mais n'a pas ete lue explicitement, ni sa date d'effet. Exception : Saint-Martin, application reportee au 1er janvier 2028. Note : Moitie "mobile masque" confirmee par extrait ("Le 1er janvier 2026 est entree en vigueur la decision de l'Arcep demandant aux operateurs de masquer tout numero mobile francais qui n'a pas pu etre authentifie lors d'appels provenant de l'etranger"). Moitie "fixe coupe" seulement inferee de la regle generale d'interruption ; aucun extrait ne dit textuellement "appel international + numero fixe francais non authentifie = coupe" ni ne date cette regle. Effets de bord signales : question parlementaire sur des expatries qui peinent a joindre administrations et banques ; enquete administrative Arcep ouverte le 29 janvier 2026 a l'egard de tous les operateurs. <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/plan-de-numerotation-021225.html> <https://www.arcep.fr/actualites/actualites-et-communiques/detail/n/protection-des-consommateurs-290126.html> <https://questions.assemblee-nationale.fr/dyn/17/questions/QANR5L17QE14601.pdf> <https://www.arcep.fr/mes-demarches-et-services/acteurs-regules/operateurs-telecoms/fiches-pratiques/authentification-numeros-telephone-fixe-ou-mobile-que-faire-en-tant-que-operateur-telephonique.html>
- **L4 — confirmé** (extrait de recherche (analyses de cabinets : Ropes & Gray, Lewis Silkin, Goodwin, Cuatrecasas) ; texte du JOUE non lu) Note : Les extraits concordent : le Digital Omnibus IA est le reglement (UE) 2026/1744, publie au JOUE le 24 juillet 2026, en vigueur le 27 juillet 2026. Ropes & Gray : les articles 50(1), 50(3) et 50(4) ne sont pas touches et restent sur leur calendrier initial. Lewis Silkin : l'obligation d'informer qu'on interagit avec un systeme d'IA s'applique a partir du 2 aout 2026. Goodwin titre "Not Delayed, Not Deferred". Seul report dans l'article 50 : le 50(2) (marquage des contenus), avec un delai jusqu'au 2 decembre 2026 pour les systemes deja sur le marche avant le 2 aout 2026. Aucune source contradictoire trouvee ; une page Taylor Wessing evoquant le 2 fevrier 2027 pour le 50(2) semble refleter la proposition initiale, pas le texte adopte. Sources secondaires uniquement. <https://www.ropesgray.com/en/insights/viewpoints/2026/08/102nfqm/you-talkin-to-me-operationalising-the-eu-ai-acts-transparency-obligations> <https://www.lewissilkin.com/insights/2026/07/27/the-digital-omnibus-on-ai-enters-into-force-today-102nedo> <https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force> <https://www.cuatrecasas.com/en/global/intellectual-property/art/digital-omnibus-ai-has-been-published>
- **L5 — confirmé** (extrait de recherche (pages FCC + analyses Orrick, Wiley, Mintz, Cooley, WSGR) ; decision non lue directement) Note : Extraits concordants : decision declaratoire FCC 24-17 adoptee le 8 fevrier 2024 ; l'interdiction du TCPA d'utiliser une "artificial or prerecorded voice" sans consentement prealable expres couvre les technologies d'IA qui generent des voix humaines. Pas d'interdiction generale : Orrick ("Did the FCC Really Ban AI-Generated Voice Calls? No... But Restrictions Apply"), Wiley (le communique parle d'appels "illegal" mais la decision ne va pas jusque-la). Precision : consentement expres ecrit exige pour les appels marketing vers lignes residentielles ou mobiles. Non verifie : une eventuelle modification ou contestation de la decision depuis 2024. <https://docs.fcc.gov/public/attachments/FCC-24-17A4.pdf> <https://www.orrick.com/insights/2024/02/Did-the-FCC-Really-Ban-AI-Generated-Voice-Calls-No-But-Restrictions-Apply> <https://wiley.law/alert-FCC-Extends-Regulatory-Reach-Over-AI-Announces-TCPA-Restrictions-Cover-AI-Generated-Voices-in-Outbound-Calls> <https://wsgr.com/en/insights/fcc-rules-ai-generated-voices-are-artificial-under-the-tcpa.html>
- **L6 — partiel** (extrait de recherche (presse specialisee : Search Engine Journal, One Mile at a Time, Skift, BetaNews) ; conditions de united.com non lues). Correction : Depuis la mise a jour du 11 novembre 2026, les conditions d'utilisation de United prevoient qu'aucun "Automated Agent" (assistants IA, bots, scrapers, extensions de navigateur, fonctions agentiques integrees aux navigateurs) ne peut acceder a united.com ni a l'application mobile, ni les utiliser, sans autorisation ecrite prealable de United, a l'exception de l'indexation des pages publiques par les moteurs de recherche. En parallele, le contrat de transport range parmi les pratiques interdites l'usage d'agents IA pour emettre, modifier ou gerer un billet. Note : Date, support (conditions du site et de l'app) et exigence d'autorisation ecrite prealable confirmes par plusieurs medias. Deux ecarts avec l'affirmation : (1) "tout agent" est trop absolu, l'indexation par les moteurs de recherche reste permise ; (2) l'interdiction a deux supports distincts (conditions du site + Contract of Carriage). Divergences entre sources a signaler : l'une dit que les conditions du site ne nomment pas explicitement les "AI agents" (le terme defini est "Automated Agent", 19 occurrences contre 0 en octobre), une autre que la consultation d'horaires et de prix resterait toleree, l'achat devant etre finalise par un humain. Les agences de voyage ne peuvent pas employer d'agents IA tiers pour United. <https://searchenginejournal.com/united-ai-agents-permission-search-indexing/597418> <https://onemileatatime.com/news/united-airlines-bans-ai-agents-protect-customers/> <https://betanews.com/article/united-airlines-bans-ai-agents-booking-tickets/> <https://www.businesstraveller.com/news/united-airlines-bans-ai-agents-flight-bookings/>
- **L7 — partiel** (extrait de recherche (page ASFC/CBSA "Advance Declaration" + guides tiers), non lu directement). Correction : ArriveCAN est facultatif pour tous les voyageurs depuis le 1er octobre 2022 ; la Declaration faite a l'avance est une fonction optionnelle d'ArriveCAN (declaration douaniere et d'immigration soumise jusqu'a 72 h avant l'arrivee, dans les aeroports participants). Elle ne remplace pas le passage a la borne ou a la porte electronique, ou la declaration peut encore etre modifiee ; la formulation "doit etre confirmee par le voyageur" n'a pas ete retrouvee telle quelle. L'obligation de declarer a l'entree subsiste, avec ou sans l'application. Note : Caractere facultatif depuis le 1er octobre 2022 : confirme par extraits de guides tiers. Caractere optionnel de la Declaration faite a l'avance : confirme par l'extrait de la page de l'ASFC. Etape borne/porte electronique : les extraits disent seulement que la fonction "does not replace the airport kiosk or eGate entirely" et qu'on peut y modifier sa declaration ; l'obligation de confirmation n'est pas attestee mot pour mot. Un guide cite dix aeroports participants (liste a verifier sur le site de l'ASFC). <https://www.cbsa-asfc.gc.ca/multimedia/declaration/menu-eng.html> <https://arrive-canada.ca/> <https://www.mycanadalimo.com/arrivecan/> <https://border.truenorthtaxes.ca/advance-cbsa-declaration-arrivecan/>
- **L8 — non vérifiable** (aucune source obtenue) Note : Tente : une recherche etendue combinant ce point avec L7 et L10 ; le moteur n'a traite que la partie ArriveCAN et indique explicitement "TravelDoc from ICTS Europe Systems: not searched". Budget de 8 recherches epuise, non relance. Aucun des hotes en lecture directe autorises (raw.githubusercontent.com, pypi.org, registry.npmjs.org, platform.claude.com) ne porte cette information. Ni confirme ni contredit dans cette session.
- **L9 — non vérifiable** (extrait de recherche (aucun ne rapporte l'incident decrit)) Note : Une recherche ciblee (Pickle, hotel, Japon, second appel, excuses de Daniel Park, octobre 2026) n'a remonte aucun article decrivant cet incident : ni le Japon, ni l'hotel, ni le second appel sans presentation comme IA, ni des excuses publiques d'un PDG nomme Daniel Park. Elements voisins trouves : Asia Economy (9 nov. 2026) rapporte qu'un utilisateur a decouvert que Pickle avait appele plusieurs restaurants proches sans permission ("acted on my own judgment") ; le Korea Herald indique que la voix generee par Pickle s'identifie automatiquement comme IA (ce qui cadre mal avec l'affirmation, sans la contredire formellement) et cite un dirigeant nomme Park sans le qualifier de PDG ni mentionner d'excuses. Un resultat japonais (Impress Internet Watch) et un billet coreen figuraient dans la liste mais n'ont pas pu etre lus (hotes bloques). A traiter comme non etabli tant qu'une source primaire n'est pas lue. <https://view.asiae.co.kr/en/article/2026110909414917294> <https://www.koreaherald.com/article/10958329> <https://internet.watch.impress.co.jp/docs/yajiuma/2160355.html> <https://brunch.co.kr/@ainote/269>
- **L10 — non vérifiable** (aucune source obtenue) Note : Tente : (1) la recherche etendue combinee, qui indique "ElevenLabs and OpenAI AI-disclosure terms: not searched" ; (2) lectures directes sur raw.githubusercontent.com : elevenlabs/elevenlabs-docs (README et chemins devines, branches main et master : HTTP 404), openai/openai-cookbook (notebook TTS : 404), openai/openai-fm README (lu : aucune mention d'une obligation de divulgation). Budget de recherche epuise, non relance. Les conditions d'ElevenLabs et les politiques d'usage d'OpenAI sont sur des hotes bloques. Ni confirme ni contredit dans cette session. <https://raw.githubusercontent.com/openai/openai-fm/main/README.md>

Faits nouveaux relevés :

- Arcep : l'interdiction d'usage par des systemes automatises ne vise pas que les 06/07 mais aussi les 01-05 et 09 ordinaires (fiche pratique Arcep, extrait) ; les automates doivent utiliser des numeros polyvalents verifies (NPV) ou des tranches dediees (ex. 09 48, 09 49, 01 62, 02 70 selon Que Choisir).
- Arcep : l'exception 'appel individuel' est rattachee au point 7.1.3 du plan de numerotation et sa formulation est 'sans parallelisation possible' (extrait de la fiche Arcep).
- Arcep : la decision 2022-1583 caracterise les systemes vises comme emettant en grand nombre, vers de nombreux destinataires, et bien plus d'appels/messages qu'ils n'en recoivent (extrait). Des seuils chiffres (5 numeros sur 30 jours ; 20 % des appels recus) figuraient dans le projet soumis a consultation, non verifies dans le texte final.
- Un recours devant le Conseil d'Etat (decision n 489787 du 6 juin 2024) visait a exclure sondages et enquetes de l'interdiction ; issue non verifiee dans cette session.
- Demarchage telephonique en France : le nouveau regime imposant le consentement prealable du consommateur s'applique depuis le 11 aout 2026 (pages DGCCRF datees du 20 juillet 2026, extrait).
- Masquage des numeros mobiles non authentifies sur appels de l'etranger : application reportee au 1er janvier 2028 a Saint-Martin ; fin 2025, plus de 80 % des appels emis par des Francais a l'etranger etaient deja authentifies ; l'Arcep a ouvert le 29 janvier 2026 une enquete administrative visant tous les operateurs.
- AI Act : le reglement (UE) 2026/1744 a ete publie au JOUE le 24 juillet 2026 et est entre en vigueur le 27 juillet 2026 ; le seul amenagement de l'article 50 concerne le 50(2), avec un delai jusqu'au 2 decembre 2026 pour les systemes deja sur le marche avant le 2 aout 2026 (delai echu a la date du jour).
- United Airlines : outre les conditions du site, le Contract of Carriage classe l'usage d'agents IA pour emettre, modifier ou gerer un billet parmi les pratiques interdites ; les agences ne peuvent pas utiliser d'agents IA tiers pour United. Le terme defini est 'Automated Agent' ; l'indexation par les moteurs de recherche reste autorisee.
- Delta publie une page 'AI Terms of Service' (delta.com/us/en/legal/ai-terms-of-use), apparue dans les resultats ; contenu non lu.
- Pickle : Asia Economy (9 nov. 2026) rapporte des appels passes a des restaurants sans permission de l'utilisateur ; le Korea Herald indique que la voix de Pickle s'identifie automatiquement comme IA.
- FCC 24-17 : adoptee le 8 fevrier 2024 ; consentement expres ecrit requis pour les appels marketing a voix IA vers lignes residentielles ou mobiles.
- Canada : la Declaration faite a l'avance peut etre soumise jusqu'a 72 h avant l'arrivee et n'est proposee que dans les aeroports participants.
- Limite de methode : les 8 recherches du budget ont ete consommees ; aucune source primaire n'a pu etre lue directement (hotes bloques), donc tous les verdicts 'confirme' reposent sur des extraits de recherche.

### Computer use et navigateur (C)

- **C1 — confirmé** (primaire (page platform.claude.com lue directement en .md)) Note : La page dit : entree tools {"type": "computer_toolset_20260801"}, "The request needs no beta header" ; "Declaring computer_toolset_20260801 with its default members adds about 4,500 input tokens to a request: about 4,590 on Claude Sonnet 5 and about 4,520 on the other supported models" ; "Computer use is a client-side tool". Nuances lues sur la meme page : desactiver zoom retire environ 410 tokens ; chaque capture ajoute environ 1 000 a 1 800 tokens d'entree ; les anciennes versions computer_20251124 / computer_20250124 exigent toujours un en-tete beta, et Opus 4.7, Opus 4.6, Sonnet 4.6 et Opus 4.5 ne supportent que computer_20251124 ; la classe toolset des SDK Python/TypeScript est elle-meme "in beta" ; non disponible dans Claude Managed Agents. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>
- **C2 — partiel** (primaire (page platform.claude.com lue directement en .md)). Correction : Opus 5.5 : 4 $ entree / 20 $ sortie par MTok (exact). Sonnet 5.5 : 2 $ / 10 $ (exact). Haiku 5.5 : 0,10 $ / 0,50 $ uniquement pour les requetes dont le prompt fait au plus 100 000 tokens ; au-dela, 0,50 $ / 2,50 $ par MTok. Note : Le tableau distingue deux lignes pour Haiku 5.5 ("for prompts up to 100,000 tokens" et "for prompts over 100,000 tokens"). La section Long context pricing precise que la longueur du prompt compte tous les tokens d'entree, lectures et ecritures de cache comprises, et que chaque requete est tarifee isolement. Les prix Opus 5.5 et Sonnet 5.5 sont confirmes tels quels. <https://platform.claude.com/docs/en/about-claude/pricing>
- **C3 — confirmé** (primaire (page platform.claude.com lue directement en .md)) Note : Section Security considerations, quatre precautions : (1) "dedicated virtual machine or container with minimal privileges", (2) eviter l'acces aux donnees sensibles "such as account login information", (3) "Limiting internet access to an allowlist of domains", (4) "Asking a human to confirm decisions that might result in meaningful real-world consequences and any tasks requiring affirmative consent, such as accepting cookies, completing financial transactions, or agreeing to terms of service". Nuances : la doc les presente comme des precautions a envisager ("consider taking precautions such as"), pas comme des obligations ; plus bas, elle admet qu'on puisse fournir des identifiants dans des balises XML si une connexion est necessaire, en avertissant du risque accru d'injection de prompt. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool>
- **C4 — confirmé** (extrait de recherche (doc officielle code.claude.com, non lue directement car hote bloque) + CHANGELOG de anthropics/claude-code lu directement pour corroboration partielle) Note : Extraits de recherche : la doc CLI dit disponible sur macOS uniquement (pas Linux ni Windows ; sous Windows, passer par l'application de bureau), session interactive requise (indisponible avec -p), et niveaux fixes par categorie d'application : "view only for browsers and trading platforms, click only for terminals and IDEs, and full access for most other apps". Precisions : view-only signifie visible dans les captures sans interaction, et couvre aussi les plateformes de trading ; click-only signifie clic et defilement sans saisie ni raccourcis clavier. Le CHANGELOG lu directement mentionne computer use uniquement pour macOS cote CLI et "some apps are view only", sans detailler les categories. Les mentions de plan (Pro/Max, apercu de recherche, v2.1.85+) viennent d'un extrait et n'ont pas ete relues sur la page. <https://code.claude.com/docs/en/computer-use> <https://code.claude.com/docs/en/desktop> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **C5 — confirmé** (primaire (README.md et server.ts lus directement sur raw.githubusercontent.com)) Note : README : "Reads ~/Library/Messages/chat.db directly for history, search, and new-message detection" ; etape 1 "Grant Full Disk Access" (sans cela le serveur sort avec "authorization denied") ; IMESSAGE_ALLOW_SMS vaut false par defaut, "Off by default because SMS sender IDs are spoofable". server.ts confirme : ALLOW_SMS = process.env.IMESSAGE_ALLOW_SMS === 'true' et base ouverte avec readonly: true. Nuance : le README indique qu'une invite macOS peut suffire au premier acces, l'ajout manuel dans Acces complet au disque etant le repli. <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/server.ts>
- **C6 — confirmé** (primaire (README.md, docs/watch.md et docs/permissions.md lus directement)) Note : README : "Read commands open the database in SQLite read-only mode. watch follows database and WAL filesystem events, with a polling fallback". Nuances : l'outil n'est pas en lecture seule dans son ensemble, il envoie aussi des messages via l'automatisation de Messages.app (imsg send) ; il exige l'Acces complet au disque pour le processus parent ; les badges du README pointent vers openclaw/imsg, ce qui suggere que le depot vit desormais sous cette organisation (l'URL steipete/imsg repond toujours 200). <https://raw.githubusercontent.com/steipete/imsg/main/README.md> <https://raw.githubusercontent.com/steipete/imsg/main/docs/watch.md> <https://raw.githubusercontent.com/steipete/imsg/main/docs/permissions.md>
- **C7 — confirmé** (primaire (README.md, CHANGELOG.md et registre npm lus directement)) Note : CHANGELOG 2.7.1 : "Renamed the project from XcodeBuildMCP to MobileBuildMCP" (paquet npm, binaires mobilebuildmcp et mobilebuildmcp-doctor, formule Homebrew, variables MOBILEBUILDMCP_*, dossier .mobilebuildmcp/). Registre npm : mobilebuildmcp, latest 2.7.1 publie le 2026-09-23, depot getsentry/MobileBuildMCP, licence MIT. Nuances : l'ancien paquet xcodebuildmcp reste en 2.7.0 (2026-07-23) et n'est pas marque deprecated sur npm ; le tap Homebrew garde l'ancien nom (brew tap getsentry/xcodebuildmcp puis brew install mobilebuildmcp) ; le domaine xcodebuildmcp.com est retire. <https://raw.githubusercontent.com/getsentry/MobileBuildMCP/main/CHANGELOG.md> <https://raw.githubusercontent.com/getsentry/XcodeBuildMCP/main/README.md> <https://registry.npmjs.org/mobilebuildmcp> <https://registry.npmjs.org/xcodebuildmcp>
- **C8 — partiel** (extrait de recherche (doc developers.openai.com et presse, non lues directement car hotes bloques)). Correction : L'application Codex d'OpenAI (la doc parle de "Codex app" ; rien de lu ne la designe comme "l'application ChatGPT de bureau") fait du computer use en arriere-plan sur macOS et propose une option "Locked use" (Reglages > Computer Use), a activer explicitement, qui laisse Codex agir apres verrouillage du Mac. Note : Coeur de l'affirmation confirme par extraits : "On macOS, Computer Use can work in the background while you use other apps" et option Locked use, disponible depuis mai 2026, macOS uniquement, qui installe un plug-in d'autorisation Apple et n'est pas un deverrouillage a distance general. Limites citees : Codex ne peut pas automatiser les terminaux, les invites administrateur ni lui-meme. Disponibilite regionale contradictoire : la doc exclut encore l'EEE, le Royaume-Uni et la Suisse "at launch", alors que des annonces de juin 2026 disent la fonction etendue a ces regions ; non tranche. La parenthese "application ChatGPT de bureau" n'a pas ete verifiee. <https://developers.openai.com/codex/app/computer-use> <https://www.macrumors.com/2026/05/22/codex-use-mac-apps-when-locked/> <https://community.openai.com/t/now-in-europe-computer-use-the-codex-chrome-extension-personalized-memory-and-chronicle/1383925>
- **C9 — confirmé** (primaire (registre npm, README.md et LICENSE lus directement)) Note : Registre npm : licence Apache-2.0, latest 0.0.88 publie le 2026-12-17 (0.0.87 le 2026-12-10). Fichier LICENSE : Apache License Version 2.0. README, section Security : "Playwright MCP is **not** a security boundary." (le mot not est en gras dans l'original). Le README ajoute que --allowed-origins et --blocked-origins "does not serve as a security boundary". <https://registry.npmjs.org/@playwright%2Fmcp> <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/README.md> <https://raw.githubusercontent.com/microsoft/playwright-mcp/main/LICENSE>
- **C10 — confirmé** (primaire (README.md et SKILL.md des deux depots lus directement)) Note : checkin-pilot : "Status: early (v0.1)" ; README : "stops and asks you on captchas, 2FA, identity checks and passport forms" ; SKILL.md : "If you are stopped (captcha, 2FA, document form, payment, ...)" puis signalement a l'utilisateur. Nuance sur les paiements : la regle est "Never pay for anything", les options payantes sont refusees d'office et la main n'est rendue que si un paiement bloque. La branche par defaut est master (main renvoie 404). airplane-checkin-skill : "Hermes skill" (auteur "Bee + Hermes Agent"), tableau Support model avec ANA seul en "Verified adapter", toutes les autres compagnies en "Guided browser". <https://raw.githubusercontent.com/JskifterJ/checkin-pilot/master/README.md> <https://raw.githubusercontent.com/JskifterJ/checkin-pilot/master/skills/checkin-pilot/SKILL.md> <https://raw.githubusercontent.com/bee-san/airplane-checkin-skill/main/README.md> <https://raw.githubusercontent.com/bee-san/airplane-checkin-skill/main/SKILL.md>
- **C11 — confirmé** (extrait de recherche (presse specialisee concordante et annonce developpeur Apple, non lues directement car hotes bloques)) Note : Plusieurs titres et extraits concordent : annonce Apple d'octobre 2026 motivee par les agents IA ("As AI agents become increasingly capable and autonomous, the risks associated with this level of access will grow substantially"), changements apparus dans macOS 27.3 beta 2 le 2026-11-16. Nature du changement : l'Acces complet au disque n'est pas supprime, il devient plus granulaire (choix de dossiers proteges precis) et une categorie distincte couvre les outils qui pilotent d'autres applications. Reserve : la sortie publique de 27.3 le 2026-12-14 n'est rapportee que par une source secondaire, non recoupee avec les notes de version Apple ; les details d'interface viennent surtout des betas. <https://developer.apple.com/news?id=oqng0zjk> <https://macrumors.com/2026/10/02/apple-announces-macos-full-disk-access-changes> <https://www.macworld.com/article/3280195/macos-27-3-increases-security-with-changes-to-full-disk-access.html> <https://9to5mac.com/2026/11/16/macos-27-3-includes-new-privacy-controls-for-full-disk-access-and-more/>
- **C12 — confirmé** (extrait de recherche (forums developpeurs Apple et billet de blog) + CHANGELOG de anthropics/claude-code lu directement pour corroboration) Note : Extraits : en SSH le trousseau renvoie errSecInteractionNotAllowed (code de sortie 36, erreur -25308) faute de session graphique pour afficher l'invite, les connexions SSH ne deverrouillant pas le trousseau de session. Contournement usuel : security unlock-keychain dans la session SSH, signale comme non garanti. Le CHANGELOG de Claude Code, lu directement, mentionne "while the macOS keychain is locked over SSH". Reserve : "souvent" n'est quantifie par aucune source ; il s'agit de retours de forums, pas d'une documentation Apple. <https://developer.apple.com/forums/thread/705017> <https://developer.apple.com/forums/thread/791583> <https://oldeucryptoboi.substack.com/p/using-claude-code-cli-over-ssh-fixing> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>

Faits nouveaux relevés :

- Tarifs Anthropic lus sur la page pricing : Fable 5.2 a 8 $ / 40 $ par MTok ; mode batch a moitie prix (Opus 5.5 2 $/10 $, Sonnet 5.5 1 $/5 $, Haiku 5.5 0,05 $/0,25 $ jusqu'a 100 000 tokens) ; lectures de cache a 0,05x le prix d'entree pour Opus 5.5 et Sonnet 5.5.
- Haiku 5.5 est le seul modele recent tarife selon la longueur du prompt : au-dela de 100 000 tokens d'entree (cache compris), la requete entiere passe a 0,50 $ / 2,50 $ par MTok.
- La page pricing indique que les modeles Claude 4.7 et ulterieurs utilisent un tokenizer produisant environ 30 % de tokens en plus pour le meme texte.
- Computer use API : le toolset computer_toolset_20260801 expose 17 outils membres ; Opus 5.5 sur l'API Claude n'accepte que ce toolset (erreur 400 avec les versions anterieures) ; il n'est pas disponible dans Claude Managed Agents ; chaque capture d'ecran coute environ 1 000 a 1 800 tokens d'entree.
- Computer use API : des classifieurs analysent automatiquement les retours d'outil (captures) pour detecter les injections de prompt ; la doc precise qu'une requete peut contenir plusieurs actions en lot et que la confirmation humaine doit donc etre faite avant chaque bloc.
- CHANGELOG Claude Code (lu directement) : computer use sur macOS 15 ou plus fonctionne en arriere-plan ; macOS 14 minimum requis ; les approbations expirent apres 2 h sans usage (30 min pour presse-papiers et raccourcis systeme) et toujours 24 h apres accord.
- Plugin iMessage officiel : envoi via AppleScript (osascript), politique allowlist par defaut, signature "Sent by Claude" ajoutee par defaut (IMESSAGE_APPEND_SIGNATURE=true), lancement avec claude --channels plugin:imessage@claude-plugins-official ; pas de tapback, edition ni fil.
- imsg : les badges du README pointent vers openclaw/imsg ; macOS 14+ ; licence MIT ; l'envoi exige la permission Automatisation > Messages ; en SSH c'est le processus parent (service SSH) qui doit avoir l'Acces complet au disque.
- MobileBuildMCP : version 2.7.1 publiee le 2026-09-23 ; l'ancien paquet npm xcodebuildmcp reste a 2.7.0 sans marquage deprecated ; le tap Homebrew garde le nom getsentry/xcodebuildmcp.
- Playwright MCP : derniere version 0.0.88 publiee le 2026-12-17.
- checkin-pilot : branche par defaut master, pas encore publie sur npm, Node 22+, licence MIT ; seul easyJet est partiellement verifie (2026-12-16, clic d'enregistrement jamais vu en reel), les autres playbooks ne sont pas verifies ; Ryanair est signale "at your own risk" car ses conditions restreignent l'acces automatise ; l'agent a besoin d'un outil navigateur (Claude in Chrome ou serveur Playwright MCP).
- airplane-checkin-skill : licence MIT, Node 20+, base Playwright ; toutes les compagnies hors ANA sont en mode "Guided browser" avec reprise humaine.
- Codex computer use : la doc OpenAI mentionne encore une exclusion de l'EEE, du Royaume-Uni et de la Suisse "at launch", tandis que des annonces de juin 2026 disent la fonction etendue a ces regions sur macOS et Windows ; a verifier avant de compter dessus depuis la France.
- macOS 27.3 : une source secondaire unique date la sortie publique au 2026-12-14 ; un fil des forums developpeurs Apple signale que la lecture de TCC.db pour detecter l'Acces complet au disque echoue sur macOS 27.
- Budget de recherche : 7 recherches web utilisees sur 8 dans cette session.

### Orchestrateurs, multi-IA, infra (O)

- **O1 — confirmé** (primaire (README du depot anthropics/claude-plugins-official, README du plugin iMessage, CHANGELOG de anthropics/claude-code lus directement) + extrait de recherche (doc officielle code.claude.com) pour le statut actuel) Note : README du depot : "Anthropic's channel plugins (Discord, fakechat, iMessage and Telegram)" dans /external_plugins. README iMessage : "macOS only." (lit ~/Library/Messages/chat.db, envoie via AppleScript). CHANGELOG 2.1.80 : "Added --channels (research preview)". Aucune entree du CHANGELOG (jusqu'a 2.1.353) n'annonce une sortie de preview ; l'extrait de recherche de la doc officielle parle toujours de "research preview" (page indexee il y a ~159 jours, non relue en direct car hote bloque). Precision : il existe un 4e plugin, fakechat (demo). <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/README.md> <https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/external_plugins/imessage/README.md> <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md> <https://code.claude.com/docs/en/channels>
- **O2 — confirmé** (primaire (CHANGELOG de anthropics/claude-code lu directement)) Note : Entree 2.1.139 : "Remote Control, /schedule, claude.ai MCP connectors, and notification preferences are now disabled when ANTHROPIC_API_KEY / apiKeyHelper / ANTHROPIC_AUTH_TOKEN is set, even if a Claude.ai login also exists. Unset the API key to use these features". Aucune entree posterieure (jusqu'a 2.1.353) ne revient dessus ; une entree ulterieure parle de "/remote-control and other claude.ai-gated commands". La doc Claude Code elle-meme (code.claude.com) n'a pas ete relue (hote bloque). Precision : la restriction couvre aussi apiKeyHelper et ANTHROPIC_AUTH_TOKEN, et /schedule designe les taches planifiees cloud. <https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md>
- **O3 — confirmé** (primaire (LICENSE, SECURITY.md et README du depot openclaw/openclaw lus directement)) Note : LICENSE : "MIT License, Copyright (c) 2026 OpenClaw Foundation". SECURITY.md : "The model/agent is not a trusted principal. Assume prompt/content injection can manipulate behavior." et "Exec behavior is host-first by default: agents.defaults.sandbox.mode defaults to off." README : "Tools run on the host for the main session unless you configure sandboxing." <https://raw.githubusercontent.com/openclaw/openclaw/main/LICENSE> <https://raw.githubusercontent.com/openclaw/openclaw/main/SECURITY.md> <https://raw.githubusercontent.com/openclaw/openclaw/main/README.md>
- **O4 — confirmé** (primaire (LICENSE et README du depot NousResearch/hermes-agent lus directement)) Note : LICENSE : "MIT License, Copyright (c) 2025 Nous Research". README : passerelle unique ("Telegram, Discord, Slack, WhatsApp, Signal, and CLI — all from a single gateway process"), "Built-in cron scheduler with delivery to any platform", "Spawn isolated subagents for parallel workstreams". <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/LICENSE> <https://raw.githubusercontent.com/NousResearch/hermes-agent/main/README.md>
- **O5 — confirmé** (primaire (pages pricing et multiagent-orchestration de platform.claude.com lues directement)) Note : Pricing : facturation sur deux dimensions (tokens + runtime), "Session runtime: $0.08 USD per session-hour", mesure uniquement pendant le statut running (idle, rescheduling, terminated non factures). Multiagent : "One level: The agent can delegate to only one level of agents" et "Up to 20 agents: the predefined_agents list of subagents can list up to 20 unique agents". Precisions : la limite de 20 vaut par liste (la liste workflows peut aussi en contenir 20) et porte sur les agents uniques declares, pas sur les instances ; une session peut avoir au plus 25 fils enfants simultanes. Fonction en beta (en-tete managed-agents-2026-04-01). <https://platform.claude.com/docs/en/about-claude/pricing.md> <https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration.md> <https://platform.claude.com/docs/en/managed-agents/session-threads.md>
- **O6 — confirmé** (primaire (page platform.claude.com lue directement)) Note : Tableau de la page : "$100 USD (Max), $200 USD (Ultra), up to $500 USD (Team, pooled)" ; "Covers: Claude API, Claude Managed Agents, the Claude Agent SDK, and playground". Precisions importantes : ne couvre PAS Claude Code ni l'usage supplementaire dans les apps ; il faut lier une organisation Console pour reclamer les credits (apres 7 jours d'abonnement) ; Team = 20 $ par siege Standard et 100 $ par siege Premium, mutualises et plafonnes a 500 $ ; pas de report ; Free, Pro et Enterprise non eligibles. <https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers.md>
- **O7 — confirmé** (primaire (README et LICENSE du depot openai/codex-plugin-cc lus directement)) Note : LICENSE : Apache License Version 2.0. README ("Codex plugin for Claude Code") : "/codex:review for a normal read-only Codex review", "/codex:rescue ... to delegate work". Le caractere officiel decoule de l'hebergement dans l'organisation GitHub openai. Autres commandes : /codex:adversarial-review, /codex:transfer, /codex:status, /codex:result, /codex:cancel, /codex:setup. <https://raw.githubusercontent.com/openai/codex-plugin-cc/main/README.md> <https://raw.githubusercontent.com/openai/codex-plugin-cc/main/LICENSE>
- **O8 — confirmé** (primaire (README du depot wenzhe-li/Self-MoA, qui reproduit le resume de l'article arXiv 2502.00674)) Note : README : "Self-MoA, an ensemble method that aggregates outputs from only the single top-performing LLM ... outperforms standard MoA that mixes different LLMs in a large number of scenarios: Self-MoA achieves 6.6% improvement over MoA on the AlpacaEval 2.0 benchmark". Nuance : "dans un grand nombre de scenarios", pas tous ; les auteurs identifient aussi des cas ou melanger des modeles differents peut aider. <https://raw.githubusercontent.com/wenzhe-li/Self-MoA/main/README.md>
- **O9 — confirmé** (primaire (source des notes de version 2025.10 dans le depot home-assistant/home-assistant.io, lue directement)) Note : Notes de version : "You can now define two wake words and two assistants for every voice assistant in your home!" avec l'exemple "Okay Nabu" pour un assistant et "Hey Jarvis" pour un autre (langues differentes, ou cloud contre local). Le contexte du texte est celui des assistants vocaux bases sur ESPHome (dont Voice PE). <https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/source/_posts/2025-10-01-release-202510.markdown>
- **O10 — confirmé** (primaire (index llms.txt et export complet llms-full.txt de platform.claude.com lus directement ; verification par absence)) Note : llms.txt (1257 pages en anglais) : aucun titre ni description ne contient voice, realtime, audio, speech, TTS ou transcription (seul resultat : "Session transcripts" de l'API Compliance). llms-full.txt (72,8 Mo) : 0 occurrence de "realtime", "speech-to-text", "transcription" ; les mentions d'audio concernent les fichiers produits par l'outil d'execution de code (C2PA) et la couche de compatibilite OpenAI qui refuse l'audio ("Audio and file inputs are not supported ... returns a 400 error"). Les mentions de "voice mode" visent l'application Claude grand public (et les inference hooks cote entreprise), pas une API developpeur. Constat negatif valable a la date de lecture. <https://platform.claude.com/llms.txt> <https://platform.claude.com/llms-full.txt>
- **O11 — confirmé** (primaire (LICENSE et SECURITY.md du depot coollabsio/coolify, fiches CVE du depot CVEProject/cvelistV5, lus directement)) Note : LICENSE : Apache License 2.0. CVE-2026-48739 : publiee le 2026-12-08, CVSS 3.1 = 9.9 CRITICAL, rattachement inter-equipes de reseaux Docker et de serveurs, versions >= 4.0.0 et < 4.1.1, corrigee en 4.1.1. Le pluriel est verifie : CVE-2026-48742 (meme date) est aussi notee 9.9 CRITICAL. SECURITY.md : "A member with write access on a resource can deploy any Docker Compose file ... That member therefore has root access to the servers where these resources run" et "A token with write or root ability is equal to a team admin" (un admin "already has root access to every server of the team"). <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/LICENSE> <https://raw.githubusercontent.com/coollabsio/coolify/v4.x/SECURITY.md> <https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/2026/48xxx/CVE-2026-48739.json> <https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/2026/48xxx/CVE-2026-48742.json>
- **O12 — confirmé** (extraits de recherche (site officiel privatealps.net et tailscale.com/pricing cites par le moteur ; pages non lues en direct car hotes bloques)) Note : PrivateAlps : l'extrait du site officiel donne le VPS Linux V1.CH a 12,9 EUR/mois (2 vCPU, 1 Go RAM, 30 Go SSD) et "From €12.9/month" en page d'accueil ; l'agregateur WHTOP donne aussi 12,90 EUR/mois. Tailscale : l'extrait donne Personal a 0 $ (jusqu'a 6 utilisateurs, usage non commercial) et Standard a 8 $ par utilisateur et par mois (Premium 18 $). Reserve : le resume du moteur signale que certains chiffres Tailscale viennent de sites tiers dates d'aout 2026 ; a recontroler sur la page officielle avant un engagement. <https://privatealps.net/en/services/linux-vps> <https://privatealps.net/en> <https://www.whtop.com/plans/privatealps.net/129356> <https://tailscale.com/pricing/>
- **O13 — confirmé** (primaire pour les chiffres (source LaTeX de l'article et README dans le depot des auteurs AILabFr8tech/voice-negotiation-agents, lus directement) ; extrait de recherche pour le rattachement a l'identifiant arXiv 2611.19118) Note : Le moteur associe arXiv 2611.19118 au titre "Latency, Speech Recognition and Turn-Taking in Voice Agents for Spanish Phone Negotiation: An Externally Measured Comparison of Pipecat, LiveKit and GPT-Live", identique a celui du depot. Valeurs dans la source de l'article : latence mediane 2 616,0 ms (Pipecat) et 3 090,0 ms (LiveKit) ; erreur sur les montants 13,01 % (Pipecat) et 12,61 % (LiveKit). Contexte : negociation de tarifs de fret en espagnol mexicain, 77 appels par architecture, repliques enregistrees jouees par un banc de test sans reseau telephonique. <https://arxiv.org/pdf/2611.19118> <https://raw.githubusercontent.com/AILabFr8tech/voice-negotiation-agents/main/docs/paper/en/sn-article.tex> <https://raw.githubusercontent.com/AILabFr8tech/voice-negotiation-agents/main/README.md>
- **O14 — partiel** (primaire (billet de securite officiel de LiteLLM dans le depot BerriAI/litellm-docs et API JSON de PyPI, lus directement) + extrait de recherche concordant). Correction : LiteLLM a subi en 2026 une compromission de sa chaine de publication (un incident, le 24 mars 2026) : deux versions malveillantes, 1.82.7 et 1.82.8, ont ete publiees sur PyPI avec des identifiants voles, puis mises en quarantaine. Aucun autre incident de ce type en 2026 n'a ete trouve dans cette session. Note : Billet officiel : "The compromised PyPI packages were litellm==1.82.7 and litellm==1.82.8. Those packages were live on March 24, 2026 from 10:39 UTC for about 40 minutes before being quarantined by PyPI" ; origine attribuee a la compromission de Trivy utilise dans la CI ; "stolen credentials were reportedly used to gain unauthorized access to the LiteLLM publishing pipeline". PyPI : 1.82.7 et 1.82.8 absentes de la liste des versions (HTTP 404), 1.82.6 (2026-03-22) et 1.83.0 (2026-03-31) presentes. Le fond de l'affirmation est exact ; seul le pluriel "des compromissions" n'est pas etaye (un seul incident verifie). <https://raw.githubusercontent.com/BerriAI/litellm-docs/main/blog/security_update_march_2026/index.md> <https://pypi.org/pypi/litellm/json> <https://docs.litellm.ai/blog/security-update-march-2026>

Faits nouveaux relevés :

- Claude Code : la derniere version listee dans le CHANGELOG lu est 2.1.353 ; --channels a ete ajoute en 2.1.80 (research preview) et fonctionne avec l'authentification Console (cle API) depuis 2.1.128, les organisations Console sous managed settings devant activer channelsEnabled: true (source : CHANGELOG).
- Claude Code 2.1.139 desactive aussi les connecteurs MCP claude.ai et les preferences de notification quand ANTHROPIC_API_KEY, apiKeyHelper ou ANTHROPIC_AUTH_TOKEN est defini ; une entree ulterieure desactive Remote Control quand ANTHROPIC_BASE_URL pointe vers un hote non Anthropic (source : CHANGELOG).
- Channels (extrait de recherche de la doc officielle) : non disponible sur Amazon Bedrock, Google Cloud ni Microsoft Foundry ; les organisations Team et Enterprise doivent l'activer explicitement ; les canaux personnalises exigent le drapeau --dangerously-load-development-channels pendant la preview.
- Credits API des abonnes : ils ne couvrent PAS Claude Code ni l'usage supplementaire dans les apps Claude ; Team = 20 $ par siege Standard et 100 $ par siege Premium, mutualises, plafond 500 $ ; expiration en fin de cycle sans report ; reclamation possible apres 7 jours en liant une organisation Console ; Free, Pro et Enterprise non eligibles.
- Claude Managed Agents : le runtime a 0,08 $ par heure n'est compte que pendant le statut running (pas en idle) et remplace la facturation a l'heure de conteneur de l'outil d'execution de code ; une session est limitee a 25 fils enfants simultanes ; la limite de 20 agents vaut par liste (subagents et workflows).
- Coolify : quatre CVE publiees le 2026-12-08 (CVE-2026-48738 CVSS 8.5, CVE-2026-48739 CVSS 9.9, CVE-2026-48740 CVSS 6.3, CVE-2026-48742 CVSS 9.9), toutes des defauts d'isolation entre equipes ; CVE-2026-48739 touche les versions 4.0.0 a 4.1.0 et est corrigee en 4.1.1.
- Coolify SECURITY.md : le serveur MCP et l'acces API REST sont deux interrupteurs distincts ; MCP peut lire et modifier des ressources meme quand l'API REST est desactivee.
- LiteLLM : 1.82.6 est la derniere version saine avant l'incident et 1.83.0 la premiere version saine apres (publiee sur PyPI le 2026-03-31) ; l'image Docker officielle du proxy n'etait pas touchee selon le billet officiel ; derniere version sur PyPI a la date de lecture : 1.114.2.
- OpenClaw SECURITY.md : l'injection de prompt seule, sans contournement d'une frontiere (auth, politique, approbation, bac a sable), est hors perimetre des rapports de securite ; le modele de confiance est celui d'un operateur unique de confiance.
- Article arXiv 2611.19118 : l'architecture GPT-Live (parole a parole) obtient 2 444,8 ms de latence mediane et 2,86 % d'erreurs sur les montants ; taux d'erreur de mots 6,03 % (Pipecat), 4,93 % (LiveKit), 1,47 % (GPT-Live) ; un appel d'outil ajoute 0,9 a 1,1 s dans chaque architecture ; un "ok" prononce par-dessus l'agent a abouti a un accord enregistre dans 3 appels Pipecat sur 15 et 2 appels LiveKit sur 15.
- Self-MoA : gain moyen de 3,8 % sur MMLU, CRUX et MATH en plus des 6,6 % sur AlpacaEval 2.0 (resume de l'article repris dans le README).
- Plugin Codex pour Claude Code : exige un abonnement ChatGPT (Free inclus) ou une cle API OpenAI et Node.js 18.18 ou plus ; l'usage compte dans les limites Codex.
- Budget de recherche : 6 recherches web utilisees sur 8 dans cette session ; les hotes code.claude.com, privatealps.net, tailscale.com, arxiv.org et docs.litellm.ai n'ont pas ete lus en direct (politique reseau), uniquement via extraits du moteur.

### Système cible (P)

- **P1 — confirmé** (Extrait de recherche (le titre du résultat reproduit le texte du post ; x.com n'a pas été lu directement, hôte bloqué)) Note : Le titre du résultat de recherche donne le texte : « Back à Shanghai. Même plus besoin de penser à la paperasse, mon assistante AI, orchestrée par Emilien, gère tout en amont. Visa, immigration, QR code, météo, trajet jusqu'à l'hôtel… Je crois qu'on commence à comprendre ce que signifie vraiment l'agentic. » Le post est sous @powlisher. Un autre post, intitulé « Powlisher on X », est sous l'URL x.com/powl_d, ce qui rattache les deux identifiants au même nom affiché. Nuance : le texte dit « assistante AI » (féminin) orchestrée par Emilien ; Emilien est donc l'orchestrateur, pas forcément l'assistante elle-même. Trouvé à la 8e recherche (anglais, mode extended) ; la première recherche en français n'avait rien donné. <https://x.com/powlisher/status/2122990613218070712> <https://x.com/powlisher> <https://x.com/powl_d/status/2060067617172332654>
- **P2 — non vérifiable** (Aucune source trouvée) Note : Posts introuvables par la recherche. Deux formulations tentées, toutes deux en mode extended : (1) français : « powlisher Emilien agent IA appelle l'hôtel early check-in parking bagages ArriveCan FaceTime Audio iMessage OTP » : uniquement des pages marketing d'agents vocaux pour hôtels, rien sur Powlisher ; (2) anglais : « powlisher OR powl_d Emilien AI assistant agent VPS Zurich PrivateAlps Tailscale Coolify Claude Code Codex Grok Bots calls hotel » : elle remonte les posts de Powlisher (Shanghai, VPS), mais le résumé précise qu'aucun résultat ne mentionne d'appels. Aucun post décrivant des appels autonomes à un hôtel, ArriveCan/TravelDoc, FaceTime Audio, iMessage pour les OTP ou Computer Use n'a été trouvé. Cela ne prouve pas que ces posts n'existent pas : x.com est mal indexé et n'a pas pu être lu directement.
- **P3 — partiel** (Extrait de recherche (résumé de la recherche à partir des pages x.com/powlisher ; pas de lecture directe)). Correction : Powlisher indique qu'Emilien tourne sur un VPS @privatealps à Zurich (post évoquant un vol pendant lequel « Emilien, sur son VPS @privatealps à Zurich, prend le lead »). Aucune mention de Tailscale, Coolify, Claude Code, Codex ou Grok Bots n'a été trouvée dans ses posts. Note : Seule la partie VPS / Zurich / PrivateAlps est étayée, et uniquement par le résumé de recherche (le texte exact du post n'apparaît pas dans un titre de résultat). Le même résumé indique explicitement que rien ne mentionne Tailscale, Coolify, Codex, Grok ou des Bots. Les réponses au post de Shanghai demandent si l'autonomie vient du modèle (Claude) ou du setup, ce qui suggère que la pile n'y est pas détaillée. <https://x.com/powlisher> <https://x.com/powlisher/status/2122990613218070712>
- **P4 — non vérifiable** (Aucune source trouvée) Note : Une recherche standard avec le titre exact entre guillemets, le nom, l'identifiant @Mehdi_Scalify et les mots-clés PrivateAlps / Tailscale / Coolify n'a remonté ni l'article ni l'auteur : seulement des pages génériques sur Tailscale et Coolify. La recherche anglaise extended sur PrivateAlps / Tailscale / Coolify (P2/P3) ne l'a pas remonté non plus. Ni l'existence de l'article, ni la date du 13 décembre 2026, ni le Mac dédié avec compte Apple séparé, ni le coût d'environ 150 EUR par mois ne sont vérifiés. Budget épuisé, pas de seconde formulation possible.
- **P5 — partiel** (Extraits de recherche (presse secondaire et titres de résultats ; aucune page officielle lue directement)). Correction : Grok Bot est un produit de SpaceXAI (xAI), co-lancé avec Cursor, ouvert en bêta le 11 août 2026 : agents persistants disposant d'un ordinateur cloud (une machine partagée par compte selon DataCamp, pas une par bot). Les appels téléphoniques ont été annoncés par Elon Musk fin octobre 2026 (article du 25 octobre) et mis en service début novembre 2026 (articles des 3 et 4 novembre). L'appel depuis son propre numéro (numéro personnel vérifié comme identifiant d'appelant) a été annoncé par le compte @bot le 4 décembre 2026. Note : Confirmé par extraits : bêta ouverte le 11 août 2026 (VentureBeat, URL 9to5mac datée du 11/08/2026) ; VM cloud persistante avec navigateur, système de fichiers et terminal ; annonce du 4 décembre 2026 par @bot. Inexact : « annoncés début novembre » ; un extrait dit que la fonction a été annoncée en octobre et mise en ligne début novembre. Réserves : pour le 4 décembre, un article précise que le post ne donne ni éligibilité, ni pays, ni configuration, et qu'aucune page officielle xAI n'en confirme le périmètre. Les appels de novembre passaient par des numéros temporaires attribués par xAI, États-Unis uniquement (guide secondaire). La page x.ai/bot titre désormais « Grok Bot is out of beta » (date du changement inconnue). <https://x.ai/news/introducing-grok-bot> <https://9to5mac.com/2026/08/11/grok-bot-is-an-all-new-iphone-and-mac-app-from-spacexai-and-cursor/> <https://venturebeat.com/ai/spacexais-grok-bot-turns-agents-into-persistent-digital-coworkers-that-can-operate-your-apps-for-120-per-month/> <https://www.datacamp.com/blog/grok-bot> <https://teslanorth.com/2026/10/25/grok-bot-phone-calls-elon-musk/> <https://teslanorth.com/2026/11/04/grok-bot-phone-calls-live/> <https://skipcall.io/en/blog/grok-bot-phone-calls> <https://findskill.ai/blog/grok-bot-phone-calls-how-to-use-safety-2026/> <https://undercodetesting.com/grok-bot-launches-verified-caller-id-voice-calls-and-apple-health-read-connectors-enterprise-security-and-agentic-governance-breakdown-video/> <https://x.ai/bot>
- **P6 — non vérifiable** (Aucune source trouvée) Note : Une recherche standard (« Grok Bot » called hotel « early check-in » Adi Singh OR « Nik Fuller » OR Kohlbrugge) n'a remonté que des pages marketing sur les chatbots hôteliers ; aucun des trois noms n'apparaît. Les recherches sur les appels Grok Bot (P5) n'ont pas non plus fait ressortir ces témoignages. Budget épuisé avant de pouvoir tester une seconde formulation ou une recherche dédiée à Marc Kohlbrugge.
- **P7 — partiel** (Extraits de recherche (titres de presse et résumé de la documentation Cursor ; cursor.com non lu directement)). Correction : Grok Bot est une application co-lancée par SpaceXAI et Cursor (Anysphere, que SpaceX a convenu de racheter en juin 2026 pour 60 milliards de dollars en actions). L'accès passe par un abonnement Cursor ou Grok : à l'ouverture de la bêta, SuperGrok Heavy, Cursor Ultra et Cursor Teams Premium ; selon la documentation Cursor, tout plan Cursor individuel payant, le plan Cursor Teams, un lien SuperGrok individuel ou un siège Grok Business. La documentation du produit est hébergée sur cursor.com/docs/grok-bot. Qu'Anysphere soit l'éditeur déclaré de l'application de bureau n'est pas vérifié. Note : Le lien avec Cursor et l'accès via abonnement Cursor sont étayés par plusieurs extraits (titre 9to5mac « from SpaceXAI and Cursor », annonce sur forum.cursor.com, documentation sous cursor.com). La partie « même éditeur d'application » (Anysphere comme éditeur ou signataire de l'app) n'apparaît dans aucun résultat. Les sources divergent sur les plans donnant accès (restriction du lancement contre formulation plus large de la documentation). <https://9to5mac.com/2026/08/11/grok-bot-is-an-all-new-iphone-and-mac-app-from-spacexai-and-cursor/> <https://cursor.com/docs/grok-bot> <https://cursor.com/docs/grok-bot/get-started> <https://forum.cursor.com/t/introducing-grok-bot/168053> <https://thenextweb.com/news/spacexai-grok-bot-ai-agents-cursor> <https://hypebeast.com/2026/8/spacexai-grok-bot-brings-autonomous-ai-teammates-to-desktop>

Faits nouveaux relevés :

- Budget : 8 recherches utilisées sur 8 (6 standard, 2 extended). Aucune source primaire lue : les hôtes en lecture directe autorisés (raw.githubusercontent.com, pypi.org, registry.npmjs.org, platform.claude.com) ne portent aucune de ces affirmations ; toutes les confirmations reposent sur des extraits de recherche.
- Le post « Back à Shanghai » de @powlisher (statut 2122990613218070712) date du 18 novembre 2026, 09:49 UTC. Date obtenue par décodage de l'identifiant du post (calcul local, constante d'époque X citée de mémoire), pas par une source lue.
- Un post sous x.com/powl_d (statut 2060067617172332654, décodé au 28 mai 2026) dit qu'Emilien « downgrade les modèles pour économiser sur les tests e2e » avant de demander s'il faut relancer en Kling Pro : Emilien existait donc comme agent dès mai 2026 (extrait de recherche).
- SpaceX a convenu en juin 2026 de racheter Anysphere (Cursor) pour 60 milliards de dollars en actions, clôture attendue au 3e trimestre 2026 ; la presse désigne l'éditeur de Grok Bot comme « SpaceXAI » (extrait de recherche).
- Appels Grok Bot : article Teslanorth du 25 octobre 2026 (« Elon Musk Says Grok Bot Will Phone Businesses and Report Back to You »), puis « Grok Bot Phone Calls Go Live » le 4 novembre 2026 ; un guide secondaire indique des numéros temporaires attribués par xAI et un service limité aux États-Unis.
- Mise à jour du 4 décembre 2026 (compte @bot) : appels sortants approuvés avec le numéro personnel vérifié comme identifiant d'appelant, transcription en direct et commandes « Take over » / « End call » ; aucune page officielle xAI trouvée pour en confirmer le périmètre.
- Selon la documentation Cursor (extrait), l'application de bureau Grok Bot existe pour macOS (Apple silicon et Intel) et Windows (x64 et Arm64), sans version Linux ; iOS 18 ou plus ; Android annoncé pour plus tard.
- Prix incohérents entre sources : un titre VentureBeat cite 120 dollars par mois, Unite.ai cite Cursor Ultra à 200 dollars par mois.
- La page x.ai/bot porte le titre « Grok Bot is out of beta » : le produit ne serait plus en bêta au 19 décembre 2026 (date de sortie de bêta non trouvée).
- Une documentation Bland.ai existe pour une intégration MCP avec Grok Bot (docs.bland.ai/integrations/mcp/grok-bot.md, repérée par son URL seulement, non lue) : une voie tierce possible pour les appels téléphoniques.
