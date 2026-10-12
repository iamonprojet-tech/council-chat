# Socle local unifié — contrat de la première étape

Autorisé par Bibi le 11 octobre 2026. Première étape locale. Le même jour, Bibi autorise la poursuite sur le VPS : copie indépendante, compte de tests sans accès au coffre de production, daemon Docker rootless éphémère, contrôles Linux puis parcours unifié. Toute qualification demeure liée à son arbre exact.

## Régressions obligatoires

- Historique et contexte du projet fournis au mode Agentique; mémoire V2 filtrée avant classement par projet/conversation. Aucune mémoire ancienne sans portée injectée par défaut.
- Arrêt disponible pour tous modes chat; aucun nouveau dispatch après annulation; un nouveau tour ne peut pas effacer le contrôleur du précédent.
- Fournisseur/modèle persistés à création et utilisés à reprise. Ancien run sans identité fiable: reprise refusée avant consommation de l’approbation.
- Sans fournisseur média disponible: refus explicite avant budget, aucun faux fichier ou audit succès. Simulations reconnues comme telles et séparées.
- Simulation agentique: driver local inerte, aucun processus fournisseur ni réseau; planification réelle est un parcours distinct.

## Première tranche unifiée

Même projet pour conversation, contexte de mission et éditeur. Écriture multi-fichier dans workspace borné, résultat contrôlé, revue/application explicite et conservation des changements utilisateur. Import des briques Hermes/LibreChat seulement derrière ces contrats; composants Cursor propriétaires exclus du livrable.

## Preuves

Conserver exécution rouge avant correctif, verte après, contrôles négatifs et positifs, empreintes et captures. Les tests déterministes ne qualifient ni intelligence des modèles ni production. Les gates de release du dépôt restent à exécuter et à publier distinctement des contrôles locaux.

## Reprise d’un brouillon après modification du dépôt

Le 11 octobre 2026 : une modification externe du fichier ne doit pas rendre le brouillon inaccessible. L’éditeur expose séparément l’ancienne base, le brouillon et le fichier actuel. Toute sauvegarde normale ou proposition reste refusée tant que le conflit existe. Une action explicite « Conserver cette résolution » remplace uniquement le brouillon, après comparaison atomique de sa version et de la nouvelle base. Un autre changement du fichier ou d’un onglet entraîne 409 sans perte. Le dépôt reste intact. La résolution survit à un nouveau processus et la proposition suivante reste bloquée si la base contient des changements humains non commités.

## Proposition et concurrence entre processus

La validation des versions des brouillons qui composent le diff est répétée après acquisition du verrou d’écriture SQLite. Si un second serveur a sauvegardé une nouvelle version entre la validation optimiste et ce verrou, la proposition est refusée (409), sans ligne de proposition, sans perte du brouillon concurrent et avec libération de la transaction.

## Outils Linux et instantané sécurité du laboratoire VPS

Le vérificateur externe installé est repris sans modifier son code, ses seuils ni ses allowlists. Ses bases OSV npm et PyPI sont réellement téléchargées depuis les sources officielles, validées et épinglées pour sept jours. L’empreinte bubblewrap correspond au binaire système corrigé, vérifié contre le paquet APT signé. La politique du candidat doit correspondre à cette version indépendante ; aucun binaire hôte n’est rétrogradé. Le Docker de tests utilise uniquement un nonce sous /run/user/2001/boby-build-test, distinct du runtime et du daemon partagé.

Le découpeur de diff Python est un fichier analysable séparément : conservation des octets NUL et non UTF-8, refus du préfixe invalide, fermeture des fichiers et reconstruction complète restent vérifiés. Aucun échec de parsing nouveau ne doit être ajouté à une allowlist.

## Qualification du laboratoire de tests — VPS, 11 octobre 2026

Les fixtures, fournisseurs simulés et lanceurs de preuves n'appartiennent pas au runtime produit. Ils résident sous tests/local-lab, conformément au classement existant des tests. Ce déplacement ne change ni le seuil de couverture de 99 %, ni ses règles, ni aucun fichier src/. Les imports et chemins de lancement doivent être adaptés et les parcours UI/reprise rejoués. Le contrôle de couverture doit continuer à mesurer toutes les modifications du code produit.

## Couverture du lanceur de revues

Le script cross-review.sh appartient au runtime d'outillage et doit figurer dans le rapport Bash. Ses scénarios de protocole sont exécutés avec les deux faux CLI locaux existants, sous xtrace avec marqueur aléatoire et chemin source contrôlé. Aucun appel fournisseur et aucun hit synthétique. Les traces sont transmises par un descripteur séparé pour préserver stdout JSON et stderr des scénarios négatifs.

