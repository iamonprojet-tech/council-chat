---
name: diagnosing-bugs
description: "Boucle de diagnostic pour les bugs difficiles et les régressions de performance. À utiliser quand l'utilisateur dit « diagnostique » ou « débogue ça », ou signale quelque chose de cassé, qui lève une erreur, échoue ou ralentit."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: skills/engineering/diagnosing-bugs/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; le script annexe hitl-loop.template.sh n'est pas embarqué (spec 009 : aucun fichier exécutable), sa méthode est décrite en ligne ; sans outil d'exécution (salon du council), la réponse s'arrête à la boucle, lancée par l'utilisateur (section ajoutée) ; GLOSSARY.md et ADR restent des conventions facultatives"
---

# Diagnostiquer les bugs

Une discipline pour les bugs difficiles. Ne saute une phase que si c'est explicitement justifié.

En explorant le code, lis `GLOSSARY.md` (s'il existe) pour te faire un modèle mental clair des modules concernés, et consulte les ADR (s'il y en a) de la zone que tu touches.

## Masquer

Cette skill te fait montrer des commandes, des sorties et des artefacts capturés. **Masque d'abord chaque secret** : écris `<MASQUÉ>` à sa place. Construis les boucles sur des variables d'environnement, pour que l'identifiant reste dans l'environnement et pas dans ce que tu montres. Les artefacts capturés portent des en-têtes d'authentification : ne cite que les lignes qui portent le signal.

Si la sortie masquée ne suffit pas à diagnostiquer le bug, dis-le et demande à l'utilisateur.

## Sans outil d'exécution

Si tu ne peux rien exécuter toi-même (salon du council de boby, sans outils), ta réponse s'arrête à la phase 1 : livre la boucle (le test ou la commande qui doit rougir sur ce bug), demande à l'utilisateur de la lancer et de te coller la sortie masquée, et signale ce que tu vérifieras ensuite. Ne livre ni correctif ni code corrigé tant que tu n'as pas vu cette sortie rouge, même si l'utilisateur demande « corrige-le » : un correctif sans boucle rouge est exactement l'échec que cette skill empêche. Tu peux lister brièvement les hypothèses que la boucle départagera.

## Phase 1 : construire une boucle de rétroaction

**C'est ça, la skill.** Tout le reste est mécanique. Si tu as un signal réussite/échec **serré** pour le bug (un signal qui passe au rouge sur _ce_ bug), tu trouveras la cause ; bissection, test d'hypothèses et instrumentation ne font que le consommer. Si tu n'en as pas, aucune lecture attentive du code ne te sauvera.

Mets ici un effort disproportionné. **Sois offensif. Sois créatif. Refuse d'abandonner.**

### Façons d'en construire une, à peu près dans cet ordre

1. **Test qui échoue** au seam qui atteint le bug : unitaire, intégration, bout en bout.
2. **Script curl / HTTP** contre un serveur de dev lancé.
3. **Appel CLI** avec une entrée de référence, en comparant stdout à un instantané connu bon.
4. **Script de navigateur sans tête** (Playwright / Puppeteer) qui pilote l'UI et vérifie DOM, console, réseau.
5. **Rejouer une trace capturée.** Enregistre sur disque une vraie requête, un vrai payload ou un journal d'événements ; rejoue-le isolément dans le chemin de code.
6. **Harnais jetable.** Monte un sous-ensemble minimal du système (un service, dépendances simulées) qui exerce le chemin du bug en un seul appel de fonction.
7. **Boucle par propriétés / fuzzing.** Si le bug est « parfois une sortie fausse », lance 1 000 entrées aléatoires et cherche le mode de défaillance.
8. **Harnais de bissection.** Si le bug est apparu entre deux états connus (commit, jeu de données, version), automatise « démarrer à l'état X, vérifier, recommencer » pour pouvoir lancer `git bisect run`.
9. **Boucle différentielle.** Passe la même entrée dans l'ancienne et la nouvelle version (ou deux configurations) et compare les sorties.
10. **Script avec humain dans la boucle.** Dernier recours. Si un humain doit cliquer, pilote-_le_ par un petit script bash structuré : une fonction `step "<étape>"` qui montre l'étape à l'humain et attend Entrée, une fonction `capture VAR "<question>"` qui lit sa réponse, et à la fin l'impression des valeurs capturées en `CLÉ=VALEUR` pour que tu les relises. La connexion à un compte reste une `step` faite par l'humain, jamais une `capture`.

