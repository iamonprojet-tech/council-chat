# 07. Telegram et téléphone

## Le bot Telegram

**OFF tant qu'il n'est pas configuré.** Il faut deux variables d'environnement, puis
redémarrer le serveur :

```bash
TELEGRAM_BOT_TOKEN=<token donné par @BotFather>
TELEGRAM_ALLOWED_CHAT_IDS=<id du chat>        # liste séparée par des virgules
TELEGRAM_ALLOWED_USER_IDS=<id utilisateur>     # optionnel
```

Sans liste blanche de chats, le bot refuse de démarrer. Chaque message, commande, réponse
ou bouton vérifie l'expéditeur avant d'agir : sans `TELEGRAM_ALLOWED_USER_IDS`, seul le
titulaire d'un chat privé autorisé est écouté (rien dans un groupe). Un inconnu n'obtient
aucune réponse ; un bouton ne vaut que dans le chat où il a été envoyé en dernier
(`/approvals` renvoie les boutons dans le chat courant, les anciens ne valent plus). Pour connaître l'id du chat : envoyer `/start` au
bot, il le donne dans sa réponse (si le chat est déjà autorisé), ou passer par l'API
`getUpdates` de Telegram.

### Commandes

| Commande | Effet |
|---|---|
| `/start`, `/help` | Accueil et liste des commandes |
| `/status` | Uptime, runs actifs, approbations en attente, dernier événement d'audit |
| `/council <question>` | Pose la question à Claude et Codex en parallèle |
| `/jobs` | Les 10 derniers jobs |
| `/approvals` | Les 5 approbations en attente, avec boutons Approuver / Refuser |
| `/resume <id>` | Reprend un job gelé |
| `/halt` | Arrêt d'urgence : suspend toute l'autonomie (acteurs autorisés à décider) |
| `/resume` | Sans argument et arrêt posé : lève l'arrêt d'urgence |
| `/budget` | Coût du jour face au plafond |
| `/routines` | Routines et prochain passage |
| `/reset` | Efface l'historique de conversation du bot |

Un message libre est classé : une simple question reçoit une réponse, une demande de travail
crée un **job** soumis à validation ([04](04-taches-automatiques.md)).

### Ce que le bot envoie

Demandes de validation (plan et livraison des jobs, patches), questions posées par une IA
(si `ask_human.enabled`), résultats des routines, alertes de santé des connecteurs, arrêts
du garde-fou, propositions du démon d'autonomie.

Test hors ligne (liste blanche, échappement, persistance) : `npm run smoke:telegram`.

## Notifications push sur le téléphone

**Disponible.** Les clés VAPID sont créées au premier démarrage et rangées dans le
trousseau.

1. Ouvrir boby dans le navigateur du téléphone, en **HTTPS** (obligatoire hors localhost).
2. Sur iPhone : iOS 16.4 ou plus, et **ajouter boby à l'écran d'accueil** (Partager → Sur
   l'écran d'accueil), puis ouvrir boby depuis l'icône. Le web push iOS ne marche que dans
   l'application installée.
3. Réglages → Notifications mobile → « Activer les notifications sur cet appareil ».
4. « Envoyer une notif test » (ou `/test-push` dans le composer).

La case « Notifier les approbations, confirmations et fins de run »
(`push.triggers.enabled`, ON par défaut) envoie une notification quand : une approbation
est créée, une confirmation d'outil est demandée, un workflow attend une validation ou se
termine, un job se termine, le garde-fou bride ou arrête un run. Les routines envoient leur
résultat en push si l'option est cochée sur la routine, indépendamment de cette case.

Une **question** posée par une IA envoie aussi une notification (« Question de boby »).

## Dicter depuis le téléphone

Le bouton micro du composer marche dans Safari iOS et Chrome Android : voir
[03. Le council](03-le-council.md#dictée).