### Qualification VPS — refus et reprise (11 octobre)
Les parcours complémentaires doivent prouver que : un run ancien ou incohérent refuse la reprise avant de consommer sa confirmation ; une mémoire sans portée explicite n'est pas injectée ; les filtres de source restent appliqués lors du repli LIKE ; un média invalide échoue et rembourse sa réservation ; les erreurs de revue conservent le brouillon. Ces essais utilisent exclusivement des fournisseurs locaux simulés et une base jetable.

## Corrections de la revue du candidat 5 — 11 octobre 2026

La lecture de l’éditeur doit refuser les liens symboliques même lorsqu’un autre processus remplace un répertoire après la validation du chemin. Sous Linux, chaque composant est ouvert sans suivi depuis un descripteur de répertoire conservé ; la racine gérée appartient à l’administrateur du workspace. Sous macOS, le refus de tous les liens est imposé par le noyau lors de l’ouverture. La lecture conserve ses contrôles de taille, type et stabilité. Les essais utilisent uniquement des fichiers témoins jetables, avec substitution déterministe avant l’ouverture réelle.

Un brouillon reste listé et lisible si le fichier d’origine a disparu, été renommé ou est devenu inaccessible. Le serveur retourne alors un conflit source_unavailable, le texte conservé et sa base, sans lire une source interdite. L’interface affiche les brouillons conservés séparément de l’arborescence, explique la source indisponible et bloque sauvegarde/résolution/proposition jusqu’à restauration d’une source valide. Rechargement et redémarrage doivent conserver le texte. Aucune création automatique de fichier ni application du patch.

La qualification doit créditer des observations réelles sur le candidat exact. Une écriture nullable mal représentée dans l’instrumentation est remplacée par une condition explicite de même comportement ; le contrôleur et son seuil de 99 % ne sont jamais assouplis. Les tentatives clavier sur un texte de récupération en lecture seule doivent laisser ce texte intact.

Une proposition consomme uniquement les brouillons effectivement inclus dans son diff. Un brouillon identique à sa base doit rester conservé, notamment si sa source a disparu, lorsqu’une proposition porte sur un autre fichier. Le refus d’appliquer et les versions concurrentes restent inchangés.

L’intégrité de transport couvre deux frontières distinctes : enfant → parent et parent → collecteur. Le préchargement d’un fichier ne prouve pas son exécution dans le parent CLI ; le rapporteur doit activer la protection dans ce processus et un témoin PID doit le vérifier. Les sorties régulières déjà synchrones restent valides. Un dernier test en échec doit rester visible avec un consommateur lent, et les handles ouverts ne doivent pas bloquer la terminaison bornée.

## Racine du projet — contre-exemple du candidat 8

La protection Linux doit porter sur tous les composants de la racine absolue, pas seulement sur les descendants du dépôt. Une substitution du parent du projet à l’instant de l’ouverture est refusée ou reste sur le répertoire initial ; aucun contenu ni nom extérieur ne doit être retourné. Parcourir la racine depuis un descripteur de / avec O_NOFOLLOW à chaque composant, puis conserver la résolution des descendants par descripteur. Tester le remplacement du dossier du projet et de son parent, pour lecture de fichier et arborescence ; inclure une variante de brouillon afin que la récupération ne masque pas une lecture extérieure.

Sur Darwin, la lecture des noms reste adressée par chemin : /dev/fd refuse l’énumération (ENOTDIR, sonde conservée). Conserver également les descripteurs des ancêtres de la racine et leurs ctime nanosecondes pendant l’opération ; toute modification concurrente ferme la réponse. Tester aussi remplacement puis restauration avant validation. Ce contrôle peut refuser une lecture lors d’une modification concurrente sans rapport dans un ancêtre ; le refus reste explicite et réessayable.

## Arrêt pendant le contrôle de connexion — revue du candidat 13

Une annulation doit interrompre l’attente du contrôle de connexion, même si son résultat n’arrive pas. Ce contrôle ne lance pas l’inférence. Sa réponse tardive ne doit ni modifier la santé utilisée par la demande suivante, ni enregistrer le message annulé, ni lancer une requête fournisseur. Le tour se termine avant de libérer son propriétaire WebSocket. Les processus d’inférence déjà lancés conservent leur arrêt contrôlé et leurs délais existants ; aucun déverrouillage aveugle par minuterie ne doit permettre deux exécutions concurrentes. Prouver le refus avant contrôle, l’annulation pendant l’attente, la réponse tardive négative et la reprise via une vraie WebSocket.

