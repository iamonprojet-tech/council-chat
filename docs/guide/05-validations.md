# 05. Les validations

Règle de boby : une IA propose, un humain décide. Voici tout ce qui peut attendre votre
réponse, et où répondre.

| Ce qui attend | Où répondre | Notification |
|---|---|---|
| Ordre de travail en brouillon | Onglet Ordres de travail : Approuver / Rejeter | non |
| Diff produit par l'exécutant | Onglet Ordres de travail : appliquer ou jeter | non |
| Patch de projet | Onglet Projets : relire (revue Claude + Codex), approuver, puis appliquer | non |
| Proposition de workflow | Onglet Propositions, ou bandeau dans la conversation | push |
| Plan d'une mission (si `engine.plan_approval.enabled`) | Onglet Missions | non |
| Run agentique en pause | Onglet Runs agentiques | non |
| Plan ou livraison d'un job | Boutons Telegram, ou `/approvals` | Telegram et push |
| Question posée par une IA | Bandeau dans la conversation, ou Telegram | Telegram |

Approuver un patch n'écrit rien sur le disque : l'application est une action séparée.
Approuver la livraison d'un job ne pousse rien vers GitHub.

## Questions à l'humain

**Gates `ask_human.enabled` et `ask_human.auto_resume`, OFF.** Réglages → « Questions à
l'humain », ou `POST /api/questions/settings {"enabled": true, "auto_resume": false}`.

Une fois activé, une IA qui manque d'information peut poser une question au lieu de deviner
(outil `ask_human` de la passerelle MCP) :

- la question s'affiche en bandeau dans la conversation, avec des options cliquables ou une
  réponse libre ;
- elle part aussi sur Telegram si le bot est configuré : répondre par un bouton, ou en
  répondant au message ;
- la réponse s'inscrit dans le fil comme un message ; avec `auto_resume`, elle relance
  automatiquement le tour avec les IA déjà présentes, sinon c'est vous qui relancez.

Limites : 700 caractères par question, 6 options au plus, 3 questions ouvertes par
conversation, expiration après 72 h. La notification push des questions est **prévue**
(spec 006), pas encore codée.

## Validations automatiques

- Un workflow proposé depuis le chat et **entièrement en lecture seule** est exécuté sans
  validation.
- `POST /api/projects/launch` lance son workflow sans validation initiale.
- Le réglage `boss_mode.auto_approve_safe` existe mais **n'a aucun effet** aujourd'hui.

Pour couper toute autonomie d'un coup, voir le kill switch dans
[06](06-securite-et-budgets.md).
