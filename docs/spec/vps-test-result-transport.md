# Transport complet des résultats Linux — 11 octobre 2026

Statut : candidat, non déployé. Reproduction sur Node 22.23.2 / Linux : 1964 résultats sur 2000 avec sortie forcée, sortie 0 ; sans sortie forcée 2000/2000. Un fichier réel agent-builder rapporte 32/37 dans une reproduction.

Le runner doit conserver la sortie forcée nécessaire aux handles résiduels, sans perdre les événements enfant-parent. Dans le parent node --test et ses enfants child-v8, rendre le transport stdout bloquant avant son premier rapport ; échouer explicitement si ce mécanisme n'est pas disponible. Ne pas changer le serveur ni la version Node de production.

Acceptation : compte exact identique à la référence sans sortie forcée ; lots concurrents ; échec final visible et exit non nul ; handles résiduels bornés ; contexte non-test inchangé ; transport indisponible refusé. Le test concurrent a également reproduit une troncature du stdout du parent : la protection doit couvrir les deux extrémités. Aucun abaissement du seuil de couverture. Référence de diagnostic : nodejs/node#64833 et proposition amont #64875, non considérée comme un correctif Node livré.

## Parcours de repli et Studio

Exercer HTTP 500 et remboursement après échec SQLite, mémoire sans FTS dès le démarrage, ancienne sonde après effacement du cache, proposition sans corps HTTP, historique assistant conservé. Pour le Studio, Ctrl+S/Cmd+S dans le panneau doit enregistrer un brouillon, ne rien envoyer sans fichier, pendant une sauvegarde ou en conflit, et ne jamais écrire le dépôt.

Trois accès optionnels de sélection de projet et celui de conversation sont exprimés par des tests explicites null/undefined ; cela permet aux compteurs Istanbul existants d'observer le même contrat sans modifier le vérificateur. Le prototype Babel séparé a été rejeté : il ne conservait pas les régions nécessaires. Le seuil 99 reste inchangé.

## Complément après échec de la campagne 7

Le préchargement --import ne couvre pas le parent CLI : un rapporteur TAP dédié et le rapporteur live doivent activer explicitement la protection avant émission. Vérifier le PID réel du parent, une consommation retardée de stdout, un dernier échec, les handles résiduels et une sortie régulière sur fichier. La campagne 7 reste FAIL ; les comparaisons synthétiques où les deux variantes réussissent restent des résultats négatifs, sans leur attribuer une reproduction.

## Instances fraîches et mesure de couverture

Le loader instrumente aussi les sources connues importées avec query ou fragment, qui changent l’identité de cache Node sans changer le fichier source. Ne pas inventer de hits : conserver les compteurs Istanbul réellement exécutés et vérifier le parcours de politique Darwin frais. Le contrôleur canonique de régions et le seuil 99 sont inchangés.

## Injection de course indépendante de l’ordre des imports

Le transport de test précharge node:fs. Les fixtures qui remplacent un export CJS de ce builtin doivent resynchroniser explicitement sa façade ESM via syncBuiltinESMExports après injection et après restauration. Le refus testé doit rester dû à une vraie modification des permissions constatée par stat, indépendamment de l’ordre de chargement des modules. Reproduire sans et avec le préchargement avant correction, puis vérifier le même scénario après correction.


### 11 octobre 2026 — préserver la source déléguée par les chargeurs Node

La campagne 11 passe ses 3 684 tests Node exécutés et ses 204 parcours navigateur, puis échoue dans la passe Istanbul sur les contrats de construction. La normalisation query/fragment a intercepté aussi les URL virtuelles `?node-test-mock=…` : le collecteur remplaçait les exports simulés par le vrai fichier sur disque. Reproduction indépendante sous Node 22/Linux : référence sans collecteur verte, collecteur courant rouge, observateur qui délègue sans réécriture vert. Ce défaut n'est pas reproduit par le même contrat sous Node 26/macOS.

Contrat corrigé : appeler le chargeur suivant ; n'instrumenter que si la source effectivement livrée est identique au fichier réel ciblé. Si un chargeur fournit une source différente, la préserver intégralement et ne pas lui attribuer de couverture du fichier réel. Les instances réelles avec query ou fragment restent instrumentées et attribuées à leur fichier canonique. Le contrôleur canonique et le seuil de 99 % restent inchangés.

Acceptation : les instances query et fragment exécutent une vraie fonction avec un compteur de fonction positif ; un module simulé conserve ses exports sans augmenter les compteurs du module réel ; les 17 contrats de construction puis la passe instrumentée complète réussissent avant de rejouer la campagne générale. Conserver la campagne 11 échouée et le test rouge Linux.

### 2026-10-11 — Couverture des reporters dans leur processus réel

Le diagnostic Linux Node 22 montre des reporters réellement invoqués mais non
comptés dans la couverture du processus parent de `node --test`. Le précontrôle
exécute donc leurs générateurs sur de vrais événements `node:test.run()` dans
un processus autonome, sans récursion du runner. Il vérifie la dernière erreur,
les deux succès, le refus après drainage des skip/todo, un nombre incomplet et
une attente invalide. Les compteurs doivent provenir du code instrumenté exécuté,
jamais de compteurs synthétiques. Les reporters rejoignent la liste explicite
du collecteur complémentaire existant ; seuil et validateur restent inchangés.