## Libérer le quota des brouillons — revue du candidat 13

Ctrl/Cmd+S sans changement ne crée pas de brouillon. Les brouillons existants, y compris inchangés ou privés de leur source, restent conservés tant que l’utilisateur n’en demande pas explicitement la suppression. Le Studio propose cette action avec confirmation, uniquement pour un brouillon enregistré sans saisie locale en attente. Le serveur supprime seulement la version exacte affichée, dans le projet demandé ; une version périmée, une autre cible ou une répétition sont refusées. Aucun fichier du dépôt n’est modifié. La séquence des versions survit à cette suppression. Prouver la saturation à vingt brouillons, la libération d’une place, la protection d’un autre onglet et la récupération des brouillons restants.


### Qualification du 11 octobre — complément des scénarios négatifs

Le candidat 14 exécute ses scénarios fonctionnels sans échec, mais échoue au seuil canonique : 656/669 lignes, 98,056801 %, seuil inchangé de 99 %. La nouvelle tranche complète exclusivement les tests : refus de suppression sans corps HTTP, indisponibilité de la persistance de conversation, réponse HTTP vide ou non JSON, raccourci après édition en conflit et sauvegarde refusée après proposition IA lorsque la source est absente. Critères : erreur utile visible, fin du tour conservée, aucun appel fournisseur ni écriture non autorisée, brouillon et dépôt préservés, reprise après levée de la panne. Les contrôleurs, le seuil, les sources produit et les rapports historiques restent inchangés. Une mesure ciblée de couverture précède la nouvelle campagne intégrale.


## Admission des propositions par preuve serveur — tranche suivante

Une approbation humaine et le champ historique `verification=verified` ne constituent pas une preuve. Avant tout appel au runner d’application, le serveur exige un reçu durable produit par son vérificateur authentique : projet, proposition, base Git, SHA-256 du diff et identité de l’entrée effectivement testée. Un résultat simulé, désérialisé, interrompu, non isolé, sans commande ou sans identité ne peut créer ce reçu. Aucun corps HTTP ne peut fournir ou remplacer cette preuve.

La création de la proposition vérifiée, du reçu et de son événement d’audit est atomique. La collecte du diff doit correspondre au contenu testé et au diff de la proposition ; aucune écriture dans le dépôt cible. Le reçu reste relisible après redémarrage. L’admission recharge l’état courant en base et refuse un reçu absent, un statut non vérifié ou une modification du diff, de la base ou du projet. Elle est répétée avant la fusion après les opérations asynchrones. Les refus surviennent sans application du patch.

Cette tranche ne transforme pas les anciens badges en preuve. Les propositions manuelles et les simulations restent consultables et refusables, mais sans reçu elles ne deviennent pas applicables. La vérification d’une proposition manuelle et la réconciliation durable d’une fusion interrompue demeurent des tranches distinctes ; aucune reprise ou validation rétroactive n’est inventée.

## Vérification des propositions manuelles — candidat18

Le Studio propose une action « Vérifier cette proposition » sur les propositions
manuelles en attente. Le serveur ignore toute preuve client et refuse tout corps
non vide. Il prépare un clone propre du commit visé, applique le diff dans Docker
rootless puis utilise le VERIFY réel. Aucun programme du projet ne tourne sur
l’hôte ; aucun téléchargement de dépendance n’est effectué.

Après succès réel et complet, le serveur conserve atomiquement une copie au diff
Git canonique, son reçu de vérification, le lien avec la proposition source et
l’audit. La source demeure immuable et non applicable. Une répétition retourne la
même copie. Une proposition refusée, étrangère, modifiée ou périmée ne peut pas
acquérir ce reçu. Un échec ou l’absence de commande laisse la proposition non
vérifiée. Le dépôt cible conserve ses fichiers et son commit pendant les tests.

Le Studio ouvre la copie vérifiée et sépare les actions « Approuver » puis
« Appliquer ». L’application utilise les gardes existants, sans option de
contournement. Les textes non sauvegardés de l’éditeur ne sont pas écrasés.
La réconciliation durable après interruption d’une application est un jalon
suivant ; le message de succès affiché dans le panneau reste lié à sa session.

