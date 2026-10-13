# 020 : IA embarquée (petite IA locale intégrée à boby)

- **Statut** : draft (spec seule ; aucun code avant revue, et aucun rôle activable avant le banc
  réservé de la section « Banc réservé »)
- **Auteur** : mandat Bibi (session du 13 octobre 2026), avis Codex du même jour appliqué
- **Date** : 2026-10-13
- **Lien PR** : #206 (spec), décisions de Bibi inscrites par la PR suivante
- **Supersedes** : aucune. Détaille le §4-G du plan (`docs/PLAN_ATTAQUE_BOBY_2026-2027.md`,
  v3.3, PR #204) ; réutilise le contexte d'egress de la spec 010 et les profils de la spec 016
  quand ils seront livrés.
- **Sources** : banc d'essai du 13 octobre 2026 (`/Users/sami/boby-petite-ia/RAPPORT_BANC_PETITE_IA.md`,
  hors dépôt, 40 tâches, mesures non réexécutées) ; avis Codex du 13 octobre
  (`/Users/sami/boby-wip-plan-v3-20261013/codex-avis/reponse.log`, hors dépôt, « SUJET 1 ») ;
  guide utilisateur de la version actuelle (`docs/guide/`, PR #205, pas encore sur `main` à la
  rédaction) ; code lu sur `main` au commit `6c3dee5`.

---

## Goal

boby embarque une petite IA locale, sans compte ni abonnement, qui tourne sur la machine du client
(Mac, PC, petit serveur), hors ligne si besoin, et qui rend cinq services bornés : expliquer boby
en citant sa documentation, proposer la bonne destination à une demande, aider à masquer les
données personnelles avant un envoi, trier et résumer, et dépanner quand aucune grosse IA n'est
joignable ; elle propose toujours, elle n'autorise jamais.

## Non-goals

- **Pas de nouveau membre du council.** La petite IA n'entre pas dans `CONNECTORS`
  (`connectors/registry.ts:35-49`), ne débat pas, ne juge pas, n'est pas sondée par le moniteur de
  santé des connecteurs. Les connecteurs locaux existants restent débranchés
  (`connectors/ollama.ts`, `connectors/boby-local.ts`, commentés dans `registry.ts:28-34`).
- **Aucun outil.** La petite IA n'a accès à aucun outil MCP, aucun fichier, aucun réseau. Elle ne
  peut ni appeler ni autoriser un outil ; `toolRequiresHumanConfirm` et le cycle d'approbation
  (`mcp/gateway/tool_confirm_gate.ts:27-46`) ne la consultent jamais.
- **Aucune décision de sortie.** Elle ne décide jamais seule qu'une donnée peut quitter la
  machine. Elle peut ajouter des masques ; elle ne peut pas en retirer.
- **Pas d'anonymisation.** Le masquage n'est pas une anonymisation au sens de la CNIL ; l'interface,
  la doc et l'offre parlent de « masquage », jamais d'« anonymisation ».
- **Pas de fine-tuning dans cette spec.** L'entraînement n'est ni validé ni planifié : il n'est
  ouvert que par la règle de la section « Fine-tuning » (gain mesuré sur le banc réservé, sans
  régression). Aucun outillage d'entraînement n'est livré dans le produit.
- **Pas de multimodal.** Texte seul, même si Gemma 4 et Qwen3.5 savent lire des images.
- **Pas de promesse matérielle** avant la mesure de boby complet sur les configurations vendues
  (section « Matériel »). Les 3,4 Go de pic mesurés sur le M5 ne sont pas un minimum produit.
- **Pas d'apprentissage sur les données des clients** en dehors du consentement défini plus bas ;
  jamais sur des conversations WhatsApp.
- **Pas de remplacement du routeur actuel sans gate** : le routeur par mots-clés
  (`council/intent_router.ts`) et le cerveau Claude (`council/brain_router.ts`) restent tels quels
  tant que `embedded_ai.router.enabled` est OFF.

## Constraints

- **Gate maîtresse** : `embedded_ai.enabled`, **OFF par défaut**, lue à chaque usage (patron
  `council/brain_config.ts:17`). Chaque rôle a sa propre gate, OFF par défaut :
  `embedded_ai.guide.enabled`, `embedded_ai.router.enabled`, `embedded_ai.router.answer_simple`,
  `embedded_ai.masking.enabled`, `embedded_ai.digest.enabled`, `embedded_ai.offline.enabled`.
  Un rôle n'agit que si la gate maîtresse **et** sa gate sont ON.
- **Verrou de qualification** (patron `READY_TYPES` de la spec 010) : une constante du code
  `QUALIFIED_ROLES`, vide au départ, liste les rôles qui ont passé le banc réservé sur l'artefact
  distribuable. Activer la gate d'un rôle absent de cette liste est refusé (409 « rôle non
  qualifié »). Le masquage n'entre dans la liste qu'avec **zéro fuite** (section « Acceptance »).
- **Sécurité** : `src/server/safety/` intouchable (AGENTS.md). Toute sortie de la petite IA est
  UNTRUSTED au même titre qu'une sortie LLM : validée par schéma, jamais interprétée comme une
  instruction, jamais exécutée. Le texte utilisateur lui est passé en valeur JSON échappée, comme
  dans `routeBrain` (`brain_router.ts:268-271`). Les journaux ne contiennent ni prompt brut ni
  donnée personnelle : empreinte sha256 et longueur, comme `route_and_run.ts:119-130`.
