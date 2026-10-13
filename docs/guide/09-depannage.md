# 09. Dépannage

| Symptôme | Cause probable et remède |
|---|---|
| L'écran de connexion refuse le token | Token expiré (30 jours) : `npm run rotate-token`. Après 5 échecs en une minute, attendre 5 minutes. |
| Je ne retrouve pas le token | macOS : `security find-generic-password -a auth-token -s council-chat -w`. Linux : clé `council-chat:auth-token` de `~/.config/council-chat/secrets.json`. |
| Le serveur s'arrête au démarrage en production | Il manque `BOBY_GATEWAY_KEY` ou `BOBY_ALLOWED_ROOTS_CONFINEMENT` ; le journal dit laquelle. |
| Une IA ne répond jamais | CLI absent du `PATH` ou non connecté : le lancer dans un terminal et se connecter. Puis Réglages → Council → Tester. |
| Une IA est « en cooldown » | Son disjoncteur s'est ouvert après 3 échecs. Attendre, ou `POST /api/connectors/:id/cooldown/clear`. |
| DeepSeek ou GLM « hors service » | Aucune clé : poser `DEEPSEEK_API_KEY`, `GLM_API_KEY` ou `OPENROUTER_API_KEY`, puis redémarrer. |
| « Mode Agentique désactivé » | Gate `agentic.loop.enabled` OFF ([08](08-reglages-et-gates.md)). |
| « Mode Projet (moteur builder) désactivé » | Gate `engine.enabled` OFF. |
| Les routines ne partent pas | Gate `routines.enabled` OFF, budget du jour atteint, kill switch d'autonomie posé, ou routine désactivée après 4 erreurs. |
| `/search` ne répond pas | Clé Perplexity absente, ou plafond de 60 appels par heure ou 1 $ par jour atteint. |
| L'exécutant refuse le dossier | Le dossier n'est pas dans Réglages → Exécutant, ou il sort de l'enveloppe de confinement en production. |
| L'ordre de travail ne se lance pas | Docker rootless indisponible pour la cage, ou l'ordre n'est pas approuvé. |
| Un job ne produit rien | Agent bouchon par défaut : `BOBY_AGENT=claude` et `BOBY_ENABLE_SANDBOX=1` sont nécessaires. |
| Le bot Telegram est muet | `TELEGRAM_BOT_TOKEN` ou `TELEGRAM_ALLOWED_CHAT_IDS` absent ; le journal du serveur le dit au démarrage. |
| Pas de notification sur iPhone | Il faut HTTPS, iOS 16.4 ou plus, boby ajouté à l'écran d'accueil et ouvert depuis l'icône, puis « Activer » dans Réglages. |
| Pas de bouton micro | Le navigateur ne gère pas la reconnaissance vocale (Firefox, par exemple). |
| Les skills ne changent rien aux réponses | Gate `skills.enabled` OFF : l'activer sur la page Mémoire. |
| L'onglet Atelier est vide | `BOBY_CLASSROOM_ENABLED=1` absent. |
| Le terminal intégré est indisponible | `BOBY_TERMINAL_ENABLED=1` absent. |
| Les requêtes du téléphone reçoivent 403 | Origine non déclarée : ajouter l'URL publique dans `BOBY_EXTRA_ORIGINS`. |
| Port 8787 occupé | Changer `COUNCIL_PORT`. |
| `npm run build` échoue sur Mac | Normal : il exige bubblewrap (Linux). En local, `npx vite build` puis `npm start`. |
| Des tests échouent sur Mac | Une partie de la suite suppose le VPS Linux ; la CI Linux fait foi. |

## Santé

```bash
curl -s http://127.0.0.1:8787/api/health     # sans session
curl -s http://127.0.0.1:8787/api/version    # sans session
```

Les routes `/api/health/readiness`, `/api/health/connectors`, `/api/health/agents` et
`/api/health/degradation` détaillent l'état des IA (session requise, voir la recette curl de
[08](08-reglages-et-gates.md)). Sur Telegram, `/status` donne un résumé.

## Production

Déploiement, sauvegarde et retour arrière : `docs/RUNBOOK_DEPLOIEMENT_VPS.md` et
`docs/OPS.md`. Reconnexion des CLI sur le VPS : `docs/runbooks/cli-auth.md`.
