# Qualification native des sessions de l’éditeur

## Problème reproduit

Le candidat32 termine ses tests (217 parcours navigateur réussis), mais sa couverture du diff est 940/950, sous le seuil99. Le module editor_session est exercé côté navigateur ; sa ligne d’import statique n’a aucune preuve V8 native, et ne reçoit pas de compteur Istanbul. Le calcul reste strict et inchangé.

## Correction et critères

Ajouter des tests natifs du module original, chargé sans transformation Vite : isolation des rendus serveur ; persistance des modifications pour une clé de projet et séparation entre projets ; prise en compte de dirty et saving pour l’avertissement de navigation ; invalidation des anciennes références après clearEditorSessions, y compris une réponse tardive. Utiliser React et son rendu serveur réel pour appeler le hook légalement, un EventTarget pour la frontière navigateur, sans réseau ni identifiant de fournisseur. Vérifier les effets observables du store ; ne jamais modifier ses compteurs de couverture.

Aucune modification du code produit, du calcul de couverture, du seuil99 ou des contrôles de release. Les résultats du candidat32 restent conservés. La couverture ciblée sert uniquement à vérifier la correction ; seule la nouvelle campagne complète qualifie le candidat final.