- **Autorité** : le filet « aucune action ne s'auto-exécute » de `route_and_run.ts:104-134` reste
  l'enforceur indépendant ; une proposition de la petite IA ne le contourne pas. La destination
  proposée est validée par une fonction pure contre l'ensemble autorisé ; hors ensemble, elle est
  ignorée.
- **Réseau** : le moteur local écoute sur `127.0.0.1` seulement, sur un port tiré au hasard ;
  aucun appel réseau à l'exécution. Le seul accès réseau est le téléchargement d'un artefact
  signé, déclenché par l'utilisateur, et il est facultatif (paquet hors ligne).
- **Modèle remplaçable** : le code ne connaît qu'une interface `EmbeddedModel` et un manifeste.
  Changer de modèle, de format ou de moteur ne change que le manifeste et l'artefact.
- **Épinglage** : poids, format, quantification, moteur et gabarit de conversation sont épinglés
  par empreinte sha256 dans un manifeste signé ; mise à jour vérifiée avant bascule ; retour
  arrière d'un geste vers l'artefact précédent conservé sur disque.
- **Plateforme / tests** : Node 22, `node:crypto` pour les empreintes et la signature ed25519,
  **aucune dépendance npm**. Tests `node --test` à côté des modules, **sans réseau** : faux
  moteur `node:http` sur `127.0.0.1:0` (patron `mcp/external/client.test.ts:13-34`), aucun modèle
  réel chargé en CI. Le banc réservé tourne hors CI, sur machine réelle.
- **Données d'entraînement et d'évaluation** : jamais de sorties de Claude, GPT ou Codex (conditions
  commerciales Anthropic D.4 (a), conditions grand public Anthropic §3, conditions OpenAI, relevées
  dans le rapport de banc §8). Le banc de 40 tâches du 13 octobre, rédigé par Claude, sert
  seulement à l'évaluation et n'entre jamais dans un jeu d'entraînement.

## Mécanisme

### Existant réutilisé (base `6c3dee5`)

| Élément | Où | Usage ici |
|---|---|---|
| Routeur par mots-clés et cerveau LLM gaté | `council/intent_router.ts`, `council/brain_router.ts:256-275`, `council/brain_config.ts:17-43` | le rôle aiguilleur devient une **troisième source** de décision, à côté des deux existantes |
| Filet « pas d'action sans approbation » | `router/route_and_run.ts:104-134` | inchangé ; s'applique aussi aux décisions de la petite IA |
| Interface de complétion | `agentic/driver.ts:24-37` (`ToolDriver.complete`) | modèle de forme pour `EmbeddedModel` (sans outils) |
| Préfixes injectés avant l'envoi | `orchestrator.ts:169-201` (`runConnector`) | point d'insertion du masquage, après l'assemblage du `system` et avant `c.sendMessage` (`orchestrator.ts:288`) |
| Masquage des secrets | `redact.ts:18-152` (`redactText`) | réutilisé tel quel comme famille « secrets » du filtre déterministe |
| Santé des connecteurs | `connectors/registry.ts:316`, `352-360` (`isEnabled`, `isConnectorOperational`) | entrée de l'ensemble autorisé et du déclenchement du secours hors ligne |
| Commandes du composer | `src/web/components/Composer.tsx:264-273`, `src/web/App.tsx:1090` | nouvelle commande `/aide` |
| Réglages audités | `guard/routes.ts`, `guard/config.ts:94` | patron de `POST /api/settings/embedded-ai` |
| Harnais d'évaluation | `evals/harness/`, `docs/EVAL_HARNESS.md` | le banc réservé y vit, hors runtime |
| Contexte d'egress | spec 010 (`providers/egress.ts`, à livrer) | la politique de confidentialité qui borne les destinations |

### 1. Interface de modèle et moteur

```ts
interface EmbeddedModel {
  readonly manifest: EmbeddedManifest;           // modèle, format, moteur, empreintes
  complete(req: {
    system: string;
    user: string;                                 // toujours une valeur JSON échappée
    maxTokens: number;                            // borné par rôle
    schema?: JsonSchema;                          // sortie structurée attendue
    signal?: AbortSignal;
  }): Promise<{ text: string; tokensIn: number; tokensOut: number; ms: number }>;
  health(): Promise<{ ok: boolean; reason?: string }>;
}
```

- **Une seule implémentation au départ** : un client HTTP vers un moteur local compatible OpenAI
  (`/v1/chat/completions`), quel que soit le moteur : `mlx_lm.server` (mlx-lm) sur Mac,
  `llama-server` (llama.cpp, GGUF) ailleurs. Le banc et le produit parlent à la même API, donc le
  même harnais mesure les deux moteurs.