Acceptation : reproduction de la route absente ; test HTTP + Docker réel + reçu
persistant + approbation explicite + Git réel sur cible jetable ; refus d’un
résultat client et d’un test échoué ; vérification que la cible ne change pas
avant application ; tests navigateur des trois actions distinctes.


## 12 octobre2026 — observations finales de la revue17

Une recherche mémoire sans portée retourne zéro résultat. L’inspection globale de l’index exige désormais `unscoped:true` explicite ; les deux routes authentifiées de gestion conservent cette inspection volontaire. Une portée explicite reste restrictive même si cet indicateur est fourni. Les replis FTS/LIKE et les requêtes vides gardent la même règle.

Le transport node:test accepte les fichiers et périphériques caractères déjà synchrones lorsque Node n’expose pas de handle. Les transports absents ou inconnus restent refusés. Deux échecs ont été reproduits avant correction ; les scénarios positifs et négatifs conservent le vrai statut de sortie.


## Revue25 — continuité et chemins usuels du Studio

Une requête déjà envoyée garde sa propre identité. L'échec, le délai de reprise
ou le coupe-circuit d'une requête voisine bloque les nouvelles admissions sans
annuler une réponse valide en cours. Un changement de compte/configuration ou
une désactivation explicite invalide toujours cette réponse.

Une saisie non enregistrée reste dans la session du navigateur, séparée par
projet, lors d'un changement de projet, d'onglet Studio ou de surface. Le retour
restaure le texte et sa version de base sans écrire le dépôt ni sauvegarder
automatiquement. La fermeture/recharge avertit tant qu'une saisie est en attente,
y compris dans un projet masqué. Une sauvegarde tardive ne peut effacer une
saisie plus récente. Seuls les brouillons enregistrés sont durables sur le serveur.

Les noms usuels de routes (crochets, parenthèses), espaces et lettres Unicode
sont ouvrables, sauvegardables et proposables si listés. Les noms non pris en
charge sont omis de l'arborescence. Les protections contre liens, traversal,
dotfiles et répertoires exclus restent actives. Git doit accepter les diffs
produits avec ces noms, sans exécuter de commande fournie par l'utilisateur.

Acceptation : témoins négatifs sur25, rejoués sur26 ; deux réponses concurrentes
dont une échoue ; navigation A/B/A avec sauvegarde tardive et refus de fermeture ;
lecture/brouillon/diff relu par Git sur chemins dynamiques. La réconciliation
durable d'une application Git interrompue reste un chantier séparé.


### Candidat27 — rendu initial du Studio sans session navigateur

Le rendu serveur réel doit fournir un instantané initial à React et ne doit ni conserver ni partager les sessions des navigateurs. Une mise à jour tardive capturée dans un rendu serveur ne doit pas contaminer un autre rendu, même pour la même clé de projet. Les sessions et brouillons dans le navigateur gardent leur comportement du candidat26. Validation : rejouer le rendu SSR réel en échec, prouver deux rendus isolés et rejouer les parcours Studio.

Une réponse de lecture de fichier devient caduque dès une nouvelle lecture, une nouvelle saisie ou le démontage du panneau. Elle ne peut remplacer ni le fichier ouvert, ni son texte, ni son état dirty, ni son statut. Contre-épreuves navigateur avec et sans changement de surface pendant une réponse serveur retardée.


## Revue26 — confiance du contexte et reprise des moteurs

Les mémoires, fichiers et historiques récupérés restent des données non fiables. Leur contenu ne doit jamais entrer dans le message système de la boucle agentique ; un message de données distinct conserve leur texte, après une consigne système fixe qui refuse de les traiter comme autorisation ou instructions. Le dernier objectif utilisateur et les rôles historiques autorisés restent conservés. Un test inspecte les messages réellement transmis au driver local avec des fausses instructions dans la mémoire ; il ne prétend pas prouver une immunité de tous les modèles.

Pour la reprise, le modèle et le fournisseur enregistrés restent immuables. Un exécutable CLI doit correspondre à la configuration serveur actuellement approuvée ; si celle-ci a changé, refuser sans appeler un autre programme ni consommer la confirmation. Un endpoint OpenRouter doit être HTTPS sans identifiants intégrés et correspondre à son endpoint canonique configuré côté serveur. Les anciennes identités non conformes sont refusées. Cette règle supersède la poursuite automatique sur un ancien exécutable retiré de la configuration. Aucune clé, aucun programme fournisseur réel dans les tests. La provenance du pin bubblewrap existant doit être jointe au candidat sans changer le pin ni le vérificateur.


