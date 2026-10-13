# 006 — Questions à l'humain : un agent demande au lieu de deviner

- **Statut** : implémentée (branche `feat/ask-human-20261013`) — la relance du tour à la
  réponse est un réglage, `ask_human.auto_resume`, défaut OFF (message posé, relance
  manuelle) ; l'exposition de l'outil aux agents est gatée par `ask_human.enabled`, défaut OFF
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 3 (Munder Difflin
  « Ask me » avec `humanQA` sur la carte, LibreChat `ask_user_question`, Claude Code
  `AskUserQuestion`).

---

## Goal

Quand une IA de boby manque d'une information que seul Bibi détient, elle pose une
question structurée, le téléphone vibre, Bibi répond en texte libre ou en choisissant
une option, et la réponse revient dans la conversation d'origine.

## Non-goals

- Pas de blocage synchrone d'un run en attendant la réponse : le run se termine en
  posant la question, la réponse arrive comme un nouveau tour. La reprise durable
  d'une boucle agentique à mi-chemin est une spec ultérieure (elle dépend de la
  reprise de génération, veille §3 ligne 10).
- Pas de questions posées par les routines, les scanners d'autonomie ni les jobs
  CLI (`claude -p` sans outils) : seulement les surfaces qui exposent déjà des
  outils au modèle (gateway MCP, boucle agentique, moteur).
- Pas de réponse par un autre canal que Telegram et le cockpit.
- Pas de multi-utilisateur : une question est adressée à l'instance, donc à Bibi.

## Constraints

- **Réutilisation** : une question est une `Approval` de `kind: "question"` dans la
  table `approvals` existante (statuts `pending → answered | expired`), avec le
  texte de la question, les options éventuelles et la réponse dans `payload`. Pas de
  nouvelle table.
- **Sécurité** : la question vient d'un modèle, donc UNTRUSTED : longueur bornée
  (question ≤ 700 caractères, ≤ 6 options de ≤ 80 caractères), rendue en texte brut
  sur Telegram et dans le cockpit, jamais interprétée. La réponse de Bibi est du
  texte saisi ordinaire, bornée à 2 000 caractères.
- **Gouvernance** : l'outil est `risk_level: "low"` (il n'agit pas), mais il
  consomme la file d'attention de Bibi : au plus **3 questions ouvertes** par
  conversation, la 4e est refusée à l'agent avec le message « réponds d'abord aux
  questions ouvertes ».
- **Expiration** : 72 h, puis `expired` ; le cockpit garde la trace.
- **Notifications** : push via `pushTrigger` (spec 003, tag `question-<id>`) et
  Telegram via `requestApproval`-like, mais sans boutons approve/reject : des boutons
  d'options si elles existent, sinon l'invite « réponds à ce message ».
- **Chirurgie** : un adapter gateway `ask_human` (une fonction), une extension de
  `telegram/approvals.ts` (kind, statut `answered`, champ réponse), une branche dans
  `telegram/handlers.ts` (réponse à un message de question), une route cockpit,
  une bannière dans la conversation.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Outil `ask_human` appelé par le modèle | `{ question: string, options?: string[], conversation_id }` | bornes ci-dessus ; 3 ouvertes max ; `conversation_id` existant | retourne `{ question_id, status: "asked" }` immédiatement |
| Telegram : clic sur une option | `callback_data = q:<id>:<index>` | index dans les options ; chat whitelisté ; question `pending` | |
| Telegram : réponse texte | message en **réponse** (reply) au message de la question | ≤ 2 000 caractères ; question `pending` | sans reply, le texte suit le flux conversationnel normal |
| Cockpit | `POST /api/questions/:id/answer { answer }` | idem | bannière dans la conversation d'origine |
| Horloge | balayage à chaque tick existant (5 min) | | `pending` + 72 h → `expired` |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Conversation d'origine | message `user` « Réponse à la question « … » : … » avec `meta.question_id` | un seul message par question ; idempotent sur double clic | relance le tour selon le mode courant **seulement si** Bibi le demande (le message est posé, pas envoyé) |
| Telegram | message de question + options ; accusé « Réponse enregistrée » | best-effort | |
| Push | `question-<id>` | via spec 003 | |
| `GET /api/questions?status=pending` | liste | pour la bannière et le Command Center | |
| Audit | `question.asked`, `question.answered`, `question.expired`, `question.refused_quota` | hash-chain | |

## Acceptance

- [ ] Tests unitaires `approvals` : création `kind: "question"`, `answer()` atomique
      (`pending` → `answered` une seule fois), expiration à 72 h.
- [ ] Tests adapter `ask_human` : bornes de longueur et d'options, quota 3 par
      conversation, retour immédiat, audit.
- [ ] Tests inject : `POST /api/questions/:id/answer` écrit le message dans la bonne
      conversation avec `meta.question_id`, 409 si déjà répondue, 404 inconnue.
- [ ] Tests Telegram (faux client) : clic option → réponse enregistrée ; reply texte →
      réponse enregistrée ; texte sans reply → flux conversationnel inchangé.
- [ ] `npm run check`, `npm run build` verts ; couverture du diff ≥ 80 %.
- [ ] Bannière cockpit : une question ouverte s'affiche sous le dernier message de la
      conversation avec champ de réponse et options.

## Risques / questions ouvertes

- **Reprise du raisonnement** : sans reprise durable, l'agent redémarre un tour avec
  la réponse dans l'historique ; il perd le contexte d'outils du tour précédent.
  Acceptable pour une première version ; à réévaluer avec la reprise de génération.
- **Abus par le modèle** : une IA qui pose des questions pour éviter de travailler.
  Le quota de 3 et l'audit `question.refused_quota` donnent la mesure ; un réglage
  « questions désactivées » par conversation peut suivre.
- **Décision à prendre par Bibi** : la réponse doit-elle relancer automatiquement
  le tour (comme un message envoyé) ou seulement remplir le brouillon ? La spec
  propose « message posé, relance manuelle » pour rester sous contrôle humain ;
  Munder Difflin relance automatiquement.