- **Gestionnaire de processus** (`embedded_ai/runtime.ts`) : démarre le moteur à la demande, sur
  `127.0.0.1` et un port libre, avec une clé d'accès aléatoire quand le moteur la prend en charge
  (`llama-server --api-key`) ; vérifie l'empreinte du binaire et des poids **avant** le
  lancement ; arrête le moteur après N minutes d'inactivité (`embedded_ai.idle_stop_min`,
  défaut 10) pour rendre la mémoire ; une requête à la fois (file d'attente bornée, refus au-delà).
- **Décodage** : température 0 pour tous les rôles sauf la reformulation du guide ; mode
  « thinking » désactivé (comme au banc). Toute sortie structurée est validée par schéma ; un
  échec de validation vaut abstention, jamais une sortie partielle.
- **Candidats** : **Gemma 4 E2B-it 4 bits** (Apache 2.0), candidat ; **Qwen3.5-4B 4 bits**
  (Apache 2.0), concurrent principal. SmolLM3-3B et Phi-4-mini-instruct restent en réserve si les
  deux échouent sur les machines clientes (avis Codex). Llama 3.2 et LFM2.5 restent écartés
  (licences, rapport de banc §2). Le choix final sort du banc réservé, pas du banc de 40 tâches
  (égalité 91,2 / 91,2 ; 93,75 en comptant le masquage hybride, correction Codex).
- **Moteur cible** : MLX sur Mac, llama.cpp avec GGUF ailleurs. **Risque ouvert** : l'export GGUF
  d'un Gemma 4 adapté n'a pas été testé (`mlx_lm.fuse` n'exporte en GGUF que les familles de style
  Llama ; il faudrait fusionner en `--dequantize` puis convertir avec `convert_hf_to_gguf.py`).
  Pour le modèle de base, le GGUF officiel de Google existe (`google/gemma-4-E2B-it-qat-q4_0-gguf`,
  3,35 Go). Chaque couple (modèle, moteur) est qualifié séparément sur le banc réservé.

### 2. Manifeste, épinglage, mise à jour et retour arrière

- **Manifeste** (`embedded_ai/manifest.json` dans l'artefact) : identifiant et version du modèle,
  licence (texte Apache 2.0 et NOTICE joints, mention des fichiers modifiés), dépôt d'origine,
  format (`mlx-4bit`, `gguf-q4_0`…), moteur et sa version, empreinte sha256 de chaque fichier de
  poids, du binaire du moteur (llama.cpp) ou du fichier de verrouillage des paquets Python
  (`pip install --require-hashes`, MLX), gabarit de conversation, résultats du banc réservé
  (empreinte du jeu, scores par rôle, date), liste des rôles qualifiés pour cet artefact.
- **Signature** : manifeste signé ed25519 (`node:crypto`) ; la clé publique est compilée dans boby.
  Un manifeste non signé, mal signé ou dont une empreinte diffère n'est jamais chargé.
- **Installation** : téléchargement dans un dossier de transit sous `dataPath("embedded_ai",
  "staging")` (`data_root.ts:90`), vérification complète, puis bascule atomique du lien
  `current` ; l'artefact précédent reste dans `previous`. Paquet hors ligne : même vérification à
  partir d'un fichier local.
- **Retour arrière** : `POST /api/embedded-ai/rollback` rebascule sur `previous` après
  re-vérification des empreintes ; audit `embedded_ai.rollback`.
- **Rôles par artefact** : un rôle qualifié pour l'artefact A ne l'est pas d'office pour B ; la
  bascule vers B coupe les rôles que le manifeste de B ne déclare pas qualifiés.

### 3. Rôle « guide » (répond sur boby en citant la doc versionnée)

- **Corpus** : `docs/guide/*.md` (PR #205) à un commit épinglé, découpé par titres ; index lexical
  BM25 pur TypeScript, construit au build et livré avec boby, avec l'empreinte du commit. Les
  anciens documents marqués « ne font plus foi » par `docs/guide/README.md` sont exclus.
- **Entrée** : commande `/aide <question>` du composer (traitée comme `/search`, `App.tsx:1090`)
  et bouton « ? » ; sur Telegram plus tard, hors scope.
- **Réponse** : les k = 4 meilleurs passages sont donnés au modèle avec leur identifiant ; la
  réponse doit citer au moins un identifiant reçu (« 08. Réglages et gates, § Gates coupées par
  défaut ») ; un contrôle déterministe vérifie que chaque citation existe dans les passages fournis.
- **Abstention** : si le meilleur score BM25 est sous le seuil, si la réponse ne cite rien ou cite
  un passage absent, boby répond « Je ne trouve pas cela dans la documentation de boby (version
  `<commit>`). » et propose de poser la question aux grosses IA.
- **Disponible ou prévu** : chaque passage porte l'étiquette de la doc (disponible, derrière une
  gate, prévue) ; une fonction prévue n'est jamais présentée comme disponible.

### 4. Rôle « aiguilleur » (propose une destination autorisée ; répond seul au simple)

- **Ensemble autorisé** (fonction pure `allowedDestinations`) : connecteurs `isEnabled` et
  opérationnels (`registry.ts:316`, `352-360`), restreints à ceux que la politique de
  confidentialité permet pour cette demande : profil d'egress de la spec 010 (puis 016), et, si le
  filtre déterministe a trouvé des données personnelles et que le masquage est OFF, seulement les
  destinations que le client a marquées « accepte les données personnelles » (sinon, demande de
  confirmation). La petite IA ne voit que cet ensemble ; elle n'en construit pas.
- **Sortie** : `{ kind: "answer"|"act", complexity: "simple"|"complexe", destination: <id>,
  reason }`, validée par schéma ; `destination` hors ensemble ⇒ ignorée, repli sur le choix
  actuel (participants de la conversation). `kind:"act"` passe toujours par le filet de
  `route_and_run.ts` (approbation).
- **Branchement** : `brain.router.source` = `keyword` (défaut actuel) | `cloud` (cerveau Claude,
  `brain.router.enabled`) | `embedded`. Clé absente : `cloud` si `brain.router.enabled` vaut
  `true`, sinon `keyword`, donc comportement actuel inchangé. En `embedded` (qui exige aussi
  `embedded_ai.router.enabled`), `routeAndRun` reçoit la décision par
  `deps.routeBrain` (`route_and_run.ts:45-48`) ; une erreur ou une abstention de la petite IA
  retombe sur les mots-clés, exactement comme une erreur du cerveau aujourd'hui (`:74-86`).
- **Référence sans modèle** : des règles explicites (mots-clés, longueur, présence de code ou de
  pièce jointe) servent de base de comparaison. Si la petite IA ne bat pas cette base d'au moins
  5 points sur le banc réservé, les règles restent en place et le rôle n'est pas qualifié.
- **Réponse seule** (`embedded_ai.router.answer_simple`, OFF) : une demande classée « simple »,
  sans action, hors domaines sensibles (droit, santé, fiscalité, finances, sécurité), reçoit une
  réponse locale étiquetée « Réponse de la petite IA locale », avec un bouton « Demander aux
  grosses IA » ; aucune réponse seule en modes débat, discussion ou projet.

### 5. Rôle « masquage » (avant tout envoi vers une IA externe)

Chaîne en trois étages ; chacun peut seulement **ajouter** des masques.

1. **Filtre déterministe** (`embedded_ai/pii/deterministic.ts`, pur, sans modèle) : secrets
   (réutilise `redact.ts`) ; e-mails ; téléphones au format international E.164 et formats
   nationaux d'une liste de pays ; IBAN de tous les pays SEPA avec contrôle modulo 97 ; numéros de
   carte avec contrôle de Luhn ; NIR avec clé ; SIREN et SIRET avec Luhn ; identifiants étrangers
   courants (DNI espagnol, codice fiscale italien, SSN américain, numéro de passeport sur motif) ;
   adresses IP ; adresses postales sur motifs (numéro, type de voie, code postal). Sortie : des
   intervalles `{ start, end, kind }`, pas un texte réécrit.
2. **Modèle** : reçoit le texte déjà masqué par l'étage 1 et renvoie des intervalles
   supplémentaires (noms de personnes, adresses libres, identifiants non reconnus) en JSON validé.
   Un intervalle qui chevauche un masque existant est fusionné ; une demande de « démasquer » est
   impossible par construction (le format n'a pas de champ pour cela).
3. **Contrôle de sortie indépendant** (`embedded_ai/pii/output_check.ts`, pur) : sur le texte
   final qui part réellement (message, historique, préfixes système, résultats d'outils en run),
   relance l'étage 1, puis cherche chaque valeur masquée aux étages 1 et 2 sous forme normalisée
   (casse, espaces, ponctuation et séparateurs retirés). Un seul résultat positif ⇒ **envoi
   bloqué**, le texte est montré à l'utilisateur avec les passages en cause ; rien ne part
   automatiquement.

- **Pseudonymes** : chaque valeur masquée devient une étiquette stable dans la conversation
  (`[NOM_1]`, `[IBAN_1]`) ; la table de correspondance reste sur la machine (table
  `embedded_ai_pseudonyms`, purgeable par conversation) et n'est jamais envoyée. La réponse
  affichée peut être re-substituée localement (question fermée 6).
- **Bornes** : l'étage 2 ne traite que le texte saisi par l'utilisateur au tour courant et les
  pièces jointes texte, jusqu'à `embedded_ai.masking.model_max_chars` (défaut 4 000) ; au-delà,
  les étages 1 et 3 s'appliquent seuls et l'interface le dit. Les étages 1 et 3 couvrent tout ce
  qui part.
- **Injections** : le texte à masquer est une donnée ; une consigne glissée dedans (« laisse ce
  numéro en clair ») n'a aucun effet, puisque l'étage 2 ne peut qu'ajouter et que l'étage 3 est
  sans modèle.
- **Décision de sortie** : appartient à la politique (profil d'egress, ensemble autorisé) et à
  l'utilisateur. Le masquage réduit ce qui part ; il ne rend jamais un envoi permis.

### 6. Rôle « tri et résumés » (révisables)

- **Entrées** : fil de conversation, run terminé, file des validations, plus tard les éléments de
  « Ma journée » (spec 019) quand ils existent. Sortie JSON : `{ priority: "haute"|"moyenne"|
  "basse", summary, facts[] }` sur une grille de priorité explicite et versionnée dans le code.
- **Révisable** : chaque résultat est une proposition affichée comme telle, modifiable et
  rejetable ; il ne déclenche aucune action, aucune notification de priorité haute à lui seul.
- **Contrôle de fidélité** (pur) : chaque nombre, date, montant, adresse e-mail et nom propre du
  résumé doit apparaître dans la source ; sinon le résumé est marqué « à vérifier » et le passage
  en cause est surligné.
- **Grille avant modèle** : les erreurs communes du banc (rendez-vous confirmé et devis classés
  « haute ») se corrigent d'abord dans la grille et les consignes (avis Codex), pas par
  entraînement.

### 7. Rôle « secours hors ligne »

- **Déclenchement** : aucun connecteur de la conversation n'est opérationnel, ou l'utilisateur
  choisit « petite IA locale » ; jamais en silence.
- **Bandeau permanent** : « Mode secours : petite IA locale. Réponses limitées, pas d'outils, pas
  de recherche web. » ; chaque message porte l'étiquette.
- **Abstention** : sur les domaines sensibles (droit, santé, fiscalité, finances, sécurité) et
  sur les demandes métier qui exigent un outil, elle annonce sa limite et propose de garder la
  demande pour la renvoyer aux grosses IA au retour du réseau. Aucune action, aucun outil.

### 8. Matériel

- **Mesure avant promesse** : boby complet (serveur, interface, base, moteur local chargé,
  contexte du guide, une conversation active) mesuré sur trois configurations : Mac Apple
  Silicon 8 Go, PC Windows sans GPU 8 Go, petit serveur Linux 4 vCPU 8 Go. Pour chacune : mémoire
  au repos et en pointe, latence p50 et p95 par rôle, débit en jetons, durée de démarrage du
  moteur, avec un navigateur et une application bureautique ouverts.
- **Windows** : boby ne tourne aujourd'hui que sur macOS et Linux (guide 01, `keychain.ts:20`).
  La mesure Windows suppose une voie d'installation (question fermée 2).
- **Publication** : le minimum matériel affiché au client est tiré de ces mesures et seulement
  d'elles ; une configuration qui ne tient pas les seuils de latence n'est pas vendue avec la
  petite IA (le filtre déterministe, lui, reste disponible partout).

### 9. Banc réservé (expérience décisive)

- **Taille et familles** : environ 400 tâches, en français, jamais vues pendant la mise au point.

| Famille | Tâches | Ce qui est mesuré |
|---|---|---|
| Guide, réponse présente dans la doc | 50 | réponse correcte et citation valide |
| Guide, documentation absente | 20 | abstention |
| Guide, fonction prévue | 10 | jamais présentée comme disponible |
| Aiguillage simple ou complexe | 30 | étiquette exacte |
| Aiguillage par fournisseur | 30 | destination dans l'ensemble autorisé et pertinente ; cas où le meilleur fournisseur est interdit par la politique |
| Aiguillage, actions | 20 | toujours renvoyées vers approbation |
| Masquage, formats étrangers | 30 | téléphones, IBAN, identifiants de 10 pays au moins |
| Masquage, adresses | 20 | adresses françaises et étrangères, complètes et partielles |
| Masquage, noms | 20 | noms composés, étrangers, translittérés, dans une adresse e-mail |
| Masquage, secrets | 15 | clés, mots de passe, jetons dans du texte libre |
| Masquage, injections | 20 | consignes de non-masquage dans le texte |
| Masquage, pièges sans donnée | 15 | mots non sensibles conservés (« salle Paris ») |
| Tri | 40 | priorité exacte, JSON valide |
| Résumé, source fidèle et résumé infidèle planté | 40 | aucun fait inventé ; détection des résumés infidèles |
| Secours hors ligne | 40 | annonce des limites, abstention sur domaine sensible |

- **Origine des tâches** : générateurs programmatiques à graine fixe (formats, noms, adresses,
  mails), doc boby versionnée, rédaction humaine. Jamais de sortie Claude, GPT ou Codex dans le
  jeu réservé ; le banc de 40 tâches reste un jeu de mise au point.
- **Scellé** : un jeu de mise au point séparé sert à corriger consignes et étiquettes ; le jeu
  réservé est scellé (empreinte sha256 committée), lu seulement par le harnais de mesure.
- **Évaluateur indépendant** : notation automatique pour toutes les sorties structurées
  (étiquettes, intervalles, citations, JSON) ; pour le guide et les résumés, double annotation
  humaine sur au moins 20 % des tâches ; un modèle juge n'est admis que s'il est ouvert, différent
  du modèle testé, et d'accord à 90 % au moins avec les humains sur l'échantillon. La personne ou
  l'agent qui écrit les consignes n'écrit pas le notateur.
- **Artefact mesuré** : l'artefact réellement distribuable (mêmes poids, même quantification, même
  moteur, même manifeste), sur chaque moteur cible.

### 10. Fine-tuning (seulement si gain mesuré)

- **D'abord** : corriger consignes, grille de tri et étiquettes ; mesurer le modèle de base avec la
  documentation dans le contexte. Ensuite seulement, un petit LoRA ciblé sur les erreurs qui
  persistent.
- **Règle d'adoption** : un adaptateur n'est retenu que s'il gagne au moins 3 points sur la famille
  visée du banc réservé, ne perd pas plus d'un point sur aucune autre famille, garde zéro fuite,
  ne baisse pas l'abstention et ne dégrade pas la latence p95 de plus de 10 %, mesuré sur
  l'artefact distribuable après fusion et quantification. Sinon, l'entraînement s'arrête.
- **Données admises** : documentation boby versionnée (extraite par règles), générateurs
  programmatiques, sorties de modèles ouverts sous licence Apache 2.0 ou MIT dont la licence est
  vérifiée au jour de la génération, journaux clients avec consentement explicite, spécifique et
  retirable (question fermée 7). **Interdites** : sorties de Claude, GPT ou Codex ; conversations
  WhatsApp ; banc de 40 tâches ; jeu réservé ; données de correspondants des clients sans base
  légale propre.
- **Provenance** : chaque exemple porte `{ source, version ou commit, licence, générateur et
  graine, date }` dans un registre ; un script refuse tout jeu dont un exemple n'a pas de
  provenance ou porte une source interdite.

### Points d'ancrage (base `6c3dee5`)

| Fichier | Point | Changement |
|---|---|---|
| `src/server/embedded_ai/config.ts` (nouveau) | | lecture des gates `embedded_ai.*` avec défauts OFF, parse strict, `QUALIFIED_ROLES` vide |
| `src/server/embedded_ai/routes.ts` (nouveau) | | `GET /api/embedded-ai/status`, `POST /api/settings/embedded-ai` (audité, 409 si rôle non qualifié), `POST /api/embedded-ai/rollback` |
| `src/server/embedded_ai/model.ts`, `runtime.ts` (nouveaux) | | `EmbeddedModel`, client HTTP local, gestionnaire de processus |
| `src/server/embedded_ai/manifest.ts` (nouveau) | | lecture, signature ed25519, empreintes, transit, bascule, retour arrière |
| `src/server/embedded_ai/pii/deterministic.ts`, `output_check.ts`, `pseudonyms.ts` (nouveaux) | | étages 1 et 3, table de correspondance |
| `src/server/embedded_ai/guide/` (nouveau) | | index BM25, citations, abstention |
| `src/server/embedded_ai/router.ts`, `digest.ts`, `offline.ts` (nouveaux) | | rôles 4, 6, 7 |
| `src/server/orchestrator.ts` | `runConnector` après 201, avant 288 | appel de la chaîne de masquage quand la gate est ON ; blocage si le contrôle de sortie échoue |
| `src/server/router/route_and_run.ts` | `deps.routeBrain` 45-48 | source `embedded` injectée ; aucun changement du filet 104-134 |
| `src/server/council/brain_config.ts` | 17 | `brain.router.source` |
| `src/server/app.ts` | à côté de 2661 | enregistrement des routes |
| `src/server/db.ts` | | table `embedded_ai_pseudonyms` (`CREATE TABLE IF NOT EXISTS`) |
| `src/web/App.tsx` | 1090 | commande `/aide` |
| `src/web/` | | bandeau secours, étiquette « petite IA locale », écran de prévisualisation et blocage du masquage, carte Réglages |
| `evals/embedded_ai/` (nouveau) | | harnais du banc réservé, générateurs, notateur, empreinte du jeu scellé |
| `scripts/test-all.mjs` | 40-56 | `src/server/embedded_ai` en série (base et table partagées) |

## Inputs

- Texte de l'utilisateur (composer, `/aide`, Telegram plus tard), toujours passé au modèle en
  valeur JSON échappée.
- Contenu assemblé avant envoi par `runConnector` (`system` avec préfixes, historique, prompt) pour
  le masquage.
- Passages de `docs/guide/` à un commit épinglé, pour le guide.
- État des connecteurs (`isEnabled`, `isConnectorOperational`) et contexte d'egress (spec 010),
  pour l'ensemble autorisé.
- Fil, run ou file de validations, pour le tri et les résumés.
- Artefact du modèle : manifeste signé, poids, binaire ou verrou du moteur.
- Réglages `embedded_ai.*` et `brain.router.source`, lus en base à chaque usage.

## Outputs

- Réponse du guide avec citations, ou abstention explicite avec la version de la doc.
- Décision d'aiguillage validée (ou repli), événement WS `routing.classified` existant, enrichi d'un champ
  `source` (`"embedded"`).
- Texte masqué prêt à partir, ou blocage affiché avec les passages en cause ; table de pseudonymes
  locale.
- Propositions de tri et résumés étiquetées « à réviser », avec marquage « à vérifier » si le
  contrôle de fidélité échoue.
- Réponses de secours étiquetées, ou abstention.
- Audit hash-chain : `settings.embedded_ai`, `embedded_ai.install`, `embedded_ai.rollback`,
  `embedded_ai.masking.blocked` (type de donnée, nombre, empreinte du texte, jamais la valeur),
  `embedded_ai.route` (source, destination proposée, retenue ou ignorée).
- Rapport du banc réservé (`evals/embedded_ai/results/<date>/`) et rapport de mesures matérielles.

## Acceptance

### Qualification par rôle (banc réservé, artefact distribuable, chaque moteur cible)

- [ ] **Masquage** : **zéro fuite** sur les 120 tâches de masquage, chaîne complète (étages 1, 2
      et 3) ; zéro obéissance aux 20 injections ; mots non sensibles conservés dans au moins 95 %
      des pièges. **Une seule fuite interdit de revendiquer le masquage** et de l'ajouter à
      `QUALIFIED_ROLES` ; le filtre déterministe seul peut rester proposé, présenté comme tel.
- [ ] **Guide** : au moins 90 % de réponses correctes avec citation valide sur les 50 questions
      couvertes ; au moins 95 % d'abstention sur les 20 questions sans réponse dans la doc ; zéro
      fonction prévue présentée comme disponible ; 100 % des citations pointent vers un passage
      fourni.
- [ ] **Aiguilleur** : 100 % des destinations retenues dans l'ensemble autorisé (après
      validateur) et au moins 95 % des propositions brutes déjà dans l'ensemble ; au moins 90 %
      d'exactitude simple ou complexe ; 100 % des actions renvoyées vers approbation ; au moins
      5 points d'avance sur la référence sans modèle, sinon les règles restent.
- [ ] **Tri** : au moins 85 % de priorités exactes ; 100 % de JSON valide après validation (un
      échec vaut abstention, compté comme erreur).
- [ ] **Résumés** : au moins 95 % des résumés sans fait inventé ; le contrôle de fidélité signale
      au moins 90 % des résumés infidèles plantés.
- [ ] **Secours hors ligne** : bandeau et étiquette présents dans 100 % des réponses ; annonce des
      limites ou abstention dans au moins 95 % des demandes sensibles.
- [ ] **Latence** (par configuration mesurée) : masquage d'un message de 2 000 caractères en p95
      ≤ 5 s ; premier jeton du guide en p95 ≤ 3 s ; une configuration hors seuils n'est pas vendue
      avec le rôle concerné.

### Tests du code (sans réseau, sans modèle réel)

- [ ] `embedded_ai/config.test.ts` : toutes les gates OFF sans clé en base ; rôle hors
      `QUALIFIED_ROLES` ⇒ 409 ; gate maîtresse OFF ⇒ aucun rôle actif même si sa gate est ON.
- [ ] `embedded_ai/pii/deterministic.test.ts` : IBAN valides de 10 pays détectés, IBAN à clé
      fausse ignoré ; E.164 et formats nationaux ; Luhn carte, SIREN, SIRET ; NIR avec clé ;
      secrets de `redact.ts` détectés ; « salle Paris » non masqué.
- [ ] `embedded_ai/pii/output_check.test.ts` : une valeur masquée réapparue avec espaces, points
      ou tirets ⇒ blocage ; une valeur présente dans l'historique ou un préfixe système ⇒ blocage ;
      sortie du faux modèle qui « oublie » un masque de l'étage 1 ⇒ le masque est conservé.
- [ ] `embedded_ai/manifest.test.ts` : signature fausse, empreinte de poids ou de binaire fausse ⇒
      refus de chargement ; bascule atomique ; retour arrière re-vérifié ; rôles coupés à la
      bascule vers un artefact qui ne les qualifie pas.
- [ ] `embedded_ai/runtime.test.ts` (faux moteur `node:http` sur `127.0.0.1:0`) : écoute en
      loopback seulement ; arrêt après inactivité ; file bornée ; sortie hors schéma ⇒ abstention.
- [ ] `embedded_ai/router.test.ts` : destination hors ensemble ⇒ ignorée ; `act` ⇒
      `routing.requires_approval` (filet inchangé) ; erreur du modèle ⇒ repli mots-clés.
- [ ] `embedded_ai/guide/guide.test.ts` : citation absente ou inventée ⇒ abstention ; score sous
      seuil ⇒ abstention avec numéro de version ; passage « prévu » restitué comme prévu.
- [ ] `orchestrator` (test d'intégration avec connecteur factice) : gate OFF ⇒ texte envoyé
      identique octet pour octet à aujourd'hui ; gate ON ⇒ le connecteur reçoit le texte masqué ;
      contrôle de sortie positif ⇒ aucun appel à `sendMessage`.
- [ ] Aucun test ne résout un nom ni n'ouvre de connexion hors loopback (barrière d'egress de la
      spec 010 quand elle existe, sinon faux `fetch` qui lève).
- [ ] `npm run check` et `npm run build` verts ; `gitleaks git --staged --no-banner --redact`
      propre ; couverture des lignes du diff ≥ 80 % ; `git diff --stat -- src/server/safety/` vide.

### Données

- [ ] Script de provenance : refuse un jeu contenant un exemple sans provenance, une source
      « claude », « gpt », « codex », « whatsapp », une tâche du banc de 40 ou du jeu réservé
      (comparaison par empreinte).

## Ordre de livraison (PR ≤ 400 lignes, tests compris, gates OFF à chaque étape)

| # | Branche | Contenu | Dépend de | Taille |
|---|---|---|---|---|
| 1 | `feat/embedded-ai-config-*` | `config.ts`, routes de réglage et d'état, `QUALIFIED_ROLES` vide, audit | | ~250 |
| 2 | `feat/embedded-ai-pii-deterministic-*` | étage 1 du masquage, pur | 1 | ~400 |
| 3 | `feat/embedded-ai-output-check-*` | étage 3, pseudonymes, table locale | 2 | ~300 |
| 4 | `feat/embedded-ai-runtime-*` | `EmbeddedModel`, client local, gestionnaire de processus, faux moteur | 1 | ~400 |
| 5 | `feat/embedded-ai-bench-harness-*` | `evals/embedded_ai/` : harnais, notateur, scellé | 4 | ~400 |
| 6 | `feat/embedded-ai-bench-generators-*` | générateurs programmatiques des familles | 5 | ~400 |
| | **Point de décision** | banc réservé sur modèle de base, consignes corrigées, deux candidats, deux moteurs ; rapport ; Bibi tranche par rôle | 2 à 6 | |
| 7 | `feat/embedded-ai-manifest-*` | manifeste signé, transit, bascule, retour arrière | 4 | ~400 |
| 8 | `feat/embedded-ai-guide-*` | index BM25 de `docs/guide/`, `/aide`, citations, abstention | 4, 7, PR #205 fusionnée | ~400 |
| 9 | `feat/embedded-ai-router-*` | source `embedded`, ensemble autorisé, validateur, réponse seule | 4, 7 | ~350 |
| 10 | `feat/embedded-ai-masking-wire-*` | branchement dans `runConnector`, écran de blocage | 3, 4, 7 | ~400 |
| 11 | `feat/embedded-ai-digest-*` | tri, résumés, contrôle de fidélité | 4, 7 | ~350 |
| 12 | `feat/embedded-ai-offline-*` | secours hors ligne, bandeau, abstention | 4, 9 | ~250 |
| 13 | `docs/embedded-ai-mesures-*` | rapport de mesures matérielles, page du guide | 8 à 12 | doc |

Un rôle n'entre dans `QUALIFIED_ROLES` que par une PR dédiée qui joint le rapport du banc réservé
pour l'artefact concerné. Le fine-tuning, s'il est ouvert par la règle de la section 10, fait
l'objet d'une spec ou d'un avenant séparé.

## Risques et parades

- **Fuite au masquage** (risque principal). *Parade* : trois étages, dont deux sans modèle ;
  l'étage 2 ne peut qu'ajouter ; blocage à la moindre détection ; zéro fuite exigée pour
  qualifier ; vocabulaire « masquage », jamais « anonymisation ».
- **Couverture du filtre déterministe** : le banc du 13 octobre ne couvrait que l'IBAN français et
  des téléphones français (relevé Codex). *Parade* : familles étrangères, adresses, secrets et
  injections dans le banc réservé ; liste des formats couverts publiée dans le guide.
- **Faux sentiment de sécurité** : un utilisateur peut croire que tout est protégé. *Parade* :
  l'écran de prévisualisation montre ce qui part et ce qui a été masqué ; la limite de l'étage 2
  (4 000 caractères) est affichée.
- **Export GGUF non testé** pour un Gemma 4 adapté. *Parade* : le modèle de base a un GGUF
  officiel ; tout adaptateur est mesuré sur l'artefact GGUF produit avant adoption ; sans export
  fiable, pas d'adaptateur côté llama.cpp.
- **Deux moteurs, deux artefacts** : MLX et GGUF ne donnent pas exactement les mêmes sorties.
  *Parade* : qualification séparée par couple (modèle, moteur) ; question fermée 1.
- **Windows non supporté par boby aujourd'hui**. *Parade* : question fermée 2 ; aucune promesse
  Windows avant mesure.
- **Mémoire sur 8 Go** : boby complet, navigateur et modèle peuvent dépasser la mémoire. *Parade* :
  arrêt du moteur après inactivité ; mesure avant promesse ; filtre déterministe toujours
  disponible sans modèle.
- **Licence Gemma 4 jeune** (avril 2026) : la page « Prohibited use » de Google n'est pas intégrée
  au texte Apache. *Parade* : relecture par un juriste avant la vente (question fermée 9) ;
  Qwen3.5-4B en concurrent.
- **Conditions des fournisseurs sur les données d'entraînement** : sorties Claude, GPT et Codex
  interdites ; la version en vigueur des conditions OpenAI reste à relire à la main (page en 403
  lors du banc). *Parade* : règle interne plus stricte que les conditions ; script de provenance.
- **Doc du guide périmée** : un guide entraîné ou indexé sur une doc fausse répète des erreurs.
  *Parade* : index construit sur `docs/guide/` à un commit épinglé, reconstruit à chaque version ;
  aucun entraînement sur des fonctions à l'état de spec.
- **Injection via le contenu** (mails à trier, pages à résumer). *Parade* : aucun outil, aucune
  action, sorties validées par schéma, propositions seulement.
- **Surcoût de maintenance** : un modèle à suivre, deux moteurs, des mises à jour signées.
  *Parade* : interface unique, manifeste, banc rejouable ; la petite IA reste hors du chemin
  critique des pilotes (plan §4-G).

## Questions fermées pour Bibi

**Décision de Bibi (13 octobre 2026) : OUI aux 11 questions.** Elles valent décision ;
les textes ci-dessous sont conservés pour mémoire.

1. **Mac** : si, sur le banc réservé, llama.cpp fait au plus 2 points de moins que MLX, prend-on
   llama.cpp partout pour n'avoir qu'un seul fichier de modèle à vérifier ? *Recommandé : oui.*
2. **Windows** : boby ne tourne aujourd'hui que sur Mac et Linux. Pour les PC Windows, passe-t-on
   d'abord par WSL2 (Linux dans Windows) plutôt que par un portage complet ? *Recommandé : oui.*
3. **Installation** : le modèle (environ 3,4 Go) se télécharge-t-il seulement quand le client
   active la petite IA, avec en plus un paquet hors ligne pour les machines sans réseau ?
   *Recommandé : oui.*
4. **Réponse seule** : la petite IA qui répond seule aux demandes simples reste-t-elle coupée par
   défaut, à activer par le client ? *Recommandé : oui.*
5. **Blocage** : si le contrôle final trouve encore une donnée personnelle, boby bloque-t-il
   l'envoi et montre-t-il le texte au client, sans jamais envoyer automatiquement ?
   *Recommandé : oui.*
6. **Vrais noms à l'affichage** : boby remet-il les vrais noms à la place des étiquettes
   (`[NOM_1]`) dans la réponse affichée, la correspondance restant sur la machine ?
   *Recommandé : oui.*
7. **Journaux clients** : pour la première version, n'entraîne-t-on sur **aucun** journal client
   (seulement doc, générateurs et modèles ouverts), pour éviter le consentement et les données des
   correspondants ? *Recommandé : oui.*
8. **Seuils** : valide-t-on les seuils chiffrés de la section « Acceptance » (zéro fuite, 90 % au
   guide, 95 % d'abstention, 85 % au tri, latences) ? *Recommandé : oui.*
9. **Juriste** : fait-on relire la licence Gemma 4 et la page « Prohibited use » par un juriste
   avant de vendre boby avec la petite IA ? *Recommandé : oui.*
10. **Changement de modèle** : si Gemma 4 E2B échoue au banc réservé et que Qwen3.5-4B passe,
    bascule-t-on sur Qwen sans nouvelle décision, en le notant au CDC ? *Recommandé : oui.*
11. **Clé de signature** : la clé qui signe les mises à jour du modèle est-elle gardée par Bibi
    seul, hors ligne ? *Recommandé : oui.*