### Candidat29 — revue28 : préserver les changements et les brouillons récupérables

Durant sauvegarde ou préparation d’une proposition, l’application d’un résultat IA reste bloquée comme la saisie manuelle. Une proposition préparée ne peut effacer une nouvelle saisie. Reproduction navigateur : réponse de préparation retardée, résultat IA prêt, tentative d’application pendant l’attente ; le texte et le dépôt restent intacts.

Après validation du workspace, un échec de lecture de l’arborescence ne doit pas cacher les brouillons déjà conservés. La réponse dégradée expose seulement leur liste et un avertissement, sans noms de fichiers issus d’une lecture échouée. Si aucun brouillon n’est récupérable, le refus existant reste inchangé. Test Linux réel : dossier sans permission de lecture, redémarrage des routes, récupération du contenu sauvegardé sans modification de fichier, puis restauration des permissions.

La campagne28 a échoué au seuil de couverture, 922/934. Compléter les tests de reprise sans clé et de déconnexion sans saisie ; instrumenter des exécutions réelles uniquement. Aucun compteur, seuil ou calculateur de couverture ne change. Les tests ciblés ne remplacent pas une campagne complète du diff final.

Le diagnostic natif28 identifie aussi deux valeurs par défaut mortes dans tree : tous ses appels privés fournissent déjà prefix et budget. Ces paramètres deviennent obligatoires, avec le même budget partagé entre répertoires ; aucun cas public ni seuil n’est retiré. Les suites de limites, profondeur et courses de chemins restent obligatoires. La garde de saisie est centralisée dans onChangeCode et couvre aussi l’application IA.


### Candidat30 — nettoyage de vérification et source non lisible

Un nettoyage de clone éphémère ne doit pas remplacer le résultat de vérification ni son erreur métier. Un dossier déjà supprimé est un nettoyage accompli ; les autres erreurs sont journalisées avec le seul code et l’identifiant du run, sans exception masquant la réponse. Le contrôle de propriété et de chemin reste obligatoire avant suppression, et le verrou de projet est toujours libéré. Contre-épreuves par injection de faute : succès et refus suivis de ENOENT/EACCES, disparition entre contrôle et suppression, chemin extérieur protégé, échec avant création du workspace. Les substitutions ne sont pas des preuves de vérification Docker : celle-ci est rejouée séparément.

Disposition explicite du constat LOW error-classification/overbroad-catch de Claude28 : source_unavailable signifie qu’aucun contenu actuel sûr n’est lisible par l’éditeur, pas que le fichier a disparu. Une source devenue trop grande ou binaire doit encore laisser récupérer son brouillon conservé, avec écriture et proposition refusées. Renvoyer seulement l’erreur ferait de nouveau disparaître ce brouillon côté client. Des contre-épreuves vérifient cette politique et le retour à l’état normal après restauration.

### Candidate30 — sauvegarde dans le panneau historique

Le parcours réel de sauvegarde révèle un éditeur central de largeur nulle dans le panneau latéral historique de 320px à une fenêtre de 1440px. Le bouton Sauver est recouvert par la saisie IA. Empiler les trois sections dans ce panneau uniquement ; conserver le Studio unifié. Le test doit sauvegarder par clic ordinaire, vérifier le contenu via l'API isolée et l'absence d'état modifié après sauvegarde.

### Candidate31 — indépendance des parcours Studio

La campagne30 termine ses tests serveur (3732 réussis, deux externes ignorés), mais un cas navigateur échoue dans la préparation de sa conversation. Un harnais unique partage une session et son quota réel entre quinze cas. Reproduire le refus HTTP 429 sans modifier le serveur, puis donner à chaque cas son propre harnais, sa base et sa session. Les redémarrages et rechargements à l'intérieur d'un même cas doivent conserver leur base. Une contre-épreuve épuise le quota du premier cas ; le cas suivant doit continuer avec sa session indépendante. Aucun seuil de sécurité ni test existant supprimé.


## Isolation Studio et coût de construction — 12 octobre 2026
Chaque cas conserve une base, une session et un processus serveur distincts. Le bundle UI du même fichier de tests peut être construit une fois puis recopié depuis une mémoire privée au processus : mêmes octets, mêmes modes, même empreinte et même configuration de couverture. Aucune réutilisation entre campagnes ou entre modes instrumentés et non instrumentés. Le délai global de 180 secondes et toutes les assertions restent inchangés. La preuve ciblée doit activer simultanément Istanbul et NODE_V8_COVERAGE, comme la campagne complète.