Construis la bonne boucle, et le bug est corrigé à 90 %.

### Resserrer la boucle

Traite la boucle comme un produit. Une fois que tu en as _une_, **resserre-la** :

- Puis-je la rendre plus rapide ? (Cache de mise en place, initialisation inutile sautée, périmètre de test réduit.)
- Puis-je rendre le signal plus net ? (Vérifier le symptôme précis, pas « n'a pas planté ».)
- Puis-je la rendre plus déterministe ? (Figer l'heure, fixer la graine aléatoire, isoler le système de fichiers, geler le réseau.)

Une boucle de 30 secondes instable vaut à peine mieux que pas de boucle ; une boucle déterministe de 2 secondes est serrée, un super-pouvoir de débogage.

### Bugs non déterministes

Le but n'est pas une reproduction propre mais un **taux de reproduction plus élevé**. Boucle le déclencheur 100 fois, parallélise, ajoute de la charge, rétrécis les fenêtres temporelles, injecte des pauses. Un bug instable à 50 % se débogue ; à 1 %, non : continue de monter le taux jusqu'à ce qu'il se débogue.

### Quand tu ne peux vraiment pas construire de boucle

Arrête-toi et dis-le explicitement. Liste ce que tu as essayé. Demande à l'utilisateur : (a) l'accès à l'environnement qui reproduit le bug, (b) un artefact capturé et masqué (fichier HAR, extrait de journaux, core dump, enregistrement d'écran horodaté), ou (c) la permission d'ajouter une instrumentation temporaire en production. Ne passe **pas** aux hypothèses sans boucle.

### Critère d'achèvement : une boucle serrée qui passe au rouge

La phase 1 est terminée quand la boucle est **serrée** et **capable de rougir** : tu peux nommer **une commande** (un chemin de script, un appel de test, un curl) que tu as **déjà lancée au moins une fois** (montre l'appel et sa sortie, masquée), et qui est :

- [ ] **Capable de rougir** : elle passe par le vrai chemin de code du bug et vérifie le **symptôme exact de l'utilisateur**, donc elle peut rougir sur ce bug et verdir une fois corrigé. Pas « tourne sans erreur » : elle doit pouvoir _attraper ce bug précis_.
- [ ] **Déterministe** : même verdict à chaque exécution (bugs instables : un taux de reproduction élevé et fixé, comme ci-dessus).
- [ ] **Rapide** : des secondes, pas des minutes.
- [ ] **Exécutable par l'agent** : tu peux la lancer sans surveillance ; un humain dans la boucle seulement via le script de la méthode 10.

Si tu te surprends à lire le code pour bâtir une théorie avant que cette commande existe, **arrête : sauter directement à une hypothèse est précisément l'échec que cette skill empêche.** Pas de commande capable de rougir, pas de phase 2.

## Phase 2 : reproduire et minimiser

Lance la boucle. Regarde-la rougir quand le bug apparaît.

Confirme :

- [ ] La boucle produit le mode de défaillance que **l'utilisateur** a décrit, pas une autre défaillance voisine. Mauvais bug = mauvais correctif.
- [ ] La défaillance se reproduit sur plusieurs exécutions (ou, pour un bug non déterministe, à un taux suffisant pour déboguer).
- [ ] Tu as capturé le symptôme exact (message d'erreur, sortie fausse, durée) pour que les phases suivantes vérifient que le correctif le traite vraiment.

### Minimiser

Une fois rouge, réduis la reproduction au **plus petit scénario qui rougit encore**. Retire entrées, appelants, configuration, données et étapes **un par un**, en relançant la boucle après chaque retrait, et ne garde que ce qui porte la défaillance.

Pourquoi : une reproduction minimale réduit l'espace des hypothèses en phase 3 (moins de pièces suspectes) et devient le test de non-régression propre de la phase 5.

Terminé quand **chaque élément restant est porteur** : en retirer un seul fait verdir la boucle.

Ne continue pas avant d'avoir reproduit **et** minimisé.

## Phase 3 : formuler des hypothèses

Produis **3 à 5 hypothèses classées** avant d'en tester une seule. Une hypothèse unique s'ancre sur la première idée plausible.

Chaque hypothèse doit être **réfutable** : énonce la prédiction qu'elle fait.

> Format : « Si <X> est la cause, alors <changer Y> fera disparaître le bug / <changer Z> l'aggravera. »

Si tu ne peux pas énoncer la prédiction, l'hypothèse est une impression : écarte-la ou précise-la.

**Montre la liste classée à l'utilisateur avant de tester.** Il a souvent une connaissance du domaine qui la reclasse instantanément (« on vient de déployer un changement sur la n° 3 »), ou connaît des hypothèses déjà écartées. Point de contrôle bon marché, gros gain de temps. N'attends pas indéfiniment : poursuis avec ton classement si l'utilisateur est absent.

## Phase 4 : instrumenter

Chaque sonde correspond à une prédiction précise de la phase 3. **Change une seule variable à la fois.**

Préférence d'outils :

1. **Débogueur / REPL** si l'environnement le permet. Un point d'arrêt vaut dix logs.
2. **Logs ciblés** aux frontières qui départagent les hypothèses.
3. Jamais « tout logger puis grep ».

**Étiquette chaque log de débogage** avec un préfixe unique, par exemple `[DEBUG-a4f2]`. Le nettoyage final devient un seul grep. Les logs non étiquetés survivent ; les logs étiquetés meurent.

**Branche performance.** Pour une régression de performance, les logs sont en général le mauvais outil. Établis plutôt une mesure de référence (harnais de chronométrage, `performance.now()`, profileur, plan de requête), puis bissecte. Mesurer d'abord, corriger ensuite.

## Phase 5 : corriger et test de non-régression

Écris le test de non-régression **avant le correctif**, mais seulement s'il existe un **seam correct** pour lui.

Un seam correct est un seam où le test exerce **le vrai motif du bug** tel qu'il se produit à l'appel. Si le seul seam disponible est trop superficiel (test à un seul appelant alors que le bug exige plusieurs appelants, test unitaire incapable de reproduire la chaîne qui a déclenché le bug), un test de non-régression à cet endroit donne une fausse assurance.

**S'il n'existe pas de seam correct, c'est en soi la découverte.** Note-le. L'architecture du code empêche de verrouiller le bug. Signale-le pour la suite.

S'il existe un seam correct :

1. Transforme la reproduction minimisée en test qui échoue à ce seam.
2. Regarde-le échouer. Si tu as forcé le rouge en modifiant du code ou une donnée de test, fais un `diff` contre une copie intacte pour prouver que la modification a bien pris avant de t'y fier.
3. Applique le correctif.
4. Regarde-le passer.
5. Relance la boucle de la phase 1 sur le scénario d'origine (non minimisé).

## Phase 6 : nettoyage

Obligatoire avant de déclarer terminé :

- [ ] La reproduction d'origine ne reproduit plus (relancer la boucle de la phase 1)
- [ ] Le test de non-régression passe (ou l'absence de seam est documentée)
- [ ] Toute instrumentation `[DEBUG-...]` est retirée (grep du préfixe)
- [ ] Les prototypes jetables sont supprimés (ou déplacés dans un emplacement de débogage clairement identifié)
- [ ] L'hypothèse qui s'est révélée juste est énoncée dans le message de commit ou de PR, pour que le prochain débogueur apprenne
